from app.config import settings
from app.core.errors import AppError
from app.core.redis import get_redis


async def check_login_rate(ip: str, login_key: str) -> None:
    r = get_redis()
    keys = [f"rl:login:ip:{ip}", f"rl:login:user:{login_key.lower()}"]
    limits = [settings.login_rate_limit * 3, settings.login_rate_limit]
    for key, limit in zip(keys, limits):
        count = await r.incr(key)
        if count == 1:
            await r.expire(key, settings.login_rate_window_s)
        if count > limit:
            ttl = await r.ttl(key)
            raise AppError(
                429,
                "rate_limited",
                f"Juda ko'p urinish. {max(ttl, 1)} soniyadan keyin qayta urinib ko'ring.",
            )


async def reset_login_rate(login_key: str) -> None:
    await get_redis().delete(f"rl:login:user:{login_key.lower()}")
