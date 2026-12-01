import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response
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
from app.models import RefreshToken, User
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
