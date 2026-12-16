import copy
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Process
from tests.api.conftest import PASSWORD
from tests.fixtures.process_forms import MAIN, OWNER_B, ROWS, make_process_xlsx

API = "/api/v1"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FILE = "Функциональная_матрица-25092026.xlsx"


async def login(client: httpx.AsyncClient, role: str) -> None:
    r = await client.post(f"{API}/auth/login", json={"login": role, "password": PASSWORD})
    assert r.status_code == 200


async def removal_confirmation(
    client: httpx.AsyncClient, data: bytes, headers: Any = None
) -> dict[str, str]:
    """?confirm_removed= загрузки с удалениями (ADR-23): отпечаток из предпросмотра."""
    r = await client.post(
        f"{API}/imports/processes",
        params={"dry_run": "true"},
        files={"file": ("p.xlsx", data, XLSX)},
        headers=headers or {},
    )
    assert r.status_code == 200, r.text
    fp = r.json()["removed_fingerprint"]
    return {"confirm_removed": fp} if fp else {}


async def upload(
    client: httpx.AsyncClient, data: bytes, name: str = FILE, *, confirm: bool = False
) -> httpx.Response:
    """Загрузка перечня; confirm — с подтверждением удалений по предпросмотру."""
    params = await removal_confirmation(client, data) if confirm else {}
    return await client.post(
        f"{API}/imports/processes", params=params, files={"file": (name, data, XLSX)}
    )


async def test_import_and_repeat_without_changes(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    r1 = await upload(client, make_process_xlsx())
    assert r1.status_code == 201, r1.text
    b1 = r1.json()
    assert b1["rows_count"] == 10
    rep = b1["report"]
    assert len(rep["new"]) == 10 and rep["removed"] == [] and rep["changed"] == []
    assert rep["unchanged"] == 0
    assert [e["error"] for e in rep["errors"]] == ["Нет № БП", "Повтор № БП", "Некорректный № БП"]

    r2 = await upload(client, make_process_xlsx())
    rep2 = r2.json()["report"]
    assert rep2["new"] == [] and rep2["removed"] == [] and rep2["changed"] == []
    assert rep2["unchanged"] == 10
    assert (await db.execute(select(func.count()).select_from(Process))).scalar_one() == 10

    hist = await client.get(f"{API}/imports/processes")
    assert hist.status_code == 200
    assert [i["id"] for i in hist.json()] == [r2.json()["id"], b1["id"]]


async def test_reimport_new_removed_changed(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    rows: list[list[Any]] = copy.deepcopy(ROWS[:10])
    rows = [r for r in rows if r[0] != "3.1."]  # удалён
    rows[1][5] = "Синт-Владелец Г.Г."  # 1.1: сменился владелец
    rows.append(["3.2.", "Новый процесс", "Обеспечивающие бизнес-процессы", None, None, None,
                 None, None, None, None, "Ц", None])  # fmt: skip
    # удаление без подтверждения по предпросмотру — 409, ничего не записано
    r = await upload(client, make_process_xlsx(rows))
    assert r.status_code == 409, r.text
    assert (await client.get(f"{API}/processes/3.1")).status_code == 200
    r = await upload(client, make_process_xlsx(rows), confirm=True)
    assert r.status_code == 201, r.text
    rep = r.json()["report"]
    assert rep["new"] == [{"number": "3.2", "name": "Новый процесс"}]
    assert rep["removed"] == [{"number": "3.1", "name": "Персонал"}]
    assert rep["changed"] == [
        {"number": "1.1", "name": "Стратегическое управление", "fields": ["owner"]}
    ]
    assert rep["unchanged"] == 8 and rep["errors"] == []
    assert (await client.get(f"{API}/processes/3.1")).status_code == 404


async def test_list_filters_detail(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await client.post(f"{API}/auth/logout")
    await login(client, "viewer")

    all_ = (await client.get(f"{API}/processes")).json()
    assert [p["number"] for p in all_][:3] == ["1", "1.1", "1.1.1"]

    def nums(r: httpx.Response) -> list[str]:
        assert r.status_code == 200, r.text
        return [p["number"] for p in r.json()]

    assert nums(await client.get(f"{API}/processes", params={"kind": MAIN})) == [
        "2", "2.1", "2.1.1", "2.1.1.1", "2.1.2",
    ]  # fmt: skip
    assert nums(await client.get(f"{API}/processes", params={"business_unit": "Строители"})) == [
        "2.1.1", "2.1.1.1",
    ]  # fmt: skip
    # 1.1 — пометка только у методолога: флага нет, но поле в clarify_fields
    assert nums(await client.get(f"{API}/processes", params={"needs_clarification": "true"})) == [
        "2.1.2"
    ]
    flags = await client.get(f"{API}/processes", params={"needs_clarification": "false"})
    assert "1.1" in nums(flags) and "2.1.2" not in nums(flags)
    marks = {p["number"]: p["clarify_fields"] for p in all_}
    assert marks["1.1"] == ["methodologist"] and marks["2.1.2"] == ["owner"]
    assert marks["1"] == []
    assert (await client.get(f"{API}/processes/1.1")).json()["clarify_fields"] == ["methodologist"]
    q = f"{API}/processes"
    assert nums(await client.get(q, params={"q": "Д.9*"})) == ["2.1.1.1"]  # код карты
    assert nums(await client.get(q, params={"q": "2.1.2."})) == ["2.1.2"]  # номер с точкой
    assert nums(await client.get(q, params={"q": "стратег"})) == ["1.1", "1.1.1"]  # название
    assert set(nums(await client.get(q, params={"q": OWNER_B}))) == {
        "2.1", "2.1.1", "2.1.1.1",
    }  # fmt: skip
    assert nums(await client.get(q, params={"q": "100%"})) == []

    d = await client.get(f"{API}/processes/2.1.1")
    assert d.status_code == 200
    body = d.json()
    assert body["map_code"] == "Д.2–Д.6" and body["parent_number"] == "2.1"
    assert body["responsible_unit"] == "Стройка\nучасток 1"
    assert (await client.get(f"{API}/processes/2.1.1.")).json()["number"] == "2.1.1"
    nf = await client.get(f"{API}/processes/9.9.9")
    assert nf.status_code == 404
    assert nf.headers["content-type"].startswith("application/problem+json")


async def test_tree(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await client.post(f"{API}/auth/logout")
    await login(client, "calc_user")
    tree = (await client.get(f"{API}/processes/tree")).json()
    assert [n["number"] for n in tree] == ["1", "2", "3"]
    two = tree[1]
    assert [c["number"] for c in two["children"]] == ["2.1"]
    one_one = tree[0]["children"][0]
    assert one_one["number"] == "1.1" and one_one["clarify_fields"] == ["methodologist"]
    assert one_one["needs_clarification"] is False
    lvl3 = two["children"][0]["children"]
    assert [c["number"] for c in lvl3] == ["2.1.1", "2.1.2"]
    assert [c["number"] for c in lvl3[0]["children"]] == ["2.1.1.1"]
    assert lvl3[0]["children"][0]["children"] == []


async def test_import_roles_and_validation(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "viewer")  # calc_user загружает (ADR-22)
    assert (await upload(client, make_process_xlsx())).status_code == 403
    await client.post(f"{API}/auth/logout")
    await login(client, "admin")
    r = await client.post(f"{API}/imports/processes", files={"file": ("a.csv", b"x", "text/csv")})
    assert r.status_code == 400
    big = b"0" * (10 * 1024 * 1024 + 1)
    assert (await upload(client, big)).status_code == 413
    only_errors = make_process_xlsx([[None, "Без номера"] + [None] * 10])
    r = await upload(client, only_errors)
    assert r.status_code == 422
    # неудачная загрузка не затирает перечень и не попадает в историю
    assert (await client.get(f"{API}/imports/processes")).json() == []


async def test_process_responses_are_not_cached(client: httpx.AsyncClient, users: dict[str, str]):
    """Владелец, менеджер, методолог процесса — свободный текст, может содержать ФИО
    (pii.md): ответы /processes — no-store, в т.ч. ошибки."""
    await login(client, "admin")
    r = await upload(client, make_process_xlsx())
    assert r.status_code == 201, r.text
    await login(client, "viewer")
    number = (await client.get(f"{API}/processes")).json()[0]["number"]
    for path in ("processes", "processes/tree", f"processes/{number}", "processes/9.9.9"):
        r = await client.get(f"{API}/{path}")
        assert r.headers["cache-control"] == "no-store", path
