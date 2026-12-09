"""O'quvchi oqimi: suhbatlar ro'yxati, rozilik, pre-check, kalibratsiya, token, hodisalar."""

import json
import uuid
from datetime import timedelta

from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.common import session_out, ticket_out
from app.config import settings
from app.core.errors import AppError, bad_request, conflict
from app.db import get_db
from app.deps import client_ip, get_current_user, require_student
from app.models import ExamSession, ProctorEvent, Role, SessionQuestion, SessionStatus, Severity, Ticket, User
from app.schemas import (
    CalibrationIn,
    ConsentIn,
    EventsBatchIn,
    LiveKitTokenOut,
    SessionOut,
    TokenRequest,
    TicketChooseIn,
    TicketOut,
)
from app.services import livekit_service as lks
from app.services import presence, storage
from app.services import tickets as tickets_svc
from app.services.audit import audit
from app.services.sessions import (
    question_markers,
    start_question,
    ACTIVE_STATUSES,
    can_enter,
    entry_window,
    get_checks,
    load_session,
    recompute_score,
    start_recordings,
    start_teacherless,
    stop_recordings,
    close_open_events,
    refresh_review_ready,
)
from app.services.settings_service import get_setting
from app.utils import as_utc, deep_merge, ms_between, utcnow

router = APIRouter(tags=["student"])

# Pre-check'da majburiy bandlar
# "single_monitor" va "browser" majburiy emas (natija baribir session_checks ga yoziladi):
# telefon ham, kompyuter ham, istalgan zamonaviy brauzer ham qabul qilinadi.
REQUIRED_CHECKS = ["camera", "microphone", "speaker", "face", "network"]
MAX_IMAGE = 2 * 1024 * 1024


@router.get("/time")
async def server_time():
    return {"now": int(utcnow().timestamp() * 1000)}


@router.get("/me/sessions", response_model=list[SessionOut])
async def my_sessions(user: User = Depends(require_student), db: AsyncSession = Depends(get_db)):
    since = utcnow() - timedelta(days=30)
    rows = (
        await db.execute(
            select(ExamSession)
            .where(
                ExamSession.student_id == user.id,
                ExamSession.status != SessionStatus.cancelled,
                ExamSession.archived_at.is_(None),
                or_(ExamSession.scheduled_at >= since, ExamSession.status.in_(ACTIVE_STATUSES)),
            )
            .order_by(ExamSession.scheduled_at)
        )
    ).scalars().all()
    scope = await tickets_svc.ticket_scope(db)
    return [session_out(s, user, scope) for s in rows]


@router.get("/sessions/{session_id}", response_model=SessionOut)
async def get_session(session_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    return session_out(s, user, await tickets_svc.ticket_scope(db))


# ---------- Bilet tanlash ----------
@router.get("/sessions/{session_id}/tickets", response_model=list[TicketOut])
async def session_tickets(session_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """O'quvchi tanlashi mumkin bo'lgan biletlar: o'z guruhiniki + zaxira (savollari bilan)."""
    s = await load_session(db, session_id, user)
    return [ticket_out(t) for t in await tickets_svc.tickets_for_group(db, s.student.group_id)]


@router.post("/sessions/{session_id}/ticket", response_model=SessionOut)
async def choose_ticket(
    session_id: uuid.UUID, body: TicketChooseIn, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    """Bilet tanlash: bilet savollari suhbat savollariga aylanadi va o'quvchiga ham ko'rsatiladi.

    O'quvchi — suhbat boshlanguncha; o'qituvchi/admin — suhbat tugaguncha o'zgartira oladi.
    """
    s = await load_session(db, session_id, user)
    is_staff = user.role in (Role.teacher, Role.admin)
    allowed = (SessionStatus.scheduled, SessionStatus.waiting) + ((SessionStatus.in_progress,) if is_staff else ())
    if s.status not in allowed:
        raise conflict("Suhbat boshlangan — biletni endi o'zgartirib bo'lmaydi", "ticket_locked")
    t = await db.get(Ticket, body.ticket_id)
    if not t or (t.group_id is not None and t.group_id != s.student.group_id):
        raise bad_request("Bu bilet sizning guruhingizga tegishli emas", "ticket_invalid")
    s.ticket_id = t.id
    s.ticket_chosen_at = utcnow()
    s.show_questions_to_student = True
    s.questions.clear()
    await db.flush()
    for i, text in enumerate(t.questions or []):
        s.questions.append(SessionQuestion(session_id=s.id, order=i, text=text))
    await audit(db, "ticket_chosen", actor_id=user.id, entity_type="session", entity_id=s.id,
                data={"ticket": t.number, "reserve": t.group_id is None}, ip=client_ip(request))
    await db.commit()
    await db.refresh(s)
    return session_out(s, user, await tickets_svc.ticket_scope(db))


@router.get("/sessions/{session_id}/state")
async def session_state(session_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Kutish xonasi va o'qituvchi ro'yxati uchun yengil holat so'rovi."""
    s = await load_session(db, session_id, user)
    started = await question_markers(db, s)
    return {
        "current_question": started[-1][0] if started else None,
        "started_questions": [o for o, _ in started],
        "status": s.status.value,
        "student_connected": s.student_connected,
        "teacher_connected": s.teacher_connected,
        "started_at": s.started_at,
        "recording_started_at": s.recording_started_at,
        "show_questions_to_student": s.show_questions_to_student,
        "suspicion_score": s.suspicion_score if user.role != Role.student else None,
    }


def _ensure_student_window(s: ExamSession) -> None:
    if s.status not in ACTIVE_STATUSES:
        raise conflict("Bu suhbat yakunlangan yoki bekor qilingan", "session_closed")
    if not can_enter(s):
        opens, closes = entry_window(s)
        if opens is None:
            raise AppError(409, "window_unset", "Kirish vaqti hali belgilanmagan. O'qituvchingizga murojaat qiling.")
        if closes is not None and utcnow() >= closes:
            raise AppError(409, "window_closed", "Kirish vaqti tugagan. O'qituvchingizga murojaat qiling.")
        raise AppError(
            409, "too_early",
            "Kirish vaqti hali kelmagan",
            {"opens_at": opens.isoformat()},
        )


@router.post("/sessions/{session_id}/consent")
async def give_consent(
    session_id: uuid.UUID, body: ConsentIn, request: Request,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _ensure_student_window(s)
    if not body.agreed:
        raise bad_request("Davom etish uchun rozilik kerak", "consent_required")
    if s.ticket_id is None:
        groups, reserve = await tickets_svc.ticket_scope(db)
        if reserve or s.student.group_id in groups:
            raise AppError(409, "ticket_required", "Avval topshirgan bilet raqamingizni tanlang")
    c = await get_checks(db, s)
    c.consent_at = utcnow()
    c.consent_version = body.version
    c.consent_ip = client_ip(request)
    c.user_agent = (request.headers.get("user-agent") or "")[:300]
    await audit(db, "consent_given", actor_id=user.id, entity_type="session", entity_id=s.id, ip=c.consent_ip)
    await db.commit()
    return {"ok": True, "consent_at": c.consent_at}


@router.post("/sessions/{session_id}/precheck")
async def submit_precheck(
    session_id: uuid.UUID,
    request: Request,
    results: str = Form(...),
    face_photo: UploadFile = File(...),
    user: User = Depends(require_student),
    db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _ensure_student_window(s)
    c = await get_checks(db, s)
    if not c.consent_at:
        raise bad_request("Avval rozilik bering", "consent_required")
    try:
        data = json.loads(results)
    except json.JSONDecodeError:
        raise bad_request("Natijalar formati noto'g'ri")
    failed = [k for k in REQUIRED_CHECKS if not (isinstance(data.get(k), dict) and data[k].get("ok"))]
    photo = await face_photo.read()
    if len(photo) > MAX_IMAGE or not photo:
        raise bad_request("Yuz surati hajmi noto'g'ri")
    key = f"sessions/{s.id}/face.jpg"
    storage.put_bytes(key, photo, "image/jpeg")
    c.precheck = data
    c.face_photo_key = key
    c.precheck_passed_at = utcnow() if not failed else None
    await audit(db, "precheck", actor_id=user.id, entity_type="session", entity_id=s.id,
                data={"failed": failed}, ip=client_ip(request))
    await db.commit()
    if failed:
        raise bad_request("Tizim tekshiruvidan o'tilmadi: " + ", ".join(failed), "precheck_failed")
    return {"ok": True}


@router.post("/sessions/{session_id}/calibration")
async def submit_calibration(
    session_id: uuid.UUID, body: CalibrationIn,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _ensure_student_window(s)
    c = await get_checks(db, s)
    if not c.precheck_passed_at:
        raise bad_request("Avval tizim tekshiruvidan o'ting", "precheck_required")
    cal = body.calibration
    for k in ("h", "v"):
        if not isinstance(cal.get(k), dict) or "min" not in cal[k] or "max" not in cal[k]:
            raise bad_request("Kalibratsiya ma'lumoti to'liq emas")
    c.calibration = cal
    c.calibrated_at = utcnow()
    await db.commit()
    return {"ok": True}


@router.post("/sessions/{session_id}/precheck-token", response_model=LiveKitTokenOut)
async def precheck_token(session_id: uuid.UUID, user: User = Depends(require_student), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    _ensure_student_window(s)
    room = lks.precheck_room(s.id, user.id)
    identity = f"precheck-{user.id}"
    tok = lks.make_token(identity, user.full_name, room, publish_sources=["camera", "microphone"], ttl_min=5)
    return LiveKitTokenOut(token=tok, ws_url=settings.livekit_public_url, room=room, identity=identity)


@router.post("/sessions/{session_id}/start-teacherless")
async def begin_teacherless(
    session_id: uuid.UUID,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    """O'qituvchisiz suhbatni boshlash (yozuv + "jarayonda"). Webhook boshlay olmasa o'quvchi sahifasi
    shu bilan qayta urinadi. Takror chaqirish xavfsiz: boshlangan bo'lsa shunchaki holatni qaytaradi."""
    s = await load_session(db, session_id, user)
    _ensure_student_window(s)
    try:
        await start_teacherless(db, s)
    finally:
        await db.commit()  # chala urinishlardan qolgan yozuvlar holati ham saqlansin
    return {"status": s.status.value, "recording_started_at": s.recording_started_at}


@router.post("/sessions/{session_id}/finish-teacherless", response_model=SessionOut)
async def finish_teacherless(
    session_id: uuid.UUID, request: Request,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if not s.student.group or not s.student.group.teacherless_enabled:
        raise conflict("Bu suhbat o'qituvchisiz rejimda emas", "teacherless_only")
    if s.status != SessionStatus.in_progress:
        raise conflict("Suhbat jarayonda emas")
    await stop_recordings(db, s)
    s.status = SessionStatus.finished
    s.ended_at = utcnow()
    await close_open_events(db, s)
    await recompute_score(db, s)
    await refresh_review_ready(db, s)
    await audit(db, "teacherless_session_ended", actor_id=user.id, entity_type="session", entity_id=s.id, ip=client_ip(request))
    await db.commit()
    await db.refresh(s)
    return session_out(s, user, await tickets_svc.ticket_scope(db))


@router.post("/sessions/{session_id}/token", response_model=LiveKitTokenOut)
async def room_token(
    session_id: uuid.UUID, body: TokenRequest, request: Request,
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if s.status not in ACTIVE_STATUSES:
        raise conflict("Bu suhbat yakunlangan yoki bekor qilingan", "session_closed")

    if user.role == Role.student:
        _ensure_student_window(s)
        c = s.checks
        if not (c and c.consent_at and c.precheck_passed_at and c.calibrated_at):
            raise bad_request("Avval rozilik, tizim tekshiruvi va kalibratsiyadan o'ting", "checks_required")
        identity = lks.student_identity(user.id)
        participants = await lks.list_participants(s.room_name)
        present = any(p.identity == identity for p in participants)
        known_device = await presence.get_device(s.id, user.id)
        if present and known_device and known_device != body.device_id:
            now = utcnow()
            db.add(ProctorEvent(
                session_id=s.id, client_event_id=f"srv-dup-{uuid.uuid4().hex[:20]}", type="duplicate_login",
                severity=Severity.critical, started_at=now, ended_at=now, duration_ms=0, source="server",
                meta={"ip": client_ip(request), "user_agent": (request.headers.get("user-agent") or "")[:200]},
            ))
            await recompute_score(db, s)
            await audit(db, "duplicate_login_blocked", actor_id=user.id, entity_type="session", entity_id=s.id,
                        ip=client_ip(request))
            await db.commit()
            raise conflict(
                "Siz bu suhbatga boshqa qurilma yoki oynadan allaqachon ulangansiz. Ikkinchi ulanish bloklandi.",
                "duplicate_login",
            )
        await presence.set_device(s.id, user.id, body.device_id)
    elif user.role == Role.teacher and s.teacher_id != user.id:
        raise AppError(403, "forbidden", "Bu seans sizga tegishli emas")

    token = lks.token_for(s, user)
    identity = (
        lks.student_identity(user.id) if user.id == s.student_id
        else lks.teacher_identity(user.id) if user.id == s.teacher_id
        else lks.observer_identity(user.id)
    )
    return LiveKitTokenOut(token=token, ws_url=settings.livekit_public_url, room=s.room_name, identity=identity)


@router.get("/sessions/{session_id}/proctor-config")
async def proctor_config(session_id: uuid.UUID, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    base = await get_setting(db, "proctoring")
    cfg = deep_merge(base, s.threshold_overrides or {})
    retention = await get_setting(db, "retention")
    return {
        "retention_days": retention["days"],
        "thresholds": cfg,
        "calibration": s.checks.calibration if s.checks else None,
        "status": s.status.value,
        "show_questions_to_student": s.show_questions_to_student,
    }


@router.post("/sessions/{session_id}/events")
async def push_events(
    session_id: uuid.UUID, body: EventsBatchIn,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if s.status in (SessionStatus.cancelled,):
        raise conflict("Seans bekor qilingan")
    ids = [e.client_event_id for e in body.events]
    existing = {
        e.client_event_id: e
        for e in (
            await db.execute(select(ProctorEvent).where(ProctorEvent.client_event_id.in_(ids)))
        ).scalars().all()
    }
    for ev in body.events:
        duration = ev.duration_ms
        if duration is None and ev.ended_at:
            duration = ms_between(ev.started_at, ev.ended_at) or 0
        row = existing.get(ev.client_event_id)
        if row:
            if row.session_id != s.id:
                continue
            row.ended_at = ev.ended_at or row.ended_at
            row.duration_ms = duration if duration is not None else row.duration_ms
            row.severity = ev.severity
            if ev.metadata:
                row.meta = {**(row.meta or {}), **ev.metadata}
        else:
            db.add(ProctorEvent(
                session_id=s.id, client_event_id=ev.client_event_id, type=ev.type, severity=ev.severity,
                direction=ev.direction, started_at=ev.started_at, ended_at=ev.ended_at,
                duration_ms=duration or 0, meta=ev.metadata, source="client",
            ))
    await db.flush()
    score = await recompute_score(db, s)
    await db.commit()
    return {"ok": True, "suspicion_score": score}


@router.put("/sessions/{session_id}/events/{client_event_id}/screenshot")
async def upload_screenshot(
    session_id: uuid.UUID, client_event_id: str, file: UploadFile = File(...),
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    ev = (
        await db.execute(
            select(ProctorEvent).where(
                ProctorEvent.client_event_id == client_event_id, ProctorEvent.session_id == s.id
            )
        )
    ).scalar_one_or_none()
    if not ev:
        raise AppError(404, "not_found", "Hodisa topilmadi")
    data = await file.read()
    if not data or len(data) > MAX_IMAGE:
        raise bad_request("Rasm hajmi noto'g'ri")
    key = f"sessions/{s.id}/events/{ev.id}.jpg"
    storage.put_bytes(key, data, "image/jpeg")
    ev.screenshot_key = key
    await db.commit()
    return {"ok": True}


class QuestionStartIn(BaseModel):
    index: int = Field(ge=0, le=100)


@router.post("/sessions/{session_id}/question-start")
async def student_question_start(
    session_id: uuid.UUID, body: QuestionStartIn,
    user: User = Depends(require_student), db: AsyncSession = Depends(get_db),
):
    """O'quvchi N-savolga javob berishni boshladi — videoda shu vaqtga "bo'lim" belgisi qo'yiladi."""
    s = await load_session(db, session_id, user)
    if s.status != SessionStatus.in_progress:
        raise conflict("Suhbat jarayonda emas")
    q = next((x for x in s.questions if x.order == body.index), None)
    if not q:
        raise bad_request("Savol topilmadi")
    m = await start_question(db, s, q, user.id)
    await db.commit()
    started = await question_markers(db, s)
    return {"current_question": started[-1][0] if started else None, "started_questions": [o for o, _ in started],
            "offset_ms": ms_between(s.recording_started_at, m.at)}
