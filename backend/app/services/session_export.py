"""O'qituvchi suhbatlari ro'yxatini Excel (XLSX) va Word (DOCX) ga eksport qilish."""

import io
from datetime import datetime, timedelta

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

from app.models import ExamSession
from app.utils import as_utc, format_phone

STATUS_UZ = {
    "scheduled": "Rejalashtirilgan", "waiting": "Kutilmoqda", "in_progress": "Jarayonda",
    "finished": "Tugadi", "graded": "Baholandi", "cancelled": "Bekor qilingan",
}
DECISION_UZ = {"accepted": "Qabul qilindi", "suspicious": "Shubhali", "rejected": "Bekor qilindi"}

COLUMNS = ["№", "Vaqti", "O'quvchi", "Guruh", "Telefon", "Fan / mavzu", "Holat", "Shubha balli", "Ball", "Qaror"]
BRAND = "0E9484"


def rows_for(sessions: list[ExamSession], tz_offset_min: int) -> list[list[str]]:
    """Jadval qatorlari. tz_offset_min — brauzerning getTimezoneOffset() qiymati (UTC - lokal)."""
    out = []
    for i, s in enumerate(sessions, start=1):
        local = as_utc(s.scheduled_at) - timedelta(minutes=tz_offset_min)
        g = s.grade
        show_score = s.status.value not in ("scheduled", "cancelled")
        out.append([
            str(i),
            local.strftime("%d.%m.%Y %H:%M"),
            s.student.full_name,
            s.student.group.name if s.student.group else "",
            format_phone(s.student.phone),
            s.subject,
            STATUS_UZ.get(s.status.value, s.status.value),
            f"{s.suspicion_score:.0f}" if show_score else "",
            f"{g.score:g} / {g.scale_max}" if g else "",
            DECISION_UZ.get(g.decision.value, "") if g else "",
        ])
    return out


def to_xlsx(rows: list[list[str]], title: str, subtitle: str) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Suhbatlar"
    ws.append([title])
    ws["A1"].font = Font(bold=True, size=14, color="0F1B3D")
    ws.append([subtitle])
    ws["A2"].font = Font(size=10, color="64748B")
    ws.append([])
    ws.append(COLUMNS)
    thin = Side(style="thin", color="E2E8F0")
    for c in ws[4]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=BRAND)
        c.alignment = Alignment(vertical="center", horizontal="center")
    for r in rows:
        # № va ballarni son sifatida yozamiz — Excel'da saralash/hisoblash uchun
        vals: list = list(r)
        vals[0] = int(r[0])
        if r[7]:
            vals[7] = int(r[7])
        ws.append(vals)
    for row in ws.iter_rows(min_row=4, max_row=ws.max_row):
        for c in row:
            c.border = Border(top=thin, bottom=thin, left=thin, right=thin)
    for col, w in zip("ABCDEFGHIJ", (6, 18, 30, 10, 19, 28, 16, 13, 12, 16)):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "A5"
    ws.auto_filter.ref = f"A4:J{max(ws.max_row, 4)}"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _shade(cell, hex_color: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


def _repeat_header(row) -> None:
    tr_pr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    tr_pr.append(el)


def to_docx(rows: list[list[str]], title: str, subtitle: str) -> bytes:
    doc = Document()
    sec = doc.sections[0]
    sec.orientation = WD_ORIENT.LANDSCAPE
    sec.page_width, sec.page_height = Cm(29.7), Cm(21.0)
    for side in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(sec, side, Cm(1.5))

    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(9.5)

    h = doc.add_paragraph()
    run = h.add_run(title)
    run.bold = True
    run.font.size = Pt(18)
    run.font.color.rgb = RGBColor(0x0F, 0x1B, 0x3D)
    p = doc.add_paragraph()
    r2 = p.add_run(subtitle)
    r2.font.size = Pt(9.5)
    r2.font.color.rgb = RGBColor(0x64, 0x74, 0x8B)

    widths = [Cm(w) for w in (1.0, 3.0, 5.0, 1.6, 3.4, 4.6, 2.8, 2.0, 2.0, 2.8)]
    table = doc.add_table(rows=1, cols=len(COLUMNS))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = table.rows[0]
    _repeat_header(hdr)
    for i, name in enumerate(COLUMNS):
        cell = hdr.cells[i]
        cell.width = widths[i]
        _shade(cell, BRAND)
        cell.text = ""
        rr = cell.paragraphs[0].add_run(name)
        rr.bold = True
        rr.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
    for n, r in enumerate(rows):
        cells = table.add_row().cells
        for i, v in enumerate(r):
            cells[i].width = widths[i]
            cells[i].text = v
            if i == 2:
                cells[i].paragraphs[0].runs[0].bold = True if v else False
            if n % 2:
                _shade(cells[i], "F1F5F9")
    if not rows:
        doc.add_paragraph("Tanlangan filtrlar bo'yicha suhbat topilmadi.")
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def subtitle_for(teacher_name: str | None, filters: list[str], total: int, generated_at: datetime) -> str:
    parts = []
    if teacher_name:
        parts.append(f"O'qituvchi: {teacher_name}")
    parts.extend(filters)
    parts.append(f"Jami: {total} ta")
    parts.append(f"Yaratildi: {generated_at.strftime('%d.%m.%Y %H:%M')}")
    return " · ".join(parts)
