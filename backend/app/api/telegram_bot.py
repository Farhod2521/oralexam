"""Telegram bot webhook'i (ro'yxatdan o'tish va kirish)."""

import hmac
import logging

from fastapi import APIRouter, Request

from app.core.errors import AppError
from app.services import telegram_bot

router = APIRouter(tags=["telegram"])
log = logging.getLogger(__name__)


@router.post("/telegram/webhook")
async def telegram_webhook(request: Request):
    secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
    if not telegram_bot.enabled() or not hmac.compare_digest(secret, telegram_bot.webhook_secret()):
        raise AppError(401, "bad_secret", "Ruxsat yo'q")
    try:
        await telegram_bot.handle_update(await request.json())
    except Exception:  # noqa: BLE001 — Telegram qayta-qayta yubormasligi uchun doim 200
        log.exception("Telegram update xatosi")
    return {"ok": True}
