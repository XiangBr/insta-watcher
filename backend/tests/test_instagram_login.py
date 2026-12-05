"""Instagram Login (OAuth): authorize URL, code exchange, storage and automatic subscription."""

from collections.abc import AsyncIterator
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import respx
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.factory import create_app
from app.meta.client import GRAPH_HOST, OAUTH_TOKEN_URL
from app.models import Account, OpsEvent
from tests.conftest import strong_secrets

APP_ID = "1234567890123456"
REDIRECT = "https://insta.exemplo.com/api/instagram/callback"
STATE = "s" * 12 + "abcdEFGH_-12"
CODE = "AQB" + "c" * 60
SHORT = "IGshort" + "a" * 50
LONG = "IGlong" + "b" * 60
ME = f"{GRAPH_HOST}/v25.0/me"
SUBSCRIBE = f"{GRAPH_HOST}/v25.0/me/subscribed_apps"
EXCHANGE = f"{GRAPH_HOST}/access_token"


@pytest.fixture
def settings(database_url: str) -> Settings:
    return Settings(  # type: ignore[call-arg]
        _env_file=None, database_url=database_url, instagram_app_id=APP_ID, **strong_secrets()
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


def mock_meta(subscribe_status: int = 200) -> dict[str, respx.Route]:
    return {
        "code": respx.post(OAUTH_TOKEN_URL).mock(
            return_value=httpx.Response(
                200,
                json={"data": [{"access_token": SHORT, "user_id": "1", "permissions": "x"}]},
            )
        ),
        "long": respx.get(EXCHANGE).mock(
            return_value=httpx.Response(
                200, json={"access_token": LONG, "token_type": "bearer", "expires_in": 5183944}
            )
        ),
        "me": respx.get(ME).mock(
            return_value=httpx.Response(
                200, json={"user_id": "17841400000000001", "username": "dono"}
            )
        ),
        "subscribe": respx.post(SUBSCRIBE).mock(
            return_value=httpx.Response(
                subscribe_status,
                json={"success": True}
                if subscribe_status == 200
                else {"error": {"message": "nope", "code": 10}},
            )
        ),
    }


async def test_info_says_available_with_an_app_id(api: httpx.AsyncClient) -> None:
    body = (await api.get("/api/v1/account/oauth")).json()
    assert body["available"] is True
    assert body["callback_path"] == "/api/instagram/callback"
    assert "instagram_business_basic" in body["scopes"]


async def test_without_app_id_the_button_is_off(database_url: str) -> None:
    settings = Settings(_env_file=None, database_url=database_url, **strong_secrets())  # type: ignore[call-arg]
    application = create_app(settings)
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        headers = {"authorization": f"Bearer {settings.api_admin_token.get_secret_value()}"}
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", headers=headers
        ) as c:
            assert (await c.get("/api/v1/account/oauth")).json()["available"] is False
            start = await c.post(
                "/api/v1/account/oauth/start", json={"redirect_uri": REDIRECT, "state": STATE}
            )
            assert start.status_code == 409


async def test_start_builds_the_authorize_url(api: httpx.AsyncClient) -> None:
    response = await api.post(
        "/api/v1/account/oauth/start", json={"redirect_uri": REDIRECT, "state": STATE}
    )
    assert response.status_code == 200
    url = urlsplit(response.json()["authorize_url"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://www.instagram.com/oauth/authorize"
    query = parse_qs(url.query)
    assert query["client_id"] == [APP_ID]
    assert query["redirect_uri"] == [REDIRECT]
    assert query["response_type"] == ["code"]
    assert query["state"] == [STATE]
    assert "instagram_business_manage_messages" in query["scope"][0]


@pytest.mark.parametrize(
    "redirect",
    [
        "http://insta.exemplo.com/api/instagram/callback",  # plain http outside localhost
        "https://insta.exemplo.com/outra/rota",
        "https://evil.com@insta.exemplo.com/api/instagram/callback",
        "https://insta.exemplo.com/api/instagram/callback?x=1",
    ],
)
async def test_start_refuses_odd_redirects(api: httpx.AsyncClient, redirect: str) -> None:
    response = await api.post(
        "/api/v1/account/oauth/start", json={"redirect_uri": redirect, "state": STATE}
    )
    assert response.status_code == 422


async def test_start_accepts_localhost(api: httpx.AsyncClient) -> None:
    response = await api.post(
        "/api/v1/account/oauth/start",
        json={"redirect_uri": "http://localhost:8080/api/instagram/callback", "state": STATE},
    )
    assert response.status_code == 200


@respx.mock
async def test_exchange_stores_a_long_lived_token_and_subscribes(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession], settings: Settings
) -> None:
    routes = mock_meta()
    response = await api.post(
        "/api/v1/account/oauth/exchange", json={"redirect_uri": REDIRECT, "code": CODE}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["username"] == "dono"
    assert body["token_expiry_confirmed"] is True
    assert body["webhook_subscribed_at"] is not None
    for secret in (CODE, SHORT, LONG, settings.instagram_app_secret.get_secret_value()):
        assert secret not in response.text

    sent = routes["code"].calls.last.request.content.decode()
    assert f"client_id={APP_ID}" in sent and "grant_type=authorization_code" in sent
    assert "redirect_uri=https%3A%2F%2Finsta.exemplo.com%2Fapi%2Finstagram%2Fcallback" in sent
    assert routes["long"].calls.last.request.url.params["grant_type"] == "ig_exchange_token"
    # The stored token is the long-lived one, encrypted.
    assert routes["me"].calls.last.request.headers["authorization"] == f"Bearer {LONG}"
    async with sf() as session:
        account = await session.get(Account, 1)
    assert account is not None and LONG.encode() not in account.token_encrypted


@respx.mock
async def test_exchange_refused_code_is_422_without_secrets(
    api: httpx.AsyncClient, settings: Settings
) -> None:
    respx.post(OAUTH_TOKEN_URL).mock(
        return_value=httpx.Response(
            400,
            json={
                "error_type": "OAuthException",
                "code": 400,
                "error_message": "This authorization code has been used",
            },
        )
    )
    response = await api.post(
        "/api/v1/account/oauth/exchange", json={"redirect_uri": REDIRECT, "code": CODE}
    )
    assert response.status_code == 422
    assert "authorization code has been used" in response.text
    assert CODE not in response.text
    assert settings.instagram_app_secret.get_secret_value() not in response.text


@respx.mock
async def test_subscribe_failure_still_keeps_the_token(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession]
) -> None:
    mock_meta(subscribe_status=400)
    response = await api.post(
        "/api/v1/account/oauth/exchange", json={"redirect_uri": REDIRECT, "code": CODE}
    )
    assert response.status_code == 200
    assert response.json()["webhook_subscribed_at"] is None
    async with sf() as session:
        messages = (await session.scalars(select(OpsEvent.message))).all()
    assert any("subscribe after login failed" in m for m in messages)


@respx.mock
async def test_exchange_for_another_account_is_409(
    api: httpx.AsyncClient, sf: async_sessionmaker[AsyncSession]
) -> None:
    mock_meta()
    assert (
        await api.post(
            "/api/v1/account/oauth/exchange", json={"redirect_uri": REDIRECT, "code": CODE}
        )
    ).status_code == 200
    respx.get(ME).mock(
        return_value=httpx.Response(200, json={"user_id": "17841400000000999", "username": "outra"})
    )
    response = await api.post(
        "/api/v1/account/oauth/exchange", json={"redirect_uri": REDIRECT, "code": CODE}
    )
    assert response.status_code == 409


async def test_oauth_routes_need_the_admin_token(client: httpx.AsyncClient) -> None:
    for method, path in (
        ("GET", "/api/v1/account/oauth"),
        ("POST", "/api/v1/account/oauth/start"),
        ("POST", "/api/v1/account/oauth/exchange"),
    ):
        response = await client.request(method, path, headers={"authorization": "Bearer nope"})
        assert response.status_code == 401


@pytest.mark.parametrize("value", ["abc", "12", "1234 5678", "https://x"])
def test_app_id_must_be_digits(database_url: str, value: str) -> None:
    with pytest.raises(ValueError, match="instagram_app_id"):
        Settings(  # type: ignore[call-arg]
            _env_file=None, database_url=database_url, instagram_app_id=value, **strong_secrets()
        )


def test_empty_app_id_means_off(database_url: str) -> None:
    settings = Settings(  # type: ignore[call-arg]
        _env_file=None, database_url=database_url, instagram_app_id="", **strong_secrets()
    )
    assert settings.instagram_app_id is None
