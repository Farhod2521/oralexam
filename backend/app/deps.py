import uuid

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.security import decode_token
from app.db import get_db
from app.models import Role, User

bearer = HTTPBearer(auto_error=False)

DB = Depends(get_db)


async def current_user_any(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Parolni almashtirish talab qilinsa ham ruxsat beradi (faqat /auth/* uchun)."""
    if not creds:
        raise AppError(401, "unauthorized", "Tizimga kiring")
    payload = decode_token(creds.credentials, "access")
    if not payload:
        raise AppError(401, "token_invalid", "Sessiya muddati tugagan, qayta kiring")
    user = await db.get(User, uuid.UUID(payload["sub"]))
    if not user or not user.is_active:
        raise AppError(401, "user_inactive", "Akkaunt bloklangan yoki mavjud emas")
    return user


async def get_current_user(user: User = Depends(current_user_any)) -> User:
    if user.must_change_password:
        raise AppError(403, "password_change_required", "Avval parolingizni o'zgartiring")
    return user


def require_roles(*roles: Role):
    async def dep(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise AppError(403, "forbidden", "Bu bo'lim uchun ruxsat yo'q")
        return user

    return dep


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


require_admin = require_roles(Role.admin)
require_teacher = require_roles(Role.teacher, Role.admin)
require_student = require_roles(Role.student)
