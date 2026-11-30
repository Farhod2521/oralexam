import re

import pytest
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import Group, Role, User
from scripts import add_biao26


def test_nice_name_and_login():
    assert add_biao26.nice_name("ASQAROVA AZIZA ULUG'BEK QIZI") == "Asqarova Aziza Ulug'bek qizi"
    assert add_biao26.nice_name("MASHARIPOV SAN'ATBEK UMARBEK O'G'LI") == "Masharipov San'atbek Umarbek o'g'li"
    assert add_biao26.student_login("Abidjanova Shohida Alisherovna", 1) == "ASH-2026121"
    assert add_biao26.student_login("Asqarova Aziza Ulug'bek qizi", 2) == "AA-2026122"
    assert add_biao26.student_login("O'ltiboyeva Chinora", 10) == "OCH-20261210"
    assert add_biao26.student_login("G'aniyev Bek", 3) == "GB-2026123"
    assert re.fullmatch(r"[1-9]\d{5}", add_biao26.new_password())


@pytest.mark.asyncio
async def test_add_biao26_and_migrate_old_logins(client, world):
    # Oldingi versiya yaratgan "student-1" va eski guruh nomi ("BIAo'-26") — yangi formatga o'tadi
    async with SessionLocal() as db:
        g = Group(name="BIAo'-26")
        db.add(g)
        await db.flush()
        db.add(User(role=Role.student, username="student-1", full_name="Abidjanova Shohida Alisherovna",
                    group_id=g.id, password_hash="x"))
        await db.commit()
    await add_biao26.main()
    await add_biao26.main()  # qayta — takror yaratmaydi
    async with SessionLocal() as db:
        groups = (await db.execute(select(Group).where(Group.name.like("BIAo%")))).scalars().all()
        assert len(groups) == 1
        n = (await db.execute(select(func.count()).select_from(User).where(User.group_id == groups[0].id))).scalar_one()
        assert n == 17
        logins = set((await db.execute(select(User.username).where(User.group_id == groups[0].id))).scalars().all())
        assert "ASH-2026121" in logins and "YM-20261217" in logins and "student-1" not in logins
        t = (await db.execute(select(User).where(User.username == "kuchkarov"))).scalar_one()
        assert t.role == Role.teacher and not t.must_change_password
    r = await client.post("/api/v1/auth/login", json={"username": "kuchkarov", "password": "12345678"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "teacher"
