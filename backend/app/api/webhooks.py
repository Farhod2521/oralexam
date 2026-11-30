"""LiveKit webhook'lari: ishtirokchilar, Egress holati."""

import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from livekit import api
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db import get_db
from app.models import (
    ExamSession,
    ProctorEvent,
    Recording,
    RecordingStatus,
    SessionStatus,
    Severity,
)
from app.services import livekit_service as lks
from app.services import presence
from app.services.audit import audit
from app.services.queue import enqueue
from app.services.sessions import recompute_score, refresh_review_ready, start_recordings
from app.utils import ms_between, utcnow

router = APIRouter(tags=["webhooks"])
log = logging.getLogger(__name__)

MAX_EGRESS_ATTEMPTS = 3


def _ns_to_dt(ns: int) -> datetime | None:
    if not ns:
        return None
    return datetime.fromtimestamp(ns / 1e9, tz=timezone.utc)


async def _session_by_room(db: AsyncSession, room: str) -> ExamSession | None:
    if not room or not room.startswith("exam-"):
        return None
    return (await db.execute(select(ExamSession).where(ExamSession.room_name == room))).scalar_one_or_none()


@router.post("/webhooks/livekit")
async def livekit_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    body = (await request.body()).decode()
    auth = request.headers.get("Authorization", "")
    try:
        event = lks.webhook_receiver().receive(body, auth)
    except Exception as e:  # noqa: BLE001
        log.warning("Webhook imzosi noto'g'ri: %s", e)
        raise AppError(401, "bad_signature", "Webhook imzosi noto'g'ri")
    await handle_event(db, event)
    await db.commit()
    return {"ok": True}


async def handle_event(db: AsyncSession, event) -> None:
    kind = event.event
    if kind in ("participant_joined", "participant_left"):
        await _participant(db, event, joined=kind == "participant_joined")
    elif kind in ("egress_started", "egress_updated", "egress_ended"):
        await _egress(db, event.egress_info)
    elif kind == "track_published":
        await _maybe_start_teacherless(db, event)
    elif kind == "track_unpublished":
        await _track_unpublished(db, event)


async def _participant(db: AsyncSession, event, joined: bool) -> None:
    s = await _session_by_room(db, event.room.name)
    if not s:
        return
    ident = event.participant.identity
    now = utcnow()
    if ident == lks.student_identity(s.student_id):
        s.student_connected = joined
        s.student_last_seen = now
        if joined and s.status == SessionStatus.scheduled:
            s.status = SessionStatus.waiting
        if joined:
            await _maybe_start_teacherless(db, s)
        if s.status == SessionStatus.in_progress:
            if not joined:
                db.add(ProctorEvent(
                    session_id=s.id, client_event_id=f"srv-disc-{uuid.uuid4().hex[:20]}", type="disconnected",
                    severity=Severity.warning, started_at=now, ended_at=None, duration_ms=0, source="server",
                    meta={"reason": "participant_left"},
                ))
            else:
                open_ev = (
                    await db.execute(
                        select(ProctorEvent).where(
                            ProctorEvent.session_id == s.id,
                            ProctorEvent.type == "disconnected",
                            ProctorEvent.ended_at.is_(None),
                        )
                    )
                ).scalars().all()
                for e in open_ev:
                    e.ended_at = now
                    e.duration_ms = ms_between(e.started_at, now) or 0
            await db.flush()
            await recompute_score(db, s)
        if not joined:
            await presence.clear_device(s.id, s.student_id)
    elif ident == lks.teacher_identity(s.teacher_id):
        s.teacher_connected = joined


async def _maybe_start_teacherless(db: AsyncSession, event_or_session) -> None:
    """Student kamera track'i paydo bo'lgach teacherless sessiyani avtomatik boshlaydi."""
    if isinstance(event_or_session, ExamSession):
        s = event_or_session
    else:
        s = await _session_by_room(db, getattr(getattr(event_or_session, "room", None), "name", ""))
    if not s or s.status not in (SessionStatus.scheduled, SessionStatus.waiting):
        return
    if not s.student.group or not s.student.group.teacherless_enabled or not s.ticket_id or not s.questions:
        return
    video, audio = await lks.find_student_tracks(s.room_name, s.student_id)
    if not video:
        return
    existing = (await db.execute(select(Recording).where(Recording.session_id == s.id))).scalars().all()
    if existing:
        return
    try:
        await start_recordings(db, s)
    except Exception as e:  # noqa: BLE001
        log.warning("Teacherless recording start failed for %s: %s", s.id, e)
        return
    now = utcnow()
    s.status = SessionStatus.in_progress
    s.started_at = now
    s.recording_started_at = now
    await audit(db, "teacherless_session_started", actor_id=s.student_id, entity_type="session", entity_id=s.id)
    await db.flush()


async def _track_unpublished(db: AsyncSession, event) -> None:
    """O'quvchi track'i yo'qolsa (kamera/mikrofon) — server tomonida ham log."""
    s = await _session_by_room(db, event.room.name)
    if not s or s.status != SessionStatus.in_progress:
        return
    if event.participant.identity != lks.student_identity(s.student_id):
        return
    src = event.track.source
    if src == api.TrackSource.CAMERA:
        t = "camera_off"
    elif src == api.TrackSource.MICROPHONE:
        t = "mic_off"
    else:
        return
    now = utcnow()
    db.add(ProctorEvent(
        session_id=s.id, client_event_id=f"srv-trk-{uuid.uuid4().hex[:20]}", type=t, severity=Severity.critical,
        started_at=now, ended_at=now, duration_ms=0, source="server", meta={"reason": "track_unpublished"},
    ))
    await db.flush()
    await recompute_score(db, s)


async def _egress(db: AsyncSession, info) -> None:
    rec = (await db.execute(select(Recording).where(Recording.egress_id == info.egress_id))).scalar_one_or_none()
    if not rec:
        return
    s = await db.get(ExamSession, rec.session_id)
    st = info.status
    if st in (api.EgressStatus.EGRESS_STARTING,):
        rec.status = RecordingStatus.starting
    elif st == api.EgressStatus.EGRESS_ACTIVE:
        rec.status = RecordingStatus.active
        started = _ns_to_dt(info.started_at)
        if started:
            rec.started_at = started
            if rec.kind.value == "composite" and rec.part == 1 and s:
                s.recording_started_at = started
    elif st == api.EgressStatus.EGRESS_COMPLETE or st == api.EgressStatus.EGRESS_LIMIT_REACHED:
        rec.status = RecordingStatus.complete
        rec.ended_at = _ns_to_dt(info.ended_at) or utcnow()
        files = list(info.file_results) or ([info.file] if info.HasField("file") else [])
        if files:
            f = files[0]
            rec.duration_ms = int(f.duration / 1e6) if f.duration else None
            rec.size_bytes = int(f.size) if f.size else None
            fstart = _ns_to_dt(f.started_at)
            if fstart:
                rec.started_at = fstart  # faylning haqiqiy boshlanishi (har bir yozuv uchun)
            # Fayl aslida qachon boshlangan bo'lsa, offsetlar shunga nisbatan hisoblanadi
            if fstart and s and rec.kind.value == "composite" and rec.part == 1:
                s.recording_started_at = fstart
    elif st in (api.EgressStatus.EGRESS_FAILED, api.EgressStatus.EGRESS_ABORTED):
        rec.status = RecordingStatus.failed
        rec.error = info.error or "egress failed"
        rec.ended_at = utcnow()
        await audit(db, "egress_failed", entity_type="session", entity_id=rec.session_id,
                    data={"kind": rec.kind.value, "egress_id": rec.egress_id, "error": rec.error, "attempt": rec.attempts})
        if s and s.status == SessionStatus.in_progress and rec.attempts < MAX_EGRESS_ATTEMPTS:
            await enqueue("retry_egress", str(s.id), rec.kind.value, defer_s=3)
    if s:
        await refresh_review_ready(db, s)
