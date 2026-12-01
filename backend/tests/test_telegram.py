import pytest

from app.config import settings
from app.db import SessionLocal
from app.models import ExamSession, Recording, RecordingKind, RecordingStatus, SessionStatus
from app.services import telegram
from app.utils import utcnow


@pytest.fixture
def tg(monkeypatch):
    monkeypatch.setattr(settings, "telegram_bot_token", "123:abc")
    monkeypatch.setattr(settings, "telegram_chat_ids", "111, 222")
    monkeypatch.setattr(settings, "cors_origins", "https://exam.example.uz,https://api.example.uz")
    calls = []

    async def fake_post(client, method, data, files=None):
        calls.append((method, data, bool(files)))
        return {"video": {"file_id": "FILE1"}}

    monkeypatch.setattr(telegram, "_post", fake_post)
    return calls


@pytest.mark.asyncio
async def test_caption_and_video_broadcast(world, tg, monkeypatch, tmp_path):
    sid = world["session"].id
    async with SessionLocal() as db:
        s = await db.get(ExamSession, sid)
        s.status = SessionStatus.finished
        s.started_at = utcnow()
        s.ended_at = utcnow()
        db.add(Recording(session_id=sid, kind=RecordingKind.composite, status=RecordingStatus.complete,
                         s3_key=f"sessions/{sid}/composite.mp4", part=1, size_bytes=1000, duration_ms=60000))
        await db.commit()

    def fake_fget(bucket, key, path):
        with open(path, "wb") as f:
            f.write(b"0" * 1000)

    class FakeMinio:
        fget_object = staticmethod(fake_fget)

    monkeypatch.setattr(telegram.storage, "internal", lambda: FakeMinio())
    res = await telegram.send_session(str(sid))
    assert res == "yuborildi: 2"
    assert [c[0] for c in tg] == ["sendVideo", "sendVideo"]
    assert tg[0][2] is True and tg[1][1]["video"] == "FILE1"  # 2-chatga file_id qayta ishlatildi
    cap = tg[0][1]["caption"]
    assert "Imtihon topshirildi" in cap and "Student One" in cap and "11-A" in cap
    assert "exam.example.uz/teacher/sessions" in tg[0][1]["reply_markup"]

    # takror chaqiruv — qayta yubormaydi
    assert (await telegram.send_session(str(sid))).startswith("skip")


@pytest.mark.asyncio
async def test_disabled_without_token(world, monkeypatch):
    monkeypatch.setattr(settings, "telegram_bot_token", "")
    assert not telegram.enabled()
    assert (await telegram.send_session(str(world["session"].id))).startswith("skip")
