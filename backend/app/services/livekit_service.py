"""LiveKit bilan ishlash: token, ishtirokchilar, Egress (yozib olish)."""

import json
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import timedelta

from livekit import api

from app.config import settings
from app.models import ExamSession, RecordingKind, User

log = logging.getLogger(__name__)


def student_identity(user_id: uuid.UUID) -> str:
    return f"student-{user_id}"


def teacher_identity(user_id: uuid.UUID) -> str:
    return f"teacher-{user_id}"


def observer_identity(user_id: uuid.UUID) -> str:
    return f"observer-{user_id}"


def precheck_room(session_id: uuid.UUID, user_id: uuid.UUID) -> str:
    return f"precheck-{session_id}-{str(user_id)[:8]}"


def make_token(
    identity: str,
    name: str,
    room: str,
    *,
    can_publish: bool = True,
    can_subscribe: bool = True,
    publish_sources: list[str] | None = None,
    hidden: bool = False,
    metadata: dict | None = None,
    ttl_min: int | None = None,
) -> str:
    grants = api.VideoGrants(
        room_join=True,
        room=room,
        can_publish=can_publish,
        can_subscribe=can_subscribe,
        can_publish_data=True,
        hidden=hidden,
        room_admin=False,
        room_record=False,
        can_update_own_metadata=False,
    )
    if publish_sources is not None:
        grants.can_publish_sources = publish_sources
    return (
        api.AccessToken(settings.livekit_api_key, settings.livekit_api_secret)
        .with_identity(identity)
        .with_name(name)
        .with_metadata(json.dumps(metadata or {}))
        .with_ttl(timedelta(minutes=ttl_min or settings.livekit_token_ttl_min))
        .with_grants(grants)
        .to_jwt()
    )


def token_for(session: ExamSession, user: User) -> str:
    if user.id == session.student_id:
        return make_token(
            student_identity(user.id),
            user.full_name,
            session.room_name,
            publish_sources=["camera", "microphone"],
            metadata={"role": "student", "session_id": str(session.id)},
        )
    if user.id == session.teacher_id:
        return make_token(
            teacher_identity(user.id),
            user.full_name,
            session.room_name,
            publish_sources=["camera", "microphone"],
            metadata={"role": "teacher", "session_id": str(session.id)},
        )
    # admin — yashirin kuzatuvchi
    return make_token(
        observer_identity(user.id),
        user.full_name,
        session.room_name,
        can_publish=False,
        hidden=True,
        metadata={"role": "observer", "session_id": str(session.id)},
    )


@asynccontextmanager
async def lk_client():
    client = api.LiveKitAPI(settings.livekit_url, settings.livekit_api_key, settings.livekit_api_secret)
    try:
        yield client
    finally:
        await client.aclose()


async def list_participants(room: str) -> list:
    try:
        async with lk_client() as lk:
            res = await lk.room.list_participants(api.ListParticipantsRequest(room=room))
            return list(res.participants)
    except Exception as e:  # noqa: BLE001 — xona hali yo'q bo'lishi mumkin
        log.debug("list_participants(%s): %s", room, e)
        return []


async def remove_participant(room: str, identity: str) -> None:
    try:
        async with lk_client() as lk:
            await lk.room.remove_participant(api.RoomParticipantIdentity(room=room, identity=identity))
    except Exception as e:  # noqa: BLE001
        log.warning("remove_participant: %s", e)


def _s3() -> api.S3Upload:
    return api.S3Upload(
        access_key=settings.s3_access_key,
        secret=settings.s3_secret_key,
        region=settings.s3_region,
        endpoint=settings.egress_s3_endpoint,
        bucket=settings.s3_bucket,
        force_path_style=True,
    )


def _encoding(q: dict) -> api.EncodingOptions:
    return api.EncodingOptions(
        width=int(q["width"]),
        height=int(q["height"]),
        framerate=int(q["fps"]),
        video_bitrate=int(q["video_bitrate_kbps"]),
        audio_bitrate=int(q["audio_bitrate_kbps"]),
    )


def recording_key(session_id: uuid.UUID, kind: RecordingKind, part: int) -> str:
    suffix = "" if part <= 1 else f".part{part}"
    return f"sessions/{session_id}/{kind.value}{suffix}.mp4"


async def find_student_tracks(room: str, student_id: uuid.UUID) -> tuple[str | None, str | None]:
    """(video_track_sid, audio_track_sid) — o'quvchining kamera va mikrofoni."""
    ident = student_identity(student_id)
    video = audio = None
    for p in await list_participants(room):
        if p.identity != ident:
            continue
        for t in p.tracks:
            if t.source == api.TrackSource.CAMERA:
                video = t.sid
            elif t.source == api.TrackSource.MICROPHONE:
                audio = t.sid
    return video, audio


async def start_composite(room: str, key: str, quality: dict) -> str:
    async with lk_client() as lk:
        info = await lk.egress.start_room_composite_egress(
            api.RoomCompositeEgressRequest(
                room_name=room,
                layout="grid",
                advanced=_encoding(quality),
                file_outputs=[api.EncodedFileOutput(file_type=api.EncodedFileType.MP4, filepath=key, s3=_s3())],
            )
        )
        return info.egress_id


async def start_student_cam(room: str, key: str, quality: dict, video_sid: str, audio_sid: str | None) -> str:
    async with lk_client() as lk:
        req = api.TrackCompositeEgressRequest(
            room_name=room,
            video_track_id=video_sid,
            advanced=_encoding(quality),
            file_outputs=[api.EncodedFileOutput(file_type=api.EncodedFileType.MP4, filepath=key, s3=_s3())],
        )
        if audio_sid:
            req.audio_track_id = audio_sid
        info = await lk.egress.start_track_composite_egress(req)
        return info.egress_id


async def stop_egress(egress_id: str) -> None:
    try:
        async with lk_client() as lk:
            await lk.egress.stop_egress(api.StopEgressRequest(egress_id=egress_id))
    except Exception as e:  # noqa: BLE001 — allaqachon tugagan bo'lishi mumkin
        log.info("stop_egress(%s): %s", egress_id, e)


def webhook_receiver() -> api.WebhookReceiver:
    return api.WebhookReceiver(api.TokenVerifier(settings.livekit_api_key, settings.livekit_api_secret))
