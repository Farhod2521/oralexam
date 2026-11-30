import logging

from arq import create_pool
from arq.connections import ArqRedis, RedisSettings

from app.config import settings

log = logging.getLogger(__name__)
_pool: ArqRedis | None = None


def redis_settings() -> RedisSettings:
    return RedisSettings.from_dsn(settings.redis_url)


async def enqueue(func: str, *args, defer_s: int = 0) -> None:
    global _pool
    try:
        if _pool is None:
            _pool = await create_pool(redis_settings())
        await _pool.enqueue_job(func, *args, _defer_by=defer_s or None)
    except Exception as e:  # noqa: BLE001
        log.error("Navbatga qo'shib bo'lmadi (%s): %s", func, e)
