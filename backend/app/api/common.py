import uuid

from app.models import Decision, ExamSession, ProctorEvent, Role, Ticket, User
from app.schemas import EventOut, SessionOut, TicketOut, UserBrief
from app.services import storage
from app.services.sessions import can_enter, entry_window, event_offset_ms, student_stage
from app.utils import as_utc, utcnow


def ticket_out(t: Ticket, with_questions: bool = True) -> TicketOut:
    return TicketOut(
        id=t.id, number=t.number, reserve=t.group_id is None,
        group=t.group.name if t.group else None,
        questions=list(t.questions or []) if with_questions else [],
    )


def _teacherless_remaining_ms(s: ExamSession) -> int | None:
    g = s.student.group
    if not (g and g.teacherless_enabled):
        return None
    end = as_utc(s.entry_closes_at or g.teacherless_end_at)
    return max(0, int((end - utcnow()).total_seconds() * 1000)) if end else None


def session_out(
    s: ExamSession, viewer: User, ticket_scope: tuple[set[uuid.UUID], bool] | None = None
) -> SessionOut:
    """ticket_scope — tickets.ticket_scope() natijasi; berilsa ticket_required hisoblanadi."""
    c = s.checks
    is_staff = viewer.role in (Role.teacher, Role.admin)
    g = s.grade
    # O'qituvchi baholarni yashirgan bo'lsa, o'quvchiga baho ham, qaror ham bormaydi.
    if not is_staff and s.teacher and s.teacher.grades_hidden:
        g = None
    # O'quvchi ham o'z bahosini ko'radi. "Shubhali" — o'qituvchining ichki belgisi, o'quvchiga ko'rsatilmaydi;
    # natija bekor qilingan bo'lsa, o'quvchiga ball o'rniga faqat "bekor qilindi" qarori boradi.
    rejected = bool(g and g.decision == Decision.rejected)
    show_score = bool(g and (is_staff or not rejected))
    show_decision = bool(g and (is_staff or rejected))
    return SessionOut(
        id=s.id,
        subject=s.subject,
        scheduled_at=s.scheduled_at,
        duration_min=s.duration_min,
        status=s.status,
        room_name=s.room_name,
        show_questions_to_student=s.show_questions_to_student,
        teacher=UserBrief.model_validate(s.teacher),
        student=UserBrief.model_validate(s.student),
        started_at=s.started_at,
        ended_at=s.ended_at,
        recording_started_at=s.recording_started_at,
        review_ready=s.review_ready,
        suspicion_score=s.suspicion_score if is_staff else None,
        student_connected=s.student_connected,
        teacher_connected=s.teacher_connected,
        student_stage=student_stage(s) if is_staff else None,
        can_enter=can_enter(s),
        entry_opens_at=entry_window(s)[0],
        entry_closes_at=entry_window(s)[1],
        consent_done=bool(c and c.consent_at),
        precheck_done=bool(c and c.precheck_passed_at),
        calibration_done=bool(c and c.calibrated_at),
        threshold_overrides=s.threshold_overrides if is_staff else None,
        grade_score=g.score if show_score else None,
        grade_scale_max=g.scale_max if show_score else None,
        decision=g.decision if show_decision else None,
        ticket=ticket_out(s.ticket) if s.ticket else None,
        ticket_required=bool(
            ticket_scope and (ticket_scope[1] or (s.student.group_id in ticket_scope[0]))
        ),
        teacherless=bool(s.student.group and s.student.group.teacherless_enabled),
        teacherless_remaining_ms=_teacherless_remaining_ms(s),
        retake_requested_at=s.retake_requested_at,
        retake_requested=bool(s.retake_requested_at),
        archived_at=s.archived_at,
    )


def event_out(e: ProctorEvent, s: ExamSession, with_url: bool = True) -> EventOut:
    url = None
    if with_url and e.screenshot_key:
        try:
            url = storage.presigned_get(e.screenshot_key)
        except Exception:  # noqa: BLE001
            url = None
    return EventOut(
        id=e.id,
        client_event_id=e.client_event_id,
        type=e.type,
        severity=e.severity,
        direction=e.direction,
        started_at=e.started_at,
        ended_at=e.ended_at,
        duration_ms=e.duration_ms,
        offset_ms=event_offset_ms(s, e.started_at),
        metadata=e.meta,
        screenshot_url=url,
        source=e.source,
        label=e.label,
    )
