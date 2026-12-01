import argparse
import json
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import ExamSession, Group, Role, User
from app.utils import as_utc
from scripts import import_students_json as imp


def _args(path, **kw):
    base = dict(file=str(path), start=None, interval=15, day_end=None, groups=None,
                teacher=None, subject=None, dry_run=False)
    base.update(kw)
    return argparse.Namespace(**base)


@pytest.mark.asyncio
async def test_import_and_schedule(world, tmp_path):
    spec = {
        "teacher": "t1",
        "subject": "Fan",
        "groups": [
            {"name": "QMUHr-26", "language": "ru", "students": ["ISKANDAROV SARVAR ERALI O'G'LI", "MARINA ALINA MIXAYLOVNA"]},
            {"name": "SHTAo'-26", "aliases": ["SHTa-26"], "language": "uz", "students": ["ERGASHEVA OZODA ABDUXALIL QIZI"]},
        ],
    }
    path = tmp_path / "s.json"
    path.write_text(json.dumps(spec), encoding="utf-8")
    async with SessionLocal() as db:
        db.add(Group(name="SHTa-26"))  # Word fayldan kelgan nom — alias orqali topilishi kerak
        await db.commit()

    await imp.main(_args(path, start="2030-01-10 09:00"))
    await imp.main(_args(path, start="2030-01-10 09:00"))  # qayta — takror yaratmaydi

    async with SessionLocal() as db:
        names = sorted((await db.execute(select(Group.name))).scalars().all())
        assert "SHTAo'-26" not in names and "SHTa-26" in names and "QMUHr-26" in names
        ru = (await db.execute(select(Group).where(Group.name == "QMUHr-26"))).scalar_one()
        assert ru.language == "ru"
        n = (await db.execute(select(func.count()).select_from(User).where(User.role == Role.student))).scalar_one()
        assert n == 2 + 3  # world'dagi 2 ta + 3 ta yangi
        t1 = world["t1"]
        ss = (await db.execute(select(ExamSession).where(ExamSession.teacher_id == t1.id, ExamSession.subject == "Fan")
                               .order_by(ExamSession.scheduled_at))).scalars().all()
        assert len(ss) == 3
        times = [as_utc(s.scheduled_at) for s in ss]
        assert times[0].astimezone(imp.TASHKENT).strftime("%H:%M") == "09:00"
        assert times[1] - times[0] == timedelta(minutes=15) and times[2] - times[1] == timedelta(minutes=15)
        assert all(s.duration_min == 15 and s.show_questions_to_student for s in ss)


@pytest.mark.asyncio
async def test_slots_skip_busy_and_day_end():
    start = imp.parse_start("2030-01-10 17:30")
    busy = [(start + timedelta(minutes=15), start + timedelta(minutes=35))]
    s = imp.Slots(start, 15, imp.parse_hhmm("18:00"), busy)
    got = [imp.show(s.next()) for _ in range(3)]
    assert got == ["10.01.2030 17:30", "11.01.2030 17:30", "11.01.2030 17:45"]


@pytest.mark.asyncio
async def test_dry_run_writes_nothing(world, tmp_path):
    path = tmp_path / "s.json"
    path.write_text(json.dumps({"teacher": "t1", "subject": "Fan",
                                "groups": [{"name": "MKr-26", "language": "ru", "students": ["A B"]}]}), encoding="utf-8")
    await imp.main(_args(path, start="2030-01-10 09:00", dry_run=True))
    async with SessionLocal() as db:
        assert (await db.execute(select(Group).where(Group.name == "MKr-26"))).scalar_one_or_none() is None
