"""BIAo'-26 ma'lumotlarini tozalab, Word savollaridan boshidan yaratadi.

DIQQAT: faqat BIAo'-26 guruhiga tegishli o'quvchilar, ularning suhbatlari,
biletlar va guruh o'chiriladi. Boshqa guruhlar va foydalanuvchilarga tegmaydi.

Serverda:
    docker compose -f docker-compose.prod.yml cp "savollar.docx" backend:/tmp/savollar.docx
    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.reset_biao26 --docx /tmp/savollar.docx --confirm-reset

Skript ketma-ket:
  1. BIAo'-26 o'quvchilari va eski suhbatlarini tozalaydi;
  2. Word'dagi barcha guruh/bilet/savollarni qayta import qiladi;
  3. 17 o'quvchi va o'qituvchini qayta yaratadi;
  4. 17 ta bugungi suhbatni ketma-ket rejalaydi.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from types import SimpleNamespace

from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, Group, Role, Ticket, User
from app.services.tickets import group_key, import_tickets, parse_docx
from scripts import add_biao26, schedule_biao26_today

GROUP_KEY = group_key("BIAo‘-26")


async def reset_group() -> dict:
    async with SessionLocal() as db:
        groups = [g for g in (await db.execute(select(Group))).scalars().all() if group_key(g.name) == GROUP_KEY]
        group_ids = {g.id for g in groups}
        if not group_ids:
            return {"groups": 0, "students": 0, "sessions": 0, "tickets": 0}

        students = (
            await db.execute(select(User).where(User.group_id.in_(group_ids), User.role == Role.student))
        ).scalars().all()
        student_ids = {u.id for u in students}
        sessions = (
            await db.execute(select(ExamSession).where(ExamSession.student_id.in_(student_ids)))
        ).scalars().all() if student_ids else []
        tickets = (
            await db.execute(select(Ticket).where(Ticket.group_id.in_(group_ids)))
        ).scalars().all()

        # ExamSession va Ticket FK'lari tozalanadi; user/group keyin o'chiriladi.
        for s in sessions:
            await db.delete(s)
        for t in tickets:
            await db.delete(t)
        for u in students:
            await db.delete(u)
        for g in groups:
            await db.delete(g)
        await db.commit()
        return {"groups": len(groups), "students": len(students), "sessions": len(sessions), "tickets": len(tickets)}


async def read_word(path: str):
    """Word faylni o'chirishdan oldin tekshiradi va parse qiladi."""
    try:
        with open(path, "rb") as f:
            return parse_docx(f.read())
    except FileNotFoundError as e:
        raise SystemExit(
            f"Word fayl topilmadi: {path}\n"
            "Avval faylni serverdagi loyiha papkasiga yuklang yoki docker compose cp bilan konteynerga nusxalang."
        ) from e
    except ValueError as e:
        raise SystemExit(f"Word fayl noto'g'ri: {e}") from e


async def import_parsed(parsed) -> dict:
    async with SessionLocal() as db:
        report = await import_tickets(db, parsed)
        await db.commit()
    return {**report.as_dict(), "groups_in_word": len(parsed)}


async def main(args: argparse.Namespace) -> None:
    if not args.confirm_reset:
        raise SystemExit("XAVFSIZLIK: ma'lumotlarni o'chirish uchun --confirm-reset ni yozing")
    # Muhim: avval Word'ni tekshiramiz. Fayl yo'q yoki buzilgan bo'lsa, bazaga tegilmaydi.
    parsed = await read_word(args.docx)
    print(f"Word tekshirildi: {len(parsed)} ta guruh/bilet bo'limi")
    print("BIAo'-26 ma'lumotlari tozalanmoqda...")
    removed = await reset_group()
    print("O'chirildi:", removed)
    imported = await import_parsed(parsed)
    print("Word qayta import qilindi:", imported)

    # 17 student + teacher; eski sys.argv flaglari add_biao26'ga ta'sir qilmasin.
    old_argv = sys.argv
    try:
        sys.argv = ["add_biao26"]
        await add_biao26.main()
    finally:
        sys.argv = old_argv

    schedule_args = SimpleNamespace(
        start=args.start,
        duration=args.duration,
        gap=args.gap,
        subject=args.subject,
    )
    await schedule_biao26_today.main(schedule_args)
    print("\nTAYYOR: Word savollari, BIAo'-26 o'quvchilari va bugungi suhbatlar qayta yaratildi.")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="BIAo'-26 ma'lumotlarini to'liq qayta yaratish")
    p.add_argument("--docx", required=True, help="Word biletlar fayli")
    p.add_argument("--confirm-reset", action="store_true", help="BIAo'-26 ma'lumotlarini o'chirishga tasdiq")
    p.add_argument("--start", help="birinchi vaqt HH:MM; bo'sh bo'lsa hozirdan 10 daqiqa keyin")
    p.add_argument("--duration", type=int, default=20)
    p.add_argument("--gap", type=int, default=0)
    p.add_argument("--subject", default="Qurilish sohasidagi me'yoriy hujjatlar tizimi")
    return p


if __name__ == "__main__":
    asyncio.run(main(parser().parse_args()))
