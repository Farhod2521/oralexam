import pytest
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.models import User
from app.services import telegram_bot


@pytest.fixture
def bot(monkeypatch):
    monkeypatch.setattr(settings, "telegram_bot_token", "123:abc")
    monkeypatch.setattr(settings, "cors_origins", "https://exam.example.uz")
    monkeypatch.setattr(telegram_bot, "_bot_username", "OnlineExamTestBot")
    sent = []

    async def fake_call(method, payload):
        sent.append((method, payload))
        return {}

    monkeypatch.setattr(telegram_bot, "call", fake_call)
    return sent


async def _hook(client, update):
    return await client.post("/api/v1/telegram/webhook", json=update,
                              headers={"X-Telegram-Bot-Api-Secret-Token": telegram_bot.webhook_secret()})


@pytest.mark.asyncio
async def test_register_via_telegram_and_auto_login(client, world, bot):
    gid = str(world["group"].id)
    groups = (await client.get("/api/v1/auth/register/groups")).json()
    assert any(g["id"] == gid for g in groups)
    found = (await client.get(f"/api/v1/auth/register/students?group_id={gid}&q=stud one")).json()
    assert [x["full_name"] for x in found] == ["Student One"]

    r = await client.post("/api/v1/auth/register/start", json={"student_id": found[0]["id"]})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    assert r.json()["bot_url"] == f"https://t.me/OnlineExamTestBot?start={token}"
    assert (await client.get(f"/api/v1/auth/register/status/{token}")).json()["status"] == "pending"

    # noto'g'ri secret — rad etiladi
    r = await client.post("/api/v1/telegram/webhook", json={}, headers={"X-Telegram-Bot-Api-Secret-Token": "x"})
    assert r.status_code == 401

    chat = {"id": 777, "type": "private"}
    await _hook(client, {"message": {"chat": chat, "text": f"/start {token}"}})
    assert bot[-1][1]["reply_markup"]["inline_keyboard"][0][0]["callback_data"] == f"reg:{token}"

    await _hook(client, {"callback_query": {"id": "1", "from": {"id": 777, "username": "s1tg"}, "data": f"reg:{token}"}})
    creds = next(p for m, p in bot if m == "sendMessage" and "Login" in p["text"])
    assert "s1" in creds["text"]
    async with SessionLocal() as db:
        u = (await db.execute(select(User).where(User.username == "s1"))).scalar_one()
        assert u.telegram_id == "777" and u.plain_password and u.plain_password in creds["text"]
    assert (await client.get(f"/api/v1/auth/register/status/{token}")).json()["status"] == "linked"

    # "Saytga kirish" — sayt ochiladigan bir martalik havola
    btn = creds["reply_markup"]["inline_keyboard"][0][0]
    assert btn["url"].startswith("https://exam.example.uz/tg-login?t=")
    t = btn["url"].split("t=", 1)[1]
    async with SessionLocal() as db:
        u = (await db.execute(select(User).where(User.username == "s1"))).scalar_one()
        u.must_change_password = True  # admin sozlamasi yoqilgan bo'lsa ham
        await db.commit()
    r = await client.post("/api/v1/auth/telegram/claim", json={"t": t})
    assert r.status_code == 200, r.text
    assert r.json()["access_token"] and r.json()["user"]["must_change_password"] is False
    # havola bir martalik
    assert (await client.post("/api/v1/auth/telegram/claim", json={"t": t})).status_code == 401
    # saytda kutib turgan sahifa ham kiradi
    body = (await client.get(f"/api/v1/auth/register/status/{token}")).json()
    assert body["status"] == "approved" and body["access_token"] and body["user"]["username"] == "s1"
    assert (await client.get(f"/api/v1/auth/register/status/{token}")).json()["status"] == "expired"

    # boshqa Telegram hisob shu talabani bog'lay olmaydi
    t2 = (await client.post("/api/v1/auth/register/start", json={"student_id": found[0]["id"]})).json()["token"]
    await _hook(client, {"callback_query": {"id": "4", "from": {"id": 999}, "data": f"reg:{t2}"}})
    async with SessionLocal() as db:
        u = (await db.execute(select(User).where(User.username == "s1"))).scalar_one()
        assert u.telegram_id == "777"
