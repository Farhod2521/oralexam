"""BIAo‘-26 guruhi: 17 ta o'quvchi va o'qituvchini qo'shadi.

    Serverda:  docker compose -f docker-compose.prod.yml exec backend python -m scripts.add_biao26
    Lokal:     docker compose exec backend python -m scripts.add_biao26

O'quvchi logini:  familiya va ism bosh harflari + davr (YYYYMM) + tartib raqami
    Abidjanova Shohida Alisherovna, 1-o'quvchi  ->  ASH-2026121
    (O'zbek harflari: Sh, Ch — ikki harf; O‘, G‘ — bitta harf)
Paroli: 6 xonali tasodifiy son (faqat yaratilganda chiqariladi — saqlab qo'ying!).
O'qituvchi:  kuchkarov / 12345678

Qayta ishga tushirish xavfsiz: o'quvchi guruh+ism bo'yicha topiladi (oldingi student-1 kabi
loginlar yangi formatga o'tkaziladi), mavjud parollar o'zgarmaydi.
Hamma parollarni qayta yaratish:  ... python -m scripts.add_biao26 --reset-passwords
Natija Excel'da ham saqlanadi: /tmp/biao26_logins.xlsx (docker compose cp bilan olinadi).
"""

import asyncio
import os
import re
import secrets
import sys
import tempfile

from sqlalchemy import func, select

from app.core.security import hash_password
from app.db import SessionLocal
from app.models import Role, User
from app.services import credentials
from app.services.audit import audit
from app.services.tickets import find_group

GROUP_NAME = "BIAo‘-26"
PERIOD = "202612"  # login ichidagi yil va oy: 2026-yil, 12-oy
OUT_XLSX = os.path.join(tempfile.gettempdir(), "biao26_logins.xlsx")  # konteynerda: /tmp/...

TEACHER = {"username": "kuchkarov", "password": "12345678", "full_name": "KUCHKAROV RUSTAM ATAJANOVICH"}

STUDENTS = [
    "ABIDJANOVA SHOHIDA ALISHEROVNA",
    "ASQAROVA AZIZA ULUG'BEK QIZI",
    "AXMEDOVA BARNO BAXTIYOR QIZI",
    "BAXODIROVA DIYORA BOTIR QIZI",
    "BEKCHANOVA DILNURA DAVRON QIZI",
    "MAHMUDJONOVA SABRINA UMARALI QIZI",
    "MASHARIPOV SAN'ATBEK UMARBEK O'G'LI",
    "MUTALIBJONOV XUSNIDDIN G'AYRATJON O'G'LI",
    "OLTIBOYEVA MOXINUR O'TKIR QIZI",
    "PARPIYEV SARDORBEK PO'LOTJON O'G'LI",
    "QAHHOROVA MUSLIMAXON JUMAVOY QIZI",
    "RO'ZIBOYEVA ZARNIGOR ILXOMJON QIZI",
    "SA'DULLAYEVA MAMURA ABDUQAXOR QIZI",
    "SAGDULLAYEVA NODIRA SOBIR QIZI",
    "TURSUNQULOVA MOHIRA TO'LQIN QIZI",
    "YO'LLIYEV BAYRAMALI ABDUVALI O'G'LI",
    "YOZMUROTOVA MAFTUNA YUSUFOVNA",
]

_APOS = str.maketrans({c: "'" for c in "‘’ʻʼ`´"})


def nice_name(s: str) -> str:
    """'ASQAROVA AZIZA ULUG'BEK QIZI' -> "Asqarova Aziza Ulug'bek qizi"."""
    words = []
    for w in s.translate(_APOS).split():
        lw = w.lower()
        words.append(lw if lw in ("qizi", "o'g'li") else lw[:1].upper() + lw[1:])
    return " ".join(words)


def initial(word: str) -> str:
    """O'zbekcha bosh harf: Sh/Ch — 2 harf, qolganlari 1 harf (lotin, apostrofsiz)."""
    w = re.sub(r"[^A-Za-z]", "", word.translate(_APOS).upper())
    if w[:2] in ("SH", "CH"):
        return w[:2]
    return w[:1]


def student_login(full_name: str, row: int) -> str:
    parts = full_name.split()
    return f"{initial(parts[0])}{initial(parts[1])}-{PERIOD}{row}"


def new_password() -> str:
    return str(secrets.randbelow(900000) + 100000)  # 6 xonali, 0 bilan boshlanmaydi


async def main() -> None:
    reset = "--reset-passwords" in sys.argv
    rows: list[dict] = []
    table: list[tuple] = []
    async with SessionLocal() as db:
        group = await find_group(db, GROUP_NAME)
        if group is None:
            from app.models import Group

            group = Group(name=GROUP_NAME)
            db.add(group)
            await db.flush()
            print(f"Guruh yaratildi: {GROUP_NAME}")
        else:
            print(f"Guruh bor: {group.name}")

        # O'qituvchi
        t = (await db.execute(select(User).where(func.lower(User.username) == TEACHER["username"]))).scalar_one_or_none()
        if t is None:
            t = User(role=Role.teacher, username=TEACHER["username"], full_name=nice_name(TEACHER["full_name"]),
                     password_hash=hash_password(TEACHER["password"]), must_change_password=False)
            db.add(t)
            st = "yaratildi"
        elif reset:
            t.password_hash = hash_password(TEACHER["password"])
            st = "parol yangilandi"
        else:
            st = "bor edi"
        table.append(("O'qit.", t.full_name, TEACHER["username"], TEACHER["password"], st))

        members = (await db.execute(select(User).where(User.group_id == group.id))).scalars().all()
        by_name = {m.full_name.translate(_APOS).casefold(): m for m in members}

        for i, raw in enumerate(STUDENTS, start=1):
            name = nice_name(raw)
            login = student_login(name, i)
            u = by_name.get(name.casefold())
            if u is None:
                u = (await db.execute(select(User).where(func.lower(User.username) == login.lower()))).scalar_one_or_none()
            pw = None
            if u is None:
                pw = new_password()
                u = User(role=Role.student, username=login, full_name=name, group_id=group.id,
                         password_hash=hash_password(pw), must_change_password=False, plain_password=pw)
                db.add(u)
                st = "yaratildi"
            else:
                changed_login = u.username != login
                if changed_login:
                    clash = (await db.execute(
                        select(User.id).where(func.lower(User.username) == login.lower(), User.id != u.id)
                    )).scalar_one_or_none()
                    if clash:
                        login = f"{login}-{group.name[:2].upper()}"
                    u.username = login
                u.group_id = group.id
                u.full_name = name
                if reset or changed_login:
                    pw = new_password()
                    u.password_hash = hash_password(pw)
                    u.plain_password = pw
                    u.must_change_password = False
                st = "login yangilandi" if changed_login else ("parol yangilandi" if pw else "bor edi")
            table.append((str(i), name, login, pw or "(o'zgarmadi)", st))
            if pw:
                rows.append({"full_name": name, "role": "student", "group": group.name,
                             "username": login, "password": pw, "phone": ""})

        await audit(db, "users_imported", data={"group": group.name, "count": len(STUDENTS), "script": "add_biao26"})
        await db.commit()

    w = max(len(r[1]) for r in table)
    print()
    print(f"{'№':<7} {'F.I.Sh.':<{w}}  {'Login':<14} {'Parol':<13} Holat")
    print("-" * (w + 50))
    for n, name, login, pw, st in table:
        print(f"{n:<7} {name:<{w}}  {login:<14} {pw:<13} {st}")
    if rows:
        with open(OUT_XLSX, "wb") as f:
            f.write(credentials.to_xlsx(rows))
        print(f"\nYangi parollar Excel'da: {OUT_XLSX}")
        print("Kompyuterga olish:  docker compose -f docker-compose.prod.yml cp backend:/tmp/biao26_logins.xlsx .")


if __name__ == "__main__":
    asyncio.run(main())
