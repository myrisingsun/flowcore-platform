from datetime import UTC, datetime, timedelta

import httpx
from fastapi import Depends
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_role
from app.core.rbac import Role
from app.db.models import User
from tests.api.conftest import PASSWORD


async def _login(c: httpx.AsyncClient, login: str, password: str = PASSWORD) -> httpx.Response:
    return await c.post("/api/v1/auth/login", json={"login": login, "password": password})


async def test_login_ok_sets_secure_cookie(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    r = await _login(client, "admin")
    assert r.status_code == 200
    assert r.json()["role"] == "admin"
    assert "password" not in r.text
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("access_token=")
    for flag in ("HttpOnly", "Secure", "SameSite=strict", "Max-Age=28800"):
        assert flag.lower() in cookie.lower()
    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["login"] == "admin"


async def test_wrong_password_and_unknown_login(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    r = await _login(client, "admin", "wrong-password")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["detail"] == "Неверный логин или пароль"
    r2 = await _login(client, "nobody")
    assert r2.status_code == 401
    assert r2.json()["detail"] == r.json()["detail"]


async def test_lockout_on_sixth_attempt(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    for _ in range(5):
        assert (await _login(client, "viewer", "bad-password")).status_code == 401
    # 6-я попытка блокируется, даже с верным паролем
    r = await _login(client, "viewer")
    assert r.status_code == 423
    assert r.headers["content-type"].startswith("application/problem+json")
    assert "Retry-After" in r.headers
    assert "set-cookie" not in r.headers

    # после истечения блокировки вход снова возможен
    await db.execute(
        update(User)
        .where(User.login == "viewer")
        .values(locked_until=datetime.now(UTC) - timedelta(seconds=1))
    )
    await db.commit()
    assert (await _login(client, "viewer")).status_code == 200
    user = (await db.execute(select(User).where(User.login == "viewer"))).scalar_one()
    await db.refresh(user)
    assert user.failed_attempts == 0
    assert user.locked_until is None


async def test_success_resets_counter(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    for _ in range(4):
        await _login(client, "calc_user", "bad-password")
    assert (await _login(client, "calc_user")).status_code == 200
    for _ in range(4):
        assert (await _login(client, "calc_user", "bad-password")).status_code == 401
    assert (await _login(client, "calc_user")).status_code == 200


async def test_me_requires_auth_and_logout(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    assert (await client.get("/api/v1/auth/me")).status_code == 401
    await _login(client, "admin")
    r = await client.post("/api/v1/auth/logout")
    assert r.status_code == 204
    assert 'access_token=""' in r.headers["set-cookie"] or "Max-Age=0" in r.headers["set-cookie"]
    client.cookies.clear()
    assert (await client.get("/api/v1/auth/me")).status_code == 401


async def test_invalid_token_rejected(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    client.cookies.set("access_token", "garbage")
    assert (await client.get("/api/v1/auth/me")).status_code == 401


async def test_validation_error_is_problem_json_without_input(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/auth/login", json={"login": "x"})
    assert r.status_code == 422
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["errors"][0]["field"] == "password"


async def test_require_role(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    app = client._transport.app  # type: ignore[attr-defined]  # noqa: SLF001

    @app.get("/_t/admin", dependencies=[Depends(require_role(Role.ADMIN))])
    async def _admin() -> dict[str, bool]:
        return {"ok": True}

    @app.get(
        "/_t/calc",
        dependencies=[Depends(require_role(Role.ADMIN, Role.CALC_USER))],
    )
    async def _calc() -> dict[str, bool]:
        return {"ok": True}

    assert (await client.get("/_t/admin")).status_code == 401
    expected = {"admin": (200, 200), "calc_user": (403, 200), "viewer": (403, 403)}
    for login, (admin_code, calc_code) in expected.items():
        client.cookies.clear()
        await _login(client, login)
        assert (await client.get("/_t/admin")).status_code == admin_code
        r = await client.get("/_t/calc")
        assert r.status_code == calc_code
        if calc_code == 403:
            assert r.headers["content-type"].startswith("application/problem+json")
