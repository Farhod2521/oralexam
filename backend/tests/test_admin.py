import io

import pytest
from openpyxl import Workbook, load_workbook

from app.services.excel_io import slug_username


def _xlsx(rows):
    wb = Workbook()
    ws = wb.active
    ws.append(["F.I.Sh.", "Rol", "Guruh", "Login", "Telefon"])
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_slug():
    assert slug_username("Aliyev Vali") == "aliyev.v"
    assert slug_username("Ғуломов Шерзод") == "gulomov.s"
    assert slug_username("O'ktamov Bek") == "oktamov.b"


@pytest.mark.asyncio
async def test_create_user_temp_password(client, world, login_as):
    h = await login_as("admin")
    r = await client.post("/api/v1/admin/users", headers=h, json={"role": "student", "full_name": "Yangi O'quvchi"})
    assert r.status_code == 200, r.text
    cred = r.json()["credentials"][0]
    assert cred["username"] == "yangi.o" and cred["phone"] == ""
    # vaqtinchalik parol bilan kirganda parolni almashtirish majburiy
    r = await client.post("/api/v1/auth/login", json={"username": cred["username"], "password": cred["password"]})
    assert r.json()["user"]["must_change_password"] is True
    # excel va pdf yuklab olish
    batch = (await client.post(f"/api/v1/admin/users/{r.json()['user']['id']}/reset-password", headers=h)).json()["batch_id"]
    x = await client.get(f"/api/v1/admin/credentials/{batch}?format=xlsx", headers=h)
    assert x.status_code == 200 and x.content[:2] == b"PK"
    p = await client.get(f"/api/v1/admin/credentials/{batch}?format=pdf", headers=h)
    assert p.status_code == 200 and p.content[:4] == b"%PDF"


@pytest.mark.asyncio
async def test_force_change_setting_off(client, world, login_as):
    h = await login_as("admin")
    r = await client.put("/api/v1/admin/settings/security", headers=h, json={"force_password_change": False})
    assert r.status_code == 200
    r = await client.post("/api/v1/admin/users", headers=h, json={"role": "teacher", "full_name": "Ustoz Test", "username": "ustoz"})
    cred = r.json()["credentials"][0]
    r = await client.post("/api/v1/auth/login", json={"username": cred["username"], "password": cred["password"]})
    assert r.json()["user"]["must_change_password"] is False


@pytest.mark.asyncio
async def test_import_users(client, world, login_as):
    h = await login_as("admin")
    data = _xlsx([
        ["Aliyev Vali", "student", "11-B", "", ""],
        ["Aliyev Vali", "o'quvchi", "11-B", "", 998907000002],
        ["Karimova Nodira", "teacher", "", "nkarimova", "90 700 00 03"],
        ["", "student", "", "", ""],
        ["Xato Rol", "director", "", "", ""],
        ["Xato login", "student", "", "a b", ""],
        ["Xato raqam", "student", "", "", "12345"],
        ["Band login", "student", "", "ADMIN", ""],
        ["Band raqam", "student", "", "", "+998902222201"],
    ])
    r = await client.post("/api/v1/admin/users/import", headers=h,
                          files={"file": ("u.xlsx", data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] == 3
    names = sorted(c["username"] for c in body["credentials"])
    assert names == ["aliyev.v", "aliyev.v2", "nkarimova"]
    assert sorted(c["phone"] for c in body["credentials"]) == ["", "+998907000002", "+998907000003"]
    assert len(body["errors"]) == 6


@pytest.mark.asyncio
async def test_create_user_login_and_phone(client, world, login_as):
    h = await login_as("admin")
    r = await client.post("/api/v1/admin/users", headers=h, json={"role": "student", "full_name": "Xato", "phone": "123"})
    assert r.status_code == 400 and r.json()["code"] == "invalid_phone"
    r = await client.post("/api/v1/admin/users", headers=h,
                          json={"role": "student", "full_name": "Band", "phone": "+998 90 222 22 01"})
    assert r.status_code == 409 and r.json()["code"] == "phone_taken"
    r = await client.post("/api/v1/admin/users", headers=h, json={"role": "student", "full_name": "Band", "username": "ADMIN"})
    assert r.status_code == 409 and r.json()["code"] == "username_taken"
    # login va telefonni tahrirlash
    sid = str(world["s2"].id)
    r = await client.patch(f"/api/v1/admin/users/{sid}", headers=h, json={"username": "student-two", "phone": "+998 99 888 77 66"})
    assert r.status_code == 200 and r.json()["username"] == "student-two" and r.json()["phone"] == "+998998887766"
    r = await client.patch(f"/api/v1/admin/users/{sid}", headers=h, json={"username": "Admin"})
    assert r.status_code == 409
    r = await client.post("/api/v1/auth/login", json={"username": "student-two", "password": "secret123"})
    assert r.status_code == 200
    r = await client.post("/api/v1/auth/login", json={"username": "99 888 77 66", "password": "secret123"})
    assert r.status_code == 200
    # telefonni o'chirish
    r = await client.patch(f"/api/v1/admin/users/{sid}", headers=h, json={"phone": ""})
    assert r.status_code == 200 and r.json()["phone"] is None


@pytest.mark.asyncio
async def test_group_bulk_reset_and_sessions(client, world, login_as):
    h = await login_as("admin")
    gid = str(world["group"].id)
    r = await client.post("/api/v1/admin/users/reset-passwords", headers=h, json={"group_id": gid})
    assert r.status_code == 200 and r.json()["created"] == 2
    r = await client.post("/api/v1/admin/sessions/bulk", headers=h, json={
        "group_id": gid, "teacher_id": str(world["t2"].id), "subject": "Adabiyot",
        "start_at": "2030-01-01T09:00:00Z", "slot_minutes": 15, "gap_minutes": 5,
    })
    assert r.status_code == 200 and r.json()["created"] == 2
    slots = r.json()["slots"]
    assert slots[1]["scheduled_at"].startswith("2030-01-01T09:20")


@pytest.mark.asyncio
async def test_results_scale_conversion(client, world, login_as):
    from app.db import SessionLocal
    from app.models import Decision, ExamSession, Grade, SessionStatus

    async with SessionLocal() as db:
        s = await db.get(ExamSession, world["session"].id)
        s.status = SessionStatus.graded
        db.add(Grade(session_id=s.id, score=80, scale_max=100, decision=Decision.accepted))
        await db.commit()
    h = await login_as("admin")
    await client.put("/api/v1/admin/settings/grading", headers=h, json={"scale": "100"})
    r = await client.get("/api/v1/admin/results", headers=h)
    item = r.json()["items"][0]
    assert item["score"] == 80 and item["passed"] is True
    await client.put("/api/v1/admin/settings/grading", headers=h, json={"scale": "5"})
    r = await client.get("/api/v1/admin/results", headers=h)
    assert r.json()["items"][0]["score"] == 4.0
    x = await client.get("/api/v1/admin/results/export", headers=h)
    wb = load_workbook(io.BytesIO(x.content))
    assert wb.active.cell(row=1, column=8).value == "Ball (5 ballik)"
    assert wb.active.cell(row=2, column=8).value == 4.0
