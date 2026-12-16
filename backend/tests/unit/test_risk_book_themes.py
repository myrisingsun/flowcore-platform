"""Темы синтетической книги v3 (ADR-39): тема УК — значения ячеек прежние (хэши сняты до
выделения темы), тема Застройщика — формулы N/O/P и сводка листа 4, состав и чистота текстов."""

import hashlib
import io
import json
from collections import Counter

from openpyxl import load_workbook

from app.demo.mc import BOOK_ORIGIN
from app.demo.processes import PROCESSES
from app.demo.risk_book_developer import THEME_DEVELOPER, developer_risk_set
from app.domain.risk.scoring import zone_code_by_name
from app.domain.risk.text import contains_person_name, parse_process_refs
from tests.fixtures.risk_v3_book import (
    PROBS,
    BookOptions,
    build_book,
    read_summary,
    risk_set,
    summary_rows,
    zone_counts,
)

# SHA-256 канонического JSON `_cells` на коде до выделения BookTheme (HEAD 47665ed)
SHA_DEFAULT = "326bcae7a1c28300232ef5510c159646a4b4031b69e31d8f0f6616a97b799fd5"
SHA_CACHED = "4a60b07a970a424772dfac86221ae6e9c972aa3e597a006a482f07854ad6d0cc"
SHA_DEMO = "b6cbad7c0079febae71420de28f1ab6db3522f5d70e13f73c23d031211d0f8e8"


def _cells(data: bytes) -> list[tuple[str, str, object]]:
    """Непустые ячейки книги: лист, координата, значение — по порядку листов и строк."""
    wb = load_workbook(io.BytesIO(data))
    return [
        (ws.title, c.coordinate, c.value)
        for ws in wb.worksheets
        for row in ws.iter_rows()
        for c in row
        if c.value is not None
    ]


def _sha(data: bytes) -> str:
    text = json.dumps(_cells(data), ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_mc_theme_unchanged() -> None:
    assert _sha(build_book()) == SHA_DEFAULT
    assert _sha(build_book(BookOptions(cached=True))) == SHA_CACHED
    demo = BookOptions(items=risk_set(51), origin="Демонстрационные данные", demo=True)
    assert _sha(build_book(demo)) == SHA_DEMO


def _registry(data: bytes) -> list[tuple[object, ...]]:
    """Строки реестра (лист 3) с кодом риска."""
    ws = load_workbook(io.BytesIO(data)).worksheets[3]
    return [row for row in ws.iter_rows(min_row=3, values_only=True) if row[0]]


def _developer_book() -> bytes:
    """Книга как в демо Застройщика (fill_developer), с кэшем формул N/O/P."""
    items = developer_risk_set()
    return build_book(
        BookOptions(items=items, theme=THEME_DEVELOPER, origin=BOOK_ORIGIN, cached=True, demo=True)
    )


def test_developer_book_formulas() -> None:
    items = developer_risk_set()
    data = _developer_book()
    wb = load_workbook(io.BytesIO(data))
    strategy = wb.worksheets[2]
    zone_map = {
        row[0]: row[1] for row in strategy.iter_rows(min_row=19, max_row=43, values_only=True)
    }
    rows = _registry(data)
    assert [row[0] for row in rows] == [r.code for r in items]
    for r, row in zip(items, rows, strict=True):
        level, prob, n, o, p = row[11:16]
        assert (level, prob) == (r.level, r.prob)
        assert n == f"{prob}{level}" == r.priority
        assert o == level * (PROBS.index(prob) + 1) == r.score
        assert p == zone_map[n] == r.zone

    summary = read_summary(data)
    for key in ("category", "source"):
        assert summary[key] == {
            name: (cnt, float(avg), mx, orange, red)
            for name, cnt, avg, mx, orange, red in summary_rows(items, key)
        }
    assert summary["zone"] == {
        zone_code_by_name(name): cnt for name, cnt in zone_counts(items, THEME_DEVELOPER).items()
    }


def test_developer_set_shape() -> None:
    items = developer_risk_set()
    assert len(items) == 40
    assert [r.code for r in items] == [f"R-{i:02d}" for i in range(1, 41)]
    names = [row[3] for row in _registry(_developer_book())]
    assert len(set(names)) == 40
    assert names == [r.name for r in items]
    zones = Counter(zone_code_by_name(r.zone) for r in items)
    assert set(zones) == {"green", "yellow", "orange", "red"}
    assert 2 <= zones["red"] <= 3
    yellow = next(name for name, *_ in THEME_DEVELOPER.zones if name.startswith("Жёлт"))
    assert yellow == "Жёлтая — мониторинг и контроль"
    numbers = {row[0] for row in PROCESSES}
    for r in items:
        refs = parse_process_refs(r.links)
        assert refs and set(refs) <= numbers, r.code


def test_developer_book_clean() -> None:
    wb = load_workbook(io.BytesIO(_developer_book()))
    values = [
        c.value
        for ws in wb.worksheets
        for row in ws.iter_rows()
        for c in row
        if isinstance(c.value, str)
    ]
    assert values
    banned = ("[", "синтетика", "УК", "(врио)")
    assert [v for v in values if any(b in v for b in banned)] == []
    assert [v for v in values if any(b in v.lower() for b in ("тест", "вымышлен"))] == []
    assert [v for v in values if contains_person_name(v)] == []
