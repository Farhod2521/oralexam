"""arq worker: Egress qayta urinish va eski yozuvlarni o'chirish (cron).

Ishga tushirish:  arq app.worker.WorkerSettings
"""

import logging
import uuid
from datetime import timedelta

from arq import cron
from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, Recording, RecordingKind, RecordingStatus, SessionCheck, SessionStatus
from app.services import storage
from app.services.audit import audit
from app.services.queue import redis_settings
from app.services.sessions import start_recordings
from app.services.settings_service import get_setting
from app.utils import utcnow

log = logging.getLogger("oralexam.worker")


async def retry_egress(ctx, session_id: str, kind: str) -> str:
    async with SessionLocal() as db:
        s = await db.get(ExamSession, uuid.UUID(session_id))
        if not s or s.status != SessionStatus.in_progress:
            return "skip: session not in progress"
        active = (
            await db.execute(
                select(Recording).where(
                    Recording.session_id == s.id,
                    Recording.kind == RecordingKind(kind),
                    Recording.status.in_([RecordingStatus.starting, RecordingStatus.active]),
                )
            )
        ).scalars().first()
        if active:
            return "skip: already recording"
        try:
            recs = await start_recordings(db, s, [RecordingKind(kind)])
            await audit(db, "egress_retried", entity_type="session", entity_id=s.id,
                        data={"kind": kind, "part": recs[0].part})
            await db.commit()
            return f"restarted part {recs[0].part}"
        except Exception as e:  # noqa: BLE001
            log.exception("Egress qayta urinish muvaffaqiyatsiz")
            await audit(db, "egress_failed", entity_type="session", entity_id=s.id,
                        data={"kind": kind, "error": f"retry: {e}"[:500]})
            await db.commit()
            return f"failed: {e}"


async def retention_cleanup(ctx) -> str:
    """Saqlash muddati o'tgan seanslarning video, screenshot va yuz suratlarini o'chiradi."""
    async with SessionLocal() as db:
        days = int((await get_setting(db, "retention"))["days"])
        cutoff = utcnow() - timedelta(days=days)
        sessions = (
            await db.execute(
                select(ExamSession).where(
                    ExamSession.ended_at.is_not(None), ExamSession.ended_at < cutoff,
                )
            )
        ).scalars().all()
        removed = 0
        for s in sessions:
            recs = (
                await db.execute(
                    select(Recording).where(Recording.session_id == s.id, Recording.status != RecordingStatus.deleted)
                )
            ).scalars().all()
            c = await db.get(SessionCheck, s.id)
            if not recs and not (c and c.face_photo_key):
                continue
            try:
                removed += storage.remove_prefix(f"sessions/{s.id}/")
            except Exception as e:  # noqa: BLE001
                log.error("O'chirib bo'lmadi %s: %s", s.id, e)
                continue
            for r in recs:
                r.status = RecordingStatus.deleted
            if c:
                c.face_photo_key = None
            await audit(db, "retention_deleted", entity_type="session", entity_id=s.id, data={"days": days})
        await db.commit()
        return f"deleted {removed} objects"


class WorkerSettings:
    functions = [retry_egress, retention_cleanup]
    cron_jobs = [cron(retention_cleanup, hour={3}, minute={0})]
    redis_settings = redis_settings()
    max_tries = 3
