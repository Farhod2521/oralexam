"""Excel'dan foydalanuvchilarni import qilish va natijalarni eksport qilish."""

import io
import re

from app.utils import normalize_phone

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill

HEADER_FILL = PatternFill("solid", fgColor="0F9E8C")

# Import shabloni ustunlari
IMPORT_COLUMNS = ["F.I.Sh.", "Rol (student/teacher)", "Guruh", "Login (ixtiyoriy)", "Telefon (ixtiyoriy)"]

_TRANSLIT = str.maketrans({
    "ʻ": "", "ʼ": "", "'": "", "’": "", "‘": "", "`": "",
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j", "з": "z", "и": "i",
    "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t",
    "у": "u", "ф": "f", "х": "x", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "", "ы": "i", "ь": "",
    "э": "e", "ю": "yu", "я": "ya", "ў": "o", "қ": "q", "ғ": "g", "ҳ": "h",
})

ROLE_ALIASES = {
    "student": "student", "o'quvchi": "student", "oquvchi": "student", "talaba": "student", "ученик": "student",
    "teacher": "teacher", "o'qituvchi": "teacher", "oqituvchi": "teacher", "учитель": "teacher",
}


def _style_header(ws) -> None:
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = HEADER_FILL


def import_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Foydalanuvchilar"
    ws.append(IMPORT_COLUMNS)
    ws.append(["Aliyev Vali", "student", "1-guruh", "", ""])
    ws.append(["Karimova Nodira", "teacher", "", "nkarimova", "+998 91 765 43 21"])
    _style_header(ws)
    for col, w in zip("ABCDE", (34, 22, 14, 20, 22)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def slug_username(full_name: str) -> str:
    parts = [p for p in re.split(r"\s+", full_name.strip().lower()) if p]
    parts = [p.translate(_TRANSLIT) for p in parts]
    parts = [re.sub(r"[^a-z0-9]", "", p) for p in parts]
    parts = [p for p in parts if p]
    if not parts:
        return "user"
    base = parts[0]
    if len(parts) > 1:
        base = f"{parts[0]}.{parts[1][0]}"
    return base[:40]


def _cell(c) -> str:
    if c is None:
        return ""
    # Excel raqamli katakni float qilib berishi mumkin: 998901234567.0
    if isinstance(c, float) and c.is_integer():
        return str(int(c))
    return str(c).strip()


def parse_import(data: bytes) -> tuple[list[dict], list[str]]:
    """Qaytaradi: (qatorlar, xatolar)."""
    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception:  # noqa: BLE001
        return [], ["Fayl o'qilmadi. .xlsx formatidagi faylni yuklang."]
    ws = wb.active
    rows: list[dict] = []
    errors: list[str] = []
    for idx, row in enumerate(ws.iter_rows(min_row=2, values_only=True), start=2):
        cells = [_cell(c) for c in (list(row) + [None] * 5)[:5]]
        full_name, role_raw, group, username, phone_raw = cells
        if not any(cells):
            continue
        if not full_name:
            errors.append(f"{idx}-qator: F.I.Sh. bo'sh")
            continue
        role = ROLE_ALIASES.get(role_raw.lower().replace("ʻ", "'"), None) if role_raw else "student"
        if role is None:
            errors.append(f"{idx}-qator: noma'lum rol '{role_raw}'")
            continue
        if username and not re.fullmatch(r"[A-Za-z0-9._-]{3,64}", username):
            errors.append(f"{idx}-qator: login faqat lotin harf, raqam, . _ - bo'lishi kerak (3–64 belgi)")
            continue
        phone = None
        if phone_raw:
            phone = normalize_phone(phone_raw)
            if not phone:
                errors.append(f"{idx}-qator: telefon raqam noto'g'ri '{phone_raw}' (masalan: +998 90 123 45 67)")
                continue
        rows.append({"full_name": full_name, "role": role, "group": group or None, "username": username or None,
                     "phone": phone, "row": idx})
    return rows, errors


def results_xlsx(rows: list[dict], scale_label: str) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Natijalar"
    ws.append([
        "O'quvchi", "Login", "Guruh", "O'qituvchi", "Fan/mavzu", "Sana", "Holat",
        f"Ball ({scale_label})", "Qaror", "Natija", "Shubha balli",
    ])
    _style_header(ws)
    for r in rows:
        ws.append([
            r["student"], r["username"], r["group"], r["teacher"], r["subject"], r["date"], r["status"],
            r["score"], r["decision"], r["result"], r["suspicion"],
        ])
    for col, w in zip("ABCDEFGHIJK", (30, 19, 10, 26, 24, 18, 14, 12, 16, 12, 12)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
