"""Ручные правки процесса (спринт 26, ADR-14; спринт 27, ADR-15): PATCH /processes/{number}
с ролями-ссылками на должности, история версий, повторная загрузка файла (спринт 33, ADR-23:
файл заменяет карту, правки не накладываются), текст роли из текущей оргструктуры, поиск
сотрудников /orgchart/people.

ФИО — только вымышленные «Синт-…»."""

import asyncio
import copy
import json
import logging
from typing import Any

import httpx
import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.base import Base
from app.db.models import ChangeLog, OrgImport, OrgRow, ProcessEdit, ProcessLink
from tests.api.test_processes import login, upload
from tests.fixtures.process_forms import OWNER_A, OWNER_B, ROWS, make_process_xlsx

API = "/api/v1"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}

Person = tuple[str | None, str, str]
# синтетическая оргструктура: (ФИО, должность, департамент); ключ — «департамент||должность»
ORG: list[Person] = [
    ("Синт-Петрова Анна Андреевна", "Директор по развитию", "Дирекция"),
    ("Синт-Орлов Б.Б.", "Инженер", "Стройка"),
    ("Синт-Сидоров Виктор", "Инженер", "Стройка"),
    (None, "Аналитик", "Стройка"),  # вакансия
]
DIR = "Дирекция||Директор по развитию"
ENG = "Стройка||Инженер"
VAC = "Стройка||Аналитик"
DIR_TEXT = "Директор по развитию — Синт-Петрова А.А."
ENG_TEXT = "Инженер — Синт-Орлов Б.Б., Синт-Сидоров В."
VAC_TEXT = "Аналитик — вакансия"


async def add_org(db: AsyncSession, contour: str, people: list[Person]) -> int:
    """Синтетическая загрузка оргструктуры: (ФИО, должность, департамент); ФИО вымышленные."""
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(people))
    db.add(imp)
    await db.flush()
    for n, (fio, pos, dep) in enumerate(people, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block="Блок А" if dep == "Дирекция" else None,
                level=n,
                position_raw=pos,
                position_norm=pos,
                key=f"{dep}||{pos}",
                fio=fio,
            )
        )
    await db.commit()
    return imp.id


async def row_id(db: AsyncSession, import_id: int, fio: str | None) -> int:
    return (
        await db.execute(
            select(OrgRow.id).where(OrgRow.import_id == import_id, OrgRow.fio.is_(fio))
            if fio is None
            else select(OrgRow.id).where(OrgRow.import_id == import_id, OrgRow.fio == fio)
        )
    ).scalar_one()


async def relogin(client: httpx.AsyncClient, who: str) -> None:
    await client.post(f"{API}/auth/logout")
    await login(client, who)


async def patch(
    client: httpx.AsyncClient, number: str, body: dict[str, Any], headers: dict[str, str] = DEV
) -> httpx.Response:
    return await client.patch(f"{API}/processes/{number}", json=body, headers=headers)


async def history(client: httpx.AsyncClient, number: str) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/processes/{number}/history", headers=DEV)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return list(r.json())


async def get_process(
    client: httpx.AsyncClient, number: str, headers: dict[str, str] = DEV
) -> dict[str, Any]:
    r = await client.get(f"{API}/processes/{number}", headers=headers)
    assert r.status_code == 200, r.text
    return dict(r.json())


def find(nodes: list[dict[str, Any]], number: str) -> dict[str, Any]:
    stack = list(nodes)
    while stack:
        n = stack.pop()
        if n["number"] == number:
            return n
        stack.extend(n["children"])
    raise AssertionError(number)


# --- PATCH: роли, контур, валидация -------------------------------------------------------


async def test_patch_only_admin(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    for who in ("viewer",):  # calc_user правит (ADR-22)
        await relogin(client, who)
        r = await patch(client, "1.1", {"owner_key": DIR})
        assert r.status_code == 403, who
    await relogin(client, "admin")
    r = await patch(client, "1.1", {"owner_key": DIR})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    body = r.json()
    assert body["number"] == "1.1" and body["owner"] == DIR_TEXT and body["owner_key"] == DIR
    assert body["manager"] == "Синт-Менеджер В.В." and body["manager_key"] is None  # не меняется
    assert body["roles_meta"] == [
        {
            "role": "owner",
            "key": DIR,
            "keys": [DIR],
            "position": "Директор по развитию",
            "in_orgchart": True,
            "vacant": False,
            "via_person": None,
            "via_at": None,
        }
    ]
    # процесс в карточке, перечне и дереве (PDF карты строится из дерева) — тот же текст
    await relogin(client, "viewer")
    assert (await get_process(client, "1.1"))["owner"] == DIR_TEXT
    listed = (await client.get(f"{API}/processes", headers=DEV)).json()
    assert next(p for p in listed if p["number"] == "1.1")["owner"] == DIR_TEXT
    r = await client.get(f"{API}/processes/tree", headers=DEV)
    assert r.headers["cache-control"] == "no-store"
    node = find(r.json(), "1.1")
    assert node["owner"] == DIR_TEXT and node["roles_meta"][0]["key"] == DIR
    assert (
        find(r.json(), "1.1.1")["owner"] == OWNER_A and find(r.json(), "1.1.1")["roles_meta"] == []
    )


async def test_role_text_employees_and_vacancy(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", [*ORG, ("Вакансия", "Аналитик", "Стройка")])
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    r = await patch(client, "1.1", {"owner_key": ENG, "manager_key": VAC, "methodologist_key": DIR})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["owner"] == ENG_TEXT
    assert body["manager"] == VAC_TEXT
    assert body["methodologist"] == DIR_TEXT
    meta = {m["role"]: m for m in body["roles_meta"]}
    assert list(meta) == ["owner", "manager", "methodologist"]
    assert meta["manager"]["vacant"] is True and meta["owner"]["vacant"] is False
    assert "methodologist" not in body["clarify_fields"]  # пометка «[уточнить» ушла с текстом


async def test_patch_other_contour_404(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    await add_org(db, "developer", ORG)
    await add_org(db, "mc", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())  # перечень только в контуре developer
    assert (await patch(client, "9.9.9", {"owner_key": DIR})).status_code == 404
    await relogin(client, "mc_admin")
    assert (await patch(client, "1.1", {"owner_key": DIR}, MC)).status_code == 404
    assert (await client.get(f"{API}/processes/1.1/history", headers=MC)).status_code == 404
    await relogin(client, "both_admin")
    assert (await patch(client, "1.1", {"owner_key": DIR}, MC)).status_code == 404
    # роль в контуре без доступа — 403
    await relogin(client, "mc_admin")
    assert (await patch(client, "1.1", {"owner_key": DIR}, DEV)).status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": None},
        {"name": "x" * 501},
        # номер, родитель и тип не правятся (ADR-23)
        {"number": "1.9"},
        {"parent_number": "2"},
        {"kind": "Другой тип"},
        {"duration_value": -1},
        {"duration_value": "1.234"},
        {"duration_unit": "weeks"},
        {"duration_unit": None},
        {"map_code": "x" * 101},
        # свободный текст ролей запрещён (ADR-15)
        {"owner": "Синт-Свободный текст"},
        {"manager": None},
        {"owner_key": ""},
        {"owner_key": "x" * 501},
        {"owner_key": 5},
        {"via_person": {"owner": "Синт-Петрова А.А."}},
        {"via_person": {"owner": 0}},
        {"via_person": {"other": 1}},
    ],
)
async def test_patch_validation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, body: dict[str, Any]
) -> None:
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    r = await patch(client, "1.1", body)
    assert r.status_code == 422, r.text
    assert "Синт-" not in r.text
    assert await history(client, "1.1") == []


async def test_unknown_key_422_without_echo(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    """Ключ — только должность последней загрузки оргструктуры текущего контура."""
    await add_org(db, "developer", [("Синт-Старый А.А.", "Старая должность", "Дирекция")])
    await add_org(db, "developer", ORG)
    await add_org(db, "mc", [("Синт-Управляющий Г.Г.", "Директор УК", "Дирекция УК")])
    await login(client, "both_admin")
    await upload(client, make_process_xlsx())
    for key in ("Дирекция||Старая должность", "Дирекция УК||Директор УК", "Нет||ключа"):
        r = await patch(client, "1.1", {"owner_key": key})
        assert r.status_code == 422, key
        assert key not in r.text and "Синт-" not in r.text
        assert r.json()["detail"] == "Должность не найдена в текущей оргструктуре контура"
    # одна неверная роль — не применяется ни одна
    r = await patch(client, "1.1", {"owner_key": DIR, "manager_key": "Нет||ключа", "name": "Н"})
    assert r.status_code == 422
    assert await history(client, "1.1") == []
    assert (await get_process(client, "1.1"))["owner"] == OWNER_A


async def test_no_org_import_422(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    assert (await patch(client, "1.1", {"owner_key": DIR})).status_code == 422
    # очистить роль можно и без оргструктуры
    r = await patch(client, "1.1", {"owner_key": None})
    assert r.status_code == 200 and r.json()["owner"] is None


# --- версии, история, журнал --------------------------------------------------------------


async def test_versions_history_and_change_log(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())

    r = await patch(client, "1.1", {"name": "Стратегия компании"})
    assert r.status_code == 200
    assert [(h["field"], h["version"]) for h in await history(client, "1.1")] == [("name", 1)]

    await patch(client, "1.1", {"owner_key": DIR})
    await patch(client, "1.1", {"owner_key": DIR})  # та же должность — без версии
    await patch(client, "1.1", {"owner_key": ENG, "manager_key": None})

    items = await history(client, "1.1")
    # новые сверху; в одном запросе — в порядке полей (владелец, затем менеджер)
    assert [(h["field"], h["version"]) for h in items] == [
        ("manager", 1),
        ("owner", 2),
        ("owner", 1),
        ("name", 1),
    ]
    by = {(h["field"], h["version"]): h for h in items}
    # текст правки — название должности без ФИО; ключи — было → стало
    assert by[("owner", 1)]["old_value"] == OWNER_A and by[("owner", 1)]["old_key"] is None
    assert by[("owner", 1)]["new_value"] == "Директор по развитию"
    assert by[("owner", 1)]["new_key"] == DIR
    assert by[("owner", 2)]["old_key"] == DIR and by[("owner", 2)]["new_key"] == ENG
    assert by[("owner", 2)]["new_value"] == "Инженер"
    assert by[("manager", 1)]["old_value"] == "Синт-Менеджер В.В."
    assert by[("manager", 1)]["new_value"] is None and by[("manager", 1)]["new_key"] is None
    assert by[("name", 1)]["old_value"] == "Стратегическое управление"
    assert all(h["author"] == "admin" and h["created_at"] for h in items)
    assert all(h["via_person"] is None for h in items)

    p = await get_process(client, "1.1")
    assert p["name"] == "Стратегия компании"
    assert p["owner"] == ENG_TEXT and p["manager"] is None

    # история доступна любой роли контура
    await relogin(client, "viewer")
    assert len(await history(client, "1.1")) == 4

    logs = list(
        (await db.execute(select(ChangeLog).where(ChangeLog.entity == "process"))).scalars()
    )
    assert sorted((c.field, c.comment) for c in logs) == [
        ("manager", "версия 1"),
        ("name", "версия 1"),
        ("owner", "версия 1"),
        ("owner", "версия 2"),
    ]
    for c in logs:  # ФИО, должности и ключи в журнал не пишутся
        assert c.entity_key == "1.1" and c.contour == "developer"
        assert c.old_value is None and c.new_value is None
    # ФИО из оргструктуры в process_edit не хранится (кроме via_person): new_value роли с ключом —
    # название должности. old_value может содержать ФИО из текста файла (здесь «Синт-Владелец
    # А.А.», «Синт-Менеджер В.В.») — это допустимо (ADR-12/14), проверяются только ФИО
    # оргструктуры
    stored = [(e.old_value, e.new_value) for e in (await db.execute(select(ProcessEdit))).scalars()]
    assert not any(
        "Синт-Петрова" in (v or "") or "Синт-Орлов" in (v or "") for p in stored for v in p
    )


async def test_needs_clarification_follows_edit(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    assert (await get_process(client, "2.1.2"))["needs_clarification"] is True
    r = await patch(client, "2.1.2", {"owner_key": DIR})
    assert r.json()["needs_clarification"] is False


async def test_edit_does_not_log_values(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    imp = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    via = await row_id(db, imp, ORG[0][0])
    await patch(client, "1.1", {"owner_key": DIR, "via_person": {"owner": via}})
    await patch(client, "1.1", {"manager_key": "Нет||Синт-ключа"})
    await history(client, "1.1")
    await get_process(client, "1.1")
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert server and "Синт-" not in dump and "Директор по развитию" not in dump


# --- выбор через сотрудника (via_person) --------------------------------------------------


async def test_via_person(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession):
    imp = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    found = (await client.get(f"{API}/orgchart/people", params={"q": "Сидоров"})).json()
    assert [(p["key"], p["fio"]) for p in found] == [(ENG, "Синт-Сидоров Виктор")]

    r = await patch(client, "1.1", {"owner_key": ENG, "via_person": {"owner": found[0]["id"]}})
    assert r.status_code == 200, r.text
    meta = r.json()["roles_meta"][0]
    assert meta["via_person"] == "Синт-Сидоров В." and meta["via_at"]
    assert r.json()["owner"] == ENG_TEXT  # в роли — должность и все её сотрудники
    h = (await history(client, "1.1"))[0]
    assert (h["field"], h["new_key"], h["via_person"]) == ("owner", ENG, "Синт-Сидоров В.")
    # следующая правка без сотрудника — примечание уходит
    await patch(client, "1.1", {"owner_key": DIR})
    assert (await get_process(client, "1.1"))["roles_meta"][0]["via_person"] is None

    person = found[0]["id"]
    bad = [
        {"owner_key": DIR, "via_person": {"owner": person}},  # сотрудник другой должности
        {"via_person": {"owner": person}},  # роль без должности
        {"owner_key": None, "via_person": {"owner": person}},
        {"manager_key": VAC, "via_person": {"manager": await row_id(db, imp, None)}},  # вакансия
        {"owner_key": ENG, "via_person": {"owner": 10**12}},
    ]
    for body in bad:
        r = await patch(client, "1.1", body)
        assert r.status_code == 422, body
        assert "Синт-" not in r.text
    # строки не последней загрузки — 422, хотя должность та же
    old = await add_org(db, "developer", [("Синт-Прежний Е.Е.", "Инженер", "Стройка")])
    stale = [await row_id(db, old, "Синт-Прежний Е.Е."), person]
    await add_org(db, "developer", ORG)
    for via in stale:
        r = await patch(client, "1.1", {"owner_key": ENG, "via_person": {"owner": via}})
        assert r.status_code == 422 and "Синт-" not in r.text
    assert len(await history(client, "1.1")) == 2


async def test_via_person_same_position_new_version(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Та же должность, выбранная через сотрудника, — новая версия с примечанием (иначе
    «выбрано через» терялось бы при ответе 200)."""
    imp = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    assert (await patch(client, "1.1", {"owner_key": ENG})).status_code == 200
    via = await row_id(db, imp, "Синт-Сидоров Виктор")
    r = await patch(client, "1.1", {"owner_key": ENG, "via_person": {"owner": via}})
    assert r.status_code == 200, r.text
    assert r.json()["roles_meta"][0]["via_person"] == "Синт-Сидоров В."
    items = await history(client, "1.1")
    assert [(h["version"], h["old_key"], h["new_key"], h["via_person"]) for h in items] == [
        (2, ENG, ENG, "Синт-Сидоров В."),
        (1, None, ENG, None),
    ]
    assert (await get_process(client, "1.1"))["roles_meta"][0]["via_person"] == "Синт-Сидоров В."


async def test_via_person_only_in_card(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """«Выбрано через Фамилия И.О.» — только в карточке (GET /processes/{number}) и истории;
    в перечне и дереве via_person / via_at пусты."""
    imp = await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    via = await row_id(db, imp, "Синт-Сидоров Виктор")
    await patch(client, "1.1", {"owner_key": ENG, "via_person": {"owner": via}})
    await relogin(client, "viewer")
    meta = (await get_process(client, "1.1"))["roles_meta"][0]
    assert meta["via_person"] == "Синт-Сидоров В." and meta["via_at"]
    listed = (await client.get(f"{API}/processes", headers=DEV)).json()
    tree = (await client.get(f"{API}/processes/tree", headers=DEV)).json()
    for node in (next(p for p in listed if p["number"] == "1.1"), find(tree, "1.1")):
        assert node["roles_meta"][0]["key"] == ENG
        assert node["roles_meta"][0]["via_person"] is None
        assert node["roles_meta"][0]["via_at"] is None


# слитая должность: пустой блок и буквальный «Руководство департамента» — одна должность
# под двумя ключами (ключ содержит исходный блок)
LEAD = "Руководство департамента"
K_LIT = f"Дирекция|{LEAD}|Помощник директора"
K_EMPTY = "Дирекция||Помощник директора"


async def add_merged_org(db: AsyncSession) -> tuple[int, int]:
    """k1 (буквальный блок) — вакансия, сотрудник — в k2 (пустой блок). -> (загрузка, id
    строки сотрудника). ФИО вымышленные."""
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=3)
    db.add(imp)
    await db.flush()
    rows = [
        (LEAD, K_LIT, "Вакансия"),
        (None, K_EMPTY, "Синт-Кузнецова Дарья Дмитриевна"),
        ("Блок А", "Дирекция|Блок А|Помощник директора", "Синт-Посторонний П.П."),
    ]
    for n, (block, key, fio) in enumerate(rows, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department="Дирекция",
                block=block,
                level=2,
                position_raw="Помощник директора",
                position_norm="Помощник директора",
                key=key,
                fio=fio,
            )
        )
    await db.commit()
    return imp.id, await row_id(db, imp.id, "Синт-Кузнецова Дарья Дмитриевна")


async def test_merged_position_all_keys(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Роль на слитую должность: сотрудники — по всем ключам-братьям (k1 вакансия, сотрудник
    в k2), roles_meta.keys — оба ключа; должность другого блока с тем же названием — нет."""
    _, person = await add_merged_org(db)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    text = "Помощник директора — Синт-Кузнецова Д.Д."
    r = await patch(client, "1.1", {"owner_key": K_LIT})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["owner"] == text and body["owner_key"] == K_LIT
    meta = body["roles_meta"][0]
    assert meta["keys"] == [K_LIT, K_EMPTY]
    assert meta["vacant"] is False and meta["in_orgchart"] is True
    tree = (await client.get(f"{API}/processes/tree")).json()
    assert find(tree, "1.1")["owner"] == text
    # сотрудник выбран поиском (его строка — второй ключ), должность — первый ключ: 200
    r = await patch(client, "2.1", {"owner_key": K_LIT, "via_person": {"owner": person}})
    assert r.status_code == 200, r.text
    assert r.json()["roles_meta"][0]["via_person"] == "Синт-Кузнецова Д.Д."
    # и наоборот: ключ второй строки
    r = await patch(client, "3.1", {"owner_key": K_EMPTY})
    assert r.json()["owner"] == text and r.json()["roles_meta"][0]["keys"] == [K_LIT, K_EMPTY]
    # поиск перечня по ФИО сотрудника слитой должности
    found = (await client.get(f"{API}/processes", params={"q": "Кузнецова"})).json()
    assert [p["number"] for p in found] == ["1.1", "2.1", "3.1"]


async def test_search_by_fio_of_role_position(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Поиск перечня по фамилии находит процесс, у которого владелец — должность: ФИО из
    текущей оргструктуры; строка поиска не логируется."""
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "2.1.2", {"owner_key": DIR})
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    found = (await client.get(f"{API}/processes", params={"q": "петрова"})).json()
    assert [p["number"] for p in found] == ["2.1.2"]
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert "петрова" not in dump.lower()
    # другая загрузка оргструктуры — ФИО прежнего сотрудника больше не находит процесс
    await add_org(db, "developer", [("Синт-Новикова О.О.", "Директор по развитию", "Дирекция")])
    assert (await client.get(f"{API}/processes", params={"q": "Петрова"})).json() == []
    found = (await client.get(f"{API}/processes", params={"q": "Новикова"})).json()
    assert [p["number"] for p in found] == ["2.1.2"]
    # текст из файла по-прежнему ищется
    found = (await client.get(f"{API}/processes", params={"q": "Владелец Б"})).json()
    assert [p["number"] for p in found] == ["2.1", "2.1.1", "2.1.1.1"]


# --- отображение по текущей оргструктуре --------------------------------------------------


async def test_new_org_import_changes_names(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """ФИО роли — из последней загрузки: смена сотрудника видна без новой правки; должность,
    исчезнувшая из оргструктуры, показывается сохранённым названием."""
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"owner_key": DIR, "manager_key": ENG})
    await add_org(
        db,
        "developer",
        [("Синт-Новикова Ольга Олеговна", "Директор по развитию", "Дирекция")],
    )
    p = await get_process(client, "1.1")
    assert p["owner"] == "Директор по развитию — Синт-Новикова О.О."
    assert p["manager"] == "Инженер" and p["manager_key"] == ENG
    meta = {m["role"]: m for m in p["roles_meta"]}
    assert meta["manager"]["in_orgchart"] is False and meta["manager"]["position"] == "Инженер"
    assert len(await history(client, "1.1")) == 2  # новых версий нет


# --- повторная загрузка ------------------------------------------------------------------


async def test_reimport_file_replaces_edits(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """ADR-23: загрузка файла заменяет карту — ручные правки на файл не накладываются, история
    правок остаётся. Роль, чей текст в файле — исходный текст, который заменила должность,
    сохраняет ключ; пустая ячейка очищает роль; другой текст — роль текстом без ключа."""
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"owner_key": DIR, "name": "Стратегия компании"})
    await patch(client, "3.1", {"methodologist_key": ENG})
    await patch(client, "2.1", {"owner_key": None})

    r = await upload(client, make_process_xlsx())
    assert r.status_code == 201, r.text
    rep = r.json()["report"]
    assert rep["edits_kept"] == []  # поле осталось ради старых отчётов, не заполняется
    assert rep["changed"] == [
        {"number": "1.1", "name": "Стратегическое управление", "fields": ["name"]},
        {"number": "2.1", "name": "Девелопмент", "fields": ["owner"]},
        {"number": "3.1", "name": "Персонал", "fields": ["methodologist"]},
    ]
    assert rep["unchanged"] == 7 and rep["new"] == [] and rep["removed"] == []
    p = await get_process(client, "1.1")
    assert p["name"] == "Стратегическое управление"  # название — из файла
    assert p["owner"] == DIR_TEXT and p["owner_key"] == DIR  # текст файла — исходный: ключ
    assert (await get_process(client, "2.1"))["owner"] == OWNER_B
    m = await get_process(client, "3.1")
    assert m["methodologist"] is None and m["methodologist_key"] is None  # пусто в файле
    # роли — текст без должности: только номер и коды полей
    assert {"number": "2.1", "fields": ["owner"]} in rep["roles_text_only"]
    assert not any(e["number"] == "1.1" and "owner" in e["fields"] for e in rep["roles_text_only"])
    assert "Синт-" not in json.dumps(rep["roles_text_only"], ensure_ascii=False)
    # история правок остаётся по номеру
    assert [h["field"] for h in await history(client, "1.1")] == ["owner", "name"]
    assert len(await history(client, "3.1")) == 1

    # текст роли в файле изменился — роль становится текстом без ключа
    rows: list[list[Any]] = copy.deepcopy(ROWS[:10])
    rows[1][5] = "Синт-Другой Д.Д."
    rep = (await upload(client, make_process_xlsx(rows))).json()["report"]
    assert rep["changed"] == [
        {"number": "1.1", "name": "Стратегическое управление", "fields": ["owner"]}
    ]
    p = await get_process(client, "1.1")
    assert p["owner"] == "Синт-Другой Д.Д." and p["owner_key"] is None
    # дерево после перезагрузки — те же значения
    tree = (await client.get(f"{API}/processes/tree")).json()
    assert find(tree, "1.1")["owner"] == "Синт-Другой Д.Д."


async def test_reimport_edits_by_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    """Правка в одном контуре не влияет на загрузку перечня другого."""
    await add_org(db, "developer", ORG)
    await login(client, "both_admin")
    for h in (DEV, MC):
        r = await client.post(
            f"{API}/imports/processes",
            files={"file": ("p.xlsx", make_process_xlsx(), "application/octet-stream")},
            headers=h,
        )
        assert r.status_code == 201, r.text
    await patch(client, "1.1", {"owner_key": DIR}, DEV)
    r = await client.post(
        f"{API}/imports/processes",
        files={"file": ("p.xlsx", make_process_xlsx(), "application/octet-stream")},
        headers=MC,
    )
    assert r.json()["report"]["edits_kept"] == []
    assert (await get_process(client, "1.1", MC))["owner"] == OWNER_A
    assert (await get_process(client, "1.1", MC))["owner_key"] is None
    assert (await get_process(client, "1.1", DEV))["owner"] == DIR_TEXT


# --- конкурентность: параллельные правки и перезагрузка файла --------------------------

MANY = [(f"Синт-Сотрудник {i}.", f"Должность {i}", "Дирекция") for i in range(6)]


async def test_parallel_multi_field_edits_serialized(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Параллельные правки нескольких полей не дают 500: идут по очереди, версии подряд."""
    await add_org(db, "developer", MANY)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    n = len(MANY)
    bodies = [
        {
            "owner_key": f"Дирекция||Должность {i}",
            "manager_key": f"Дирекция||Должность {(i + 1) % n}",
            "name": f"Процесс {i}",
        }
        for i in range(n)
    ]
    rs = await asyncio.gather(*(patch(client, "1.1", b) for b in bodies))
    assert [r.status_code for r in rs] == [200] * n, [r.text for r in rs]
    h = await history(client, "1.1")
    for fld in ("owner", "manager", "name"):
        assert sorted(e["version"] for e in h if e["field"] == fld) == list(range(1, n + 1))


async def test_reimport_and_edit_take_contour_lock(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Перезагрузка файла и правка берут одну блокировку перечня контура."""
    from app.services import process_import  # noqa: PLC0415

    taken: list[str] = []
    real = process_import.contour_lock

    async def spy(session: AsyncSession, contour: str) -> None:
        taken.append(contour)
        await real(session, contour)

    monkeypatch.setattr(process_import, "contour_lock", spy)
    await add_org(db, "developer", ORG)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    await patch(client, "1.1", {"owner_key": DIR})
    assert taken == ["developer", "developer"]


async def test_parallel_reimport_and_edit_keep_edit(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Правка роли, идущая одновременно с перезагрузкой того же файла, не теряется при любом
    порядке: текст файла — исходный текст, который заменила должность, — ключ сохраняется."""
    await add_org(db, "developer", MANY)
    await login(client, "admin")
    await upload(client, make_process_xlsx())
    for i in range(3):
        key = f"Дирекция||Должность {i}"
        up, ed = await asyncio.gather(
            upload(client, make_process_xlsx()), patch(client, "1.1", {"owner_key": key})
        )
        assert up.status_code == 201 and ed.status_code == 200, (up.text, ed.text)
        assert (await get_process(client, "1.1"))["owner_key"] == key


# --- /orgchart/people ---------------------------------------------------------------------


async def people(
    client: httpx.AsyncClient, q: str, headers: dict[str, str] = DEV, **params: Any
) -> httpx.Response:
    return await client.get(f"{API}/orgchart/people", params={"q": q, **params}, headers=headers)


async def test_people_search(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", [("Синт-Старый А.А.", "Директор", "Дирекция")])
    imp = await add_org(
        db,
        "developer",
        [
            ("Синт-Петрова А.А.", "Директор по развитию", "Дирекция"),
            ("Синт-Орлов Б.Б.", "Инженер", "Стройка"),
            ("Синт-Орлов Б.Б.", "Инженер", "Стройка"),  # дубль строки — один результат
            (None, "Инженер", "Стройка"),  # вакансия — не сотрудник
        ],
    )
    await login(client, "admin")

    r = await people(client, "Петрова")
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == [
        {
            "id": await row_id(db, imp, "Синт-Петрова А.А."),
            "key": "Дирекция||Директор по развитию",
            "fio": "Синт-Петрова А.А.",
            "position": "Директор по развитию",
            "department": "Дирекция",
            "block": "Блок А",
        }
    ]
    # по должности; только последняя загрузка контура; дубль — первая строка
    found = (await people(client, "Инженер")).json()
    first = min(
        (
            await db.execute(
                select(OrgRow.id).where(OrgRow.import_id == imp, OrgRow.fio == "Синт-Орлов Б.Б.")
            )
        ).scalars()
    )
    assert found == [
        {
            "id": first,
            "key": "Стройка||Инженер",
            "fio": "Синт-Орлов Б.Б.",
            "position": "Инженер",
            "department": "Стройка",
            "block": None,
        }
    ]
    assert (await people(client, "Старый")).json() == []
    assert len((await people(client, "Синт-")).json()) == 2
    assert len((await people(client, "Синт-", limit=1)).json()) == 1
    assert (await people(client, "  ")).json() == []
    assert (await people(client, "100%_")).json() == []
    assert (await people(client, "x", limit=0)).status_code == 422
    assert (await people(client, "x" * 101)).status_code == 422


async def test_people_roles_and_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    await add_org(db, "developer", [("Синт-Застройщиков В.В.", "Директор", "Дирекция")])
    await add_org(db, "mc", [("Синт-Управляющий Г.Г.", "Директор", "Дирекция УК")])
    for who in ("viewer",):  # calc_user ищет (ADR-22)
        await login(client, who)
        assert (await people(client, "Синт")).status_code == 403
        await client.post(f"{API}/auth/logout")
    assert (await people(client, "Синт")).status_code == 401

    await login(client, "both_admin")
    dev = (await people(client, "Синт")).json()
    mc = (await people(client, "Синт", MC)).json()
    assert [p["fio"] for p in dev] == ["Синт-Застройщиков В.В."]
    assert [p["fio"] for p in mc] == ["Синт-Управляющий Г.Г."]
    await relogin(client, "mc_admin")
    assert (await people(client, "Синт", DEV)).status_code == 403
    assert (await people(client, "Синт", MC)).status_code == 200


async def test_people_without_org_import(client: httpx.AsyncClient, users: dict[str, str]):
    await login(client, "admin")
    r = await people(client, "Синт")
    assert r.status_code == 200 and r.json() == []


async def test_people_query_not_logged(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await add_org(db, "developer", [("Синт-Логов Д.Д.", "Директор", "Дирекция")])
    await login(client, "admin")
    caplog.set_level(logging.DEBUG)
    # уровень корневого логгера мог поднять до INFO другой тест (CLI) — запись входа не нужна
    caplog.clear()
    assert (await people(client, "Синт-Логов")).json()
    paths = [r.__dict__.get("path") for r in caplog.records if r.getMessage() == "request"]
    assert paths == [f"{API}/orgchart/people"]  # путь без строки запроса
    # записи сервера (логгер тестового клиента httpx пишет свой URL — это не лог сервиса)
    server = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    dump = json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in server], ensure_ascii=False
    )
    assert "Синт-" not in dump and "%D0" not in dump


# --- миграция ------------------------------------------------------------------------------


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if any(t in repr(d) for t in ("process_edit", "process_link", "'processes'"))
        or "ck_change_log_entity" in repr(d)
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []
    assert ProcessEdit.__tablename__ == "process_edit"
    assert ProcessLink.__tablename__ == "process_link"
