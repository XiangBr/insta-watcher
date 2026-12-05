"""Scheduled posts: uploads, the calendar and the actions on each post. Publishing itself is
the publisher loop's job (app.publisher)."""

import asyncio
from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api_models import (
    CalendarOut,
    MediaOut,
    PostIn,
    PostPatch,
    PublishedOut,
    PublishNowIn,
    ScheduledPostOut,
    VerifyOut,
)
from app.db import utcnow
from app.errors import ApiError
from app.media import JPEG, MediaError, check_jpeg, media_path, new_token, write_media
from app.meta.errors import MetaError
from app.meta.limits import IMAGE_MAX_BYTES
from app.models import InsightMedia, MediaAsset, PostKind, PostStatus, ScheduledPost
from app.publisher import (
    EDITABLE,
    PostError,
    attach_media,
    check_caption,
    check_media_count,
    post_media,
    reset_for_publishing,
    verify_unconfirmed,
)
from app.routers.admin import MetaDep, require_admin
from app.routers.public import BodyTooLarge, SessionFactoryDep, SettingsDep, _read_limited

router = APIRouter(prefix="/api/v1/schedule", dependencies=[Depends(require_admin)])

# A post may be scheduled a little in the past (the form was open a while): it goes out now.
PAST_TOLERANCE = timedelta(minutes=5)
MAX_RANGE = timedelta(days=62)


def _wake(request: Request) -> None:
    event: asyncio.Event | None = getattr(request.app.state, "publisher_wake", None)
    if event is not None:
        event.set()


def _aware(value: datetime, name: str) -> datetime:
    if value.tzinfo is None:
        raise ApiError(422, f"{name} needs a timezone (e.g. 2026-12-10T12:00:00-03:00)")
    return value


def _future(value: datetime) -> datetime:
    value = _aware(value, "scheduled_at")
    if value < utcnow() - PAST_TOLERANCE:
        raise ApiError(422, "scheduled_at is in the past: use 'publish now' instead")
    return value


async def _post_out(session: AsyncSession, post: ScheduledPost) -> ScheduledPostOut:
    media = await post_media(session, post.id)
    return ScheduledPostOut(
        id=post.id,
        kind=post.kind,
        caption=post.caption,
        scheduled_at=post.scheduled_at,
        status=post.status,
        error=post.error,
        attempts=post.attempts,
        permalink=post.permalink,
        published_at=post.published_at,
        media=[
            MediaOut(id=m.id, width=m.width, height=m.height, size_bytes=m.size_bytes)
            for m in media
        ],
        editable=post.status in EDITABLE,
    )


async def _get_post(session: AsyncSession, post_id: int) -> ScheduledPost:
    post = await session.get(ScheduledPost, post_id)
    if post is None:
        raise ApiError(404, "post not found")
    return post


# ---- media -------------------------------------------------------------------------------


@router.post("/media", status_code=201)
async def upload_media(
    request: Request, settings: SettingsDep, session_factory: SessionFactoryDep
) -> MediaOut:
    """The raw JPEG as the body (Content-Type: image/jpeg). The dashboard converts first."""
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type != JPEG:
        raise ApiError(415, "send the image as image/jpeg")
    try:
        raw = await _read_limited(request, IMAGE_MAX_BYTES)
        image = check_jpeg(raw)
    except BodyTooLarge:
        raise ApiError(413, "image larger than 8 MB") from None
    except MediaError as exc:
        raise ApiError(422, str(exc)) from None
    token = new_token()
    await asyncio.to_thread(write_media, settings, token, image.data)
    async with session_factory() as session, session.begin():
        asset = MediaAsset(
            public_token=token,
            content_type=JPEG,
            size_bytes=len(image.data),
            width=image.width,
            height=image.height,
        )
        session.add(asset)
        await session.flush()
        return MediaOut(
            id=asset.id, width=asset.width, height=asset.height, size_bytes=asset.size_bytes
        )


@router.get("/media/{media_id}/file", response_class=Response)
async def media_file(
    media_id: int, settings: SettingsDep, session_factory: SessionFactoryDep
) -> Response:
    async with session_factory() as session:
        asset = await session.get(MediaAsset, media_id)
    if asset is None:
        raise ApiError(404, "media not found")
    path = media_path(settings, asset.public_token)
    try:
        data = await asyncio.to_thread(path.read_bytes)
    except FileNotFoundError:
        raise ApiError(404, "media file is gone") from None
    return Response(data, media_type=JPEG, headers={"Cache-Control": "private, max-age=3600"})


# ---- calendar ----------------------------------------------------------------------------


@router.get("/posts")
async def calendar(
    settings: SettingsDep,
    session_factory: SessionFactoryDep,
    start: Annotated[datetime, Query()],
    end: Annotated[datetime, Query()],
) -> CalendarOut:
    start, end = _aware(start, "start"), _aware(end, "end")
    if end <= start or end - start > MAX_RANGE:
        raise ApiError(422, "end must come after start, at most 62 days later")
    async with session_factory() as session:
        posts = list(
            await session.scalars(
                select(ScheduledPost)
                .where(
                    or_(
                        and_(ScheduledPost.scheduled_at >= start, ScheduledPost.scheduled_at < end),
                        and_(ScheduledPost.published_at >= start, ScheduledPost.published_at < end),
                    )
                )
                .order_by(ScheduledPost.scheduled_at, ScheduledPost.id)
            )
        )
        ours = {p.ig_media_id for p in posts if p.ig_media_id}
        published = await session.scalars(
            select(InsightMedia)
            .where(InsightMedia.posted_at >= start, InsightMedia.posted_at < end)
            .order_by(InsightMedia.posted_at)
        )
        return CalendarOut(
            posts=[await _post_out(session, p) for p in posts],
            published=[
                PublishedOut(
                    media_id=m.media_id,
                    posted_at=m.posted_at,
                    media_type=m.media_type,
                    caption=m.caption,
                    permalink=m.permalink,
                    thumbnail_url=m.thumbnail_url or m.media_url,
                )
                for m in published
                if m.media_id not in ours
            ],
            can_publish=settings.public_url is not None,
        )


@router.post("/posts", status_code=201)
async def create_post(
    body: PostIn, request: Request, session_factory: SessionFactoryDep
) -> ScheduledPostOut:
    kind = PostKind(body.kind)
    try:
        caption = check_caption(body.caption)
        check_media_count(kind, len(body.media_ids))
    except PostError as exc:
        raise ApiError(422, str(exc)) from None
    scheduled_at = _future(body.scheduled_at)
    async with session_factory() as session, session.begin():
        post = ScheduledPost(kind=kind, caption=caption, scheduled_at=scheduled_at)
        session.add(post)
        await session.flush()
        try:
            await attach_media(session, post, body.media_ids)
        except PostError as exc:
            raise ApiError(422, str(exc)) from None
        await session.flush()
        out = await _post_out(session, post)
    _wake(request)
    return out


@router.patch("/posts/{post_id}")
async def update_post(
    post_id: int, body: PostPatch, request: Request, session_factory: SessionFactoryDep
) -> ScheduledPostOut:
    async with session_factory() as session, session.begin():
        post = await _get_post(session, post_id)
        if post.status not in EDITABLE:
            raise ApiError(409, f"a {post.status.lower()} post cannot be edited")
        kind = PostKind(body.kind) if body.kind else PostKind(post.kind)
        try:
            if body.caption is not None:
                post.caption = check_caption(body.caption)
            if body.media_ids is not None:
                check_media_count(kind, len(body.media_ids))
                await attach_media(session, post, body.media_ids)
            else:
                check_media_count(kind, len(await post_media(session, post.id)))
        except PostError as exc:
            raise ApiError(422, str(exc)) from None
        post.kind = kind
        if body.scheduled_at is not None:
            post.scheduled_at = _future(body.scheduled_at)
        elif post.status == PostStatus.MISSED or post.scheduled_at < utcnow() - PAST_TOLERANCE:
            raise ApiError(422, "choose a new date: the old one has passed")
        reset_for_publishing(post)
        await session.flush()
        out = await _post_out(session, post)
    _wake(request)
    return out


@router.delete("/posts/{post_id}", status_code=204)
async def delete_post(
    post_id: int, settings: SettingsDep, session_factory: SessionFactoryDep
) -> Response:
    """Removes the post from the calendar. A published post stays on Instagram: the API
    cannot delete it."""
    async with session_factory() as session, session.begin():
        post = await _get_post(session, post_id)
        if post.status == PostStatus.PUBLISHING:
            raise ApiError(409, "the post is being published right now")
        for asset in await post_media(session, post.id):
            asset.post_id = None  # orphan: the file is removed by maintenance
            asset.public_until = None
        await session.delete(post)
    return Response(status_code=204)


@router.post("/posts/{post_id}/publish-now")
async def publish_now(
    post_id: int, body: PublishNowIn, request: Request, session_factory: SessionFactoryDep
) -> ScheduledPostOut:
    async with session_factory() as session, session.begin():
        post = await _get_post(session, post_id)
        if post.status == PostStatus.UNCONFIRMED and not body.accept_duplicate_risk:
            raise ApiError(409, "the post may already be on the profile: check it first")
        if post.status not in {*EDITABLE, PostStatus.UNCONFIRMED}:
            raise ApiError(409, f"a {post.status.lower()} post cannot be published again")
        reset_for_publishing(post)
        post.scheduled_at = utcnow()
        await session.flush()
        out = await _post_out(session, post)
    _wake(request)
    return out


@router.post("/posts/{post_id}/verify")
async def verify_post(
    post_id: int, settings: SettingsDep, session_factory: SessionFactoryDep, meta: MetaDep
) -> VerifyOut:
    """For an UNCONFIRMED post: look for it on the profile."""
    try:
        found = await verify_unconfirmed(session_factory, settings, meta, post_id)
    except PostError as exc:
        raise ApiError(409, str(exc)) from None
    except MetaError as exc:
        raise ApiError(502, f"could not read the profile: {exc}") from None
    async with session_factory() as session:
        post = await _get_post(session, post_id)
        return VerifyOut(found=found, post=await _post_out(session, post))
