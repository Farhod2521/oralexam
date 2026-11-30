import io
import logging
from datetime import timedelta

from minio import Minio
from minio.deleteobjects import DeleteObject

from app.config import settings

log = logging.getLogger(__name__)

_internal: Minio | None = None
_public: Minio | None = None


def internal() -> Minio:
    global _internal
    if _internal is None:
        _internal = Minio(
            settings.s3_endpoint,
            access_key=settings.s3_access_key,
            secret_key=settings.s3_secret_key,
            secure=settings.s3_secure,
            region=settings.s3_region,
        )
    return _internal


def public() -> Minio:
    """Presigned URL'lar brauzer ko'radigan manzil bilan imzolanishi kerak."""
    global _public
    if _public is None:
        _public = Minio(
            settings.s3_public_endpoint,
            access_key=settings.s3_access_key,
            secret_key=settings.s3_secret_key,
            secure=settings.s3_public_secure,
            region=settings.s3_region,  # region berilgani uchun tarmoqqa so'rov ketmaydi
        )
    return _public


def ensure_bucket() -> None:
    c = internal()
    if not c.bucket_exists(settings.s3_bucket):
        c.make_bucket(settings.s3_bucket, location=settings.s3_region)
        log.info("Bucket yaratildi: %s", settings.s3_bucket)


def put_bytes(key: str, data: bytes, content_type: str) -> None:
    internal().put_object(settings.s3_bucket, key, io.BytesIO(data), len(data), content_type=content_type)


def presigned_get(key: str, download_name: str | None = None, ttl_min: int | None = None) -> str:
    headers = None
    if download_name:
        headers = {"response-content-disposition": f'attachment; filename="{download_name}"'}
    return public().presigned_get_object(
        settings.s3_bucket,
        key,
        expires=timedelta(minutes=ttl_min or settings.presigned_ttl_min),
        response_headers=headers,
    )


def stat_size(key: str) -> int | None:
    try:
        return internal().stat_object(settings.s3_bucket, key).size
    except Exception:  # noqa: BLE001
        return None


def remove_prefix(prefix: str) -> int:
    c = internal()
    objs = [DeleteObject(o.object_name) for o in c.list_objects(settings.s3_bucket, prefix=prefix, recursive=True)]
    if not objs:
        return 0
    errors = list(c.remove_objects(settings.s3_bucket, objs))
    for e in errors:
        log.warning("O'chirishda xato: %s", e)
    return len(objs) - len(errors)
