"""Scheduled posts: uploads, the calendar rules and the publisher's safety rules."""

import json
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
import respx
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.db import utcnow
from app.media import MediaError, check_jpeg, media_path
from app.meta.client import GRAPH_HOST, MetaClient
from app.models import Account, MediaAsset, PostStatus, ScheduledPost
from app.publisher import Publisher, mark_missed, prune_media, recover_stale
from app.tokens import TokenCipher
from tests.conftest import strong_secrets

TOKEN = "IGAAplaintexttoken" + "y" * 40
BASE = f"{GRAPH_HOST}/v25.0"
PUBLIC = "https://insta.exemplo.com"


def fake_jpeg(width: int = 1080, height: int = 1350, *, exif: bool = True) -> bytes:
    """A JPEG with the markers the checker reads. Pixels are not decoded, so they are noise."""

    def seg(marker: int, payload: bytes) -> bytes:
        return bytes((0xFF, marker)) + (len(payload) + 2).to_bytes(2, "big") + payload

    parts = [b"\xff\xd8", seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")]
    if exif:
        parts.append(seg(0xE1, b"Exif\x00\x00GPS-LATITUDE-SECRET"))
    parts.append(seg(0xDB, b"\x00" + bytes(64)))
    sof = b"\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x01\x01\x11\x00"
    parts.append(seg(0xC0, sof))
    parts.append(seg(0xDA, b"\x01\x01\x00\x00\x3f\x00"))
    parts.append(b"\x12\x34\xff\x00\x56" * 20 + b"\xff\xd9")
    return b"".join(parts)


@pytest.fixture
def settings(database_url: str, tmp_path: Path) -> Settings:
    return Settings(  # type: ignore[call-arg]
        _env_file=None,
        database_url=database_url,
        media_dir=str(tmp_path / "media"),
        public_url=PUBLIC,
        **strong_secrets(),
    )


@pytest.fixture
async def api(app: FastAPI, settings: Settings) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    headers = {"authorization": f"Bearer {settings.api_admin_token.get_secret_value()}"}
    async with httpx.AsyncClient(transport=transport, base_url="http://t", headers=headers) as c:
        yield c


@pytest.fixture
def sf(app: FastAPI) -> async_sessionmaker[AsyncSession]:
    factory: async_sessionmaker[AsyncSession] = app.state.session_factory
    return factory


@pytest.fixture
def publisher(app: FastAPI, settings: Settings, sf: async_sessionmaker[AsyncSession]) -> Publisher:
    meta: MetaClient = app.state.meta
    return Publisher(sf, settings, meta)


@pytest.fixture(autouse=True)
def fast_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.publisher.STATUS_POLL_SECONDS", 0)


async def add_account(sf: async_sessionmaker[AsyncSession], settings: Settings) -> None:
    blob = TokenCipher(settings.encryption_key.get_secret_value()).encrypt(TOKEN)
    async with sf() as session, session.begin():
        session.add(
            Account(
                id=1,
                ig_user_id="17841400000000001",
                username="dono",
                token_encrypted=blob,
                token_set_at=utcnow(),
            )
        )


async def upload(api: httpx.AsyncClient, data: bytes | None = None) -> int:
    response = await api.post(
        "/api/v1/schedule/media",
        content=data or fake_jpeg(),
        headers={"content-type": "image/jpeg"},
    )
    assert response.status_code == 201, response.text
    return int(response.json()["id"])


async def schedule(
    api: httpx.AsyncClient, kind: str = "IMAGE", n: int = 1, at: timedelta = timedelta(hours=2)
) -> dict[str, object]:
    ids = [await upload(api) for _ in range(n)]
    response = await api.post(
        "/api/v1/schedule/posts",
        json={
            "kind": kind,
            "caption": "Novo post #liga",
            "scheduled_at": (utcnow() + at).isoformat(),
            "media_ids": ids,
        },
    )
    assert response.status_code == 201, response.text
    body: dict[str, object] = response.json()
    return body


async def make_due(sf: async_sessionmaker[AsyncSession], post_id: int) -> None:
    async with sf() as session, session.begin():
        post = await session.get(ScheduledPost, post_id)
        assert post is not None
        post.scheduled_at = utcnow() - timedelta(seconds=5)


def mock_publish(*, publish: httpx.Response | None = None) -> dict[str, respx.Route]:
    counter = {"n": 0}

    def container(request: httpx.Request) -> httpx.Response:
        counter["n"] += 1
        return httpx.Response(200, json={"id": f"c{counter['n']}"})

    return {
        "limit": respx.get(f"{BASE}/me/content_publishing_limit").mock(
            return_value=httpx.Response(
                200, json={"data": [{"quota_usage": 3, "config": {"quota_total": 100}}]}
            )
        ),
        "container": respx.post(f"{BASE}/me/media").mock(side_effect=container),
        "status": respx.get(url__regex=rf"{BASE}/c\d+").mock(
            return_value=httpx.Response(200, json={"status_code": "FINISHED", "id": "c"})
        ),
        "publish": respx.post(f"{BASE}/me/media_publish").mock(
            return_value=publish or httpx.Response(200, json={"id": "17900000000000001"})
        ),
        "permalink": respx.get(f"{BASE}/17900000000000001").mock(
            return_value=httpx.Response(200, json={"permalink": "https://instagram.com/p/X/"})
        ),
    }


async def get_post(sf: async_sessionmaker[AsyncSession], post_id: int) -> ScheduledPost:
    async with sf() as session:
        post = await session.get(ScheduledPost, post_id)
    assert post is not None
    return post


# ---- the JPEG check ----------------------------------------------------------------------


def test_jpeg_metadata_is_stripped() -> None:
    image = check_jpeg(fake_jpeg(1080, 1350))
    assert (image.width, image.height) == (1080, 1350)
    assert b"GPS-LATITUDE-SECRET" not in image.data
    assert image.data.startswith(b"\xff\xd8") and image.data.endswith(b"\xff\xd9")


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"\x89PNG\r\n\x1a\n" + bytes(100), "not a JPEG"),
        (fake_jpeg()[:-60], "truncated"),
        (fake_jpeg(1080, 2000), "aspect ratio"),  # taller than 4:5
        (fake_jpeg(2100, 1000), "aspect ratio"),  # wider than 1.91:1
        (fake_jpeg(200, 200), "narrower"),
        (b"\xff\xd8\xff\xd9", "without image data"),
    ],
)
def test_bad_images_are_refused(data: bytes, message: str) -> None:
    with pytest.raises(MediaError, match=message):
        check_jpeg(data)


# ---- uploads and the calendar ------------------------------------------------------------


async def test_upload_stores_a_clean_copy(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession], settings: Settings
) -> None:
    media_id = await upload(api)
    async with sf() as session:
        asset = await session.get(MediaAsset, media_id)
    assert asset is not None
    stored = media_path(settings, asset.public_token).read_bytes()
    assert b"GPS-LATITUDE-SECRET" not in stored
    file = await api.get(f"/api/v1/schedule/media/{media_id}/file")
    assert file.status_code == 200 and file.headers["content-type"] == "image/jpeg"


async def test_upload_needs_a_jpeg(api: httpx.AsyncClient) -> None:
    response = await api.post(
        "/api/v1/schedule/media", content=b"x" * 100, headers={"content-type": "image/png"}
    )
    assert response.status_code == 415
    response = await api.post(
        "/api/v1/schedule/media", content=b"x" * 100, headers={"content-type": "image/jpeg"}
    )
    assert response.status_code == 422


async def test_media_is_not_public_outside_publishing(
    api: httpx.AsyncClient, client: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession]
) -> None:
    media_id = await upload(api)
    async with sf() as session:
        asset = await session.get(MediaAsset, media_id)
    assert asset is not None
    url = f"/media/{asset.public_token}.jpg"
    assert (await client.get(url)).status_code == 404
    async with sf() as session, session.begin():
        row = await session.get(MediaAsset, media_id)
        assert row is not None
        row.public_until = utcnow() + timedelta(minutes=10)
    response = await client.get(url)
    assert response.status_code == 200 and response.content.startswith(b"\xff\xd8")
    assert (await client.get("/media/not-a-token.jpg")).status_code == 404
    assert (await client.get(f"/media/{asset.public_token}.png")).status_code == 404


async def test_calendar_lists_the_month(api: httpx.AsyncClient) -> None:
    post = await schedule(api, "CAROUSEL", 3)
    start = (utcnow() - timedelta(days=1)).isoformat()
    end = (utcnow() + timedelta(days=30)).isoformat()
    response = await api.get("/api/v1/schedule/posts", params={"start": start, "end": end})
    assert response.status_code == 200, response.text
    body = response.json()
    assert [p["id"] for p in body["posts"]] == [post["id"]]
    assert len(body["posts"][0]["media"]) == 3
    assert body["posts"][0]["editable"] is True
    assert body["can_publish"] is True


@pytest.mark.parametrize(
    ("kind", "n", "caption", "message"),
    [
        ("IMAGE", 2, "", "exactly 1"),
        ("CAROUSEL", 1, "", "2 to 10"),
        ("IMAGE", 1, " ".join(f"#t{i}" for i in range(31)), "hashtags"),
        ("IMAGE", 1, " ".join(f"@p{i}" for i in range(21)), "mentions"),
    ],
)
async def test_instagram_rules_are_checked(
    api: httpx.AsyncClient, kind: str, n: int, caption: str, message: str
) -> None:
    ids = [await upload(api) for _ in range(n)]
    response = await api.post(
        "/api/v1/schedule/posts",
        json={
            "kind": kind,
            "caption": caption,
            "scheduled_at": (utcnow() + timedelta(hours=1)).isoformat(),
            "media_ids": ids,
        },
    )
    assert response.status_code == 422
    assert message in response.text


async def test_past_dates_and_reused_media_are_refused(api: httpx.AsyncClient) -> None:
    media_id = await upload(api)
    past = await api.post(
        "/api/v1/schedule/posts",
        json={
            "kind": "IMAGE",
            "scheduled_at": (utcnow() - timedelta(hours=1)).isoformat(),
            "media_ids": [media_id],
        },
    )
    assert past.status_code == 422
    first = await schedule(api)
    media = first["media"]
    assert isinstance(media, list)
    reuse = await api.post(
        "/api/v1/schedule/posts",
        json={
            "kind": "IMAGE",
            "scheduled_at": (utcnow() + timedelta(hours=1)).isoformat(),
            "media_ids": [media[0]["id"]],
        },
    )
    assert reuse.status_code == 422


async def test_move_edit_and_delete(api: httpx.AsyncClient) -> None:
    post = await schedule(api)
    new_time = (utcnow() + timedelta(days=3)).replace(microsecond=0)
    moved = await api.patch(
        f"/api/v1/schedule/posts/{post['id']}",
        json={"scheduled_at": new_time.isoformat(), "caption": "Outra legenda"},
    )
    assert moved.status_code == 200
    assert moved.json()["caption"] == "Outra legenda"
    assert moved.json()["scheduled_at"].startswith(new_time.strftime("%Y-%m-%dT%H:%M:%S"))
    assert (await api.delete(f"/api/v1/schedule/posts/{post['id']}")).status_code == 204
    assert (await api.patch(f"/api/v1/schedule/posts/{post['id']}", json={})).status_code == 404


# ---- publishing --------------------------------------------------------------------------


@respx.mock
async def test_publishes_an_image_when_due(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post = await schedule(api)
    post_id = int(str(post["id"]))
    routes = mock_publish()
    assert await publisher.run_once() == 0  # not due yet
    await make_due(sf, post_id)
    assert await publisher.run_once() == 1

    done = await get_post(sf, post_id)
    assert done.status == PostStatus.PUBLISHED
    assert done.permalink == "https://instagram.com/p/X/"
    sent = json.loads(routes["container"].calls.last.request.content)
    assert sent["image_url"].startswith(f"{PUBLIC}/media/") and sent["caption"] == "Novo post #liga"
    assert json.loads(routes["publish"].calls.last.request.content) == {"creation_id": "c1"}
    async with sf() as session:
        assets = (await session.scalars(select(MediaAsset))).all()
    assert all(a.public_until is None for a in assets)  # closed again


@respx.mock
async def test_carousel_creates_children_first(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post_id = int(str((await schedule(api, "CAROUSEL", 3))["id"]))
    routes = mock_publish()
    await make_due(sf, post_id)
    await publisher.run_once()
    bodies = [json.loads(c.request.content) for c in routes["container"].calls]
    assert [b.get("is_carousel_item") for b in bodies[:3]] == ["true"] * 3
    assert bodies[3] == {
        "media_type": "CAROUSEL",
        "children": "c1,c2,c3",
        "caption": "Novo post #liga",
    }
    assert (await get_post(sf, post_id)).status == PostStatus.PUBLISHED


@respx.mock
async def test_unclear_publish_is_never_repeated(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post_id = int(str((await schedule(api))["id"]))
    routes = mock_publish(publish=httpx.Response(500, text="oops"))
    await make_due(sf, post_id)
    await publisher.run_once()
    assert (await get_post(sf, post_id)).status == PostStatus.UNCONFIRMED
    await publisher.run_once()
    assert routes["publish"].call_count == 1
    refused = await api.post(f"/api/v1/schedule/posts/{post_id}/publish-now", json={})
    assert refused.status_code == 409
    again = await api.post(
        f"/api/v1/schedule/posts/{post_id}/publish-now", json={"accept_duplicate_risk": True}
    )
    assert again.status_code == 200 and again.json()["status"] == "SCHEDULED"


@respx.mock
async def test_verify_finds_the_post_on_the_profile(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post_id = int(str((await schedule(api))["id"]))
    mock_publish(publish=httpx.Response(500, text="oops"))
    await make_due(sf, post_id)
    await publisher.run_once()
    stamp = (utcnow() + timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S+0000")
    respx.get(f"{BASE}/me/media").mock(
        return_value=httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "1790",
                        "timestamp": stamp,
                        "caption": "Novo post #liga",
                        "permalink": "https://instagram.com/p/Y/",
                    }
                ]
            },
        )
    )
    body = (await api.post(f"/api/v1/schedule/posts/{post_id}/verify")).json()
    assert body["found"] is True and body["post"]["status"] == "PUBLISHED"


@respx.mock
async def test_refused_media_fails_with_the_reason(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post_id = int(str((await schedule(api))["id"]))
    routes = mock_publish()
    routes["container"].mock(
        return_value=httpx.Response(
            400, json={"error": {"message": "Only photo or video can be accepted", "code": 9004}}
        )
    )
    await make_due(sf, post_id)
    await publisher.run_once()
    post = await get_post(sf, post_id)
    assert post.status == PostStatus.FAILED and "Only photo or video" in (post.error or "")
    assert routes["publish"].call_count == 0


@respx.mock
async def test_connection_failure_before_publishing_is_retried(
    api: httpx.AsyncClient,
    sf: async_sessionmaker[AsyncSession],
    settings: Settings,
    publisher: Publisher,
) -> None:
    await add_account(sf, settings)
    post_id = int(str((await schedule(api))["id"]))
    routes = mock_publish()
    routes["container"].mock(side_effect=httpx.ConnectError("down"))
    await make_due(sf, post_id)
    await publisher.run_once()
    post = await get_post(sf, post_id)
    assert post.status == PostStatus.SCHEDULED and post.attempts == 1
    assert post.locked_until is not None and post.locked_until > utcnow()


async def test_without_public_url_nothing_is_published(database_url: str, tmp_path: Path) -> None:
    from app.factory import create_app

    settings = Settings(  # type: ignore[call-arg]
        _env_file=None, database_url=database_url, media_dir=str(tmp_path), **strong_secrets()
    )
    application = create_app(settings)
    async with application.router.lifespan_context(application):
        sf: async_sessionmaker[AsyncSession] = application.state.session_factory
        await add_account(sf, settings)
        transport = httpx.ASGITransport(app=application)
        headers = {"authorization": f"Bearer {settings.api_admin_token.get_secret_value()}"}
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", headers=headers
        ) as c:
            post_id = int(str((await schedule(c))["id"]))
        await make_due(sf, post_id)
        await Publisher(sf, settings, application.state.meta).run_once()
        post = await get_post(sf, post_id)
    assert post.status == PostStatus.FAILED and "PUBLIC_URL" in (post.error or "")


async def test_old_posts_are_missed_not_sent_late(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession], settings: Settings
) -> None:
    post_id = int(str((await schedule(api))["id"]))
    async with sf() as session, session.begin():
        post = await session.get(ScheduledPost, post_id)
        assert post is not None
        post.scheduled_at = utcnow() - timedelta(hours=3)
    assert await mark_missed(sf, settings) == 1
    assert (await get_post(sf, post_id)).status == PostStatus.MISSED
    stale = await api.patch(f"/api/v1/schedule/posts/{post_id}", json={"caption": "x"})
    assert stale.status_code == 422  # needs a new date
    fixed = await api.patch(
        f"/api/v1/schedule/posts/{post_id}",
        json={"scheduled_at": (utcnow() + timedelta(hours=1)).isoformat()},
    )
    assert fixed.json()["status"] == "SCHEDULED"


async def test_interrupted_publish_becomes_unconfirmed(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession]
) -> None:
    a = int(str((await schedule(api))["id"]))
    b = int(str((await schedule(api))["id"]))
    async with sf() as session, session.begin():
        for post_id, started in ((a, True), (b, False)):
            post = await session.get(ScheduledPost, post_id)
            assert post is not None
            post.status = PostStatus.PUBLISHING
            post.publish_started_at = utcnow() if started else None
    assert await recover_stale(sf, at_boot=True) == 1
    assert (await get_post(sf, a)).status == PostStatus.UNCONFIRMED
    assert (await get_post(sf, b)).status == PostStatus.SCHEDULED


async def test_orphan_uploads_are_pruned(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession], settings: Settings
) -> None:
    media_id = await upload(api)
    async with sf() as session, session.begin():
        asset = await session.get(MediaAsset, media_id)
        assert asset is not None
        asset.created_at = utcnow() - timedelta(days=2)
        token = asset.public_token
    assert media_path(settings, token).exists()
    assert await prune_media(sf, settings) == 1
    assert not media_path(settings, token).exists()
