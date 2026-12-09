"""O'qituvchi: seanslar, savollar, suhbatni boshqarish, ko'rib chiqish va baholash."""

import asyncio
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.common import event_out, session_out
from app.config import settings
from app.core.errors import AppError, bad_request, conflict, not_found
from app.db import get_db
from app.deps import client_ip, require_teacher
from app.models import (
    ExamSession,
    Grade,
    Group,
    Marker,
    MarkerKind,
    ProctorEvent,
    Recording,
    RecordingKind,
    RecordingStatus,
    Role,
    SessionQuestion,
    SessionStatus,
    Severity,
    User,
)
from app.schemas import (
    BulkRetakeIn,
    BulkRetakeOut,
    RetakeCandidateOut,
    EventLabelIn,
    EventOut,
    GradeIn,
    GradeVisibilityIn,
    MarkerIn,
    MarkerOut,
    NotesIn,
    QuestionIn,
    QuestionOut,
    RecordingOut,
    RetakeCreateIn,
    SessionCreate,
    SessionOut,
    SessionUpdate,
    TeacherWarningIn,
    UserBrief,
    GroupStudentOut,
    TeacherGroupOut,
    TeacherlessUpdate,
)
from app.services import session_export, storage
from app.services import tickets as tickets_svc
from app.services.audit import audit
from app.services.retake import is_live as _is_live
from app.services.retake import purge_session as _purge_session
from app.services.group_schedule import attendance_zip, credentials_zip, group_students, latest_sessions, now_stamp, schedule_group
from app.services.sessions import (
    start_question,
    close_open_events,
    load_session,
    recompute_score,
    refresh_review_ready,
    start_recordings,
    stop_recordings,
)
from app.services.settings_service import convert_score, get_setting, scale_max
from app.utils import as_utc, ms_between, utcnow

router = APIRouter(tags=["teacher"])


def _staff_session_check(s: ExamSession, user: User) -> None:
    if user.role == Role.teacher and s.teacher_id != user.id:
        raise AppError(403, "forbidden", "Bu seans sizga tegishli emas")


@dataclass
class SessionFilters:
    """O'qituvchi suhbatlari ro'yxati filtrlari (ro'yxat va eksport uchun umumiy)."""

    scope: str
    tz_offset_min: int
    date_from: date | None
    date_to: date | None
    group_id: uuid.UUID | None
    subject: str | None
    status: str | None


def session_filters(
    scope: str = Query("today", pattern="^(today|upcoming|past|all)$"),
    tz_offset_min: int = Query(0, ge=-900, le=900, description="Brauzer getTimezoneOffset() qiymati (daqiqa)"),
    date_from: date | None = Query(None, description="Boshlanish sanasi (lokal, YYYY-MM-DD)"),
    date_to: date | None = Query(None, description="Tugash sanasi (lokal, shu kun ham kiradi)"),
    group_id: uuid.UUID | None = Query(None, description="O'quvchi guruhi"),
    subject: str | None = Query(None, max_length=200),
    status: str | None = Query(None, description="Holat(lar), vergul bilan: scheduled,waiting,..."),
) -> SessionFilters:
    return SessionFilters(scope, tz_offset_min, date_from, date_to, group_id, subject, status)


def _local_day_start(d: date, tz_offset_min: int) -> datetime:
    return datetime.combine(d, time.min, tzinfo=timezone.utc) + timedelta(minutes=tz_offset_min)


def _parse_statuses(raw: str | None) -> list[SessionStatus]:
    out: list[SessionStatus] = []
    for part in (raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        try:
            out.append(SessionStatus(part))
        except ValueError:
            raise bad_request(f"Noma'lum holat: {part}") from None
    return out


def _sessions_query(user: User, f: SessionFilters):
    q = select(ExamSession).where(ExamSession.archived_at.is_(None))
    if user.role == Role.teacher:
        q = q.where(ExamSession.teacher_id == user.id)
    local_today = (utcnow() - timedelta(minutes=f.tz_offset_min)).date()
    day_start = _local_day_start(local_today, f.tz_offset_min)
    day_end = day_start + timedelta(days=1)
    if f.scope == "today":
        q = q.where(ExamSession.scheduled_at >= day_start, ExamSession.scheduled_at < day_end)
        q = q.order_by(ExamSession.scheduled_at)
    elif f.scope == "upcoming":
        q = q.where(ExamSession.scheduled_at >= day_end).order_by(ExamSession.scheduled_at)
    elif f.scope == "past":
        q = q.where(ExamSession.scheduled_at < day_start).order_by(ExamSession.scheduled_at.desc()).limit(500)
    else:
        q = q.order_by(ExamSession.scheduled_at.desc()).limit(500)
    if f.date_from:
        q = q.where(ExamSession.scheduled_at >= _local_day_start(f.date_from, f.tz_offset_min))
    if f.date_to:
        q = q.where(ExamSession.scheduled_at < _local_day_start(f.date_to + timedelta(days=1), f.tz_offset_min))
    if f.group_id:
        q = q.join(User, ExamSession.student_id == User.id).where(User.group_id == f.group_id)
    if f.subject:
        q = q.where(ExamSession.subject == f.subject)
    statuses = _parse_statuses(f.status)
    if statuses:
        q = q.where(ExamSession.status.in_(statuses))
    return q


@router.get("/teacher/sessions", response_model=list[SessionOut])
async def teacher_sessions(
    f: SessionFilters = Depends(session_filters),
    user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    rows = (await db.execute(_sessions_query(user, f))).scalars().all()
    return [session_out(s, user) for s in rows]


@router.get("/teacher/sessions/filters")
async def teacher_session_filter_options(user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """Filtr variantlari: barcha guruhlar (suhbati hali yo'qlari ham) va o'qituvchi suhbatlaridagi fan/mavzular."""
    subj = select(ExamSession.subject).distinct()
    grp = select(Group.id, Group.name)
    if user.role == Role.teacher:
        subj = subj.where(ExamSession.teacher_id == user.id)
    subjects = sorted({r for r in (await db.execute(subj)).scalars().all() if r}, key=str.lower)
    groups = sorted(({"id": str(i), "name": n} for i, n in (await db.execute(grp)).all()), key=lambda g: g["name"].lower())
    return {"groups": groups, "subjects": subjects, "statuses": list(session_export.STATUS_UZ.keys())}


SCOPE_UZ = {"today": "Bugun", "upcoming": "Kelgusi", "past": "O'tgan", "all": "Barchasi"}


@router.get("/teacher/sessions/export")
async def teacher_sessions_export(
    fmt: str = Query("xlsx", pattern="^(xlsx|docx)$"),
    f: SessionFilters = Depends(session_filters),
    user: User = Depends(require_teacher),
    db: AsyncSession = Depends(get_db),
):
    sessions = list((await db.execute(_sessions_query(user, f))).scalars().all())
    rows = session_export.rows_for(sessions, f.tz_offset_min)
    desc = [f"Bo'lim: {SCOPE_UZ[f.scope]}"]
    if f.date_from or f.date_to:
        a = f.date_from.strftime("%d.%m.%Y") if f.date_from else "…"
        b = f.date_to.strftime("%d.%m.%Y") if f.date_to else "…"
        desc.append(f"Sana: {a} — {b}")
    if f.group_id:
        g = await db.get(Group, f.group_id)
        if g:
            desc.append(f"Guruh: {g.name}")
    if f.subject:
        desc.append(f"Fan/mavzu: {f.subject}")
    statuses = _parse_statuses(f.status)
    if statuses:
        desc.append("Holat: " + ", ".join(session_export.STATUS_UZ[x.value] for x in statuses))
    local_now = utcnow() - timedelta(minutes=f.tz_offset_min)
    subtitle = session_export.subtitle_for(
        user.full_name if user.role == Role.teacher else None, desc, len(rows), local_now
    )
    title = "Suhbatlar ro'yxati"
    stamp = local_now.strftime("%Y%m%d_%H%M")
    if fmt == "docx":
        data = session_export.to_docx(rows, title, subtitle)
        media = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    else:
        data = session_export.to_xlsx(rows, title, subtitle)
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return Response(
        data, media_type=media,
        headers={"Content-Disposition": f'attachment; filename="suhbatlar_{stamp}.{fmt}"'},
    )


@router.get("/teacher/groups", response_model=list[TeacherGroupOut])
async def teacher_groups(user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """O'qituvchi boshqaradigan guruhlar va teacherless holati."""
    stmt = select(Group).order_by(Group.name)
    groups = (await db.execute(stmt)).scalars().all()
    out = []
    for g in groups:
        students = (await db.execute(select(User).where(User.group_id == g.id, User.role == Role.student))).scalars().all()
        active = sum(1 for x in students if x.is_active)
        submitted = len((await db.execute(select(ExamSession.student_id).where(
            ExamSession.student_id.in_([x.id for x in students]),
            ExamSession.status.in_([SessionStatus.finished, SessionStatus.graded]),
            ExamSession.archived_at.is_(None),
        ).distinct())).scalars().all()) if students else 0
        out.append(TeacherGroupOut(id=g.id, name=g.name, language=g.language, teacherless_enabled=g.teacherless_enabled,
                                   teacherless_start_at=g.teacherless_start_at, teacherless_end_at=g.teacherless_end_at,
                                   student_count=len(students), active_count=active, submitted_count=submitted))
    return out


@router.patch("/teacher/groups/{group_id}/teacherless", response_model=TeacherGroupOut)
async def set_teacherless(
    group_id: uuid.UUID, body: TeacherlessUpdate,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    g = await db.get(Group, group_id)
    if not g:
        raise not_found("Guruh")
    if body.enabled and (not body.start_at or not body.end_at):
        raise bad_request("O'qituvchisiz rejim uchun boshlanish va tugash vaqtini kiriting")
    if body.start_at and body.end_at and body.end_at <= body.start_at:
        raise bad_request("Tugash vaqti boshlanish vaqtidan keyin bo'lishi kerak")
    scheduled = None
    if body.schedule:
        if not body.start_at:
            raise bad_request("Boshlanish vaqtini kiriting")
        if user.role != Role.teacher:
            raise bad_request("Talabalarga vaqtni o'qituvchi qo'yadi")
        scheduled = await schedule_group(db, g, user, body.start_at, body.end_at, body.slot_minutes)
    g.teacherless_enabled = body.enabled
    # Vaqt oynasi o'chirilgan rejimda ham saqlanadi (jadval uchun); qo'llanishi faqat yoqilganda.
    g.teacherless_start_at = body.start_at
    g.teacherless_end_at = body.end_at
    await audit(db, "group_teacherless_updated", actor_id=user.id, entity_type="group", entity_id=g.id,
                data={"enabled": body.enabled, "start_at": g.teacherless_start_at.isoformat() if g.teacherless_start_at else None,
                      "end_at": g.teacherless_end_at.isoformat() if g.teacherless_end_at else None,
                      "scheduled": scheduled, "slot_minutes": body.slot_minutes if body.schedule else None})
    await db.commit()
    students = (await db.execute(select(User).where(User.group_id == g.id, User.role == Role.student))).scalars().all()
    submitted = len((await db.execute(select(ExamSession.student_id).where(
        ExamSession.student_id.in_([x.id for x in students]),
        ExamSession.status.in_([SessionStatus.finished, SessionStatus.graded]),
        ExamSession.archived_at.is_(None),
    ).distinct())).scalars().all()) if students else 0
    return TeacherGroupOut(id=g.id, name=g.name, language=g.language, teacherless_enabled=g.teacherless_enabled,
                           teacherless_start_at=g.teacherless_start_at, teacherless_end_at=g.teacherless_end_at,
                           student_count=len(students), active_count=sum(1 for x in students if x.is_active),
                           submitted_count=submitted, scheduled_count=scheduled)


@router.get("/teacher/groups/credentials.zip")
async def teacher_groups_credentials(user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """Har bir guruh uchun alohida xlsx (F.I.Sh., login, parol) — bitta ZIP."""
    site = settings.cors_origins.split(",")[0].strip()
    data = await credentials_zip(db, site)
    await audit(db, "credentials_zip_downloaded", actor_id=user.id)
    await db.commit()
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="guruhlar_login_parol_{now_stamp()}.zip"'})


@router.get("/teacher/groups/attendance.zip")
async def teacher_groups_attendance(user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """Davomat uchun: har bir guruh — alohida xlsx (№, F.I.Sh., guruh), hammasi bitta ZIP'da."""
    data = await attendance_zip(db)
    await audit(db, "attendance_zip_downloaded", actor_id=user.id)
    await db.commit()
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="davomat_guruhlar_{now_stamp()}.zip"'})


@router.get("/teacher/groups/{group_id}/students", response_model=list[GroupStudentOut])
async def teacher_group_students(group_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    if not await db.get(Group, group_id):
        raise not_found("Guruh")
    students = await group_students(db, group_id)
    sessions = await latest_sessions(db, [x.id for x in students])
    out = []
    for u in students:
        s = sessions.get(u.id)
        out.append(GroupStudentOut.model_validate(u).model_copy(update={
            "scheduled_at": s.scheduled_at if s else None, "session_status": s.status.value if s else None,
            "telegram_linked": bool(u.telegram_id), "telegram_username": u.telegram_username}))
    return out


@router.delete("/teacher/students/{student_id}/telegram")
async def unlink_student_telegram(student_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """Talabaning Telegram bog'lanishini bekor qilish (boshqa odam bog'lab olgan bo'lsa)."""
    st = await db.get(User, student_id)
    if not st or st.role != Role.student:
        raise not_found("Talaba")
    old = st.telegram_id
    st.telegram_id = None
    st.telegram_username = None
    await audit(db, "telegram_unlinked", actor_id=user.id, entity_type="user", entity_id=st.id, data={"telegram_id": old})
    await db.commit()
    return {"ok": True}


@router.get("/teacher/students", response_model=list[UserBrief])
async def list_students(user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(User).where(User.role == Role.student, User.is_active.is_(True)).order_by(User.full_name)
        )
    ).scalars().all()
    return rows


@router.get("/teacher/grade-visibility")
async def get_grade_visibility(user: User = Depends(require_teacher)):
    return {"hidden": bool(user.grades_hidden)}


@router.put("/teacher/grade-visibility")
async def set_grade_visibility(
    body: GradeVisibilityIn, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """O'qituvchi o'zi qo'ygan baholarni o'quvchilardan yashiradi yoki qayta ko'rsatadi."""
    user.grades_hidden = body.hidden
    await audit(db, "grades_hidden" if body.hidden else "grades_shown", actor_id=user.id,
                entity_type="user", entity_id=user.id, ip=client_ip(request))
    await db.commit()
    return {"hidden": user.grades_hidden}


@router.get("/teacher/students/{student_id}/history")
async def student_history(student_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    """Talaba sahifasi: barcha suhbatlari videolari bilan. archived_at berilganlari — "Arxiv"
    (qayta topshirish belgilanganda eski suhbat o'chirilmay, shu yerga o'tadi).
    O'qituvchi faqat o'zi o'tkazgan suhbatlarni ko'radi."""
    st = await db.get(User, student_id)
    if not st or st.role != Role.student:
        raise not_found("Talaba")
    q = select(ExamSession).where(ExamSession.student_id == st.id, ExamSession.status != SessionStatus.cancelled)
    if user.role == Role.teacher:
        q = q.where(ExamSession.teacher_id == user.id)
    sessions = (await db.execute(q.order_by(ExamSession.scheduled_at.desc()))).scalars().all()
    recs: dict[uuid.UUID, list[Recording]] = {}
    if sessions:
        rows = (await db.execute(
            select(Recording).where(Recording.session_id.in_([s.id for s in sessions]))
            .order_by(Recording.kind, Recording.part)
        )).scalars().all()
        for r in rows:
            recs.setdefault(r.session_id, []).append(r)
    grading = await get_setting(db, "grading")
    cur_max = scale_max(grading)
    out = []
    for s in sessions:
        g = s.grade
        out.append({
            "session": session_out(s, user),
            "recordings": [_recording_out(r, s) for r in recs.get(s.id, [])],
            "grade": {"score": convert_score(g.score, g.scale_max, cur_max), "scale_max": cur_max,
                      "decision": g.decision.value, "comment": g.comment} if g else None,
        })
    return {
        "student": {
            "id": str(st.id), "full_name": st.full_name, "username": st.username, "phone": st.phone,
            "group": st.group.name if st.group else None, "is_active": st.is_active,
            "telegram_linked": bool(st.telegram_id), "telegram_username": st.telegram_username,
        },
        "sessions": [x for x in out if not x["session"].archived_at],
        "archive": [x for x in out if x["session"].archived_at],
    }


async def _get_user(db: AsyncSession, uid: uuid.UUID, role: Role) -> User:
    u = await db.get(User, uid)
    if not u or u.role != role:
        raise bad_request("Foydalanuvchi topilmadi yoki roli mos emas")
    return u


@router.post("/sessions", response_model=SessionOut)
async def create_session(
    body: SessionCreate, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    teacher_id = user.id
    if user.role == Role.admin:
        if not body.teacher_id:
            raise bad_request("O'qituvchini tanlang")
        teacher_id = body.teacher_id
    await _get_user(db, teacher_id, Role.teacher)
    await _get_user(db, body.student_id, Role.student)
    sid = uuid.uuid4()
    s = ExamSession(
        id=sid, teacher_id=teacher_id, student_id=body.student_id, subject=body.subject,
        scheduled_at=body.scheduled_at, duration_min=body.duration_min,
        show_questions_to_student=body.show_questions_to_student,
        threshold_overrides=body.threshold_overrides, room_name=f"exam-{sid}", created_by=user.id,
    )
    db.add(s)
    for i, text in enumerate(body.questions or []):
        if text.strip():
            db.add(SessionQuestion(session_id=sid, order=i, text=text.strip()))
    await audit(db, "session_created", actor_id=user.id, entity_type="session", entity_id=sid, ip=client_ip(request))
    await db.commit()
    await db.refresh(s)
    return session_out(s, user)


@router.patch("/sessions/{session_id}", response_model=SessionOut)
async def update_session(
    session_id: uuid.UUID, body: SessionUpdate,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if s.status not in (SessionStatus.scheduled, SessionStatus.waiting):
        raise conflict("Boshlangan yoki tugagan seansni o'zgartirib bo'lmaydi")
    data = body.model_dump(exclude_unset=True)
    if "student_id" in data and data["student_id"]:
        await _get_user(db, data["student_id"], Role.student)
    if "teacher_id" in data:
        if user.role != Role.admin:
            data.pop("teacher_id")
        elif data["teacher_id"]:
            await _get_user(db, data["teacher_id"], Role.teacher)
    for k, v in data.items():
        if v is not None or k == "threshold_overrides":
            setattr(s, k, v)
    await db.commit()
    await db.refresh(s)
    return session_out(s, user)


@router.post("/sessions/{session_id}/cancel", response_model=SessionOut)
async def cancel_session(
    session_id: uuid.UUID, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if s.status not in (SessionStatus.scheduled, SessionStatus.waiting):
        raise conflict("Faqat boshlanmagan seansni bekor qilish mumkin")
    s.status = SessionStatus.cancelled
    await audit(db, "session_cancelled", actor_id=user.id, entity_type="session", entity_id=s.id, ip=client_ip(request))
    await db.commit()
    return session_out(s, user)


@router.delete("/sessions/{session_id}")
async def delete_session(
    session_id: uuid.UUID, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """Suhbatni butunlay o'chirish: yozuvlar, hodisalar, baho va fayllar bilan birga.

    Ketayotgan suhbatni (va yozuvi hali yakunlanmaganini) o'chirib bo'lmaydi — avval yakunlash kerak.
    """
    s = await load_session(db, session_id, user)
    info = await _purge_session(db, s)
    await audit(db, "session_deleted", actor_id=user.id, entity_type="session", entity_id=session_id,
                data=info, ip=client_ip(request))
    await db.commit()
    return {"ok": True}


# ---------- Savollar ----------
@router.get("/sessions/{session_id}/questions", response_model=list[QuestionOut])
async def get_questions(session_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    return s.questions


@router.put("/sessions/{session_id}/questions", response_model=list[QuestionOut])
async def replace_questions(
    session_id: uuid.UUID, body: list[QuestionIn],
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    existing = {q.text: q for q in s.questions}
    keep: list[SessionQuestion] = []
    for i, q in enumerate(body):
        text = q.text.strip()
        row = existing.pop(text, None)
        if row:
            row.order = i
        else:
            row = SessionQuestion(session_id=s.id, order=i, text=text)
        keep.append(row)
    s.questions = keep  # qolganlari delete-orphan bilan o'chadi (markerlarda question_id NULL bo'ladi)
    await db.commit()
    await db.refresh(s)
    return s.questions


# ---------- Suhbatni boshqarish ----------
@router.post("/sessions/{session_id}/retake", response_model=SessionOut)
async def create_retake(
    session_id: uuid.UUID, body: RetakeCreateIn, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """O'qituvchi tugagan suhbat uchun yangi qayta topshirish seansini belgilaydi.

    Eski suhbat o'chirilmaydi: videolari, hodisalari va bahosi bilan arxivga o'tadi
    (talaba sahifasidagi "Arxiv" bo'limida turadi). Ro'yxatda o'quvchining faqat yangi suhbati qoladi."""
    old = await load_session(db, session_id, user)
    _staff_session_check(old, user)
    if old.status not in (SessionStatus.finished, SessionStatus.graded):
        raise conflict("Qayta topshirish faqat tugagan suhbat uchun mumkin", "retake_unavailable")
    if old.archived_at:
        raise conflict("Bu suhbat allaqachon arxivda — qayta topshirish belgilangan", "retake_unavailable")
    teacher_id, student_id, subject = old.teacher_id, old.student_id, old.subject
    old.archived_at = utcnow()
    new_id = uuid.uuid4()
    new_session = ExamSession(
        id=new_id, teacher_id=teacher_id, student_id=student_id,
        subject=subject, scheduled_at=body.scheduled_at,
        duration_min=body.duration_min, room_name=f"exam-{new_id}",
        show_questions_to_student=True, created_by=user.id,
    )
    db.add(new_session)
    await audit(db, "retake_scheduled", actor_id=user.id, entity_type="session", entity_id=session_id,
                data={"new_session_id": str(new_id), "scheduled_at": body.scheduled_at.isoformat(),
                      "old_archived": True}, ip=client_ip(request))
    await db.commit()
    await db.refresh(new_session)
    return session_out(new_session, user)


RETAKE_OPEN = (SessionStatus.scheduled, SessionStatus.waiting, SessionStatus.in_progress)


@router.get("/teacher/retake/candidates", response_model=list[RetakeCandidateOut])
async def retake_candidates(
    group_id: uuid.UUID | None = Query(None),
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """Ommaviy qayta topshirish uchun: tugallanmagan (rejalashtirilgan, kutayotgan, jarayonda qolgan) suhbatlar.
    Har bir o'quvchidan bittasi — eng oxirgi rejalashtirilgani."""
    q = select(ExamSession).where(ExamSession.status.in_(RETAKE_OPEN), ExamSession.archived_at.is_(None))
    if user.role == Role.teacher:
        q = q.where(ExamSession.teacher_id == user.id)
    if group_id:
        q = q.join(User, ExamSession.student_id == User.id).where(User.group_id == group_id)
    latest: dict[uuid.UUID, ExamSession] = {}
    for s in (await db.execute(q.order_by(ExamSession.scheduled_at))).scalars().all():
        latest[s.student_id] = s
    rows = sorted(latest.values(), key=lambda s: ((s.student.group.name if s.student.group else ""), s.student.full_name))
    return [
        RetakeCandidateOut(
            session_id=s.id, student_id=s.student_id, full_name=s.student.full_name, username=s.student.username,
            group=s.student.group.name if s.student.group else None, subject=s.subject, status=s.status,
            scheduled_at=s.scheduled_at, telegram_linked=bool(s.student.telegram_id), live=_is_live(s),
        )
        for s in rows
    ]


@router.post("/teacher/retake/bulk", response_model=BulkRetakeOut)
async def bulk_retake(
    body: BulkRetakeIn, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """Tanlangan tugallanmagan suhbatlarga yangi kirish oynasi (start_at..end_at) belgilash
    va har bir o'quvchiga Telegram orqali xabar yuborish.

    - rejalashtirilgan/kutayotgan suhbat shu oynaga ko'chiriladi;
    - jarayonda qolib ketgan suhbat yakunlanadi va o'rniga yangi suhbat yaratiladi;
    - hozir jonli ketayotgan suhbat (ikkala tomon xonada) o'tkazib yuboriladi.
    """
    start, end = as_utc(body.start_at), as_utc(body.end_at)
    if end <= start:
        raise bad_request("Tugash vaqti boshlanish vaqtidan keyin bo'lishi kerak")
    if end <= utcnow():
        raise bad_request("Tugash vaqti o'tib ketgan")
    q = select(ExamSession).where(ExamSession.id.in_(set(body.session_ids)))
    if user.role == Role.teacher:
        q = q.where(ExamSession.teacher_id == user.id)
    sessions = (await db.execute(q)).scalars().all()

    now = utcnow()
    targets: list[ExamSession] = []
    skipped: list[str] = []
    for s in sessions:
        if s.status in (SessionStatus.scheduled, SessionStatus.waiting):
            s.scheduled_at, s.entry_closes_at = start, end
            targets.append(s)
        elif s.status == SessionStatus.in_progress and not _is_live(s):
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
            new_id = uuid.uuid4()
            new = ExamSession(
                id=new_id, teacher_id=s.teacher_id, student_id=s.student_id, subject=s.subject,
                scheduled_at=start, entry_closes_at=end, duration_min=s.duration_min, room_name=f"exam-{new_id}",
                show_questions_to_student=True, created_by=user.id,
            )
            new.student = s.student
            db.add(new)
            targets.append(new)
        else:
            skipped.append(s.student.full_name)
    await audit(db, "bulk_retake_scheduled", actor_id=user.id, entity_type="session", entity_id=None,
                data={"count": len(targets), "start_at": start.isoformat(), "end_at": end.isoformat(),
                      "session_ids": [str(x.id) for x in targets], "skipped": skipped},
                ip=client_ip(request))
    await db.commit()

    from app.services import telegram_bot

    sent, not_linked, failed = 0, [], []
    sem = asyncio.Semaphore(8)

    async def notify(s: ExamSession) -> None:
        nonlocal sent
        st = s.student
        if not st.telegram_id:
            not_linked.append(st.full_name)
            return
        async with sem:
            ok = await telegram_bot.send_retake_notice(st, s.subject, start, end, body.message)
        if ok:
            sent += 1
        else:
            failed.append(st.full_name)

    tg_on = telegram_bot.enabled()
    if tg_on:
        await asyncio.gather(*(notify(s) for s in targets))
    else:
        not_linked = [s.student.full_name for s in targets if not s.student.telegram_id]
    return BulkRetakeOut(
        scheduled=len(targets), telegram_sent=sent, telegram_enabled=tg_on,
        not_linked=sorted(not_linked), telegram_failed=sorted(failed), skipped=skipped,
    )


@router.post("/sessions/{session_id}/start", response_model=SessionOut)
async def start_session(
    session_id: uuid.UUID, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _staff_session_check(s, user)
    if s.status not in (SessionStatus.scheduled, SessionStatus.waiting):
        raise conflict("Suhbat allaqachon boshlangan yoki tugagan")
    # Biletli guruhda bilet tanlanmasdan suhbatni boshlash mumkin emas.
    ticket_scope = await tickets_svc.ticket_scope(db)
    if ticket_scope[1] or s.student.group_id in ticket_scope[0]:
        if not s.ticket_id or not s.questions:
            raise conflict("O'quvchi avval topshirgan bilet raqamini tanlashi kerak", "ticket_required")
    try:
        await start_recordings(db, s)
    except AppError:
        raise
    except Exception as e:  # noqa: BLE001
        await audit(db, "egress_failed", actor_id=user.id, entity_type="session", entity_id=s.id, data={"error": str(e)[:500]})
        await db.commit()
        raise AppError(502, "egress_start_failed", f"Yozib olishni boshlab bo'lmadi: {e}")
    now = utcnow()
    s.status = SessionStatus.in_progress
    s.started_at = now
    s.recording_started_at = now  # egress_started webhook aniqroq vaqt bilan yangilaydi
    await audit(db, "session_started", actor_id=user.id, entity_type="session", entity_id=s.id, ip=client_ip(request))
    await db.commit()
    await db.refresh(s)
    return session_out(s, user)


@router.post("/sessions/{session_id}/end", response_model=SessionOut)
async def end_session(
    session_id: uuid.UUID, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _staff_session_check(s, user)
    if s.status != SessionStatus.in_progress:
        raise conflict("Suhbat jarayonda emas")
    await stop_recordings(db, s)
    s.status = SessionStatus.finished
    s.ended_at = utcnow()
    await close_open_events(db, s)
    await recompute_score(db, s)
    await refresh_review_ready(db, s)
    await audit(db, "session_ended", actor_id=user.id, entity_type="session", entity_id=s.id, ip=client_ip(request))
    await db.commit()
    await db.refresh(s)
    return session_out(s, user)


@router.post("/sessions/{session_id}/markers", response_model=MarkerOut)
async def add_marker(
    session_id: uuid.UUID, body: MarkerIn,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    if body.kind == "question":
        q = next((x for x in s.questions if x.id == body.question_id), None) if body.question_id else None
        if not q:
            raise bad_request("Savol topilmadi")
        m = await start_question(db, s, q, user.id)  # shu savol avval boshlangan bo'lsa — o'sha vaqt qoladi
    else:
        m = Marker(session_id=s.id, kind=MarkerKind(body.kind), question_id=body.question_id, note=body.note,
                   created_by=user.id, at=utcnow())
        db.add(m)
    await db.commit()
    return MarkerOut(id=m.id, kind=m.kind, question_id=m.question_id, at=m.at,
                     offset_ms=ms_between(s.recording_started_at, m.at), note=m.note)


@router.put("/sessions/{session_id}/notes")
async def save_notes(session_id: uuid.UUID, body: NotesIn, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    s.teacher_notes = body.text
    await db.commit()
    return {"ok": True, "saved_at": utcnow()}


@router.post("/sessions/{session_id}/teacher-warning")
async def log_teacher_warning(
    session_id: uuid.UUID, body: TeacherWarningIn,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    """Ogohlantirish o'quvchiga data channel orqali ketadi, bu yerda faqat loglanadi."""
    s = await load_session(db, session_id, user)
    now = utcnow()
    db.add(ProctorEvent(
        session_id=s.id, client_event_id=f"tw-{uuid.uuid4().hex[:24]}", type="teacher_warning",
        severity=Severity.info, started_at=now, ended_at=now, duration_ms=0, source="teacher",
        meta={"text": body.text},
    ))
    await db.commit()
    return {"ok": True}


@router.get("/sessions/{session_id}/events", response_model=list[EventOut])
async def list_events(session_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    rows = (
        await db.execute(
            select(ProctorEvent).where(ProctorEvent.session_id == s.id).order_by(ProctorEvent.started_at)
        )
    ).scalars().all()
    return [event_out(e, s) for e in rows]


# ---------- Ko'rib chiqish ----------
def _recording_out(r: Recording, sess: ExamSession) -> RecordingOut:
    url = None
    if r.status == RecordingStatus.complete:
        try:
            url = storage.presigned_get(r.s3_key)
        except Exception:  # noqa: BLE001
            url = None
    return RecordingOut(id=r.id, kind=r.kind.value, status=r.status.value, part=r.part,
                        duration_ms=r.duration_ms, size_bytes=r.size_bytes, url=url, error=r.error,
                        started_at=r.started_at)


@router.get("/sessions/{session_id}/review")
async def review(session_id: uuid.UUID, user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db)):
    s = await load_session(db, session_id, user)
    recs = (
        await db.execute(select(Recording).where(Recording.session_id == s.id).order_by(Recording.kind, Recording.part))
    ).scalars().all()
    events = (
        await db.execute(select(ProctorEvent).where(ProctorEvent.session_id == s.id).order_by(ProctorEvent.started_at))
    ).scalars().all()
    markers = (
        await db.execute(select(Marker).where(Marker.session_id == s.id).order_by(Marker.at))
    ).scalars().all()
    grading = await get_setting(db, "grading")
    c = s.checks
    face_url = None
    if c and c.face_photo_key:
        try:
            face_url = storage.presigned_get(c.face_photo_key)
        except Exception:  # noqa: BLE001
            face_url = None
    g = s.grade
    cur_max = scale_max(grading)
    return {
        "session": session_out(s, user),
        "teacher_notes": s.teacher_notes,
        "questions": [QuestionOut.model_validate(q) for q in s.questions],
        "recordings": [_recording_out(r, s) for r in recs],
        "events": [event_out(e, s) for e in events],
        "markers": [
            MarkerOut(id=m.id, kind=m.kind, question_id=m.question_id, at=m.at,
                      offset_ms=ms_between(s.recording_started_at, m.at), note=m.note)
            for m in markers
        ],
        "checks": {
            "consent_at": c.consent_at if c else None,
            "consent_ip": c.consent_ip if c else None,
            "precheck": c.precheck if c else None,
            "precheck_passed_at": c.precheck_passed_at if c else None,
            "calibration": c.calibration if c else None,
            "face_photo_url": face_url,
            "user_agent": c.user_agent if c else None,
        },
        "grade": {
            "score": convert_score(g.score, g.scale_max, cur_max),
            "original_score": g.score,
            "original_scale_max": g.scale_max,
            "decision": g.decision.value,
            "comment": g.comment,
            "per_question": g.per_question or {},
            "graded_at": g.graded_at,
        } if g else None,
        "grading": {"scale": grading["scale"], "scale_max": cur_max, "pass_percent": grading["pass_percent"]},
    }


@router.get("/sessions/{session_id}/recordings/{kind}/url")
async def recording_url(
    session_id: uuid.UUID, kind: RecordingKind, download: bool = False, part: int | None = None,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    q = select(Recording).where(
        Recording.session_id == s.id, Recording.kind == kind, Recording.status == RecordingStatus.complete
    )
    if part:
        q = q.where(Recording.part == part)
    r = (await db.execute(q.order_by(Recording.part))).scalars().first()
    if not r:
        raise not_found("Yozuv")
    name = f"{s.student.username}_{as_utc(s.scheduled_at):%Y%m%d_%H%M}_{kind.value}.mp4" if download else None
    await audit(db, "recording_access", actor_id=user.id, entity_type="session", entity_id=s.id,
                data={"kind": kind.value, "download": download})
    await db.commit()
    return {"url": storage.presigned_get(r.s3_key, download_name=name)}


@router.patch("/events/{event_id}/label", response_model=EventOut)
async def label_event(
    event_id: uuid.UUID, body: EventLabelIn,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    e = await db.get(ProctorEvent, event_id)
    if not e:
        raise not_found("Hodisa")
    s = await load_session(db, e.session_id, user)
    e.label = body.label
    e.labeled_by = user.id
    e.labeled_at = utcnow()
    await recompute_score(db, s)
    await db.commit()
    return event_out(e, s)


@router.put("/sessions/{session_id}/grade")
async def grade_session(
    session_id: uuid.UUID, body: GradeIn, request: Request,
    user: User = Depends(require_teacher), db: AsyncSession = Depends(get_db),
):
    s = await load_session(db, session_id, user)
    _staff_session_check(s, user)
    if s.status not in (SessionStatus.finished, SessionStatus.graded):
        raise conflict("Faqat tugagan suhbatni baholash mumkin")
    grading = await get_setting(db, "grading")
    mx = scale_max(grading)
    if mx == 5 and (body.score != int(body.score) or not 1 <= body.score <= 5):
        raise bad_request("Baho 1, 2, 3, 4 yoki 5 bo'lishi kerak")
    if body.score > mx:
        raise bad_request(f"Ball 0 dan {mx} gacha bo'lishi kerak")
    g = s.grade
    if g is None:
        g = Grade(session_id=s.id, score=body.score, scale_max=mx, decision=body.decision)
        db.add(g)
        s.grade = g
    g.score = body.score
    g.scale_max = mx
    g.decision = body.decision
    g.comment = body.comment
    g.per_question = body.per_question
    g.graded_by = user.id
    g.graded_at = utcnow()
    s.status = SessionStatus.graded
    await audit(db, "session_graded", actor_id=user.id, entity_type="session", entity_id=s.id,
                data={"score": body.score, "scale_max": mx, "decision": body.decision.value}, ip=client_ip(request))
    await db.commit()
    return {"ok": True}
