"""BIAo'-26 guruhi: 17 ta o'quvchi va o'qituvchini qo'shadi.

    Serverda:  docker compose -f docker-compose.prod.yml exec backend python -m scripts.add_biao26
    Lokal:     docker compose exec backend python -m scripts.add_biao26

Login / parol:
    o'quvchilar:  student-1 ... student-17   (parol login bilan bir xil: student-1 ...)
    o'qituvchi:   kuchkarov                  (parol: 12345678)

Qayta ishga tushirish xavfsiz: bor foydalanuvchilar qayta yaratilmaydi, faqat guruhga biriktiriladi.
Parollarni qayta o'rnatish kerak bo'lsa:  ... python -m scripts.add_biao26 --reset-passwords
"""

import asyncio
import sys

from sqlalchemy import func, select

from app.core.security import hash_password
from app.db import SessionLocal
from app.models import Group, Role, User
from app.services.audit import audit

GROUP_NAME = "BIAo'-26"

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


def nice_name(s: str) -> str:
    """'ASQAROVA AZIZA ULUG'BEK QIZI' -> "Asqarova Aziza Ulug'bek qizi" (apostrofdan keyin kichik harf)."""
    words = []
    for w in s.split():
        lw = w.lower()
        words.append(lw if lw in ("qizi", "o'g'li") else lw[:1].upper() + lw[1:])
    return " ".join(words)


async def upsert_user(db, *, username: str, password: str, full_name: str, role: Role,
                      group_id, reset: bool) -> tuple[User, str]:
    u = (await db.execute(select(User).where(func.lower(User.username) == username.lower()))).scalar_one_or_none()
    if u is None:
        u = User(
            role=role, username=username, full_name=full_name, group_id=group_id,
            password_hash=hash_password(password), must_change_password=False,
        )
        db.add(u)
        return u, "yaratildi"
    u.group_id = group_id if role == Role.student else u.group_id
    if reset:
        u.password_hash = hash_password(password)
        u.must_change_password = False
        return u, "bor edi, parol yangilandi"
    return u, "bor edi (o'zgarmadi)"


async def main() -> None:
    reset = "--reset-passwords" in sys.argv
    async with SessionLocal() as db:
        group = (await db.execute(select(Group).where(Group.name == GROUP_NAME))).scalar_one_or_none()
        if group is None:
            group = Group(name=GROUP_NAME)
            db.add(group)
            await db.flush()
            print(f"Guruh yaratildi: {GROUP_NAME}")
        else:
            print(f"Guruh bor: {GROUP_NAME}")

        rows = []
        t, st = await upsert_user(
            db, username=TEACHER["username"], password=TEACHER["password"],
            full_name=nice_name(TEACHER["full_name"]), role=Role.teacher, group_id=None, reset=reset,
        )
        rows.append(("O'qituvchi", t.full_name, TEACHER["username"], TEACHER["password"], st))

        for i, name in enumerate(STUDENTS, start=1):
            login = f"student-{i}"
            u, st = await upsert_user(
                db, username=login, password=login, full_name=nice_name(name),
                role=Role.student, group_id=group.id, reset=reset,
            )
            rows.append((f"{i}", u.full_name, login, login, st))

        await audit(db, "users_imported", data={"group": GROUP_NAME, "count": len(rows), "script": "add_biao26"})
        await db.commit()

    w = max(len(r[1]) for r in rows)
    print()
    print(f"{'№':<11} {'F.I.Sh.':<{w}}  {'Login':<11} {'Parol':<11} Holat")
    print("-" * (w + 50))
    for n, name, login, pw, st in rows:
        print(f"{n:<11} {name:<{w}}  {login:<11} {pw:<11} {st}")


if __name__ == "__main__":
    asyncio.run(main())
