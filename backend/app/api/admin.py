"""Admin panel API: dashboard, foydalanuvchilar, guruhlar, seanslar, natijalar, sozlamalar, audit."""

import asyncio
import uuid
from datetime import datetime, time, timedelta

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from fastapi.responses import Response
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.common import session_out, ticket_out
from app.core.errors import bad_request, conflict, not_found
from app.core.security import hash_password, password_for
from app.db import get_db
from app.deps import client_ip, require_admin
from app.models import (
    AuditLog,
    Decision,
    ExamSession,
    Grade,
    Group,
    Role,
    SessionQuestion,
    SessionStatus,
    Ticket,
    User,
)
from app.schemas import (
    BulkResetIn,
    BulkSessionsIn,
    CredentialsOut,
    GroupIn,
    GroupOut,
    SessionOut,
    UserCreate,
    UserOut,
    UserUpdate,
)
from app.services import credentials, excel_io
from app.services import tickets as tickets_svc
from app.services.audit import audit
from app.services.settings_service import DEFAULTS, convert_score, get_all_settings, put_setting, scale_max
from app.utils import as_utc, normalize_phone, utcnow

router = APIRouter(prefix="/admin", tags=["admin"])

STATUS_UZ = {
    "scheduled": "Rejalashtirilgan", "waiting": "Kutilmoqda", "in_progress": "Jarayonda",
    "finished": "Tugadi", "graded": "Baholandi", "cancelled": "Bekor",
}
DECISION_UZ = {"accepted": "Qabul qilindi", "suspicious": "Shubhali", "rejected": "Bekor qilindi"}


# ---------------- Dashboard ----------------
@router.get("/dashboard")
async def dashboard(
    tz_offset_min: int = 0, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    now = utcnow()
    local = now - timedelta(minutes=tz_offset_min)
    day_start = datetime.combine(local.date(), time.min, tzinfo=now.tzinfo) + timedelta(minutes=tz_offset_min)
    day_end = day_start + timedelta(days=1)
    today = (
        await db.execute(
            select(ExamSession)
            .where(ExamSession.scheduled_at >= day_start, ExamSession.scheduled_at < day_end,
                   ExamSession.archived_at.is_(None))
            .order_by(ExamSession.scheduled_at)
        )
    ).scalars().all()
    live = (
        await db.execute(select(ExamSession).where(ExamSession.status == SessionStatus.in_progress))
    ).scalars().all()
    suspicious = (
        await db.execute(
            select(ExamSession)
            .outerjoin(Grade, Grade.session_id == ExamSession.id)
            .where(
                ExamSession.scheduled_at >= now - timedelta(days=14),
                ExamSession.archived_at.is_(None),
                or_(ExamSession.suspicion_score >= 50, Grade.decision == Decision.suspicious),
            )
            .order_by(ExamSession.suspicion_score.desc())
            .limit(20)
        )
    ).scalars().all()
    alerts = (
        await db.execute(
            select(AuditLog)
            .where(AuditLog.action == "egress_failed", AuditLog.created_at >= now - timedelta(days=3))
            .order_by(AuditLog.created_at.desc())
            .limit(20)
        )
    ).scalars().all()
    counts = {
        "users": (await db.execute(select(func.count()).select_from(User))).scalar_one(),
        "students": (await db.execute(select(func.count()).select_from(User).where(User.role == Role.student))).scalar_one(),
        "teachers": (await db.execute(select(func.count()).select_from(User).where(User.role == Role.teacher))).scalar_one(),
        "today": len(today),
        "live": len(live),
        "suspicious": len(suspicious),
    }
    return {
        "counts": counts,
        "today": [session_out(s, admin) for s in today],
        "live": [session_out(s, admin) for s in live],
        "suspicious": [session_out(s, admin) for s in suspicious],
        "alerts": [
            {"id": a.id, "at": a.created_at, "session_id": a.entity_id, "data": a.data} for a in alerts
        ],
    }


# ---------------- Guruhlar ----------------
@router.get("/groups", response_model=list[GroupOut])
async def list_groups(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return (await db.execute(select(Group).order_by(Group.name))).scalars().all()


@router.post("/groups", response_model=GroupOut)
async def create_group(body: GroupIn, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    if (await db.execute(select(Group).where(Group.name == body.name.strip()))).scalar_one_or_none():
        raise conflict("Bunday guruh mavjud")
    g = Group(name=body.name.strip())
    db.add(g)
    await audit(db, "group_created", actor_id=admin.id, entity_type="group", data={"name": g.name})
    await db.commit()
    return g


@router.patch("/groups/{group_id}", response_model=GroupOut)
async def rename_group(group_id: uuid.UUID, body: GroupIn, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    g = await db.get(Group, group_id)
    if not g:
        raise not_found("Guruh")
    g.name = body.name.strip()
    await db.commit()
    return g


@router.delete("/groups/{group_id}")
async def delete_group(group_id: uuid.UUID, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    g = await db.get(Group, group_id)
    if not g:
        raise not_found("Guruh")
    await db.delete(g)
    await audit(db, "group_deleted", actor_id=admin.id, entity_type="group", entity_id=group_id, data={"name": g.name})
    await db.commit()
    return {"ok": True}


async def _group_by_name(db: AsyncSession, name: str | None, cache: dict) -> Group | None:
    if not name:
        return None
    if name in cache:
        return cache[name]
    g = (await db.execute(select(Group).where(Group.name == name))).scalar_one_or_none()
    if not g:
        g = Group(name=name)
        db.add(g)
        await db.flush()
    cache[name] = g
    return g


# ---------------- Foydalanuvchilar ----------------
@router.get("/users")
async def list_users(
    role: Role | None = None, group_id: uuid.UUID | None = None, q: str | None = None,
    active: bool | None = None, page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=500),
    _: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    stmt = select(User)
    if role:
        stmt = stmt.where(User.role == role)
    if group_id:
        stmt = stmt.where(User.group_id == group_id)
    if active is not None:
        stmt = stmt.where(User.is_active.is_(active))
    if q:
        like = f"%{q.lower()}%"
        conds = [func.lower(User.full_name).like(like), func.lower(User.username).like(like)]
        digits = "".join(ch for ch in q if ch.isdigit())
        if len(digits) >= 3:
            conds.append(User.phone.like(f"%{digits}%"))
        stmt = stmt.where(or_(*conds))
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (
        await db.execute(stmt.order_by(User.role, User.full_name).offset((page - 1) * page_size).limit(page_size))
    ).scalars().all()
    return {"total": total, "items": [UserOut.model_validate(u) for u in rows]}


async def _unique_username(db: AsyncSession, base: str, taken: set[str]) -> str:
    cand = base
    i = 1
    while True:
        if cand.lower() not in taken:
            exists = (
                await db.execute(select(User.id).where(func.lower(User.username) == cand.lower()))
            ).scalar_one_or_none()
            if not exists:
                taken.add(cand.lower())
                return cand
        i += 1
        cand = f"{base}{i}"


def _phone_or_400(raw: str | None) -> str | None:
    """Telefon ixtiyoriy: bo'sh bo'lsa None, noto'g'ri bo'lsa 400."""
    if not raw or not raw.strip():
        return None
    phone = normalize_phone(raw)
    if not phone:
        raise bad_request("Telefon raqam noto'g'ri. Masalan: +998 90 123 45 67", "invalid_phone")
    return phone


async def _phone_taken(db: AsyncSession, phone: str, exclude_id: uuid.UUID | None = None) -> bool:
    stmt = select(User.id).where(User.phone == phone)
    if exclude_id:
        stmt = stmt.where(User.id != exclude_id)
    return (await db.execute(stmt)).scalar_one_or_none() is not None


_UNSET = object()


def _cred_row(u: User, password: str, group=_UNSET) -> dict:
    """Parollar paketi qatori. Yangi (hali flush qilinmagan) foydalanuvchi uchun guruh nomini bering."""
    if group is _UNSET:
        group = u.group.name if u.group else None
    return {"full_name": u.full_name, "role": u.role.value, "group": group, "username": u.username,
            "phone": u.phone or "", "password": password}


async def _username_taken(db: AsyncSession, username: str, exclude_id: uuid.UUID | None = None) -> bool:
    stmt = select(User.id).where(func.lower(User.username) == username.lower())
    if exclude_id:
        stmt = stmt.where(User.id != exclude_id)
    return (await db.execute(stmt)).scalar_one_or_none() is not None


async def _force_change(db: AsyncSession) -> bool:
    return bool((await get_all_settings(db))["security"]["force_password_change"])


@router.post("/users", response_model=CredentialsOut)
async def create_user(body: UserCreate, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    phone = _phone_or_400(body.phone)
    if phone and await _phone_taken(db, phone):
        raise conflict("Bu telefon raqam bilan foydalanuvchi allaqachon bor", "phone_taken")
    if body.username:
        if await _username_taken(db, body.username):
            raise conflict("Bu login band", "username_taken")
        username = body.username
    else:
        username = await _unique_username(db, excel_io.slug_username(body.full_name), set())
    password = body.password or password_for(body.role)
    u = User(
        role=body.role, username=username, phone=phone, full_name=body.full_name.strip(), group_id=body.group_id,
        password_hash=await asyncio.to_thread(hash_password, password),
        must_change_password=await _force_change(db),
        plain_password=password if body.role == Role.student else None,
    )
    db.add(u)
    await db.flush()
    await audit(db, "user_created", actor_id=admin.id, entity_type="user", entity_id=u.id,
                data={"username": username, "role": body.role.value}, ip=client_ip(request))
    await db.commit()
    await db.refresh(u)
    row = _cred_row(u, password)
    return CredentialsOut(batch_id=await credentials.store_batch([row]), credentials=[row], created=1)


@router.patch("/users/{user_id}", response_model=UserOut)
async def update_user(user_id: uuid.UUID, body: UserUpdate, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    u = await db.get(User, user_id)
    if not u:
        raise not_found("Foydalanuvchi")
    if body.full_name:
        u.full_name = body.full_name.strip()
    if body.username and body.username != u.username:
        if await _username_taken(db, body.username, exclude_id=u.id):
            raise conflict("Bu login band", "username_taken")
        u.username = body.username
    if body.phone is not None:
        phone = _phone_or_400(body.phone)
        if phone and await _phone_taken(db, phone, exclude_id=u.id):
            raise conflict("Bu telefon raqam bilan foydalanuvchi allaqachon bor", "phone_taken")
        u.phone = phone
    if body.clear_group:
        u.group_id = None
    elif body.group_id:
        u.group_id = body.group_id
    if body.role and u.id != admin.id:
        u.role = body.role
    if body.is_active is not None:
        if u.id == admin.id and not body.is_active:
            raise bad_request("O'zingizni bloklay olmaysiz")
        u.is_active = body.is_active
    await audit(db, "user_updated", actor_id=admin.id, entity_type="user", entity_id=u.id,
                data=body.model_dump(exclude_none=True, mode="json"), ip=client_ip(request))
    await db.commit()
    await db.refresh(u)
    return u


@router.post("/users/{user_id}/block", response_model=UserOut)
async def block_user(user_id: uuid.UUID, blocked: bool = True, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    u = await db.get(User, user_id)
    if not u:
        raise not_found("Foydalanuvchi")
    if u.id == admin.id:
        raise bad_request("O'zingizni bloklay olmaysiz")
    u.is_active = not blocked
    await audit(db, "user_blocked" if blocked else "user_unblocked", actor_id=admin.id, entity_type="user", entity_id=u.id)
    await db.commit()
    await db.refresh(u)
    return u


@router.delete("/users/{user_id}")
async def delete_user(user_id: uuid.UUID, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    u = await db.get(User, user_id)
    if not u:
        raise not_found("Foydalanuvchi")
    if u.id == admin.id:
        raise bad_request("O'zingizni o'chira olmaysiz")
    has_sessions = (
        await db.execute(
            select(func.count()).select_from(ExamSession).where(
                or_(ExamSession.student_id == u.id, ExamSession.teacher_id == u.id)
            )
        )
    ).scalar_one()
    if has_sessions:
        raise conflict("Foydalanuvchining seanslari bor. O'chirish o'rniga bloklang.")
    await db.delete(u)
    await audit(db, "user_deleted", actor_id=admin.id, entity_type="user", entity_id=user_id, data={"username": u.username})
    await db.commit()
    return {"ok": True}


async def _reset(db: AsyncSession, users: list[User]) -> list[dict]:
    force = await _force_change(db)
    rows = []
    for u in users:
        pw = password_for(u.role)
        u.password_hash = await asyncio.to_thread(hash_password, pw)
        u.must_change_password = force
        u.plain_password = pw if u.role == Role.student else None
        rows.append(_cred_row(u, pw))
    return rows


@router.post("/users/{user_id}/reset-password", response_model=CredentialsOut)
async def reset_password(user_id: uuid.UUID, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    u = await db.get(User, user_id)
    if not u:
        raise not_found("Foydalanuvchi")
    rows = await _reset(db, [u])
    await audit(db, "password_reset", actor_id=admin.id, entity_type="user", entity_id=u.id, ip=client_ip(request))
    await db.commit()
    return CredentialsOut(batch_id=await credentials.store_batch(rows), credentials=rows, created=len(rows))


@router.post("/users/reset-passwords", response_model=CredentialsOut)
async def bulk_reset(body: BulkResetIn, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    stmt = select(User).where(User.id != admin.id)
    if body.group_id:
        stmt = stmt.where(User.group_id == body.group_id)
    elif body.user_ids:
        stmt = stmt.where(User.id.in_(body.user_ids))
    else:
        raise bad_request("Guruh yoki foydalanuvchilarni tanlang")
    users = (await db.execute(stmt.order_by(User.full_name))).scalars().all()
    if not users:
        raise bad_request("Foydalanuvchi topilmadi")
    rows = await _reset(db, list(users))
    await audit(db, "password_reset_bulk", actor_id=admin.id, entity_type="group",
                entity_id=body.group_id, data={"count": len(rows)}, ip=client_ip(request))
    await db.commit()
    return CredentialsOut(batch_id=await credentials.store_batch(rows), credentials=rows, created=len(rows))


# ---------------- Biletlar (oraliq nazorat) ----------------
@router.get("/tickets")
async def list_tickets(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Guruhlar bo'yicha biletlar (zaxira — oxirida)."""
    rows = (await db.execute(select(Ticket))).scalars().all()
    by: dict[str, dict] = {}
    for t in rows:
        key = str(t.group_id) if t.group_id else "reserve"
        g = by.setdefault(key, {
            "group_id": str(t.group_id) if t.group_id else None,
            "group": t.group.name if t.group else None,
            "reserve": t.group_id is None,
            "tickets": [],
        })
        g["tickets"].append(ticket_out(t).model_dump(mode="json"))
    out = sorted(by.values(), key=lambda g: (g["reserve"], (g["group"] or "").casefold()))
    for g in out:
        g["tickets"].sort(key=lambda x: x["number"])
    return out


@router.post("/tickets/import")
async def import_tickets_docx(
    request: Request, file: UploadFile = File(...),
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    """Word (.docx) fayldan guruhlar va biletlarni yuklash. Qayta yuklansa — yangilanadi (takrorlanmaydi)."""
    data = await file.read()
    if len(data) > 10 * 1024 * 1024:
        raise bad_request("Fayl juda katta (10 MB gacha)")
    try:
        parsed = tickets_svc.parse_docx(data)
        # Ruscha Word sarlavha/bilet formati bo'lsa guruh tili ru bo'ladi.
        if any(g.language == "ru" for g in parsed):
            for g in parsed:
                g.language = "ru"
    except ValueError as e:
        raise bad_request(str(e), "bad_docx") from e
    rep = await tickets_svc.import_tickets(db, parsed)
    await audit(db, "tickets_imported", actor_id=admin.id, data=rep.as_dict(), ip=client_ip(request))
    await db.commit()
    return {
        **rep.as_dict(),
        "groups": [{"group": g.name or "Zaxira", "tickets": len(g.tickets)} for g in parsed],
    }


@router.get("/users/import-template")
async def import_template(_: User = Depends(require_admin)):
    return Response(
        excel_io.import_template(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="oralexam_import_shablon.xlsx"'},
    )


@router.post("/users/import", response_model=CredentialsOut)
async def import_users(
    request: Request, file: UploadFile = File(...),
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    data = await file.read()
    if len(data) > 5 * 1024 * 1024:
        raise bad_request("Fayl juda katta (5 MB gacha)")
    parsed, errors = excel_io.parse_import(data)
    if not parsed and errors:
        raise bad_request("; ".join(errors[:5]))
    force = await _force_change(db)
    taken: set[str] = set()
    phones_seen: set[str] = set()
    group_cache: dict[str, Group] = {}
    rows_out: list[dict] = []
    for r in parsed:
        phone = r["phone"]
        if phone and (phone in phones_seen or await _phone_taken(db, phone)):
            errors.append(f"{r['row']}-qator: {phone} raqami bilan foydalanuvchi allaqachon bor")
            continue
        if r["username"]:
            if r["username"].lower() in taken or await _username_taken(db, r["username"]):
                errors.append(f"{r['row']}-qator: '{r['username']}' login band")
                continue
            username = r["username"]
            taken.add(username.lower())
        else:
            username = await _unique_username(db, excel_io.slug_username(r["full_name"]), taken)
        if phone:
            phones_seen.add(phone)
        group = await _group_by_name(db, r["group"], group_cache)
        pw = password_for(r["role"])
        u = User(
            role=Role(r["role"]), username=username, phone=phone, full_name=r["full_name"],
            group_id=group.id if group else None,
            password_hash=await asyncio.to_thread(hash_password, pw), must_change_password=force,
            plain_password=pw if Role(r["role"]) == Role.student else None,
        )
        db.add(u)
        rows_out.append(_cred_row(u, pw, group=r["group"]))
    await audit(db, "users_imported", actor_id=admin.id, data={"created": len(rows_out), "errors": len(errors)},
                ip=client_ip(request))
    await db.commit()
    batch = await credentials.store_batch(rows_out) if rows_out else ""
    return CredentialsOut(batch_id=batch, credentials=rows_out, errors=errors, created=len(rows_out))


@router.get("/credentials/{batch_id}")
async def download_credentials(
    batch_id: str, request: Request, format: str = Query("xlsx", pattern="^(xlsx|pdf)$"),
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    rows = await credentials.load_batch(batch_id)
    if rows is None:
        raise not_found("Parollar paketi (muddati o'tgan bo'lishi mumkin)")
    origin = request.headers.get("origin") or f"{request.url.scheme}://{request.headers.get('host', '')}"
    await audit(db, "credentials_exported", actor_id=admin.id, data={"count": len(rows), "format": format})
    await db.commit()
    stamp = utcnow().strftime("%Y%m%d_%H%M")
    if format == "pdf":
        return Response(credentials.to_pdf(rows, origin), media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="parollar_{stamp}.pdf"'})
    return Response(
        credentials.to_xlsx(rows, origin),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="parollar_{stamp}.xlsx"'},
    )


# ---------------- Seanslar ----------------
def _session_filters(stmt, date_from, date_to, teacher_id, group_id, status):
    stmt = stmt.where(ExamSession.archived_at.is_(None))
    if date_from:
        stmt = stmt.where(ExamSession.scheduled_at >= date_from)
    if date_to:
        stmt = stmt.where(ExamSession.scheduled_at < date_to)
    if teacher_id:
        stmt = stmt.where(ExamSession.teacher_id == teacher_id)
    if status:
        stmt = stmt.where(ExamSession.status == status)
    if group_id:
        stmt = stmt.where(ExamSession.student_id.in_(select(User.id).where(User.group_id == group_id)))
    return stmt


@router.get("/sessions", response_model=list[SessionOut])
async def admin_sessions(
    date_from: datetime | None = None, date_to: datetime | None = None, teacher_id: uuid.UUID | None = None,
    group_id: uuid.UUID | None = None, status: SessionStatus | None = None,
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    stmt = _session_filters(select(ExamSession), date_from, date_to, teacher_id, group_id, status)
    rows = (await db.execute(stmt.order_by(ExamSession.scheduled_at.desc()).limit(1000))).scalars().all()
    return [session_out(s, admin) for s in rows]


@router.post("/sessions/bulk")
async def bulk_sessions(body: BulkSessionsIn, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    teacher = await db.get(User, body.teacher_id)
    if not teacher or teacher.role != Role.teacher:
        raise bad_request("O'qituvchi topilmadi")
    students = (
        await db.execute(
            select(User).where(User.group_id == body.group_id, User.role == Role.student, User.is_active.is_(True))
            .order_by(User.full_name)
        )
    ).scalars().all()
    if not students:
        raise bad_request("Guruhda faol o'quvchi yo'q")
    at = body.start_at
    created = []
    for st in students:
        sid = uuid.uuid4()
        db.add(ExamSession(
            id=sid, teacher_id=teacher.id, student_id=st.id, subject=body.subject, scheduled_at=at,
            duration_min=body.duration_min or body.slot_minutes, room_name=f"exam-{sid}",
            show_questions_to_student=body.show_questions_to_student, created_by=admin.id,
        ))
        for i, q in enumerate(body.questions or []):
            if q.strip():
                db.add(SessionQuestion(session_id=sid, order=i, text=q.strip()))
        created.append({"student": st.full_name, "scheduled_at": at})
        at = at + timedelta(minutes=body.slot_minutes + body.gap_minutes)
    await audit(db, "sessions_bulk_created", actor_id=admin.id, data={"count": len(created), "group_id": str(body.group_id)},
                ip=client_ip(request))
    await db.commit()
    return {"created": len(created), "slots": created}


# ---------------- Natijalar ----------------
async def _results_rows(db: AsyncSession, date_from, date_to, teacher_id, group_id, status) -> tuple[list[dict], dict]:
    settings_all = await get_all_settings(db)
    grading = settings_all["grading"]
    cur_max = scale_max(grading)
    pass_pct = float(grading.get("pass_percent", 60))
    stmt = _session_filters(select(ExamSession), date_from, date_to, teacher_id, group_id, status)
    stmt = stmt.where(ExamSession.status != SessionStatus.cancelled)
    sessions = (await db.execute(stmt.order_by(ExamSession.scheduled_at.desc()).limit(5000))).scalars().all()
    rows = []
    for s in sessions:
        g = s.grade
        score = convert_score(g.score, g.scale_max, cur_max) if g else None
        if g is None:
            result = "Baholanmagan"
            passed = None
        else:
            passed = g.decision == Decision.accepted and (g.score / g.scale_max * 100) >= pass_pct
            result = "O'tdi" if passed else "O'tmadi"
        rows.append({
            "session_id": str(s.id),
            "student": s.student.full_name, "username": s.student.username,
            "group": s.student.group.name if s.student.group else "",
            "teacher": s.teacher.full_name, "subject": s.subject,
            "scheduled_at": s.scheduled_at,
            "date": as_utc(s.scheduled_at).strftime("%Y-%m-%d %H:%M") + " UTC",
            "status": STATUS_UZ.get(s.status.value, s.status.value), "status_code": s.status.value,
            "score": score, "decision": DECISION_UZ.get(g.decision.value, "") if g else "",
            "decision_code": g.decision.value if g else None,
            "passed": passed, "result": result, "suspicion": s.suspicion_score,
        })
    return rows, {"scale": grading["scale"], "scale_max": cur_max, "pass_percent": pass_pct}


@router.get("/results")
async def results(
    date_from: datetime | None = None, date_to: datetime | None = None, teacher_id: uuid.UUID | None = None,
    group_id: uuid.UUID | None = None, status: SessionStatus | None = None,
    _: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    rows, meta = await _results_rows(db, date_from, date_to, teacher_id, group_id, status)
    summary = {
        "total": len(rows),
        "passed": sum(1 for r in rows if r["passed"] is True),
        "failed": sum(1 for r in rows if r["passed"] is False),
        "ungraded": sum(1 for r in rows if r["passed"] is None),
    }
    return {"items": rows, "grading": meta, "summary": summary}


@router.get("/results/export")
async def results_export(
    date_from: datetime | None = None, date_to: datetime | None = None, teacher_id: uuid.UUID | None = None,
    group_id: uuid.UUID | None = None, status: SessionStatus | None = None,
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    rows, meta = await _results_rows(db, date_from, date_to, teacher_id, group_id, status)
    await audit(db, "results_exported", actor_id=admin.id, data={"count": len(rows)})
    await db.commit()
    label = f"{meta['scale_max']} ballik"
    return Response(
        excel_io.results_xlsx(rows, label),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="natijalar_{utcnow():%Y%m%d}.xlsx"'},
    )


# ---------------- Sozlamalar ----------------
@router.get("/settings")
async def get_settings_all(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return {"values": await get_all_settings(db), "defaults": DEFAULTS}


@router.put("/settings/{key}")
async def put_settings(key: str, body: dict, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    if key not in DEFAULTS:
        raise not_found("Sozlama")
    if key == "grading" and str(body.get("scale", "100")) not in ("100", "5"):
        raise bad_request("Shkala 100 yoki 5 bo'lishi kerak")
    if key == "retention" and int(body.get("days", 90)) < 1:
        raise bad_request("Saqlash muddati kamida 1 kun")
    value = await put_setting(db, key, body)
    await audit(db, "settings_updated", actor_id=admin.id, entity_type="settings", entity_id=key, data=body, ip=client_ip(request))
    await db.commit()
    return value


# ---------------- Audit ----------------
@router.get("/audit-logs")
async def audit_logs(
    action: str | None = None, page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200),
    _: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    stmt = select(AuditLog)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one()
    rows = (
        await db.execute(stmt.order_by(AuditLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size))
    ).scalars().all()
    return {
        "total": total,
        "items": [
            {
                "id": a.id, "at": a.created_at, "action": a.action,
                "actor": a.actor.full_name if a.actor else None,
                "actor_username": a.actor.username if a.actor else None,
                "entity_type": a.entity_type, "entity_id": a.entity_id, "data": a.data, "ip": a.ip,
            }
            for a in rows
        ],
    }
