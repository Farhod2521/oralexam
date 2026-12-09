import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, Uuid, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base, JSONType
from app.models.enums import (
    Decision,
    EventLabel,
    MarkerKind,
    RecordingKind,
    RecordingStatus,
    Role,
    SessionStatus,
    Severity,
    str_enum,
)
from app.utils import utcnow

TS = DateTime(timezone=True)


class Group(Base):
    __tablename__ = "groups"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    language: Mapped[str] = mapped_column(String(5), default="uz", nullable=False)
    # True bo'lsa, guruh o'quvchilari o'qituvchisiz, avtomatik yozib olinadigan imtihon topshiradi.
    teacherless_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    teacherless_start_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    teacherless_end_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    role: Mapped[Role] = mapped_column(str_enum(Role), index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    # Kirish telefon raqam orqali (+998901234567 ko'rinishida saqlanadi)
    phone: Mapped[str | None] = mapped_column(String(20), unique=True, index=True, nullable=True)
    password_hash: Mapped[str] = mapped_column(String(128))
    # Faqat o'quvchilar: berilgan parol (login/parol ro'yxatini qayta yuklab olish uchun).
    # O'quvchi parolini o'zi almashtirsa tozalanadi.
    plain_password: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Telegram bot orqali ro'yxatdan o'tgan o'quvchi (bitta talaba — bitta Telegram hisob)
    telegram_id: Mapped[str | None] = mapped_column(String(32), unique=True, index=True, nullable=True)
    telegram_username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    full_name: Mapped[str] = mapped_column(String(200))
    group_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("groups.id", ondelete="SET NULL"), nullable=True, index=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False)
    # Faqat o'qituvchilar: True bo'lsa, shu o'qituvchi qo'ygan baholar o'quvchilarga ko'rsatilmaydi.
    # Faqat o'qituvchilar: bildirishnomalar (qayta topshirish ro'yxati) yuboriladigan Telegram chat ID.
    # telegram_id dan alohida — u o'quvchi botda ro'yxatdan o'tishi uchun ishlatiladi.
    notify_chat_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    grades_hidden: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"), nullable=False)
    last_login_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)

    group: Mapped[Group | None] = relationship(lazy="selectin")


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(TS)
    revoked_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Ticket(Base):
    """Oraliq nazorat bileti: guruh uchun raqamlangan savollar to'plami. group_id=None — zaxira bilet."""

    __tablename__ = "tickets"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    group_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("groups.id", ondelete="CASCADE"), nullable=True, index=True
    )
    number: Mapped[int] = mapped_column(Integer)
    questions: Mapped[list] = mapped_column(JSONType, default=list)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(TS, default=utcnow, onupdate=utcnow)

    group: Mapped[Group | None] = relationship(lazy="selectin")


class ExamSession(Base):
    __tablename__ = "exam_sessions"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    teacher_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    subject: Mapped[str] = mapped_column(String(200))
    scheduled_at: Mapped[datetime] = mapped_column(TS, index=True)
    duration_min: Mapped[int] = mapped_column(Integer, default=20)
    status: Mapped[SessionStatus] = mapped_column(
        str_enum(SessionStatus), default=SessionStatus.scheduled, index=True
    )
    room_name: Mapped[str] = mapped_column(String(80), unique=True)
    show_questions_to_student: Mapped[bool] = mapped_column(Boolean, default=False)
    threshold_overrides: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    recording_started_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    review_ready: Mapped[bool] = mapped_column(Boolean, default=False)
    suspicion_score: Mapped[float] = mapped_column(Float, default=0.0)
    teacher_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    student_connected: Mapped[bool] = mapped_column(Boolean, default=False)
    student_last_seen: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    teacher_connected: Mapped[bool] = mapped_column(Boolean, default=False)
    # O'quvchi suhbatdan oldin tanlagan bilet (yozma ishini shu bilet bo'yicha yozgan)
    ticket_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tickets.id", ondelete="SET NULL"), nullable=True, index=True
    )
    ticket_chosen_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    retake_requested_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    retake_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Qayta topshirish oynasi: berilsa o'quvchi scheduled_at..entry_closes_at oralig'ida kira oladi
    entry_closes_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    # Qayta topshirish belgilanganda eski suhbat o'chirilmaydi — videolari va bahosi bilan arxivga o'tadi.
    # Arxivdagi suhbat ro'yxatlar, natijalar va o'quvchi sahifasida ko'rinmaydi; faqat talaba sahifasidagi "Arxiv"da.
    archived_at: Mapped[datetime | None] = mapped_column(TS, nullable=True, index=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(TS, default=utcnow, onupdate=utcnow)

    teacher: Mapped[User] = relationship(foreign_keys=[teacher_id], lazy="selectin")
    student: Mapped[User] = relationship(foreign_keys=[student_id], lazy="selectin")
    ticket: Mapped[Ticket | None] = relationship(lazy="selectin")
    checks: Mapped["SessionCheck | None"] = relationship(
        back_populates="session", uselist=False, lazy="selectin", cascade="all, delete-orphan"
    )
    grade: Mapped["Grade | None"] = relationship(uselist=False, lazy="selectin", cascade="all, delete-orphan")
    questions: Mapped[list["SessionQuestion"]] = relationship(
        lazy="selectin", order_by="SessionQuestion.order", cascade="all, delete-orphan"
    )


class SessionCheck(Base):
    __tablename__ = "session_checks"
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    consent_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    consent_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    consent_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    precheck: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    precheck_passed_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    calibration: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    calibrated_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    face_photo_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(300), nullable=True)

    session: Mapped[ExamSession] = relationship(back_populates="checks")


class SessionQuestion(Base):
    __tablename__ = "session_questions"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), index=True
    )
    order: Mapped[int] = mapped_column(Integer, default=0)
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Marker(Base):
    __tablename__ = "markers"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[MarkerKind] = mapped_column(str_enum(MarkerKind))
    question_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("session_questions.id", ondelete="SET NULL"), nullable=True
    )
    at: Mapped[datetime] = mapped_column(TS, default=utcnow)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class ProctorEvent(Base):
    __tablename__ = "proctor_events"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), index=True
    )
    client_event_id: Mapped[str] = mapped_column(String(64), unique=True)
    type: Mapped[str] = mapped_column(String(40), index=True)
    severity: Mapped[Severity] = mapped_column(str_enum(Severity), default=Severity.warning)
    direction: Mapped[str | None] = mapped_column(String(16), nullable=True)
    started_at: Mapped[datetime] = mapped_column(TS)
    ended_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    meta: Mapped[dict | None] = mapped_column("metadata", JSONType, nullable=True)
    screenshot_key: Mapped[str | None] = mapped_column(String(300), nullable=True)
    source: Mapped[str] = mapped_column(String(16), default="client")
    label: Mapped[EventLabel | None] = mapped_column(str_enum(EventLabel), nullable=True)
    labeled_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    labeled_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Recording(Base):
    __tablename__ = "recordings"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[RecordingKind] = mapped_column(str_enum(RecordingKind))
    egress_id: Mapped[str | None] = mapped_column(String(80), unique=True, nullable=True)
    status: Mapped[RecordingStatus] = mapped_column(
        str_enum(RecordingStatus), default=RecordingStatus.starting
    )
    s3_key: Mapped[str] = mapped_column(String(300))
    part: Mapped[int] = mapped_column(Integer, default=1)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Grade(Base):
    __tablename__ = "grades"
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    score: Mapped[float] = mapped_column(Float)
    scale_max: Mapped[int] = mapped_column(Integer, default=100)
    decision: Mapped[Decision] = mapped_column(str_enum(Decision))
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    per_question: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    graded_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    graded_at: Mapped[datetime] = mapped_column(TS, default=utcnow)


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSONType)
    updated_at: Mapped[datetime] = mapped_column(TS, default=utcnow, onupdate=utcnow)


class SupportQuestion(Base):
    """O'quvchining yordam savoli: ADMIN_SUPPORT Telegram'iga yuboriladi, javob reply orqali qaytadi."""

    __tablename__ = "support_questions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    answered_at: Mapped[datetime | None] = mapped_column(TS, nullable=True)
    answer_seen: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)

    student: Mapped[User] = relationship(lazy="selectin")


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(64), index=True)
    entity_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    entity_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    data: Mapped[dict | None] = mapped_column(JSONType, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TS, default=utcnow, index=True)

    actor: Mapped[User | None] = relationship(lazy="selectin")


__all__ = [
    "AuditLog", "Decision", "EventLabel", "ExamSession", "Grade", "Group", "Marker", "MarkerKind",
    "ProctorEvent", "Recording", "RecordingKind", "RecordingStatus", "RefreshToken", "Role",
    "SessionCheck", "SessionQuestion", "SessionStatus", "Setting", "Severity", "SupportQuestion", "Ticket", "User",
]
