"""O'quvchilar savollari (yordam) — Telegram orqali admin bilan yozishma.

.env:
    ADMIN_SUPPORT=1858379541            # vergul bilan bir nechta chat (shaxsiy yoki guruh); har biri botga /start bosgan bo'lishi kerak

Oqim:
  1. O'quvchi saytda savol yozadi -> POST /student/support -> bazaga yoziladi,
     ADMIN_SUPPORT chat(lar)iga "❓ Savol #S12" xabari boradi.
  2. Admin o'sha xabarga Telegram'da *reply* qilib javob yozadi -> webhook javobni #S12 ga yozadi,
     o'quvchining Telegram'iga (bog'langan bo'lsa) yuboradi va saytda savol ostida ko'rinadi.
"""

from __future__ import annotations

import html
import logging
import re

from app.config import settings
from app.db import SessionLocal
from app.models import SupportQuestion, User
from app.services import telegram_bot
from app.utils import utcnow

log = logging.getLogger(__name__)

TAG = "#S{}"
TAG_RE = re.compile(r"#S(\d+)\b")


def admin_ids() -> list[str]:
    return [x.strip() for x in re.split(r"[,\s;]+", settings.admin_support or "") if x.strip()]


def enabled() -> bool:
    return telegram_bot.enabled() and bool(admin_ids())


def _admin_text(q: SupportQuestion, u: User) -> str:
    e = html.escape
    lines = [f"❓ <b>Yangi savol {TAG.format(q.id)}</b>", "", f"👤 <b>{e(u.full_name)}</b>",
             f"🆔 Login: <code>{e(u.username)}</code>"]
    if u.group:
        lines.append(f"👥 Guruh: <b>{e(u.group.name)}</b>")
    if u.telegram_username:
        lines.append(f"✈️ @{e(u.telegram_username)}")
    lines += ["", e(q.text), "", "↩️ <i>Javob berish uchun shu xabarga reply qiling</i>"]
    return "\n".join(lines)[:4000]


async def notify_admins(q: SupportQuestion, u: User) -> int:
    sent = 0
    for cid in admin_ids():
        res = await telegram_bot.call("sendMessage", {"chat_id": cid, "text": _admin_text(q, u), "parse_mode": "HTML",
                                                      "disable_web_page_preview": True})
        sent += res is not None
    return sent


async def handle_admin_message(msg: dict) -> bool:
    """ADMIN_SUPPORT chatidan kelgan xabar bo'lsa — qayta ishlaydi va True qaytaradi."""
    chat = msg.get("chat") or {}
    chat_id = str(chat.get("id"))
    if chat_id not in admin_ids():
        return False
    text = (msg.get("text") or msg.get("caption") or "").strip()
    private = chat.get("type") == "private"
    if private and text.startswith("/") and not msg.get("reply_to_message"):
        return False  # /start va h.k. — oddiy bot oqimi
    reply = msg.get("reply_to_message") or {}
    m = TAG_RE.search(reply.get("text") or reply.get("caption") or "") if (reply.get("from") or {}).get("is_bot") else None
    if not m:
        if private:
            await telegram_bot.send(chat_id, "ℹ️ O'quvchiga javob berish uchun uning savol xabariga <b>reply</b> qiling.")
        return True
    reply_to = {"reply_parameters": {"message_id": msg.get("message_id"), "allow_sending_without_reply": True}}
    if not text:
        await telegram_bot.call("sendMessage", {"chat_id": chat_id, "text": "⚠️ Faqat matnli javob qabul qilinadi.", **reply_to})
        return True
    qid = int(m.group(1))
    async with SessionLocal() as db:
        q = await db.get(SupportQuestion, qid)
        if not q:
            await telegram_bot.call("sendMessage", {"chat_id": chat_id, "text": f"❌ Savol {TAG.format(qid)} topilmadi.", **reply_to})
            return True
        q.answer = text[:4000]
        q.answered_at = utcnow()
        q.answer_seen = False
        u = q.student
        await db.commit()
        tg_id, question = u.telegram_id, q.text
    to_tg = False
    if tg_id:
        res = await telegram_bot.call("sendMessage", {
            "chat_id": tg_id, "parse_mode": "HTML", "disable_web_page_preview": True,
            "text": ("💬 <b>Savolingizga javob keldi</b>\n\n"
                     f"❓ <i>{html.escape(question[:1500])}</i>\n\n"
                     f"✅ {html.escape(text[:2000])}"),
            "reply_markup": telegram_bot._kb(telegram_bot._url_btn("🌐 Saytni ochish", "/student")),
        })
        to_tg = res is not None
    await telegram_bot.call("sendMessage", {
        "chat_id": chat_id, **reply_to,
        "text": f"✅ Javob {TAG.format(qid)} yuborildi: saytga" + (" va o'quvchining Telegram'iga" if to_tg else ""),
    })
    return True
