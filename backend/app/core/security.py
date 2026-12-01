import secrets
import uuid
from datetime import datetime, timedelta

import bcrypt
import jwt

from app.config import settings
from app.utils import utcnow

ALGO = "HS256"
_PW_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=10)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def generate_password(length: int = 8) -> str:
    return "".join(secrets.choice(_PW_ALPHABET) for _ in range(length))


def generate_student_password() -> str:
    """O'quvchilar uchun oddiy 6 xonali raqamli parol (0 bilan boshlanmaydi)."""
    return str(secrets.randbelow(900000) + 100000)


def password_for(role) -> str:
    return generate_student_password() if getattr(role, "value", role) == "student" else generate_password()


def create_access_token(user_id: uuid.UUID, role: str, must_change: bool) -> str:
    now = utcnow()
    payload = {
        "sub": str(user_id),
        "role": role,
        "mcp": must_change,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.access_token_ttl_min)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGO)


def create_refresh_token(user_id: uuid.UUID, jti: uuid.UUID, expires_at: datetime) -> str:
    payload = {
        "sub": str(user_id),
        "jti": str(jti),
        "type": "refresh",
        "exp": int(expires_at.timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGO)


def decode_token(token: str, expected_type: str) -> dict | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[ALGO])
    except jwt.PyJWTError:
        return None
    if payload.get("type") != expected_type:
        return None
    return payload
