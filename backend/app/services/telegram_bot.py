"""Telegram bot orqali o'quvchini ro'yxatdan o'tkazish va saytga kirgizish.

Oqim:
  1. Sayt: guruh + F.I.Sh. tanlanadi -> POST /auth/register/start -> token, t.me/<bot>?start=<token>
  2. Bot: /start <token> -> "✅ Ro'yxatdan o'tish" tugmasi
  3. Tugma -> Telegram hisob talabaga bog'lanadi, login/parol yuboriladi + "🚀 Saytga kirish" tugmasi
  4. "Saytga kirish" -> token holati "approved"; kutib turgan sayt sahifasi
     GET /auth/register/status/<token> orqali avtomatik kiradi (bir martalik).

Bitta talaba faqat bitta Telegram hisobga, bitta Telegram hisob faqat bitta talabaga bog'lanadi.
"""

from __future__ import annotations

import hashlib
import html
import json
import logging
import secrets
import uuid

import httpx
from sqlalchemy import select

from app.config import settings
from app.core.redis import get_redis
from app.core.security import generate_student_password, hash_password
from app.db import SessionLocal
from app.models import Role, User
from app.services.audit import audit

log = logging.getLogger(__name__)

REG_TTL = 15 * 60
REG_KEY = "tgreg:{}"
LOGIN_TTL = 30 * 60
LOGIN_KEY = "tglogin:{}"
_bot_username: str | None = None


def enabled() -> bool:
    return bool(settings.telegram_bot_token)


def _api(method: str) -> str:
    return f"https://api.telegram.org/bot{settings.telegram_bot_token}/{method}"


def site_url() -> str:
    return settings.cors_origins.split(",")[0].strip().rstrip("/")


def webhook_secret() -> str:
    return hashlib.sha256(f"{settings.telegram_bot_token}:{settings.jwt_secret}".encode()).hexdigest()[:48]


async def call(method: str, payload: dict) -> dict | None:
    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.post(_api(method), json=payload)
        body = r.json()
        if not body.get("ok"):
            log.warning("Telegram %s: %s", method, body.get("description"))
            return None
        return body.get("result")
    except Exception as e:  # noqa: BLE001
        log.error("Telegram %s xatosi: %s", method, e)
        return None


async def bot_username() -> str | None:
    global _bot_username
    if _bot_username is None and enabled():
        me = await call("getMe", {})
        _bot_username = (me or {}).get("username")
    return _bot_username


async def set_webhook() -> bool:
    if not (enabled() and settings.public_api_url.startswith("https://")):
        return False
    url = settings.public_api_url.rstrip("/") + "/api/v1/telegram/webhook"
    res = await call("setWebhook", {"url": url, "secret_token": webhook_secret(),
                                    "allowed_updates": ["message", "callback_query"], "drop_pending_updates": False})
    log.info("Telegram webhook: %s -> %s", url, "ok" if res is not None else "xato")
    return res is not None


# ---------------- ro'yxatdan o'tish tokenlari (Redis) ----------------
async def new_registration(student_id: uuid.UUID) -> str:
    token = secrets.token_urlsafe(24)
    await get_redis().set(REG_KEY.format(token), json.dumps({"student_id": str(student_id), "status": "pending"}), ex=REG_TTL)
    return token


async def get_registration(token: str) -> dict | None:
    if not token or len(token) > 64:
        return None
    raw = await get_redis().get(REG_KEY.format(token))
    return json.loads(raw) if raw else None


async def update_registration(token: str, **fields) -> None:
    r = get_redis()
    key = REG_KEY.format(token)
    raw = await r.get(key)
    if not raw:
        return
    data = {**json.loads(raw), **fields}
    ttl = await r.ttl(key)
    await r.set(key, json.dumps(data), ex=max(ttl, 60))


async def consume_registration(token: str) -> None:
    await get_redis().delete(REG_KEY.format(token))


async def new_login_link(student_id: uuid.UUID, reg_token: str | None = None) -> str:
    """Botdagi "Saytga kirish" tugmasi uchun bir martalik kirish havolasi tokeni."""
    tok = secrets.token_urlsafe(24)
    await get_redis().set(LOGIN_KEY.format(tok), json.dumps({"student_id": str(student_id), "reg": reg_token}), ex=LOGIN_TTL)
    return tok


async def claim_login_link(tok: str) -> dict | None:
    if not tok or len(tok) > 64:
        return None
    r = get_redis()
    key = LOGIN_KEY.format(tok)
    raw = await r.get(key)
    if not raw or not await r.delete(key):  # bir martalik
        return None
    return json.loads(raw)


async def _login_kb(u: User, reg_token: str | None = None) -> dict:
    """"Saytga kirish" — bosilganda sayt ochiladi va talaba darhol kiradi."""
    tok = await new_login_link(u.id, reg_token)
    url = f"{site_url()}/tg-login?t={tok}"
    if url.startswith("https://"):
        return _kb([{"text": "🚀 Saytga kirish", "url": url}])
    return _kb([{"text": "🚀 Saytga kirish", "callback_data": f"login:{reg_token}"}] if reg_token else [])


# ---------------- xabarlar ----------------
def _kb(*rows: list[dict]) -> dict:
    return {"inline_keyboard": [r for r in rows if r]}


def _url_btn(text: str, path: str) -> list[dict]:
    url = site_url() + path
    return [{"text": text, "url": url}] if url.startswith("https://") else []


def _who(u: User) -> str:
    g = f"\n👥 Guruh: <b>{html.escape(u.group.name)}</b>" if u.group else ""
    return f"👤 <b>{html.escape(u.full_name)}</b>{g}"


def _creds_text(u: User) -> str:
    return (
        "✅ <b>Siz ro'yxatdan o'tdingiz!</b>\n\n"
        f"{_who(u)}\n\n"
        f"🔑 Login: <code>{html.escape(u.username)}</code>\n"
        f"🔒 Parol: <code>{html.escape(u.plain_password or '')}</code>\n\n"
        "👇 «🚀 Saytga kirish» tugmasini bosing — sayt ochiladi va darhol kirasiz.\n"
        "ℹ️ Keyin ham shu login va parol bilan kirishingiz mumkin."
    )


async def send(chat_id: int | str, text: str, kb: dict | None = None) -> None:
    payload = {"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
    if kb:
        payload["reply_markup"] = kb
    await call("sendMessage", payload)


RETAKE_TEXT = {
    "uz": {"title": "🔁 <b>Qayta topshirish</b>", "subject": "📚 Fan", "time": "🗓 Vaqt", "btn": "🌐 Saytga kirish",
           "hint": "⏳ Shu oraliqda saytga kirib, suhbatni topshiring."},
    "ru": {"title": "🔁 <b>Пересдача</b>", "subject": "📚 Предмет", "time": "🗓 Время", "btn": "🌐 Войти на сайт",
           "hint": "⏳ Зайдите на сайт и сдайте собеседование в этот промежуток."},
}


async def send_retake_notice(u: User, subject: str, start, end, message: str, reason: str | None = None) -> bool:
    """Qayta topshirish haqida talabaning shaxsiy Telegramiga xabar. Yuborilsa True."""
    from app.services.telegram import TASHKENT

    if not (enabled() and u.telegram_id):
        return False
    L = RETAKE_TEXT["ru" if u.group and u.group.language == "ru" else "uz"]
    a, b = start.astimezone(TASHKENT), end.astimezone(TASHKENT)
    when = f"{a:%d.%m.%Y %H:%M} — " + (f"{b:%H:%M}" if a.date() == b.date() else f"{b:%d.%m.%Y %H:%M}")
    lines = [L["title"], "", _who(u), f"{L['subject']}: {html.escape(subject)}", f"{L['time']}: <b>{when}</b>"]
    if reason:
        lines += ["", html.escape(reason)]
    if message.strip():
        lines += ["", "💬 " + html.escape(message.strip())]
    lines += ["", L["hint"]]
    payload = {"chat_id": u.telegram_id, "text": "\n".join(lines)[:4096], "parse_mode": "HTML",
               "disable_web_page_preview": True}
    btn = _url_btn(L["btn"], "/student")
    if btn:
        payload["reply_markup"] = _kb(btn)
    return await call("sendMessage", payload) is not None


async def _ensure_password(u: User) -> None:
    if not u.plain_password:
        pw = generate_student_password()
        u.password_hash = hash_password(pw)
        u.plain_password = pw


async def _student_by_tg(db, chat_id: str) -> User | None:
    return (await db.execute(select(User).where(User.telegram_id == chat_id))).scalar_one_or_none()


# ---------------- update'larni qayta ishlash ----------------
async def handle_update(update: dict) -> None:
    if "callback_query" in update:
        await _on_callback(update["callback_query"])
    elif "message" in update:
        await _on_message(update["message"])


async def _on_message(msg: dict) -> None:
    from app.services import support  # aylanma importdan qochish

    if await support.handle_admin_message(msg):  # ADMIN_SUPPORT: o'quvchi savollariga javob
        return
    chat = msg.get("chat") or {}
    if chat.get("type") != "private":
        return
    chat_id = str(chat.get("id"))
    text = (msg.get("text") or "").strip()
    if not text.startswith("/start"):
        await send(chat_id, "ℹ️ Ro'yxatdan o'tish yoki kirish uchun saytdagi «Telegram orqali» tugmasini bosing."
                            f"\n\n🆔 Telegram ID: <code>{chat_id}</code>",
                   _kb(_url_btn("🌐 Saytni ochish", "/register")))
        return
    token = text.split(maxsplit=1)[1].strip() if " " in text else ""
    async with SessionLocal() as db:
        linked = await _student_by_tg(db, chat_id)
        if not token:
            if linked:
                await _ensure_password(linked)
                linked.must_change_password = False
                await db.commit()
                await send(chat_id, _creds_text(linked), await _login_kb(linked))
            else:
                await send(chat_id, "👋 <b>Assalomu alaykum!</b> Bu OnlineExam boti.\n\n"
                                    "📝 Ro'yxatdan o'tish uchun saytda guruhingiz va ismingizni tanlab, "
                                    "«Telegram orqali ro'yxatdan o'tish» tugmasini bosing.\n\n"
                                    f"🆔 Telegram ID: <code>{chat_id}</code> (o'qituvchilar — adminga yuboring)",
                           _kb(_url_btn("🌐 Ro'yxatdan o'tish", "/register")))
            return
        reg = await get_registration(token)
        if not reg:
            await send(chat_id, "⏳ Havola eskirgan. Saytda qaytadan «Telegram orqali» tugmasini bosing.",
                       _kb(_url_btn("🌐 Saytni ochish", "/register")))
            return
        u = await db.get(User, uuid.UUID(reg["student_id"]))
        if not u or u.role != Role.student or not u.is_active:
            await send(chat_id, "❌ Talaba topilmadi yoki bloklangan. O'qituvchingizga murojaat qiling.")
            return
        if u.telegram_id and u.telegram_id != chat_id:
            await send(chat_id, f"{_who(u)}\n\n⛔ Bu talaba boshqa Telegram hisobiga bog'langan.\n"
                                "Agar bu siz bo'lsangiz — o'qituvchingizga murojaat qiling.")
            return
        if linked and linked.id != u.id:
            await send(chat_id, f"⛔ Sizning Telegram hisobingiz boshqa talabaga bog'langan:\n{_who(linked)}\n\n"
                                "Xato bo'lsa — o'qituvchingizga murojaat qiling.")
            return
        if u.telegram_id == chat_id:  # avval bog'langan — darhol login/parol va kirish tugmasi
            await _ensure_password(u)
            u.must_change_password = False
            await db.commit()
            await update_registration(token, status="linked", chat_id=chat_id)
            await send(chat_id, _creds_text(u), await _login_kb(u, token))
            return
        await send(chat_id, f"{_who(u)}\n\n❓ Bu sizmisiz? Ro'yxatdan o'tish uchun tugmani bosing.",
                   _kb([{"text": "✅ Ro'yxatdan o'tish", "callback_data": f"reg:{token}"}]))


async def _on_callback(cq: dict) -> None:
    data = cq.get("data") or ""
    chat_id = str((cq.get("from") or {}).get("id"))
    tg_username = (cq.get("from") or {}).get("username")
    action, _, token = data.partition(":")
    answer = {"callback_query_id": cq.get("id")}
    reg = await get_registration(token)
    if not reg:
        await call("answerCallbackQuery", {**answer, "text": "⏳ Havola eskirgan. Saytda qaytadan boshlang.", "show_alert": True})
        return
    async with SessionLocal() as db:
        u = await db.get(User, uuid.UUID(reg["student_id"]))
        if not u:
            await call("answerCallbackQuery", {**answer, "text": "Talaba topilmadi"})
            return
        if action == "reg":
            linked = await _student_by_tg(db, chat_id)
            if (u.telegram_id and u.telegram_id != chat_id) or (linked and linked.id != u.id):
                await call("answerCallbackQuery", {**answer, "show_alert": True,
                                                   "text": "⛔ Bu talaba yoki Telegram hisob allaqachon boshqasiga bog'langan."})
                return
            u.telegram_id = chat_id
            u.telegram_username = tg_username
            await _ensure_password(u)
            u.must_change_password = False  # parol botda berildi — qayta almashtirish talab qilinmaydi
            await audit(db, "telegram_registered", actor_id=u.id, entity_type="user", entity_id=u.id,
                        data={"telegram_id": chat_id, "username": tg_username})
            await db.commit()
            await update_registration(token, status="linked", chat_id=chat_id)
            await call("answerCallbackQuery", {**answer, "text": "✅ Ro'yxatdan o'tdingiz"})
            await send(chat_id, _creds_text(u), await _login_kb(u, token))
        elif action == "login":
            if u.telegram_id != chat_id:
                await call("answerCallbackQuery", {**answer, "text": "⛔ Ruxsat yo'q", "show_alert": True})
                return
            await update_registration(token, status="approved", chat_id=chat_id)
            await call("answerCallbackQuery", {**answer, "show_alert": True,
                                               "text": "✅ Tasdiqlandi! Saytga qayting — avtomatik kirasiz."})
            msg = cq.get("message") or {}
            if msg.get("message_id"):
                await call("editMessageReplyMarkup", {"chat_id": chat_id, "message_id": msg["message_id"],
                                                      "reply_markup": _kb(_url_btn("🌐 Saytni ochish", "/student"))})
