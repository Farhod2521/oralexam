import pytest

from app.db import SessionLocal
from app.models import User
from app.utils import normalize_phone

from conftest import PHONES


@pytest.mark.asyncio
async def test_login_and_me(client, world, login_as):
    h = await login_as("t1")
    r = await client.get("/api/v1/auth/me", headers=h)
    assert r.status_code == 200
    assert r.json()["role"] == "teacher"


@pytest.mark.asyncio
async def test_wrong_password(client, world):
    r = await client.post("/api/v1/auth/login", json={"username": "t1", "password": "nope"})
    assert r.status_code == 401
    assert r.json()["code"] == "invalid_credentials"


@pytest.mark.asyncio
async def test_rate_limit(client, world):
    codes = []
    for _ in range(12):
        r = await client.post("/api/v1/auth/login", json={"username": "s2", "password": "bad"})
        codes.append(r.status_code)
    assert 429 in codes


@pytest.mark.asyncio
async def test_refresh_rotation(client, world):
    r = await client.post("/api/v1/auth/login", json={"username": "s1", "password": "secret123"})
    assert r.status_code == 200
    r2 = await client.post("/api/v1/auth/refresh")
    assert r2.status_code == 200
    assert r2.json()["access_token"]


@pytest.mark.asyncio
async def test_must_change_password(client, world, login_as):
    async with SessionLocal() as db:
        u = await db.get(User, world["s2"].id)
        u.must_change_password = True
        await db.commit()
    h = await login_as("s2")
    r = await client.get("/api/v1/me/sessions", headers=h)
    assert r.status_code == 403 and r.json()["code"] == "password_change_required"
    r = await client.post("/api/v1/auth/change-password", headers=h,
                          json={"old_password": "secret123", "new_password": "newpass123"})
    assert r.status_code == 200
    h2 = {"Authorization": f"Bearer {r.json()['access_token']}"}
    r = await client.get("/api/v1/me/sessions", headers=h2)
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_blocked_user(client, world):
    async with SessionLocal() as db:
        u = await db.get(User, world["s2"].id)
        u.is_active = False
        await db.commit()
    r = await client.post("/api/v1/auth/login", json={"username": "s2", "password": "secret123"})
    assert r.status_code == 403


def test_normalize_phone():
    assert normalize_phone("+998 90 123-45-67") == "+998901234567"
    assert normalize_phone("998901234567") == "+998901234567"
    assert normalize_phone("90 123 45 67") == "+998901234567"
    assert normalize_phone("(90) 123 45 67") == "+998901234567"
    assert normalize_phone("+7 912 345 67 89") == "+79123456789"
    for bad in ("", "abc", "12345", "+99890123456", "+9989012345678", "901234567a", "8 901 234 56 78"):
        assert normalize_phone(bad) is None, bad


@pytest.mark.asyncio
async def test_login_phone_formats(client, world):
    # Telefon raqami bor foydalanuvchi login o'rniga raqam bilan ham kiradi (turli yozuvda)
    for raw in ("+998 90 222 22 01", "998902222201", "90 222-22-01"):
        r = await client.post("/api/v1/auth/login", json={"username": raw, "password": "secret123"})
        assert r.status_code == 200, (raw, r.text)
        assert r.json()["user"]["phone"] == "+998902222201"


@pytest.mark.asyncio
async def test_login_by_username(client, world):
    # Login katta-kichik harfga sezgir emas
    r = await client.post("/api/v1/auth/login", json={"username": "S1", "password": "secret123"})
    assert r.status_code == 200 and r.json()["user"]["username"] == "s1"
    r = await client.post("/api/v1/auth/login", json={"username": "nobody", "password": "secret123"})
    assert r.status_code == 401 and r.json()["detail"] == "Login yoki parol noto'g'ri"
    r = await client.post("/api/v1/auth/login", json={"phone": "s1", "password": "secret123"})
    assert r.status_code == 422
