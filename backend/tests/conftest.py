import os
import tempfile

_db_file = os.path.join(tempfile.gettempdir(), "oralexam_test.db")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{_db_file}"
os.environ["JWT_SECRET"] = "test-secret-test-secret-test-secret-123"
os.environ["LIVEKIT_API_KEY"] = "testkey"
os.environ["LIVEKIT_API_SECRET"] = "testsecret-testsecret-testsecret-123"

import uuid  # noqa: E402
from datetime import timedelta  # noqa: E402

import fakeredis.aioredis  # noqa: E402
import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402

from app.core import redis as redis_mod  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import ExamSession, Group, Role, SessionQuestion, User  # noqa: E402
from app.services import livekit_service, storage  # noqa: E402
from app.utils import utcnow  # noqa: E402

PW = "secret123"


@pytest_asyncio.fixture(autouse=True)
async def _db_and_mocks(monkeypatch):
    redis_mod.set_redis(fakeredis.aioredis.FakeRedis(decode_responses=True))
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    # Tashqi servislarni soxtalashtiramiz
    store: dict[str, bytes] = {}
    monkeypatch.setattr(storage, "put_bytes", lambda key, data, ct: store.__setitem__(key, data))
    monkeypatch.setattr(storage, "presigned_get", lambda key, download_name=None, ttl_min=None: f"http://s3/{key}")
    participants: list = []

    async def fake_list(room):
        return participants

    async def fake_start_composite(room, key, q):
        return f"EG_comp_{uuid.uuid4().hex[:6]}"

    async def fake_start_cam(room, key, q, v, a):
        return f"EG_cam_{uuid.uuid4().hex[:6]}"

    async def fake_tracks(room, sid):
        return ("TR_video", "TR_audio")

    async def fake_stop(eid):
        return None

    monkeypatch.setattr(livekit_service, "list_participants", fake_list)
    monkeypatch.setattr(livekit_service, "start_composite", fake_start_composite)
    monkeypatch.setattr(livekit_service, "start_student_cam", fake_start_cam)
    monkeypatch.setattr(livekit_service, "find_student_tracks", fake_tracks)
    monkeypatch.setattr(livekit_service, "stop_egress", fake_stop)
    yield {"store": store, "participants": participants}


@pytest_asyncio.fixture
async def client():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


# Test foydalanuvchilarining telefon raqamlari (kirish shu orqali)
PHONES = {
    "admin": "+998900000000",
    "t1": "+998901111101",
    "t2": "+998901111102",
    "s1": "+998902222201",
    "s2": "+998902222202",
}


@pytest_asyncio.fixture
async def world():
    """admin, 2 o'qituvchi, 2 o'quvchi, 1 seans (hozir)."""
    async with SessionLocal() as db:
        g = Group(name="11-A")
        db.add(g)
        await db.flush()
        h = hash_password(PW)
        admin = User(role=Role.admin, username="admin", phone=PHONES["admin"], full_name="Admin", password_hash=h)
        t1 = User(role=Role.teacher, username="t1", phone=PHONES["t1"], full_name="Teacher One", password_hash=h)
        t2 = User(role=Role.teacher, username="t2", phone=PHONES["t2"], full_name="Teacher Two", password_hash=h)
        s1 = User(role=Role.student, username="s1", phone=PHONES["s1"], full_name="Student One", password_hash=h,
                  group_id=g.id)
        s2 = User(role=Role.student, username="s2", phone=PHONES["s2"], full_name="Student Two", password_hash=h,
                  group_id=g.id)
        db.add_all([admin, t1, t2, s1, s2])
        await db.flush()
        sid = uuid.uuid4()
        sess = ExamSession(id=sid, teacher_id=t1.id, student_id=s1.id, subject="Ingliz tili",
                           scheduled_at=utcnow() + timedelta(minutes=2), duration_min=20, room_name=f"exam-{sid}")
        db.add(sess)
        db.add(SessionQuestion(session_id=sid, order=0, text="Savol 1"))
        await db.commit()
        return {"admin": admin, "t1": t1, "t2": t2, "s1": s1, "s2": s2, "session": sess, "group": g}


async def login(client: AsyncClient, who: str, password: str = PW) -> dict:
    """who — test foydalanuvchisi nomi ("t1") yoki telefon raqam."""
    r = await client.post("/api/v1/auth/login", json={"phone": PHONES.get(who, who), "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def login_as(client):
    async def _f(who: str, password: str = PW):
        return await login(client, who, password)
    return _f
