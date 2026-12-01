"""Seansga oid umumiy mantiq: ruxsatlar, shubha balli, yozuvlarni boshlash/to'xtatish."""

import logging
import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.errors import AppError, forbidden, not_found
from app.models import (
    ExamSession,
    ProctorEvent,
    Recording,
    RecordingKind,
    RecordingStatus,
    Role,
    SessionCheck,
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


def can_enter(s: ExamSession) -> bool:
    if s.status not in ACTIVE_STATUSES:
        return False
    now = utcnow()
    if s.student.group and s.student.group.teacherless_enabled:
        start = as_utc(s.student.group.teacherless_start_at)
        end = as_utc(s.student.group.teacherless_end_at)
        # Teacherless rejim faqat aniq vaqt oynasi bilan ochiladi.
        if not start or not end:
            return False
        # Har bir talaba o'z vaqti (slot)dan join_early_minutes oldin kira oladi, oyna tugaguncha.
        slot = as_utc(s.scheduled_at) - timedelta(minutes=settings.join_early_minutes)
        return max(start, slot) <= now < end
    return now >= as_utc(s.scheduled_at) - timedelta(minutes=settings.join_early_minutes)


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
