"""GET /orgchart/subordination (спринт 30, ADR-19): административное и матричное подчинение
должности по всем ключам слитой должности, без ФИО, все роли, текущий контур.

Данные синтетические: «Синт-…», ФИО — «Синт-Сотрудник NNN»."""

from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.reference import EMPTY_BLOCK
from app.services import orgchart_cache
from tests.api.test_org_matrix import BLOCK, DEP, LABEL_DIRECTOR, matrix_xlsx
from tests.api.test_reference import FIO_MARK, XLSX, login, upload

API = "/api/v1"
NOT_FOUND = "Должность не найдена в текущей оргструктуре"
DIRECTOR = f"{DEP}||Синт-Директор"
DIRECTOR_LIT = f"{DEP}|{EMPTY_BLOCK}|Синт-Директор"
ENGINEER = f"{DEP}|{BLOCK}|Синт-Инженер"
ANALYST = f"{DEP}|{BLOCK}|Синт-Аналитик"
ROWS = [
    (DEP, "", "Синт-Директор", 1, f"{FIO_MARK}101", None),
    (DEP, BLOCK, "Синт-Инженер", 2, f"{FIO_MARK}102", None),
    (DEP, BLOCK, "Синт-Аналитик", 3, f"{FIO_MARK}103", LABEL_DIRECTOR),
    (DEP, EMPTY_BLOCK, "Синт-Директор", 1, f"{FIO_MARK}104", None),  # та же должность
]


@pytest.fixture(autouse=True)
def _clean_cache() -> Iterator[None]:
    orgchart_cache.invalidate_cache()
    yield
    orgchart_cache.invalidate_cache()


async def sub(
    client: httpx.AsyncClient, *keys: str, headers: dict[str, str] | None = None
) -> httpx.Response:
    return await client.get(
        f"{API}/orgchart/subordination", params=[("key", k) for k in keys], headers=headers or {}
    )


def director_ref() -> dict[str, Any]:
    return {
        "key": DIRECTOR,
        "keys": [DIRECTOR, DIRECTOR_LIT],
        "position": "Синт-Директор",
        "department": DEP,
        "block": EMPTY_BLOCK,
    }


async def test_subordination_all_roles(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    assert (await upload(client, matrix_xlsx(ROWS))).status_code == 201
    await client.post(f"{API}/auth/logout")
    engineer = {
        "key": ENGINEER,
        "keys": [ENGINEER],
        "position": "Синт-Инженер",
        "department": DEP,
        "block": BLOCK,
    }
    analyst = {**engineer, "key": ANALYST, "keys": [ANALYST], "position": "Синт-Аналитик"}
    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        r = await sub(client, ANALYST)
        assert r.status_code == 200, (role, r.text)
        assert r.json() == {
            "admin": engineer,
            "admin_rule": "level",
            "matrix": [director_ref()],
            "matrix_subordinates": [],
        }
        assert FIO_MARK not in r.text
        # любой ключ слитой должности — тот же ответ
        for keys in ([DIRECTOR_LIT], [DIRECTOR], [DIRECTOR, DIRECTOR_LIT]):
            r = await sub(client, *keys)
            assert r.status_code == 200, (role, keys, r.text)
            assert r.json() == {
                "admin": None,
                "admin_rule": "root",
                "matrix": [],
                "matrix_subordinates": [analyst],
            }
            assert FIO_MARK not in r.text
        r = await sub(client, ENGINEER)
        assert r.json()["admin"] == director_ref() and r.json()["admin_rule"] == "level"
        await client.post(f"{API}/auth/logout")


async def test_subordination_unauthenticated(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    assert (await upload(client, matrix_xlsx(ROWS))).status_code == 201
    await client.post(f"{API}/auth/logout")
    r = await sub(client, ANALYST)
    assert r.status_code == 401
    assert FIO_MARK not in r.text and "Синт-" not in r.text


async def test_subordination_404_and_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    await login(client, "viewer")
    r = await sub(client, ANALYST)  # загрузки нет
    assert r.status_code == 404 and r.json()["detail"] == "Загрузка оргструктуры не найдена"
    assert (await sub(client)).status_code == 422  # без ключа
    await client.post(f"{API}/auth/logout")

    await login(client, "admin")
    assert (await upload(client, matrix_xlsx(ROWS))).status_code == 201
    r = await sub(client, "Синт-Нет|такого|ключа")
    assert r.status_code == 404 and r.json()["detail"] == NOT_FOUND
    await client.post(f"{API}/auth/logout")

    # в контуре mc своей загрузки нет — данные developer не видны
    mc = {"X-Contour": "mc"}
    await login(client, "mc_viewer")
    r = await sub(client, ANALYST, headers=mc)
    assert r.status_code == 404 and r.json()["detail"] == "Загрузка оргструктуры не найдена"
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_admin")
    other = matrix_xlsx([("Синт-Деп УК", "", "Синт-Управляющий", 1, f"{FIO_MARK}201", None)])
    up = await client.post(
        f"{API}/imports/org", files={"file": ("org-17092026.xlsx", other, XLSX)}, headers=mc
    )
    assert up.status_code == 201, up.text
    r = await sub(client, ANALYST, headers=mc)
    assert r.status_code == 404 and r.json()["detail"] == NOT_FOUND
    r = await sub(client, "Синт-Деп УК||Синт-Управляющий", headers=mc)
    assert r.status_code == 200 and r.json()["admin_rule"] == "root"
    assert FIO_MARK not in r.text


async def test_subordination_key_limits(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Не больше 100 ключей по 500 символов — иначе 422 (аудит безопасности спринта 30)."""
    await login(client, "viewer")
    keys = [f"Синт|Блок|{i}" for i in range(101)]
    assert (await sub(client, *keys)).status_code == 422
    assert (await sub(client, "К" * 501)).status_code == 422
    # на границе проверка проходит: загрузки нет — 404
    assert (await sub(client, *keys[:100])).status_code == 404
    assert (await sub(client, "К" * 500)).status_code == 404
