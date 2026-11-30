"""Shubha balli (0–100).

Har bir hodisa uchun ball:   p = w(type) * severity_mult * (1 + min(duration_s, cap_s) / duration_div)
Umumiy xom ball:              R = Σ p   ("Xato signal" deb belgilanganlar hisobga olinmaydi)
Shubha balli:                 S = 100 * (1 - exp(-R / k))

Barcha koeffitsiyentlar sozlamalardan (`scoring`) keladi, shuning uchun admin o'zgartira oladi.
"""

import math
from collections.abc import Iterable
from dataclasses import dataclass

DEFAULT_SCORING = {
    "k": 30.0,
    "duration_cap_s": 30.0,
    "duration_div": 10.0,
    "severity_mult": {"info": 0.5, "warning": 1.0, "critical": 1.5},
    "weights": {
        "look_side": 3.0,
        "look_down": 4.0,
        "look_up": 1.5,
        "frequent_glance": 5.0,
        "reading_pattern": 2.0,
        "no_face": 4.0,
        "multiple_faces": 10.0,
        "phone_detected": 12.0,
        "face_out_of_frame": 2.0,
        "tab_hidden": 8.0,
        "window_blur": 5.0,
        "fullscreen_exit": 4.0,
        "camera_off": 8.0,
        "mic_off": 6.0,
        "disconnected": 1.0,
        "duplicate_login": 10.0,
        "teacher_warning": 0.0,
    },
}


@dataclass
class ScoringEvent:
    type: str
    severity: str
    duration_ms: int
    label: str | None = None


def event_points(ev: ScoringEvent, cfg: dict) -> float:
    if ev.label == "false_positive":
        return 0.0
    w = float(cfg["weights"].get(ev.type, 1.0))
    mult = float(cfg["severity_mult"].get(ev.severity, 1.0))
    dur_s = max(ev.duration_ms or 0, 0) / 1000.0
    dur_factor = 1.0 + min(dur_s, float(cfg["duration_cap_s"])) / float(cfg["duration_div"])
    return w * mult * dur_factor


def compute_score(events: Iterable[ScoringEvent], cfg: dict | None = None) -> float:
    cfg = cfg or DEFAULT_SCORING
    raw = sum(event_points(e, cfg) for e in events)
    k = max(float(cfg.get("k", 30.0)), 0.001)
    return round(100.0 * (1.0 - math.exp(-raw / k)), 1)
