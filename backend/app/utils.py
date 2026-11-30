import re
from datetime import datetime, timezone

_PHONE_ALLOWED = re.compile(r"^\+?[\d\s\-()]+$")


def normalize_phone(raw: str | None) -> str | None:
    """Telefon raqamni yagona ko'rinishga keltiradi: +998901234567.

    Qabul qilinadi: "+998 90 123-45-67", "998901234567", "90 123 45 67" (9 raqam — O'zbekiston),
    "+7..." kabi boshqa xalqaro raqamlar (+ bilan, 10–15 raqam). Noto'g'ri bo'lsa — None.
    """
    s = (raw or "").strip()
    if not s or not _PHONE_ALLOWED.match(s):
        return None
    digits = re.sub(r"\D", "", s)
    if not s.startswith("+"):
        if len(digits) == 9:
            digits = "998" + digits
        elif not (len(digits) == 12 and digits.startswith("998")):
            return None
    if not 10 <= len(digits) <= 15:
        return None
    if digits.startswith("998") and len(digits) != 12:
        return None
    return "+" + digits


def format_phone(phone: str | None) -> str:
    """+998901234567 -> +998 90 123 45 67 (boshqalari o'zgarishsiz)."""
    if not phone:
        return ""
    if phone.startswith("+998") and len(phone) == 13:
        d = phone[4:]
        return f"+998 {d[:2]} {d[2:5]} {d[5:7]} {d[7:]}"
    return phone


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(dt: datetime | None) -> datetime | None:
    """SQLite naive datetime qaytaradi — hammasini UTC-aware qilamiz."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def ms_between(a: datetime | None, b: datetime | None) -> int | None:
    a, b = as_utc(a), as_utc(b)
    if a is None or b is None:
        return None
    return int((b - a).total_seconds() * 1000)


def deep_merge(base: dict, override: dict | None) -> dict:
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out
