"""Ссылки на нормативные документы и схемы процесса (спринт 27): роли, контур, валидация
http(s), лимит 50, журнал без URL, сохранение при перезагрузке перечня. Данные синтетические."""

import copy
import json
import logging
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, ProcessLink
from tests.api.test_process_edit import DEV, MC, relogin
from tests.api.test_processes import login, upload
from tests.fixtures.process_forms import ROWS, make_process_xlsx

API = "/api/v1"
URL = "https://docs.example.test/regl/1.1?v=2#p3"
LINK = {"kind": "normative", "title": "Регламент стратегического управления", "url": URL}


def links_url(number: str) -> str:
    return f"{API}/processes/{number}/links"


async def add(
    client: httpx.AsyncClient, number: str, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.post(links_url(number), json=body, headers=headers)


async def listed(
    client: httpx.AsyncClient, number: str, headers: dict[str, str] = DEV
) -> list[dict[str, Any]]:
    r = await client.get(links_url(number), headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return list(r.json())


async def test_add_list_delete_and_roles(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    r = await add(client, "1.1.", LINK)
    assert r.status_code == 201, r.text
    first = r.json()
    assert set(first) == {"id", "kind", "title", "url", "created_at"}
    assert (first["kind"], first["title"], first["url"]) == ("normative", LINK["title"], URL)
    scheme = (
        await add(client, "1.1", {"kind": "scheme", "title": "  Схема  ", "url": "http://s.test/a"})
    ).json()
    assert scheme["title"] == "Схема"

    for who in ("viewer",):  # calc_user правит (ADR-22)
        await relogin(client, who)
        items = await listed(client, "1.1")
        # нормативные документы, затем схемы; внутри — по порядку добавления
        assert [i["id"] for i in items] == [first["id"], scheme["id"]]
        assert (await add(client, "1.1", LINK)).status_code == 403, who
        r = await client.delete(f"{links_url('1.1')}/{first['id']}", headers=DEV)
        assert r.status_code == 403, who
    assert await listed(client, "2.1") == []

    await relogin(client, "admin")
    r = await client.delete(f"{links_url('1.1')}/{first['id']}", headers=DEV)
    assert r.status_code == 204
    assert [i["id"] for i in await listed(client, "1.1")] == [scheme["id"]]
    # повторное удаление и ссылка другого процесса — 404
    assert (await client.delete(f"{links_url('1.1')}/{first['id']}")).status_code == 404
    assert (await client.delete(f"{links_url('2.1')}/{scheme['id']}")).status_code == 404
    assert (await client.delete(f"{links_url('1.1')}/0")).status_code == 422

    # журнал: факт и id ссылки, без URL и названия
    logs = list(
        (await db.execute(select(ChangeLog).where(ChangeLog.entity == "process"))).scalars()
    )
    assert sorted(c.comment or "" for c in logs) == sorted(
        [
            f"добавлена ссылка №{first['id']}",
            f"добавлена ссылка №{scheme['id']}",
            f"удалена ссылка №{first['id']}",
        ]
    )
    for c in logs:
        assert (c.field, c.entity_key, c.old_value, c.new_value) == ("link", "1.1", None, None)
        assert "example" not in (c.comment or "") and "s.test" not in (c.comment or "")


async def test_contour_isolation(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
) -> None:
    await login(client, "both_admin")
    for h in (DEV, MC):
        r = await client.post(
            f"{API}/imports/processes",
            files={"file": ("p.xlsx", make_process_xlsx(), "application/octet-stream")},
            headers=h,
        )
        assert r.status_code == 201
    dev = (await add(client, "1.1", LINK, DEV)).json()
    assert await listed(client, "1.1", MC) == []
    # ссылка другого контура — 404
    r = await client.delete(f"{links_url('1.1')}/{dev['id']}", headers=MC)
    assert r.status_code == 404
    assert len(await listed(client, "1.1", DEV)) == 1
    await relogin(client, "mc_admin")
    assert (await client.get(links_url("1.1"), headers=DEV)).status_code == 403
    assert (await add(client, "1.1", LINK, DEV)).status_code == 403
    # процесс вне перечня контура — 404
    assert (await client.get(links_url("9.9.9"), headers=MC)).status_code == 404
    assert (await add(client, "9.9.9", LINK, MC)).status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {**LINK, "url": "javascript:alert(1)"},
        {**LINK, "url": "ftp://files.test/a.pdf"},
        {**LINK, "url": "file:///etc/passwd"},
        {**LINK, "url": "https://?q=1"},
        {**LINK, "url": "docs.example.test/a"},
        {**LINK, "url": "https://user:secret@docs.example.test/"},
        {**LINK, "url": "https://docs.example.test/a b"},
        {**LINK, "url": "https://docs.example.test:99999/"},
        {**LINK, "url": "https://x.test/" + "a" * 2000},
        {**LINK, "url": ""},
        {**LINK, "title": ""},
        {**LINK, "title": "   "},
        {**LINK, "title": "x" * 301},
        {**LINK, "kind": "other"},
        {"kind": "scheme", "title": "Без ссылки"},
        {**LINK, "extra": 1},
    ],
)
async def test_validation_without_echo(
    client: httpx.AsyncClient, users: dict[str, str], body: dict[str, Any]
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    r = await add(client, "1.1", body)
    assert r.status_code == 422, r.text
    for value in (body.get("url"), body.get("title")):
        if value and len(value.strip()) > 3:
            assert value not in r.text
    assert "secret" not in r.text and "javascript" not in r.text
    assert await listed(client, "1.1") == []


async def test_limit_50(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    db.add_all(
        ProcessLink(
            contour="developer", process_number="1.1", kind="scheme", title=f"С{i}", url=URL
        )
        for i in range(49)
    )
    await db.commit()
    assert (await add(client, "1.1", LINK)).status_code == 201
    r = await add(client, "1.1", LINK)
    assert r.status_code == 422 and r.json()["detail"] == "У процесса не больше 50 ссылок"
    assert (await add(client, "2.1", LINK)).status_code == 201  # лимит — на процесс


async def test_links_survive_reimport(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    link = (await add(client, "3.1", LINK)).json()
    rows = [r for r in copy.deepcopy(ROWS[:10]) if r[0] != "3.1."]
    await upload(client, make_process_xlsx(rows), confirm=True)
    assert (await client.get(links_url("3.1"))).status_code == 404  # процесса нет в перечне
    await upload(client, make_process_xlsx())
    assert [i["id"] for i in await listed(client, "3.1")] == [link["id"]]


async def test_links_not_logged(
    client: httpx.AsyncClient, users: dict[str, str], caplog: pytest.LogCaptureFixture
) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    link = (await add(client, "1.1", LINK)).json()
    await add(client, "1.1", {**LINK, "url": "ftp://docs.example.test/"})
    await client.delete(f"{links_url('1.1')}/{link['id']}")
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert server and "docs.example.test" not in dump and LINK["title"] not in dump
