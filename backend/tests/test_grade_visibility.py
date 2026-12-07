import pytest

from app.db import SessionLocal
from app.models import Decision, ExamSession, Grade, SessionStatus


@pytest.mark.asyncio
async def test_teacher_can_hide_grades_from_students(client, world, login_as):
    sid = world["session"].id
    async with SessionLocal() as db:
        s = await db.get(ExamSession, sid)
        s.status = SessionStatus.graded
        db.add(Grade(session_id=sid, score=5, scale_max=5, decision=Decision.accepted, graded_by=world["t1"].id))
        await db.commit()

    ht, hs = await login_as("t1"), await login_as("s1")
    assert (await client.get("/api/v1/teacher/grade-visibility", headers=ht)).json() == {"hidden": False}
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=hs)).json()["grade_score"] == 5

    r = await client.put("/api/v1/teacher/grade-visibility", headers=ht, json={"hidden": True})
    assert r.status_code == 200 and r.json() == {"hidden": True}
    body = (await client.get(f"/api/v1/sessions/{sid}", headers=hs)).json()
    assert body["grade_score"] is None and body["decision"] is None
    mine = (await client.get("/api/v1/me/sessions", headers=hs)).json()
    assert all(x["grade_score"] is None for x in mine)
    # O'qituvchi o'zi baholarni ko'rishda davom etadi
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=ht)).json()["grade_score"] == 5

    await client.put("/api/v1/teacher/grade-visibility", headers=ht, json={"hidden": False})
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=hs)).json()["grade_score"] == 5

    # O'quvchi bu sozlamani o'zgartira olmaydi
    r = await client.put("/api/v1/teacher/grade-visibility", headers=hs, json={"hidden": True})
    assert r.status_code == 403
