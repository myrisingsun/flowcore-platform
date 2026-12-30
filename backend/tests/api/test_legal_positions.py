"""Юридические должности (спринт 29): список, правка, связь с управленческой, «без юридических».

Данные синтетические: юрлица «ООО «Синт-N»», должности «Синт-…», ФИО в ответах нет."""

from decimal import Decimal
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    BusinessUnit,
    ChangeLog,
    FmImport,
    FmRow,
    FmRowProcess,
    LegalPosition,
    Position,
    Process,
    ProcessRole,
    Subdivision,
)
from tests.api.test_legal_import import (
    E1,
    E2,
    FIO,
    LEAD,
    M_EMPTY,
    M_LEAD,
    MERGED,
    ORG,
    A,
    B,
    C,
    add_legal,
    add_org,
)
from tests.api.test_requests import login

API = "/api/v1"
NOT_IN_ORG = "Должность не найдена в текущей оргструктуре контура"


async def add_reference(
    db: AsyncSession,
    key: str,
    *,
    functions: str | None = None,
    requirements: str | None = None,
    note: str | None = None,
    fm_processes: tuple[tuple[str, str], ...] = (),
    n: int = 1,
    contour: str = "developer",
) -> Position:
    """Справочная должность с ключом key и строкой ФМ: функции, требования, процессы по ФМ."""
    department, block, name = key.split("|")
    bu = BusinessUnit(contour=contour, name=f"Синт-блок {n}")
    db.add(bu)
    await db.flush()
    sub = Subdivision(contour=contour, business_unit_id=bu.id, name="Синт-подразделение")
    db.add(sub)
    await db.flush()
    pos = Position(
        contour=contour,
        key=key,
        subdivision_id=sub.id,
        department=department,
        block=block or None,
        name=name,
        calc_type="fixed",
        fm_row_n=n,
        requirements_note=note,
    )
    imp = FmImport(contour=contour, file_name="synthetic-fm.xlsx")
    db.add_all([pos, imp])
    await db.flush()
    fm = FmRow(import_id=imp.id, n=n, functions=functions, requirements=requirements)
    db.add(fm)
    await db.flush()
    db.add_all(
        FmRowProcess(fm_row_id=fm.id, process_number=number, role=role)
        for number, role in fm_processes
    )
    await db.commit()
    return pos


async def add_process(
    db: AsyncSession, number: str, name: str, contour: str = "developer", **keys: str
) -> None:
    db.add(Process(contour=contour, number=number, depth=1, sort=1, name=name, **keys))
    await db.commit()


async def listing(client: httpx.AsyncClient, **params: str) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/legal/positions", params=params)
    assert r.status_code == 200, r.text
    assert FIO not in r.text
    body: list[dict[str, Any]] = r.json()
    return body


async def patch(client: httpx.AsyncClient, lp_id: int, **body: Any) -> httpx.Response:
    return await client.patch(f"{API}/legal/positions/{lp_id}", json=body)


async def unlinked(client: httpx.AsyncClient) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/legal/unlinked")
    assert r.status_code == 200, r.text
    assert FIO not in r.text
    body: list[dict[str, Any]] = r.json()
    return body


async def test_link_validation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, [*ORG, *MERGED])
    await add_org(db, [("Деп 9", "Блок 9", "Синт-Чужой")], contour="mc")
    lp = await add_legal(db, E1, "Синт-Инженер")
    await login(client, "admin")

    foreign = "Деп 9|Блок 9|Синт-Чужой"  # есть только в контуре mc
    for bad in ("Деп 0||Синт-Нет", foreign, A.lower()):
        r = await patch(client, lp.id, management_key=bad)
        assert r.status_code == 422, bad
        assert r.json()["detail"] == NOT_IN_ORG
        assert bad not in r.text  # значение ключа в тексте ошибки не возвращается

    # ключ второй строки слитой должности допустим; ответ описывает всю слитую должность
    r = await patch(client, lp.id, management_key=M_EMPTY)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["management_key"] == M_EMPTY
    assert body["management"] == {
        "key": M_LEAD,
        "keys": [M_LEAD, M_EMPTY],
        "name": "Синт-Помощник",
        "department": "Деп 3",
        "block": LEAD,
        "in_orgchart": True,
    }

    # null снимает связь
    r = await patch(client, lp.id, management_key=None)
    assert r.status_code == 200, r.text
    assert r.json()["management_key"] is None and r.json()["management"] is None

    # ключ из прежней загрузки оргструктуры, которого нет в последней, — не допускается
    await add_org(db, [("Деп 1", "Блок 1", "Синт-Специалист")])
    r = await patch(client, lp.id, management_key=A)
    assert r.status_code == 422 and r.json()["detail"] == NOT_IN_ORG
    r = await patch(client, lp.id, management_key=B)
    assert r.status_code == 200, r.text


async def test_stale_link_is_shown(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Связь на должность, которой нет в текущей оргструктуре, показывается из ключа."""
    await add_org(db, [("Деп 1", "Блок 1", "Синт-Специалист")])
    await add_legal(db, E1, "Синт-Инженер", A)
    await add_legal(db, E1, "Синт-Техник", C)
    await login(client, "admin")

    rows = {r["name"]: r for r in await listing(client)}
    assert rows["Синт-Инженер"]["management"] == {
        "key": A,
        "keys": [A],
        "name": "Синт-Начальник",
        "department": "Деп 1",
        "block": "Блок 1",
        "in_orgchart": False,
    }
    assert rows["Синт-Техник"]["management"]["block"] == LEAD  # пустой блок, как в органиграмме


async def test_one_management_many_legal(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    first = await add_legal(db, E1, "Синт-Инженер")
    second = await add_legal(db, E2, "Синт-Инженер")
    await login(client, "admin")

    assert (await patch(client, first.id, management_key=A)).status_code == 200
    assert (await patch(client, second.id, management_key=A)).status_code == 200
    linked = [r["id"] for r in await listing(client) if r["management_key"] == A]
    assert linked == [first.id, second.id]


async def test_unlinked(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    await add_org(db, ORG)
    await add_org(db, ORG, contour="mc")
    linked = await add_legal(db, E1, "Синт-Инженер", A)
    await add_legal(db, E1, "Синт-Техник", B, is_active=False)  # неактивная связь не считается
    await login(client, "admin")

    # сортировка: департамент, блок, должность; блок без названия — «Руководство департамента»
    assert await unlinked(client) == [
        {
            "key": B,
            "keys": [B],
            "name": "Синт-Специалист",
            "department": "Деп 1",
            "block": "Блок 1",
        },
        {"key": C, "keys": [C], "name": "Синт-Директор", "department": "Деп 2", "block": LEAD},
    ]

    # связь с другим юрлицом той же управленческой ничего не меняет, снятие возвращает в список
    assert (await patch(client, linked.id, management_key=None)).status_code == 200
    assert [p["key"] for p in await unlinked(client)] == [A, B, C]

    # слитая должность уходит из списка, если связана по любому из своих ключей
    await add_org(db, [*ORG, *MERGED])
    merged = await add_legal(db, E2, "Синт-Помощник")
    assert [p["name"] for p in await unlinked(client)][-1:] == ["Синт-Помощник"]
    assert (await unlinked(client))[-1]["keys"] == [M_LEAD, M_EMPTY]
    assert (await patch(client, merged.id, management_key=M_EMPTY)).status_code == 200
    assert "Синт-Помощник" not in [p["name"] for p in await unlinked(client)]

    # неактивная юридическая должность связь не держит
    await add_legal(db, E2, "Синт-Бывший", C, is_active=False)
    assert "Синт-Директор" in [p["name"] for p in await unlinked(client)]


async def test_unlinked_without_org(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    assert await unlinked(client) == []


async def test_suggested_content(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, [*ORG, *MERGED])
    await add_reference(
        db,
        A,
        functions="Синт-функции ФМ",
        requirements="Синт-требования ФМ",
        note="Синт-примечание",
        fm_processes=(("1.1", "owner"), ("2.1", "participant")),
    )
    await add_process(db, "1.1", "Синт-процесс 1")
    await add_process(db, "2.1", "Синт-процесс 2", owner_key=A)
    await add_process(db, "3.1", "Синт-процесс 3", manager_key=A)
    lp = await add_legal(db, E1, "Синт-Инженер", A)
    await login(client, "admin")

    suggested = {
        "functions": "Синт-функции ФМ",
        "requirements": "Синт-требования ФМ\nСинт-примечание",
        "processes": [
            {"number": "2.1", "name": "Синт-процесс 2", "roles": ["process_owner", "participant"]},
            {"number": "3.1", "name": "Синт-процесс 3", "roles": ["process_manager"]},
            {"number": "1.1", "name": "Синт-процесс 1", "roles": ["owner"]},
        ],
    }
    r = await client.get(f"{API}/legal/positions/{lp.id}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["suggested"] == suggested
    assert body["functions"] is None and body["requirements"] is None
    assert body["has_functions"] is False and body["has_requirements"] is False

    # правка приоритетнее и не меняет то, что даёт управленческая
    r = await patch(client, lp.id, functions="Синт-функция")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["functions"] == "Синт-функция" and body["suggested"] == suggested
    assert body["has_functions"] is True and body["has_requirements"] is False
    row = next(x for x in await listing(client) if x["id"] == lp.id)
    assert row["has_functions"] is True and row["has_requirements"] is False
    assert "suggested" not in row and "functions" not in row

    # пустая строка снимает правку
    body = (await patch(client, lp.id, functions="  ")).json()
    assert body["functions"] is None and body["has_functions"] is False


async def test_set_roles_not_in_content(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Роли набора процесса (ADR-46) в содержание должности не входят — ни по своему ключу, ни
    по ключу-брату; порядок процессов от них не зависит. Окно должности их показывает."""
    await add_org(db, MERGED)
    await add_reference(db, M_LEAD, fm_processes=(("1.1", "participant"),))
    await add_process(db, "1.1", "Синт-процесс 1")
    await add_process(db, "2.1", "Синт-процесс 2", manager_key=M_LEAD)
    await add_process(db, "3.1", "Синт-процесс 3")
    db.add_all(
        ProcessRole(contour="developer", process_number=number, role=role, position_key=key)
        for number, role, key in (
            ("1.1", "executor", M_LEAD),
            ("2.1", "informed", M_EMPTY),
            ("3.1", "participant", M_LEAD),
        )
    )
    await db.commit()
    lp = await add_legal(db, E1, "Синт-Помощник", M_LEAD)
    await login(client, "admin")
    body = (await client.get(f"{API}/legal/positions/{lp.id}")).json()
    assert body["suggested"]["processes"] == [
        {"number": "2.1", "name": "Синт-процесс 2", "roles": ["process_manager"]},
        {"number": "1.1", "name": "Синт-процесс 1", "roles": ["participant"]},
    ]
    window = (await client.get(f"{API}/positions/{M_LEAD}")).json()
    assert {p["number"]: p["roles"] for p in window["processes"]} == {
        "1.1": ["process_executor", "participant"],
        "2.1": ["process_informed", "process_manager"],
        "3.1": ["process_participant"],
    }


async def test_suggested_skips_empty_parts(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    await add_reference(db, A, functions=None, requirements="", note="Синт-примечание")
    only_note = await add_legal(db, E1, "Синт-Инженер", A)
    await add_reference(db, B, requirements="Синт-требования ФМ", n=2)
    only_fm = await add_legal(db, E1, "Синт-Техник", B)
    await login(client, "admin")

    body = (await client.get(f"{API}/legal/positions/{only_note.id}")).json()
    assert body["suggested"] == {
        "functions": "",
        "requirements": "Синт-примечание",
        "processes": [],
    }
    body = (await client.get(f"{API}/legal/positions/{only_fm.id}")).json()
    assert body["suggested"]["requirements"] == "Синт-требования ФМ"


async def test_suggested_via_sibling_key(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Справочная должность заведена под другим ключом слитой должности — берётся она."""
    await add_org(db, MERGED)
    await add_reference(db, M_EMPTY, functions="Синт-функции ФМ")
    lp = await add_legal(db, E1, "Синт-Помощник", M_LEAD)
    await login(client, "admin")

    body = (await client.get(f"{API}/legal/positions/{lp.id}")).json()
    assert body["suggested"]["functions"] == "Синт-функции ФМ"


async def test_suggested_processes_over_sibling_keys(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Роль процесса может ссылаться на любой ключ слитой должности: процессы объединяются по
    всем ключам, роли одного процесса сливаются, порядок — как в карточке должности."""
    await add_org(db, MERGED)
    await add_reference(
        db,
        M_LEAD,
        functions="Синт-функции ФМ",
        fm_processes=(("1.1", "owner"), ("4.1", "participant")),
    )
    await add_process(db, "1.1", "Синт-процесс 1", manager_key=M_EMPTY)  # + роль по ФМ
    await add_process(db, "2.1", "Синт-процесс 2", owner_key=M_EMPTY, methodologist_key=M_LEAD)
    await add_process(db, "3.1", "Синт-процесс 3", manager_key=M_LEAD)
    await add_process(db, "4.1", "Синт-процесс 4")
    lp = await add_legal(db, E1, "Синт-Помощник", M_LEAD)
    await login(client, "admin")

    body = (await client.get(f"{API}/legal/positions/{lp.id}")).json()
    assert body["suggested"]["functions"] == "Синт-функции ФМ"
    assert body["suggested"]["processes"] == [
        {
            "number": "2.1",
            "name": "Синт-процесс 2",
            "roles": ["process_owner", "process_methodologist"],
        },
        {"number": "1.1", "name": "Синт-процесс 1", "roles": ["process_manager", "owner"]},
        {"number": "3.1", "name": "Синт-процесс 3", "roles": ["process_manager"]},
        {"number": "4.1", "name": "Синт-процесс 4", "roles": ["participant"]},
    ]
    # связь по второму ключу даёт то же самое
    assert (await patch(client, lp.id, management_key=M_EMPTY)).json()["suggested"] == body[
        "suggested"
    ]


async def test_suggested_processes_without_reference_position(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Справочной должности нет, но процесс ссылается на второй ключ слитой должности."""
    await add_org(db, MERGED)
    await add_process(db, "3.1", "Синт-процесс 3", manager_key=M_EMPTY)
    lp = await add_legal(db, E1, "Синт-Помощник", M_LEAD)
    await login(client, "admin")

    body = (await client.get(f"{API}/legal/positions/{lp.id}")).json()
    assert body["suggested"] == {
        "functions": "",
        "requirements": "",
        "processes": [{"number": "3.1", "name": "Синт-процесс 3", "roles": ["process_manager"]}],
    }


async def test_suggested_empty_without_link_or_reference(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    free = await add_legal(db, E1, "Синт-Инженер")
    no_ref = await add_legal(db, E1, "Синт-Техник", B)
    await login(client, "admin")
    empty = {"functions": "", "requirements": "", "processes": []}
    for lp in (free, no_ref):
        body = (await client.get(f"{API}/legal/positions/{lp.id}")).json()
        assert body["suggested"] == empty, lp.name


async def test_list_filters_and_shape(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    await add_legal(db, E2, "Синт-Инженер", A, "0.5")
    await add_legal(db, E1, "Синт-Инженер", A, "1", functions="Синт-функция")
    await add_legal(db, E1, "Синт-Техник", is_active=False, source="manual")
    await login(client, "admin")

    rows = await listing(client)
    assert [(r["legal_entity"], r["name"]) for r in rows] == [
        (E1, "Синт-Инженер"),
        (E1, "Синт-Техник"),
        (E2, "Синт-Инженер"),
    ]
    first = rows[0]
    assert set(first) == {
        "id", "legal_entity", "subdivision", "name", "rate", "source", "is_active",
        "management_key", "management", "has_functions", "has_requirements",
    }  # fmt: skip
    assert first["rate"] == 1 and rows[2]["rate"] == 0.5 and rows[1]["rate"] is None
    assert (first["source"], first["is_active"], first["management_key"]) == ("file", True, A)
    assert first["management"]["name"] == "Синт-Начальник"
    assert first["has_functions"] is True and rows[2]["has_functions"] is False

    assert [r["name"] for r in await listing(client, active="true")] == [
        "Синт-Инженер",
        "Синт-Инженер",
    ]
    assert [r["name"] for r in await listing(client, active="false")] == ["Синт-Техник"]
    assert [r["legal_entity"] for r in await listing(client, legal_entity=E2)] == [E2]
    assert await listing(client, legal_entity=E1, subdivision="Нет такого") == []
    assert len(await listing(client, legal_entity=E1, subdivision="")) == 2  # без подразделения


async def test_list_positions_filter_management_key(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Юридическое подчинение в карточке должности: по всем ключам слитой должности."""
    await add_org(db, [*ORG, *MERGED])
    await add_legal(db, E1, "Синт-Инженер", A)
    await add_legal(db, E2, "Синт-Инженер", B)
    await add_legal(db, E1, "Синт-Помощник", M_LEAD)
    await add_legal(db, E2, "Синт-Помощник", M_EMPTY)
    await add_legal(db, E1, "Синт-Техник")  # без связи
    await add_legal(db, E1, "Синт-Чужой", A, contour="mc")
    await login(client, "admin")

    async def by_keys(*keys: str) -> list[tuple[str, str]]:
        r = await client.get(f"{API}/legal/positions", params=[("management_key", k) for k in keys])
        assert r.status_code == 200, r.text
        assert FIO not in r.text
        return [(p["legal_entity"], p["name"]) for p in r.json()]

    assert await by_keys(A) == [(E1, "Синт-Инженер")]
    assert await by_keys(M_LEAD, M_EMPTY) == [(E1, "Синт-Помощник"), (E2, "Синт-Помощник")]
    assert await by_keys(A, B) == [(E1, "Синт-Инженер"), (E2, "Синт-Инженер")]
    assert await by_keys(C) == []
    assert len(await by_keys()) == 5  # без фильтра — все должности контура
    r = await client.get(f"{API}/legal/positions", params={"management_key": A, "legal_entity": E2})
    assert r.json() == []  # фильтры складываются


async def test_create_manual(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    r = await client.post(
        f"{API}/legal/positions",
        json={"legal_entity": f" {E1} ", "subdivision": "Синт-отдел", "name": "Синт-Мастер",
              "rate": 2.5},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["legal_entity"], body["subdivision"], body["name"]) == (
        E1,
        "Синт-отдел",
        "Синт-Мастер",
    )
    assert (body["source"], body["is_active"], body["rate"]) == ("manual", True, 2.5)
    assert body["management_key"] is None and body["management"] is None
    assert body["suggested"] == {"functions": "", "requirements": "", "processes": []}

    # подразделение и ставки необязательны
    r = await client.post(
        f"{API}/legal/positions", json={"legal_entity": E1, "name": "Синт-Слесарь"}
    )
    assert r.status_code == 201, r.text
    assert (r.json()["subdivision"], r.json()["rate"]) == ("", None)

    # дубль (юрлицо, подразделение, должность) — 409
    r = await client.post(
        f"{API}/legal/positions",
        json={"legal_entity": E1, "subdivision": "Синт-отдел", "name": "Синт-Мастер"},
    )
    assert r.status_code == 409, r.text

    for bad in (
        {"legal_entity": "", "name": "Синт-Мастер"},
        {"legal_entity": E1, "name": "   "},
        {"legal_entity": E1, "name": "Синт-Мастер", "rate": -1},
        {"legal_entity": E1, "name": "Синт-Мастер", "rate": 100000},
        {"legal_entity": E1, "name": "Синт-Мастер", "rate": 0.555},
        {"legal_entity": E1, "name": "Синт-Мастер", "source": "file"},
        {"legal_entity": E1, "name": "Синт-Мастер", "management_key": A},
        {"legal_entity": E1, "name": "я" * 301},
    ):
        r = await client.post(f"{API}/legal/positions", json=bad)
        assert r.status_code == 422, bad

    db.expire_all()
    stored = (await db.execute(select(LegalPosition).order_by(LegalPosition.id))).scalars().all()
    assert [(p.name, p.source, p.rate) for p in stored] == [
        ("Синт-Мастер", "manual", Decimal("2.50")),
        ("Синт-Слесарь", "manual", None),
    ]
    log = (
        await db.execute(select(ChangeLog).where(ChangeLog.entity == "legal_position"))
    ).scalars()
    assert [(e.field, e.old_value, e.new_value) for e in log] == [
        ("created", None, "Синт-Мастер"),
        ("created", None, "Синт-Слесарь"),
    ]


async def test_patch_fields(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    lp = await add_legal(db, E1, "Синт-Инженер", A, "1", source="manual")
    other = await add_legal(db, E1, "Синт-Техник", None, "1")
    await login(client, "admin")

    r = await patch(
        client, lp.id, name="Синт-Главный инженер", rate=0.75, requirements="Синт-требования"
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["name"], body["rate"], body["requirements"]) == (
        "Синт-Главный инженер", 0.75, "Синт-требования",
    )  # fmt: skip
    assert body["management_key"] == A  # не переданное не меняется

    assert (await patch(client, lp.id, rate=None)).json()["rate"] is None  # ставки можно очистить
    assert (await patch(client, lp.id)).status_code == 200  # пустая правка — ничего не меняет

    r = await patch(client, lp.id, name=other.name)  # такая должность в этом юрлице уже есть
    assert r.status_code == 409, r.text
    for bad in (
        {"name": None},
        {"name": ""},
        {"rate": -0.5},
        {"rate": 1000000},
        {"legal_entity": E2},
        {"is_active": False},
        {"source": "manual"},
        {"functions": "я" * 20001},
        {"management_key": ""},
    ):
        assert (await patch(client, lp.id, **bad)).status_code == 422, bad

    assert (await patch(client, 999999, name="Синт-Нет")).status_code == 404


async def test_rename_only_manual(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Название строки из файла меняется в файле: иначе следующая загрузка заведёт строку
    под прежним названием без правок содержания ДИ, а переименованную деактивирует."""
    from_file = await add_legal(db, E1, "Синт-Инженер", None, "1", functions="Синт-функция")
    manual = await add_legal(db, E1, "Синт-Техник", None, "1", source="manual")
    taken = await add_legal(db, E1, "Синт-Слесарь", source="manual")
    file_id, manual_id, taken_name = from_file.id, manual.id, taken.name
    await login(client, "admin")

    r = await patch(client, file_id, name="Синт-Главный инженер", rate=0.1)
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "Название должности из файла связки меняется в файле"
    db.expire_all()
    row = await db.get(LegalPosition, file_id)
    assert row is not None
    assert (row.name, row.rate, row.functions) == ("Синт-Инженер", Decimal("1.00"), "Синт-функция")
    assert (
        await db.execute(select(ChangeLog))
    ).first() is None  # ничего не применено и не записано

    # то же название и правка остальных полей строки из файла допустимы
    r = await patch(client, file_id, name="Синт-Инженер", rate=0.1, functions="Синт-новая")
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["rate"], r.json()["functions"]) == (
        "Синт-Инженер",
        0.1,
        "Синт-новая",
    )

    # ручную переименовать можно; занятое название — по-прежнему 409
    r = await patch(client, manual_id, name="Синт-Главный техник")
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Синт-Главный техник"
    r = await patch(client, manual_id, name=taken_name)
    assert r.status_code == 409, r.text
    assert r.json()["detail"] != "Название должности из файла связки меняется в файле"


async def test_delete_only_manual(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    from_file = await add_legal(db, E1, "Синт-Инженер")
    manual = await add_legal(db, E1, "Синт-Техник", source="manual")
    await login(client, "admin")

    r = await client.delete(f"{API}/legal/positions/{from_file.id}")
    assert r.status_code == 409, r.text
    assert (await client.get(f"{API}/legal/positions/{from_file.id}")).status_code == 200

    r = await client.delete(f"{API}/legal/positions/{manual.id}")
    assert r.status_code == 204, r.text
    assert (await client.get(f"{API}/legal/positions/{manual.id}")).status_code == 404
    assert (await client.delete(f"{API}/legal/positions/{manual.id}")).status_code == 404

    db.expire_all()
    log = (
        await db.execute(select(ChangeLog).where(ChangeLog.entity == "legal_position"))
    ).scalars()
    assert [(e.field, e.old_value, e.new_value) for e in log] == [("deleted", "Синт-Техник", None)]


async def test_change_log(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    lp = await add_legal(db, E1, "Синт-Инженер", None, "1", source="manual")
    lp_id = lp.id
    await login(client, "admin")

    r = await patch(
        client,
        lp_id,
        management_key=A,
        rate=0.5,
        name="Синт-Главный инженер",
        functions="Синт-секретный текст функций",
        requirements="Синт-секретный текст требований",
    )
    assert r.status_code == 200, r.text
    # повтор тех же значений и неизменные поля не пишутся
    r = await patch(client, lp_id, rate=0.5, functions="Синт-секретный текст функций")
    assert r.status_code == 200, r.text

    db.expire_all()
    log = (
        await db.execute(
            select(ChangeLog).where(ChangeLog.entity == "legal_position").order_by(ChangeLog.id)
        )
    ).scalars().all()  # fmt: skip
    assert len(log) == 5  # по записи на изменённое поле; повтор значений не пишет дублей
    assert {e.field: (e.old_value, e.new_value) for e in log} == {
        "management_key": (None, A),
        "rate": ("1.00", "0.50"),
        "name": ("Синт-Инженер", "Синт-Главный инженер"),
        "functions": (None, None),  # содержание ДИ — только имя поля, без значений
        "requirements": (None, None),
    }
    assert {e.entity_key for e in log} == {str(lp_id)}
    assert all(e.contour == "developer" and e.user_id is not None for e in log)
    assert "секретный" not in " ".join(str(v) for e in log for v in (e.old_value, e.new_value))

    # смена текста — снова только поле
    assert (await patch(client, lp_id, functions="Синт-другой текст")).status_code == 200
    db.expire_all()
    rows = (await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars().all()
    assert len(rows) == 6
    last = rows[-1]
    assert (last.field, last.old_value, last.new_value) == ("functions", None, None)


async def test_roles_and_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    dev = await add_legal(db, E1, "Синт-Инженер")
    mc = await add_legal(db, E1, "Синт-Техник", contour="mc", source="manual")
    dev_id, mc_id = dev.id, mc.id
    await add_org(db, ORG, contour="mc")
    routes = [
        ("GET", "/legal/positions", None),
        ("POST", "/legal/positions", {"legal_entity": E1, "name": "Синт-Роль"}),
        ("GET", f"/legal/positions/{dev_id}", None),
        ("PATCH", f"/legal/positions/{dev_id}", {"name": "Синт-Роль"}),
        ("DELETE", f"/legal/positions/{dev_id}", None),
        ("GET", "/legal/unlinked", None),
    ]
    for method, path, body in routes:
        r = await client.request(method, f"{API}{path}", json=body)
        assert r.status_code == 401, (method, path)
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        for method, path, body in routes:
            r = await client.request(method, f"{API}{path}", json=body)
            # гость читает, но не меняет (ADR-22)
            assert r.status_code == (200 if method == "GET" else 403), (role, method, path)
        await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    mc_headers = {"X-Contour": "mc"}
    r = await client.get(f"{API}/legal/positions", headers=mc_headers)
    assert r.status_code == 200 and [p["id"] for p in r.json()] == [mc_id]  # только свой контур
    r = await client.get(f"{API}/legal/positions/{dev_id}", headers=mc_headers)
    assert r.status_code == 404
    await client.post(f"{API}/auth/logout")

    # admin контура mc: видит свои, чужие id — 404; свой контур в данных не смешивается
    await login(client, "mc_admin")
    assert [r["id"] for r in await _list(client, mc_headers)] == [mc_id]
    r = await client.get(f"{API}/legal/unlinked", headers=mc_headers)
    assert [p["key"] for p in r.json()] == [A, B, C]
    for method, body in (("GET", None), ("PATCH", {"name": "Синт-Роль"}), ("DELETE", None)):
        r = await client.request(
            method, f"{API}/legal/positions/{dev_id}", json=body, headers=mc_headers
        )
        assert r.status_code == 404, method
    r = await client.patch(
        f"{API}/legal/positions/{mc_id}", json={"management_key": A}, headers=mc_headers
    )
    assert r.status_code == 200, r.text  # ключ из оргструктуры mc
    r = await client.post(
        f"{API}/legal/positions",
        json={"legal_entity": E1, "name": "Синт-Новая"},
        headers=mc_headers,
    )
    assert r.status_code == 201
    await client.post(f"{API}/auth/logout")

    # developer не видит должностей mc: ни в списке, ни по id; ключ не из его оргструктуры — 422
    await login(client, "admin")
    assert [r["id"] for r in await listing(client)] == [dev_id]
    assert (await client.get(f"{API}/legal/positions/{mc_id}")).status_code == 404
    assert (await client.delete(f"{API}/legal/positions/{mc_id}")).status_code == 404
    assert (
        await patch(client, dev_id, management_key=A)
    ).status_code == 422  # в developer нет оргструктуры
    db.expire_all()
    assert (await db.get(LegalPosition, mc_id)).name == "Синт-Техник"  # type: ignore[union-attr]


async def _list(client: httpx.AsyncClient, headers: dict[str, str]) -> list[dict[str, Any]]:
    r = await client.get(f"{API}/legal/positions", headers=headers)
    assert r.status_code == 200, r.text
    body: list[dict[str, Any]] = r.json()
    return body


async def test_out_of_range_id_is_422(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """id вне BigInteger (и не больше нуля) — 422 проверки параметра, а не 500 из БД."""
    await login(client, "admin")
    for bad in (2**63, 10**30, 0, -1):
        for method, body in (("GET", None), ("PATCH", {"name": "Синт-Роль"}), ("DELETE", None)):
            r = await client.request(method, f"{API}/legal/positions/{bad}", json=body)
            assert r.status_code == 422, (bad, method)
    assert (await client.get(f"{API}/legal/positions/{2**63 - 1}")).status_code == 404


async def test_responses_are_no_store(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Списки и карточки /api/v1/legal* не кэшируются (названия и тексты ДИ вводятся вручную)."""
    lp = await add_legal(db, E1, "Синт-Инженер")
    await login(client, "admin")
    for path in ("/legal/positions", f"/legal/positions/{lp.id}", "/legal/unlinked"):
        r = await client.get(f"{API}{path}")
        assert r.status_code == 200, path
        assert r.headers["cache-control"] == "no-store", path
    r = await client.get(f"{API}/legal/positions/{lp.id + 1}")
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"


async def test_audit_shows_all_entities_to_every_role(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Журнал /audit (ADR-22): любая роль контура, включая гостя, видит все сущности —
    юридические должности, форму ДИ и записи модуля рисков; записи entity user — никто."""
    entities = {"position", "process", "risk", "risk_action", "legal_position", "jd_template"}
    for entity in (*sorted(entities), "user"):
        db.add(ChangeLog(contour="developer", entity=entity, entity_key="Синт", field="x"))
    await db.commit()
    await login(client, "admin")
    r = await client.post(f"{API}/legal/positions", json={"legal_entity": E1, "name": "Синт-Роль"})
    assert r.status_code == 201, r.text
    await client.post(f"{API}/auth/logout")

    for role in ("admin", "calc_user", "viewer"):
        await login(client, role)
        log = (await client.get(f"{API}/audit", params={"limit": 500})).json()
        seen = {i["entity"] for i in log["items"]}
        assert entities <= seen, role
        assert "user" not in seen, role
        r = await client.get(f"{API}/audit", params={"entity": "position"})
        assert r.json()["total"] == 1
        await client.post(f"{API}/auth/logout")


async def test_list_positions_management_key_limits(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Не больше 100 ключей management_key по 500 символов — иначе 422 (аудит безопасности
    спринта 30)."""
    await login(client, "admin")
    many = [("management_key", f"Синт|Блок|{i}") for i in range(101)]

    async def status(params: list[tuple[str, str]]) -> int:
        return (await client.get(f"{API}/legal/positions", params=params)).status_code

    assert await status(many) == 422
    assert await status([("management_key", "К" * 501)]) == 422
    assert await status(many[:100]) == 200
    assert await status([("management_key", "К" * 500)]) == 200
