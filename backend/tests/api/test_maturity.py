"""Зрелость процессов (спринт 11): оценки с историей, оси паутинки, контуры, экспорт."""

import copy
from typing import Any

import httpx

from tests.api.conftest import PASSWORD
from tests.api.test_history import open_xlsx, raw_parts
from tests.api.test_processes import removal_confirmation
from tests.fixtures.process_forms import ROWS, SUPPORT, make_process_xlsx

API = "/api/v1"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
# перечень фикстуры: 1, 1.1, 1.1.1, 2, 2.1, 2.1.1, 2.1.1.1, 2.1.2, 3, 3.1 (+ строки-ошибки)


async def login(client: httpx.AsyncClient, who: str) -> None:
    await client.post(f"{API}/auth/logout")
    r = await client.post(f"{API}/auth/login", json={"login": who, "password": PASSWORD})
    assert r.status_code == 200, r.text


async def upload(
    client: httpx.AsyncClient,
    rows: list[list[Any]] | None = None,
    headers: Any = None,
    *,
    confirm: bool = False,
) -> None:
    """Загрузка перечня; confirm — с подтверждением удалений по предпросмотру (ADR-23)."""
    data = make_process_xlsx(rows)
    params = await removal_confirmation(client, data, headers) if confirm else {}
    files = {"file": ("bp.xlsx", data, XLSX)}
    r = await client.post(
        f"{API}/imports/processes", params=params, files=files, headers=headers or {}
    )
    assert r.status_code == 201, r.text


async def put(
    client: httpx.AsyncClient, number: str, level: Any, comment: str | None = None, **kw: Any
) -> httpx.Response:
    body: dict[str, Any] = {"level": level}
    if comment is not None:
        body["comment"] = comment
    return await client.put(f"{API}/processes/{number}/maturity", json=body, **kw)


async def axes(client: httpx.AsyncClient, parent: str | None = None, **kw: Any) -> Any:
    params = {"parent": parent} if parent else {}
    r = await client.get(f"{API}/maturity/processes", params=params, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def by_number(data: Any) -> dict[str, Any]:
    return {a["number"]: a for a in data["axes"]}


async def test_assess_and_history(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    r = await put(client, "1.1.", 2, "  Описан частично  ")
    assert r.status_code == 200, r.text
    first = r.json()
    assert first["number"] == "1.1" and first["level"] == 2
    assert first["level_name"] == "Повторяемый" and first["comment"] == "Описан частично"
    assert first["assessed_by"] == "admin" and first["assessed_at"]

    await login(client, "calc_user")
    second = (await put(client, "1.1", 3)).json()
    assert second["comment"] is None and second["assessed_by"] == "calc_user"

    await login(client, "viewer")
    hist = (await client.get(f"{API}/processes/1.1/maturity/history")).json()
    assert [(h["level"], h["assessed_by"]) for h in hist] == [(3, "calc_user"), (2, "admin")]
    assert (await client.get(f"{API}/processes/1.1")).json()["maturity_level"] == 3
    assert (await client.get(f"{API}/processes/1.1.1/maturity/history")).json() == []

    # запись в журнал изменений: было / стало
    audit = (await client.get(f"{API}/audit", params={"entity": "process_maturity"})).json()
    assert [(i["entity_key"], i["old_value"], i["new_value"]) for i in audit["items"]] == [
        ("1.1", "2", "3"),
        ("1.1", None, "2"),
    ]
    assert audit["items"][1]["comment"] == "Описан частично"


async def test_validation_and_not_found(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    for bad in (6, -1, "3", 2.5, None, True):
        assert (await put(client, "1.1", bad)).status_code == 422, bad
    r = await client.put(f"{API}/processes/1.1/maturity", json={"level": 1, "extra": 1})
    assert r.status_code == 422
    assert (await put(client, "1.1", 1, "x" * 2001)).status_code == 422
    assert (await put(client, "9.9", 1)).status_code == 404
    assert (await client.get(f"{API}/processes/9.9/maturity/history")).status_code == 404
    r = await client.get(f"{API}/maturity/processes", params={"parent": "9.9"})
    assert r.status_code == 404
    assert (await put(client, "0", 0)).status_code == 404  # номер вне перечня


async def test_roles(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    await login(client, "viewer")
    assert (await put(client, "1.1", 1)).status_code == 403
    assert (await client.get(f"{API}/processes/1.1/maturity/history")).json() == []
    assert (await client.get(f"{API}/maturity/levels")).json() == [
        {"level": 0, "name": "Не выполняется"},
        {"level": 1, "name": "Начальный"},
        {"level": 2, "name": "Повторяемый"},
        {"level": 3, "name": "Определённый"},
        {"level": 4, "name": "Управляемый"},
        {"level": 5, "name": "Оптимизируемый"},
    ]
    await client.post(f"{API}/auth/logout")
    assert (await client.get(f"{API}/maturity/levels")).status_code == 401


async def test_axes_average_and_coverage(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    empty = await axes(client)
    assert [a["number"] for a in empty["axes"]] == ["1.1", "2.1", "3.1"]
    assert empty["overall"] == {"avg": None, "assessed": 0, "total": 7}

    for number, level in [
        ("1.1", 2),
        ("1.1.1", 4),
        ("2.1.1", 1),
        ("2.1.1.1", 5),
        ("2.1.1.1", 3),  # переоценка: в среднее входит только текущая (3)
        ("2.1.2", 4),
        ("2", 0),  # корень-тип: не входит ни в одну ось 1-го уровня
    ]:
        assert (await put(client, number, level)).status_code == 200

    top = await axes(client)
    assert top["parent"] is None
    ax = by_number(top)
    # 1.1: (2 + 4) / 2 = 3.00, сама ось оценена и входит в среднее
    assert ax["1.1"] == {
        "number": "1.1",
        "name": "Стратегическое управление",
        "map_code": "А",
        "own_level": 2,
        "avg": 3.0,
        "assessed": 2,
        "total": 2,
    }
    # 2.1: поддерево 2.1, 2.1.1, 2.1.1.1, 2.1.2; оценены 1, 3, 4 -> 8 / 3 = 2.67; 2.1 — нет
    assert (ax["2.1"]["own_level"], ax["2.1"]["avg"]) == (None, 2.67)
    assert (ax["2.1"]["assessed"], ax["2.1"]["total"]) == (3, 4)
    # 3.1 — не оценено
    assert (ax["3.1"]["avg"], ax["3.1"]["assessed"], ax["3.1"]["total"]) == (None, 0, 1)
    # итог — объединение поддеревьев осей: 2 + 4 + 1 + 3 + 4 = 14 / 5 = 2.80; «2» не входит
    assert top["overall"] == {"avg": 2.8, "assessed": 5, "total": 7}

    # проваливание в 2.1: оси — непосредственные дети
    sub = await axes(client, "2.1.")
    assert sub["parent"] == {"number": "2.1", "name": "Девелопмент"}
    sx = by_number(sub)
    assert list(sx) == ["2.1.1", "2.1.2"]
    assert (sx["2.1.1"]["own_level"], sx["2.1.1"]["avg"], sx["2.1.1"]["total"]) == (1, 2.0, 2)
    assert (sx["2.1.2"]["avg"], sx["2.1.2"]["assessed"]) == (4.0, 1)
    # итог проваливания = значение оси 2.1 на уровне выше
    assert sub["overall"] == {"avg": 2.67, "assessed": 3, "total": 4}

    # с parent итог включает сам parent: «2» (0) + 1 + 3 + 4 = 8 / 4 = 2.00
    assert (await axes(client, "2"))["overall"] == {"avg": 2.0, "assessed": 4, "total": 5}
    # лист — осей нет
    leaf = await axes(client, "2.1.1.1")
    assert leaf["axes"] == [] and leaf["overall"] == {"avg": 3.0, "assessed": 1, "total": 1}


async def test_maturity_level_in_list_and_tree(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    await put(client, "2.1.1", 4)
    listed = (await client.get(f"{API}/processes")).json()
    levels = {p["number"]: p["maturity_level"] for p in listed}
    assert levels["2.1.1"] == 4 and levels["1.1"] is None

    tree = (await client.get(f"{API}/processes/tree")).json()
    node = tree[1]["children"][0]["children"][0]
    assert node["number"] == "2.1.1" and node["maturity_level"] == 4
    assert tree[1]["maturity_level"] is None


async def test_assessments_survive_reimport(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    await put(client, "1.1", 2)
    await put(client, "3.1", 5)
    rows = [r for r in copy.deepcopy(ROWS[:10]) if r[0] != "3.1."]
    await upload(client, rows, confirm=True)
    # 3.1 нет в перечне: оценка хранится, но в API не участвует
    assert (await client.get(f"{API}/processes/3.1/maturity/history")).status_code == 404
    top = await axes(client)
    assert "3.1" not in by_number(top)
    assert top["overall"] == {"avg": 2.0, "assessed": 1, "total": 6}
    assert (await client.get(f"{API}/processes/1.1")).json()["maturity_level"] == 2

    await upload(client)  # номер вернулся — вернулась и оценка
    assert (await client.get(f"{API}/processes/3.1")).json()["maturity_level"] == 5
    assert by_number(await axes(client))["3.1"]["avg"] == 5.0


async def test_contour_isolation(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "both_admin")
    await upload(client, headers=MC)
    await upload(client, headers=DEV)
    assert (await put(client, "1.1", 4, headers=MC)).status_code == 200

    dev = (await client.get(f"{API}/processes/1.1", headers=DEV)).json()
    assert dev["maturity_level"] is None
    assert (await client.get(f"{API}/processes/1.1/maturity/history", headers=DEV)).json() == []
    assert (await axes(client, headers=DEV))["overall"]["assessed"] == 0
    assert (await axes(client, headers=MC))["overall"] == {"avg": 4.0, "assessed": 1, "total": 7}
    audit = await client.get(f"{API}/audit", params={"entity": "process_maturity"}, headers=DEV)
    assert audit.json()["total"] == 0

    await login(client, "mc_viewer")
    assert (await put(client, "1.1", 1, headers=MC)).status_code == 403
    assert (await put(client, "1.1", 1, headers=DEV)).status_code == 403


async def test_export_xlsx(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    rows = copy.deepcopy(ROWS[:10])
    # «=…» openpyxl фикстуры записал бы формулой: берём остальные опасные префиксы
    rows.append(["3.2.", "+cmd|' /C calc'!A0", SUPPORT, None, None, None, None, None,
                 None, None, "@x", None])  # fmt: skip
    await upload(client, rows)
    await put(client, "1.1", 2)
    await put(client, "1.1.1", 3)

    await login(client, "viewer")
    r = await client.get(f"{API}/maturity/processes/export/xlsx")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == XLSX
    assert "Zrelost__protsessov.xlsx" in r.headers["content-disposition"]
    ws = open_xlsx(r.content).active
    values = [[c.value for c in row] for row in ws.iter_rows()]
    assert values[0] == [
        "№ БП",
        "Бизнес-процесс",
        "Код по карте БП",
        "Оценка процесса",
        "Уровень процесса",
        "Средний уровень",
        "Оценено",
        "Всего",
    ]
    assert values[1] == ["1.1", "Стратегическое управление", "А", 2, "Повторяемый", 2.5, 2, 2]
    assert values[3][0] == "3.1" and values[3][5] == "не оценено"
    assert values[4][:3] == ["3.2", "+cmd|' /C calc'!A0", "@x"]
    for col in (2, 3):
        cell = ws.cell(row=5, column=col)
        assert cell.data_type == "s" and cell.quotePrefix
    assert "<f>" not in raw_parts(r.content)
    assert values[-1][0] == "ИТОГО" and values[-1][5:] == [2.5, 2, 8]

    r = await client.get(f"{API}/maturity/processes/export/xlsx", params={"parent": "1.1"})
    assert r.status_code == 200
    assert [row[0] for row in open_xlsx(r.content).active.iter_rows(values_only=True)] == [
        "№ БП",
        "1.1.1",
        "ИТОГО",
    ]
