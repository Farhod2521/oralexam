import io
import uuid
from datetime import timedelta

import pytest
from docx import Document
from openpyxl import load_workbook

from app.db import SessionLocal
from app.models import ExamSession, Group, SessionStatus
from app.utils import utcnow


async def _add_sessions(world):
    """t1 uchun qo'shimcha suhbatlar: o'tgan (s2, boshqa fan, bekor) va kelgusi."""
    async with SessionLocal() as db:
        g2 = Group(name="11-B")
        db.add(g2)
        await db.flush()
        rows = [
            (world["s2"].id, "Adabiyot", utcnow() - timedelta(days=3), SessionStatus.cancelled),
            (world["s1"].id, "Ingliz tili", utcnow() - timedelta(days=10), SessionStatus.finished),
            (world["s1"].id, "Ingliz tili", utcnow() + timedelta(days=2), SessionStatus.scheduled),
        ]
        for student_id, subj, at, st in rows:
            sid = uuid.uuid4()
            db.add(ExamSession(id=sid, teacher_id=world["t1"].id, student_id=student_id, subject=subj,
                               scheduled_at=at, status=st, duration_min=20, room_name=f"exam-{sid}"))
        # boshqa o'qituvchining suhbati ro'yxatga tushmasligi kerak
        sid = uuid.uuid4()
        db.add(ExamSession(id=sid, teacher_id=world["t2"].id, student_id=world["s2"].id, subject="Tarix",
                           scheduled_at=utcnow() - timedelta(days=1), duration_min=20, room_name=f"exam-{sid}"))
        await db.commit()


@pytest.mark.asyncio
async def test_list_filters(client, world, login_as):
    await _add_sessions(world)
    h = await login_as("t1")

    async def get(qs: str):
        r = await client.get(f"/api/v1/teacher/sessions?{qs}", headers=h)
        assert r.status_code == 200, r.text
        return r.json()

    assert len(await get("scope=all")) == 4
    assert len(await get("scope=past")) == 2
    assert len(await get("scope=upcoming")) == 1
    assert [s["subject"] for s in await get("scope=all&subject=Adabiyot")] == ["Adabiyot"]
    assert len(await get("scope=all&status=cancelled,finished")) == 2
    gid = str(world["group"].id)
    assert {s["student"]["full_name"] for s in await get(f"scope=all&group_id={gid}")} == {"Student One", "Student Two"}
    d = (utcnow() - timedelta(days=4)).date().isoformat()
    assert len(await get(f"scope=all&date_from={d}")) == 3
    d2 = (utcnow() - timedelta(days=5)).date().isoformat()
    assert len(await get(f"scope=all&date_to={d2}")) == 1
    r = await client.get("/api/v1/teacher/sessions?scope=all&status=bogus", headers=h)
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_filter_options(client, world, login_as):
    await _add_sessions(world)
    async with SessionLocal() as db:
        db.add(Group(name="BIKLr-26"))  # hali suhbati yo'q guruh ham filtrda chiqishi kerak
        await db.commit()
    r = await client.get("/api/v1/teacher/sessions/filters", headers=await login_as("t1"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["subjects"] == ["Adabiyot", "Ingliz tili"]  # t2 ning "Tarix" fani yo'q
    names = [g["name"] for g in body["groups"]]
    assert "11-A" in names and "BIKLr-26" in names
    assert "cancelled" in body["statuses"]


@pytest.mark.asyncio
async def test_export_xlsx_docx(client, world, login_as):
    await _add_sessions(world)
    h = await login_as("t1")
    r = await client.get("/api/v1/teacher/sessions/export?fmt=xlsx&scope=all&tz_offset_min=-300", headers=h)
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert ".xlsx" in r.headers["content-disposition"]
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws["A4"].value == "№" and ws["A5"].value == 1
    assert ws.max_row == 4 + 4

    r = await client.get("/api/v1/teacher/sessions/export?fmt=docx&scope=all&subject=Adabiyot", headers=h)
    assert r.status_code == 200 and ".docx" in r.headers["content-disposition"]
    doc = Document(io.BytesIO(r.content))
    table = doc.tables[0]
    assert len(table.rows) == 2
    assert table.rows[1].cells[0].text == "1"
    assert table.rows[1].cells[6].text == "Bekor qilingan"
    assert "Fan/mavzu: Adabiyot" in doc.paragraphs[1].text

    r = await client.get("/api/v1/teacher/sessions/export?fmt=pdf", headers=h)
    assert r.status_code == 422
    # o'quvchi eksport qila olmaydi
    r = await client.get("/api/v1/teacher/sessions/export?fmt=xlsx", headers=await login_as("s1"))
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_delete_session(client, world, login_as):
    await _add_sessions(world)
    h = await login_as("t1")
    sid = str(world["session"].id)
    # boshqa o'qituvchi va o'quvchi o'chira olmaydi
    assert (await client.delete(f"/api/v1/sessions/{sid}", headers=await login_as("t2"))).status_code == 403
    assert (await client.delete(f"/api/v1/sessions/{sid}", headers=await login_as("s1"))).status_code == 403
    r = await client.delete(f"/api/v1/sessions/{sid}", headers=h)
    assert r.status_code == 200, r.text
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=h)).status_code == 404
    # o'tgan (tugagan va bekor qilingan) suhbatlar ham o'chiriladi
    rows = (await client.get("/api/v1/teacher/sessions?scope=all", headers=h)).json()
    for s in rows:
        if s["status"] in ("finished", "cancelled"):
            r = await client.delete(f"/api/v1/sessions/{s['id']}", headers=h)
            assert r.status_code == 200, r.text
    left = {s["status"] for s in (await client.get("/api/v1/teacher/sessions?scope=all", headers=h)).json()}
    assert left == {"scheduled"}


@pytest.mark.asyncio
async def test_delete_finished_with_events_and_files(client, world, login_as, monkeypatch):
    from sqlalchemy import func, select

    from app.models import Marker, MarkerKind, ProctorEvent, Recording, RecordingKind, RecordingStatus
    from app.services import storage

    removed: list[str] = []
    monkeypatch.setattr(storage, "remove_prefix", lambda prefix: removed.append(prefix) or 1)
    sid = world["session"].id
    async with SessionLocal() as db:
        s = await db.get(ExamSession, sid)
        s.status = SessionStatus.finished
        db.add(ProctorEvent(session_id=sid, client_event_id="e1", type="gaze_away", started_at=utcnow(),
                            screenshot_key=f"sessions/{sid}/events/x.jpg"))
        db.add(Recording(session_id=sid, kind=RecordingKind.composite, status=RecordingStatus.complete,
                         s3_key=f"sessions/{sid}/composite.mp4"))
        db.add(Marker(session_id=sid, kind=MarkerKind.bookmark))
        await db.commit()
    r = await client.delete(f"/api/v1/sessions/{sid}", headers=await login_as("t1"))
    assert r.status_code == 200, r.text
    assert removed == [f"sessions/{sid}/"]
    async with SessionLocal() as db:
        for model in (ProctorEvent, Recording, Marker):
            n = (await db.execute(select(func.count()).select_from(model).where(model.session_id == sid))).scalar_one()
            assert n == 0, model


@pytest.mark.asyncio
async def test_delete_blocked_while_live(client, world, login_as):
    async with SessionLocal() as db:
        s = await db.get(ExamSession, world["session"].id)
        s.status = SessionStatus.in_progress
        await db.commit()
    r = await client.delete(f"/api/v1/sessions/{world['session'].id}", headers=await login_as("t1"))
    assert r.status_code == 409 and r.json()["code"] == "not_deletable"
