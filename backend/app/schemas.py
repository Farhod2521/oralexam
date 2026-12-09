import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models import Decision, EventLabel, MarkerKind, Role, SessionStatus, Severity


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- Auth ----------
class LoginIn(BaseModel):
    # Login (asosiy). Telefon raqami kiritilgan foydalanuvchi telefon bilan ham kira oladi.
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class ChangePasswordIn(BaseModel):
    old_password: str
    new_password: str = Field(min_length=6, max_length=128)


class GroupOut(ORM):
    id: uuid.UUID
    name: str
    language: str = "uz"
    teacherless_enabled: bool = False


class TeacherGroupOut(BaseModel):
    id: uuid.UUID
    name: str
    language: str = "uz"
    teacherless_enabled: bool
    teacherless_start_at: datetime | None = None
    teacherless_end_at: datetime | None = None
    student_count: int = 0
    active_count: int = 0
    submitted_count: int = 0
    scheduled_count: int | None = None  # "Vaqtni saqlash"da nechta talabaga vaqt qo'yildi


class TeacherlessUpdate(BaseModel):
    enabled: bool
    start_at: datetime | None = None
    end_at: datetime | None = None
    # True — guruh talabalariga start_at dan boshlab ketma-ket slot_minutes daqiqalik suhbat qo'yiladi
    schedule: bool = False
    slot_minutes: int = Field(default=15, ge=5, le=240)


class UserOut(ORM):
    id: uuid.UUID
    role: Role
    username: str
    phone: str | None = None
    full_name: str
    group: GroupOut | None = None
    is_active: bool
    must_change_password: bool
    last_login_at: datetime | None = None
    created_at: datetime | None = None


class UserBrief(ORM):
    id: uuid.UUID
    full_name: str
    username: str
    phone: str | None = None
    group: GroupOut | None = None


class GroupStudentOut(UserBrief):
    scheduled_at: datetime | None = None
    session_status: str | None = None
    telegram_linked: bool = False
    telegram_username: str | None = None


class TokenOut(BaseModel):
    access_token: str
    user: UserOut


# ---------- Sessions ----------
class QuestionIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class QuestionOut(ORM):
    id: uuid.UUID
    order: int
    text: str


class SessionCreate(BaseModel):
    student_id: uuid.UUID
    teacher_id: uuid.UUID | None = None  # faqat admin uchun
    subject: str = Field(min_length=1, max_length=200)
    scheduled_at: datetime
    duration_min: int = Field(default=20, ge=5, le=240)
    show_questions_to_student: bool = False
    threshold_overrides: dict | None = None
    questions: list[str] | None = None


class SessionUpdate(BaseModel):
    subject: str | None = Field(default=None, max_length=200)
    scheduled_at: datetime | None = None
    duration_min: int | None = Field(default=None, ge=5, le=240)
    show_questions_to_student: bool | None = None
    threshold_overrides: dict | None = None
    student_id: uuid.UUID | None = None
    teacher_id: uuid.UUID | None = None


class TicketOut(BaseModel):
    id: uuid.UUID
    number: int
    reserve: bool = False
    group: str | None = None
    questions: list[str] = []


class TicketChooseIn(BaseModel):
    ticket_id: uuid.UUID


class SessionOut(BaseModel):
    id: uuid.UUID
    subject: str
    scheduled_at: datetime
    duration_min: int
    status: SessionStatus
    room_name: str
    show_questions_to_student: bool
    teacher: UserBrief
    student: UserBrief
    started_at: datetime | None = None
    ended_at: datetime | None = None
    recording_started_at: datetime | None = None
    review_ready: bool = False
    suspicion_score: float | None = None
    student_connected: bool = False
    teacher_connected: bool = False
    student_stage: str | None = None
    can_enter: bool = False
    # kirish oynasi (server hisobi): frontend shu bilan ko'rsatadi
    entry_opens_at: datetime | None = None
    entry_closes_at: datetime | None = None
    consent_done: bool = False
    precheck_done: bool = False
    calibration_done: bool = False
    threshold_overrides: dict | None = None
    grade_score: float | None = None
    grade_scale_max: int | None = None
    decision: Decision | None = None
    ticket: TicketOut | None = None
    # o'quvchining guruhi (yoki zaxira) uchun biletlar bor — suhbatdan oldin bilet tanlash kerak
    ticket_required: bool = False
    teacherless: bool = False
    teacherless_remaining_ms: int | None = None
    retake_requested_at: datetime | None = None
    retake_requested: bool = False
    archived_at: datetime | None = None


class RetakeCreateIn(BaseModel):
    scheduled_at: datetime
    duration_min: int = Field(default=20, ge=5, le=240)


class RetakeCandidateOut(BaseModel):
    session_id: uuid.UUID
    student_id: uuid.UUID
    full_name: str
    username: str
    group: str | None = None
    subject: str
    status: SessionStatus
    scheduled_at: datetime
    telegram_linked: bool = False
    live: bool = False  # o'quvchi va o'qituvchi hozir xonada — suhbat ketmoqda


class GradeVisibilityIn(BaseModel):
    hidden: bool


class BulkRetakeIn(BaseModel):
    session_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    start_at: datetime
    end_at: datetime
    message: str = Field(default="", max_length=2000)


class BulkRetakeOut(BaseModel):
    scheduled: int
    telegram_sent: int
    telegram_enabled: bool
    not_linked: list[str] = []
    telegram_failed: list[str] = []
    skipped: list[str] = []


class ConsentIn(BaseModel):
    agreed: bool
    version: str = "v1"


class CalibrationIn(BaseModel):
    calibration: dict


class TokenRequest(BaseModel):
    device_id: str = Field(min_length=8, max_length=64)


class LiveKitTokenOut(BaseModel):
    token: str
    ws_url: str
    room: str
    identity: str


# ---------- Events ----------
class EventIn(BaseModel):
    client_event_id: str = Field(min_length=8, max_length=64)
    type: str = Field(max_length=40)
    severity: Severity = Severity.warning
    direction: str | None = Field(default=None, max_length=16)
    started_at: datetime
    ended_at: datetime | None = None
    duration_ms: int | None = Field(default=None, ge=0)
    metadata: dict | None = None


class EventsBatchIn(BaseModel):
    events: list[EventIn] = Field(max_length=100)


class EventOut(BaseModel):
    id: uuid.UUID
    client_event_id: str
    type: str
    severity: Severity
    direction: str | None
    started_at: datetime
    ended_at: datetime | None
    duration_ms: int
    offset_ms: int | None
    metadata: dict | None
    screenshot_url: str | None
    source: str
    label: EventLabel | None


class EventLabelIn(BaseModel):
    label: EventLabel | None


class MarkerIn(BaseModel):
    kind: Literal["question", "bookmark"]
    question_id: uuid.UUID | None = None
    note: str | None = Field(default=None, max_length=2000)


class MarkerOut(BaseModel):
    id: uuid.UUID
    kind: MarkerKind
    question_id: uuid.UUID | None
    at: datetime
    offset_ms: int | None
    note: str | None


class NotesIn(BaseModel):
    text: str = Field(max_length=20000)


class TeacherWarningIn(BaseModel):
    text: str = Field(max_length=300)


class GradeIn(BaseModel):
    score: float = Field(ge=0)
    decision: Decision
    comment: str | None = Field(default=None, max_length=10000)
    per_question: dict[str, str] | None = None


class RecordingOut(BaseModel):
    id: uuid.UUID
    kind: str
    status: str
    part: int
    duration_ms: int | None
    size_bytes: int | None
    url: str | None
    error: str | None
    started_at: datetime | None = None


# ---------- Admin ----------
class UserCreate(BaseModel):
    role: Role
    full_name: str = Field(min_length=2, max_length=200)
    username: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._-]{3,64}$")
    phone: str | None = Field(default=None, max_length=32)
    group_id: uuid.UUID | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)


class UserUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=200)
    username: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._-]{3,64}$")
    # "" — telefonni o'chirish
    phone: str | None = Field(default=None, max_length=32)
    group_id: uuid.UUID | None = None
    clear_group: bool = False
    is_active: bool | None = None
    role: Role | None = None


class BulkResetIn(BaseModel):
    group_id: uuid.UUID | None = None
    user_ids: list[uuid.UUID] | None = None


class GroupIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class BulkSessionsIn(BaseModel):
    group_id: uuid.UUID
    teacher_id: uuid.UUID
    subject: str = Field(min_length=1, max_length=200)
    start_at: datetime
    slot_minutes: int = Field(default=20, ge=5, le=240)
    gap_minutes: int = Field(default=5, ge=0, le=120)
    duration_min: int | None = Field(default=None, ge=5, le=240)
    show_questions_to_student: bool = False
    questions: list[str] | None = None


class CredentialsOut(BaseModel):
    batch_id: str
    credentials: list[dict]
    errors: list[str] = []
    created: int = 0
