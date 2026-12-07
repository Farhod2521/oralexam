import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import admin, admin_retake, auth, student, support, teacher, webhooks
from app.api import telegram_bot as telegram_bot_api
from app.config import settings
from app.core.errors import AppError, app_error_handler
from app.services import storage

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("oralexam")


@asynccontextmanager
async def lifespan(_: FastAPI):
    for attempt in range(15):  # MinIO hali ishga tushayotgan bo'lishi mumkin
        try:
            storage.ensure_bucket()
            break
        except Exception as e:  # noqa: BLE001
            log.warning("MinIO bucket tekshirilmadi (%s): %s", attempt + 1, e)
            await asyncio.sleep(2)
    try:
        from app.services import telegram_bot

        await telegram_bot.set_webhook()
    except Exception as e:  # noqa: BLE001
        log.warning("Telegram webhook o'rnatilmadi: %s", e)
    yield


app = FastAPI(title="OnlineExam API", version="1.0.0", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_exception_handler(AppError, app_error_handler)


@app.exception_handler(RequestValidationError)
async def validation_handler(_, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else {}
    loc = ".".join(str(x) for x in first.get("loc", []) if x != "body")
    return JSONResponse(
        status_code=422,
        content={"detail": f"Ma'lumot noto'g'ri: {loc} — {first.get('msg', '')}", "code": "validation", "errors": exc.errors()},
    )


@app.get("/api/health")
async def health():
    return {"ok": True}


for r in (auth.router, student.router, support.router, teacher.router, admin.router, admin_retake.router,
          webhooks.router, telegram_bot_api.router):
    app.include_router(r, prefix="/api/v1")
