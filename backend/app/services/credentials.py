"""Vaqtinchalik parollar paketi.

Parollar bcrypt bilan saqlanadi, shuning uchun ochiq parolni faqat yaratilgan paytda
eksport qilish mumkin. Paket Redis'da 30 daqiqa turadi va Excel/PDF qilib yuklab olinadi.
"""

import io
import json
import uuid

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.core.redis import get_redis
from app.utils import format_phone

TTL_S = 30 * 60
ROLE_UZ = {"admin": "Admin", "teacher": "O'qituvchi", "student": "O'quvchi"}


async def store_batch(rows: list[dict]) -> str:
    batch_id = uuid.uuid4().hex
    await get_redis().set(f"cred:{batch_id}", json.dumps(rows), ex=TTL_S)
    return batch_id


async def load_batch(batch_id: str) -> list[dict] | None:
    raw = await get_redis().get(f"cred:{batch_id}")
    return json.loads(raw) if raw else None


def to_xlsx(rows: list[dict], login_url: str = "") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Kirish ma'lumotlari"
    headers = ["F.I.Sh.", "Rol", "Guruh", "Telefon raqam", "Vaqtinchalik parol"]
    ws.append(headers)
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="0F9E8C")
    for r in rows:
        ws.append([r["full_name"], ROLE_UZ.get(r["role"], r["role"]), r.get("group") or "", format_phone(r.get("phone")), r["password"]])
    for col, w in zip("ABCDE", (34, 14, 14, 20, 20)):
        ws.column_dimensions[col].width = w
    if login_url:
        ws.append([])
        ws.append([f"Kirish manzili: {login_url}"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _ascii(s: str) -> str:
    # Standart PDF shriftlari uchun o'zbekcha belgilarni soddalashtiramiz
    return (s or "").replace("ʻ", "'").replace("ʼ", "'").replace("‘", "'").replace("’", "'")


def to_pdf(rows: list[dict], login_url: str = "") -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=36, rightMargin=36, topMargin=36, bottomMargin=36)
    styles = getSampleStyleSheet()
    story = [Paragraph("OralExam — telefon raqamlar va vaqtinchalik parollar", styles["Title"])]
    if login_url:
        story.append(Paragraph(f"Kirish manzili: {login_url}", styles["Normal"]))
    story.append(Paragraph("Tizimga telefon raqam va parol bilan kiriladi. Birinchi kirishda parolni o'zgartirish so'raladi.", styles["Normal"]))
    story.append(Spacer(1, 12))
    data = [["F.I.Sh.", "Rol", "Guruh", "Telefon", "Parol"]]
    for r in rows:
        data.append([
            _ascii(r["full_name"]), ROLE_UZ.get(r["role"], r["role"]), _ascii(r.get("group") or ""),
            format_phone(r.get("phone")), r["password"],
        ])
    t = Table(data, colWidths=[160, 65, 60, 125, 100], repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0F9E8C")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTNAME", (3, 1), (4, -1), "Courier-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F5F9")]),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(t)
    doc.build(story)
    return buf.getvalue()
