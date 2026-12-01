"""Rus guruhlar uchun talabalar ro'yxatini CSV yoki XLSX dan qo'shadi.

XLSX ustunlari (sarlavha nomlari moslashuvchan):
    Guruh | Talabaning F.I.Sh. | Login (ixtiyoriy) | Parol (ixtiyoriy)

Misol:
    docker compose -f docker-compose.prod.yml cp rus_students.xlsx backend:/tmp/rus_students.xlsx
    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.import_russian_students /tmp/rus_students.xlsx

Har bir guruh `language=ru` bilan yaratiladi. Mavjud ism+guruh foydalanuvchisi takrorlanmaydi.
"""

import asyncio
import csv
import io
import re
import sys
from pathlib import Path

from openpyxl import load_workbook
from sqlalchemy import func, select

from app.core.security import generate_student_password, hash_password
from app.db import SessionLocal
from app.models import Group, Role, User
from app.services.audit import audit
from app.utils import normalize_phone


def cell(v) -> str:
    return "" if v is None else str(v).strip()


def header_key(v: str) -> str:
    return re.sub(r"[^a-zа-яё0-9]", "", v.casefold())


def read_rows(path: str) -> list[dict]:
    p = Path(path)
    if p.suffix.casefold() in (".xlsx", ".xlsm"):
        ws = load_workbook(path, read_only=True, data_only=True).active
        raw = list(ws.iter_rows(values_only=True))
        if not raw:
            return []
        headers = [header_key(cell(x)) for x in raw[0]]
        rows = [dict(zip(headers, [cell(x) for x in r])) for r in raw[1:]]
    else:
        with open(path, encoding="utf-8-sig", newline="") as f:
            rows = [{header_key(k): (v or "").strip() for k, v in r.items()} for r in csv.DictReader(f)]
    def get(r, *keys):
        for k in keys:
            if k in r and r[k]: return r[k]
        return ""
    out = []
    for i, r in enumerate(rows, 2):
        group = get(r, "guruh", "группа", "group")
        name = get(r, "talabaningfish", "talabafish", "фио", "фиш", "full_name", "fullname")
        # CSV/XLSX shablonidagi bo'sh namunaviy qatorlarni tashlab ketamiz.
        if not group and not name:
            continue
        if not group or not name:
            raise ValueError(f"{i}-qator: Guruh va F.I.Sh. majburiy")
        out.append({"group": group, "full_name": name, "username": get(r, "login", "username"), "password": get(r, "parol", "пароль", "password")})
    return out


async def main(path: str) -> None:
    rows = read_rows(path)
    if not rows:
        raise SystemExit("Faylda talabalar topilmadi")
    created = 0
    credentials = []
    async with SessionLocal() as db:
        groups = {}
        for r in rows:
            g = groups.get(r["group"])
            if not g:
                g = (await db.execute(select(Group).where(Group.name == r["group"]))).scalar_one_or_none()
                if not g:
                    g = Group(name=r["group"], language="ru")
                    db.add(g); await db.flush()
                elif g.language != "ru":
                    g.language = "ru"
                groups[r["group"]] = g
            name = r["full_name"]
            u = (await db.execute(select(User).where(User.group_id == g.id, func.lower(User.full_name) == name.casefold()))).scalar_one_or_none()
            if u:
                continue
            login = r["username"] or f"ru-student-{created + 1}"
            while (await db.execute(select(User.id).where(func.lower(User.username) == login.casefold()))).scalar_one_or_none():
                login += "-2"
            password = r["password"] or generate_student_password()
            u = User(role=Role.student, username=login, full_name=name, group_id=g.id,
                     password_hash=hash_password(password), must_change_password=False, plain_password=password)
            db.add(u); created += 1
            credentials.append({"full_name": name, "group": g.name, "role": "student", "username": login, "password": password, "phone": ""})
        await audit(db, "russian_students_imported", data={"rows": len(rows), "created": created})
        await db.commit()
    print(f"Guruhlar: {len(groups)} ta | Yangi talabalar: {created} ta")
    for r in credentials: print(f"{r['group']} | {r['full_name']} | {r['username']} | {r['password']}")


if __name__ == "__main__":
    if len(sys.argv) != 2: raise SystemExit("Foydalanish: python -m scripts.import_russian_students file.xlsx")
    asyncio.run(main(sys.argv[1]))
