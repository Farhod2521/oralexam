import io
import zipfile

import pytest
from openpyxl import load_workbook

from app.db import SessionLocal
from app.models import Group, Role, User


@pytest.mark.asyncio
async def test_attendance_zip_per_group(client, world, login_as):
    async with SessionLocal() as db:
        g = Group(name="BIAr-26", language="ru")
        db.add(g)
        await db.flush()
        db.add(User(role=Role.student, username="r1", full_name="Петров Иван", password_hash="x", group_id=g.id))
        db.add(User(role=Role.student, username="r2", full_name="Blocked One", password_hash="x", group_id=g.id, is_active=False))
        db.add(Group(name="Bo'sh"))  # talabasiz guruh — ZIP'ga kirmaydi
        await db.commit()

    h = await login_as("t1")
    r = await client.get("/api/v1/teacher/groups/attendance.zip", headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    assert sorted(zf.namelist()) == ["11-A_davomat.xlsx", "BIAr-26_davomat.xlsx"]

    ws = load_workbook(io.BytesIO(zf.read("11-A_davomat.xlsx"))).active
    rows = [r for r in ws.iter_rows(values_only=True)]
    assert "11-A" in rows[0][0]
    assert rows[3][:3] == ("№", "Familiya Ism", "Guruh")
    assert [r[:3] for r in rows[4:]] == [(1, "Student One", "11-A"), (2, "Student Two", "11-A")]

    ws = load_workbook(io.BytesIO(zf.read("BIAr-26_davomat.xlsx"))).active
    rows = [r for r in ws.iter_rows(values_only=True)]
    assert rows[3][1] == "Фамилия Имя"
    assert [r[1] for r in rows[4:]] == ["Петров Иван"]  # bloklangan talaba kirmaydi

    hs = await login_as("s1")
    assert (await client.get("/api/v1/teacher/groups/attendance.zip", headers=hs)).status_code == 403
