import io

import pytest
from docx import Document

from app.db import SessionLocal
from app.models import ExamSession, SessionStatus
from app.services.tickets import group_key, parse_docx

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def make_docx(blocks: list[tuple[str, int]], intro: bool = True) -> bytes:
    """blocks: (sarlavha, biletlar soni). Har biletda 3 savol."""
    d = Document()
    if intro:
        d.add_paragraph("ORALIQ NAZORAT BILETLARI")
        d.add_paragraph("1-kurs magistrantlar uchun")
    for title, n in blocks:
        d.add_paragraph(title)
        for k in range(1, n + 1):
            d.add_paragraph(f"{k}-BILET")
            for q in range(1, 4):
                d.add_paragraph(f"{q}. {title} {k}-bilet {q}-savol")
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def test_parse_docx():
    data = make_docx([("11-A", 3), ("BIKLo‘-26", 2), ("Zaxira biletlar", 1)])
    gs = parse_docx(data)
    assert [g.name for g in gs] == ["11-A", "BIKLo‘-26", None]
    assert [len(g.tickets) for g in gs] == [3, 2, 1]
    assert gs[0].tickets[1].questions == ["11-A 2-bilet 1-savol", "11-A 2-bilet 2-savol", "11-A 2-bilet 3-savol"]
    assert group_key("BIAo‘-26") == group_key("biao'-26")
    with pytest.raises(ValueError):
        parse_docx(b"not a docx")


async def _import(client, h, data):
    return await client.post("/api/v1/admin/tickets/import", headers=h, files={"file": ("b.docx", data, DOCX_MIME)})


@pytest.mark.asyncio
async def test_import_and_choose_ticket(client, world, login_as):
    ha = await login_as("admin")
    # world'dagi o'quvchilar "11-A" guruhida
    r = await _import(client, ha, make_docx([("11-A", 3), ("Yangi-26", 2), ("Zaxira biletlar", 2)]))
    assert r.status_code == 200, r.text
    assert r.json()["tickets_created"] == 7 and r.json()["groups_created"] == ["Yangi-26"]
    # qayta yuklash — takrorlamaydi, ortiqcha bilet o'chadi
    r = await _import(client, ha, make_docx([("11-A", 2)]))
    assert r.json()["tickets_created"] == 0 and r.json()["tickets_removed"] == 1
    lst = (await client.get("/api/v1/admin/tickets", headers=ha)).json()
    assert [(g["group"], len(g["tickets"])) for g in lst] == [("11-A", 2), ("Yangi-26", 2), (None, 2)]

    hs = await login_as("s1")
    sid = world["session"].id
    me = (await client.get(f"/api/v1/sessions/{sid}", headers=hs)).json()
    assert me["ticket_required"] is True and me["ticket"] is None
    # bilet tanlamasdan rozilik berib bo'lmaydi
    r = await client.post(f"/api/v1/sessions/{sid}/consent", headers=hs, json={"agreed": True})
    assert r.status_code == 409 and r.json()["code"] == "ticket_required"

    tickets = (await client.get(f"/api/v1/sessions/{sid}/tickets", headers=hs)).json()
    assert [(t["number"], t["reserve"]) for t in tickets] == [(1, False), (2, False), (1, True), (2, True)]
    # boshqa guruh bileti — yo'q
    other = next(t for g in lst if g["group"] == "Yangi-26" for t in g["tickets"])
    r = await client.post(f"/api/v1/sessions/{sid}/ticket", headers=hs, json={"ticket_id": other["id"]})
    assert r.status_code == 400

    r = await client.post(f"/api/v1/sessions/{sid}/ticket", headers=hs, json={"ticket_id": tickets[1]["id"]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ticket"]["number"] == 2 and body["show_questions_to_student"] is True
    assert body["ticket"]["questions"][0] == "11-A 2-bilet 1-savol"
    # o'qituvchi savollar ro'yxatida bilet savollari
    ht = await login_as("t1")
    qs = (await client.get(f"/api/v1/sessions/{sid}/questions", headers=ht)).json()
    assert [q["text"] for q in qs] == ["11-A 2-bilet 1-savol", "11-A 2-bilet 2-savol", "11-A 2-bilet 3-savol"]
    # zaxira biletga almashtirish mumkin (suhbat boshlanmagan)
    r = await client.post(f"/api/v1/sessions/{sid}/ticket", headers=hs, json={"ticket_id": tickets[2]["id"]})
    assert r.status_code == 200 and r.json()["ticket"]["reserve"] is True
    qs = (await client.get(f"/api/v1/sessions/{sid}/questions", headers=ht)).json()
    assert len(qs) == 3 and qs[0]["text"].startswith("Zaxira biletlar 1-bilet")
    # endi rozilik o'tadi
    r = await client.post(f"/api/v1/sessions/{sid}/consent", headers=hs, json={"agreed": True})
    assert r.status_code == 200

    # suhbat boshlangach o'quvchi o'zgartira olmaydi, o'qituvchi — oladi
    async with SessionLocal() as db:
        s = await db.get(ExamSession, sid)
        s.status = SessionStatus.in_progress
        await db.commit()
    r = await client.post(f"/api/v1/sessions/{sid}/ticket", headers=hs, json={"ticket_id": tickets[0]["id"]})
    assert r.status_code == 409 and r.json()["code"] == "ticket_locked"
    r = await client.post(f"/api/v1/sessions/{sid}/ticket", headers=ht, json={"ticket_id": tickets[0]["id"]})
    assert r.status_code == 200 and r.json()["ticket"]["number"] == 1
    # suhbatga bog'langan bilet qayta importda o'chirilmaydi
    r = await _import(client, ha, make_docx([("11-A", 0), ("Zaxira biletlar", 1)]))
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_no_tickets_no_requirement(client, world, login_as):
    hs = await login_as("s1")
    me = (await client.get(f"/api/v1/sessions/{world['session'].id}", headers=hs)).json()
    assert me["ticket_required"] is False
    r = await client.post(f"/api/v1/sessions/{world['session'].id}/consent", headers=hs, json={"agreed": True})
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_import_requires_admin(client, world, login_as):
    r = await _import(client, await login_as("t1"), make_docx([("11-A", 1)]))
    assert r.status_code == 403
    r = await _import(client, await login_as("admin"), b"junk")
    assert r.status_code == 400 and r.json()["code"] == "bad_docx"
