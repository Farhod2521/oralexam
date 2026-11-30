import enum

from sqlalchemy import Enum as SAEnum


class Role(str, enum.Enum):
    admin = "admin"
    teacher = "teacher"
    student = "student"


class SessionStatus(str, enum.Enum):
    scheduled = "scheduled"      # rejalashtirilgan
    waiting = "waiting"          # kutilmoqda (o'quvchi kutish xonasida)
    in_progress = "in_progress"  # jarayonda
    finished = "finished"        # tugadi
    graded = "graded"            # baholandi
    cancelled = "cancelled"      # bekor


class Severity(str, enum.Enum):
    info = "info"
    warning = "warning"
    critical = "critical"


class RecordingKind(str, enum.Enum):
    composite = "composite"
    student_cam = "student_cam"


class RecordingStatus(str, enum.Enum):
    starting = "starting"
    active = "active"
    complete = "complete"
    failed = "failed"
    deleted = "deleted"


class Decision(str, enum.Enum):
    accepted = "accepted"      # Qabul qilindi
    suspicious = "suspicious"  # Shubhali
    rejected = "rejected"      # Bekor qilindi


class MarkerKind(str, enum.Enum):
    question = "question"
    bookmark = "bookmark"
    system = "system"


class EventLabel(str, enum.Enum):
    violation = "violation"
    false_positive = "false_positive"


def str_enum(e: type[enum.Enum], length: int = 24) -> SAEnum:
    return SAEnum(
        e,
        native_enum=False,
        length=length,
        values_callable=lambda x: [m.value for m in x],
        validate_strings=True,
    )
