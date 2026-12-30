"""Дерево управленческой структуры для сетки «Этапы и гейты» (спринт 60, ADR-48):
GET /process-model/structure — блок → направление → должность с ФИО."""

import json
import logging
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, OrgImport, OrgRow
from app.services import orgchart
from tests.api.test_demo_stages import filled, read
from tests.api.test_processes import API, login

__all__ = ["filled"]

URL = f"{API}/process-model/structure"
PREFS = f"{API}/me/ui-preferences/table:process-model.view"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
LEAD = "Руководство департамента"
D1, D2 = "Синт-Деп 1", "Синт-Деп 2"
ROWS: list[tuple[str, str | None, str, str | None]] = [
    (D1, None, "Синт-Директор", "Синт-Первый Иван Иванович"),
    (D1, "Синт-Блок 1", "Синт-Инженер", "Синт-Второй Иван Иванович"),
    (D2, "Синт-Блок 1", "Синт-Юрист", None),
    # та же должность под вторым ключом: буквальное «Руководство департамента»
    (D1, LEAD, "Синт-Директор", "Синт-Третий Иван Иванович"),
    (D1, "Синт-Блок 1", "Синт-Инженер", "Вакансия"),
    (D1, "Синт-Блок 1", "Синт-Аналитик", "вакансия"),
]


async def add_org(
    db: AsyncSession,
    rows: list[tuple[str, str | None, str, str | None]],
    contour: str = "developer",
) -> int:
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(rows))
    db.add(imp)
    await db.flush()
    db.add_all(
        OrgRow(
            import_id=imp.id,
            row_no=n,
            department=department,
            block=block,
            position_raw=position,
            position_norm=position,
            key=f"{department}|{block or ''}|{position}",
            fio=fio,
            manager_fio="Синт-Руководитель",
            email=f"synt-{n:03d}@example.invalid",
            phone=f"+7 000 000-00-{n:02d}",
        )
        for n, (department, block, position, fio) in enumerate(rows, 1)
    )
    await db.commit()
    return imp.id


def position(
    department: str, block: str, name: str, *fios: str, also: tuple[str, ...] = ()
) -> dict[str, Any]:
    key = f"{department}|{block}|{name}"
    return {
        "key": key,
        "keys": [key, *also],
        "name": name,
        "employees": [{"fio": fio} for fio in fios],
        "vacant": not fios,
    }


DIRECTOR = position(
    D1,
    "",
    "Синт-Директор",
    "Синт-Первый Иван Иванович",
    "Синт-Третий Иван Иванович",
    also=(f"{D1}|{LEAD}|Синт-Директор",),
)
ENGINEER = position(D1, "Синт-Блок 1", "Синт-Инженер", "Синт-Второй Иван Иванович")
ANALYST = position(D1, "Синт-Блок 1", "Синт-Аналитик")
LAWYER = position(D2, "Синт-Блок 1", "Синт-Юрист")


@pytest.mark.parametrize("role", ["viewer", "calc_user", "admin"])
async def test_structure(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, role: str
) -> None:
    """Любая роль, в том числе гость, видит ФИО; порядок — строки файла; слитая должность —
    одна строка со всеми ключами; вакансия — признак без ФИО; почты и телефона нет."""
    import_id = await add_org(db, ROWS)
    await login(client, role)
    r = await client.get(URL, headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "import": {"id": import_id, "file_name": "synthetic.xlsx", "structure_date": None},
        "blocks": [
            {
                "id": D1,
                "name": D1,
                "directions": [
                    {"id": "", "name": LEAD, "positions": [DIRECTOR]},
                    {
                        "id": "Синт-Блок 1",
                        "name": "Синт-Блок 1",
                        "positions": [ENGINEER, ANALYST],
                    },
                ],
            },
            {
                "id": D2,
                "name": D2,
                "directions": [{"id": "Синт-Блок 1", "name": "Синт-Блок 1", "positions": [LAWYER]}],
            },
        ],
    }


async def test_levels_swapped_in_one_place(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Порядок уровней — допущение ADR-48: меняется одной константой, форма ответа прежняя."""
    await add_org(db, ROWS)
    monkeypatch.setattr(orgchart, "STRUCTURE_LEVELS", ("block", "department"))
    await login(client, "viewer")
    blocks = (await client.get(URL, headers=DEV)).json()["blocks"]
    assert [(b["id"], b["name"], [d["id"] for d in b["directions"]]) for b in blocks] == [
        ("", LEAD, [D1]),
        ("Синт-Блок 1", "Синт-Блок 1", [D1, D2]),
    ]
    assert blocks[1]["directions"][0]["positions"] == [ENGINEER, ANALYST]


async def test_access_and_no_store_on_errors(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, dict[str, str]],
    db: AsyncSession,
) -> None:
    await add_org(db, ROWS)
    r = await client.get(URL, headers=DEV)
    assert r.status_code == 401 and r.headers["cache-control"] == "no-store"
    assert "Синт-" not in r.text
    await login(client, "mc_viewer")
    r = await client.get(URL, headers=DEV)
    assert r.status_code == 403 and r.headers["cache-control"] == "no-store"
    assert "Синт-" not in r.text


async def test_contours_isolated_and_empty(
    client: httpx.AsyncClient, contour_users: dict[str, dict[str, str]], db: AsyncSession
) -> None:
    """Нет оргструктуры в контуре — пустое дерево и import = null; чужая не видна."""
    await add_org(db, ROWS)
    await login(client, "both_admin")
    r = await client.get(URL, headers=MC)
    assert r.status_code == 200 and r.json() == {"import": None, "blocks": []}
    await add_org(db, [("Синт-УК", None, "Синт-Глава", "Синт-Четвёртый И.И.")], "mc")
    r = await client.get(URL, headers=MC)
    assert [b["name"] for b in r.json()["blocks"]] == ["Синт-УК"] and D1 not in r.text
    r = await client.get(URL, headers=DEV)
    assert [b["name"] for b in r.json()["blocks"]] == [D1, D2] and "Синт-УК" not in r.text


async def test_fio_not_logged(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await add_org(db, ROWS)
    await login(client, "viewer")
    before = await db.scalar(select(func.count()).select_from(ChangeLog))
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    assert (await client.get(URL, headers=DEV)).status_code == 200
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    assert any(r.getMessage() == "request" for r in server)
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert "Синт-" not in dump
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == before


async def test_demo_roles_join_structure(
    client: httpx.AsyncClient,
    filled: None,  # noqa: F811
) -> None:
    """Роли и владельцы GET /process-model и /processes соединяются с деревом по ключу: набор
    keys и признак вакансии совпадают."""
    for contour in ("developer", "mc"):
        model, _ = await read(client, contour)
        headers = {"X-Contour": contour}
        tree = (await client.get(URL, headers=headers)).json()
        found = {
            key: p
            for b in tree["blocks"]
            for d in b["directions"]
            for p in d["positions"]
            for key in p["keys"]
        }
        roles = [r for p in model["process_roles"] for r in p["roles"]]
        assert roles, contour
        for role in roles:
            node = found[role["position_key"]]
            assert (node["keys"], node["vacant"]) == (role["keys"], role["vacant"])
        processes = (await client.get(f"{API}/processes", headers=headers)).json()
        owners = [m for p in processes for m in p["roles_meta"] if m["role"] == "owner"]
        assert owners, contour
        for owner in owners:
            assert found[owner["key"]]["keys"] == owner["keys"]


# --- разрез и уровень в настройке вида (ADR-13, ADR-48) -------------------------------------


@pytest.mark.parametrize("codes", [["structure"], ["structure", "direction"], ["position"]])
async def test_cut_and_level_codes_saved(
    client: httpx.AsyncClient, users: dict[str, str], codes: list[str]
) -> None:
    """Коды разреза и уровня хранятся рядом с прежними кодами вида и читаются как записаны."""
    await login(client, "viewer")
    hidden = ["owner", "io", "external", "points", "expanded", *codes]
    r = await client.put(PREFS, json={"hidden": hidden, "widths": {}})
    assert r.status_code == 200, r.text
    r = await client.get(PREFS)
    assert r.json()["value"] == {"hidden": hidden, "widths": {}}
    assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "value",
    [
        {"hidden": ["structure", f"{D1}|Синт-Блок 1|Синт-Инженер"]},  # ключ должности
        {"hidden": ["structure", "Синт-Инженер"]},  # текст должности
        {"hidden": ["Синт-Второй Иван Иванович"]},  # ФИО
        {"hidden": ["structure"], "widths": {"Синт-Инженер": 100}},
        {"hidden": ["structure"], "level": "position"},  # лишнее поле
    ],
)
async def test_position_texts_not_saved(
    client: httpx.AsyncClient, users: dict[str, str], value: dict[str, Any]
) -> None:
    await login(client, "viewer")
    assert (await client.put(PREFS, json=value)).status_code == 422
    assert (await client.get(PREFS)).status_code == 404
