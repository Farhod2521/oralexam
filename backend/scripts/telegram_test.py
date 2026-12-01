"""Telegram sozlamasini tekshirish va suhbat videosini qo'lda (qayta) yuborish.

    # barcha TELEGRAM_CHAT_IDS ga sinov xabari
    docker compose -f docker-compose.prod.yml exec backend python -m scripts.telegram_test

    # bitta suhbat videosini (qayta) yuborish
    docker compose -f docker-compose.prod.yml exec backend python -m scripts.telegram_test --session <suhbat-id>

    # oxirgi N ta topshirilgan suhbatni yuborish (avval yuborilganlari o'tkaziladi)
    docker compose -f docker-compose.prod.yml exec backend python -m scripts.telegram_test --last 5
"""

import argparse
import asyncio

from sqlalchemy import select

from app.db import SessionLocal
from app.models import ExamSession, SessionStatus
from app.services import telegram


async def main(a: argparse.Namespace) -> None:
    if not telegram.enabled():
        raise SystemExit("TELEGRAM_BOT_TOKEN va TELEGRAM_CHAT_IDS .env da berilmagan")
    print("Chatlar:", ", ".join(telegram.chat_ids()))
    if a.session:
        print(await telegram.send_session(a.session, force=True))
        return
    if a.last:
        async with SessionLocal() as db:
            ids = (await db.execute(
                select(ExamSession.id).where(ExamSession.status.in_([SessionStatus.finished, SessionStatus.graded]),
                                             ExamSession.review_ready.is_(True))
                .order_by(ExamSession.ended_at.desc()).limit(a.last)
            )).scalars().all()
        for sid in ids:
            print(sid, await telegram.send_session(str(sid)))
        return
    n = await telegram.broadcast_text("✅ <b>OnlineExam</b> bot ulandi.\n🎬 Topshirilgan imtihon videolari shu yerga keladi.")
    print(f"Yuborildi: {n}/{len(telegram.chat_ids())}. Kelmagan odam botga /start bosishi kerak.")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--session", help="suhbat id")
    p.add_argument("--last", type=int, help="oxirgi N ta topshirilgan suhbat")
    asyncio.run(main(p.parse_args()))
