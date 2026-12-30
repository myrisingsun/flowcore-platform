"""Очистка данных и демо-набор (S49): флаг сервера, доступ, отказы, списки таблиц, файлы.

Данные фикстур синтетические («Синт-…»); демо-набор строит сам сервис."""

import asyncio
import json
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

import app.db.models  # noqa: F401  все таблицы — в Base.metadata
import app.db.risk_models  # noqa: F401
from app.core.config import get_settings
from app.db.base import Base
from app.db.models import (
    Branding,
    ChangeLog,
    Driver,
    Job,
    OrgImport,
    OrgRow,
    ServiceSettings,
    UiPreference,
    User,
)
from app.demo import fill
from app.services import data_reset, orgchart_cache
from app.services.data_reset import PRESERVED_TABLES, RESET_TABLES, remove_files
from tests.api.test_requests import login
from tests.support.public_scan import deny_or_none

API = "/api/v1"
STATE = f"{API}/admin/data"
RESET = f"{API}/admin/data/reset"
WORD = "ОЧИСТИТЬ"
DISABLED = "Очистка данных на этом сервере выключена"
RUNNING = "Очистка уже идёт"
JOBS = "Идёт подготовка документов — дождитесь окончания заданий"
BUSY = "Сервис занят: идёт загрузка или другая операция. Повторите через минуту"
SEED_TABLES = {"drivers", "settings", "business_units", "subdivisions", "positions"}
SNAPSHOT_TABLES = (
    "users",
    "user_contour_roles",
    "ui_preferences",
    "branding",
    "service_settings",
    "service_images",
)
# таблицы, в которых демо-набор обязан оставить строки (спецификация, раздел «Тесты»)
DEMO_TABLES = (
    "process_flow",
    "control_point",
    "process_condition",
    "process_scenario",
    "process_artifact",
    "external_party",
    "project_stage",
    "project_gate",
    "gate_artifact",
    "gate_artifact_condition",
    "process_stage",
    "process_role",
    "process_assessments",
    "it_systems",
    "process_it_assessments",
    "legal_positions",
    "fm_row_processes",
)


@pytest.fixture(autouse=True)
def dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Path]]:
    """Каталоги заданий и доказательств — временные; флаг по умолчанию выключен."""
    paths = {"jobs": tmp_path / "jobs", "evidence": tmp_path / "evidence"}
    monkeypatch.setenv("JOBS_DIR", str(paths["jobs"]))
    monkeypatch.setenv("RISK_EVIDENCE_DIR", str(paths["evidence"]))
    monkeypatch.delenv("ALLOW_DATA_RESET", raising=False)
    get_settings.cache_clear()
    yield paths
    get_settings.cache_clear()


@pytest.fixture
def allow(dirs: dict[str, Path], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOW_DATA_RESET", "true")
    get_settings.cache_clear()


def body(mode: str = "empty", **extra: Any) -> dict[str, Any]:
    return {"mode": mode, "confirm": WORD, **extra}


async def admin_user(db: AsyncSession) -> User:
    return (await db.execute(select(User).where(User.login == "admin"))).scalar_one()


async def add_org(db: AsyncSession, contour: str, fios: list[str | None]) -> None:
    """Загрузка оргструктуры контура: строки с ФИО «Синт-…» и вакансии (None)."""
    imp = OrgImport(contour=contour, file_name="synt.xlsx")
    db.add(imp)
    await db.flush()
    db.add_all(
        OrgRow(
            import_id=imp.id,
            row_no=n,
            department="Синт-департамент",
            fio=fio,
            position_raw="Синт-должность",
            position_norm="Синт-должность",
            key="Синт-департамент||Синт-должность",
        )
        for n, fio in enumerate(fios, start=1)
    )
    await db.commit()


async def count(db: AsyncSession, table: str) -> int:
    return int((await db.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one())  # noqa: S608


async def snapshot(db: AsyncSession) -> dict[str, list[str]]:
    """Строки сохраняемых таблиц целиком (текстом), в стабильном порядке."""
    out = {}
    for table in SNAPSHOT_TABLES:
        rows = await db.execute(text(f"SELECT t::text FROM {table} t ORDER BY 1"))  # noqa: S608
        out[table] = list(rows.scalars())
    return out


def contour(state: dict[str, Any], code: str) -> dict[str, Any]:
    return next(c for c in state["contours"] if c["code"] == code)


def server_dump(caplog: pytest.LogCaptureFixture) -> str:
    records = [r for r in caplog.records if not r.name.startswith(("httpx", "httpcore"))]
    return caplog.text + json.dumps(
        [{k: str(v) for k, v in r.__dict__.items()} for r in records], ensure_ascii=False
    )


# ---- списки таблиц и файлы ----


def test_tables_split_covers_metadata() -> None:
    assert len(set(RESET_TABLES)) == len(RESET_TABLES)
    assert not set(RESET_TABLES) & PRESERVED_TABLES
    assert set(RESET_TABLES) | PRESERVED_TABLES == {
        t.fullname for t in Base.metadata.tables.values()
    }
    assert SEED_TABLES <= set(RESET_TABLES)
    assert {"settings", "jobs", "user_notifications", "risk.risks"} <= set(RESET_TABLES)


def test_remove_files_keeps_dirs_and_link_targets(tmp_path: Path) -> None:
    root = tmp_path / "root"
    dev = root / "developer"
    nested = dev / "nested"
    nested.mkdir(parents=True)
    (dev / "result.docx").write_bytes(b"synt")
    (nested / "inner.txt").write_bytes(b"synt")
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"target")
    outside_dir = tmp_path / "outside-dir"
    outside_dir.mkdir()
    (outside_dir / "keep.txt").write_bytes(b"target")
    (dev / "file-link").symlink_to(outside)
    (dev / "dir-link").symlink_to(outside_dir, target_is_directory=True)
    (root / "mc").symlink_to(outside_dir, target_is_directory=True)  # контур-ссылка не обходится
    (root / "stray.txt").write_bytes(b"synt")  # вне каталогов контуров

    assert remove_files(root) == 3

    assert not (dev / "result.docx").exists()
    assert not (dev / "file-link").is_symlink()
    assert not (dev / "dir-link").is_symlink()
    assert outside.read_bytes() == b"target"
    assert (outside_dir / "keep.txt").read_bytes() == b"target"
    assert (nested / "inner.txt").read_bytes() == b"synt"
    assert dev.is_dir()
    assert (root / "mc").is_symlink()
    assert (root / "stray.txt").exists()
    assert remove_files(tmp_path / "missing") == 0


# ---- доступ и отказы ----


async def test_access(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALLOW_DATA_RESET", "true")  # флаг не открывает доступ не-админам
    get_settings.cache_clear()
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    assert (await client.get(STATE)).status_code == 401
    assert (await client.post(RESET, json=body())).status_code == 401
    for role in ("viewer", "calc_user"):
        await login(client, role)
        r = await client.get(STATE)
        assert r.status_code == 403, role
        assert r.headers["cache-control"] == "no-store"
        assert (await client.post(RESET, json=body())).status_code == 403, role
    assert await count(db, "org_rows") == 1

    monkeypatch.delenv("ALLOW_DATA_RESET")
    get_settings.cache_clear()
    await login(client, "admin")
    r = await client.get(STATE)
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "allowed": False,
        "jobs_active": 0,
        "contours": [
            {"code": "developer", "employees": 1, "processes": 0, "requests": 0, "risks": 0},
            {"code": "mc", "employees": 0, "processes": 0, "requests": 0, "risks": 0},
        ],
    }
    r = await client.post(RESET, json=body())
    assert r.status_code == 403
    assert r.json()["detail"] == DISABLED
    assert r.headers["cache-control"] == "no-store"
    assert await count(db, "org_rows") == 1


async def test_validation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, allow: None
) -> None:
    await login(client, "admin")
    for bad in (
        {"mode": "empty", "confirm": "очистить"},
        {"mode": "empty", "confirm": "ОЧИСТИ"},
        {"mode": "all", "confirm": WORD},
        body(extra="x"),
        {"mode": "empty"},
    ):
        r = await client.post(RESET, json=bad)
        assert r.status_code == 422, bad
    await add_org(db, "developer", ["Синт-Сотрудник 001"])

    r = await client.post(RESET, json={"mode": "empty", "confirm": " ОЧИСТИТЬ "})
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["allowed"] is True
    assert [c["code"] for c in state["contours"]] == ["developer", "mc"]
    assert contour(state, "developer")["employees"] == 0
    assert await count(db, "drivers") > 0


async def test_refusal_order(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    engine: AsyncEngine,
    dirs: dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Порядок отказов спецификации (§API): 401 → 403 роль → 403 флаг → 422 → 409 «уже идёт»
    → 409 задания → 409 блокировки. Каждый шаг снимает причину предыдущего отказа."""

    def flag(on: bool) -> None:
        if on:
            monkeypatch.setenv("ALLOW_DATA_RESET", "true")
        else:
            monkeypatch.delenv("ALLOW_DATA_RESET", raising=False)
        get_settings.cache_clear()

    monkeypatch.setattr(data_reset, "LOCK_TIMEOUT", "200ms")
    admin = await admin_user(db)
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    job = Job(contour="developer", kind="jd", status="queued", created_by=admin.id)
    db.add(job)
    await db.commit()
    bad_bodies = (
        {"mode": "empty", "confirm": "очистить", "extra": "x"},
        {"mode": "all", "confirm": WORD},
        body(extra="x"),
        {},
    )

    flag(False)
    for bad in bad_bodies:  # аноним — 401 раньше тела
        assert (await client.post(RESET, json=bad)).status_code == 401, bad
    await login(client, "viewer")
    for bad in bad_bodies:  # не администратор — 403 роли раньше флага и тела
        r = await client.post(RESET, json=bad)
        assert r.status_code == 403, bad
        assert r.json()["detail"] == "Недостаточно прав для выполнения операции", bad
    await login(client, "admin")
    for bad in bad_bodies:  # флаг выключен — 403 флага раньше тела
        r = await client.post(RESET, json=bad)
        assert r.status_code == 403, bad
        assert r.json()["detail"] == DISABLED, bad
        assert r.headers["cache-control"] == "no-store"
    flag(True)
    for bad in bad_bodies:  # флаг включён — 422 раньше конфликтов
        assert (await client.post(RESET, json=bad)).status_code == 422, bad

    async with engine.connect() as other:
        await other.execute(text("LOCK TABLE org_rows IN ACCESS SHARE MODE"))
        async with data_reset._RESET_LOCK:  # сброс идёт, есть задание, таблица занята
            r = await client.post(RESET, json=body())
        assert (r.status_code, r.json()["detail"]) == (409, RUNNING)
        r = await client.post(RESET, json=body())  # есть задание, таблица занята
        assert (r.status_code, r.json()["detail"]) == (409, JOBS)
        job.status = "done"
        await db.commit()
        r = await client.post(RESET, json=body())  # таблица занята
        assert (r.status_code, r.json()["detail"]) == (409, BUSY)
        await other.rollback()

    assert await count(db, "org_rows") == 1
    assert await count(db, "jobs") == 1
    assert await count(db, "change_log") == 0


async def test_active_job_conflict(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, allow: None
) -> None:
    admin = await admin_user(db)
    await add_org(db, "developer", ["Синт-Сотрудник 001", None])
    db.add_all(
        [
            Job(contour="developer", kind="jd", status="queued", created_by=admin.id),
            Job(contour="mc", kind="jd", status="done", created_by=admin.id),
        ]
    )
    db.add(ChangeLog(contour="developer", entity="position", entity_key="k", field="f"))
    await db.commit()
    await login(client, "admin")

    r = await client.get(STATE)
    assert r.status_code == 200
    assert r.json()["jobs_active"] == 1
    assert contour(r.json(), "developer")["employees"] == 1  # вакансия не считается

    r = await client.post(RESET, json=body("demo"))
    assert r.status_code == 409
    assert r.json()["detail"] == JOBS
    assert await count(db, "jobs") == 2
    assert await count(db, "org_rows") == 2
    assert await count(db, "change_log") == 1


async def test_lock_timeout_conflict(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    engine: AsyncEngine,
    allow: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(data_reset, "LOCK_TIMEOUT", "200ms")
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    await login(client, "admin")
    async with engine.connect() as other:
        await other.execute(text("LOCK TABLE org_rows IN ACCESS SHARE MODE"))
        r = await client.post(RESET, json=body())
        await other.rollback()
    assert r.status_code == 409
    assert r.json()["detail"] == BUSY
    assert await count(db, "org_rows") == 1
    assert await count(db, "change_log") == 0  # запись о сбросе откатилась вместе с ним
    assert not data_reset._RESET_LOCK.locked()


async def test_concurrent_reset_conflict(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, allow: None
) -> None:
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    await login(client, "admin")
    async with data_reset._RESET_LOCK:
        r = await client.post(RESET, json=body())
    assert r.status_code == 409
    assert r.json()["detail"] == RUNNING
    assert await count(db, "org_rows") == 1


class _Deadlock(Exception):
    sqlstate = "40P01"  # deadlock_detected


async def test_deadlock_conflict(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    allow: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Взаимная блокировка на TRUNCATE (40P01) — тот же 409 «Сервис занят…», данные целы."""
    execute = AsyncSession.execute

    async def deadlock(self: AsyncSession, statement: Any, *args: Any, **kwargs: Any) -> Any:
        if str(statement).startswith("TRUNCATE"):
            raise DBAPIError(str(statement), None, _Deadlock())
        return await execute(self, statement, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "execute", deadlock)
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    await login(client, "admin")
    r = await client.post(RESET, json=body())
    assert (r.status_code, r.json()["detail"]) == (409, BUSY)
    assert await count(db, "org_rows") == 1
    assert await count(db, "change_log") == 0
    assert not data_reset._RESET_LOCK.locked()


async def test_job_queued_while_reset_waits(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    engine: AsyncEngine,
    allow: None,
) -> None:
    """Задание, поставленное в очередь, пока сброс ждёт блокировку jobs, не стирается: сброс
    сначала блокирует jobs, потом считает задания — 409 про задания, данные целы."""
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    await login(client, "admin")
    async with engine.connect() as other:
        await other.execute(
            text("INSERT INTO jobs (contour, kind, status) VALUES ('developer', 'jd', 'queued')")
        )
        task = asyncio.create_task(client.post(RESET, json=body()))
        for _ in range(250):  # сброс встал в ожидание блокировки
            waiting = await db.execute(text("SELECT count(*) FROM pg_locks WHERE NOT granted"))
            n = waiting.scalar_one()
            await db.commit()
            if n:
                break
            await asyncio.sleep(0.02)
        else:
            pytest.fail("сброс не ждёт блокировку")
        await other.commit()
        r = await task
    assert (r.status_code, r.json().get("detail")) == (409, JOBS)
    assert await count(db, "jobs") == 1
    assert await count(db, "org_rows") == 1
    assert await count(db, "change_log") == 0


async def test_files_failure_after_commit(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    allow: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Сбой удаления файлов после commit: очистка остаётся, кэш органиграммы сброшен, в логе —
    шаг files без ФИО; ошибка доходит до клиента, как у прочих сбоев после commit."""

    def boom(root: Path) -> int:
        raise PermissionError("files_failed")

    monkeypatch.setattr(data_reset, "remove_files", boom)
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    orgchart_cache.cache_put(("developer", 1, None, None, True, False), {"synt": True})
    await login(client, "admin")
    caplog.set_level(logging.INFO)
    caplog.clear()

    with pytest.raises(PermissionError, match="files_failed"):
        await client.post(RESET, json=body())
    assert not data_reset._RESET_LOCK.locked()
    assert not orgchart_cache._cache
    failed = [r for r in caplog.records if r.getMessage() == "data_reset_load_failed"]
    assert [
        (getattr(r, "step", None), getattr(r, "mode", None), getattr(r, "error_type", None))
        for r in failed
    ] == [("files", "empty", "PermissionError")]
    assert "Синт-Сотрудник" not in server_dump(caplog)
    assert await count(db, "org_rows") == 0
    fields = (await db.execute(select(ChangeLog.field))).scalars().all()
    assert fields == ["reset_empty"]


async def test_fill_failure_keeps_reset(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    allow: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def boom(session: AsyncSession, user: User) -> None:
        raise RuntimeError("demo_org_failed: errors=1")

    monkeypatch.setattr(data_reset, "fill_demo", boom)
    await add_org(db, "developer", ["Синт-Сотрудник 001"])
    await add_org(db, "mc", ["Синт-Сотрудник 002"])
    await login(client, "admin")

    with pytest.raises(RuntimeError, match="demo_org_failed"):
        await client.post(RESET, json=body("demo"))
    assert not data_reset._RESET_LOCK.locked()

    r = await client.get(STATE)
    assert r.status_code == 200
    for code in ("developer", "mc"):
        assert contour(r.json(), code)["employees"] == 0
        assert contour(r.json(), code)["processes"] == 0
    drivers = (await db.execute(select(func.count()).select_from(Driver))).scalar_one()
    assert drivers > 0
    fields = (await db.execute(select(ChangeLog.field))).scalars().all()
    assert fields == ["reset_demo"]


async def test_mc_fill_failure_keeps_developer(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    allow: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Сбой примера посередине (в УК): загрузки коммитят сами — Застройщик остаётся
    заполненным, УК пуст. Повторный demo начинает с очистки и даёт полный набор."""

    async def boom(session: AsyncSession, user: User) -> None:
        raise RuntimeError("mc_org_failed: errors=1")

    await login(client, "admin")
    with monkeypatch.context() as m:
        m.setattr(fill, "fill_mc", boom)
        with pytest.raises(RuntimeError, match="mc_org_failed"):
            await client.post(RESET, json=body("demo"))
    assert not data_reset._RESET_LOCK.locked()

    state = (await client.get(STATE)).json()
    dev, mc = contour(state, "developer"), contour(state, "mc")
    assert dev["employees"] > 0
    assert dev["processes"] > 0
    assert dev["requests"] == 3
    assert dev["risks"] == 40
    assert {k: v for k, v in mc.items() if k != "code"} == {
        "employees": 0,
        "processes": 0,
        "requests": 0,
        "risks": 0,
    }

    r = await client.post(RESET, json=body("demo"))
    assert r.status_code == 200, r.text
    assert contour(r.json(), "developer") == dev
    assert contour(r.json(), "mc")["risks"] == 51
    assert contour(r.json(), "mc")["employees"] > 0
    assert contour(r.json(), "mc")["processes"] > 0


async def test_demo_developer_risks_idempotent(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, allow: None
) -> None:
    """Пример (ADR-39): своя книга рисков у каждого контура; повтор — те же счётчики и по
    одной методике на контур."""
    await login(client, "admin")
    for _ in range(2):
        await db.commit()  # TRUNCATE не ждёт чтений теста
        r = await client.post(RESET, json=body("demo"))
        assert r.status_code == 200, r.text
        assert contour(r.json(), "developer")["risks"] == 40
        assert contour(r.json(), "mc")["risks"] == 51
        versions = await db.execute(
            text(
                "SELECT contour, status, count(*) FROM risk.methodology_versions"
                " GROUP BY contour, status ORDER BY contour"
            )
        )
        assert versions.all() == [("developer", "published", 1), ("mc", "published", 1)]


# ---- полный сценарий: пример, повтор, пустой сервис ----


async def test_reset_demo_then_empty(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    allow: None,
    dirs: dict[str, Path],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    # 1. подготовка: сохраняемые записи, журнал, файлы
    admin = await admin_user(db)
    db.add_all(
        [
            UiPreference(user_id=admin.id, key="table:process-model.view", value={"io": True}),
            Branding(contour="mc", mode="hidden", updated_by=admin.id),
            ServiceSettings(id=1, service_name="Синт-сервис", tagline="", updated_by=admin.id),
            ChangeLog(
                contour="developer", user_id=admin.id, entity="user", entity_key="u", field="f"
            ),
            ChangeLog(contour="mc", user_id=admin.id, entity="branding", entity_key="b", field="f"),
            ChangeLog(contour="developer", entity="position", entity_key="p", field="f"),
        ]
    )
    await db.commit()
    job_file = dirs["jobs"] / "developer" / "synt.docx"
    evidence_file = dirs["evidence"] / "mc" / "synt-evidence"
    for f in (job_file, evidence_file):
        f.parent.mkdir(parents=True)
        f.write_bytes(b"synt")
    await login(client, "admin")
    before = await snapshot(db)
    caplog.clear()

    # 2. очистка с примером
    await db.commit()
    r = await client.post(RESET, json=body("demo"))
    assert r.status_code == 200, r.text
    demo = r.json()
    dev, mc = contour(demo, "developer"), contour(demo, "mc")
    assert 120 <= dev["employees"] <= 150
    assert dev["processes"] >= 40
    assert dev["requests"] == 3
    assert dev["risks"] == 40
    assert mc["risks"] == 51
    assert mc["employees"] > 0
    assert mc["processes"] > 0
    assert (await client.get(STATE)).json() == demo

    for code in ("developer", "mc"):
        rows = await db.execute(
            select(func.count())
            .select_from(OrgRow)
            .join(OrgImport, OrgImport.id == OrgRow.import_id)
            .where(OrgImport.contour == code)
        )
        assert rows.scalar_one() > 0, code
    for table in DEMO_TABLES:
        assert await count(db, table) > 0, table
    calculated = await db.execute(text("SELECT count(DISTINCT request_id) FROM calc_versions"))
    assert calculated.scalar_one() == 3

    fios = [f for f in (await db.execute(select(OrgRow.fio))).scalars() if f]
    assert fios
    assert not [f for f in fios if "Синт-" in f]
    assert not job_file.exists()
    assert not evidence_file.exists()
    assert job_file.parent.is_dir()
    assert evidence_file.parent.is_dir()
    dump = server_dump(caplog)
    assert "data_reset" in dump
    assert not [f for f in set(fios) if f in dump]

    # 3. повторный пример — те же счётчики
    await db.commit()  # чтения выше держат ACCESS SHARE: TRUNCATE ждал бы их
    r = await client.post(RESET, json=body("demo"))
    assert r.status_code == 200, r.text
    assert r.json() == demo

    # 4. пустой сервис
    orgchart_cache.cache_put(("developer", 1, None, None, True, False), {"synt": True})
    await db.commit()
    r = await client.post(RESET, json=body("empty"))
    assert r.status_code == 200, r.text
    for table in RESET_TABLES:
        n = await count(db, table)
        if table in SEED_TABLES:
            assert n > 0, table
        else:
            assert n == 0, table
    assert await snapshot(db) == before

    log = (await db.execute(select(ChangeLog))).scalars().all()
    assert {e.entity for e in log} <= {"user", "service", "branding"}
    assert {(e.entity, e.entity_key) for e in log} >= {("user", "u"), ("branding", "b")}
    resets = [e for e in log if e.field == "reset_empty"]
    assert len(resets) == 1
    entry = resets[0]
    assert (entry.entity, entry.entity_key, entry.contour) == ("service", "data", "developer")
    assert entry.user_id == admin.id
    assert entry.old_value is None
    assert entry.new_value is None
    assert sorted(e.field for e in log if e.entity == "service") == [
        "reset_demo",
        "reset_demo",
        "reset_empty",
    ]

    assert not orgchart_cache._cache
    positions = (await db.execute(text("SELECT p::text FROM positions p"))).scalars().all()
    assert positions
    if brand := deny_or_none():
        assert not [p for p in positions if brand.search(p)]
    state = r.json()
    assert state["jobs_active"] == 0
    for code in ("developer", "mc"):
        assert {k: v for k, v in contour(state, code).items() if k != "code"} == {
            "employees": 0,
            "processes": 0,
            "requests": 0,
            "risks": 0,
        }
