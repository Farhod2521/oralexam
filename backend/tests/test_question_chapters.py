import pytest

from app.db import SessionLocal
from app.models import ExamSession, Marker, MarkerKind, SessionStatus
from app.utils import utcnow
from sqlalchemy import select


@pytest.mark.asyncio
async def test_student_starts_questions_in_order(client, world, login_as):
    sid = world["session"].id
    h = await login_as("s1")
    # suhbat boshlanmagan — ruxsat yo'q
    r = await client.post(f"/api/v1/sessions/{sid}/question-start", headers=h, json={"index": 0})
    assert r.status_code == 409
    async with SessionLocal() as db:
        s = await db.get(ExamSession, sid)
        s.status = SessionStatus.in_progress
        s.recording_started_at = utcnow()
        await db.commit()

    r = await client.post(f"/api/v1/sessions/{sid}/question-start", headers=h, json={"index": 0})
    assert r.status_code == 200, r.text
    assert r.json()["current_question"] == 0
    # takror bosish — yangi marker yaratilmaydi
    await client.post(f"/api/v1/sessions/{sid}/question-start", headers=h, json={"index": 0})
    r = await client.post(f"/api/v1/sessions/{sid}/question-start", headers=h, json={"index": 5})
    assert r.status_code == 400  # bunday savol yo'q

    st = (await client.get(f"/api/v1/sessions/{sid}/state", headers=h)).json()
    assert st["current_question"] == 0 and st["started_questions"] == [0]

    # o'qituvchi ham shu savolni belgilasa — takrorlanmaydi
    th = await login_as("t1")
    qid = (await client.get(f"/api/v1/sessions/{sid}/questions", headers=th)).json()[0]["id"]
    r = await client.post(f"/api/v1/sessions/{sid}/markers", headers=th, json={"kind": "question", "question_id": qid})
    assert r.status_code == 200
    async with SessionLocal() as db:
        n = (await db.execute(select(Marker).where(Marker.session_id == sid, Marker.kind == MarkerKind.question))).scalars().all()
        assert len(n) == 1
