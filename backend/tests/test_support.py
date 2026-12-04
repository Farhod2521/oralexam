import pytest
from sqlalchemy import select

from app.config import settings
from app.db import SessionLocal
from app.models import SupportQuestion, User
from app.services import telegram_bot

ADMIN_CHAT = 5550001


@pytest.fixture
def bot(monkeypatch):
    monkeypatch.setattr(settings, "telegram_bot_token", "123:abc")
    monkeypatch.setattr(settings, "admin_support", str(ADMIN_CHAT))
    monkeypatch.setattr(settings, "cors_origins", "https://exam.example.uz")
    sent = []

    async def fake_call(method, payload):
        sent.append((method, payload))
        return {"message_id": len(sent)}

    monkeypatch.setattr(telegram_bot, "call", fake_call)
    return sent


async def _hook(client, update):
    return await client.post("/api/v1/telegram/webhook", json=update,
                              headers={"X-Telegram-Bot-Api-Secret-Token": telegram_bot.webhook_secret()})


@pytest.mark.asyncio
async def test_question_answer_roundtrip(client, world, bot, login_as):
    async with SessionLocal() as db:
        u = (await db.execute(select(User).where(User.username == "s1"))).scalar_one()
        u.telegram_id = "777"
        await db.commit()
    h = await login_as("s1")
    r = await client.post("/api/v1/student/support", json={"text": "Bilet raqamini qanday tanlayman?"}, headers=h)
    assert r.status_code == 200, r.text
    qid = r.json()["id"]
    to_admin = bot[-1][1]
    assert to_admin["chat_id"] == str(ADMIN_CHAT) and f"#S{qid}" in to_admin["text"] and "Student One" in to_admin["text"]

    # reply'siz xabar — faqat ko'rsatma
    admin_chat = {"id": ADMIN_CHAT, "type": "private"}
    await _hook(client, {"message": {"message_id": 10, "chat": admin_chat, "text": "salom"}})
    assert "reply" in bot[-1][1]["text"]

    # admin reply qiladi
    await _hook(client, {"message": {
        "message_id": 11, "chat": admin_chat, "text": "Yozma ish biletingiz raqamini bosing",
        "reply_to_message": {"message_id": 5, "from": {"id": 1, "is_bot": True}, "text": to_admin["text"]},
    }})
    to_student = next(p for m, p in bot if p.get("chat_id") == "777")
    assert "Yozma ish biletingiz" in to_student["text"] and "Bilet raqamini" in to_student["text"]
    assert "Telegram'iga" in bot[-1][1]["text"]

    data = (await client.get("/api/v1/student/support", headers=h)).json()
    assert data["unread"] == 1 and data["items"][0]["answer"] == "Yozma ish biletingiz raqamini bosing"
    await client.post("/api/v1/student/support/seen", headers=h)
    assert (await client.get("/api/v1/student/support", headers=h)).json()["unread"] == 0

    # boshqa o'quvchi bu savolni ko'rmaydi
    h2 = await login_as("s2")
    assert (await client.get("/api/v1/student/support", headers=h2)).json()["items"] == []


@pytest.mark.asyncio
async def test_question_not_saved_when_telegram_fails(client, world, bot, login_as, monkeypatch):
    async def failing(method, payload):
        return None

    monkeypatch.setattr(telegram_bot, "call", failing)
    h = await login_as("s1")
    r = await client.post("/api/v1/student/support", json={"text": "Savol bor"}, headers=h)
    assert r.status_code == 502
    async with SessionLocal() as db:
        assert (await db.execute(select(SupportQuestion))).scalars().all() == []


@pytest.mark.asyncio
async def test_support_disabled_and_student_only(client, world, login_as, monkeypatch):
    monkeypatch.setattr(settings, "admin_support", "")
    h = await login_as("s1")
    assert (await client.get("/api/v1/student/support", headers=h)).json()["enabled"] is False
    assert (await client.post("/api/v1/student/support", json={"text": "Savol bor"}, headers=h)).status_code == 503
    ht = await login_as("t1")
    assert (await client.get("/api/v1/student/support", headers=ht)).status_code == 403
