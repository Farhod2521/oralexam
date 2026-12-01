import io
import zipfile
from datetime import datetime, timedelta, timezone

import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import select

from app.core.security import hash_password
from app.db import SessionLocal
from app.models import ExamSession, SessionStatus, User
from app.utils import as_utc


@pytest.mark.asyncio
async def test_save_window_schedules_15_min_slots(client, world, login_as):
    h = await login_as("t1")
    gid = world["group"].id
    start = datetime(2030, 1, 10, 4, 0, tzinfo=timezone.utc)
    # 2 talaba × 15 daqiqa = 30 daqiqa; 20 daqiqalik oyna yetmaydi
    r = await client.patch(f"/api/v1/teacher/groups/{gid}/teacherless", headers=h, json={
        "enabled": False, "start_at": start.isoformat(), "end_at": (start + timedelta(minutes=20)).isoformat(),
        "schedule": True, "slot_minutes": 15})
    assert r.status_code == 400
    r = await client.patch(f"/api/v1/teacher/groups/{gid}/teacherless", headers=h, json={
        "enabled": False, "start_at": start.isoformat(), "end_at": (start + timedelta(minutes=30)).isoformat(),
        "schedule": True, "slot_minutes": 15})
    assert r.status_code == 200, r.text
    assert r.json()["scheduled_count"] == 2
    assert r.json()["teacherless_start_at"]  # o'chirilgan rejimda ham oyna saqlanadi

    rows = (await client.get(f"/api/v1/teacher/groups/{gid}/students", headers=h)).json()
    times = {x["username"]: as_utc(datetime.fromisoformat(x["scheduled_at"])) for x in rows}
    assert times == {"s1": start, "s2": start + timedelta(minutes=15)}

    async with SessionLocal() as db:
        ss = (await db.execute(select(ExamSession).where(ExamSession.teacher_id == world["t1"].id))).scalars().all()
        assert len(ss) == 2  # s1 ning mavjud suhbati ko'chirildi, s2 ga yangisi yaratildi
        assert all(s.duration_min == 15 for s in ss)
        s1 = next(s for s in ss if s.student_id == world["s1"].id)
        s1.status = SessionStatus.finished
        await db.commit()

    # Qayta saqlash: topshirgan talaba slot egallamaydi
    r = await client.patch(f"/api/v1/teacher/groups/{gid}/teacherless", headers=h, json={
        "enabled": False, "start_at": start.isoformat(), "end_at": None, "schedule": True})
    assert r.json()["scheduled_count"] == 1
    rows = (await client.get(f"/api/v1/teacher/groups/{gid}/students", headers=h)).json()
    s2 = next(x for x in rows if x["username"] == "s2")
    assert as_utc(datetime.fromisoformat(s2["scheduled_at"])) == start


@pytest.mark.asyncio
async def test_credentials_zip_and_restore(client, world, login_as, tmp_path):
    async with SessionLocal() as db:
        s1 = await db.get(User, world["s1"].id)
        s1.password_hash = hash_password("654321")
        await db.commit()
    wb = Workbook()
    wb.active.append(["F.I.Sh.", "Rol", "Guruh", "Login", "Parol", "Telefon"])
    wb.active.append(["Student One", "O'quvchi", "11-A", "s1", "654321", ""])
    wb.active.append(["Student Two", "O'quvchi", "11-A", "s2", "000000", ""])  # mos kelmaydi
    path = tmp_path / "logins.xlsx"
    wb.save(path)

    import argparse
    from scripts import restore_passwords
    await restore_passwords.main(argparse.Namespace(files=[str(path)], reset_missing=False, groups=None, reset_groups=None))

    r = await client.get("/api/v1/teacher/groups/credentials.zip", headers=await login_as("t1"))
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    assert zf.namelist() == ["11-A.xlsx"]
    ws = load_workbook(io.BytesIO(zf.read("11-A.xlsx"))).active
    rows = {row[2]: row[3] for row in ws.iter_rows(values_only=True) if row and row[0] and isinstance(row[0], int)}
    assert rows["s1"] == "654321"
    assert "saqlanmagan" in rows["s2"]

    # O'quvchi parolni o'zi almashtirsa, saqlangan parol tozalanadi
    h = await login_as("s1", "654321")
    r = await client.post("/api/v1/auth/change-password", headers=h,
                          json={"old_password": "654321", "new_password": "newpass123"})
    assert r.status_code == 200, r.text
    async with SessionLocal() as db:
        assert (await db.get(User, world["s1"].id)).plain_password is None


@pytest.mark.asyncio
async def test_reset_groups_gives_6_digit_passwords(world):
    import argparse
    import re
    from scripts import restore_passwords
    await restore_passwords.main(argparse.Namespace(files=[], reset_missing=False, groups=None, reset_groups="11-a"))
    async with SessionLocal() as db:
        for key in ("s1", "s2"):
            u = await db.get(User, world[key].id)
            assert re.fullmatch(r"[1-9]\d{5}", u.plain_password)
