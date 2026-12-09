"""Qayta topshirish: suhbatni tozalash va admin uchun guruhlar bo'yicha ommaviy qayta ochish.

Admin matn tashlaydi (guruh nomi, keyin talabalar ro'yxati). Tizim:
- guruhdagi imtihon topshirmagan (suhbati tugamagan yoki umuman yo'q) faol talabalarni o'zi topadi
  va ularning suhbatini belgilangan oynaga (start..end) ochadi;
- ro'yxatda ismi bor, lekin suhbati tugagan talabaning eski suhbatini (video, baho bilan)
  o'chiradi va o'rniga yangi suhbat yaratadi;
- "hammasi" deb belgilangan guruhda barcha faol talabalar qayta ochiladi.

Matn formati (katta-kichik harf va apostrof turlari ahamiyatsiz):

    BIAo'-26
    topshirmaganlar:
    Familiya Ism Sharif
    video/ovozda muammo bo'lganlar:
    Familiya Ism Sharif (izoh qavs ichida bo'lishi mumkin)
    guruhga qo'shiladiganlar:
    Familiya Ism            # boshqa guruhda/guruhsiz bo'lsa — shu guruhga o'tkaziladi

    MKo'-26
    hammasi
"""

from __future__ import annotations

import difflib
import re
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, conflict
from app.models import (
    ExamSession,
    Group,
    Marker,
    ProctorEvent,
    Recording,
    RecordingStatus,
    Role,
    SessionStatus,
    User,
)
from app.services import storage
from app.services.group_schedule import latest_sessions
from app.services.sessions import close_open_events, recompute_score, refresh_review_ready, stop_recordings
from app.utils import as_utc, utcnow

DONE = (SessionStatus.finished, SessionStatus.graded)
PENDING = (SessionStatus.scheduled, SessionStatus.waiting)


# ---------------- bitta suhbat ----------------
def is_live(s: ExamSession) -> bool:
    return s.status == SessionStatus.in_progress and s.student_connected and s.teacher_connected


async def purge_session(db: AsyncSession, s: ExamSession, stale_after: timedelta | None = None) -> dict:
    """Suhbatni fayllari (video, suratlar), hodisalari, markerlari va bahosi bilan o'chiradi.
    Commit chaqiruvchida. Qaytaradi: audit uchun qisqa ma'lumot.

    stale_after berilsa: suhbat shuncha vaqt oldin tugagan bo'lsa-yu, yozuvi hali "faol" ko'rinsa —
    bu osilib qolgan yozuv; egress to'xtatishga urinib, o'chirish davom ettiriladi."""
    if s.status == SessionStatus.in_progress:
        raise conflict("Suhbat hozir davom etmoqda. Avval uni yakunlang.", "not_deletable")
    recs = (await db.execute(select(Recording).where(Recording.session_id == s.id))).scalars().all()
    live_recs = [r for r in recs if r.status in (RecordingStatus.starting, RecordingStatus.active)]
    ended = as_utc(s.ended_at) if s.ended_at else None
    if live_recs and stale_after is not None and ended and utcnow() - ended > stale_after:
        try:
            await stop_recordings(db, s)
        except Exception:  # noqa: BLE001
            pass
        live_recs = []
    if live_recs:
        raise conflict("Yozuv hali yakunlanmagan. Birozdan keyin qayta urinib ko'ring.", "not_deletable")
    has_shots = (
        await db.execute(
            select(func.count()).select_from(ProctorEvent)
            .where(ProctorEvent.session_id == s.id, ProctorEvent.screenshot_key.is_not(None))
        )
    ).scalar_one()
    has_files = bool(recs or has_shots or (s.checks and s.checks.face_photo_key))
    if has_files:
        # Avval fayllar: ular o'chmasa, bazadagi yozuvni ham qoldiramiz (aks holda fayllar "yetim" bo'lib qoladi)
        try:
            storage.remove_prefix(f"sessions/{s.id}/")
        except Exception as e:  # noqa: BLE001
            raise AppError(503, "storage_unavailable", "Fayllarni o'chirib bo'lmadi. Birozdan keyin qayta urinib ko'ring.") from e
    info = {
        "subject": s.subject, "student": s.student.full_name, "status": s.status.value,
        "scheduled_at": s.scheduled_at.isoformat(), "recordings": len(recs),
    }
    for model in (ProctorEvent, Recording, Marker):
        await db.execute(sa_delete(model).where(model.session_id == s.id))
    await db.delete(s)
    return info


async def archive_session(db: AsyncSession, s: ExamSession, now: datetime) -> None:
    """Tugagan suhbatni arxivga o'tkazadi (videolar, baho saqlanadi). Osilib qolgan yozuv bo'lsa,
    egress'ni to'xtatishga urinadi."""
    try:
        await stop_recordings(db, s)
    except Exception:  # noqa: BLE001
        pass
    s.archived_at = now


async def finish_stuck(db: AsyncSession, s: ExamSession, now: datetime) -> None:
    """Jarayonda qolib ketgan (jonli bo'lmagan) suhbatni yopadi."""
    try:
        await stop_recordings(db, s)
    except Exception:  # noqa: BLE001 — yozuv to'xtamasa ham suhbatni yopamiz
        pass
    s.status = SessionStatus.finished
    s.ended_at = now
    s.retake_requested_at = now
    await close_open_events(db, s)
    await recompute_score(db, s)
    await refresh_review_ready(db, s)


def new_session(*, teacher_id, student: User, subject: str, duration_min: int, start, end, created_by) -> ExamSession:
    sid = uuid.uuid4()
    s = ExamSession(
        id=sid, teacher_id=teacher_id, student_id=student.id, subject=subject, scheduled_at=start,
        entry_closes_at=end, duration_min=duration_min, room_name=f"exam-{sid}",
        show_questions_to_student=True, created_by=created_by,
    )
    s.student = student
    return s


# ---------------- matnni o'qish ----------------
MISSING, PROBLEM, ADD = "missing", "problem", "add"
SECTION_RANK = {MISSING: 0, ADD: 1, PROBLEM: 2}  # bir ism ikki bo'limda bo'lsa — kattasi olinadi
ALL_WORDS = {"hammasi", "hammasini", "hamma", "barchasi", "barchasini", "barcha"}
_APOS = re.compile(r"[ʻʼ‘’`´ʹ′‛]")
_BULLET = re.compile(r"^\s*(?:\d+\s*[.)]\s*|[-•*–]\s*)")


def _apos(s: str) -> str:
    return _APOS.sub("'", s)


# Otasining ismi qo'shimchasi turlicha yoziladi: "kizi" = "qizi", "ogli"/"ugli" = "o'g'li"
_SUFFIX = {"kizi": "qizi", "qizi": "qizi", "o'g'li": "o'g'li", "og'li": "o'g'li", "o'gli": "o'g'li",
           "ogli": "o'g'li", "ugli": "o'g'li", "ug'li": "o'g'li", "u'g'li": "o'g'li"}


def name_words(s: str) -> list[str]:
    s = _apos(s).lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"[^\w'\-]+", " ", s)
    return [_SUFFIX.get(w, w) for w in (x.strip("'-") for x in s.split()) if w]


def _section(header: str) -> str:
    h = _apos(header).lower()
    if re.search(r"qo'?sh", h):
        return ADD
    if re.search(r"muammo|video|ovoz|xato|yozuv", h):
        return PROBLEM
    return MISSING


@dataclass
class Item:
    name: str
    section: str
    note: str | None = None


@dataclass
class Block:
    group: Group
    all: bool = False
    items: list[Item] = field(default_factory=list)
    auto: bool = False   # matnda yo'q — faqat topshirmaganlar uchun avtomatik qo'shilgan guruh


def parse_text(text: str, groups: list[Group]) -> tuple[list[Block], list[str]]:
    pats = sorted(
        ((g, re.compile(r"^\s*" + r"\s*".join(re.escape(ch) for ch in _apos(g.name).lower() if not ch.isspace())
                        + r"(?![\w'])")) for g in groups),
        key=lambda x: -len(x[0].name),
    )
    blocks: dict[uuid.UUID, Block] = {}
    warnings: list[str] = []
    cur: Block | None = None
    skipping = False
    section = MISSING
    for raw in (text or "").splitlines():
        line = _BULLET.sub("", raw).strip()
        if not line or line.startswith("#"):
            continue
        low = _apos(line).lower()
        g = next((g for g, p in pats if p.match(low)), None)
        if g:
            cur = blocks.setdefault(g.id, Block(group=g))
            skipping, section = False, MISSING
            if set(name_words(low)) & ALL_WORDS:
                cur.all = True
            continue
        if line.rstrip().endswith((":", ";")):
            section = _section(line)
            if set(name_words(low)) & ALL_WORDS and cur:
                cur.all = True
            continue
        words = name_words(line)
        if words and set(words) <= ALL_WORDS:
            if cur:
                cur.all = True
            continue
        if re.fullmatch(r"[\w']+\s*-\s*\d+", low):
            warnings.append(f"Guruh topilmadi: «{line}» — undan keyingi ismlar o'tkazib yuborildi")
            cur, skipping = None, True
            continue
        if skipping:
            continue
        if cur is None:
            warnings.append(f"Guruh nomidan oldin yozilgan qator o'tkazib yuborildi: «{line}»")
            continue
        note = "; ".join(x.strip() for x in re.findall(r"\(([^)]*)\)", line) if x.strip()) or None
        name = re.sub(r"\([^)]*\)", " ", line)
        name = re.sub(r"\s+", " ", name).strip(" .,;")
        if len(name_words(name)) < 2:
            warnings.append(f"{cur.group.name}: «{line}» ism-familiya emas — o'tkazib yuborildi")
            continue
        cur.items.append(Item(name=name, section=section, note=note))
    return list(blocks.values()), warnings


def match_name(q: list[str], cands: list[tuple[User, list[str]]], fuzzy: bool) -> tuple[User | None, str]:
    """Qaytaradi: (talaba, qanday topildi: exact|prefix|fuzzy|ambiguous|none)."""
    exact = [u for u, w in cands if w == q]
    if len(exact) == 1:
        return exact[0], "exact"
    if len(exact) > 1:
        return None, "ambiguous"
    pre = [u for u, w in cands
           if (len(q) >= 2 and w[:len(q)] == q) or (len(w) >= 2 and q[:len(w)] == w)]
    if len(pre) == 1:
        return pre[0], "prefix"
    if len(pre) > 1:
        return None, "ambiguous"
    if fuzzy and cands:
        qs = " ".join(q)

        def score(w: list[str]) -> float:
            return max(difflib.SequenceMatcher(None, qs, " ".join(w)).ratio(),
                       difflib.SequenceMatcher(None, qs, " ".join(w[:len(q)])).ratio())

        ranked = sorted(((score(w), u) for u, w in cands), key=lambda x: -x[0])
        best = ranked[0]
        second = ranked[1][0] if len(ranked) > 1 else 0.0
        if best[0] >= 0.84 and best[0] - second >= 0.05:
            return best[1], "fuzzy"
    return None, "none"


# ---------------- reja ----------------
@dataclass
class Row:
    student: User
    action: str                  # reopen | restart | new | retake | live | no_teacher | open | retaken
    session: ExamSession | None
    listed: str | None = None    # ro'yxatdagi bo'lim (missing/problem/add) yoki None — avtomatik
    how: str | None = None       # exact/prefix/fuzzy — ism qanday topildi
    written_as: str | None = None
    note: str | None = None
    moved_from: str | None = None   # boshqa guruhdan shu guruhga o'tkaziladi
    reactivate: bool = False
    teacher_id: uuid.UUID | None = None
    subject: str | None = None
    duration_min: int = 20

    @property
    def actionable(self) -> bool:
        return self.action in ("reopen", "restart", "new", "retake")


@dataclass
class GroupPlan:
    group: Group
    all: bool
    rows: list[Row]
    auto: bool
    unmatched: list[dict]


@dataclass
class Plan:
    groups: list[GroupPlan]
    warnings: list[str]


async def build_plan(db: AsyncSession, text: str, all_groups: bool = False) -> Plan:
    """all_groups=True — matnda yo'q guruhlar ham qo'shiladi: ulardagi imtihon topshirmagan
    talabalar (suhbati tugamagan yoki umuman yo'q) avtomatik ochiladi; topshirganlarga tegilmaydi."""
    groups = list((await db.execute(select(Group).order_by(Group.name))).scalars().all())
    blocks, warnings = parse_text(text, groups)
    if all_groups:
        named = {b.group.id for b in blocks}
        blocks += [Block(group=g, auto=True) for g in groups if g.id not in named]
    students = list((await db.execute(select(User).where(User.role == Role.student))).scalars().all())
    words = {u.id: name_words(u.full_name) for u in students}
    taken: set[uuid.UUID] = set()  # bir talaba faqat bitta guruh rejasida
    out: list[GroupPlan] = []
    for b in blocks:
        g = b.group
        members = [u for u in students if u.group_id == g.id]
        member_c = [(u, words[u.id]) for u in members]
        others_c = [(u, words[u.id]) for u in students if u.group_id != g.id]
        listed: dict[uuid.UUID, dict] = {}
        unmatched: list[dict] = []
        for it in b.items:
            q = name_words(it.name)
            u, how = match_name(q, member_c, fuzzy=True)
            moved = None
            if not u and how != "ambiguous":
                o, ohow = match_name(q, others_c, fuzzy=False)
                if o and it.section == ADD:
                    u, how, moved = o, ohow, (o.group.name if o.group else "guruhsiz")
                elif o:
                    unmatched.append({"name": it.name, "reason": "other_group",
                                      "detail": o.group.name if o.group else "guruhsiz"})
                    continue
            if not u:
                unmatched.append({"name": it.name, "reason": how, "detail": None})
                continue
            prev = listed.get(u.id)
            if prev and SECTION_RANK[prev["section"]] >= SECTION_RANK[it.section]:
                continue
            listed[u.id] = {"section": it.section, "how": how, "written_as": it.name, "note": it.note,
                            "moved_from": moved or (prev or {}).get("moved_from"), "student": u}
        # Har bir talabaning eng oxirgi (bekor qilinmagan) suhbati — faqat shu guruh va ro'yxatdagilar uchun
        latest = await latest_sessions(db, list({u.id for u in members} | set(listed)))
        # Guruh uchun shablon: yangi suhbat kimga, qaysi fan va necha daqiqa bo'lishi
        gs = [latest[u.id] for u in members if u.id in latest]
        tpl_teacher = Counter(s.teacher_id for s in gs).most_common(1)
        if b.auto and not tpl_teacher:
            n = sum(1 for u in members if u.is_active)
            if n:
                warnings.append(f"{g.name}: guruhda hali birorta ham suhbat bo'lmagan ({n} ta talaba) — "
                                "o'qituvchi noma'lum, o'tkazib yuborildi")
            continue
        tpl_subject = Counter(s.subject for s in gs).most_common(1)
        tpl_dur = Counter(s.duration_min for s in gs).most_common(1)
        rows: list[Row] = []
        now = utcnow()
        pool = {u.id: u for u in members if u.is_active}
        pool.update({x["student"].id: x["student"] for x in listed.values()})
        for u in sorted(pool.values(), key=lambda x: x.full_name):
            if u.id in taken:
                continue
            info = listed.get(u.id)
            s = latest.get(u.id)
            if s and s.status in DONE and not (info or b.all):
                continue  # topshirgan va ro'yxatda yo'q — tegilmaydi
            if s is None:
                action = "new"
            elif s.status in PENDING:
                # Oldingi qayta ochishda berilgan oyna hali tugamagan — imtihoni ochiq, qayta tegilmaydi
                action = "open" if s.entry_closes_at and as_utc(s.entry_closes_at) > now else "reopen"
            elif s.status == SessionStatus.in_progress:
                action = "live" if is_live(s) else "restart"
            elif s.entry_closes_at:
                # Bu suhbatning o'zi qayta topshirish edi va talaba uni topshirib bo'lgan —
                # yangi natijani o'chirmaymiz (zarur bo'lsa o'qituvchi alohida qayta topshirish belgilaydi)
                action = "retaken"
            else:
                action = "retake"
            teacher_id = s.teacher_id if s else (tpl_teacher[0][0] if tpl_teacher else None)
            if action in ("new",) and not teacher_id:
                action = "no_teacher"
            taken.add(u.id)
            rows.append(Row(
                student=u, action=action, session=s,
                listed=info["section"] if info else None, how=info["how"] if info else None,
                written_as=info["written_as"] if info else None, note=info["note"] if info else None,
                moved_from=info["moved_from"] if info else None,
                reactivate=not u.is_active,
                teacher_id=teacher_id,
                subject=s.subject if s else (tpl_subject[0][0] if tpl_subject else "Oraliq nazorat"),
                duration_min=s.duration_min if s else (tpl_dur[0][0] if tpl_dur else 20),
            ))
        if b.auto and not rows:
            continue
        out.append(GroupPlan(group=g, all=b.all, rows=rows, unmatched=unmatched, auto=b.auto))
    if text.strip() and not any(not b.auto for b in blocks):
        warnings.append("Matnda birorta ham guruh nomi topilmadi")
    return Plan(groups=out, warnings=warnings)


# ---------------- Telegram matnlari ----------------
REASON = {
    "uz": {
        "problem": "⚠️ Oldingi topshirgan imtihoningiz yozuvida (video yoki ovoz) muammo bo'lgani sababli "
                   "imtihonni qayta topshirishingiz kerak.",
        "retake": "🔁 Imtihoningiz qayta ochildi — uni qayta topshirishingiz kerak.",
        "pending": "📝 Siz hali imtihon topshirmagansiz. Imtihon quyidagi vaqt oralig'ida ochiq.",
    },
    "ru": {
        "problem": "⚠️ В записи вашего прошлого экзамена (видео или звук) возникла проблема, "
                   "поэтому экзамен нужно сдать повторно.",
        "retake": "🔁 Ваш экзамен открыт повторно — его нужно сдать ещё раз.",
        "pending": "📝 Вы ещё не сдали экзамен. Экзамен открыт в указанный промежуток.",
    },
}


def reason_key(r: Row) -> str:
    if r.action == "retake":
        return "problem" if r.listed == PROBLEM else "retake"
    return "pending"


def student_reason(r: Row) -> str:
    lang = "ru" if r.student.group and r.student.group.language == "ru" else "uz"
    return REASON[lang][reason_key(r)]
