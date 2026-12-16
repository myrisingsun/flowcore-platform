"""ИТ-зрелость (спринт 12): справочник ИТ-систем, касание функционала, импорт, ИТ-оценка
процесса с историей, оси паутинки, контуры, журнал, экспорт. Данные синтетические."""

import copy
import io
from typing import Any

import httpx
from openpyxl import Workbook

from tests.api.test_history import open_xlsx, raw_parts
from tests.api.test_maturity import DEV, MC, XLSX, by_number, login, upload
from tests.fixtures.process_forms import ROWS

API = "/api/v1"
# перечень фикстуры: 1, 1.1, 1.1.1, 2, 2.1, 2.1.1, 2.1.1.1, 2.1.2, 3, 3.1


async def create(client: httpx.AsyncClient, name: str, **kw: Any) -> dict[str, Any]:
    headers = kw.pop("headers", None) or {}
    r = await client.post(f"{API}/it-systems", json={"name": name, **kw}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def put_it(
    client: httpx.AsyncClient,
    number: str,
    automation: Any,
    ids: list[int] | None = None,
    comment: str | None = None,
    **kw: Any,
) -> httpx.Response:
    body: dict[str, Any] = {"automation": automation, "it_system_ids": ids or []}
    if comment is not None:
        body["comment"] = comment
    return await client.put(f"{API}/processes/{number}/it", json=body, **kw)


async def it_axes(client: httpx.AsyncClient, parent: str | None = None, **kw: Any) -> Any:
    params = {"parent": parent} if parent else {}
    r = await client.get(f"{API}/maturity/it", params=params, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def systems_xlsx(rows: list[list[Any]], headers: list[str] | None = None) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "ИТ-системы"
    ws.append(["Справочник ИТ-систем (синтетика)"])
    ws.append(
        headers
        or [
            "Наименование",
            "Производитель/Вендор",
            "Тип",
            "Описание",
            "Владелец",
            "Процессы",
        ]  # fmt: skip
    )
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def import_systems(client: httpx.AsyncClient, data: bytes, **kw: Any) -> httpx.Response:
    files = {"file": ("it.xlsx", data, XLSX)}
    return await client.post(f"{API}/imports/it-systems", files=files, **kw)


async def test_it_system_crud_and_roles(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    s = await create(client, "  Синт-ERP  ", vendor="Синт-Вендор", kind="ERP", owner="")
    assert s["name"] == "Синт-ERP" and s["owner"] is None and s["is_active"] is True
    assert (s["processes_count"], s["functions"], s["used_in"]) == (0, [], [])
    r = await client.post(f"{API}/it-systems", json={"name": "синт-erp"})
    assert r.status_code == 409  # уникальность без учёта регистра
    assert (await client.post(f"{API}/it-systems", json={"name": " "})).status_code == 422
    assert (await client.post(f"{API}/it-systems", json={"name": "X", "x": 1})).status_code == 422
    other = await create(client, "Синт-CRM")

    r = await client.patch(f"{API}/it-systems/{s['id']}", json={"kind": "", "vendor": "В2"})
    assert r.status_code == 200 and (r.json()["kind"], r.json()["vendor"]) == (None, "В2")
    r = await client.patch(f"{API}/it-systems/{s['id']}", json={"name": "СИНТ-CRM"})
    assert r.status_code == 409
    assert (
        await client.patch(f"{API}/it-systems/{s['id']}", json={"name": None})
    ).status_code == 422
    assert (await client.get(f"{API}/it-systems/999999")).status_code == 404

    listed = (await client.get(f"{API}/it-systems")).json()
    assert [x["name"] for x in listed] == ["Синт-CRM", "Синт-ERP"]
    assert [
        x["name"] for x in (await client.get(f"{API}/it-systems", params={"q": "В2"})).json()
    ] == ["Синт-ERP"]

    await login(client, "viewer")  # calc_user правит (ADR-22)
    assert (await client.post(f"{API}/it-systems", json={"name": "Y"})).status_code == 403
    assert (await client.delete(f"{API}/it-systems/{other['id']}")).status_code == 403
    await login(client, "viewer")
    assert (await client.get(f"{API}/it-systems/{other['id']}")).json()["name"] == "Синт-CRM"

    # без связей — удаление
    await login(client, "admin")
    r = await client.delete(f"{API}/it-systems/{other['id']}")
    assert r.json() == {"id": other["id"], "deleted": True, "is_active": False}
    assert (await client.get(f"{API}/it-systems/{other['id']}")).status_code == 404

    audit = (await client.get(f"{API}/audit", params={"entity": "it_system"})).json()
    assert [(i["field"], i["old_value"], i["new_value"]) for i in audit["items"]] == [
        ("deleted", "Синт-CRM", None),
        ("kind", "ERP", None),
        ("vendor", "Синт-Вендор", "В2"),
        ("created", None, "Синт-CRM"),
        ("created", None, "Синт-ERP"),
    ]


async def test_functions_and_deactivation(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    s = await create(client, "Синт-ERP")
    url = f"{API}/it-systems/{s['id']}/functions"
    body = [{"process_number": "2.1.1.", "note": " Сметы "}, {"process_number": "1.1"}]
    r = await client.put(url, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["processes_count"] == 2
    assert out["functions"] == [
        {"process_number": "1.1", "process_name": "Стратегическое управление", "note": None},
        {"process_number": "2.1.1", "process_name": "Строительство объекта", "note": "Сметы"},
    ]
    assert (await client.put(url, json=[{"process_number": "9.9"}])).status_code == 422
    dup = [{"process_number": "1.1"}, {"process_number": "1.1."}]
    assert (await client.put(url, json=dup)).status_code == 422
    await login(client, "viewer")  # calc_user правит (ADR-22)
    assert (await client.put(url, json=[])).status_code == 403

    # есть связи — DELETE деактивирует
    await login(client, "admin")
    r = await client.delete(f"{API}/it-systems/{s['id']}")
    assert r.json() == {"id": s["id"], "deleted": False, "is_active": False}
    got = (await client.get(f"{API}/it-systems/{s['id']}")).json()
    assert got["is_active"] is False and got["processes_count"] == 2
    listed = (await client.get(f"{API}/it-systems", params={"active": "true"})).json()
    assert listed == []
    audit = (await client.get(f"{API}/audit", params={"entity": "it_system"})).json()["items"]
    assert (audit[0]["field"], audit[0]["old_value"], audit[0]["new_value"]) == (
        "is_active",
        "True",
        "False",
    )
    assert (audit[1]["field"], audit[1]["old_value"], audit[1]["new_value"]) == (
        "functions",
        None,
        "1.1; 2.1.1",
    )


async def test_import_systems(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    existing = await create(client, "Синт-ERP", vendor="Старый")
    await client.put(
        f"{API}/it-systems/{existing['id']}/functions",
        json=[{"process_number": "2.1", "note": "Заметка"}],
    )
    data = systems_xlsx(
        [
            ["синт-erp", "Синт-Вендор", "ERP", None, None, "2.1.; 3.1, 9.9"],
            ["Синт-ЭДО", None, "ЭДО", "Документооборот", "Синт-Отдел", "1.1"],
            [None, "без имени", None, None, None, None],
            ["Синт-ЭДО", None, None, None, None, None],
            ["Синт-Excel", None, None, None, None, None],
        ]
    )
    await login(client, "viewer")  # calc_user загружает (ADR-22)
    assert (await import_systems(client, data)).status_code == 403
    await login(client, "admin")
    r = await import_systems(client, data)
    assert r.status_code == 201, r.text
    rep = r.json()
    assert [n["name"] for n in rep["new"]] == ["Синт-ЭДО", "Синт-Excel"]
    assert rep["updated"] == [
        {
            "id": existing["id"],
            "name": "синт-erp",
            "fields": ["name", "vendor", "kind", "functions"],
        }
    ]
    assert rep["unchanged"] == 0
    assert [(e["row"], e["error"]) for e in rep["errors"]] == [
        (3, "Нет в перечне процессов: 9.9"),
        (5, "Нет наименования"),
        (6, "Повтор наименования"),
    ]
    erp = (await client.get(f"{API}/it-systems/{existing['id']}")).json()
    assert erp["vendor"] == "Синт-Вендор"
    assert [(f["process_number"], f["note"]) for f in erp["functions"]] == [
        ("2.1", "Заметка"),  # заметка у оставшегося номера сохранилась
        ("3.1", None),
    ]
    # повторная загрузка того же файла — без изменений
    rep2 = (await import_systems(client, data)).json()
    assert (rep2["new"], rep2["updated"], rep2["unchanged"]) == ([], [], 3)

    # без колонки «Процессы» касание функционала не меняется
    r = await import_systems(client, systems_xlsx([["Синт-ERP"]], headers=["Наименование"]))
    assert r.json()["updated"][0]["fields"] == ["name"]
    assert (await client.get(f"{API}/it-systems/{existing['id']}")).json()["processes_count"] == 2

    bad = systems_xlsx([["x"]], headers=["Что-то"])
    assert (await import_systems(client, bad)).status_code == 422
    files = {"file": ("it.xls", b"123", XLSX)}
    assert (await client.post(f"{API}/imports/it-systems", files=files)).status_code == 400

    await login(client, "viewer")
    r = await client.get(f"{API}/imports/it-systems/template")
    assert r.status_code == 200 and r.headers["content-type"] == XLSX
    rows = list(open_xlsx(r.content).active.iter_rows(values_only=True))
    assert rows == [
        ("Наименование", "Производитель/Вендор", "Тип", "Описание", "Владелец", "Процессы")
    ]


async def test_assess_history_and_journal(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    erp = await create(client, "Синт-ERP")
    edo = await create(client, "Синт-ЭДО")
    r = await put_it(client, "2.1.1.", 2, [edo["id"], erp["id"], erp["id"]], "  Частично  ")
    assert r.status_code == 200, r.text
    assert r.json() | {"assessed_at": None} == {
        "number": "2.1.1",
        "automation": 2,
        "automation_name": "Ограниченный",
        "zone": "low",
        "comment": "Частично",
        "systems": [{"id": erp["id"], "name": "Синт-ERP"}, {"id": edo["id"], "name": "Синт-ЭДО"}],
        "assessed_by": "admin",
        "assessed_at": None,
    }
    await login(client, "calc_user")
    r = await put_it(client, "2.1.1", 3, [erp["id"]])
    assert r.json()["systems"] == [{"id": erp["id"], "name": "Синт-ERP"}]
    assert (await put_it(client, "2.1.1", 3, [erp["id"]])).status_code == 200  # набор тот же

    await login(client, "viewer")
    assert (await put_it(client, "2.1.1", 1)).status_code == 403
    hist = (await client.get(f"{API}/processes/2.1.1/it/history")).json()
    assert [(h["automation"], h["assessed_by"]) for h in hist] == [
        (3, "calc_user"),
        (3, "calc_user"),
        (2, "admin"),
    ]
    assert "systems" not in hist[0]
    assert [(h["automation_name"], h["zone"]) for h in hist] == [
        ("Средний", "ok"),
        ("Средний", "ok"),
        ("Ограниченный", "low"),
    ]
    p = (await client.get(f"{API}/processes/2.1.1")).json()
    assert p["it_automation"] == 3 and p["it_systems"] == [{"id": erp["id"], "name": "Синт-ERP"}]
    assert p["it_level"] is None  # поле перечня «Уровень обеспечения ИТ» не затронуто
    assert p["it_comment"] == hist[0]["comment"]  # комментарий текущей оценки
    assert (await client.get(f"{API}/it-systems/{erp['id']}")).json()["used_in"] == ["2.1.1"]

    audit = (await client.get(f"{API}/audit", params={"entity": "process_it"})).json()["items"]
    assert [(i["field"], i["old_value"], i["new_value"]) for i in audit] == [
        ("automation", "3", "3"),
        ("systems", "Синт-ERP; Синт-ЭДО", "Синт-ERP"),
        ("automation", "2", "3"),
        ("systems", None, "Синт-ERP; Синт-ЭДО"),
        ("automation", None, "2"),
    ]
    assert audit[-1]["comment"] == "Частично"

    # удаление системы с выбором в процессе — деактивация; неактивную выбрать нельзя
    await login(client, "admin")
    assert (await client.delete(f"{API}/it-systems/{erp['id']}")).json()["deleted"] is False
    r = await put_it(client, "1.1", 1, [erp["id"]])
    assert r.status_code == 422 and str(erp["id"]) in r.json()["detail"]


async def test_validation(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    for bad in (0, 6, -1, "2", 1.5, None, True):
        assert (await put_it(client, "1.1", bad)).status_code == 422, bad
    r = await client.put(f"{API}/processes/1.1/it", json={"automation": 1, "extra": 1})
    assert r.status_code == 422
    assert (await put_it(client, "1.1", 1, [999999])).status_code == 422
    assert (await put_it(client, "1.1", 1, comment="x" * 2001)).status_code == 422
    assert (await put_it(client, "9.9", 1)).status_code == 404
    assert (await client.get(f"{API}/processes/9.9/it/history")).status_code == 404
    assert (await client.get(f"{API}/maturity/it", params={"parent": "9.9"})).status_code == 404
    r = await put_it(client, "1.1", 5)
    assert r.status_code == 200 and (r.json()["automation_name"], r.json()["zone"]) == (
        "Высокий",
        "high",
    )
    assert (await put_it(client, "1.1", 1)).json()["zone"] == "low"


async def test_methodology_levels(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "viewer")
    m = (await client.get(f"{API}/maturity/it/levels")).json()
    assert m["intro"].startswith("Оценка уровня автоматизации и целевого состояния")
    assert [(lv["level"], lv["name"], lv["zone"], lv["zone_name"]) for lv in m["levels"]] == [
        (1, "Начальный", "low", "Недостаточно"),
        (2, "Ограниченный", "low", "Недостаточно"),
        (3, "Средний", "ok", "Эффективно"),
        (4, "Расширенный", "ok", "Эффективно"),
        (5, "Высокий", "high", "Избыточно"),
    ]
    assert m["levels"][0] == {
        "level": 1,
        "name": "Начальный",
        "zone": "low",
        "zone_name": "Недостаточно",
        "description": (
            "Автоматизация исключительно с использованием стандартных наборов программ "
            "(Office, почтовый клиент, файловое хранилище)."
        ),
        "systems": "Работа ведется вручную",
        "business_fit": "Необходимо внедрение новых инструментов",
        "process_fit": "Нет",
        "integration": "Нет",
    }
    assert [(z["zone"], z["name"], z["levels"]) for z in m["zones"]] == [
        ("low", "Недостаточно", [1, 2]),
        ("ok", "Эффективно", [3, 4]),
        ("high", "Избыточно", [5]),
    ]
    assert m["zones"][1]["text"].endswith("для производства и коммерции — 4")


async def test_axes_average_coverage_and_top(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    a = (await create(client, "Синт-А"))["id"]
    b = (await create(client, "Синт-Б"))["id"]
    c = (await create(client, "Синт-В"))["id"]
    for number, automation, ids in [
        ("1.1", 2, [a]),
        ("1.1.1", 3, [a, b]),
        ("2.1.1", 1, [b]),
        ("2.1.1.1", 4, [c]),
        ("2.1.1.1", 3, [b, c]),  # переоценка: входит только текущая (3) и текущий набор
        ("2.1.2", 4, [c]),
        ("2", 5, [a]),  # корень-тип: не входит ни в одну ось 1-го уровня
    ]:
        assert (await put_it(client, number, automation, ids)).status_code == 200

    top = await it_axes(client)
    ax = by_number(top)
    assert list(ax) == ["1.1", "2.1", "3.1"]
    # 1.1: (2 + 3) / 2 = 2.50; система А — в 2 процессах, Б — в 1
    assert ax["1.1"] == {
        "number": "1.1",
        "name": "Стратегическое управление",
        "map_code": "А",
        "own_level": 2,
        "avg": 2.5,
        "assessed": 2,
        "total": 2,
        "systems_top": [
            {"id": a, "name": "Синт-А", "count": 2},
            {"id": b, "name": "Синт-Б", "count": 1},
        ],
    }
    # 2.1: оценены 2.1.1 (1), 2.1.1.1 (3), 2.1.2 (4) -> 8 / 3 = 2.67; 2.1 — нет
    assert (ax["2.1"]["own_level"], ax["2.1"]["avg"], ax["2.1"]["assessed"]) == (None, 2.67, 3)
    assert ax["2.1"]["total"] == 4
    assert ax["2.1"]["systems_top"] == [
        {"id": b, "name": "Синт-Б", "count": 2},
        {"id": c, "name": "Синт-В", "count": 2},
    ]
    assert (ax["3.1"]["avg"], ax["3.1"]["systems_top"]) == (None, [])
    # итог: 2 + 3 + 1 + 3 + 4 = 13 / 5 = 2.60; «2» не входит
    # зоны: low — 1.1 (2), 2.1.1 (1); ok — 1.1.1, 2.1.1.1, 2.1.2; без оценки — 2.1, 3.1
    assert top["overall"] == {
        "avg": 2.6,
        "assessed": 5,
        "total": 7,
        "zones": {"low": 2, "ok": 3, "high": 0, "unassessed": 2},
    }

    sub = await it_axes(client, "2.1")
    sx = by_number(sub)
    assert sub["parent"] == {"number": "2.1", "name": "Девелопмент"}
    assert (sx["2.1.1"]["own_level"], sx["2.1.1"]["avg"], sx["2.1.1"]["total"]) == (1, 2.0, 2)
    assert sub["overall"] == {
        "avg": 2.67,
        "assessed": 3,
        "total": 4,
        "zones": {"low": 1, "ok": 2, "high": 0, "unassessed": 1},
    }
    # с parent итог включает сам parent: 5 + 1 + 3 + 4 = 13 / 4 = 3.25; «2» (5) — high
    assert (await it_axes(client, "2"))["overall"] == {
        "avg": 3.25,
        "assessed": 4,
        "total": 5,
        "zones": {"low": 1, "ok": 2, "high": 1, "unassessed": 1},
    }


async def test_it_fields_in_list_and_tree(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    s = await create(client, "Синт-ERP")
    await put_it(client, "2.1.1", 2, [s["id"]])
    listed = {p["number"]: p for p in (await client.get(f"{API}/processes")).json()}
    assert listed["2.1.1"]["it_automation"] == 2
    assert listed["2.1.1"]["it_systems"] == [{"id": s["id"], "name": "Синт-ERP"}]
    assert (listed["1.1"]["it_automation"], listed["1.1"]["it_systems"]) == (None, [])
    tree = (await client.get(f"{API}/processes/tree")).json()
    node = tree[1]["children"][0]["children"][0]
    assert node["number"] == "2.1.1" and node["it_automation"] == 2
    assert node["it_systems"] == [{"id": s["id"], "name": "Синт-ERP"}]
    assert node["maturity_level"] is None and tree[1]["it_automation"] is None


async def test_contour_isolation(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "both_admin")
    await upload(client, headers=MC)
    await upload(client, headers=DEV)
    mc_sys = await create(client, "Синт-ERP", headers=MC)
    dev_sys = await create(client, "Синт-ERP", headers=DEV)  # имя уникально только в контуре
    assert mc_sys["id"] != dev_sys["id"]

    # система mc не выбирается в developer
    assert (await put_it(client, "1.1", 2, [mc_sys["id"]], headers=DEV)).status_code == 422
    assert (await put_it(client, "1.1", 2, [mc_sys["id"]], headers=MC)).status_code == 200
    r = await client.get(f"{API}/it-systems/{mc_sys['id']}", headers=DEV)
    assert r.status_code == 404
    r = await client.put(f"{API}/it-systems/{mc_sys['id']}/functions", json=[], headers=DEV)
    assert r.status_code == 404
    assert (await client.delete(f"{API}/it-systems/{mc_sys['id']}", headers=DEV)).status_code == 404
    listed = (await client.get(f"{API}/it-systems", headers=DEV)).json()
    assert [(x["id"], x["used_in"]) for x in listed] == [(dev_sys["id"], [])]

    dev = (await client.get(f"{API}/processes/1.1", headers=DEV)).json()
    assert (dev["it_automation"], dev["it_systems"]) == (None, [])
    assert (await client.get(f"{API}/processes/1.1/it/history", headers=DEV)).json() == []
    assert (await it_axes(client, headers=DEV))["overall"]["assessed"] == 0
    assert (await it_axes(client, headers=MC))["overall"] == {
        "avg": 2.0,
        "assessed": 1,
        "total": 7,
        "zones": {"low": 1, "ok": 0, "high": 0, "unassessed": 6},
    }
    for entity, count in (("process_it", 0), ("it_system", 1)):
        r = await client.get(f"{API}/audit", params={"entity": entity}, headers=DEV)
        assert r.json()["total"] == count

    await login(client, "mc_viewer")
    assert (await put_it(client, "1.1", 1, headers=MC)).status_code == 403
    assert (
        await client.post(f"{API}/it-systems", json={"name": "Y"}, headers=MC)
    ).status_code == 403
    assert (await put_it(client, "1.1", 1, headers=DEV)).status_code == 403


async def test_export_xlsx(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    await upload(client)
    erp = await create(client, "Синт-ERP")
    edo = await create(client, "=Синт-ЭДО")
    await put_it(client, "1.1", 1, [erp["id"]], "Excel и почта")
    await put_it(client, "1.1.1", 3, [erp["id"], edo["id"]])

    await login(client, "viewer")
    r = await client.get(f"{API}/maturity/it/export/xlsx")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == XLSX
    assert "IT-zrelost_.xlsx" in r.headers["content-disposition"]
    wb = open_xlsx(r.content)
    assert wb.sheetnames == ["Оси", "Процессы", "Методология"]
    axes_rows = [list(row) for row in wb["Оси"].iter_rows(values_only=True)]
    assert axes_rows[0] == [
        "№ БП",
        "Бизнес-процесс",
        "Код по карте БП",
        "Оценка процесса",
        "Уровень автоматизации",
        "Зона",
        "Средний уровень",
        "Оценено",
        "Всего",
        "Частые ИТ-системы",
    ]
    assert axes_rows[1] == [
        "1.1",
        "Стратегическое управление",
        "А",
        1,
        "Начальный",
        "Недостаточно",
        2.0,
        2,
        2,
        "Синт-ERP (2); =Синт-ЭДО (1)",
    ]
    assert axes_rows[2][5:7] == [None, "не оценено"]
    assert axes_rows[-1][0] == "ИТОГО" and axes_rows[-1][6:9] == [2.0, 2, 7]

    proc = [list(row) for row in wb["Процессы"].iter_rows(values_only=True)]
    assert proc[0] == [
        "№ БП",
        "Бизнес-процесс",
        "Оценка",
        "Уровень автоматизации",
        "Зона",
        "ИТ-системы",
        "Комментарий",
    ]
    assert [p[0] for p in proc[1:]] == ["1.1", "1.1.1", "2.1", "2.1.1", "2.1.1.1", "2.1.2", "3.1"]
    assert proc[1][2:] == [1, "Начальный", "Недостаточно", "Синт-ERP", "Excel и почта"]
    assert proc[2][2:6] == [3, "Средний", "Эффективно", "=Синт-ЭДО; Синт-ERP"]
    assert proc[3][2:5] == [None, "не оценено", None]

    meth = [list(row) for row in wb["Методология"].iter_rows(values_only=True)]
    assert meth[0] == [
        "Критерии/уровень",
        "1 Начальный",
        "2 Ограниченный",
        "3 Средний",
        "4 Расширенный",
        "5 Высокий",
    ]
    assert [row[0] for row in meth[1:8]] == [
        "Описание",
        "Наличие систем",
        "Соответствие потребностям бизнеса",
        "Соответствие бизнес-процессам",
        "Интеграция между приложениями",
        "Зона",
        "Оценка зоны",
    ]
    assert meth[2][1] == "Работа ведется вручную"
    assert meth[4][1:] == ["Нет", "Низкое", "Среднее", "Высокое", "Очень высокое"]
    assert meth[5][1:] == ["Нет", "Низкая", "Средняя", "Высокая", "Очень высокая"]
    assert meth[6][1:] == [
        "Недостаточно",
        "Недостаточно",
        "Эффективно",
        "Эффективно",
        "Избыточно",
    ]
    assert (
        meth[7][5] == "Требует системного преобразования и значительных инвестиций и редко оправдан"
    )
    assert meth[-1][0].startswith("Оценка уровня автоматизации и целевого состояния")
    assert "<f>" not in raw_parts(r.content)

    r = await client.get(f"{API}/maturity/it/export/xlsx", params={"parent": "1.1"})
    wb = open_xlsx(r.content)
    assert [row[0] for row in wb["Процессы"].iter_rows(values_only=True)] == [
        "№ БП",
        "1.1",
        "1.1.1",
    ]


async def test_system_processes_both_sources(client: httpx.AsyncClient, users: dict[str, str]):
    """Спринт 27: процессы системы — объединение касания функционала и ИТ-оценки по номеру,
    с уровнем ИТ из перечня; в списке — число уникальных процессов."""
    rows = copy.deepcopy(ROWS[:10])
    rows[5][8] = "Высокий"  # «Уровень обеспечения ИТ» у 2.1.1
    await login(client, "admin")
    await upload(client, rows)
    s = await create(client, "Синт-ERP")
    body = [{"process_number": "2.1.1", "note": "Сметы"}, {"process_number": "1.1"}]
    r = await client.put(f"{API}/it-systems/{s['id']}/functions", json=body)
    assert r.status_code == 200
    for number in ("2.1.1", "3.1"):
        assert (await put_it(client, number, 3, [s["id"]])).status_code == 200
    expected = [
        {"number": "1.1", "name": "Стратегическое управление", "sources": ["functions"],
         "it_level": None, "it_automation": None, "note": None},
        {"number": "2.1.1", "name": "Строительство объекта", "sources": ["functions", "assessment"],
         "it_level": "Высокий", "it_automation": 3, "note": "Сметы"},
        {"number": "3.1", "name": "Персонал", "sources": ["assessment"], "it_level": None,
         "it_automation": 3, "note": None},
    ]  # fmt: skip
    await login(client, "viewer")
    got = (await client.get(f"{API}/it-systems/{s['id']}")).json()
    assert got["processes"] == expected and got["processes_total"] == 3
    # прежние поля — для совместимости
    assert got["processes_count"] == 2 and got["used_in"] == ["2.1.1", "3.1"]
    listed = (await client.get(f"{API}/it-systems")).json()
    assert [(x["processes_total"], x["processes"]) for x in listed] == [(3, expected)]
    # номер ушёл из перечня — строка остаётся с name = null
    await login(client, "admin")
    await upload(client, [r for r in rows if r[0] != "1.1."], confirm=True)
    got = (await client.get(f"{API}/it-systems/{s['id']}")).json()
    assert got["processes"][0] == {**expected[0], "name": None}


async def test_it_system_processes_assessment(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    """Спринт 51: у процессов ИТ-системы — текущая оценка ИТ контура (it_automation),
    а не текст «Уровень обеспечения ИТ»; без оценки — null; оценка другого контура не видна."""
    await login(client, "both_admin")
    await upload(client, headers=DEV)
    await upload(client, headers=MC)
    s = await create(client, "Синт-ERP", headers=DEV)
    body = [{"process_number": "1.1"}, {"process_number": "2.1.1"}]
    r = await client.put(f"{API}/it-systems/{s['id']}/functions", json=body, headers=DEV)
    assert r.status_code == 200, r.text
    assert (await put_it(client, "2.1.1", 2, headers=DEV)).status_code == 200
    assert (await put_it(client, "2.1.1", 3, headers=DEV)).status_code == 200
    # оценка того же номера в другом контуре не подтягивается
    assert (await put_it(client, "1.1", 4, headers=MC)).status_code == 200
    got = (await client.get(f"{API}/it-systems/{s['id']}", headers=DEV)).json()
    assert {p["number"]: p["it_automation"] for p in got["processes"]} == {
        "1.1": None,
        "2.1.1": 3,
    }
    listed = (await client.get(f"{API}/it-systems", headers=DEV)).json()
    assert [p["it_automation"] for p in listed[0]["processes"]] == [None, 3]
