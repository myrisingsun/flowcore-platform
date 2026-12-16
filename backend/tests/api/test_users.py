"""Управление пользователями и смена пароля (спринт 32, ADR-22). Данные синтетические."""

import asyncio
import logging
import os
import subprocess
import sys
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import jwt
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.deps import session_version_matches
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.security import COOKIE_NAME
from app.db.base import Base
from app.db.models import ChangeLog, User, UserContourRole
from app.services import users as service
from tests.api.conftest import PASSWORD
from tests.api.test_risk_migration import alembic
from tests.conftest import BACKEND_DIR, TEST_DB_URL

API = "/api/v1"
URL = f"{API}/admin/users"
NAME = "Синт-Пользователев Синт Синтович"
NEW_PASSWORD = "another-horse-battery"


async def login(c: httpx.AsyncClient, who: str, password: str = PASSWORD) -> httpx.Response:
    c.cookies.clear()
    r = await c.post(f"{API}/auth/login", json={"login": who, "password": password})
    return r


async def as_admin(c: httpx.AsyncClient) -> None:
    assert (await login(c, "admin")).status_code == 200


async def create(c: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    payload = {"login": "synt-user", "password": PASSWORD, **body}
    r = await c.post(URL, json=payload)
    assert r.status_code == 201, r.text
    return dict(r.json())


def old_token(user_id: object, sv: int | None = 0) -> str:
    """Токен другой сессии того же пользователя (sv=None — токен без claim sv)."""
    now = datetime.now(UTC)
    payload: dict[str, Any] = {"sub": str(user_id), "role": "", "iat": now}
    payload["exp"] = now + timedelta(hours=1)
    if sv is not None:
        payload["sv"] = sv
    return jwt.encode(payload, get_settings().SECRET_KEY, algorithm="HS256")


async def me_with(c: httpx.AsyncClient, token: str) -> int:
    c.cookies.clear()
    c.cookies.set(COOKIE_NAME, token)
    return (await c.get(f"{API}/auth/me")).status_code


async def journal(db: AsyncSession) -> list[ChangeLog]:
    rows = (await db.scalars(select(ChangeLog).where(ChangeLog.entity == "user"))).all()
    await db.commit()
    return list(rows)


# ---------- CRUD ----------


async def test_crud(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await as_admin(client)
    u = await create(client, full_name=NAME, roles={"developer": "calc_user"})
    assert u["login"] == "synt-user" and u["full_name"] == NAME
    assert u["is_admin"] is False and u["is_active"] is True and u["locked"] is False
    assert u["roles"] == {"developer": "calc_user"}
    assert "password" not in str(u) and "created_at" in u

    r = await client.get(URL)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    listed = {x["login"]: x for x in r.json()}
    assert listed["synt-user"] == u
    assert listed["admin"]["is_admin"] is True and listed["admin"]["roles"] == {}
    assert listed["viewer"]["roles"] == {"developer": "viewer"}

    # роли: значение — выдать / сменить, null — снять; контуры вне запроса не меняются
    r = await client.patch(f"{URL}/{u['id']}", json={"roles": {"mc": "viewer"}})
    assert r.status_code == 200 and r.json()["roles"] == {"developer": "calc_user", "mc": "viewer"}
    r = await client.patch(f"{URL}/{u['id']}", json={"roles": {"developer": None}})
    assert r.json()["roles"] == {"mc": "viewer"}
    r = await client.patch(f"{URL}/{u['id']}", json={"full_name": None})
    assert r.status_code == 200 and r.json()["full_name"] is None

    r = await client.delete(f"{URL}/{u['id']}")
    assert r.status_code == 204
    assert "synt-user" not in {x["login"] for x in (await client.get(URL)).json()}
    r = await client.get(URL, params={"include_inactive": "true"})
    off = next(x for x in r.json() if x["login"] == "synt-user")
    assert off["is_active"] is False and off["roles"] == {"mc": "viewer"}  # история сохранена
    r = await client.patch(f"{URL}/{u['id']}", json={"is_active": True})
    assert r.status_code == 200 and r.json()["is_active"] is True

    assert (await client.delete(f"{URL}/{uuid.uuid4()}")).status_code == 404
    assert (await client.patch(f"{URL}/{uuid.uuid4()}", json={})).status_code == 404


async def test_create_validation(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await as_admin(client)
    await create(client)
    r = await client.post(URL, json={"login": "synt-user", "password": PASSWORD})
    assert r.status_code == 409 and r.json()["detail"] == "Логин уже занят"
    assert r.headers["content-type"].startswith("application/problem+json")
    for bad in (
        {"login": "synt-2", "password": "short"},  # короче MIN_PASSWORD_LEN
        {"login": "synt-2", "password": PASSWORD, "roles": {"other": "viewer"}},  # нет контура
        {"login": "synt-2", "password": PASSWORD, "roles": {"mc": "admin"}},  # admin — флаг
        {"login": "synt 2", "password": PASSWORD},
        {"login": "синт-2", "password": PASSWORD},  # только латиница, цифры и . _ @ -
        {"login": "synt/2", "password": PASSWORD},
        {"login": "s" * 101, "password": PASSWORD},
        {"login": "synt-2", "password": PASSWORD, "extra": 1},
    ):
        r = await client.post(URL, json=bad)
        assert r.status_code == 422, bad
        assert PASSWORD not in r.text  # значения полей в ошибку не попадают
    assert (
        await client.patch(f"{URL}/{uuid.uuid4()}", json={"roles": {"x": None}})
    ).status_code == 422


async def test_login_unique_case_insensitive(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await as_admin(client)
    await create(client, login="Synt-a", roles={"developer": "viewer"})
    r = await client.post(URL, json={"login": "synt-a", "password": PASSWORD})
    assert r.status_code == 409 and r.json()["detail"] == "Логин уже занят"
    # и в обход сервиса — уникальный индекс по lower(login)
    with pytest.raises(IntegrityError, match="uq_users_login_lower"):
        await db.execute(text("INSERT INTO users (login, password_hash) VALUES ('SYNT-A', 'x')"))
    await db.rollback()
    # вход — без учёта регистра, как индекс
    assert (await login(client, "SYNT-A")).status_code == 200
    assert (await client.get(f"{API}/auth/me")).json()["login"] == "Synt-a"
    await as_admin(client)
    assert (await create(client, login="synt.b_c@d-e"))["login"] == "synt.b_c@d-e"


async def test_service_admin_has_all_contours_without_role_rows(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await as_admin(client)
    u = await create(client, is_admin=True, roles={"mc": "viewer"})
    assert u["is_admin"] is True and u["roles"] == {}  # роли администратору не нужны
    rows = await db.scalar(
        select(UserContourRole.user_id).where(UserContourRole.user_id == uuid.UUID(u["id"]))
    )
    await db.commit()
    assert rows is None
    assert (await login(client, "synt-user")).status_code == 200
    me = (await client.get(f"{API}/auth/me")).json()
    assert me["is_admin"] is True and me["role"] == "admin"
    assert [(x["code"], x["role"]) for x in me["contours"]] == [
        ("developer", "admin"),
        ("mc", "admin"),
    ]
    # разжалованный администратор: только роли из запроса
    await as_admin(client)
    r = await client.patch(f"{URL}/{u['id']}", json={"is_admin": False, "roles": {"mc": "viewer"}})
    assert r.status_code == 200 and r.json()["roles"] == {"mc": "viewer"}
    # повышенный до администратора: строки ролей снимаются
    r = await client.patch(f"{URL}/{u['id']}", json={"is_admin": True})
    assert r.json()["roles"] == {} and r.json()["is_admin"] is True


async def test_new_user_rights(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Пользователь правит в своём контуре, но не управляет пользователями."""
    await as_admin(client)
    await create(client, roles={"developer": "calc_user"})
    assert (await login(client, "synt-user")).status_code == 200
    me = (await client.get(f"{API}/auth/me")).json()
    assert me["is_admin"] is False and me["role"] == "calc_user"
    assert (await client.get(URL)).status_code == 403
    r = await client.get(f"{API}/drivers", headers={"X-Contour": "mc"})
    assert r.status_code == 403 and r.json()["detail"] == "Нет доступа к контуру"


@pytest.mark.parametrize("who", ["viewer", "calc_user"])
async def test_non_admins_forbidden(
    client: httpx.AsyncClient, users: dict[str, str], who: str
) -> None:
    assert (await login(client, who)).status_code == 200
    some = uuid.uuid4()
    for method, url, body in (
        ("GET", URL, None),
        ("POST", URL, {"login": "synt-x", "password": PASSWORD}),
        ("PATCH", f"{URL}/{some}", {"is_admin": True}),
        ("DELETE", f"{URL}/{some}", None),
        ("POST", f"{URL}/{some}/password", {"password": PASSWORD}),
    ):
        r = await client.request(method, url, json=body)
        assert r.status_code == 403, (who, method, url)
    client.cookies.clear()
    assert (await client.get(URL)).status_code == 401


# ---------- защита администраторов ----------


async def test_admin_guards(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await as_admin(client)
    me = (await client.get(f"{API}/auth/me")).json()
    r = await client.delete(f"{URL}/{me['id']}")
    assert r.status_code == 409 and r.json()["detail"] == "Нельзя отключить свою учётную запись"
    r = await client.patch(f"{URL}/{me['id']}", json={"is_active": False})
    assert r.status_code == 409
    r = await client.patch(f"{URL}/{me['id']}", json={"is_admin": False})
    assert r.status_code == 409
    assert "администратора" in r.json()["detail"]
    # другой администратор: разжаловать и отключить можно, пока остаётся ещё один
    other = await create(client, is_admin=True)
    r = await client.patch(f"{URL}/{other['id']}", json={"is_admin": False})
    assert r.status_code == 200
    r = await client.patch(f"{URL}/{other['id']}", json={"is_admin": True})
    assert (await client.delete(f"{URL}/{other['id']}")).status_code == 204


async def test_last_active_admin(db: AsyncSession, users: dict[str, str]) -> None:
    """Последнего активного администратора нельзя отключить или разжаловать (проверка
    сервиса: через API действующий админ упирается раньше в запрет на себя)."""
    admin_id = await db.scalar(select(User.id).where(User.login == "admin"))

    async def actor() -> User:  # после rollback объекты сессии устаревают
        return (await db.scalars(select(User).where(User.login == "calc_user"))).one()

    for changes in ({"is_active": False}, {"is_admin": False}):
        with pytest.raises(AppError) as exc:
            await service.update_user(db, await actor(), admin_id, changes)
        assert exc.value.status == 409
        await db.rollback()
    # отключённый администратор — не в счёт
    second = User(login="synt-admin", password_hash="x", is_admin=True, is_active=False)
    db.add(second)
    await db.commit()
    with pytest.raises(AppError):
        await service.update_user(db, await actor(), admin_id, {"is_active": False})
    await db.rollback()


# ---------- сессии ----------


async def test_deactivated_user_gets_401(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await as_admin(client)
    u = await create(client, roles={"developer": "viewer"})
    assert (await login(client, "synt-user")).status_code == 200
    token = client.cookies[COOKIE_NAME]
    assert (await client.get(f"{API}/auth/me")).status_code == 200
    await as_admin(client)
    assert (await client.delete(f"{URL}/{u['id']}")).status_code == 204
    assert await me_with(client, token) == 401  # следующий запрос — вход заново
    r = await login(client, "synt-user")
    assert r.status_code == 403 and r.json()["detail"] == "Учётная запись отключена"


@pytest.mark.parametrize("how", ["delete", "patch"])
async def test_reactivation_does_not_revive_old_sessions(
    client: httpx.AsyncClient, users: dict[str, str], how: str
) -> None:
    """Отключение увеличивает session_version: после включения прежняя cookie — 401."""
    await as_admin(client)
    u = await create(client, roles={"developer": "viewer"})
    assert (await login(client, "synt-user")).status_code == 200
    token = client.cookies[COOKIE_NAME]
    await as_admin(client)
    if how == "delete":
        assert (await client.delete(f"{URL}/{u['id']}")).status_code == 204
    else:
        r = await client.patch(f"{URL}/{u['id']}", json={"is_active": False})
        assert r.status_code == 200
    r = await client.patch(f"{URL}/{u['id']}", json={"is_active": True})
    assert r.status_code == 200 and r.json()["is_active"] is True
    assert await me_with(client, token) == 401
    assert (await login(client, "synt-user")).status_code == 200  # новый вход — работает
    assert (await client.get(f"{API}/auth/me")).status_code == 200


async def test_reset_password_invalidates_old_tokens(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await as_admin(client)
    u = await create(client, roles={"developer": "viewer"})
    uid = uuid.UUID(u["id"])
    await db.execute(
        update(User)
        .where(User.id == uid)
        .values(failed_attempts=5, locked_until=datetime.now(UTC) + timedelta(minutes=15))
    )
    await db.commit()
    locked = next(x for x in (await client.get(URL)).json() if x["login"] == "synt-user")
    assert locked["locked"] is True
    before = old_token(uid)
    assert await me_with(client, before) == 200
    assert await me_with(client, old_token(uid, sv=None)) == 200  # без sv — как 0

    await as_admin(client)
    r = await client.post(f"{URL}/{uid}/password", json={"password": NEW_PASSWORD})
    assert r.status_code == 204 and "set-cookie" not in r.headers  # чужой пароль
    assert await me_with(client, before) == 401
    assert await me_with(client, old_token(uid, sv=None)) == 401
    assert (await login(client, "synt-user")).status_code == 401  # старый пароль
    assert (await login(client, "synt-user", NEW_PASSWORD)).status_code == 200  # блокировка снята
    assert (await client.get(f"{API}/auth/me")).status_code == 200
    r = await client.post(f"{URL}/{uid}/password", json={"password": "short"})
    assert r.status_code == 403  # обычный пользователь


async def test_reset_in_same_second_invalidates_cookie(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Счётчик, а не время: cookie, выданная в ту же секунду, что и сброс, — недействительна."""
    await as_admin(client)
    u = await create(client, roles={"developer": "viewer"})
    assert (await login(client, "synt-user")).status_code == 200
    token = client.cookies[COOKIE_NAME]
    await as_admin(client)
    r = await client.post(f"{URL}/{u['id']}/password", json={"password": NEW_PASSWORD})
    assert r.status_code == 204
    assert await me_with(client, token) == 401


async def test_reset_own_password_conflict(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Свой пароль администратор меняет только в профиле с вводом текущего (409)."""
    await as_admin(client)
    me = (await client.get(f"{API}/auth/me")).json()
    r = await client.post(f"{URL}/{me['id']}/password", json={"password": NEW_PASSWORD})
    assert r.status_code == 409 and "set-cookie" not in r.headers
    assert r.json()["detail"] == "Свой пароль меняется в профиле: «Сменить пароль»"
    assert (await client.get(f"{API}/auth/me")).status_code == 200  # сессия не тронута
    assert (await login(client, "admin")).status_code == 200  # пароль прежний
    assert not [r for r in await journal(db) if r.field == "password"]


async def test_change_own_password(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    assert (await login(client, "viewer")).status_code == 200
    me = (await client.get(f"{API}/auth/me")).json()
    url = f"{API}/auth/password"
    r = await client.post(
        url, json={"current_password": "wrong-pass", "new_password": NEW_PASSWORD}
    )
    assert r.status_code == 400 and r.json()["detail"] == "Текущий пароль указан неверно"
    assert "wrong-pass" not in r.text and NEW_PASSWORD not in r.text
    r = await client.post(url, json={"current_password": PASSWORD, "new_password": "short"})
    assert r.status_code == 422
    r = await client.post(url, json={"current_password": PASSWORD, "new_password": NEW_PASSWORD})
    assert r.status_code == 204
    cookie = r.headers["set-cookie"]
    for flag in ("HttpOnly", "Secure", "SameSite=strict"):
        assert flag.lower() in cookie.lower()
    # текущая сессия продолжается с новой cookie, прежние — недействительны
    assert (await client.get(f"{API}/auth/me")).status_code == 200
    fresh = client.cookies[COOKIE_NAME]
    assert await me_with(client, old_token(me["id"])) == 401
    assert await me_with(client, fresh) == 200
    assert (await login(client, "viewer")).status_code == 401
    assert (await login(client, "viewer", NEW_PASSWORD)).status_code == 200
    client.cookies.clear()
    r = await client.post(url, json={"current_password": PASSWORD, "new_password": NEW_PASSWORD})
    assert r.status_code == 401


async def test_change_own_password_lockout(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Подбор текущего пароля из открытой сессии ограничен как вход: 5 неудач — блокировка."""
    assert (await login(client, "viewer")).status_code == 200
    body = {"current_password": "wrong-pass", "new_password": NEW_PASSWORD}
    for _ in range(5):
        assert (await client.post(f"{API}/auth/password", json=body)).status_code == 400
    body["current_password"] = PASSWORD
    assert (await client.post(f"{API}/auth/password", json=body)).status_code == 423


async def test_change_own_password_after_expired_lock(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Истёкшая блокировка снимается и счёт неудач начинается заново, как при входе:
    одна ошибка после неё не блокирует снова."""
    assert (await login(client, "viewer")).status_code == 200
    await db.execute(
        update(User)
        .where(User.login == "viewer")
        .values(failed_attempts=5, locked_until=datetime.now(UTC) - timedelta(seconds=1))
    )
    await db.commit()
    body = {"current_password": "wrong-pass", "new_password": NEW_PASSWORD}
    assert (await client.post(f"{API}/auth/password", json=body)).status_code == 400
    row = (await db.execute(select(User.failed_attempts, User.locked_until)
                            .where(User.login == "viewer"))).one()  # fmt: skip
    await db.commit()
    assert tuple(row) == (1, None)
    body["current_password"] = PASSWORD
    assert (await client.post(f"{API}/auth/password", json=body)).status_code == 204


def test_session_version_claim() -> None:
    """sv в JWT сравнивается с users.session_version; без sv — 0; не целое — отказ."""
    assert session_version_matches({}, User(session_version=0))
    assert not session_version_matches({}, User(session_version=1))
    assert session_version_matches({"sv": 3}, User(session_version=3))
    assert not session_version_matches({"sv": 2}, User(session_version=3))
    assert not session_version_matches({"sv": "3"}, User(session_version=3))
    assert not session_version_matches({"sv": True}, User(session_version=1))


# ---------- действующий администратор перепроверяется ----------


async def _stale_admin(db: AsyncSession, **change: Any) -> User:
    """Администратор, которого параллельный запрос уже отключил или разжаловал: объект
    в памяти прежний (is_admin, is_active), в БД — нет."""
    row = User(login="synt-admin", password_hash="x", is_admin=True)
    db.add(row)
    await db.commit()
    await db.execute(update(User).where(User.id == row.id).values(**change))
    await db.commit()
    # как объект из get_current_user до чужого коммита (вне сессии: rollback его не обновит)
    return User(id=row.id, login="synt-admin", is_admin=True, is_active=True)


@pytest.mark.parametrize("change", [{"is_admin": False}, {"is_active": False}])
async def test_mutations_recheck_actor(
    db: AsyncSession, users: dict[str, str], change: dict[str, bool]
) -> None:
    actor = await _stale_admin(db, **change)
    target = await db.scalar(select(User.id).where(User.login == "viewer"))
    assert target is not None
    calls = (
        lambda: service.create_user(db, actor, "synt-new", None, PASSWORD, True, {}),
        lambda: service.update_user(db, actor, target, {"is_admin": True}),
        lambda: service.update_user(db, actor, target, {"full_name": None}),
        lambda: service.reset_password(db, actor, target, NEW_PASSWORD),
        lambda: service.deactivate(db, actor, target),
    )
    for call in calls:
        with pytest.raises(AppError) as exc:
            await call()
        assert exc.value.status == 403
        await db.rollback()
    flags = (await db.execute(select(User.is_admin, User.is_active, User.session_version)
                              .where(User.id == target))).one()  # fmt: skip
    created = await db.scalar(select(User.id).where(User.login == "synt-new"))
    await db.commit()
    assert tuple(flags) == (False, True, 0) and created is None


async def test_concurrent_mutual_demotion(
    engine: AsyncEngine, db: AsyncSession, users: dict[str, str]
) -> None:
    """Два последних администратора одновременно разжалуют друг друга: проходит ровно
    один запрос; второй ждёт блокировки строк администраторов и видит, что разжалует
    последнего, — 409. Администратор остаётся."""
    second = User(login="synt-admin", password_hash="x", is_admin=True)
    db.add(second)
    await db.commit()
    first_id = await db.scalar(select(User.id).where(User.login == "admin"))
    await db.commit()
    assert first_id is not None
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def demote(actor_id: uuid.UUID, target_id: uuid.UUID) -> int:
        async with maker() as s:
            actor = await s.get(User, actor_id)
            assert actor is not None
            await s.commit()  # как get_current_user: объект загружен до операции
            try:
                await service.update_user(s, actor, target_id, {"is_admin": False})
            except AppError as exc:
                await s.rollback()
                return exc.status
            return 200

    for _ in range(5):  # порядок в гонке разный: в любом случае остаётся один администратор
        results = await asyncio.gather(demote(first_id, second.id), demote(second.id, first_id))
        assert sorted(results) == [200, 409], results
        admins = (await db.scalars(select(User.id).where(User.is_admin, User.is_active))).all()
        await db.commit()
        assert len(admins) == 1
        await db.execute(
            update(User).values(is_admin=True).where(User.id.in_((first_id, second.id)))
        )
        await db.commit()


# ---------- журнал и ПДн ----------


async def test_change_log_and_logs_without_pii(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    await as_admin(client)
    u = await create(client, full_name=NAME, roles={"developer": "viewer"})
    await client.patch(
        f"{URL}/{u['id']}",
        json={"full_name": NAME + " Второй", "roles": {"developer": "calc_user"}},
    )
    await client.post(f"{URL}/{u['id']}/password", json={"password": NEW_PASSWORD})
    await client.delete(f"{URL}/{u['id']}")
    await client.patch(f"{URL}/{u['id']}", json={"is_active": True, "is_admin": True})

    rows = await journal(db)
    assert {r.entity_key for r in rows} == {u["id"]}
    fields = [(r.field, r.old_value, r.new_value) for r in rows]
    assert ("created", None, None) in fields
    assert ("role:developer", None, "viewer") in fields
    assert ("role:developer", "viewer", "calc_user") in fields
    assert ("role:developer", "calc_user", None) in fields  # стал администратором
    assert ("full_name", None, None) in fields  # только факт изменения
    assert ("password", None, "сброшен") in fields
    assert ("is_active", "true", "false") in fields and ("is_active", "false", "true") in fields
    assert ("is_admin", "false", "true") in fields
    dump = " ".join(f"{r.field} {r.old_value} {r.new_value} {r.comment}" for r in rows)
    for secret in ("Синт-", PASSWORD, NEW_PASSWORD):
        assert secret not in dump
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    logged = " ".join(f"{r.getMessage()} {r.__dict__}" for r in server)
    for secret in ("Синт-", PASSWORD, NEW_PASSWORD):
        assert secret not in logged
    assert "user_created" in logged and "user_password_reset" in logged

    # записи об учётных записях — не данные контура: в /audit не выводятся
    r = await client.get(f"{API}/audit")
    assert all(i["entity"] != "user" for i in r.json()["items"])


# ---------- миграция 0027 ----------


async def _roles(db: AsyncSession, login: str) -> dict[str, str]:
    rows = await db.execute(
        text(
            "SELECT r.contour, r.role FROM user_contour_roles r JOIN users u ON u.id = r.user_id "
            "WHERE u.login = :l"
        ),
        {"l": login},
    )
    out: dict[str, str] = dict(rows.all())
    await db.commit()
    return out


async def test_migration_0027_down_up(db: AsyncSession) -> None:
    sql_user = (
        "INSERT INTO users (login, password_hash, is_admin) VALUES (:l, 'x', :a) RETURNING id"
    )
    boss = await db.scalar(text(sql_user), {"l": "synt-boss", "a": True})
    calc = await db.scalar(text(sql_user), {"l": "synt-calc", "a": False})
    await db.execute(
        text("INSERT INTO user_contour_roles VALUES (:u, 'mc', 'calc_user')"), {"u": calc}
    )
    await db.execute(
        text(
            "INSERT INTO change_log (contour, user_id, entity, entity_key, field) "
            "VALUES ('developer', :u, 'user', :k, 'created')"
        ),
        {"u": boss, "k": str(calc)},
    )
    await db.commit()
    try:
        alembic("downgrade", "0026")
        assert await _roles(db, "synt-boss") == {"developer": "admin", "mc": "admin"}
        assert await _roles(db, "synt-calc") == {"mc": "calc_user"}
        left = await db.scalar(text("SELECT count(*) FROM change_log WHERE entity = 'user'"))
        await db.commit()
        assert left == 0
        # до 0027: админ только в одном контуре (+ гость в другом) — станет админом везде
        half = await db.scalar(
            text("INSERT INTO users (login, password_hash) VALUES ('synt-half', 'x') RETURNING id")
        )
        for contour, role in (("developer", "admin"), ("mc", "viewer")):
            await db.execute(
                text("INSERT INTO user_contour_roles VALUES (:u, :c, :r)"),
                {"u": half, "c": contour, "r": role},
            )
        await db.commit()
    finally:
        alembic("upgrade", "head")
    flags: dict[str, bool] = dict(
        (await db.execute(text("SELECT login, is_admin FROM users"))).all()
    )
    await db.commit()
    assert flags == {"synt-boss": True, "synt-calc": False, "synt-half": True}
    assert await _roles(db, "synt-boss") == {}
    assert await _roles(db, "synt-half") == {}
    assert await _roles(db, "synt-calc") == {"mc": "calc_user"}
    cols = await db.scalar(text("SELECT session_version FROM users WHERE login = 'synt-boss'"))
    await db.commit()
    assert cols == 0
    with pytest.raises(IntegrityError, match="uq_users_login_lower"):
        await db.execute(text("INSERT INTO users (login, password_hash) VALUES ('SYNT-BOSS', 'x')"))
    await db.rollback()
    with pytest.raises(IntegrityError, match="ck_user_contour_roles_role"):
        await db.execute(
            text("INSERT INTO user_contour_roles VALUES (:u, 'developer', 'admin')"), {"u": calc}
        )
    await db.rollback()


def _upgrade_0027() -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "DATABASE_URL": TEST_DB_URL or ""}
    return subprocess.run(  # noqa: S603
        [sys.executable, "-m", "alembic", "upgrade", "0027"],
        cwd=BACKEND_DIR, env=env, capture_output=True, text=True, check=False,
    )  # fmt: skip


async def test_migration_0027_stops_on_case_duplicates(db: AsyncSession) -> None:
    """Логины, совпадающие без учёта регистра, — миграция останавливается до изменений,
    в сообщении только число таких логинов."""
    try:
        alembic("downgrade", "0026")
        for login_ in ("synt-dup", "SYNT-DUP", "Synt-Dup", "synt-twin", "SYNT-TWIN", "synt-solo"):
            await db.execute(
                text("INSERT INTO users (login, password_hash) VALUES (:l, 'x')"), {"l": login_}
            )
        await db.commit()
        done = _upgrade_0027()
        assert done.returncode != 0
        out = done.stdout + done.stderr
        assert "логинов, совпадающих без учёта регистра, — 2" in out
        assert "synt-dup" not in out.lower() and "synt-twin" not in out.lower()
        version = await db.scalar(text("SELECT version_num FROM alembic_version"))
        cols = await db.scalar(
            text(
                "SELECT count(*) FROM information_schema.columns "
                "WHERE table_name = 'users' AND column_name = 'is_admin'"
            )
        )
        await db.commit()
        assert version == "0026" and cols == 0  # ничего не применено
    finally:
        await db.rollback()
        await db.execute(
            text("DELETE FROM users WHERE login IN ('SYNT-DUP', 'Synt-Dup', 'SYNT-TWIN')")
        )
        await db.commit()
        alembic("upgrade", "head")
    logins = set((await db.execute(text("SELECT login FROM users"))).scalars())
    await db.commit()
    assert logins == {"synt-dup", "synt-twin", "synt-solo"}


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if any(
            k in repr(d)
            for k in ("'users'", "user_contour_roles", "is_admin", "session_version",
                      "uq_users_login_lower", "ck_change_log_entity")
        )
    ]  # fmt: skip


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []
