"""Bitta o'quvchi — bitta qurilma.

Token so'ralganda brauzer `device_id` yuboradi (localStorage'da saqlanadi).
Agar o'quvchi xonada allaqachon bo'lsa va device_id boshqa bo'lsa — ikkinchi ulanish bloklanadi.
"""

import uuid

from app.core.redis import get_redis

TTL_S = 6 * 3600


def _key(session_id: uuid.UUID, user_id: uuid.UUID) -> str:
    return f"presence:{session_id}:{user_id}"


async def get_device(session_id: uuid.UUID, user_id: uuid.UUID) -> str | None:
    return await get_redis().get(_key(session_id, user_id))


async def set_device(session_id: uuid.UUID, user_id: uuid.UUID, device_id: str) -> None:
    await get_redis().set(_key(session_id, user_id), device_id, ex=TTL_S)


async def clear_device(session_id: uuid.UUID, user_id: uuid.UUID) -> None:
    await get_redis().delete(_key(session_id, user_id))
