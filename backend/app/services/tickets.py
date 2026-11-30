"""Oraliq nazorat biletlari: Word (.docx) fayldan o'qish va bazaga yozish.

Kutilgan tuzilish (har biri alohida paragraf):

    BIAo‘-26                 <- guruh nomi (keyingi qator "1-BILET" bo'lsa)
    1-BILET
    1. Savol ...
    2. Savol ...
    3. Savol ...
    2-BILET
    ...
    Zaxira biletlar          <- "zaxira" so'zi bor sarlavha — guruhga bog'lanmagan biletlar

Sarlavhagacha bo'lgan kirish matni e'tiborsiz qoldiriladi. Raqamsiz paragraf oldingi savolning davomi hisoblanadi.
"""

import io
import re
import uuid
from dataclasses import dataclass, field

from docx import Document
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ExamSession, Group, Ticket

_TICKET_RE = re.compile(r"^\s*(?:([0-9]+)\s*-\s*BILET\b|БИЛЕТ\s*(?:№|N|#)?\s*([0-9]+))", re.IGNORECASE)
_QUESTION_RE = re.compile(r"^\s*(\d+)\s*[.)]\s*(.+)$", re.DOTALL)
_APOSTROPHES = str.maketrans({c: "'" for c in "‘’ʻʼ`´"})


def group_key(name: str) -> str:
    """Guruh nomini solishtirish uchun: apostrof turlari va katta-kichik harf farqsiz."""
    return re.sub(r"\s+", "", (name or "").translate(_APOSTROPHES)).casefold()


def is_reserve(name: str) -> bool:
    value = (name or "").casefold()
    return "zaxira" in value or "резерв" in value


@dataclass
class ParsedTicket:
    number: int
    questions: list[str] = field(default_factory=list)


@dataclass
class ParsedGroup:
    name: str | None  # None — zaxira biletlar
    language: str = "uz"
    tickets: list[ParsedTicket] = field(default_factory=list)


def parse_docx(data: bytes, language: str | None = None) -> list[ParsedGroup]:
    try:
        doc = Document(io.BytesIO(data))
    except Exception as e:  # noqa: BLE001
        raise ValueError("Word fayl o'qilmadi. .docx formatidagi faylni yuklang.") from e
    lines = [p.text.strip() for p in doc.paragraphs if p.text and p.text.strip()]
    groups: list[ParsedGroup] = []
    cur_group: ParsedGroup | None = None
    cur_ticket: ParsedTicket | None = None
    for i, text in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        m_t = _TICKET_RE.match(text)
        if m_t:
            if cur_group is None:
                continue
            number = int(m_t.group(1) or m_t.group(2))
            cur_ticket = ParsedTicket(number=number)
            cur_group.tickets.append(cur_ticket)
            continue
        if _TICKET_RE.match(nxt) and not _QUESTION_RE.match(text):
            # sarlavha: guruh nomi yoki "Zaxira biletlar"
            inferred_ru = bool(re.search(r"[А-Яа-яЁё]", text) or "БИЛЕТ" in nxt.upper())
            cur_group = ParsedGroup(name=None if is_reserve(text) else text, language=language or ("ru" if inferred_ru else "uz"))
            groups.append(cur_group)
            cur_ticket = None
            continue
        if cur_ticket is None:
            continue  # kirish matni
        m_q = _QUESTION_RE.match(text)
        if m_q:
            cur_ticket.questions.append(m_q.group(2).strip())
        elif cur_ticket.questions:
            cur_ticket.questions[-1] += " " + text
    groups = [g for g in groups if g.tickets]
    if not groups:
        raise ValueError("Faylda biletlar topilmadi. Tuzilish: guruh nomi, «1-BILET», «1. Savol...».")
    return groups


@dataclass
class ImportReport:
    groups_created: list[str] = field(default_factory=list)
    groups_updated: list[str] = field(default_factory=list)
    tickets_created: int = 0
    tickets_updated: int = 0
    tickets_removed: int = 0
    tickets_kept: int = 0  # faylda yo'q, lekin suhbatga bog'langan — o'chirilmadi

    def as_dict(self) -> dict:
        return self.__dict__.copy()


async def find_group(db: AsyncSession, name: str) -> Group | None:
    key = group_key(name)
    for g in (await db.execute(select(Group))).scalars().all():
        if group_key(g.name) == key:
            return g
    return None


async def import_tickets(db: AsyncSession, parsed: list[ParsedGroup]) -> ImportReport:
    """Biletlarni guruh+raqam bo'yicha yangilaydi (upsert). Faylda yo'q biletlar o'chiriladi,
    agar ular biror suhbatga bog'lanmagan bo'lsa. Commit chaqiruvchida."""
    rep = ImportReport()
    for pg in parsed:
        group_id: uuid.UUID | None = None
        label = pg.name or "Zaxira"
        if pg.name:
            g = await find_group(db, pg.name)
            if g is None:
                g = Group(name=pg.name, language=pg.language)
                db.add(g)
                await db.flush()
                rep.groups_created.append(pg.name)
            else:
                if pg.language in ("uz", "ru") and g.language != pg.language:
                    g.language = pg.language
                if g.name != pg.name:
                    taken = (await db.execute(select(Group.id).where(Group.name == pg.name))).scalar_one_or_none()
                    if not taken:
                        g.name = pg.name  # "BIAo'-26" -> "BIAo‘-26" (fayldagi yozuv)
                rep.groups_updated.append(label)
            group_id = g.id
        else:
            rep.groups_updated.append(label)
        cond = Ticket.group_id == group_id if group_id else Ticket.group_id.is_(None)
        existing = {t.number: t for t in (await db.execute(select(Ticket).where(cond))).scalars().all()}
        seen: set[int] = set()
        for pt in pg.tickets:
            seen.add(pt.number)
            t = existing.get(pt.number)
            if t is None:
                db.add(Ticket(group_id=group_id, number=pt.number, questions=pt.questions))
                rep.tickets_created += 1
            elif list(t.questions or []) != pt.questions:
                t.questions = pt.questions
                rep.tickets_updated += 1
        for num, t in existing.items():
            if num in seen:
                continue
            used = (await db.execute(select(ExamSession.id).where(ExamSession.ticket_id == t.id).limit(1))).first()
            if used:
                rep.tickets_kept += 1
            else:
                await db.delete(t)
                rep.tickets_removed += 1
    await db.flush()
    return rep


async def tickets_for_group(db: AsyncSession, group_id: uuid.UUID | None) -> list[Ticket]:
    """O'quvchi tanlashi mumkin bo'lgan biletlar: o'z guruhiniki + zaxira."""
    cond = Ticket.group_id.is_(None)
    if group_id:
        cond = cond | (Ticket.group_id == group_id)
    rows = (await db.execute(select(Ticket).where(cond))).scalars().all()
    return sorted(rows, key=lambda t: (t.group_id is None, t.number))


async def ticket_scope(db: AsyncSession) -> tuple[set[uuid.UUID], bool]:
    """(biletlari bor guruhlar, zaxira biletlar bormi) — "bilet tanlash kerakmi"ni hisoblash uchun."""
    ids = (await db.execute(select(Ticket.group_id).distinct())).scalars().all()
    return {i for i in ids if i}, any(i is None for i in ids)
