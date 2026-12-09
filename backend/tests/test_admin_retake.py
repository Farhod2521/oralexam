import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import Decision, ExamSession, Grade, Group, Role, SessionStatus, User
from app.services import retake, storage, support, telegram_bot
from app.utils import utcnow


def test_parse_text_sections_and_all():
    g1, g2 = Group(id=uuid.uuid4(), name="BIAo'-26"), Group(id=uuid.uuid4(), name="MKo'-26")
    text = """BIAo‘-26
    1. Oltiboyeva Moxinur O'tkir qizi
    yuklagan videosida muammo bo'lganlar :
    - Yo'ldosheva Yulduz Otajon qizi (ovoz yo'q)
    guruhga qo'shiladiganlar:
    Yo'lliyev Bayramali

    XYZ-99
    Kimdir Kimdirov

    MKo'-26 guruhda barchasini qayta ochish kerak
    """
    blocks, warnings = retake.parse_text(text, [g1, g2])
    b1, b2 = blocks
    assert b1.group is g1 and not b1.all
    assert [(i.name, i.section, i.note) for i in b1.items] == [
        ("Oltiboyeva Moxinur O'tkir qizi", "missing", None),
        ("Yo'ldosheva Yulduz Otajon qizi", "problem", "ovoz yo'q"),
        ("Yo'lliyev Bayramali", "add", None),
    ]
    assert b2.group is g2 and b2.all and not b2.items
    assert any("XYZ-99" in w for w in warnings)


@pytest.mark.asyncio
async def test_admin_retake_campaign(client, world, login_as, monkeypatch):
    t1 = world["t1"]
    now = utcnow()
    ids: dict[str, uuid.UUID] = {}
    async with SessionLocal() as db:
        bia, mk = Group(name="BIAo'-26"), Group(name="MKo'-26")
        db.add_all([bia, mk])
        await db.flush()

        def student(key, name, group, tg=None):
            u = User(role=Role.student, username=key, full_name=name, password_hash="x", group_id=group.id if group else None,
                     telegram_id=tg)
            db.add(u)
            return u

        def sess(u, status, ago_days=1):
            sid = uuid.uuid4()
            s = ExamSession(id=sid, teacher_id=t1.id, student_id=u.id, subject="Qurilish", duration_min=25,
                            scheduled_at=now - timedelta(days=ago_days), room_name=f"exam-{sid}", status=status,
                            ended_at=now - timedelta(days=ago_days) if status in retake.DONE else None)
            db.add(s)
            return s

        a = student("a", "Qahhorova Muslimaxon Jumavoy qizi", bia, tg="101")
        b = student("b", "Oltiboyeva Moxinur O'tkir qizi", bia, tg="102")
        c = student("c", "Toshmatov Ali Vali o'g'li", bia)
        d = student("d", "Sobirov Bek Ergash o'g'li", bia)
        e = student("e", "Yo'lliyev Bayramali Karim o'g'li", world["group"])
        f = student("f", "Sadullayeva Mamura Abduqaxor qizi", bia)
        m1 = student("m1", "Karimov Olim", mk)
        m2 = student("m2", "Rahimov Sobir", mk)
        await db.flush()
        sa = sess(a, SessionStatus.graded)
        db.add(Grade(session_id=sa.id, score=5, scale_max=5, decision=Decision.accepted))
        sb = sess(b, SessionStatus.scheduled)
        sess(c, SessionStatus.finished)
        sf = sess(f, SessionStatus.finished)
        sm1 = sess(m1, SessionStatus.graded)
        sm2 = sess(m2, SessionStatus.waiting)
        await db.commit()
        ids = {k: v.id for k, v in dict(a=a, b=b, c=c, d=d, e=e, f=f, m1=m1, m2=m2).items()}
        old = {"a": sa.id, "b": sb.id, "f": sf.id, "m1": sm1.id, "m2": sm2.id}

    text = """BIAo'-26
topshirmaganlar:
Oltiboyeva Moxinur O'tkir qizi
video yoki ovozda muammo bo'lganlar:
Qahhorova Muslimaxon Jumavoy qizi
Oltiboyeva Moxinur O'tkir qizi
Sa'dullayeva Mamura Abduqaxor qizi
Nomalum Odam Kishi
guruhga qo'shiladiganlar:
Yo'lliyev Bayramali

MKo'-26
hammasi
"""
    h = await login_as("admin")
    # Tayyor qoralama — tizimda saqlangan bo'lmasa, oldindan tayyorlangan ro'yxat qaytadi
    r = await client.get("/api/v1/admin/retake/draft", headers=h)
    assert "BIAr-26" in r.json()["text"]
    assert (await client.get("/api/v1/admin/retake/draft", headers=await login_as("t1"))).status_code == 403

    r = await client.post("/api/v1/admin/retake/preview", headers=h, json={"text": text})
    assert r.status_code == 200, r.text
    plan = r.json()
    g = {x["group"]: x for x in plan["groups"]}
    rows = {x["username"]: x for x in g["BIAo'-26"]["rows"]}
    assert set(rows) == {"a", "b", "d", "e", "f"}           # c topshirgan va ro'yxatda yo'q — tegilmaydi
    assert rows["a"]["action"] == "retake" and rows["a"]["reason"] == "problem"
    assert rows["b"]["action"] == "reopen" and rows["b"]["listed"] == "problem"
    assert rows["d"]["action"] == "new"                     # suhbati yo'q — avtomatik topshirmagan
    assert rows["e"]["moved_from"] == "11-A" and rows["e"]["action"] == "new"
    assert rows["f"]["action"] == "retake" and rows["f"]["how"] == "fuzzy"
    assert [u["name"] for u in g["BIAo'-26"]["unmatched"]] == ["Nomalum Odam Kishi"]
    mrows = {x["username"]: x["action"] for x in g["MKo'-26"]["rows"]}
    assert mrows == {"m1": "retake", "m2": "reopen"}
    assert [t["full_name"] for t in plan["teachers"]] == ["Teacher One"]

    # Telegram soxtasi
    calls: list[dict] = []
    notices: list[tuple[str, str]] = []

    async def fake_call(method, payload):
        calls.append(payload)
        return {}

    async def fake_notice(u, subject, start, end, message, reason=None):
        notices.append((u.username, reason))
        return True

    monkeypatch.setattr(telegram_bot, "enabled", lambda: True)
    monkeypatch.setattr(telegram_bot, "call", fake_call)
    monkeypatch.setattr(telegram_bot, "send_retake_notice", fake_notice)
    monkeypatch.setattr(support, "admin_ids", lambda: ["900"])
    removed: list[str] = []
    monkeypatch.setattr(storage, "remove_prefix", lambda p: removed.append(p))

    r = await client.put(f"/api/v1/admin/retake/teachers/{t1.id}/chat", headers=h, json={"chat_id": "777"})
    assert r.status_code == 200 and r.json()["test_sent"] is True
    calls.clear()

    start, end = now - timedelta(minutes=1), now + timedelta(days=1)
    r = await client.post("/api/v1/admin/retake/apply", headers=h, json={
        "text": text, "start_at": start.isoformat(), "end_at": end.isoformat(), "message": "Omad!",
        "exclude": [str(ids["m2"])],
    })
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["scheduled"] == 6 and out["counts"] == {"retake": 3, "reopen": 1, "new": 2}
    assert out["telegram_sent"] == 2 and sorted(notices) == [("a", retake.REASON["uz"]["problem"]),
                                                              ("b", retake.REASON["uz"]["pending"])]
    assert out["teachers"] == [{"name": "Teacher One", "groups": ["BIAo'-26", "MKo'-26"], "sent": True, "reason": None}]
    chats = [c["chat_id"] for c in calls]
    assert chats.count("900") == 2 and chats.count("777") == 2  # har guruhga alohida xabar
    admin_text = next(c["text"] for c in calls if c["chat_id"] == "900" and "BIAo" in c["text"])
    assert "Qahhorova" in admin_text and "Sobirov" in admin_text and "Toshmatov" not in admin_text

    async with SessionLocal() as db:
        assert (await db.get(ExamSession, old["a"])).archived_at is not None   # eski suhbat arxivda
        b_s = await db.get(ExamSession, old["b"])
        assert b_s.entry_closes_at is not None and b_s.status == SessionStatus.scheduled
        assert (await db.get(ExamSession, old["m2"])).entry_closes_at is None   # chiqarib tashlangan
        moved = await db.get(User, ids["e"])
        assert (await db.get(Group, moved.group_id)).name == "BIAo'-26"
        new = (await db.execute(select(ExamSession).where(ExamSession.student_id == ids["d"]))).scalar_one()
        assert new.teacher_id == t1.id and new.subject == "Qurilish" and new.duration_min == 25

    # Yuborilgach qoralama tozalanadi
    r = await client.get("/api/v1/admin/retake/draft", headers=h)
    assert r.json()["text"] == "" and r.json()["sent_at"]


@pytest.mark.asyncio
async def test_admin_retake_all_groups_adds_unfinished(client, world, login_as):
    async with SessionLocal() as db:
        empty = Group(name="Bo'sh-26")  # hech qachon suhbat bo'lmagan guruh — o'tkazib yuboriladi
        db.add(empty)
        await db.flush()
        db.add(User(role=Role.student, username="z1", full_name="Zokirov Zafar", password_hash="x", group_id=empty.id))
        await db.commit()
    h = await login_as("admin")
    r = await client.post("/api/v1/admin/retake/preview", headers=h, json={"text": "", "all_groups": False})
    assert r.json()["groups"] == []
    r = await client.post("/api/v1/admin/retake/preview", headers=h, json={"text": "", "all_groups": True})
    plan = r.json()
    g = {x["group"]: x for x in plan["groups"]}
    assert set(g) == {"11-A"} and g["11-A"]["auto"]
    # s1 — rejalashtirilgan suhbat oynaga ochiladi; s2 — suhbati yo'q, guruh o'qituvchisi bilan yangisi
    assert {x["username"]: x["action"] for x in g["11-A"]["rows"]} == {"s1": "reopen", "s2": "new"}
    assert any("Bo'sh-26" in w for w in plan["warnings"])
    assert not any("guruh nomi topilmadi" in w for w in plan["warnings"])


def test_default_draft_parses():
    from app.api.admin_retake import DEFAULT_DRAFT

    names = ["BIAr-26", "BIKLr-26", "MKr-26", "QMUHr-26", "QMATo'-26", "QMUHo'-26", "IOo'-26", "SHTa-26"]
    groups = [Group(id=uuid.uuid4(), name=n) for n in names]
    blocks, warnings = retake.parse_text(DEFAULT_DRAFT, groups)
    assert not warnings and [b.group.name for b in blocks] == names
    sec = {i.name: i.section for b in blocks for i in b.items if b.group.name != "SHTa-26"}
    assert sec["Zufarova Madina Dilshod qizi"] == "problem"
    assert sec["Jadigerova Nurjaxan Ulugbek qizi"] == "missing"
    assert sec["Mansurov Ravshan Ruslanovich"] == "missing"
    assert sec["Jalolova Ra'noxon Oyto'ra qizi"] == "problem"
    assert sec["Baymanova Rano Rashitovna"] == "problem"
    assert sec["Kamalova Fotima Begimbay kizi"] == "missing"
    assert sec["Arabjonov Quvonchbek Nodirbek o'g'li"] == "problem"
    assert sum(len(b.items) for b in blocks) == 13 + 6 + 7 + 4 + 2
    assert retake.name_words("Kamalova Fotima Begimbay kizi") == retake.name_words("Kamalova Fotima Begimbay qizi")


@pytest.mark.asyncio
async def test_new_default_draft_replaces_sent_one(client, world, login_as):
    from app.api.admin_retake import DEFAULT_DRAFT
    from app.models import Setting

    async with SessionLocal() as db:  # oldingi ro'yxat yuborilgan va tozalangan (versiyasiz)
        db.add(Setting(key="retake_draft", value={"text": "", "sent_at": "2026-12-07T10:00:00+00:00"}))
        await db.commit()
    h = await login_as("admin")
    r = (await client.get("/api/v1/admin/retake/draft", headers=h)).json()
    assert r["text"] == DEFAULT_DRAFT and r["sent_at"]
    await client.put("/api/v1/admin/retake/draft", headers=h, json={"text": "tahrirlangan"})
    assert (await client.get("/api/v1/admin/retake/draft", headers=h)).json()["text"] == "tahrirlangan"


@pytest.mark.asyncio
async def test_already_opened_and_retaken_are_not_touched(client, world, login_as):
    """Oldingi qayta ochishda ochilgan (oyna hali tugamagan) va qayta topshirib bo'lgan talabalarga tegilmaydi."""
    now = utcnow()
    async with SessionLocal() as db:
        g = Group(name="QMATo'-26")
        db.add(g)
        await db.flush()
        users = {}
        for key, name in [("o", "Ochiq Talaba"), ("r", "Qaytgan Talaba"), ("x", "Eskirgan Talaba")]:
            users[key] = User(role=Role.student, username=key, full_name=name, password_hash="x", group_id=g.id)
        db.add_all(users.values())
        await db.flush()

        def sess(u, status, closes):
            sid = uuid.uuid4()
            db.add(ExamSession(id=sid, teacher_id=world["t1"].id, student_id=u.id, subject="Fan", duration_min=20,
                               scheduled_at=now - timedelta(hours=3), entry_closes_at=closes, room_name=f"exam-{sid}",
                               status=status, ended_at=now - timedelta(hours=1) if status in retake.DONE else None))
        sess(users["o"], SessionStatus.scheduled, now + timedelta(hours=20))   # hozir ochiq
        sess(users["r"], SessionStatus.finished, now + timedelta(hours=20))    # qayta topshirib bo'lgan
        sess(users["x"], SessionStatus.scheduled, now - timedelta(hours=1))    # oyna tugagan — qayta ochiladi
        await db.commit()
    text = "QMATo'-26\nmuammo bo'lganlar:\nOchiq Talaba\nQaytgan Talaba\nEskirgan Talaba\n"
    h = await login_as("admin")
    plan = (await client.post("/api/v1/admin/retake/preview", headers=h, json={"text": text})).json()
    acts = {r["username"]: r["action"] for r in plan["groups"][0]["rows"]}
    assert acts == {"o": "open", "r": "retaken", "x": "reopen"}
