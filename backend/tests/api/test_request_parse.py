"""POST /requests/parse: черновик из формы Прил. 2 и сквозной сценарий до расчёта case_01."""

import time
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import RequestIn
from app.db.models import Request
from app.services.request_parse import SCAN_DETAIL
from app.services.xlsx import MAX_UPLOAD_BYTES
from tests.api.test_requests import (
    API,
    add_org_import,
    case_01,
    case_facts,
    login,
    seeded,  # noqa: F401  (фикстура)
)
from tests.fixtures import request_forms as rf

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
FILES = {
    "template.docx": (rf.template_docx, DOCX_MIME),
    "form.pdf": (rf.form_pdf, "application/pdf"),
}


async def upload(client: httpx.AsyncClient, name: str, data: bytes, mime: str) -> httpx.Response:
    return await client.post(f"{API}/requests/parse", files={"file": (name, data, mime)})


@pytest.mark.parametrize(
    ("role", "status"), [("admin", 200), ("calc_user", 200), ("viewer", 403), (None, 401)]
)
async def test_parse_roles(
    client: httpx.AsyncClient,
    seeded: None,  # noqa: F811
    db: AsyncSession,
    role: str | None,
    status: int,
) -> None:
    if role:
        await login(client, role)
    started = time.perf_counter()
    r = await upload(client, "form.pdf", rf.form_pdf(), "application/pdf")
    assert r.status_code == status, r.text
    if status == 200:
        assert time.perf_counter() - started <= 3
        body = r.json()
        assert body["params"] == rf.PARAMS and len(body["milestones"]) == 10
        assert body["request_date"] == rf.REQUEST_DATE and body["initiator"] == rf.INITIATOR
        assert body["unrecognized"] == [] and body["phases"] is None
    # запрос не создаётся
    assert (await db.execute(select(func.count()).select_from(Request))).scalar_one() == 0


@pytest.mark.parametrize(
    ("name", "data", "status", "detail"),
    [
        ("scan.pdf", rf.scan_pdf(), 422, SCAN_DETAIL),
        ("request.txt", b"P01 3", 422, "Поддерживаются только файлы DOCX и PDF"),
        ("request.xlsx", b"PK\x03\x04", 422, "Поддерживаются только файлы DOCX и PDF"),
        ("big.pdf", b"%PDF-" + b"0" * MAX_UPLOAD_BYTES, 413, "Размер файла превышает 10 МБ"),
    ],
    ids=["scan-pdf", "txt", "xlsx", "big-pdf"],  # стабильные nodeid для шардов, без байтов
)
async def test_parse_rejects(
    client: httpx.AsyncClient,
    seeded: None,  # noqa: F811
    name: str,
    data: bytes,
    status: int,
    detail: str,
) -> None:
    await login(client, "calc_user")
    r = await upload(client, name, data, "application/octet-stream")
    assert r.status_code == status, r.text
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["detail"] == detail


@pytest.mark.parametrize("name", list(FILES))
async def test_parse_then_create_and_calculate_case_01(
    client: httpx.AsyncClient,
    seeded: None,  # noqa: F811
    db: AsyncSession,
    name: str,
) -> None:
    """Пользователь загружает форму, отмечает фазы F1…F5 и сохраняет: итог 368 → 378."""
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text

    build, mime = FILES[name]
    r = await upload(client, name, build(), mime)
    assert r.status_code == 200, r.text
    draft = r.json()
    body: dict[str, Any] = {k: draft[k] for k in RequestIn.model_fields}
    body["params"] = draft["params"] | {f"F{i}": 1 for i in range(1, 6)}

    r = await client.post(f"{API}/requests", json=body)
    assert r.status_code == 201, r.text
    saved = r.json()
    assert saved["warnings"] == [] and saved["milestones"] == rf.expected_milestones()
    r = await client.post(f"{API}/requests/{saved['id']}/calculate")
    assert r.status_code == 201, r.text
    t = r.json()["totals"]
    assert (t["fact"], t["units_s0"], t["units_s1"], t["delta_units"]) == (368, 368, 378, 10)
