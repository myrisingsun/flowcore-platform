"""Темы синтетической книги v3 (ADR-39): тема УК — значения ячеек прежние (хэши сняты до
выделения темы), тема Застройщика — формулы N/O/P и сводка листа 4, состав и чистота текстов."""

import hashlib
import io
import json
import re
from collections import Counter
from collections.abc import Callable
from dataclasses import replace

import pytest
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

from app.demo import risk_book
from app.demo.mc import BOOK_ORIGIN
from app.demo.processes import PROCESSES
from app.demo.risk_book import REGISTRY_HEADER, SHEET_TITLES, THEME_MC, BookTheme
from app.demo.risk_book_developer import THEME_DEVELOPER, developer_risk_set
from app.domain.risk.scoring import zone_code_by_name
from app.domain.risk.text import contains_person_name, parse_process_refs
from app.services.risk_book import parse_book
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
SHA_DEV = "ccd392602b9be5efe6c806c632957e3112483d38bfc342d5d16101598d7527fa"
SHA_DEV_CACHED = "dda897510074b03db1027a526c3bb6b1fa326868d6ed26a71e97e86098e951d7"
# демо-книги без описаний методики (DESCRIPTIONS): хэши сняты до их замены (de8d74c)
SHA_DEMO = "79cfe70568d7b558694da4152f331b724de3d38f7bfdb5c028212559a95330f0"
SHA_DEV_DEMO = "4b571129a8494a274a143170adc27e7350eefac4e073de72fb31715598073398"

CRITERIA_ROWS, PROBABILITY_ROWS = range(5, 10), range(13, 18)  # лист 1
# описания, которые в демо-книге содержательные: назначение книги, критерии уровней (кроме
# финансовых), шкала вероятности, подписи уровней в матрице приоритета
DESCRIPTIONS = {
    SHEET_TITLES[0]: {"B3"},
    SHEET_TITLES[1]: {f"{c}{r}" for r in CRITERIA_ROWS for c in "BDEF"}
    | {f"{c}{r}" for r in PROBABILITY_ROWS for c in "BC"},
    SHEET_TITLES[2]: {f"A{r}" for r in range(4, 9)},
}
STUB = re.compile(r"\b(критерий( безопасности)? [1-5]|(определение|правило) [a-e])$", re.IGNORECASE)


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


def _sha(data: bytes, *, descriptions: bool = True) -> str:
    cells = [c for c in _cells(data) if descriptions or c[1] not in DESCRIPTIONS.get(c[0], ())]
    text = json.dumps(cells, ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_mc_theme_unchanged() -> None:
    assert _sha(build_book()) == SHA_DEFAULT
    assert _sha(build_book(BookOptions(cached=True))) == SHA_CACHED
    assert _sha(_mc_book(), descriptions=False) == SHA_DEMO


def test_developer_theme_unchanged() -> None:
    opts = BookOptions(items=developer_risk_set(), theme=THEME_DEVELOPER)
    assert _sha(build_book(opts)) == SHA_DEV
    assert _sha(build_book(replace(opts, cached=True))) == SHA_DEV_CACHED
    assert _sha(_developer_book(), descriptions=False) == SHA_DEV_DEMO


def _mc_book() -> bytes:
    """Книга как в демо УК, но с исполнителями правил из темы (их меняет mc.mc_risk_book)."""
    return build_book(BookOptions(items=risk_set(51), origin="Демонстрационные данные", demo=True))


def _blank_book(theme: BookTheme) -> bytes:
    return build_book(BookOptions(blank=True, demo=True, theme=theme))


DEMO_BOOKS: dict[str, Callable[[], bytes]] = {
    "mc": _mc_book,
    "developer": lambda: _developer_book(),
    "mc-blank": lambda: _blank_book(THEME_MC),
    "developer-blank": lambda: _blank_book(THEME_DEVELOPER),
}


@pytest.mark.parametrize("name", DEMO_BOOKS)
def test_demo_methodology_has_no_stubs(name: str) -> None:
    """Методика демо-книги и шаблона — содержательная: пользователь загружает её как свою."""
    data = DEMO_BOOKS[name]()
    values = [str(v) for _, _, v in _cells(data)]
    assert [v for v in values if STUB.search(v)] == []
    assert [v for v in values if contains_person_name(v)] == []
    ws = load_workbook(io.BytesIO(data)).worksheets[1]
    for column in "BCDEF":  # критерии пяти уровней по типу последствий различаются
        criteria = [ws[f"{column}{r}"].value for r in CRITERIA_ROWS]
        assert all(criteria) and len(set(criteria)) == 5, column
    for column in "BC":
        scale = [ws[f"{column}{r}"].value for r in PROBABILITY_ROWS]
        assert all(scale) and len(set(scale)) == 5, column
    levels = [ws[f"A{r}"].value for r in CRITERIA_ROWS]
    matrix = load_workbook(io.BytesIO(data)).worksheets[2]
    assert [matrix[f"A{r}"].value for r in range(4, 9)] == levels


def test_stub_pattern_matches_default_book() -> None:
    """Шаблон заглушки узнаёт все 30 описаний книги без demo (4 × 5 критериев, 2 × 5 шкалы)."""
    assert sum(bool(STUB.search(str(v))) for _, _, v in _cells(build_book())) == 30


@pytest.mark.parametrize("name", DEMO_BOOKS)
def test_demo_book_styled(name: str) -> None:
    """Шапки — как в выгрузках, ширина задана, текст переносится (и в пустых строках для
    ввода), шапка реестра закреплена. Книга без demo — без оформления."""
    wb = load_workbook(io.BytesIO(DEMO_BOOKS[name]()))
    heads = {0: [2], 1: [4, 12], 2: [3, 11, 18], 3: [2], 5: [2], 6: [3], 8: [2], 9: [2], 10: [2]}
    for index, rows in heads.items():
        ws = wb.worksheets[index]
        for row in rows:
            for cell in ws[row]:
                if cell.value is not None:
                    assert cell.font.b and cell.fill.start_color.rgb == "00D9D9D9", cell
                    assert cell.alignment.wrap_text and cell.border.left.style == "thin", cell
    registry = wb.worksheets[3]
    assert registry.freeze_panes == "A3"
    for i, title in enumerate(REGISTRY_HEADER, 1):
        column = registry.column_dimensions[get_column_letter(i)]
        assert column.width >= 8 and column.alignment.wrap_text, title
    assert not registry["A1"].alignment.wrap_text  # название книги — в одну строку
    total = next(r for r in wb.worksheets[4].iter_rows() if r[0].value == "ИТОГО")
    assert total[2].value is None and total[2].border.left.style == "thin"  # таблица без пропусков
    text = wb.worksheets[1]["B5"]
    assert text.alignment.wrap_text and not text.font.b
    plain = load_workbook(io.BytesIO(build_book())).worksheets[3]
    assert plain.freeze_panes is None and not plain["A2"].font.b


@pytest.mark.parametrize("theme", [THEME_MC, THEME_DEVELOPER], ids=["mc", "developer"])
def test_styling_keeps_upload_result(theme: BookTheme, monkeypatch: pytest.MonkeyPatch) -> None:
    """Разбор оформленной книги — тот же, что без оформления."""
    opts = BookOptions(demo=True, cached=True, theme=theme)
    styled = build_book(opts)
    monkeypatch.setattr(risk_book, "_style", lambda wb: None)
    plain = build_book(opts)
    assert styled != plain and _cells(styled) == _cells(plain)
    assert parse_book(styled) == parse_book(plain)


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
