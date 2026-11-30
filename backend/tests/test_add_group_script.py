import pytest
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import Group, Role, User
from scripts import add_biao26


def test_nice_name():
    assert add_biao26.nice_name("ASQAROVA AZIZA ULUG'BEK QIZI") == "Asqarova Aziza Ulug'bek qizi"
    assert add_biao26.nice_name("MASHARIPOV SAN'ATBEK UMARBEK O'G'LI") == "Masharipov San'atbek Umarbek o'g'li"


@pytest.mark.asyncio
async def test_add_biao26(client, world):
    await add_biao26.main()
    await add_biao26.main()  # qayta ishga tushirish — takror yaratmaydi
    async with SessionLocal() as db:
        g = (await db.execute(select(Group).where(Group.name == "BIAo'-26"))).scalar_one()
        n = (await db.execute(select(func.count()).select_from(User).where(User.group_id == g.id))).scalar_one()
        assert n == 17
        t = (await db.execute(select(User).where(User.username == "kuchkarov"))).scalar_one()
        assert t.role == Role.teacher and not t.must_change_password
    r = await client.post("/api/v1/auth/login", json={"username": "student-1", "password": "student-1"})
    assert r.status_code == 200 and r.json()["user"]["full_name"] == "Abidjanova Shohida Alisherovna"
    assert r.json()["user"]["must_change_password"] is False
    r = await client.post("/api/v1/auth/login", json={"username": "student-17", "password": "student-17"})
    assert r.status_code == 200
    r = await client.post("/api/v1/auth/login", json={"username": "kuchkarov", "password": "12345678"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "teacher"
