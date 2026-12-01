from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Setting
from app.services.scoring import DEFAULT_SCORING
from app.utils import deep_merge

DEFAULT_PROCTORING = {
    "analysis_fps": 8,             # yuz tahlili, soniyasiga
    "phone_fps": 2,                # COCO-SSD, soniyasiga
    "look_side_ms": 2000,
    "look_down_ms": 2000,
    "look_up_ms": 3000,
    "no_face_ms": 2000,
    "face_out_ms": 3000,
    "frequent_glance_count": 5,
    "frequent_glance_window_s": 60,
    "glance_min_ms": 300,
    "phone_confidence": 0.6,
    "phone_consecutive": 2,
    "cooldown_s": 10,
    "banner_hide_ms": 1000,
    "yaw_limit_deg": 18.0,         # boshni yon tomonga burish chegarasi (kalibratsiya markaziga nisbatan)
    "pitch_down_limit_deg": 14.0,  # boshni pastga egish chegarasi
    "pitch_up_limit_deg": 16.0,    # boshni tepaga ko'tarish chegarasi
    "iris_margin_frac": 0.35,      # kalibratsiyadagi iris diapazoniga qo'shimcha zahira (diapazon ulushi)
    "iris_margin_min": 0.03,       # zahira kamida (nisbat birligida)
    "blend_down_delta": 0.25,
    "blend_up_delta": 0.25,
    "min_face_width": 0.14,        # kadr kengligiga nisbatan
    "face_center_margin": 0.12,
    "reading_pattern_enabled": True,
    "reading_pattern_alert": False,  # eksperimental: default faqat log
    "sound_alert": False,
}

DEFAULT_RECORDING = {
    "composite": {"width": 1280, "height": 720, "fps": 30, "video_bitrate_kbps": 1500, "audio_bitrate_kbps": 128},
    "student_cam": {"width": 854, "height": 480, "fps": 24, "video_bitrate_kbps": 800, "audio_bitrate_kbps": 96},
}

DEFAULTS: dict[str, dict] = {
    "proctoring": DEFAULT_PROCTORING,
    "scoring": DEFAULT_SCORING,
    "recording": DEFAULT_RECORDING,
    "retention": {"days": 90},
    "grading": {"scale": "5", "pass_percent": 60},  # 5 ballik baho: 5 a'lo · 4 yaxshi · 3 qoniqarli · 2 · 1
    "security": {"force_password_change": True},
}

SCALE_MAX = {"100": 100, "5": 5}


async def get_all_settings(db: AsyncSession) -> dict[str, dict]:
    rows = (await db.execute(select(Setting))).scalars().all()
    stored = {r.key: r.value for r in rows}
    return {k: deep_merge(v, stored.get(k)) for k, v in DEFAULTS.items()}


async def get_setting(db: AsyncSession, key: str) -> dict:
    row = await db.get(Setting, key)
    return deep_merge(DEFAULTS[key], row.value if row else None)


async def put_setting(db: AsyncSession, key: str, value: dict) -> dict:
    merged = deep_merge(DEFAULTS[key], value)
    row = await db.get(Setting, key)
    if row:
        row.value = merged
    else:
        db.add(Setting(key=key, value=merged))
    return merged


def scale_max(grading: dict) -> int:
    return SCALE_MAX.get(str(grading.get("scale", "5")), 5)


def convert_score(score: float | None, from_max: int, to_max: int) -> float | None:
    if score is None:
        return None
    if from_max == to_max:
        return round(score, 1)
    return round(score / from_max * to_max, 1)
