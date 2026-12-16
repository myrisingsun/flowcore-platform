"""Демо УК (S49): оргструктура, процессы и книга рисков v3 через обычные загрузки."""

import io
from collections import Counter

from openpyxl import load_workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import MC
from app.db.models import OrgImport, OrgRow, Process, User
from app.db.risk_models import Risk, RiskImport
from app.demo.fill import fill_demo
from app.demo.mc import fill_mc
from app.demo.risk_book import BookOptions, build_book, risk_set
from app.demo.seed import load_neutral_seed
from app.domain.risk.linking import match_key
from app.domain.risk.text import split_semicolon, strip_notes


async def test_fill_mc(db: AsyncSession, users: dict[str, str]) -> None:
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await fill_mc(db, admin)

    last = (
        await db.execute(
            select(OrgImport.id)
            .where(OrgImport.contour == MC)
            .order_by(OrgImport.id.desc())
            .limit(1)
        )
    ).scalar_one()
    rows = (await db.execute(select(OrgRow).where(OrgRow.import_id == last))).scalars().all()
    assert 35 <= len([r for r in rows if r.fio]) <= 45
    assert all(r.email.endswith("@example.invalid") for r in rows if r.email)

    numbers = {
        p.number for p in (await db.execute(select(Process).where(Process.contour == MC))).scalars()
    }
    assert 12 <= len(numbers) <= 20

    risks = (
        await db.execute(select(func.count()).select_from(Risk).where(Risk.contour == MC))
    ).scalar_one()
    assert risks == 51

    imp = (
        await db.execute(
            select(RiskImport)
            .where(RiskImport.contour == MC)
            .order_by(RiskImport.id.desc())
            .limit(1)
        )
    ).scalar_one()
    unmatched = imp.report["unmatched"]
    assert unmatched["owners"] == []
    assert unmatched["controls"] == []
    assert unmatched["processes"] == []

    names = Counter(match_key(r.position_norm) for r in rows)
    texts = {
        t for r in risk_set(51) for t in (*split_semicolon(r.owner), *split_semicolon(r.control))
    }
    for t in texts:
        assert names[match_key(strip_notes(t))] == 1


async def test_fill_demo_both_contours(db: AsyncSession, users: dict[str, str]) -> None:
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await load_neutral_seed(db)
    await fill_demo(db, admin)
    for contour in ("developer", "mc"):
        n = (
            await db.execute(
                select(func.count()).select_from(Process).where(Process.contour == contour)
            )
        ).scalar_one()
        assert n > 0


def test_demo_book_has_no_test_markers() -> None:
    data = build_book(BookOptions(items=risk_set(51), origin="Демонстрационные данные", demo=True))
    wb = load_workbook(io.BytesIO(data))
    banned = ("тест", "вымышлен", "синтетич", "[уточнить", "[разрыв", "[расхожд", "врио", "альфа")
    values = [
        str(c.value).lower()
        for ws in wb.worksheets
        for row in ws.iter_rows()
        for c in row
        if c.value is not None
    ]
    assert values
    assert [v for v in values if any(b in v for b in banned)] == []


def _registry_names(data: bytes) -> list[str]:
    """Колонка «Риск» реестра (лист 4 книги, строки с 3-й)."""
    ws = load_workbook(io.BytesIO(data)).worksheets[3]
    return [row[3] for row in ws.iter_rows(min_row=3, values_only=True) if row[0]]


def test_demo_book_risk_names_unique() -> None:
    items = risk_set(51)
    demo = _registry_names(build_book(BookOptions(items=items, demo=True)))
    assert len(demo) == 51
    assert len(set(demo)) == 51
    # тестовая книга (demo=False) — прежние названия по кругу из RISKS
    assert _registry_names(build_book(BookOptions(items=items))) == [r.name for r in items]
