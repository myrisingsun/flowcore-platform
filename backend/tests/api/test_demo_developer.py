"""Демо Застройщика (S49): оргструктура и процессная модель через существующие загрузки."""

from collections import defaultdict
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.db.models import (
    CalcVersion,
    ControlPoint,
    ExternalParty,
    FmImport,
    FmRow,
    FmRowProcess,
    ItSystem,
    ItSystemFunction,
    LegalPosition,
    OrgImport,
    OrgRow,
    Process,
    ProcessArtifact,
    ProcessAssessment,
    ProcessCondition,
    ProcessControlPoint,
    ProcessFlow,
    ProcessItAssessment,
    ProcessScenario,
    Request,
    User,
)
from app.db.risk_models import MethodologyVersion, Risk, RiskImport, RiskProcess
from app.demo.developer import fill_developer
from app.demo.risk_book_developer import POSITIONS, developer_risk_set
from app.demo.seed import load_neutral_seed
from app.domain.risk.linking import match_key
from app.domain.risk.text import split_semicolon
from app.services.calc import run_snapshot, totals_dict


async def _count(db: AsyncSession, model: type) -> int:
    return (
        await db.execute(select(func.count()).select_from(model).where(model.contour == DEVELOPER))  # type: ignore[attr-defined]
    ).scalar_one()


async def test_fill_developer_org_and_model(db: AsyncSession, users: dict[str, str]) -> None:
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await load_neutral_seed(db)
    await fill_developer(db, admin)

    last = (
        await db.execute(
            select(OrgImport.id)
            .where(OrgImport.contour == DEVELOPER)
            .order_by(OrgImport.id.desc())
            .limit(1)
        )
    ).scalar_one()
    rows = (await db.execute(select(OrgRow).where(OrgRow.import_id == last))).scalars().all()
    with_fio = [r for r in rows if r.fio]
    assert 120 <= len(with_fio) <= 150
    assert len(with_fio) < len(rows)  # есть вакансии
    assert all(r.email.endswith("@example.invalid") for r in rows if r.email)
    keys = {r.key for r in rows}

    procs = (await db.execute(select(Process).where(Process.contour == DEVELOPER))).scalars().all()
    assert len(procs) >= 40
    assert {p.depth for p in procs} == {1, 2, 3}
    assert all(p.owner_key and p.owner_key in keys for p in procs)

    assert await _count(db, ProcessFlow) >= 30
    external = (
        await db.execute(
            select(func.count())
            .select_from(ProcessFlow)
            .where(
                ProcessFlow.contour == DEVELOPER,
                (ProcessFlow.source_text.is_not(None)) | (ProcessFlow.target_text.is_not(None)),
            )
        )
    ).scalar_one()
    assert external >= 5
    assert await _count(db, ControlPoint) >= 10
    links = (
        (
            await db.execute(
                select(ProcessControlPoint).where(ProcessControlPoint.contour == DEVELOPER)
            )
        )
        .scalars()
        .all()
    )
    assert links and all(link.responsible_key for link in links)
    assert await _count(db, ProcessCondition) == 3
    assert await _count(db, ProcessScenario) == 2
    assert await _count(db, ProcessArtifact) > 0
    assert await _count(db, ExternalParty) > 0


async def test_fill_developer_extras(db: AsyncSession, users: dict[str, str]) -> None:
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await load_neutral_seed(db)
    await fill_developer(db, admin)

    async def count(model: type, *where: Any) -> int:
        q = select(func.count()).select_from(model).where(model.contour == DEVELOPER, *where)  # type: ignore[attr-defined]
        return (await db.execute(q)).scalar_one()

    assert await count(ProcessAssessment) >= 25
    systems = (
        (await db.execute(select(ItSystem).where(ItSystem.contour == DEVELOPER))).scalars().all()
    )
    assert len([s for s in systems if s.is_active]) == 6
    for s in systems:
        n = (
            await db.execute(
                select(func.count())
                .select_from(ItSystemFunction)
                .where(ItSystemFunction.it_system_id == s.id)
            )
        ).scalar_one()
        assert n > 0
    assert await count(ProcessItAssessment) >= 15
    assert await count(LegalPosition) >= 30
    filled = await count(
        LegalPosition, LegalPosition.functions.is_not(None), LegalPosition.requirements.is_not(None)
    )
    assert filled == 5
    fm_links = (
        await db.execute(
            select(func.count())
            .select_from(FmRowProcess)
            .join(FmRow, FmRow.id == FmRowProcess.fm_row_id)
            .join(FmImport, FmImport.id == FmRow.import_id)
            .where(FmImport.contour == DEVELOPER)
        )
    ).scalar_one()
    assert fm_links >= 20
    assert await count(Request) == 3
    versions = (
        (await db.execute(select(CalcVersion).where(CalcVersion.contour == DEVELOPER)))
        .scalars()
        .all()
    )
    assert len(versions) == 3
    assert len({v.request_id for v in versions}) == 3
    for v in versions:
        result = run_snapshot(v.snapshot)
        assert totals_dict(result.total) == v.totals["total"]


async def test_fill_developer_risks(db: AsyncSession, users: dict[str, str]) -> None:
    """Книга рисков Застройщика (ADR-39): 40 рисков, своя методика, всё сопоставлено."""
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await load_neutral_seed(db)
    await fill_developer(db, admin)  # check("developer_risks", …) — упал бы при несопоставлении

    risks = (await db.execute(select(Risk).where(Risk.contour == DEVELOPER))).scalars().all()
    assert len(risks) == 40
    assert all(r.owner_position_key for r in risks)
    versions = (
        (
            await db.execute(
                select(MethodologyVersion).where(MethodologyVersion.contour == DEVELOPER)
            )
        )
        .scalars()
        .all()
    )
    assert [v.status for v in versions] == ["published"]
    imp = (
        await db.execute(
            select(RiskImport)
            .where(RiskImport.contour == DEVELOPER)
            .order_by(RiskImport.id.desc())
            .limit(1)
        )
    ).scalar_one()
    unmatched = imp.report["unmatched"]
    for kind in ("owners", "controls", "processes", "legal_entities", "responders"):
        assert unmatched[kind] == [], kind
    assert await _count(db, RiskProcess) >= 40

    # владельцы и контроль — названия должностей, однозначные в оргструктуре Застройщика
    last = (
        await db.execute(
            select(OrgImport.id)
            .where(OrgImport.contour == DEVELOPER)
            .order_by(OrgImport.id.desc())
            .limit(1)
        )
    ).scalar_one()
    rows = (await db.execute(select(OrgRow).where(OrgRow.import_id == last))).scalars().all()
    keys_by_name: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        keys_by_name[match_key(r.position_norm)].add(r.key)
    texts = {
        t
        for r in developer_risk_set()
        for t in (*split_semicolon(r.owner), *split_semicolon(r.control))
    }
    assert set(POSITIONS) == texts
    for t in texts:
        assert len(keys_by_name[match_key(t)]) == 1, t
