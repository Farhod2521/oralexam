from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "OnlineExam"
    environment: str = "development"

    database_url: str = "postgresql+asyncpg://oralexam:oralexam@postgres:5432/oralexam"
    redis_url: str = "redis://redis:6379/0"

    jwt_secret: str = "change-me-please-change-me-please-123"
    access_token_ttl_min: int = 15
    refresh_token_ttl_days: int = 7
    cookie_secure: bool = False

    # LiveKit
    livekit_url: str = "http://livekit:7880"          # backend -> LiveKit API
    livekit_public_url: str = "ws://localhost:7880"   # brauzer -> LiveKit
    livekit_api_key: str = "devkey"
    livekit_api_secret: str = "devsecret-devsecret-devsecret-0123"
    livekit_token_ttl_min: int = 10

    # S3 / MinIO
    s3_endpoint: str = "minio:9000"
    s3_secure: bool = False
    s3_public_endpoint: str = "localhost:9000"
    s3_public_secure: bool = False
    s3_access_key: str = "oralexam"
    s3_secret_key: str = "oralexam-secret"
    s3_bucket: str = "oralexam"
    s3_region: str = "us-east-1"
    # Egress konteyneri MinIO'ni qaysi manzil orqali ko'radi
    egress_s3_endpoint: str = "http://minio:9000"

    join_early_minutes: int = 10
    presigned_ttl_min: int = 60
    login_rate_limit: int = 10
    login_rate_window_s: int = 300

    seed_admin_username: str = "admin"
    seed_admin_phone: str = "+998900000000"
    seed_admin_password: str = "admin123"
    # false — faqat admin yaratiladi (production). true — namunaviy o'qituvchi/o'quvchi/seanslar ham (dev).
    seed_demo: bool = True

    cors_origins: str = "http://localhost:3000"

    # Telegram: topshirilgan imtihon videosi shu chatlarga yuboriladi (bo'sh bo'lsa — o'chiq)
    telegram_bot_token: str = ""
    telegram_chat_ids: str = ""  # vergul bilan: 1858379541,123456789
    # Bot webhook'i shu manzilga o'rnatiladi: <public_api_url>/api/v1/telegram/webhook
    public_api_url: str = ""
    # O'quvchilar savollari shu Telegram chat(lar)ga keladi (vergul bilan); javob — xabarga reply
    admin_support: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
