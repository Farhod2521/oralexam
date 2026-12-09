"""Guruh talabalariga ketma-ket vaqt (slot) qo'yish va login/parollar ZIP'i."""

from __future__ import annotations

import io
import re
import uuid
import zipfile
from datetime import datetime, timedelta, timezone

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import bad_request
from app.models import ExamSession, Group, Role, SessionStatus, User
from app.utils import as_utc

DEFAULT_SUBJECT = "Oraliq nazorat"
DONE = (SessionStatus.in_progress, SessionStatus.finished, SessionStatus.graded)
PENDING = (SessionStatus.scheduled, SessionStatus.waiting)


async def group_students(db: AsyncSession, group_id: uuid.UUID, active_only: bool = False) -> list[User]:
    stmt = select(User).where(User.group_id == group_id, User.role == Role.student)
    if active_only:
        stmt = stmt.where(User.is_active.is_(True))
    return list((await db.execute(stmt.order_by(User.full_name))).scalars().all())


async def latest_sessions(db: AsyncSession, student_ids: list[uuid.UUID], teacher_id: uuid.UUID | None = None) -> dict:
    """Har bir talabaning eng oxirgi (bekor qilinmagan, arxivlanmagan) suhbati."""
    if not student_ids:
        return {}
    stmt = select(ExamSession).where(ExamSession.student_id.in_(student_ids), ExamSession.status != SessionStatus.cancelled,
                                     ExamSession.archived_at.is_(None))
    if teacher_id:
        stmt = stmt.where(ExamSession.teacher_id == teacher_id)
    out: dict = {}
    for s in (await db.execute(stmt.order_by(ExamSession.created_at))).scalars().all():
        out[s.student_id] = s
    return out


async def schedule_group(
    db: AsyncSession, group: Group, teacher: User, start: datetime, end: datetime | None, slot_minutes: int,
) -> int:
    """Faol talabalarni F.I.Sh. tartibida start'dan boshlab slot_minutes oralig'ida joylaydi.

    - suhbati boshlangan/tugagan talaba o'tkazib yuboriladi (slot egallamaydi);
    - hali boshlanmagan suhbat yangi vaqtga ko'chiriladi;
    - suhbati yo'q talabaga yangi suhbat yaratiladi.
    Commit chaqiruvchida. Qaytaradi: vaqt qo'yilgan talabalar soni.
    """
    start = as_utc(start)
    students = await group_students(db, group.id, active_only=True)
    if not students:
        raise bad_request("Guruhda faol talaba yo'q")
    sessions = await latest_sessions(db, [s.id for s in students], teacher.id)
    todo = [st for st in students if not (sessions.get(st.id) and sessions[st.id].status in DONE)]
    step = timedelta(minutes=slot_minutes)
    need_end = start + step * len(todo)
    if end and need_end > as_utc(end):
        raise bad_request(
            f"{len(todo)} ta talabaga {slot_minutes} daqiqadan vaqt yetmaydi: tugash vaqti kamida "
            f"{len(todo) * slot_minutes} daqiqadan keyin bo'lishi kerak"
        )

    subject = next((s.subject for s in sorted(sessions.values(), key=lambda x: as_utc(x.created_at), reverse=True)), None)
    if not subject:
        last = (await db.execute(
            select(ExamSession.subject).where(ExamSession.teacher_id == teacher.id).order_by(ExamSession.created_at.desc()).limit(1)
        )).scalar_one_or_none()
        subject = last or DEFAULT_SUBJECT

    at = start
    for st in todo:
        s = sessions.get(st.id)
        if s and s.status in PENDING:
            s.scheduled_at = at
            s.duration_min = slot_minutes
        else:
            sid = uuid.uuid4()
            db.add(ExamSession(
                id=sid, teacher_id=teacher.id, student_id=st.id, subject=subject, scheduled_at=at,
                duration_min=slot_minutes, room_name=f"exam-{sid}", show_questions_to_student=True,
                created_by=teacher.id,
            ))
        at += step
    return len(todo)


def _safe_name(name: str) -> str:
    return re.sub(r"[^\w\-'.]+", "_", name.replace("‘", "'").replace("’", "'")).strip("_") or "guruh"


def group_xlsx(group: Group, students: list[User], site_url: str = "") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Login-parol"
    ws.append([f"Guruh: {group.name}"])
    ws["A1"].font = Font(bold=True, size=13)
    if site_url:
        ws.append([f"Sayt: {site_url}"])
    ws.append([])
    ws.append(["№", "F.I.Sh.", "Login", "Parol"])
    hdr = ws.max_row
    for c in ws[hdr]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="0F766E")
        c.alignment = Alignment(horizontal="center")
    for i, u in enumerate(students, 1):
        ws.append([i, u.full_name, u.username, u.plain_password or "— (parol saqlanmagan)"])
    for col, w in zip("ABCD", (5, 46, 20, 24)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def credentials_zip(db: AsyncSession, site_url: str = "") -> bytes:
    """Har bir guruh uchun alohida xlsx (F.I.Sh., login, parol) — bitta ZIP ichida."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for g in (await db.execute(select(Group).order_by(Group.name))).scalars().all():
            students = await group_students(db, g.id)
            if students:
                zf.writestr(f"{_safe_name(g.name)}.xlsx", group_xlsx(g, students, site_url))
    return buf.getvalue()


ATT_LABELS = {
    "uz": {"title": "Davomat ro'yxati", "group": "Guruh", "date": "Sana", "cols": ["№", "Familiya Ism", "Guruh", "Davomat", "Izoh"],
           "file": "davomat", "sheet": "Davomat"},
    "ru": {"title": "Список посещаемости", "group": "Группа", "date": "Дата", "cols": ["№", "Фамилия Имя", "Группа", "Посещаемость", "Примечание"],
           "file": "davomat", "sheet": "Посещаемость"},
}


def attendance_xlsx(group: Group, students: list[User]) -> bytes:
    """Davomat uchun guruh ro'yxati: №, F.I.Sh., guruh va bo'sh belgi ustunlari (chop etishga moslangan)."""
    L = ATT_LABELS.get(group.language, ATT_LABELS["uz"])
    wb = Workbook()
    ws = wb.active
    ws.title = L["sheet"]
    ws.append([f"{L['title']} — {L['group']}: {group.name}"])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([f"{L['date']}: ____________________"])
    ws.append([])
    ws.append(L["cols"])
    hdr = ws.max_row
    thin = Side(style="thin", color="94A3B8")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for c in ws[hdr]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="0F766E")
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = border
    for i, u in enumerate(students, 1):
        ws.append([i, u.full_name, group.name, "", ""])
        for c in ws[ws.max_row]:
            c.border = border
        ws.row_dimensions[ws.max_row].height = 22
        ws.cell(ws.max_row, 1).alignment = Alignment(horizontal="center")
    for col, w in zip("ABCDE", (6, 44, 16, 16, 22)):
        ws.column_dimensions[col].width = w
    ws.print_title_rows = f"{hdr}:{hdr}"
    ws.page_setup.orientation = "portrait"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def attendance_zip(db: AsyncSession) -> bytes:
    """Har bir guruh uchun alohida davomat xlsx'i (faol talabalar, F.I.Sh. tartibida) — bitta ZIP."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for g in (await db.execute(select(Group).order_by(Group.name))).scalars().all():
            students = await group_students(db, g.id, active_only=True)
            if students:
                zf.writestr(f"{_safe_name(g.name)}_davomat.xlsx", attendance_xlsx(g, students))
    return buf.getvalue()


def now_stamp(tz_offset_min: int = -300) -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=tz_offset_min)).strftime("%Y%m%d_%H%M")
