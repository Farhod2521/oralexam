"""Namuna ma'lumotlar: 1 admin, 2 o'qituvchi, 10 o'quvchi, 3 seans.

SEED_DEMO=false (production) bo'lsa — faqat admin yaratiladi (telefon/parol .env dan),
o'qituvchi va o'quvchilar admin panelda qo'shiladi.

Idempotent: admin allaqachon bo'lsa, yangi ma'lumot qo'shmaydi. Faqat telefon raqami yo'q
namunaviy akkauntlarga (eski bazalar uchun) raqam biriktiradi — tizimga telefon orqali kiriladi.
    python -m scripts.seed
"""

import asyncio
import uuid
from datetime import timedelta

from sqlalchemy import select

from app.config import settings
from app.core.security import hash_password
from app.db import SessionLocal
from app.models import ExamSession, Group, Role, SessionQuestion, User
from app.utils import normalize_phone, utcnow

# (ichki login, F.I.Sh., telefon)
TEACHERS = [
    ("teacher1", "Karimova Nodira", "+998901111101"),
    ("teacher2", "Rahimov Jasur", "+998901111102"),
]
# (ichki login, F.I.Sh., guruh, telefon)
STUDENTS = [
    ("student01", "Aliyev Vali", "1-guruh", "+998902222201"),
    ("student02", "Hasanova Madina", "1-guruh", "+998902222202"),
    ("student03", "Toshmatov Sardor", "1-guruh", "+998902222203"),
    ("student04", "Yusupova Dilnoza", "1-guruh", "+998902222204"),
    ("student05", "Ergashev Bekzod", "1-guruh", "+998902222205"),
    ("student06", "Qodirova Sevara", "2-guruh", "+998902222206"),
    ("student07", "Nazarov Otabek", "2-guruh", "+998902222207"),
    ("student08", "Mirzayeva Zarina", "2-guruh", "+998902222208"),
    ("student09", "Sobirov Aziz", "2-guruh", "+998902222209"),
    ("student10", "Abdullayeva Malika", "2-guruh", "+998902222210"),
]
# Namunaviy guruhlar. Eski seed "11-A"/"11-B" deb yaratgan — ular yangi nomga o'zgartiriladi.
GROUP_RENAMES = {"11-A": "1-guruh", "11-B": "2-guruh"}

QUESTIONS = [
    "O'zingiz haqingizda qisqacha gapirib bering.",
    "Sevimli kitobingiz va uning sizga ta'siri haqida gapiring.",
    "Kelajakdagi kasbingizni qanday tasavvur qilasiz?",
    "Texnologiyaning ta'limga ta'siri qanday?",
]


def _admin_phone() -> str | None:
    """Admin telefoni ixtiyoriy (kirish login bilan). Berilgan bo'lsa — to'g'ri bo'lishi shart."""
    if not (settings.seed_admin_phone or "").strip():
        return None
    phone = normalize_phone(settings.seed_admin_phone)
    if not phone:
        raise SystemExit(f"SEED_ADMIN_PHONE noto'g'ri: {settings.seed_admin_phone!r}")
    return phone


async def _backfill_phones(db) -> int:
    """Eski bazadagi namunaviy akkauntlarga telefon raqam biriktiradi (bo'sh bo'lsa va raqam band bo'lmasa)."""
    wanted = {settings.seed_admin_username: _admin_phone()} if _admin_phone() else {}
    wanted.update({u: p for u, _, p in TEACHERS})
    wanted.update({u: p for u, _, _, p in STUDENTS})
    users = (await db.execute(select(User).where(User.username.in_(wanted), User.phone.is_(None)))).scalars().all()
    count = 0
    for u in users:
        phone = wanted[u.username]
        taken = (await db.execute(select(User.id).where(User.phone == phone))).scalar_one_or_none()
        if not taken:
            u.phone = phone
            count += 1
    return count


async def _rename_sample_groups(db) -> int:
    count = 0
    for old, new in GROUP_RENAMES.items():
        g = (await db.execute(select(Group).where(Group.name == old))).scalar_one_or_none()
        taken = (await db.execute(select(Group.id).where(Group.name == new))).scalar_one_or_none()
        if g and not taken:
            g.name = new
            count += 1
    return count


async def main() -> None:
    async with SessionLocal() as db:
        exists = (await db.execute(select(User).where(User.username == settings.seed_admin_username))).scalar_one_or_none()
        if exists:
            n = await _backfill_phones(db)
            g = await _rename_sample_groups(db)
            await db.commit()
            msg = f" {n} ta namunaviy akkauntga telefon raqam biriktirildi." if n else ""
            msg += f" {g} ta namunaviy guruh nomi yangilandi." if g else ""
            print(f"Seed: ma'lumotlar allaqachon bor, o'tkazib yuborildi.{msg}")
            return
        admin = User(role=Role.admin, username=settings.seed_admin_username, phone=_admin_phone(),
                     full_name="Tizim administratori", password_hash=hash_password(settings.seed_admin_password))
        db.add(admin)
        if not settings.seed_demo:
            await db.commit()
            print(f"Seed tayyor: admin login '{settings.seed_admin_username}' (parol — .env dagi SEED_ADMIN_PASSWORD)")
            return
        groups = {name: Group(name=name) for name in GROUP_RENAMES.values()}
        db.add_all(groups.values())
        await db.flush()
        t_pw = hash_password("teacher123")
        teachers = [User(role=Role.teacher, username=u, phone=p, full_name=n, password_hash=t_pw) for u, n, p in TEACHERS]
        s_pw = hash_password("student123")
        students = [
            User(role=Role.student, username=u, phone=p, full_name=n, group_id=groups[g].id, password_hash=s_pw)
            for u, n, g, p in STUDENTS
        ]
        db.add_all(teachers + students)
        await db.flush()

        now = utcnow().replace(second=0, microsecond=0)
        plan = [
            (teachers[0], students[0], "Ingliz tili — og'zaki", now + timedelta(minutes=5)),
            (teachers[0], students[1], "Ingliz tili — og'zaki", now + timedelta(hours=1)),
            (teachers[1], students[5], "Adabiyot", now + timedelta(days=1)),
        ]
        for t, s, subj, at in plan:
            sid = uuid.uuid4()
            db.add(ExamSession(id=sid, teacher_id=t.id, student_id=s.id, subject=subj, scheduled_at=at,
                               duration_min=20, room_name=f"exam-{sid}", created_by=admin.id))
            for i, q in enumerate(QUESTIONS):
                db.add(SessionQuestion(session_id=sid, order=i, text=q))
        await db.commit()
        print("Seed tayyor (login / parol):")
        print(f"  admin     : {settings.seed_admin_username} / {settings.seed_admin_password}")
        print("  o'qituvchi: teacher1, teacher2 / teacher123")
        print("  o'quvchi  : student01 … student10 / student123")


if __name__ == "__main__":
    asyncio.run(main())
