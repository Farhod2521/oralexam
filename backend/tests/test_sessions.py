import json
from types import SimpleNamespace

import pytest

from app.api.webhooks import handle_event
from app.db import SessionLocal
from app.models import ExamSession, SessionStatus
from app.services import livekit_service as lks

CAL = {"h": {"min": -10, "max": 10, "sign": 1}, "v": {"min": -8, "max": 8, "sign": 1}}
CHECKS = {k: {"ok": True} for k in ["browser", "camera", "microphone", "speaker", "face", "network", "single_monitor"]}


async def _student_ready(client, h, sid):
    r = await client.post(f"/api/v1/sessions/{sid}/consent", headers=h, json={"agreed": True})
    assert r.status_code == 200, r.text
    r = await client.post(
        f"/api/v1/sessions/{sid}/precheck", headers=h,
        data={"results": json.dumps(CHECKS)}, files={"face_photo": ("f.jpg", b"\xff\xd8jpeg", "image/jpeg")},
    )
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/sessions/{sid}/calibration", headers=h, json={"calibration": CAL})
    assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_access_control(client, world, login_as):
    sid = world["session"].id
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=await login_as("s1"))).status_code == 200
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=await login_as("s2"))).status_code == 403
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=await login_as("t2"))).status_code == 403
    assert (await client.get(f"/api/v1/sessions/{sid}", headers=await login_as("admin"))).status_code == 200
    # o'quvchi o'qituvchi API'siga kira olmaydi
    assert (await client.get("/api/v1/teacher/sessions", headers=await login_as("s1"))).status_code == 403


@pytest.mark.asyncio
async def test_precheck_requires_consent(client, world, login_as):
    h = await login_as("s1")
    sid = world["session"].id
    r = await client.post(
        f"/api/v1/sessions/{sid}/precheck", headers=h,
        data={"results": json.dumps(CHECKS)}, files={"face_photo": ("f.jpg", b"x", "image/jpeg")},
    )
    assert r.status_code == 400 and r.json()["code"] == "consent_required"


@pytest.mark.asyncio
async def test_precheck_fail_blocks(client, world, login_as):
    h = await login_as("s1")
    sid = world["session"].id
    await client.post(f"/api/v1/sessions/{sid}/consent", headers=h, json={"agreed": True})
    bad = {**CHECKS, "face": {"ok": False}}
    r = await client.post(
        f"/api/v1/sessions/{sid}/precheck", headers=h,
        data={"results": json.dumps(bad)}, files={"face_photo": ("f.jpg", b"x", "image/jpeg")},
    )
    assert r.status_code == 400 and r.json()["code"] == "precheck_failed"
    r = await client.post(f"/api/v1/sessions/{sid}/token", headers=h, json={"device_id": "device-aaaa"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_token_and_duplicate_device(client, world, login_as, _db_and_mocks):
    h = await login_as("s1")
    sid = world["session"].id
    await _student_ready(client, h, sid)
    r = await client.post(f"/api/v1/sessions/{sid}/token", headers=h, json={"device_id": "device-aaaa"})
    assert r.status_code == 200, r.text
    assert r.json()["identity"] == lks.student_identity(world["s1"].id)
    # O'quvchi xonada — boshqa qurilmadan kirish bloklanadi
    _db_and_mocks["participants"].append(SimpleNamespace(identity=lks.student_identity(world["s1"].id), tracks=[]))
    r = await client.post(f"/api/v1/sessions/{sid}/token", headers=h, json={"device_id": "device-bbbb"})
    assert r.status_code == 409 and r.json()["code"] == "duplicate_login"
    # o'sha qurilmadan qayta ulanish mumkin
    r = await client.post(f"/api/v1/sessions/{sid}/token", headers=h, json={"device_id": "device-aaaa"})
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_full_flow_events_grade(client, world, login_as):
    hs = await login_as("s1")
    ht = await login_as("t1")
    sid = world["session"].id
    await _student_ready(client, hs, sid)

    r = await client.post(f"/api/v1/sessions/{sid}/start", headers=ht)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_progress"

    ev = {
        "client_event_id": "evt-0001-aaaa", "type": "look_side", "severity": "warning", "direction": "left",
        "started_at": "2026-01-01T10:00:00Z",
    }
    r = await client.post(f"/api/v1/sessions/{sid}/events", headers=hs, json={"events": [ev]})
    assert r.status_code == 200
    s0 = r.json()["suspicion_score"]
    ev2 = {**ev, "ended_at": "2026-01-01T10:00:04Z"}
    r = await client.post(f"/api/v1/sessions/{sid}/events", headers=hs, json={"events": [ev2]})
    assert r.json()["suspicion_score"] > s0
    r = await client.put(f"/api/v1/sessions/{sid}/events/evt-0001-aaaa/screenshot", headers=hs,
                         files={"file": ("s.jpg", b"\xff\xd8x", "image/jpeg")})
    assert r.status_code == 200

    r = await client.post(f"/api/v1/sessions/{sid}/markers", headers=ht, json={"kind": "bookmark", "note": "shubhali"})
    assert r.status_code == 200

    events = (await client.get(f"/api/v1/sessions/{sid}/events", headers=ht)).json()
    assert len(events) == 1 and events[0]["duration_ms"] == 4000 and events[0]["screenshot_url"]
    r = await client.patch(f"/api/v1/events/{events[0]['id']}/label", headers=ht, json={"label": "false_positive"})
    assert r.status_code == 200

    r = await client.put(f"/api/v1/sessions/{sid}/grade", headers=ht, json={"score": 4, "decision": "accepted"})
    assert r.status_code == 409  # hali tugamagan

    r = await client.post(f"/api/v1/sessions/{sid}/end", headers=ht)
    assert r.status_code == 200 and r.json()["status"] == "finished"
    assert r.json()["suspicion_score"] == 0.0  # yagona hodisa "xato signal"

    r = await client.put(f"/api/v1/sessions/{sid}/grade", headers=ht, json={"score": 6, "decision": "accepted"})
    assert r.status_code == 400
    r = await client.put(f"/api/v1/sessions/{sid}/grade", headers=ht, json={"score": 4.5, "decision": "accepted"})
    assert r.status_code == 400  # 5 ballikda faqat butun baho
    r = await client.put(f"/api/v1/sessions/{sid}/grade", headers=ht,
                         json={"score": 4, "decision": "accepted", "comment": "yaxshi"})
    assert r.status_code == 200

    review = (await client.get(f"/api/v1/sessions/{sid}/review", headers=ht)).json()
    assert review["grade"]["score"] == 4
    assert len(review["recordings"]) == 2
    assert review["markers"][0]["kind"] == "bookmark"

    # Baho: o'qituvchi ro'yxatida ham, o'quvchida ham ko'rinadi
    t_row = next(x for x in (await client.get("/api/v1/teacher/sessions?scope=all", headers=ht)).json() if x["id"] == str(sid))
    assert t_row["grade_score"] == 4 and t_row["grade_scale_max"] == 5 and t_row["decision"] == "accepted"
    s_row = next(x for x in (await client.get("/api/v1/me/sessions", headers=hs)).json() if x["id"] == str(sid))
    assert s_row["grade_score"] == 4 and s_row["grade_scale_max"] == 5
    assert s_row["decision"] is None  # ichki qaror o'quvchiga ko'rsatilmaydi
    # natija bekor qilinsa — o'quvchiga ball emas, "rejected" qarori boradi
    r = await client.put(f"/api/v1/sessions/{sid}/grade", headers=ht, json={"score": 2, "decision": "rejected"})
    assert r.status_code == 200
    s_row = next(x for x in (await client.get("/api/v1/me/sessions", headers=hs)).json() if x["id"] == str(sid))
    assert s_row["grade_score"] is None and s_row["decision"] == "rejected"


@pytest.mark.asyncio
async def test_webhook_participant_joined(world):
    s = world["session"]
    ev = SimpleNamespace(
        event="participant_joined",
        room=SimpleNamespace(name=s.room_name),
        participant=SimpleNamespace(identity=lks.student_identity(world["s1"].id)),
    )
    async with SessionLocal() as db:
        await handle_event(db, ev)
        await db.commit()
    async with SessionLocal() as db:
        fresh = await db.get(ExamSession, s.id)
        assert fresh.student_connected is True
        assert fresh.status == SessionStatus.waiting


@pytest.mark.asyncio
async def test_precheck_mobile_browser_allowed(client, world, login_as):
    """Brauzer/qurilma cheklovi yo'q: telefon brauzeri "browser" tekshiruvisiz ham o'tadi."""
    h = await login_as("s1")
    sid = world["session"].id
    assert (await client.post(f"/api/v1/sessions/{sid}/consent", headers=h, json={"agreed": True})).status_code == 200
    checks = {k: v for k, v in CHECKS.items() if k != "browser"}
    checks["browser"] = {"ok": False, "detail": "Safari (mobil)"}
    r = await client.post(
        f"/api/v1/sessions/{sid}/precheck", headers=h,
        data={"results": json.dumps(checks)}, files={"face_photo": ("f.jpg", b"\xff\xd8jpeg", "image/jpeg")},
    )
    assert r.status_code == 200, r.text
    me = (await client.get(f"/api/v1/sessions/{sid}", headers=h)).json()
    assert me["precheck_done"] is True


@pytest.mark.asyncio
async def test_teacherless_group_flow(client, world, login_as, monkeypatch):
    from app.models import Group
    from app.services import livekit_service as lks
    async with SessionLocal() as db:
        g = await db.get(Group, world["group"].id)
        g.teacherless_enabled = True
        await db.commit()
    # biletli guruhda ticket tanlashsiz rozilik bloklanadi; yangi ticket test fixture yo'q bo'lsa
    # teacherless endpointning ruxsat qismini endpoint orqali tekshiramiz.
    r = await client.post(f"/api/v1/sessions/{world['session'].id}/finish-teacherless", headers=await login_as("s1"))
    assert r.status_code == 409 and r.json()["code"] in ("teacherless_only", "conflict")


@pytest.mark.asyncio
async def test_teacherless_group_window_and_count(client, world, login_as):
    from datetime import datetime, timezone
    h = await login_as("t1")
    start = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc).isoformat()
    end = datetime(2026, 12, 2, 0, 0, tzinfo=timezone.utc).isoformat()
    r = await client.patch(f"/api/v1/teacher/groups/{world['group'].id}/teacherless", headers=h,
                           json={"enabled": True, "start_at": start, "end_at": end})
    assert r.status_code == 200, r.text
    assert r.json()["teacherless_enabled"] is True
    assert r.json()["teacherless_start_at"] and r.json()["teacherless_end_at"]
    rows = (await client.get("/api/v1/teacher/groups", headers=h)).json()
    g = next(x for x in rows if x["id"] == str(world["group"].id))
    assert g["student_count"] == 2 and g["submitted_count"] == 0
    r = await client.patch(f"/api/v1/teacher/groups/{world['group'].id}/teacherless", headers=h,
                           json={"enabled": True, "start_at": end, "end_at": start})
    assert r.status_code == 400
