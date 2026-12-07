"""Seansga oid umumiy mantiq: ruxsatlar, shubha balli, yozuvlarni boshlash/to'xtatish."""

import logging
import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.errors import AppError, forbidden, not_found
from app.models import (
    ExamSession,
    Marker,
    MarkerKind,
    ProctorEvent,
    Recording,
    RecordingKind,
    RecordingStatus,
    Role,
    SessionCheck,
    SessionQuestion,
    SessionStatus,
    User,
)
from app.services import livekit_service as lks
from app.services.queue import enqueue
from app.services.scoring import ScoringEvent, compute_score
from app.services.settings_service import get_setting
from app.utils import as_utc, ms_between, utcnow

log = logging.getLogger(__name__)

ACTIVE_STATUSES = {SessionStatus.scheduled, SessionStatus.waiting, SessionStatus.in_progress}


async def load_session(db: AsyncSession, session_id: uuid.UUID, user: User) -> ExamSession:
    s = await db.get(ExamSession, session_id)
    if not s:
        raise not_found("Seans")
    if user.role == Role.admin:
        return s
    if user.role == Role.teacher and s.teacher_id == user.id:
        return s
    if user.role == Role.student and s.student_id == user.id and s.status != SessionStatus.cancelled:
        return s
    raise forbidden("Bu seansga kirish huquqingiz yo'q")


async def get_checks(db: AsyncSession, s: ExamSession) -> SessionCheck:
    if s.checks is None:
        s.checks = SessionCheck(session_id=s.id)
        db.add(s.checks)
        await db.flush()
    return s.checks


def student_stage(s: ExamSession) -> str:
    """O'qituvchi ro'yxatida ko'rinadigan o'quvchi holati."""
    c = s.checks
    if s.student_connected:
        return "in_room"
    if c and c.calibrated_at:
        return "ready"
    if c and c.precheck_passed_at:
        return "calibration_pending"
    if c and c.consent_at:
        return "precheck_pending"
    return "not_joined"


def entry_window(s: ExamSession) -> tuple[datetime | None, datetime | None]:
    """O'quvchi kira oladigan oraliq: (ochilish, yopilish).
    Ochilish None — o'qituvchisiz rejim yoqilgan, lekin vaqt oynasi belgilanmagan.
    Yopilish None — chegara yo'q (oddiy rejim)."""
    if s.entry_closes_at:  # qayta topshirish oynasi — o'qituvchi belgilagan aniq oraliq
        return as_utc(s.scheduled_at), as_utc(s.entry_closes_at)
    slot = as_utc(s.scheduled_at) - timedelta(minutes=settings.join_early_minutes)
    g = s.student.group
    if g and g.teacherless_enabled:
        start, end = as_utc(g.teacherless_start_at), as_utc(g.teacherless_end_at)
        # Teacherless rejim faqat aniq vaqt oynasi bilan ochiladi.
        if not start or not end:
            return None, None
        # Har bir talaba o'z vaqti (slot)dan join_early_minutes oldin kira oladi, oyna tugaguncha.
        return max(start, slot), end
    return slot, None


def can_enter(s: ExamSession) -> bool:
    if s.status not in ACTIVE_STATUSES:
        return False
    opens, closes = entry_window(s)
    if opens is None:
        return False
    now = utcnow()
    return opens <= now and (closes is None or now < closes)


async def recompute_score(db: AsyncSession, s: ExamSession) -> float:
    cfg = await get_setting(db, "scoring")
    rows = (
        await db.execute(select(ProctorEvent).where(ProctorEvent.session_id == s.id))
    ).scalars().all()
    score = compute_score(
        [
            ScoringEvent(
                e.type,
                e.severity.value,
                e.duration_ms,
                e.label.value if e.label else None,
            )
            for e in rows
        ],
        cfg,
    )
    s.suspicion_score = score
    return score


def event_offset_ms(s: ExamSession, ev_started_at) -> int | None:
    return ms_between(s.recording_started_at, ev_started_at)


async def start_recordings(db: AsyncSession, s: ExamSession, kinds: list[RecordingKind] | None = None) -> list[Recording]:
    quality = await get_setting(db, "recording")
    kinds = kinds or [RecordingKind.composite, RecordingKind.student_cam]
    created: list[Recording] = []
    for kind in kinds:
        prev = (
            await db.execute(
                select(Recording).where(Recording.session_id == s.id, Recording.kind == kind)
            )
        ).scalars().all()
        part = len(prev) + 1
        key = lks.recording_key(s.id, kind, part)
        if kind == RecordingKind.composite:
            egress_id = await lks.start_composite(s.room_name, key, quality["composite"])
        else:
            video, audio = await lks.find_student_tracks(s.room_name, s.student_id)
            if not video:
                raise AppError(409, "student_camera_missing", "O'quvchining kamerasi xonada topilmadi")
            egress_id = await lks.start_student_cam(s.room_name, key, quality["student_cam"], video, audio)
        rec = Recording(
            session_id=s.id,
            kind=kind,
            egress_id=egress_id,
            status=RecordingStatus.starting,
            s3_key=key,
            part=part,
            attempts=part,
            started_at=utcnow(),
        )
        db.add(rec)
        created.append(rec)
    return created


async def stop_recordings(db: AsyncSession, s: ExamSession) -> None:
    recs = (
        await db.execute(
            select(Recording).where(
                Recording.session_id == s.id,
                Recording.status.in_([RecordingStatus.starting, RecordingStatus.active]),
            )
        )
    ).scalars().all()
    for r in recs:
        if r.egress_id:
            await lks.stop_egress(r.egress_id)


async def close_open_events(db: AsyncSession, s: ExamSession) -> None:
    now = utcnow()
    rows = (
        await db.execute(
            select(ProctorEvent).where(ProctorEvent.session_id == s.id, ProctorEvent.ended_at.is_(None))
        )
    ).scalars().all()
    for e in rows:
        e.ended_at = now
        e.duration_ms = ms_between(e.started_at, now) or 0


async def refresh_review_ready(db: AsyncSession, s: ExamSession) -> None:
    if s.status not in (SessionStatus.finished, SessionStatus.graded):
        return
    was_ready = s.review_ready
    recs = (await db.execute(select(Recording).where(Recording.session_id == s.id))).scalars().all()
    pending = [r for r in recs if r.status in (RecordingStatus.starting, RecordingStatus.active)]
    s.review_ready = not pending
    if s.review_ready and not was_ready and settings.telegram_bot_token and settings.telegram_chat_ids:
        # Yozuvlar tayyor — videoni Telegram'ga yuborish (commit'dan keyin bajarilishi uchun kechiktirib)
        await enqueue("telegram_send_session", str(s.id), defer_s=15)


# ---------------- Savol bo'limlari (video "chapter"lari) ----------------
async def question_markers(db: AsyncSession, s: ExamSession) -> list[tuple[int, Marker]]:
    """Savol markerlari (savol tartibi, marker) — vaqt bo'yicha, har bir savol uchun birinchisi."""
    order = {q.id: q.order for q in s.questions}
    rows = (await db.execute(
        select(Marker).where(Marker.session_id == s.id, Marker.kind == MarkerKind.question).order_by(Marker.at)
    )).scalars().all()
    seen: set[int] = set()
    out = []
    for m in rows:
        o = order.get(m.question_id)
        if o is None or o in seen:
            continue
        seen.add(o)
        out.append((o, m))
    return out


async def start_question(db: AsyncSession, s: ExamSession, question: SessionQuestion, user_id: uuid.UUID) -> Marker:
    """Savol boshlanganini belgilaydi; shu savol uchun marker bo'lsa — o'shani qaytaradi (takrorlanmaydi)."""
    existing = (await db.execute(
        select(Marker).where(Marker.session_id == s.id, Marker.kind == MarkerKind.question,
                             Marker.question_id == question.id).order_by(Marker.at).limit(1)
    )).scalar_one_or_none()
    if existing:
        return existing
    m = Marker(session_id=s.id, kind=MarkerKind.question, question_id=question.id, created_by=user_id, at=utcnow())
    db.add(m)
    await db.flush()
    return m
