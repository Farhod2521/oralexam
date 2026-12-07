"""Admin: guruhlar bo'yicha ommaviy qayta topshirish va Telegram xabarlari (talaba, admin, o'qituvchi)."""

from __future__ import annotations

import asyncio
import html
import uuid
from collections import defaultdict
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, bad_request, not_found
from app.db import get_db
from app.deps import client_ip, require_admin
from app.models import Role, Setting, User
from app.services import retake as rt
from app.services import support, telegram, telegram_bot
from app.services.audit import audit
from app.utils import as_utc, utcnow

router = APIRouter(prefix="/admin/retake", tags=["admin"])

DRAFT_KEY = "retake_draft"
STALE_REC = timedelta(minutes=10)  # tugaganiga shuncha bo'lgan "faol" yozuv — osilib qolgan

# Tayyorlab qo'yilgan ro'yxat (o'qituvchilar tekshiruvidan keyin). Yuborilgach qoralama tozalanadi.
# Yangi ro'yxat tayyorlanganda DEFAULT_DRAFT_ID ni o'zgartiring — serverdagi eski/bo'sh qoralama
# o'rniga shu ro'yxat bir marta ko'rsatiladi.
DEFAULT_DRAFT_ID = "2026-12-07-r4"
DEFAULT_DRAFT = """BIAr-26
topshirmaganlar:
Sherikbayev Alinur Alisher o'g'li
Masharipova Maftuna Jamolovna
Alimxanov Zair
video yuklashda xato bo'lganlar:
Zufarova Madina Dilshod qizi (video yuklashda xato bo'lgan)
qayta topshirishi kerak (javob berilmagan):
Jadigerova Nurjaxan Ulugbek qizi (video bor, savollarga javob berilmagan)

BIKLr-26
topshirmaganlar:
Baxtiyorova Maftuna Ulug'bek qizi

MKr-26
topshirmaganlar:
Sultanova Gulbaxor Bobir qizi
Sodiqova Mohinur Akmaljonovna
Sobirova Moxinur Fayoz qizi

QMUHr-26
topshirmaganlar:
Marina Alina Mixaylovna
Iskandarov Sarvar Erali o'g'li
qayta topshirishi kerak (topshirgan, lekin javob yozilmagan):
Odilov Kamoliddin Bahodir o'g'li
Mansurov Ravshan Ruslanovich

QMATo'-26
kirmaganlar:
Zaribova Sarvinoz Umidbek qizi
Xujayeva Iroda Ibroxim qizi
Usmonova Ma'muraxon Xabibulla qizi
vazifani yozishda muammo bo'lganlar:
Xamidullayev Abdujalil Nurilla o'g'li
Normatov Anvar Akbar o'g'li
Baymanova Rano Rashitovna

QMUHo'-26
topshirmaganlar:
Ulashov Eshdavlat Kamol o'g'li
Sultonov Baxtiyor Aliddin o'g'li
Karimov Abduxoliq Abduvosib o'g'li
vazifani yuklashda xato bo'lganlar:
Yodgorova Zuxra Baxrom qizi
Shafi Mehnush Mahammadyasin qizi
Quvondiqova Nafisa O'ral qizi
Jalolova Ra'noxon Oyto'ra qizi

IOo'-26
kirmaganlar:
Kamalova Fotima Begimbay kizi
video yuklashda xatolik bo'lganlar:
Shokirov Saidmurod Soibjon o'g'li
Roziqov Sodiqjon Maqsud o'g'li
Arabjonov Quvonchbek Nodirbek o'g'li

SHTa-26
qayta topshiradiganlar:
Arabjonov Quvonchbek Nodirbek o'g'li
Ergasheva Ozoda Abduxalil qizi
"""


class DraftIn(BaseModel):
    text: str = Field(max_length=50_000)


class PreviewIn(BaseModel):
    text: str = Field(max_length=50_000)
    # Matnda yo'q guruhlardagi imtihon topshirmaganlarni ham qo'shish
    all_groups: bool = False


class ApplyIn(BaseModel):
    text: str = Field(max_length=50_000)
    start_at: datetime
    end_at: datetime
    message: str = Field(default="", max_length=2000)
    exclude: list[uuid.UUID] = Field(default_factory=list, max_length=5000)
    all_groups: bool = False


class NotifyChatIn(BaseModel):
    chat_id: str | None = Field(default=None, max_length=32)
    test: bool = True


# ---------------- qoralama ----------------
@router.get("/draft")
async def get_draft(_: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    row = await db.get(Setting, DRAFT_KEY)
    if not row or row.value.get("default_id") != DEFAULT_DRAFT_ID:
        # Yangi tayyor ro'yxat hali ko'rilmagan — eski (yoki yuborilib tozalangan) qoralama o'rniga shu
        return {"text": DEFAULT_DRAFT, "sent_at": row.value.get("sent_at") if row else None}
    return {"text": row.value.get("text", ""), "sent_at": row.value.get("sent_at")}


@router.put("/draft")
async def put_draft(body: DraftIn, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    await _save_draft(db, body.text)
    await db.commit()
    return {"ok": True}


async def _save_draft(db: AsyncSession, text: str, sent_at: str | None = None) -> None:
    row = await db.get(Setting, DRAFT_KEY)
    value = {"text": text, "sent_at": sent_at or (row.value.get("sent_at") if row else None),
             "default_id": DEFAULT_DRAFT_ID}
    if row:
        row.value = value
    else:
        db.add(Setting(key=DRAFT_KEY, value=value))


# ---------------- tekshirish ----------------
async def _teachers(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, User]:
    if not ids:
        return {}
    rows = (await db.execute(select(User).where(User.id.in_(ids)))).scalars().all()
    return {u.id: u for u in rows}


def _plan_json(plan: rt.Plan, teachers: dict[uuid.UUID, User]) -> dict:
    groups = []
    per_teacher: dict[uuid.UUID, dict] = {}
    for gp in plan.groups:
        rows = []
        for r in gp.rows:
            t = teachers.get(r.teacher_id) if r.teacher_id else None
            rows.append({
                "student_id": str(r.student.id), "full_name": r.student.full_name, "username": r.student.username,
                "action": r.action, "reason": rt.reason_key(r), "listed": r.listed, "how": r.how,
                "written_as": r.written_as, "note": r.note, "moved_from": r.moved_from, "reactivate": r.reactivate,
                "telegram_linked": bool(r.student.telegram_id),
                "status": r.session.status.value if r.session else None,
                "subject": r.subject, "teacher": t.full_name if t else None,
            })
            if r.actionable and t:
                e = per_teacher.setdefault(t.id, {"id": str(t.id), "full_name": t.full_name,
                                                  "notify_chat_id": t.notify_chat_id, "groups": [], "count": 0})
                e["count"] += 1
                if gp.group.name not in e["groups"]:
                    e["groups"].append(gp.group.name)
        groups.append({"group_id": str(gp.group.id), "group": gp.group.name, "all": gp.all, "auto": gp.auto,
                       "teacherless": gp.group.teacherless_enabled, "rows": rows, "unmatched": gp.unmatched})
    return {
        "groups": groups, "warnings": plan.warnings,
        "teachers": sorted(per_teacher.values(), key=lambda x: x["full_name"]),
        "telegram_enabled": telegram_bot.enabled(),
        "admin_chats": len(_admin_chats()),
    }


@router.post("/preview")
async def preview(body: PreviewIn, _: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    plan = await rt.build_plan(db, body.text, all_groups=body.all_groups)
    ids = {r.teacher_id for gp in plan.groups for r in gp.rows if r.teacher_id}
    return _plan_json(plan, await _teachers(db, ids))


# ---------------- yuborish ----------------
def _admin_chats() -> list[str]:
    return support.admin_ids() or telegram.chat_ids()


def _when(start: datetime, end: datetime) -> str:
    a, b = start.astimezone(telegram.TASHKENT), end.astimezone(telegram.TASHKENT)
    return f"{a:%d.%m.%Y %H:%M} — " + (f"{b:%H:%M}" if a.date() == b.date() else f"{b:%d.%m.%Y %H:%M}")


SECTIONS = (
    ("problem", "🎥 <b>Yozuvida (video/ovoz) muammo — qayta topshiradi</b>"),
    ("retake", "🔁 <b>Natijasi o'chirildi — qayta topshiradi</b>"),
    ("pending", "📝 <b>Hali topshirmagan — imtihon ochildi</b>"),
)


def _group_text(head: list[str], group: str, rows: list[rt.Row], when: str, not_linked: set[uuid.UUID]) -> str:
    e = html.escape
    lines = head + [f"👥 Guruh: <b>{e(group)}</b>", f"🗓 Vaqt: <b>{when}</b>", f"👤 Jami: <b>{len(rows)}</b> ta talaba"]
    for key, title in SECTIONS:
        part = [r for r in rows if rt.reason_key(r) == key]
        if part:
            lines += ["", f"{title} ({len(part)}):"]
            lines += [f"{i}. {e(r.student.full_name)}" + (" 📵" if r.student.id in not_linked else "")
                      for i, r in enumerate(part, 1)]
    if any(r.student.id in not_linked for r in rows):
        lines += ["", "📵 — talabaga Telegram xabari bormadi (bot ulanmagan)"]
    text = "\n".join(lines)
    return text if len(text) <= 4096 else text[:4080] + "\n…"


@router.post("/apply")
async def apply(
    body: ApplyIn, request: Request, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    start, end = as_utc(body.start_at), as_utc(body.end_at)
    if end <= start:
        raise bad_request("Tugash vaqti boshlanish vaqtidan keyin bo'lishi kerak")
    if end <= utcnow():
        raise bad_request("Tugash vaqti o'tib ketgan")
    plan = await rt.build_plan(db, body.text, all_groups=body.all_groups)
    exclude = set(body.exclude)
    now = utcnow()

    done: list[tuple[rt.GroupPlan, rt.Row, object]] = []   # (guruh, qator, yangi/ko'chirilgan suhbat)
    failed: list[dict] = []
    skipped: list[dict] = []
    counts: dict[str, int] = defaultdict(int)
    for gp in plan.groups:
        for r in gp.rows:
            u = r.student
            if u.id in exclude:
                continue
            if not r.actionable:
                skipped.append({"group": gp.group.name, "name": u.full_name, "action": r.action})
                continue
            if r.action == "retake":
                try:
                    await rt.purge_session(db, r.session, stale_after=STALE_REC)
                    await db.flush()
                except AppError as ex:
                    failed.append({"group": gp.group.name, "name": u.full_name, "error": ex.message})
                    continue
            if r.moved_from is not None:
                u.group = gp.group
            if r.reactivate:
                u.is_active = True
            if r.action == "reopen":
                s = r.session
                s.scheduled_at, s.entry_closes_at = start, end
            else:
                if r.action == "restart":
                    await rt.finish_stuck(db, r.session, now)
                s = rt.new_session(teacher_id=r.teacher_id, student=u, subject=r.subject,
                                   duration_min=r.duration_min, start=start, end=end, created_by=admin.id)
                db.add(s)
            counts[r.action] += 1
            done.append((gp, r, s))

    await audit(db, "admin_bulk_retake", actor_id=admin.id, entity_type="session", entity_id=None, data={
        "start_at": start.isoformat(), "end_at": end.isoformat(), "counts": dict(counts),
        "groups": {gp.group.name: [r.student.full_name for g2, r, _ in done if g2 is gp] for gp in plan.groups},
        "failed": failed, "skipped": skipped,
    }, ip=client_ip(request))
    await _save_draft(db, "", sent_at=now.isoformat())
    await db.commit()

    # --- Telegram: talabalar ---
    tg_on = telegram_bot.enabled()
    sent, not_linked, tg_failed = 0, set(), []
    sem = asyncio.Semaphore(8)

    async def notify(r: rt.Row, s) -> None:
        nonlocal sent
        if not r.student.telegram_id:
            not_linked.add(r.student.id)
            return
        async with sem:
            ok = await telegram_bot.send_retake_notice(r.student, s.subject, start, end, body.message,
                                                      reason=rt.student_reason(r))
        if ok:
            sent += 1
        else:
            tg_failed.append(r.student.full_name)
            not_linked.add(r.student.id)

    if tg_on:
        await asyncio.gather(*(notify(r, s) for _, r, s in done))
    else:
        not_linked = {r.student.id for _, r, _ in done}

    # --- Telegram: admin va o'qituvchilar (guruh-guruh) ---
    when = _when(start, end)
    by_group: dict[uuid.UUID, tuple[str, list[rt.Row]]] = {}
    for gp, r, _ in done:
        by_group.setdefault(gp.group.id, (gp.group.name, []))[1].append(r)
    admin_sent = 0
    teacher_report: list[dict] = []
    if tg_on and by_group:
        head = ["🔁 <b>Qayta topshirish belgilandi</b>"]
        chats = _admin_chats()
        for name, rows in by_group.values():
            text = _group_text(head, name, rows, when, not_linked)
            for cid in chats:
                admin_sent += await telegram_bot.call("sendMessage", {
                    "chat_id": cid, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}) is not None
    teachers = await _teachers(db, {r.teacher_id for _, r, _ in done if r.teacher_id})
    for t in sorted(teachers.values(), key=lambda x: x.full_name):
        groups = [(name, [r for r in rows if r.teacher_id == t.id]) for name, rows in by_group.values()]
        groups = [(n, rows) for n, rows in groups if rows]
        entry = {"name": t.full_name, "groups": [n for n, _ in groups], "sent": False, "reason": None}
        if not tg_on:
            entry["reason"] = "telegram_off"
        elif not t.notify_chat_id:
            entry["reason"] = "no_chat"
        else:
            head = [f"👨‍🏫 <b>{html.escape(t.full_name)}</b>, quyidagi talabalar imtihonni qayta topshirishi kerak:", ""]
            ok = True
            for name, rows in groups:
                ok &= await telegram_bot.call("sendMessage", {
                    "chat_id": t.notify_chat_id, "text": _group_text(head, name, rows, when, not_linked),
                    "parse_mode": "HTML", "disable_web_page_preview": True}) is not None
            entry["sent"] = ok
            entry["reason"] = None if ok else "send_failed"
        teacher_report.append(entry)

    names = {r.student.id: r.student.full_name for _, r, _ in done}
    return {
        "scheduled": len(done), "counts": dict(counts), "failed": failed, "skipped": skipped,
        "telegram_enabled": tg_on, "telegram_sent": sent,
        "not_linked": sorted(names[i] for i in not_linked if i in names and names[i] not in tg_failed),
        "telegram_failed": sorted(tg_failed),
        "admin_chats": len(_admin_chats()) if tg_on else 0, "admin_messages": admin_sent,
        "teachers": teacher_report,
    }


# ---------------- o'qituvchi Telegram chati ----------------
@router.put("/teachers/{user_id}/chat")
async def set_teacher_chat(
    user_id: uuid.UUID, body: NotifyChatIn, request: Request,
    admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    u = await db.get(User, user_id)
    if not u or u.role not in (Role.teacher, Role.admin):
        raise not_found("O'qituvchi")
    chat = (body.chat_id or "").strip() or None
    if chat and not chat.lstrip("-").isdigit():
        raise bad_request("Telegram ID faqat raqamlardan iborat bo'ladi (masalan 1858379541)")
    test_sent = None
    if chat and body.test:
        if not telegram_bot.enabled():
            raise bad_request("Telegram bot sozlanmagan")
        res = await telegram_bot.call("sendMessage", {
            "chat_id": chat, "text": f"✅ <b>{html.escape(u.full_name)}</b>, qayta topshirish ro'yxatlari shu chatga keladi.",
            "parse_mode": "HTML"})
        test_sent = res is not None
        if not test_sent:
            raise bad_request("Bu ID ga xabar yuborib bo'lmadi. O'qituvchi avval botga /start bosishi kerak.")
    u.notify_chat_id = chat
    await audit(db, "teacher_notify_chat_set", actor_id=admin.id, entity_type="user", entity_id=u.id,
                data={"chat_id": chat}, ip=client_ip(request))
    await db.commit()
    return {"notify_chat_id": chat, "test_sent": test_sent}
