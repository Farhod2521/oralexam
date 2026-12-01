"""JSON fayldagi guruh va talabalarni bazaga yozadi, xohlansa imtihonlarni ham rejalaydi.

JSON ko'rinishi (namuna: data/kuchkarov_students.json):
    {
      "teacher": "kuchkarov",
      "subject": "Fan nomi",
      "groups": [
        {"name": "BIKLr-26", "language": "ru", "aliases": [], "students": ["F.I.Sh.", ...]}
      ]
    }

Serverda:
    # 1) faqat guruh va talabalarni yaratish (mavjudlari qayta yaratilmaydi)
    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.import_students_json data/kuchkarov_students.json

    # 2) + imtihonlar: 2026-12-02 09:00 dan har bir talabaga 15 daqiqa
    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.import_students_json data/kuchkarov_students.json --start "2026-12-02 09:00"

    # faqat ayrim guruhlar, kun 18:00 da tugasa ertasi kuni shu soatdan davom etadi
    ... --start "2026-12-02 09:00" --groups "BIKLr-26,MKr-26" --day-end 18:00

    # avval natijani ko'rish (bazaga hech narsa yozilmaydi)
    ... --start "2026-12-02 09:00" --dry-run

Qoidalar:
  * Guruh nomi apostrof turi va katta-kichik harfdan qat'i nazar topiladi; `aliases` dagi nom
    bilan bor bo'lsa (masalan Word fayldagi "SHTa-26"), o'sha guruh ishlatiladi — yangisi yaratilmaydi.
  * Talaba guruh + F.I.Sh. bo'yicha topiladi; bor bo'lsa paroli o'zgarmaydi.
  * Vaqt Toshkent vaqti (UTC+5). Talabalar JSON tartibida, ketma-ket `--interval` daqiqalik
    slotlarga qo'yiladi. O'qituvchining boshqa faol suhbati bilan to'qnashgan slot o'tkazib yuboriladi.
  * Shu o'qituvchi + shu fan bo'yicha bekor qilinmagan suhbati bor talabaga yangi suhbat yaratilmaydi.
  * Yangi parollar /tmp/<json nomi>_logins.xlsx ga ham yoziladi.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import secrets
import tempfile
import uuid
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

from sqlalchemy import func, select

from app.core.security import hash_password
from app.db import SessionLocal
from app.models import ExamSession, Group, Role, SessionStatus, User
from app.services import credentials
from app.services.audit import audit
from app.services.tickets import group_key
from app.utils import as_utc

TASHKENT = timezone(timedelta(hours=5), "Toshkent")
PERIOD = "202612"
ACTIVE = (SessionStatus.scheduled, SessionStatus.waiting, SessionStatus.in_progress)
_APOS = str.maketrans({c: "'" for c in "‘’ʻʼ`´"})


def name_key(s: str) -> str:
    return " ".join((s or "").translate(_APOS).split()).casefold()


def nice_name(s: str) -> str:
    """'ASQAROVA AZIZA ULUG'BEK QIZI' -> "Asqarova Aziza Ulug'bek qizi"."""
    words = []
    for w in s.translate(_APOS).split():
        lw = w.lower()
        words.append(lw if lw in ("qizi", "o'g'li", "kizi", "uli") else lw[:1].upper() + lw[1:])
    return " ".join(words)


def initial(word: str) -> str:
    w = re.sub(r"[^A-Za-z]", "", word.translate(_APOS).upper())
    return w[:2] if w[:2] in ("SH", "CH") else w[:1]


def base_login(full_name: str, seq: int) -> str:
    parts = full_name.split() + ["X", "X"]
    return f"{initial(parts[0]) or 'X'}{initial(parts[1]) or 'X'}-{PERIOD}{seq}"


def new_password() -> str:
    return str(secrets.randbelow(900000) + 100000)


def parse_start(raw: str) -> datetime:
    raw = raw.strip()
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M", "%d.%m.%Y %H:%M"):
        try:
            return datetime.strptime(raw, fmt).replace(tzinfo=TASHKENT)
        except ValueError:
            pass
    try:
        hh, mm = (int(x) for x in raw.split(":", 1))
        today = datetime.now(TASHKENT).date()
        return datetime.combine(today, time(hh, mm), tzinfo=TASHKENT)
    except ValueError as e:
        raise SystemExit('--start "YYYY-MM-DD HH:MM" yoki "HH:MM" ko\'rinishida bo\'lsin') from e


def parse_hhmm(raw: str) -> time:
    try:
        hh, mm = (int(x) for x in raw.split(":", 1))
        return time(hh, mm)
    except ValueError as e:
        raise SystemExit("--day-end HH:MM ko'rinishida bo'lsin") from e


def show(dt: datetime) -> str:
    return as_utc(dt).astimezone(TASHKENT).strftime("%d.%m.%Y %H:%M")


class Slots:
    """Ketma-ket slotlar: o'qituvchining band vaqtlarini va kun oxirini hisobga oladi."""

    def __init__(self, start: datetime, minutes: int, day_end: time | None, busy: list[tuple[datetime, datetime]]):
        self.cur = start
        self.step = timedelta(minutes=minutes)
        self.day_start = start.timetz()
        self.day_end = day_end
        self.busy = busy

    def next(self) -> datetime:
        while True:
            at, end = self.cur, self.cur + self.step
            local = at.astimezone(TASHKENT)
            if self.day_end and end.astimezone(TASHKENT) > datetime.combine(local.date(), self.day_end, tzinfo=TASHKENT):
                self.cur = datetime.combine(local.date() + timedelta(days=1), self.day_start)
                continue
            clash = next((b for b in self.busy if b[0] < end and at < b[1]), None)
            if clash:
                self.cur = clash[1]
                continue
            self.cur = end
            return at.astimezone(timezone.utc)


async def main(args: argparse.Namespace) -> None:
    spec = json.loads(Path(args.file).read_text(encoding="utf-8"))
    groups_spec = spec["groups"]
    if args.groups:
        wanted = [group_key(x) for x in args.groups.split(",") if x.strip()]
        by_key = {group_key(g["name"]): g for g in groups_spec}
        missing = [x for x in wanted if x not in by_key]
        if missing:
            raise SystemExit(f"JSON'da yo'q guruh(lar): {', '.join(missing)}")
        groups_spec = [by_key[k] for k in wanted]

    teacher_login = args.teacher or spec.get("teacher")
    subject = args.subject or spec.get("subject")
    new_creds: list[dict] = []
    report: list[tuple[str, str, str, str, str]] = []  # guruh, fio, login, parol, holat
    plan: list[tuple[str, str, str, str]] = []  # guruh, fio, vaqt, holat

    made = "yaratiladi (dry-run)" if args.dry_run else "yaratildi"
    if args.dry_run:
        print("*** DRY-RUN: faqat ko'rsatiladi, bazaga hech narsa YOZILMAYDI ***\n")
    async with SessionLocal() as db:
        all_groups = (await db.execute(select(Group))).scalars().all()
        groups_by_key = {group_key(g.name): g for g in all_groups}

        seq = 100
        resolved: list[tuple[Group, list[User]]] = []
        for gs in groups_spec:
            g = None
            for n in [gs["name"], *gs.get("aliases", [])]:
                g = groups_by_key.get(group_key(n))
                if g:
                    break
            lang = gs.get("language", "uz")
            if g is None:
                g = Group(name=gs["name"], language=lang)
                db.add(g)
                await db.flush()
                groups_by_key[group_key(g.name)] = g
                print(f"+ Guruh {made}: {g.name} ({lang})")
            else:
                note = "" if g.name == gs["name"] else f" (JSON'da: {gs['name']})"
                if g.language != lang:
                    g.language = lang
                    note += f", til -> {lang}"
                print(f"= Guruh bor: {g.name}{note}")

            members = (await db.execute(select(User).where(User.group_id == g.id))).scalars().all()
            by_name = {name_key(m.full_name): m for m in members}
            users: list[User] = []
            for raw in gs["students"]:
                seq += 1
                u = by_name.get(name_key(raw))
                if u:
                    report.append((g.name, u.full_name, u.username, "(o'zgarmadi)", "bor edi"))
                    users.append(u)
                    continue
                name = nice_name(raw)
                login = base_login(name, seq)
                suffix = 0
                while (await db.execute(select(User.id).where(func.lower(User.username) == login.lower()))).scalar_one_or_none():
                    suffix += 1
                    login = f"{base_login(name, seq)}-{suffix}"
                pw = new_password()
                u = User(role=Role.student, username=login, full_name=name, group_id=g.id,
                         password_hash=hash_password(pw), must_change_password=False, plain_password=pw)
                db.add(u)
                await db.flush()
                by_name[name_key(name)] = u
                users.append(u)
                report.append((g.name, name, login, pw, made))
                new_creds.append({"full_name": name, "role": "student", "group": g.name,
                                  "username": login, "password": pw, "phone": ""})
            resolved.append((g, users))

        await audit(db, "users_imported", data={"script": "import_students_json", "file": Path(args.file).name,
                                                "created": len(new_creds), "groups": [g.name for g, _ in resolved]})

        sessions_created = 0
        if args.start:
            teacher = (await db.execute(
                select(User).where(func.lower(User.username) == teacher_login.lower(), User.role == Role.teacher,
                                   User.is_active.is_(True))
            )).scalar_one_or_none()
            if not teacher:
                raise SystemExit(f"'{teacher_login}' loginli faol o'qituvchi topilmadi")
            start = parse_start(args.start)
            teacher_sessions = (await db.execute(
                select(ExamSession).where(ExamSession.teacher_id == teacher.id, ExamSession.status != SessionStatus.cancelled)
            )).scalars().all()
            busy = [(as_utc(s.scheduled_at), as_utc(s.scheduled_at) + timedelta(minutes=s.duration_min))
                    for s in teacher_sessions if s.status in ACTIVE]
            done = {s.student_id: s for s in teacher_sessions if s.subject == subject}
            slots = Slots(start, args.interval, parse_hhmm(args.day_end) if args.day_end else None, busy)

            for g, users in resolved:
                for u in users:
                    if not u.is_active:
                        plan.append((g.name, u.full_name, "-", "nofaol, o'tkazildi"))
                        continue
                    old = done.get(u.id)
                    if old:
                        plan.append((g.name, u.full_name, show(old.scheduled_at), f"avval bor ({old.status.value})"))
                        continue
                    at = slots.next()
                    sid = uuid.uuid4()
                    db.add(ExamSession(
                        id=sid, teacher_id=teacher.id, student_id=u.id, subject=subject, scheduled_at=at,
                        duration_min=args.interval, room_name=f"exam-{sid}",
                        show_questions_to_student=True, created_by=teacher.id,
                    ))
                    await audit(db, "session_created", actor_id=teacher.id, entity_type="session", entity_id=sid,
                                data={"source": "import_students_json", "group": g.name, "student": u.username,
                                      "scheduled_at": at.isoformat()})
                    sessions_created += 1
                    plan.append((g.name, u.full_name, show(at), made))

        if args.dry_run:
            await db.rollback()
        else:
            await db.commit()

    w = max((len(r[1]) for r in report), default=10)
    print()
    print(f"{'Guruh':<11} {'F.I.Sh.':<{w}}  {'Login':<16} {'Parol':<13} Holat")
    print("-" * (w + 56))
    for gname, name, login, pw, st in report:
        print(f"{gname:<11} {name:<{w}}  {login:<16} {pw:<13} {st}")
    print(f"\nTalabalar: jami {len(report)} | yangi {len(new_creds)}")

    if plan:
        print(f"\nImtihon jadvali (Toshkent vaqti, har biri {args.interval} daqiqa) — fan: {subject}")
        print("-" * (w + 50))
        for gname, name, at, st in plan:
            print(f"{gname:<11} {name:<{w}}  {at:<17} {st}")
        print(f"\nYangi suhbatlar: {sessions_created}")

    if args.dry_run:
        print("\n--dry-run: bazaga hech narsa yozilmadi.")
    elif new_creds:
        out = os.path.join(tempfile.gettempdir(), f"{Path(args.file).stem}_logins.xlsx")
        with open(out, "wb") as f:
            f.write(credentials.to_xlsx(new_creds))
        print(f"\nYangi parollar Excel'da: {out}")
        print(f"Kompyuterga olish:  docker compose -f docker-compose.prod.yml cp backend:{out} .")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="JSON'dan guruh/talabalarni import qilish va imtihonlarni rejalash")
    p.add_argument("file", help="JSON fayl, masalan data/kuchkarov_students.json")
    p.add_argument("--start", help='birinchi imtihon vaqti (Toshkent): "YYYY-MM-DD HH:MM" yoki "HH:MM" (bugun)')
    p.add_argument("--interval", type=int, default=15, help="har bir talabaga daqiqa (default: 15)")
    p.add_argument("--day-end", help="HH:MM — shu vaqtdan oshsa ertasi kuni --start soatidan davom etadi")
    p.add_argument("--groups", help="vergul bilan ajratilgan guruhlar (default: JSON'dagi hammasi)")
    p.add_argument("--teacher", help="o'qituvchi logini (default: JSON'dagi teacher)")
    p.add_argument("--subject", help="fan nomi (default: JSON'dagi subject)")
    p.add_argument("--dry-run", action="store_true", help="faqat ko'rsatish, bazaga yozmaslik")
    return p


if __name__ == "__main__":
    cli = parser().parse_args()
    if not 5 <= cli.interval <= 240:
        raise SystemExit("--interval 5..240 oralig'ida bo'lsin")
    asyncio.run(main(cli))
