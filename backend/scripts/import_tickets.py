"""Word (.docx) fayldan guruhlar va oraliq nazorat biletlarini yuklash.

Serverda (fayl GitHub'ga yuklanmaydi — konteynerga nusxalanadi):
    docker compose -f docker-compose.prod.yml cp "savollar.docx" backend:/tmp/savollar.docx
    docker compose -f docker-compose.prod.yml exec backend python -m scripts.import_tickets /tmp/savollar.docx

Yoki admin panel: "Biletlar" -> "Word fayldan yuklash".
Qayta ishga tushirish xavfsiz: biletlar guruh+raqam bo'yicha yangilanadi.
"""

import asyncio
import sys

from app.db import SessionLocal
from app.services.audit import audit
from app.services.tickets import import_tickets, parse_docx


async def main(path: str) -> None:
    with open(path, "rb") as f:
        parsed = parse_docx(f.read())
    async with SessionLocal() as db:
        rep = await import_tickets(db, parsed)
        await audit(db, "tickets_imported", data={**rep.as_dict(), "script": "import_tickets"})
        await db.commit()
    total = 0
    for g in parsed:
        n = len(g.tickets)
        total += n
        print(f"  {g.name or 'Zaxira biletlar':<20} {n:>3} ta bilet")
    print(f"Jami: {total} ta bilet.")
    print(f"Yangi guruhlar: {', '.join(rep.groups_created) or '—'}")
    print(f"Biletlar: +{rep.tickets_created} yangi, {rep.tickets_updated} yangilandi, "
          f"{rep.tickets_removed} o'chirildi, {rep.tickets_kept} saqlab qolindi (suhbatga bog'langan)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Foydalanish: python -m scripts.import_tickets /yo'l/savollar.docx")
    asyncio.run(main(sys.argv[1]))
