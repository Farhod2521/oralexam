import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, SessionStatus, User
from app.services import telegram_bot
from app.utils import utcnow


@pytest.mark.asyncio
async def test_bulk_retake_reschedules_and_notifies(client, world, login_as, monkeypatch):
    # s2 — jarayonda qolib ketgan suhbat; s1 — rejalashtirilgan (world["session"])
    async with SessionLocal() as db:
        stuck_id = uuid.uuid4()
        db.add(ExamSession(id=stuck_id, teacher_id=world["t1"].id, student_id=world["s2"].id, subject="Fizika",
                           scheduled_at=utcnow() - timedelta(days=1), duration_min=20, room_name=f"exam-{stuck_id}",
                           status=SessionStatus.in_progress, started_at=utcnow() - timedelta(days=1)))
        (await db.get(User, world["s1"].id)).telegram_id = "555"
        await db.commit()

    sent: list[tuple[str, str]] = []

    async def fake_notice(u, subject, start, end, message):
        sent.append((u.username, message))
        return True

    monkeypatch.setattr(telegram_bot, "enabled", lambda: True)
    monkeypatch.setattr(telegram_bot, "send_retake_notice", fake_notice)

    h = await login_as("t1")
    r = await client.get("/api/v1/teacher/retake/candidates", headers=h)
    assert r.status_code == 200, r.text
    cands = {c["username"]: c for c in r.json()}
    assert set(cands) == {"s1", "s2"}
    assert cands["s1"]["telegram_linked"] and not cands["s2"]["telegram_linked"]

    start, end = utcnow() - timedelta(minutes=5), utcnow() + timedelta(hours=3)
    r = await client.post("/api/v1/teacher/retake/bulk", headers=h, json={
        "session_ids": [c["session_id"] for c in cands.values()],
        "start_at": start.isoformat(), "end_at": end.isoformat(), "message": "Ertaga keling",
    })
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["scheduled"] == 2 and out["telegram_sent"] == 1
    assert out["not_linked"] == ["Student Two"]
    assert sent == [("s1", "Ertaga keling")]

    # s1 suhbati yangi oynaga ko'chdi va o'quvchi hozir kira oladi
    r = await client.get(f"/api/v1/sessions/{world['session'].id}", headers=await login_as("s1"))
    body = r.json()
    assert body["can_enter"] and body["entry_closes_at"]

    # s2 ning qotib qolgan suhbati yopildi, o'rniga yangi rejalashtirilgani bor
    async with SessionLocal() as db:
        assert (await db.get(ExamSession, stuck_id)).status == SessionStatus.finished
    r = await client.get("/api/v1/me/sessions", headers=await login_as("s2"))
    pending = [s for s in r.json() if s["status"] == "scheduled"]
    assert len(pending) == 1 and pending[0]["can_enter"]


@pytest.mark.asyncio
async def test_single_retake_archives_old_session_with_video(client, world, login_as, monkeypatch):
    from app.models import Recording, RecordingKind, RecordingStatus
    from app.services import storage

    removed: list[str] = []
    monkeypatch.setattr(storage, "remove_prefix", lambda p: removed.append(p))
    old_id = world["session"].id
    async with SessionLocal() as db:
        s = await db.get(ExamSession, old_id)
        s.status, s.started_at, s.ended_at = SessionStatus.finished, utcnow(), utcnow()
        db.add(Recording(session_id=old_id, kind=RecordingKind.composite, status=RecordingStatus.complete,
                         s3_key=f"sessions/{old_id}/composite.mp4"))
        await db.commit()

    at = utcnow() + timedelta(days=1)
    r = await client.post(f"/api/v1/sessions/{old_id}/retake", headers=await login_as("t1"),
                          json={"scheduled_at": at.isoformat(), "duration_min": 20})
    assert r.status_code == 200, r.text
    new_id = r.json()["id"]
    assert new_id != str(old_id) and r.json()["status"] == "scheduled"
    assert removed == []  # video o'chirilmaydi
    async with SessionLocal() as db:
        old = await db.get(ExamSession, old_id)
        assert old is not None and old.archived_at is not None
        assert (await db.execute(select(Recording).where(Recording.session_id == old_id))).first() is not None

    # Ro'yxatlarda faqat yangi suhbat; eskisi talaba sahifasidagi "Arxiv"da, videosi bilan
    h = await login_as("t1")
    ids = [x["id"] for x in (await client.get("/api/v1/teacher/sessions?scope=all", headers=h)).json()]
    assert new_id in ids and str(old_id) not in ids
    mine = [x["id"] for x in (await client.get("/api/v1/me/sessions", headers=await login_as("s1"))).json()]
    assert mine == [new_id]
    hist = (await client.get(f"/api/v1/teacher/students/{world['s1'].id}/history", headers=h)).json()
    assert [x["session"]["id"] for x in hist["sessions"]] == [new_id]
    assert [x["session"]["id"] for x in hist["archive"]] == [str(old_id)]
    assert hist["archive"][0]["recordings"][0]["kind"] == "composite"
    # boshqa o'qituvchi bu talabaning t1 bilan suhbatlarini ko'rmaydi
    other = (await client.get(f"/api/v1/teacher/students/{world['s1'].id}/history", headers=await login_as("t2"))).json()
    assert other["sessions"] == [] and other["archive"] == []
    # arxivdagi suhbatga ikkinchi marta qayta topshirish belgilab bo'lmaydi
    r = await client.post(f"/api/v1/sessions/{old_id}/retake", headers=h,
                          json={"scheduled_at": at.isoformat(), "duration_min": 20})
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_bulk_retake_validation_and_ownership(client, world, login_as):
    sid = str(world["session"].id)
    now = utcnow()
    h = await login_as("t1")
    r = await client.post("/api/v1/teacher/retake/bulk", headers=h, json={
        "session_ids": [sid], "start_at": (now + timedelta(hours=2)).isoformat(), "end_at": (now + timedelta(hours=1)).isoformat(),
    })
    assert r.status_code == 400
    # boshqa o'qituvchining suhbati e'tiborsiz qoladi
    r = await client.post("/api/v1/teacher/retake/bulk", headers=await login_as("t2"), json={
        "session_ids": [sid], "start_at": now.isoformat(), "end_at": (now + timedelta(hours=1)).isoformat(),
    })
    assert r.status_code == 200 and r.json()["scheduled"] == 0
