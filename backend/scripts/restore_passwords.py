"""Avval berilgan parollarni Excel fayl(lar)dan bazaga (users.plain_password) qaytaradi.

Parollar bazada faqat hash ko'rinishida saqlanadi, shuning uchun login/parol ZIP'ida ko'rinishi
uchun ochiq parolni skript chiqargan Excel'dan olish kerak. Har bir parol hash bilan tekshiriladi:
mos kelmasa (talaba parolni almashtirgan bo'lsa) yozilmaydi.

    docker compose -f docker-compose.prod.yml exec backend \
      python -m scripts.restore_passwords /tmp/kuchkarov_students_logins.xlsx /tmp/biao26_logins.xlsx

Excel'i yo'qolgan talabalarga yangi 6 xonali parol berish (ESKI PAROL ISHLAMAY QOLADI):
    ... python -m scripts.restore_passwords --reset-missing --groups "BIAo'-26"

Guruhdagi BARCHA talabalarga yangi 6 xonali parol berish (saqlangan bo'lsa ham):
    ... python -m scripts.restore_passwords --reset-groups "BIAo'-26"
"""

from __future__ import annotations

import argparse
import asyncio
import re

from openpyxl import load_workbook
from sqlalchemy import func, select

from app.core.security import generate_student_password, hash_password, verify_password
from app.db import SessionLocal
from app.models import Group, Role, User
from app.services.audit import audit
from app.services.tickets import group_key


def _key(v) -> str:
    return re.sub(r"[^a-z0-9]", "", str(v or "").casefold())


def read_pairs(path: str) -> list[tuple[str, str]]:
    ws = load_workbook(path, read_only=True, data_only=True).active
    rows = list(ws.iter_rows(values_only=True))
    for i, r in enumerate(rows):
        keys = [_key(x) for x in r]
        if "login" in keys and "parol" in keys:
            li, pi = keys.index("login"), keys.index("parol")
            out = []
            for x in rows[i + 1:]:
                login = str(x[li] or "").strip() if li < len(x) else ""
                pw = str(x[pi] or "").strip() if pi < len(x) else ""
                if login and pw:
                    out.append((login, pw))
            return out
    raise SystemExit(f"{path}: 'Login' va 'Parol' ustunlari topilmadi")


async def main(args: argparse.Namespace) -> None:
    restored = wrong = unknown = reset = 0
    async with SessionLocal() as db:
        for path in args.files:
            for login, pw in read_pairs(path):
                u = (await db.execute(select(User).where(func.lower(User.username) == login.lower()))).scalar_one_or_none()
                if not u or u.role != Role.student:
                    unknown += 1
                    continue
                if verify_password(pw, u.password_hash):
                    u.plain_password = pw
                    restored += 1
                else:
                    wrong += 1
                    print(f"! {login}: parol mos kelmadi (talaba almashtirgan bo'lishi mumkin)")

        if args.reset_missing or args.reset_groups:
            stmt = select(User).where(User.role == Role.student)
            if not args.reset_groups:
                stmt = stmt.where(User.plain_password.is_(None))
            names = args.reset_groups or args.groups
            if names:
                wanted = {group_key(x) for x in names.split(",") if x.strip()}
                ids = [g.id for g in (await db.execute(select(Group))).scalars().all() if group_key(g.name) in wanted]
                stmt = stmt.where(User.group_id.in_(ids))
            for u in (await db.execute(stmt.order_by(User.full_name))).scalars().all():
                pw = generate_student_password()
                u.password_hash = hash_password(pw)
                u.plain_password = pw
                reset += 1
                print(f"* {u.group.name if u.group else '-'} | {u.full_name} | {u.username} | {pw}")

        await audit(db, "passwords_restored", data={"restored": restored, "mismatch": wrong, "reset": reset})
        await db.commit()
    print(f"\nTiklandi: {restored} | mos kelmadi: {wrong} | topilmadi: {unknown} | yangi parol: {reset}")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Excel'dan o'quvchi parollarini bazaga qaytarish")
    p.add_argument("files", nargs="*", help="skriptlar chiqargan *_logins.xlsx fayllar")
    p.add_argument("--reset-missing", action="store_true", help="paroli saqlanmagan o'quvchilarga yangi parol berish")
    p.add_argument("--groups", help="--reset-missing faqat shu guruhlar uchun (vergul bilan)")
    p.add_argument("--reset-groups", help="shu guruhlardagi barcha talabalarga yangi parol (vergul bilan)")
    a = p.parse_args()
    if not a.files and not a.reset_missing and not a.reset_groups:
        p.error("fayl, --reset-missing yoki --reset-groups kerak")
    asyncio.run(main(a))
