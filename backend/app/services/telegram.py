"""Telegram: topshirilgan imtihon videosini izoh (emoji bilan) bilan yuborish.

.env:
    TELEGRAM_BOT_TOKEN=123456:ABC...
    TELEGRAM_CHAT_IDS=1858379541,111111111   # vergul bilan; har biri avval botga /start bosishi kerak

Oqim: suhbat tugab, barcha yozuvlar tayyor bo'lganda (review_ready) worker
`telegram_send_session` vazifasini bajaradi. Bot API 50 MB gacha fayl qabul qiladi:
kattaroq video ffmpeg bilan siqiladi, baribir sig'masa — yuklab olish havolasi yuboriladi.
"""

from __future__ import annotations

import asyncio
import html
import logging
import os
import re
import shutil
import tempfile
import uuid
from datetime import timedelta, timezone

import httpx
from sqlalchemy import select

from app.config import settings
from app.core.redis import get_redis
from app.db import SessionLocal
from app.models import ExamSession, Grade, Recording, RecordingKind, RecordingStatus
from app.services import storage
from app.services.sessions import question_markers
from app.utils import as_utc, ms_between

log = logging.getLogger(__name__)

TASHKENT = timezone(timedelta(hours=5))
TG_LIMIT = 49 * 1024 * 1024          # Bot API: 50 MB
TARGET = 45 * 1024 * 1024            # siqishda mo'ljal (zaxira bilan)
LINK_TTL_MIN = 7 * 24 * 60           # S3 presigned URL maksimumi — 7 kun
SENT_KEY = "tg:sent:{}"
MARK_UZ = {5: "a'lo", 4: "yaxshi", 3: "qoniqarli", 2: "qoniqarsiz", 1: "yomon"}
DECISION_UZ = {"accepted": "✅ Qabul qilindi", "suspicious": "⚠️ Shubhali", "rejected": "❌ Bekor qilindi"}


def enabled() -> bool:
    return bool(settings.telegram_bot_token and chat_ids())


def chat_ids() -> list[str]:
    return [x.strip() for x in re.split(r"[,\s;]+", settings.telegram_chat_ids or "") if x.strip()]


def _api(method: str) -> str:
    return f"https://api.telegram.org/bot{settings.telegram_bot_token}/{method}"


def site_url() -> str:
    return settings.cors_origins.split(",")[0].strip().rstrip("/")


def _fmt_dur(seconds: float | None) -> str:
    if not seconds:
        return "—"
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def _risk(score: float) -> str:
    return "🟢" if score < 30 else ("🟡" if score < 60 else "🔴")


def caption_for(s: ExamSession, grade: Grade | None, chapters: list[tuple[int, int]] | None = None) -> str:
    e = html.escape
    st, g = s.student, s.student.group
    lines = ["🎓 <b>Imtihon topshirildi</b>", ""]
    lines.append(f"👤 <b>{e(st.full_name)}</b>")
    lines.append(f"🆔 Login: <code>{e(st.username)}</code>")
    if g:
        flag = "🇷🇺" if g.language == "ru" else "🇺🇿"
        lines.append(f"👥 Guruh: <b>{e(g.name)}</b> {flag}")
    lines.append(f"📚 Fan: {e(s.subject)}")
    if s.ticket:
        lines.append(f"🎫 Bilet: №{s.ticket.number}" + (" (zaxira)" if s.ticket.group_id is None else ""))
    if g and g.teacherless_enabled:
        lines.append("🤖 Rejim: o'qituvchisiz")
    else:
        lines.append(f"👨‍🏫 O'qituvchi: {e(s.teacher.full_name)}")
    start, end = as_utc(s.started_at), as_utc(s.ended_at)
    if start:
        a = start.astimezone(TASHKENT)
        b = end.astimezone(TASHKENT).strftime("%H:%M") if end else "…"
        lines.append(f"🗓 {a.strftime('%d.%m.%Y')}  🕒 {a.strftime('%H:%M')}–{b}")
    if start and end:
        lines.append(f"⏱ Davomiyligi: {_fmt_dur((end - start).total_seconds())}")
    lines.append(f"🛡 Shubha balli: {_risk(s.suspicion_score)} {round(s.suspicion_score)}")
    if chapters:
        lines.append("📍 Savollar: " + "  ".join(f"{o + 1}) {_fmt_dur(ms / 1000) if ms else '0:00'}" for o, ms in chapters))
    if grade:
        word = MARK_UZ.get(int(grade.score), "") if grade.scale_max == 5 else ""
        lines.append(f"⭐ Baho: <b>{grade.score:g}</b>" + (f" ({word})" if word else f"/{grade.scale_max}")
                     + f"  {DECISION_UZ.get(grade.decision.value, '')}")
    if g:
        lines += ["", "#" + re.sub(r"\W+", "_", g.name.replace("‘", "").replace("'", "")).strip("_")]
    return "\n".join(lines)[:1024]


def _keyboard(s: ExamSession, download_url: str | None = None) -> str | None:
    import json

    row = []
    review = f"{site_url()}/teacher/sessions/{s.id}/review"
    if review.startswith("https://"):
        row.append({"text": "🎬 Ko'rib chiqish", "url": review})
    if download_url and download_url.startswith("https://"):
        row.append({"text": "📥 Yuklab olish", "url": download_url})
    return json.dumps({"inline_keyboard": [row]}) if row else None


async def _compress(src: str, dst: str, duration_s: float | None) -> bool:
    """ffmpeg bilan ~45 MB ga sig'adigan qilib siqadi (480p)."""
    ff = shutil.which("ffmpeg")
    if not ff:
        return False
    dur = max(duration_s or 900, 30)
    vbit = max(int(TARGET * 8 / dur) - 64_000, 120_000)
    cmd = [ff, "-y", "-loglevel", "error", "-i", src, "-vf", "scale=-2:'min(480,ih)'", "-c:v", "libx264",
           "-preset", "veryfast", "-b:v", str(vbit), "-maxrate", str(int(vbit * 1.3)), "-bufsize", str(vbit * 2),
           "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart", dst]
    proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
    try:
        _, err = await asyncio.wait_for(proc.communicate(), timeout=1500)
    except asyncio.TimeoutError:
        proc.kill()
        log.error("ffmpeg vaqti tugadi: %s", src)
        return False
    if proc.returncode != 0:
        log.error("ffmpeg xatosi: %s", (err or b"").decode(errors="ignore")[:500])
        return False
    return os.path.exists(dst) and os.path.getsize(dst) <= TG_LIMIT


async def _post(client: httpx.AsyncClient, method: str, data: dict, files: dict | None = None) -> dict:
    r = await client.post(_api(method), data={k: v for k, v in data.items() if v is not None}, files=files)
    body = r.json()
    if not body.get("ok"):
        raise RuntimeError(f"{method}: {body.get('description')}")
    return body["result"]


async def broadcast_text(text: str, keyboard: str | None = None) -> int:
    sent = 0
    async with httpx.AsyncClient(timeout=60) as client:
        for cid in chat_ids():
            try:
                await _post(client, "sendMessage", {"chat_id": cid, "text": text, "parse_mode": "HTML",
                                                    "disable_web_page_preview": "true", "reply_markup": keyboard})
                sent += 1
            except Exception as e:  # noqa: BLE001
                log.error("Telegram %s ga yuborilmadi: %s", cid, e)
    return sent


async def broadcast_video(path: str, caption: str, keyboard: str | None, duration_s: float | None) -> int:
    """Birinchi chatga fayl yuklanadi, qolganlariga Telegram file_id qayta ishlatiladi."""
    sent, file_id = 0, None
    async with httpx.AsyncClient(timeout=httpx.Timeout(600, connect=30)) as client:
        for cid in chat_ids():
            data = {"chat_id": cid, "caption": caption, "parse_mode": "HTML", "supports_streaming": "true",
                    "reply_markup": keyboard, "duration": str(int(duration_s)) if duration_s else None}
            try:
                if file_id:
                    res = await _post(client, "sendVideo", {**data, "video": file_id})
                else:
                    with open(path, "rb") as f:
                        res = await _post(client, "sendVideo", data, files={"video": ("imtihon.mp4", f, "video/mp4")})
                    file_id = (res.get("video") or res.get("document") or {}).get("file_id")
                sent += 1
            except Exception as e:  # noqa: BLE001
                log.error("Telegram %s ga video yuborilmadi: %s", cid, e)
    return sent


async def send_session(session_id: str, force: bool = False) -> str:
    if not enabled():
        return "skip: telegram sozlanmagan"
    redis = get_redis()
    key = SENT_KEY.format(session_id)
    if not force and not await redis.set(key, "1", nx=True, ex=60 * 60 * 24 * 60):
        return "skip: avval yuborilgan"

    async with SessionLocal() as db:
        s = await db.get(ExamSession, uuid.UUID(session_id))
        if not s:
            return "skip: suhbat topilmadi"
        grade = await db.get(Grade, s.id)
        recs = (await db.execute(
            select(Recording).where(Recording.session_id == s.id, Recording.status == RecordingStatus.complete)
            .order_by(Recording.part)
        )).scalars().all()
        chapters = [(o, max(0, ms_between(s.recording_started_at, m.at) or 0)) for o, m in await question_markers(db, s)]
        caption = caption_for(s, grade, chapters)
    parts = [r for r in recs if r.kind == RecordingKind.composite] or [r for r in recs if r.kind == RecordingKind.student_cam]

    if not parts:
        n = await broadcast_text(caption + "\n\n📭 <i>Video yozuv topilmadi</i>", _keyboard(s))
        return f"matn yuborildi: {n}"

    total = 0
    with tempfile.TemporaryDirectory(prefix="tg-") as tmp:
        for i, rec in enumerate(parts, 1):
            cap = caption if i == 1 else f"🎞 <b>{i}/{len(parts)}-qism</b> — {html.escape(s.student.full_name)}"
            if len(parts) > 1 and i == 1:
                cap = (caption + f"\n🎞 1/{len(parts)}-qism")[:1024]
            dur = rec.duration_ms / 1000 if rec.duration_ms else None
            size = rec.size_bytes or storage.stat_size(rec.s3_key) or 0
            src = os.path.join(tmp, f"src{i}.mp4")
            path = None
            try:
                await asyncio.to_thread(storage.internal().fget_object, settings.s3_bucket, rec.s3_key, src)
                size = os.path.getsize(src)
                if size <= TG_LIMIT:
                    path = src
                else:
                    dst = os.path.join(tmp, f"small{i}.mp4")
                    if await _compress(src, dst, dur):
                        path = dst
            except Exception as e:  # noqa: BLE001
                log.error("Videoni tayyorlab bo'lmadi %s: %s", rec.s3_key, e)
            if path:
                total += await broadcast_video(path, cap, _keyboard(s), dur)
            else:
                url = storage.presigned_get(rec.s3_key, f"imtihon_{s.student.username}_{i}.mp4", LINK_TTL_MIN)
                mb = round(size / 1024 / 1024) if size else "?"
                total += await broadcast_text(cap + f"\n\n📦 Video katta ({mb} MB) — havola 7 kun amal qiladi",
                                              _keyboard(s, url))
    if total == 0 and not force:
        await redis.delete(key)  # hech kimga ketmadi — qayta urinish mumkin bo'lsin
        raise RuntimeError("Telegram: hech bir chatga yuborilmadi")
    return f"yuborildi: {total}"
