"""Схема процесса — файл BPMN или PDF (спринт 53): роли, контур, замена, удаление, лимит,
журнал и логи без имени файла и подписей. Данные синтетические."""

import logging
from urllib.parse import quote

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, ProcessDiagram
from app.services.process_import import fingerprint
from app.services.xlsx import MAX_UPLOAD_BYTES
from tests.api.test_process_edit import DEV, MC, relogin
from tests.api.test_processes import login, upload
from tests.fixtures.process_forms import make_process_xlsx
from tests.unit.test_process_diagrams import BPMN_OK, PDF

API = "/api/v1"
NUM = "9"
NAME = "Синт схема 1.bpmn"
NO_PROCESS = "Бизнес-процесс не найден"
NOT_LOADED = "Схема не загружена"


def url(number: str = NUM, tail: str = "") -> str:
    return f"{API}/processes/{number}/diagram{tail}"


async def create_process(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> None:
    body = {"number": NUM, "name": "Синт-процесс", "parent_number": ""}
    r = await client.post(f"{API}/processes", json=body, headers=headers)
    assert r.status_code == 201, r.text


async def put(
    client: httpx.AsyncClient,
    name: str = NAME,
    data: bytes = BPMN_OK,
    number: str = NUM,
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    return await client.post(
        url(number), files={"file": (name, data, "application/octet-stream")}, headers=headers
    )


async def count(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(ProcessDiagram))).scalar_one()


async def test_upload_read_replace_delete(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await create_process(client)
    for who in ("admin", "calc_user"):
        await relogin(client, who)
        r = await put(client)
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        meta = r.json()
        assert set(meta) == {"kind", "filename", "size", "uploaded_at", "uploaded_by"}
        assert (meta["kind"], meta["filename"], meta["size"]) == ("bpmn", NAME, len(BPMN_OK))
        assert meta["uploaded_by"] == who
        assert (await client.get(url(), headers=DEV)).json() == meta

    r = await client.get(url(tail="/file"), headers=DEV)
    assert r.status_code == 200 and r.content == BPMN_OK
    assert r.headers["content-type"].startswith("application/xml")
    assert f"filename*=UTF-8''{quote(NAME, safe='')}" in r.headers["content-disposition"]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["cache-control"] == "no-store"

    r = await put(client, "s.pdf", PDF)
    assert r.status_code == 200 and r.json()["kind"] == "pdf"
    assert await count(db) == 1
    r = await client.get(url(tail="/file"), headers=DEV)
    assert r.content == PDF and r.headers["content-type"] == "application/pdf"

    assert (await client.delete(url(), headers=DEV)).status_code == 204
    for tail in ("", "/file"):
        r = await client.get(url(tail=tail), headers=DEV)
        assert r.status_code == 404 and r.json()["detail"] == NOT_LOADED
    assert (await client.delete(url(), headers=DEV)).status_code == 404
    assert await count(db) == 0


async def test_viewer_reads_only(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await create_process(client)
    await relogin(client, "viewer")
    assert (await client.get(url(), headers=DEV)).status_code == 404
    assert (await put(client)).status_code == 403
    assert (await client.delete(url(), headers=DEV)).status_code == 403
    await relogin(client, "admin")
    assert (await put(client)).status_code == 200
    await relogin(client, "viewer")
    assert (await client.get(url(), headers=DEV)).status_code == 200
    assert (await client.get(url(tail="/file"), headers=DEV)).status_code == 200
    assert (await put(client, "s.pdf", PDF)).status_code == 403
    assert (await client.delete(url(), headers=DEV)).status_code == 403
    assert await count(db) == 1


async def test_unknown_process_and_contour_isolation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await create_process(client)
    assert (await put(client)).status_code == 200
    for method, tail in (("GET", ""), ("GET", "/file"), ("DELETE", "")):
        r = await client.request(method, url("8", tail), headers=DEV)
        assert r.status_code == 404 and r.json()["detail"] == NO_PROCESS
    assert (await put(client, number="8")).json()["detail"] == NO_PROCESS
    # контур mc: процесса с таким номером нет, затем есть — схемы всё равно нет
    assert (await client.get(url(), headers=MC)).json()["detail"] == NO_PROCESS
    await create_process(client, MC)
    for tail in ("", "/file"):
        r = await client.get(url(tail=tail), headers=MC)
        assert r.status_code == 404 and r.json()["detail"] == NOT_LOADED
    assert (await client.delete(url(), headers=MC)).status_code == 404
    assert await count(db) == 1


async def test_survives_branch_deletion(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Таблица без FK на processes: схема остаётся после удаления ветки и снова видна, когда
    процесс с этим номером появляется (здесь — загрузкой перечня)."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    leaf = "3.1"
    assert (await put(client, number=leaf)).status_code == 200
    params = {"expected": fingerprint([leaf])}
    r = await client.delete(f"{API}/processes/{leaf}", params=params, headers=DEV)
    assert r.status_code == 204, r.text
    assert await count(db) == 1
    assert (await client.get(url(leaf), headers=DEV)).json()["detail"] == NO_PROCESS
    await upload(client, make_process_xlsx())
    r = await client.get(url(leaf), headers=DEV)
    assert r.status_code == 200 and r.json()["filename"] == NAME


async def test_diagram_number_is_history_of_deleted_process(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Номер со схемой — собственная история удалённого процесса (ADR-41): процесс из Excel
    без правок удалён — номер не предлагается, ручное создание — 409; impact считает схемы."""
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    leaf = "3.1"
    assert (await put(client, number=leaf)).status_code == 200
    r = await client.get(f"{API}/processes/{leaf}/impact", headers=DEV)
    assert r.status_code == 200 and r.json()["diagrams"] == 1 and r.json()["edits"] == 0
    assert (await client.get(f"{API}/processes/3/impact", headers=DEV)).json()["diagrams"] == 1
    params = {"expected": fingerprint([leaf])}
    r = await client.delete(f"{API}/processes/{leaf}", params=params, headers=DEV)
    assert r.status_code == 204, r.text
    r = await client.get(f"{API}/processes/next-number", params={"parent": "3"}, headers=DEV)
    assert r.json()["number"] == "3.2"
    body = {"number": leaf, "name": "Синт-другой процесс"}
    r = await client.post(f"{API}/processes", json=body, headers=DEV)
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == (
        f"У номера {leaf} есть история удалённого процесса — выберите другой номер"
    )


async def test_validation_errors(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    await create_process(client)
    r = await put(client, "Синт-секрет.bpmn", PDF)
    assert r.status_code == 422
    assert r.json()["detail"] == (
        "Допускаются файлы BPMN (.bpmn) и PDF; содержимое должно соответствовать расширению"
    )
    assert "Синт-секрет" not in r.text
    r = await put(client, "s.pdf", b"x" * (MAX_UPLOAD_BYTES + 1))
    assert r.status_code == 413
    assert await count(db) == 0


async def test_journal_and_logs_have_no_filename(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await login(client, "admin")
    await create_process(client)
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    assert (await put(client)).status_code == 200
    assert (await put(client, "Синт-ошибка.bpmn", PDF)).status_code == 422
    assert (await client.delete(url(), headers=DEV)).status_code == 204
    rows = (
        (
            await db.execute(
                select(ChangeLog)
                .where(ChangeLog.entity == "process", ChangeLog.field.like("diagram_%"))
                .order_by(ChangeLog.id)
            )
        )
        .scalars()
        .all()
    )
    assert [(r.field, r.old_value, r.new_value) for r in rows] == [
        ("diagram_upload", None, "bpmn"),
        ("diagram_delete", "bpmn", None),
    ]
    for r in rows:
        assert r.entity_key == NUM and r.comment is None
    text = caplog.text
    assert "process_diagram_upload" in text and "process_diagram_delete" in text
    for secret in ("Синт схема", "Синт-ошибка", "Синт-задача", ".bpmn"):
        assert secret not in text
