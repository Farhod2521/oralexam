"""BIAo'-26 guruhidagi barcha o'quvchilarni bugungi suhbatlarga qo'yadi.

Serverda:
    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.schedule_biao26_today

Odatiy holatda birinchi suhbat serverning hozirgi lokal vaqtiga 10 daqiqadan keyin,
keyingilari esa 20 daqiqalik ketma-ket slotlarda belgilanadi.

Misollar:
    # barcha 17 ta o'quvchiga bugun, hozirdan 10 daqiqadan keyin
    python -m scripts.schedule_biao26_today

    # bugun 09:00 dan, 15 daqiqalik slotlarda
    python -m scripts.schedule_biao26_today --start 09:00 --duration 15

    # fan nomini o'zgartirish
    python -m scripts.schedule_biao26_today --subject "Qurilish sohasidagi me'yoriy hujjatlar tizimi"

Qayta ishga tushirish xavfsiz: shu o'quvchi + shu o'qituvchi uchun bugun bekor qilinmagan
suhbat bor bo'lsa, yangisini yaratmaydi.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, Group, Role, SessionStatus, User
from app.services.audit import audit
from app.utils import utcnow

GROUP_NAMES = ("BIAo'-26", "BIAo‘-26")
TEACHER_LOGIN = "kuchkarov"
DEFAULT_SUBJECT = "Qurilish sohasidagi me'yoriy hujjatlar tizimi"
DEFAULT_DURATION_MIN = 20
DEFAULT_GAP_MIN = 0
DEFAULT_LEAD_MIN = 10


def local_now() -> datetime:
    """Serverning lokal vaqtini timezone-aware UTC ko'rinishida qaytaradi."""
    return datetime.now().astimezone().astimezone(timezone.utc)


def local_day_bounds(now: datetime) -> tuple[datetime, datetime, date]:
    local = now.astimezone()
    start_local = datetime.combine(local.date(), time.min, tzinfo=local.tzinfo)
    end_local = start_local + timedelta(days=1)
    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc), local.date()


def parse_start(raw: str | None, now: datetime) -> datetime:
    """HH:MM ni bugungi lokal sanaga qo'yib UTC'ga aylantiradi."""
    local = now.astimezone()
    if raw:
        try:
            hour, minute = (int(x) for x in raw.split(":", 1))
            if not (0 <= hour <= 23 and 0 <= minute <= 59):
                raise ValueError
        except ValueError as e:
            raise ValueError("--start HH:MM ko'rinishida bo'lishi kerak") from e
        value = datetime.combine(local.date(), time(hour, minute), tzinfo=local.tzinfo)
    else:
        # Hozirgi vaqtdan 10 daqiqa keyin, 5 daqiqaga yaxlitlangan.
        value = local + timedelta(minutes=DEFAULT_LEAD_MIN)
        minute = ((value.minute + 4) // 5) * 5
        if minute >= 60:
            value = value.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        else:
            value = value.replace(minute=minute, second=0, microsecond=0)
    return value.astimezone(timezone.utc)


def display_time(dt: datetime) -> str:
    return dt.astimezone().strftime("%d.%m.%Y %H:%M")


async def main(args: argparse.Namespace) -> int:
    now = local_now()
    day_start, day_end, local_date = local_day_bounds(now)
    start = parse_start(args.start, now)
    duration = timedelta(minutes=args.duration)
    gap = timedelta(minutes=args.gap)

    if start < day_start or start >= day_end:
        raise ValueError(f"Boshlanish vaqti bugungi kunda bo'lishi kerak: {local_date}")

    async with SessionLocal() as db:
        group = None
        for name in GROUP_NAMES:
            group = (await db.execute(select(Group).where(Group.name == name))).scalar_one_or_none()
            if group:
                break
        if not group:
            raise ValueError("BIAo'-26 guruhi topilmadi. Avval add_biao26 skriptini ishga tushiring.")

        teacher = (
            await db.execute(
                select(User).where(User.username == TEACHER_LOGIN, User.role == Role.teacher, User.is_active.is_(True))
            )
        ).scalar_one_or_none()
        if not teacher:
            raise ValueError(f"{TEACHER_LOGIN} loginli faol o'qituvchi topilmadi.")

        students = (
            await db.execute(
                select(User)
                .where(User.group_id == group.id, User.role == Role.student, User.is_active.is_(True))
                .order_by(User.username)
            )
        ).scalars().all()
        if not students:
            raise ValueError(f"{group.name} guruhida faol o'quvchilar topilmadi.")

        last_end = start + (duration + gap) * len(students) - gap
        if last_end > day_end:
            raise ValueError(
                f"17 ta suhbat bugunga sig'maydi: oxirgi tugash vaqti {display_time(last_end)}, "
                f"bugun esa {display_time(day_end)} da tugaydi. --duration yoki --gap ni kamaytiring."
            )

        existing = (
            await db.execute(
                select(ExamSession).where(
                    ExamSession.teacher_id == teacher.id,
                    ExamSession.scheduled_at >= day_start,
                    ExamSession.scheduled_at < day_end,
                    ExamSession.status != SessionStatus.cancelled,
                )
            )
        ).scalars().all()
        existing_students = {s.student_id: s for s in existing}

        created: list[ExamSession] = []
        kept: list[ExamSession] = []
        for index, student in enumerate(students):
            scheduled_at = start + (duration + gap) * index
            old = existing_students.get(student.id)
            if old:
                kept.append(old)
                continue
            sid = __import__("uuid").uuid4()
            session = ExamSession(
                id=sid,
                teacher_id=teacher.id,
                student_id=student.id,
                subject=args.subject,
                scheduled_at=scheduled_at,
                duration_min=args.duration,
                room_name=f"exam-{sid}",
                # O'quvchi tanlagan bilet savollari suhbatga kelganda yoziladi.
                show_questions_to_student=True,
                created_by=teacher.id,
            )
            db.add(session)
            created.append(session)
            await audit(
                db,
                "session_created",
                actor_id=teacher.id,
                entity_type="session",
                entity_id=sid,
                data={
                    "source": "schedule_biao26_today",
                    "group": group.name,
                    "student": student.username,
                    "scheduled_at": scheduled_at.isoformat(),
                },
            )

        await db.commit()

        print(f"Guruh: {group.name}")
        print(f"O'qituvchi: {teacher.full_name} ({teacher.username})")
        print(f"Sana: {local_date} | Fan: {args.subject}")
        print(f"Yaratildi: {len(created)} ta | Avval bor edi: {len(kept)} ta")
        print()
        print("{:<4} {:<14} {:<42} {:<18} {}".format("№", "Login", "O'quvchi", "Vaqt", "Holat"))
        print("-" * 92)
        created_by_student = {s.student_id: s for s in created}
        for i, student in enumerate(students, start=1):
            s = existing_students.get(student.id) or created_by_student[student.id]
            status = "avval bor" if student.id in existing_students else "yaratildi"
            print(f"{i:<4} {student.username:<14} {student.full_name:<42} {display_time(s.scheduled_at):<18} {status}")

    return len(created)


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="BIAo'-26 o'quvchilariga bugungi suhbatlarni yaratish")
    p.add_argument("--start", help="birinchi vaqt, HH:MM; bo'sh bo'lsa hozirdan 10 daqiqa keyin")
    p.add_argument("--duration", type=int, default=DEFAULT_DURATION_MIN, help="har bir suhbat daqiqasi (default: 20)")
    p.add_argument("--gap", type=int, default=DEFAULT_GAP_MIN, help="suhbatlar orasidagi tanaffus daqiqasi (default: 0)")
    p.add_argument("--subject", default=DEFAULT_SUBJECT, help="fan/mavzu nomi")
    return p


if __name__ == "__main__":
    cli = parser().parse_args()
    if cli.duration < 5 or cli.duration > 240 or cli.gap < 0:
        raise SystemExit("--duration kamida 5, --gap esa 0 yoki undan katta bo'lishi kerak")
    try:
        asyncio.run(main(cli))
    except ValueError as exc:
        raise SystemExit(f"Xato: {exc}") from exc
