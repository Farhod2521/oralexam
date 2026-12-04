"""O'quvchi savollari (yordam): savol yuborish va javoblarni ko'rish."""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.redis import get_redis
from app.db import get_db
from app.deps import require_student
from app.models import SupportQuestion, User
from app.services import support
from app.services.audit import audit

router = APIRouter(tags=["support"])

RATE_LIMIT, RATE_WINDOW = 10, 3600  # soatiga 10 ta savol
LIST_LIMIT = 50


class SupportIn(BaseModel):
    text: str = Field(min_length=3, max_length=2000)


def _out(q: SupportQuestion) -> dict:
    return {"id": q.id, "text": q.text, "answer": q.answer, "answered_at": q.answered_at,
            "answer_seen": q.answer_seen, "created_at": q.created_at}


@router.get("/student/support")
async def my_questions(user: User = Depends(require_student), db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(
        select(SupportQuestion).where(SupportQuestion.student_id == user.id)
        .order_by(SupportQuestion.created_at.desc()).limit(LIST_LIMIT)
    )).scalars().all()
    unread = sum(1 for q in rows if q.answer and not q.answer_seen)
    return {"enabled": support.enabled(), "unread": unread, "items": [_out(q) for q in rows]}


@router.post("/student/support")
async def ask(body: SupportIn, user: User = Depends(require_student), db: AsyncSession = Depends(get_db)):
    if not support.enabled():
        raise AppError(503, "support_disabled", "Savol yuborish hozircha o'chirilgan")
    text = body.text.strip()
    if len(text) < 3:
        raise AppError(422, "validation", "Savol juda qisqa")
    r = get_redis()
    key = f"rl:support:{user.id}"
    n = await r.incr(key)
    if n == 1:
        await r.expire(key, RATE_WINDOW)
    if n > RATE_LIMIT:
        raise AppError(429, "rate_limited", "Juda ko'p savol yuborildi. Birozdan keyin urinib ko'ring.")
    q = SupportQuestion(student_id=user.id, text=text)
    db.add(q)
    await db.flush()
    await audit(db, "support_question", actor_id=user.id, entity_type="support_question", entity_id=str(q.id))
    await db.commit()
    await db.refresh(q)
    if not await support.notify_admins(q, user):
        await db.delete(q)  # hech kimga yetmadi — takror yuborilganda dublikat bo'lmasin
        await db.commit()
        raise AppError(502, "support_send_failed", "Savol yuborilmadi. Birozdan keyin qayta urinib ko'ring.")
    return _out(q)


@router.post("/student/support/seen")
async def mark_seen(user: User = Depends(require_student), db: AsyncSession = Depends(get_db)):
    await db.execute(
        update(SupportQuestion)
        .where(SupportQuestion.student_id == user.id, SupportQuestion.answer.is_not(None),
               SupportQuestion.answer_seen.is_(False))
        .values(answer_seen=True)
    )
    await db.commit()
    return {"ok": True}
