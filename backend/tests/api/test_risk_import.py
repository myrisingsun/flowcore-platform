"""Импорт книги «Матрица управления рисками v3» (спринт 15, ADR-09) на синтетической книге
той же структуры: golden (код/балл/зона = формулам, сводка = лист 4), идемпотентность,
дифф, флаги качества, несопоставленное, сверка кэша формул, доступ по контуру и роли."""

import asyncio
import io
from pathlib import Path
from typing import Any

import httpx
import pytest
from openpyxl import Workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ContourAccess
from app.api.risk.deps import risk_module
from app.api.schemas import RiskImportOut
from app.cli import main as cli_main
from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.models import BusinessUnit, Position, Process, Subdivision, User
from app.services.risk_evidence import storage_dir
from tests.api.conftest import PASSWORD
from tests.fixtures.risk_v3_book import (
    EXPECTED_COUNTS,
    GREEN,
    PROCESS_KNOWN,
    PROCESS_MISSING,
    YELLOW,
    ZONE_CODES,
    BookOptions,
    build_book,
    read_summary,
    risks,
)

API = "/api/v1"
MC = {"X-Contour": "mc"}
DEV = {"X-Contour": "developer"}
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
NOT_IN_CONTOUR = "Модуль рисков недоступен в этом контуре"


async def login(client: httpx.AsyncClient, who: str) -> None:
    r = await client.post(f"{API}/auth/login", json={"login": who, "password": PASSWORD})
    assert r.status_code == 200, r.text


async def upload(
    client: httpx.AsyncClient,
    data: bytes,
    name: str = "matrix_v3.xlsx",
    headers: dict[str, str] = MC,
) -> httpx.Response:
    files = {"file": (name, data, XLSX)}
    return await client.post(f"{API}/risk/imports/v3", files=files, headers=headers)


async def seed_mc(db: AsyncSession) -> None:
    """Должности и процесс контура mc для сопоставления владельцев/контроля и процессов."""
    bu = BusinessUnit(contour="mc", name="УК")
    db.add(bu)
    await db.flush()
    sub = Subdivision(contour="mc", business_unit_id=bu.id, name="Техническая служба")
    db.add(sub)
    await db.flush()
    for key, name in (("mc-chief", "Главный инженер"), ("mc-safety", "Инженер по охране труда")):
        db.add(
            Position(
                contour="mc",
                key=key,
                subdivision_id=sub.id,
                department="Техническая служба",
                name=name,
                calc_type="fixed",
            )
        )
    db.add(Process(contour="mc", number=PROCESS_KNOWN, depth=3, sort=1, name="Процесс"))
    await db.commit()


def groups(rows: list[dict[str, Any]]) -> dict[str, tuple[Any, ...]]:
    return {
        g["name"]: (g["risks"], g["avg_score"], g["max_score"], g["orange"], g["red"]) for g in rows
    }


def sheet(report: dict[str, Any], no: int, obj: str) -> dict[str, Any]:
    return next(s for s in report["sheets"] if s["sheet"] == no and s["object"] == obj)


def totals(report: dict[str, Any]) -> tuple[int, int]:
    return sum(s["new"] for s in report["sheets"]), sum(s["changed"] for s in report["sheets"])


async def assessments(db: AsyncSession) -> dict[str, list[tuple[str, int, str | None]]]:
    rows = await db.execute(
        select(rm.Risk.code, rm.RiskAssessment.priority_code, rm.RiskAssessment.score,
               rm.RiskAssessment.zone_code)
        .join(rm.RiskAssessment, rm.RiskAssessment.risk_id == rm.Risk.id)
        .order_by(rm.RiskAssessment.id)
    )  # fmt: skip
    out: dict[str, list[tuple[str, int, str | None]]] = {}
    for code, prio, score, zone in rows.all():
        out.setdefault(code, []).append((prio, score, zone))
    return out


# ---------- golden: синтетическая книга ----------


@pytest.mark.parametrize(("contour", "who"), [("mc", "mc_admin"), ("developer", "calc_user")])
async def test_golden_synthetic(
    client: httpx.AsyncClient,
    db: AsyncSession,
    users: dict[str, str],
    contour_users: dict[str, Any],
    contour: str,
    who: str,
):
    """Модуль рисков в обоих контурах (ADR-39): та же книга — те же код, балл и зона."""
    await seed_mc(db)
    await login(client, who)
    data = build_book()
    r = await upload(client, data, headers={"X-Contour": contour})
    assert r.status_code == 201, r.text
    body = r.json()
    RiskImportOut.model_validate(body)
    assert body["uploaded_by"] == who
    report = body["report"]
    summary = report["summary"]
    assert {k: summary[k] for k in EXPECTED_COUNTS} == EXPECTED_COUNTS
    assert report["errors"] == [] and report["mismatches"] == []
    assert report["file_values_available"] is False  # формулы без кэша — сверять нечего

    # код, балл, зона каждого риска = формулам N/O/P книги
    expected = {r.code: [(r.priority, r.score, ZONE_CODES[r.zone])] for r in risks()}
    assert await assessments(db) == expected

    # сводка = лист 4 книги
    sheet4 = read_summary(data)
    assert groups(summary["by_category"]) == sheet4["category"]
    assert groups(summary["by_source"]) == sheet4["source"]
    assert summary["zones"] == sheet4["zone"]
    # A5: балл 5, но зона оранжевая — из справочника кода, не из балла
    assert expected["R-03"] == [("A5", 5, "orange")]

    reg = sheet(report, 3, "risks")
    assert reg["title"] == "3. Реестр рисков"
    assert (reg["loaded"], reg["new"], reg["changed"], reg["missing"]) == (12, 12, 0, 0)
    assert sheet(report, 2, "zone_map")["loaded"] == 25

    # меры и KRI — по «;», статус «Не назначено»
    n_actions = await db.scalar(
        select(func.count()).select_from(rm.Action).where(rm.Action.origin == "registry_q")
    )
    assert n_actions == EXPECTED_COUNTS["actions"]
    statuses = (await db.execute(select(rm.Action.status).distinct())).scalars().all()
    assert statuses == ["unassigned"]


async def test_cli_import(db: AsyncSession, tmp_path: Path, capsys: Any):
    path = tmp_path / "matrix_v3.xlsx"
    path.write_bytes(build_book())
    await asyncio.to_thread(cli_main, ["risk-import-v3", str(path), "--contour", "mc"])
    out = capsys.readouterr().out
    assert "risks: 12, actions: 21" in out and "red: 1" in out
    assert await db.scalar(select(func.count()).select_from(rm.Risk)) == 12


# ---------- идемпотентность и дифф ----------


async def test_repeat_is_unchanged(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await login(client, "mc_admin")
    data = build_book()
    assert (await upload(client, data)).status_code == 201
    r = await upload(client, data)
    assert r.status_code == 201
    report = r.json()["report"]
    assert totals(report) == (0, 0)
    assert all(s["missing"] == 0 for s in report["sheets"])
    assert sheet(report, 3, "risks")["unchanged"] == 12
    for model, n in ((rm.Risk, 12), (rm.RiskAssessment, 12), (rm.Kri, EXPECTED_COUNTS["kri"])):
        assert await db.scalar(select(func.count()).select_from(model)) == n
    assert await db.scalar(select(func.count()).select_from(rm.Action)) == (
        EXPECTED_COUNTS["actions"] + 2 + EXPECTED_COUNTS["dev_plan"]  # 2 плана комитета
    )


async def test_level_change_creates_assessment(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await login(client, "mc_admin")
    assert (await upload(client, build_book())).status_code == 201
    r = await upload(client, build_book(BookOptions(levels={"R-07": 4})))
    report = r.json()["report"]
    reg = sheet(report, 3, "risks")
    assert (reg["new"], reg["changed"], reg["unchanged"]) == (0, 1, 11)
    assert reg["details"]["changed"] == ["R-07"]
    assert totals(report) == (0, 1)
    history = (await assessments(db))["R-07"]
    assert history == [("B2", 4, "yellow"), ("B4", 8, "orange")]  # прежняя оценка сохраняется
    assert report["summary"]["zones"] == {"green": 2, "yellow": 4, "orange": 5, "red": 1}


# ---------- флаги, несопоставленное, сверка с файлом ----------


async def test_flags_and_unmatched(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await seed_mc(db)
    await login(client, "mc_admin")
    report = (await upload(client, build_book())).json()["report"]
    assert report["flags"] == {"total": 13, "by_type": {"clarify": 10, "gap": 2, "mismatch": 1}}
    flags = {
        (f.entity, f.entity_key, f.field, f.kind)
        for f in (await db.execute(select(rm.DataQualityFlag))).scalars()
    }
    assert {
        ("risk", "R-02", "scenario", "clarify"),
        ("risk", "R-03", "owner", "clarify"),
        ("risk", "R-03", "control", "gap"),
        ("risk", "R-04", "legal_basis", "mismatch"),
        ("risk", "R-01", "processes", "gap"),
        ("committee_record", "K-001", "due", "clarify"),
    } <= flags

    unmatched = report["unmatched"]
    owners = {(u["risk"], u["text"]) for u in unmatched["owners"]}
    assert ("R-03", "Директор по развитию") in owners  # без пометки в скобках
    assert {u["risk"] for u in unmatched["owners"]} == {
        "R-02",
        "R-03",
        "R-06",
        "R-07",
        "R-09",
        "R-11",
    }
    assert {(u["risk"], u["text"]) for u in unmatched["controls"]} >= {
        ("R-01", "Служба качества"),
        ("R-03", "Отдел качества"),
    }
    assert unmatched["processes"] == [{"risk": "R-01", "text": PROCESS_MISSING, "rule": None}]
    assert unmatched["legal_entities"] == [{"risk": "R-03", "text": "Объект Альфа", "rule": None}]

    r01 = (await db.execute(select(rm.Risk).where(rm.Risk.code == "R-01"))).scalar_one()
    assert r01.owner_position_key == "mc-chief"
    assert r01.control_position_keys == ["mc-safety"]
    links = (await db.execute(select(rm.RiskProcess.process_number))).scalars().all()
    assert sorted(links) == [PROCESS_KNOWN, PROCESS_MISSING]


async def test_file_cache_mismatch(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await login(client, "mc_admin")
    clean = (await upload(client, build_book(BookOptions(cached=True)))).json()["report"]
    assert clean["file_values_available"] is True and clean["mismatches"] == []
    bad = BookOptions(cached=True, bad_cache={("R-04", "P"): YELLOW, ("R-02", "O"): 7})
    report = (await upload(client, build_book(bad))).json()["report"]
    assert sorted(report["mismatches"], key=lambda m: m["risk"]) == [
        {"risk": "R-02", "field": "score", "file": "7", "computed": "6"},
        {"risk": "R-04", "field": "zone", "file": YELLOW, "computed": GREEN},
    ]
    # пересчёт, а не копирование: оценка R-04 — по формуле
    assert (await assessments(db))["R-04"] == [("A1", 1, "green")]


# ---------- ошибки файла ----------


async def test_bad_files(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "mc_admin")
    big = b"0" * (10 * 1024 * 1024 + 1)
    assert (await upload(client, big)).status_code == 413
    assert (await upload(client, b"text", name="matrix.txt")).status_code == 400
    assert (await upload(client, b"not a zip")).status_code == 400
    buf = io.BytesIO()
    Workbook().save(buf)
    r = await upload(client, buf.getvalue())
    assert r.status_code == 422
    assert "ожидается не меньше 11" in r.json()["detail"]
    assert (await client.get(f"{API}/risk/imports", headers=MC)).json() == []


# ---------- контур и роли ----------


async def test_developer_import_own_methodology(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Методика — по контуру (ADR-08, ADR-39): загрузка книги в developer создаёт свою
    опубликованную версию 1.0 со своими зонами и картой, методика mc не меняется."""

    async def mc_zones() -> set[int]:
        return set((await db.execute(select(rm.Zone.id).where(rm.Zone.contour == "mc"))).scalars())

    await login(client, "both_admin")
    assert (await upload(client, build_book())).status_code == 201
    before = await mc_zones()
    assert (await upload(client, build_book(), headers=DEV)).status_code == 201

    versions = (
        await db.execute(
            select(rm.MethodologyVersion.contour, rm.MethodologyVersion.number,
                   rm.MethodologyVersion.status, rm.MethodologyVersion.id)
        )
    ).all()  # fmt: skip
    assert sorted((c, n, s) for c, n, s, _ in versions) == [
        ("developer", "1.0", "published"),
        ("mc", "1.0", "published"),
    ]
    version_of = {c: vid for c, _, _, vid in versions}
    for contour in ("developer", "mc"):
        zones = (
            await db.execute(select(rm.Zone).where(rm.Zone.contour == contour))
        ).scalars().all()  # fmt: skip
        assert len(zones) == 4 and {z.version_id for z in zones} == {version_of[contour]}
        cells = (
            await db.execute(select(rm.ZoneMapCell).where(rm.ZoneMapCell.contour == contour))
        ).scalars().all()  # fmt: skip
        assert len(cells) == 25
        assert {c.version_id for c in cells} == {version_of[contour]}
        assert {c.zone_id for c in cells} <= {z.id for z in zones}
    assert await mc_zones() == before
    for headers in (MC, DEV):  # история загрузок — своя у каждого контура
        assert len((await client.get(f"{API}/risk/imports", headers=headers)).json()) == 1


async def test_risk_module_guard_text() -> None:
    """Проверки модуля остаются для контура без модуля: 404 с нейтральным текстом."""
    access = ContourAccess(user=User(login="Синт"), contour="nope", role="viewer")
    with pytest.raises(AppError) as err:
        await risk_module(access)
    assert (err.value.status, err.value.detail) == (404, NOT_IN_CONTOUR)
    with pytest.raises(AppError) as err:
        storage_dir("nope")
    assert (err.value.status, err.value.detail) == (404, NOT_IN_CONTOUR)


async def test_roles_in_mc(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    for who in ("mc_viewer",):  # mc_admin — calc_user в mc, загружает (ADR-22)
        await login(client, who)
        assert (await upload(client, build_book())).status_code == 403
        assert (await client.get(f"{API}/risk/imports", headers=MC)).status_code == 200
        await client.post(f"{API}/auth/logout")
    assert (await client.get(f"{API}/risk/imports", headers=MC)).status_code == 401


async def test_history(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await login(client, "mc_admin")
    first = (await upload(client, build_book(), name="first.xlsx")).json()
    second = (await upload(client, build_book(), name="second.xlsx")).json()
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    r = await client.get(f"{API}/risk/imports", headers=MC)
    assert r.status_code == 200
    rows = r.json()
    assert [x["id"] for x in rows] == [second["id"], first["id"]]
    assert [x["file_name"] for x in rows] == ["second.xlsx", "first.xlsx"]
    assert all(x["uploaded_by"] == "mc_admin" for x in rows)
    assert rows[0]["report"] == second["report"]
    for x in rows:
        RiskImportOut.model_validate(x)
