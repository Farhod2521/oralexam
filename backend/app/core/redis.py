from redis.asyncio import Redis

from app.config import settings

_redis: Redis | None = None


def get_redis() -> Redis:
    global _redis
    if _redis is None:
        _redis = Redis.from_url(settings.redis_url, decode_responses=True)
    return _redis


def set_redis(client: Redis) -> None:
    """Testlar uchun (fakeredis)."""
    global _redis
    _redis = client
