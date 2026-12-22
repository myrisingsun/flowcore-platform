"""Состояние заполнения контура GET /api/v1/home/readiness (спринт 54): шаги по порядку,
обязательность, счётчики и даты, незаданные параметры портфеля; контуры независимы, ФИО нет."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import event, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import (
    ChangeLog,
    FmImport,
    FmRow,
    ItSystem,
    LegalPosition,
    OrgImport,
    OrgRow,
    Process,
    ProcessImport,
    Setting,
    User,
)
from app.db.risk_models import Risk
from app.demo.fill import fill_demo
from app.demo.mc import fill_mc
from app.demo.seed import load_neutral_seed
from app.services import readiness as readiness_service
from tests.api.test_processes import login

URL = "/api/v1/home/readiness"
DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
DEV_STEPS = ["org", "processes", "fm", "it_systems", "legal", "risks", "settings", "request"]
MC_STEPS = ["org", "processes", "it_systems", "legal", "risks"]
PARAMS = [f"G0{n}" for n in range(1, 10)]
FIO = "Синт-Фамилия Имя"


async def readiness(client: httpx.AsyncClient, headers: dict[str, str]) -> dict[str, Any]:
    r = await client.get(URL, headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    data = r.json()
    assert set(data) == {"contour", "steps"} and data["contour"] == headers["X-Contour"]
    for step in data["steps"]:
        assert set(step) == {"id", "required", "done", "count", "updated_at", "missing"}
        assert step["missing"] == [] or step["id"] == "settings"
    return {step["id"]: step for step in data["steps"]}


def done(steps: dict[str, Any]) -> list[str]:
    return [k for k, step in steps.items() if step["done"]]


async def admin_of(db: AsyncSession, users: dict[str, str]) -> User:
    return (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()


def when(value: str) -> datetime:
    return datetime.fromisoformat(value)


# ---------- доступ ----------


async def test_access(
    client: httpx.AsyncClient, users: dict[str, str], contour_users: dict[str, Any]
) -> None:
    r = await client.get(URL, headers=DEV)
    assert r.status_code == 401
    assert r.headers["cache-control"] == "no-store"
    await login(client, "mc_viewer")
    assert list(await readiness(client, MC)) == MC_STEPS
    assert (await client.get(URL, headers=DEV)).status_code == 403


# ---------- пустой контур ----------


async def test_empty_contours(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    for headers, ids, required in (
        (DEV, DEV_STEPS, {"org", "processes", "settings", "request"}),
        (MC, MC_STEPS, {"org", "processes"}),
    ):
        steps = await readiness(client, headers)
        assert list(steps) == ids
        assert {k for k, step in steps.items() if step["required"]} == required
        assert done(steps) == []
        assert all(s["count"] == 0 and s["updated_at"] is None for s in steps.values())
        if "settings" in steps:  # строк параметров ещё нет — не задан ни один
            assert steps["settings"]["missing"] == PARAMS


# ---------- демо-набор ----------


async def test_after_demo(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    await load_neutral_seed(db)
    await fill_demo(db, await admin_of(db, users))
    await login(client, "viewer")

    steps = await readiness(client, DEV)
    assert done(steps) == [s for s in DEV_STEPS if s != "settings"]
    assert all(steps[s]["count"] > 0 and steps[s]["updated_at"] for s in DEV_STEPS)
    assert steps["settings"]["missing"] == ["G02", "G03"]
    assert steps["settings"]["count"] == 7

    await login(client, "calc_user")
    for code in ("G02", "G03"):
        r = await client.patch(f"/api/v1/settings/{code}", json={"value": 1}, headers=DEV)
        assert r.status_code == 200, r.text
    steps = await readiness(client, DEV)
    assert done(steps) == DEV_STEPS
    assert steps["settings"]["missing"] == [] and steps["settings"]["count"] == 9

    await login(client, "admin")
    assert done(await readiness(client, MC)) == ["org", "processes", "risks"]


async def test_other_contour_does_not_count(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    await fill_mc(db, await admin_of(db, users))
    await login(client, "admin")
    assert done(await readiness(client, MC)) == ["org", "processes", "risks"]
    assert done(await readiness(client, DEV)) == []


# ---------- счётчики и даты ----------


async def add_data(db: AsyncSession, contour: str, n: int) -> None:
    """По n строк каждого раздела (без рисков и расчёта), все поля с людьми — «Синт-…»."""
    org = OrgImport(contour=contour, file_name=f"{FIO}.xlsx", rows_count=n)
    fm = FmImport(contour=contour, file_name=f"{FIO}.xlsx", rows_count=n)
    db.add_all([org, fm])
    await db.flush()
    for i in range(n):
        key = f"Отдел||Синт-должность {i}"
        db.add_all([
            OrgRow(import_id=org.id, row_no=i, department="Отдел", position_raw="Синт-должность",
                   position_norm="Синт-должность", key=key, fio=FIO, manager_fio=FIO),
            FmRow(import_id=fm.id, n=i + 1),
            Process(contour=contour, number=f"1.{i + 1}", depth=2, sort=i, name="Синт-процесс",
                    owner=FIO),
            ItSystem(contour=contour, name=f"Синт-система {i}", owner=FIO),
            LegalPosition(contour=contour, legal_entity="ООО «Синт»", name=f"Синт-юр {i}",
                          source="manual"),
        ])  # fmt: skip
    await db.commit()


async def test_counts_dates_and_no_names(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    await add_data(db, "developer", 3)
    # выключенные записи шаг не выполняют и не считаются
    db.add_all([
        ItSystem(contour="developer", name="Синт-архив", is_active=False),
        LegalPosition(contour="developer", legal_entity="ООО «Синт»", name="Синт-архив",
                      source="manual", is_active=False),
        # строка матрицы с тем же номером из новой загрузки — та же строка матрицы
        fm := FmImport(contour="developer", file_name="synt-2.xlsx", rows_count=1),
    ])  # fmt: skip
    await db.flush()
    db.add(FmRow(import_id=fm.id, n=1))
    await db.commit()
    await login(client, "viewer")
    r = await client.get(URL, headers=DEV)
    assert "Синт" not in r.text
    steps = await readiness(client, DEV)
    assert {k: s["count"] for k, s in steps.items() if s["count"]} == dict.fromkeys(
        ("org", "processes", "fm", "it_systems", "legal"), 3
    )


async def test_org_is_the_last_upload(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    old, new = datetime(2026, 11, 1, tzinfo=UTC), datetime(2026, 12, 1, tzinfo=UTC)
    db.add(OrgImport(contour="developer", file_name="1.xlsx", rows_count=9, created_at=old))
    await db.flush()
    db.add(OrgImport(contour="developer", file_name="2.xlsx", rows_count=4, created_at=new))
    await db.commit()
    await login(client, "viewer")
    step = (await readiness(client, DEV))["org"]
    assert step["count"] == 4 and when(step["updated_at"]) == new


async def test_processes_date_is_upload_or_later_edit(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    loaded, edited = datetime(2026, 11, 1, tzinfo=UTC), datetime(2026, 11, 5, tzinfo=UTC)
    db.add_all([
        Process(contour="developer", number="1.1", depth=2, sort=1, name="Синт-процесс"),
        ProcessImport(contour="developer", file_name="p.xlsx", rows_count=1, created_at=loaded),
        # правка в другом контуре на дату шага не влияет
        ChangeLog(contour="mc", entity="process", entity_key="1.1", field="name",
                  ts=datetime(2026, 11, 9, tzinfo=UTC)),
    ])  # fmt: skip
    await db.commit()
    await login(client, "viewer")
    step = (await readiness(client, DEV))["processes"]
    assert when(step["updated_at"]) == loaded

    db.add(ChangeLog(contour="developer", entity="process", entity_key="1.1", field="name",
                     ts=edited))  # fmt: skip
    await db.commit()
    step = (await readiness(client, DEV))["processes"]
    assert when(step["updated_at"]) == edited


async def test_zero_value_is_set(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    await load_neutral_seed(db)
    await db.execute(
        update(Setting).where(Setting.code.in_(("G02", "G03"))).values(value=Decimal(0))
    )
    await db.commit()
    await login(client, "viewer")
    assert (await readiness(client, DEV))["settings"]["done"] is True


async def test_deleted_risks_do_not_count(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    """Удаление риска мягкое: строка остаётся, в реестре и в счётчике её нет."""
    gone = datetime(2026, 12, 1, tzinfo=UTC)
    db.add_all([
        Risk(contour="developer", code="R-01", name="Синт-риск 1"),
        Risk(contour="developer", code="R-02", name="Синт-риск 2", deleted_at=gone),
    ])  # fmt: skip
    await db.commit()
    await login(client, "viewer")
    step = (await readiness(client, DEV))["risks"]
    assert step["count"] == 1 and step["done"] is True

    await db.execute(update(Risk).values(deleted_at=gone))
    await db.commit()
    step = (await readiness(client, DEV))["risks"]
    assert (step["count"], step["done"], step["updated_at"]) == (0, False, None)


def test_unknown_step_is_an_error() -> None:
    with pytest.raises(ValueError, match="synt"):
        readiness_service._statement("synt", "developer")


async def test_query_count_does_not_grow(
    client: httpx.AsyncClient, db: AsyncSession, engine: AsyncEngine, users: dict[str, str]
) -> None:
    await login(client, "viewer")
    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(args[2])

    async def queries() -> int:
        statements.clear()
        await readiness(client, DEV)
        return len(statements)

    event.listen(engine.sync_engine, "before_cursor_execute", count)
    try:
        before = await queries()
        await add_data(db, "developer", 40)
        after = await queries()
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", count)
    assert after == before
