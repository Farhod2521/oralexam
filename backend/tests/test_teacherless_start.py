from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, Group, Recording, RecordingKind, RecordingStatus, SessionStatus, Ticket
from app.services import livekit_service
from app.utils import utcnow


async def _teacherless(world, orphan: bool = False):
    async with SessionLocal() as db:
        g = await db.get(Group, world["group"].id)
        g.teacherless_enabled = True
        g.teacherless_start_at = utcnow() - timedelta(hours=1)
        g.teacherless_end_at = utcnow() + timedelta(hours=1)
        t = Ticket(group_id=g.id, number=3, questions=["Savol 1"])
        db.add(t)
        await db.flush()
        s = await db.get(ExamSession, world["session"].id)
        s.ticket_id = t.id
        s.scheduled_at = utcnow() - timedelta(minutes=1)
        s.status = SessionStatus.waiting
        if orphan:  # avvalgi muvaffaqiyatsiz urinishdan qolib ketgan yozuv
            db.add(Recording(session_id=s.id, kind=RecordingKind.composite, egress_id="EG_old",
                             status=RecordingStatus.starting, s3_key="k", part=1,
                             started_at=utcnow() - timedelta(minutes=10)))
        await db.commit()


@pytest.mark.asyncio
async def test_student_can_start_teacherless_despite_orphan_recording(client, world, login_as):
    await _teacherless(world, orphan=True)
    sid = world["session"].id
    r = await client.post(f"/api/v1/sessions/{sid}/start-teacherless", headers=await login_as("s1"))
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_progress" and r.json()["recording_started_at"]
    async with SessionLocal() as db:
        recs = (await db.execute(select(Recording).where(Recording.session_id == sid))).scalars().all()
    by_egress = {x.egress_id: x for x in recs}
    assert by_egress["EG_old"].status == RecordingStatus.failed
    assert {x.kind for x in recs if x.status == RecordingStatus.starting} == {RecordingKind.composite, RecordingKind.student_cam}
    # takror chaqirish xavfsiz
    r = await client.post(f"/api/v1/sessions/{sid}/start-teacherless", headers=await login_as("s1"))
    assert r.status_code == 200 and r.json()["status"] == "in_progress"


@pytest.mark.asyncio
async def test_failed_start_leaves_no_half_recording(client, world, login_as, monkeypatch):
    await _teacherless(world)
    stopped: list[str] = []

    async def boom(*a, **k):
        raise RuntimeError("egress band")

    async def stop(eid):
        stopped.append(eid)

    monkeypatch.setattr(livekit_service, "start_student_cam", boom)
    monkeypatch.setattr(livekit_service, "stop_egress", stop)
    sid = world["session"].id
    r = await client.post(f"/api/v1/sessions/{sid}/start-teacherless", headers=await login_as("s1"))
    assert r.status_code == 503 and r.json()["code"] == "recording_unavailable"
    assert len(stopped) == 1 and stopped[0].startswith("EG_comp_")  # boshlangan umumiy yozuv to'xtatildi
    async with SessionLocal() as db:
        assert (await db.execute(select(Recording).where(Recording.session_id == sid))).first() is None
        assert (await db.get(ExamSession, sid)).status == SessionStatus.waiting
