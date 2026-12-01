import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.errors import AppError, bad_request
from app.core.rate_limit import check_login_rate, reset_login_rate
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.db import get_db
from app.deps import client_ip, current_user_any
from app.models import Group, RefreshToken, Role, User
from app.schemas import ChangePasswordIn, LoginIn, TokenOut, UserOut
from app.services.audit import audit
from app.utils import as_utc, normalize_phone, utcnow

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE = "oe_refresh"


def _set_refresh_cookie(resp: Response, token: str) -> None:
    resp.set_cookie(
        REFRESH_COOKIE,
        token,
        max_age=settings.refresh_token_ttl_days * 86400,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/api/v1/auth",
    )


async def _issue(db: AsyncSession, user: User, request: Request, resp: Response) -> TokenOut:
    expires = utcnow() + timedelta(days=settings.refresh_token_ttl_days)
    rt = RefreshToken(
        user_id=user.id,
        expires_at=expires,
        ip=client_ip(request),
        user_agent=(request.headers.get("user-agent") or "")[:300],
    )
    db.add(rt)
    await db.flush()
    _set_refresh_cookie(resp, create_refresh_token(user.id, rt.id, expires))
    return TokenOut(
        access_token=create_access_token(user.id, user.role.value, user.must_change_password),
        user=UserOut.model_validate(user),
    )


@router.post("/login", response_model=TokenOut)
async def login(body: LoginIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    ip = client_ip(request)
    login_raw = body.username.strip()
    rate_key = login_raw.lower()[:64]
    await check_login_rate(ip, rate_key)
    user = (
        await db.execute(select(User).where(func.lower(User.username) == login_raw.lower()))
    ).scalar_one_or_none()
    if not user:
        # Telefon raqami kiritilgan foydalanuvchilar uchun: login o'rniga telefon ham qabul qilinadi
        phone = normalize_phone(login_raw)
        if phone:
            user = (await db.execute(select(User).where(User.phone == phone))).scalar_one_or_none()
    if not user or not verify_password(body.password, user.password_hash):
        await audit(db, "login_failed", data={"username": rate_key}, ip=ip)
        await db.commit()
        raise AppError(401, "invalid_credentials", "Login yoki parol noto'g'ri")
    if not user.is_active:
        raise AppError(403, "user_blocked", "Akkauntingiz bloklangan. Administratorga murojaat qiling.")
    await reset_login_rate(rate_key)
    user.last_login_at = utcnow()
    out = await _issue(db, user, request, response)
    await audit(db, "login", actor_id=user.id, ip=ip)
    await db.commit()
    return out


@router.post("/refresh", response_model=TokenOut)
async def refresh(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    raw = request.cookies.get(REFRESH_COOKIE)
    payload = decode_token(raw, "refresh") if raw else None
    if not payload:
        raise AppError(401, "refresh_invalid", "Qayta kiring")
    rt = await db.get(RefreshToken, uuid.UUID(payload["jti"]))
    if not rt or rt.revoked_at or as_utc(rt.expires_at) < utcnow():
        raise AppError(401, "refresh_invalid", "Qayta kiring")
    user = await db.get(User, rt.user_id)
    if not user or not user.is_active:
        raise AppError(401, "user_inactive", "Akkaunt bloklangan")
    rt.revoked_at = utcnow()  # rotatsiya
    out = await _issue(db, user, request, response)
    await db.commit()
    return out


@router.post("/logout")
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    raw = request.cookies.get(REFRESH_COOKIE)
    payload = decode_token(raw, "refresh") if raw else None
    if payload:
        rt = await db.get(RefreshToken, uuid.UUID(payload["jti"]))
        if rt and not rt.revoked_at:
            rt.revoked_at = utcnow()
            await db.commit()
    response.delete_cookie(REFRESH_COOKIE, path="/api/v1/auth")
    return {"ok": True}


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(current_user_any)):
    return user


@router.post("/change-password", response_model=TokenOut)
async def change_password(
    body: ChangePasswordIn,
    request: Request,
    response: Response,
    user: User = Depends(current_user_any),
    db: AsyncSession = Depends(get_db),
):
    if not verify_password(body.old_password, user.password_hash):
        raise bad_request("Joriy parol noto'g'ri", "wrong_password")
    if body.old_password == body.new_password:
        raise bad_request("Yangi parol eskisidan farq qilishi kerak", "same_password")
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    user.plain_password = None
    await audit(db, "password_changed", actor_id=user.id, entity_type="user", entity_id=user.id, ip=client_ip(request))
    out = await _issue(db, user, request, response)
    await db.commit()
    return out


# ---------------- Telegram orqali ro'yxatdan o'tish / kirish ----------------
_APOS = str.maketrans({c: "'" for c in "‘’ʻʼ`´"})


def _norm(s: str) -> str:
    return " ".join((s or "").translate(_APOS).casefold().split())


async def _search_rate(ip: str) -> None:
    from app.core.redis import get_redis

    r = get_redis()
    key = f"rl:reg:{ip}"
    n = await r.incr(key)
    if n == 1:
        await r.expire(key, 60)
    if n > 90:
        raise AppError(429, "rate_limited", "Juda ko'p so'rov. Birozdan keyin urinib ko'ring.")


@router.get("/register/config")
async def register_config():
    from app.services import telegram_bot

    name = await telegram_bot.bot_username()
    return {"enabled": bool(name), "bot_username": name}


@router.get("/register/groups")
async def register_groups(db: AsyncSession = Depends(get_db)):
    """Ro'yxatdan o'tish uchun guruhlar (faqat talabasi borlari)."""
    rows = (await db.execute(
        select(Group.id, Group.name).join(User, User.group_id == Group.id)
        .where(User.role == Role.student, User.is_active.is_(True)).distinct()
    )).all()
    return sorted(({"id": str(i), "name": n} for i, n in rows), key=lambda g: g["name"].casefold())


@router.get("/register/students")
async def register_students(group_id: uuid.UUID, q: str = "", request: Request = None, db: AsyncSession = Depends(get_db)):
    """Guruh ichida F.I.Sh. bo'yicha qidiruv (kamida 2 harf)."""
    await _search_rate(client_ip(request))
    words = _norm(q).split()
    if not words or len("".join(words)) < 2:
        return []
    students = (await db.execute(
        select(User).where(User.group_id == group_id, User.role == Role.student, User.is_active.is_(True))
        .order_by(User.full_name)
    )).scalars().all()
    out = []
    for u in students:
        name = _norm(u.full_name)
        if all(w in name for w in words):
            out.append({"id": str(u.id), "full_name": u.full_name, "registered": bool(u.telegram_id)})
    return out[:10]


class RegisterStartIn(BaseModel):
    student_id: uuid.UUID


@router.post("/register/start")
async def register_start(body: RegisterStartIn, request: Request, db: AsyncSession = Depends(get_db)):
    from app.services import telegram_bot

    await _search_rate(client_ip(request))
    name = await telegram_bot.bot_username()
    if not name:
        raise AppError(503, "telegram_off", "Telegram bot sozlanmagan. O'qituvchingizga murojaat qiling.")
    u = await db.get(User, body.student_id)
    if not u or u.role != Role.student or not u.is_active:
        raise bad_request("Talaba topilmadi")
    token = await telegram_bot.new_registration(u.id)
    return {"token": token, "bot_url": f"https://t.me/{name}?start={token}", "expires_in": telegram_bot.REG_TTL,
            "registered": bool(u.telegram_id)}


@router.get("/register/status/{token}")
async def register_status(token: str, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    """Sayt shu so'rovni kutib turadi; botda "Saytga kirish" bosilsa — bir martalik kirish beriladi."""
    from app.services import telegram_bot

    reg = await telegram_bot.get_registration(token)
    if not reg:
        return {"status": "expired"}
    if reg.get("status") != "approved":
        return {"status": reg.get("status", "pending")}
    await telegram_bot.consume_registration(token)
    user = await db.get(User, uuid.UUID(reg["student_id"]))
    if not user or not user.is_active or user.telegram_id != reg.get("chat_id"):
        return {"status": "expired"}
    user.last_login_at = utcnow()
    user.must_change_password = False
    out = await _issue(db, user, request, response)
    await audit(db, "login_telegram", actor_id=user.id, ip=client_ip(request))
    await db.commit()
    return {"status": "approved", **out.model_dump(mode="json")}


class TelegramClaimIn(BaseModel):
    t: str


@router.post("/telegram/claim")
async def telegram_claim(body: TelegramClaimIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    """Botdagi "Saytga kirish" havolasi: bir martalik token bilan darhol kirish.
    Saytda kutib turgan ro'yxatdan o'tish sahifasi ham shu bilan kiradi."""
    from app.services import telegram_bot

    data = await telegram_bot.claim_login_link(body.t)
    if not data:
        raise AppError(401, "link_expired", "Havola eskirgan yoki ishlatilgan. Botga /start yozing — yangi havola keladi.")
    user = await db.get(User, uuid.UUID(data["student_id"]))
    if not user or not user.is_active or not user.telegram_id:
        raise AppError(401, "link_expired", "Kirish mumkin emas. O'qituvchingizga murojaat qiling.")
    if data.get("reg"):
        await telegram_bot.update_registration(data["reg"], status="approved", chat_id=user.telegram_id)
    user.last_login_at = utcnow()
    user.must_change_password = False
    out = await _issue(db, user, request, response)
    await audit(db, "login_telegram_link", actor_id=user.id, ip=client_ip(request))
    await db.commit()
    return out
