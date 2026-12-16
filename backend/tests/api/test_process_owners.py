"""Владельцы процессов (спринт 48): GET /processes/owners — сотрудники должностей-владельцев
по последней загрузке оргструктуры и несопоставленные владельцы.

ФИО — только вымышленные «Синт-…»."""

import logging
from typing import Any

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db.models import OrgImport, OrgRow, Process
from app.services import process_owners
from tests.api.test_process_edit import K_EMPTY, K_LIT, add_merged_org
from tests.api.test_processes import login

API = "/api/v1"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
URL = f"{API}/processes/owners"

# (ФИО, должность, департамент, блок); ключ — «департамент|блок|должность»
Person = tuple[str | None, str, str, str | None]


def key_of(dep: str, block: str | None, pos: str) -> str:
    return f"{dep}|{block or ''}|{pos}"


async def add_org(db: AsyncSession, contour: str, people: list[Person]) -> int:
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(people))
    db.add(imp)
    await db.flush()
    for n, (fio, pos, dep, block) in enumerate(people, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block=block,
                level=n,
                position_raw=pos,
                position_norm=pos,
                key=key_of(dep, block, pos),
                fio=fio,
            )
        )
    await db.commit()
    return imp.id


async def add_process(
    db: AsyncSession,
    number: str,
    sort: int,
    owner_key: str | None = None,
    owner: str | None = None,
    contour: str = "developer",
) -> None:
    db.add(
        Process(
            contour=contour,
            number=number,
            depth=number.count(".") + 1,
            sort=sort,
            name=f"Синт-процесс {number}",
            owner=owner,
            owner_key=owner_key,
        )
    )
    await db.commit()


def proc(number: str) -> dict[str, str]:
    return {"number": number, "name": f"Синт-процесс {number}"}


async def get(client: httpx.AsyncClient, headers: dict[str, str] = DEV) -> dict[str, Any]:
    r = await client.get(URL, headers=headers)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


ENG = key_of("Стройка", None, "Инженер")
FIN = key_of("Финансы", "Блок Б", "Экономист")


async def test_two_people_one_position(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(
        db,
        "developer",
        [
            ("Синт-Орлов Б.Б.", "Инженер", "Стройка", None),
            ("Синт-Сидоров Виктор", "Инженер", "Стройка", None),
        ],
    )
    await add_process(db, "1", 1, owner_key=ENG)
    await add_process(db, "2", 2, owner_key=ENG)
    await login(client, "viewer")
    body = await get(client)
    assert [(r["fio"], r["processes"]) for r in body["rows"]] == [
        ("Синт-Орлов Б.Б.", [proc("1"), proc("2")]),
        ("Синт-Сидоров Виктор", [proc("1"), proc("2")]),
    ]
    row = body["rows"][0]
    assert (row["department"], row["block"], row["position"]) == (
        "Стройка",
        "Руководство департамента",
        "Инженер",
    )
    assert row["owner_key"] == ENG and row["keys"] == [ENG]
    assert body["import"]["file_name"] == "synthetic.xlsx"
    assert body["unmatched"] == []


async def test_vacancy_one_row(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(
        db,
        "developer",
        [(None, "Инженер", "Стройка", None), ("Вакансия", "Инженер", "Стройка", None)],
    )
    await add_process(db, "1", 1, owner_key=ENG)
    await login(client, "viewer")
    rows = (await get(client))["rows"]
    assert len(rows) == 1 and rows[0]["fio"] is None and rows[0]["processes"] == [proc("1")]


async def test_partly_vacant_only_employees(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(
        db,
        "developer",
        [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None), (None, "Инженер", "Стройка", None)],
    )
    await add_process(db, "1", 1, owner_key=ENG)
    await login(client, "viewer")
    rows = (await get(client))["rows"]
    assert [r["fio"] for r in rows] == ["Синт-Орлов Б.Б."]


async def test_same_fio_twice_one_row(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(
        db,
        "developer",
        [
            ("Синт-Орлов Б.Б.", "Инженер", "Стройка", None),
            ("Синт-Орлов Б.Б.", "Инженер", "Стройка", None),
        ],
    )
    await add_process(db, "1", 1, owner_key=ENG)
    await login(client, "viewer")
    assert [r["fio"] for r in (await get(client))["rows"]] == ["Синт-Орлов Б.Б."]


async def test_sibling_keys_one_position(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Ключи-братья слитой должности: одна группа строк с процессами обоих ключей."""
    await add_merged_org(db)
    await add_process(db, "1", 1, owner_key=K_LIT)
    await add_process(db, "2", 2, owner_key=K_EMPTY)
    await login(client, "viewer")
    body = await get(client)
    assert len(body["rows"]) == 1
    row = body["rows"][0]
    assert row["fio"] == "Синт-Кузнецова Дарья Дмитриевна"
    assert [p["number"] for p in row["processes"]] == ["1", "2"]
    assert set(row["keys"]) == {K_LIT, K_EMPTY}
    assert row["owner_key"] == row["keys"][0]


async def test_text_owner_unmatched(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_process(db, "1", 1, owner="Синт-текст")
    await login(client, "viewer")
    body = await get(client)
    assert body["rows"] == []
    assert body["unmatched"] == [
        {"owner": "Синт-текст", "owner_key": None, "processes": [proc("1")]}
    ]


async def test_stale_key_unmatched_uses_card_text(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None)])
    stale = key_of("Финансы", "Блок Б", "Экономист")
    await add_process(db, "1", 1, owner_key=stale, owner="Синт-прежний текст")
    await add_process(db, "2", 2, owner_key=stale)
    await add_process(db, "3", 3, owner_key="не ключ")
    await login(client, "viewer")
    body = await get(client)
    assert body["rows"] == []
    assert body["unmatched"] == [
        {"owner": "Синт-прежний текст", "owner_key": stale, "processes": [proc("1")]},
        {
            "owner": "Экономист — Блок Б — Финансы",
            "owner_key": stale,
            "processes": [proc("2")],
        },
        {"owner": "Должность не найдена", "owner_key": "не ключ", "processes": [proc("3")]},
    ]


async def test_no_owner_not_listed(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "developer", [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None)])
    await add_process(db, "1", 1)
    await add_process(db, "2", 2, owner="   ")
    await login(client, "viewer")
    body = await get(client)
    assert body["rows"] == [] and body["unmatched"] == []


async def test_order(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    """Департаменты, блоки и должности — по первой строке загрузки; процессы — по sort."""
    await add_org(
        db,
        "developer",
        [
            ("Синт-Первый А.А.", "Экономист", "Финансы", "Блок Б"),
            ("Синт-Второй А.А.", "Инженер", "Стройка", None),
            ("Синт-Третий А.А.", "Бухгалтер", "Финансы", "Блок А"),
            ("Синт-Четвёртый А.А.", "Аналитик", "Финансы", "Блок Б"),
        ],
    )
    keys = {
        "eco": key_of("Финансы", "Блок Б", "Экономист"),
        "eng": ENG,
        "acc": key_of("Финансы", "Блок А", "Бухгалтер"),
        "ana": key_of("Финансы", "Блок Б", "Аналитик"),
    }
    await add_process(db, "10", 1, owner_key=keys["eng"])
    await add_process(db, "2", 2, owner_key=keys["eng"])
    await add_process(db, "3", 3, owner_key=keys["ana"])
    await add_process(db, "4", 4, owner_key=keys["acc"])
    await add_process(db, "5", 5, owner_key=keys["eco"])
    await login(client, "viewer")
    rows = (await get(client))["rows"]
    assert [r["fio"] for r in rows] == [
        "Синт-Первый А.А.",
        "Синт-Четвёртый А.А.",
        "Синт-Третий А.А.",
        "Синт-Второй А.А.",
    ]
    assert [p["number"] for p in rows[3]["processes"]] == ["10", "2"]


async def test_no_org_import(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_process(db, "1", 1, owner_key=ENG)
    await login(client, "viewer")
    body = await get(client)
    assert body["import"] is None and body["rows"] == []
    assert [u["processes"] for u in body["unmatched"]] == [[proc("1")]]


async def test_other_contour_hidden(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, "mc", [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None)])
    await add_process(db, "1", 1, owner_key=ENG, contour="mc")
    await login(client, "admin")
    body = await get(client, DEV)
    assert body == {"import": None, "rows": [], "unmatched": []}
    assert len((await get(client, MC))["rows"]) == 1


async def test_roles(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    assert (await client.get(URL, headers=DEV)).status_code == 401
    for role in ("viewer", "calc_user"):
        await client.post(f"{API}/auth/logout")
        await login(client, role)
        assert (await client.get(URL, headers=DEV)).status_code == 200


async def test_no_store(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "viewer")
    r = await client.get(URL, headers=DEV)
    assert r.headers["cache-control"] == "no-store"


async def test_logs_without_names(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await add_org(db, "developer", [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None)])
    await add_process(db, "1", 1, owner_key=ENG)
    await add_process(db, "2", 2, owner="Синт-текст владельца")
    await login(client, "viewer")
    with caplog.at_level(logging.DEBUG):
        await get(client)
    text = "\n".join(
        f"{r.getMessage()} {sorted(r.__dict__.items(), key=str)}" for r in caplog.records
    )
    assert "Синт" not in text and "Орлов" not in text and "владельца" not in text
    assert any(r.getMessage() == "process_owners" for r in caplog.records)


async def test_query_count_constant(engine: AsyncEngine, db: AsyncSession) -> None:
    """Число SQL-запросов сервиса не зависит от числа процессов и не больше 5."""
    await add_org(
        db,
        "developer",
        [("Синт-Орлов Б.Б.", "Инженер", "Стройка", None)],
    )
    counts: list[int] = []
    for total in (3, 30):
        for n in range(total):
            number = f"{total}{n}"
            await add_process(
                db, number, int(number), owner_key=ENG if n % 2 else None, owner=f"Синт-{n}"
            )
        statements: list[str] = []

        def count(*args: Any, sink: list[str] = statements) -> None:
            sink.append(str(args[2]))

        event.listen(engine.sync_engine, "before_cursor_execute", count)
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as session:
                await process_owners.process_owners(session, "developer", None)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", count)
        counts.append(len(statements))
    assert counts[0] == counts[1] and counts[1] <= 5, counts
