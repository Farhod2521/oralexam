from fastapi import Request
from fastapi.responses import JSONResponse


class AppError(Exception):
    def __init__(self, status: int, code: str, message: str, extra: dict | None = None):
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra or {}


def not_found(what: str = "Obyekt") -> AppError:
    return AppError(404, "not_found", f"{what} topilmadi")


def forbidden(message: str = "Bu amal uchun ruxsat yo'q") -> AppError:
    return AppError(403, "forbidden", message)


def bad_request(message: str, code: str = "bad_request") -> AppError:
    return AppError(400, code, message)


def conflict(message: str, code: str = "conflict") -> AppError:
    return AppError(409, code, message)


async def app_error_handler(_: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={"detail": exc.message, "code": exc.code, **exc.extra},
    )
