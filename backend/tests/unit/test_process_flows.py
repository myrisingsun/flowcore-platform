"""Связи процессов (спринт 35, ADR-25): нормализация названия, проверки сторон и концов,
разбор листа «Входы и выходы», отпечаток удалений. Названия — только синтетика."""

import io
import re
import zipfile
from typing import Any

import pytest
from openpyxl import Workbook

from app.services import process_flows
from app.services.process_flows import (
    MAX_CONTOUR_FLOWS,
    MAX_FLOWS,
    MAX_OUTPUTS,
    SHEET,
    TITLES,
    end_error,
    key_too_long,
    name_key,
    parse_flows_xlsx,
    side_error,
)
from app.services.process_import import fingerprint, parse_processes_xlsx, removal_fingerprint
from app.services.xlsx import XlsxError
from tests.fixtures.process_forms import HEADERS, ROWS, make_process_xlsx

OUT = "Синт-выход"
PARTY = "Синт-подрядчик"


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("Синт-выход", "синт-выход"),
        ("  СИНТ-Выход  ", "синт-выход"),
        ("Синт \t выход\n итог", "синт выход итог"),
        ("Straße", "strasse"),  # casefold, не lower
        ("", ""),
    ],
)
def test_name_key(name: str, key: str) -> None:
    assert name_key(name) == key


def test_key_too_long() -> None:
    assert not key_too_long("я" * 500, "я" * 300, None)
    assert key_too_long("\U00020000" * 500, None, "\U00020000" * 300)


def sides(**over: Any) -> dict[str, Any]:
    base = dict.fromkeys(("source_number", "source_text", "target_number", "target_text"))
    return {**base, "is_trigger": False, **over}


@pytest.mark.parametrize(
    ("values", "code"),
    [
        (sides(source_number="2.1", target_number="3.1"), None),
        (sides(source_number="2.1"), None),
        (sides(source_text=PARTY, target_number="3.1", is_trigger=True), None),
        (sides(source_number="2.1", source_text=PARTY), "number_and_text"),
        (sides(source_number="2.1", target_number="3.1", target_text=PARTY), "number_and_text"),
        (sides(), "no_process_end"),
        (sides(source_text=PARTY, target_text=PARTY), "no_process_end"),
        (sides(source_number="2.1", target_number="2.1"), "self_loop"),
        (sides(source_number="2.1", is_trigger=True), "trigger_without_target"),
        (sides(source_number="2.1", target_text=PARTY, is_trigger=True), "trigger_without_target"),
    ],
)
def test_side_error(values: dict[str, Any], code: str | None) -> None:
    assert side_error(values) == code


@pytest.mark.parametrize(
    ("number", "other", "code"),
    [
        ("2.1", "3.1", None),
        ("2.1", None, None),
        ("2.1", "2.10", None),  # общий префикс строки — не предок
        ("2.1.1", "2.1.2", None),
        ("2", "3.1", "type_end"),
        ("2.1", "2.1.1", "ancestor_end"),
        ("2.1.1.1", "2.1", "ancestor_end"),
    ],
)
def test_end_error(number: str, other: str | None, code: str | None) -> None:
    assert end_error(number, other) == code


def test_removal_fingerprint() -> None:
    assert removal_fingerprint([]) is None and removal_fingerprint([], []) is None
    assert removal_fingerprint(["3.1", "2.1"]) == fingerprint(["2.1", "3.1"])  # как до спринта 35
    with_flows = removal_fingerprint(["3.1"], [7, 5])
    assert with_flows == removal_fingerprint(["3.1"], [5, 7]) != fingerprint(["3.1"])
    assert removal_fingerprint([], [5]) not in (None, removal_fingerprint([], [6]))
    # выходы (ADR-33): только выходы — тоже удаление; id выхода не равен id связи
    only_outputs = removal_fingerprint([], [], [], [5])
    others = (None, removal_fingerprint([], [5]), removal_fingerprint([], [], [5]))
    assert only_outputs not in others
    assert removal_fingerprint(["3.1"], [7], [], [5, 6]) == removal_fingerprint(
        ["3.1"], [7], [], [6, 5]
    )


def frow(
    source: Any = None,
    name: Any = None,
    target: Any = None,
    *,
    code: Any = None,
    source_text: Any = None,
    target_text: Any = None,
    trigger: Any = None,
    note: Any = None,
) -> list[Any]:
    return [code, source, None, source_text, name, target, None, target_text, trigger, note]


def book(rows: list[list[Any]], headers: list[str] | None = None, sheet: str = SHEET) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(HEADERS)
    ws.append(ROWS[0])
    fs = wb.create_sheet(sheet)
    fs.append(list(TITLES.values()) if headers is None else headers)
    for r in rows:
        fs.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_values() -> None:
    parsed = parse_flows_xlsx(
        book(
            [
                frow(" 2.1. ", f"  {OUT}\nитог ", "3.1", code=7.0, trigger=" Да ", note=" a\nb "),
                frow(None, OUT, "2.1.1", source_text=f" {PARTY} ", code="12", trigger="нет"),
                frow("1.1", OUT, None, target_text=PARTY, code=" "),
            ]
        )
    )
    assert parsed is not None and parsed.errors == [] and parsed.warnings == []
    assert [(r.row, r.id) for r in parsed.rows] == [(2, 7), (3, 12), (4, None)]
    first = parsed.rows[0]
    assert first.values == {
        "source_number": "2.1",
        "source_text": None,
        "target_number": "3.1",
        "target_text": None,
        "is_trigger": True,
        "name": f"{OUT} итог",
        "note": "a\nb",
    }
    assert first.key == f"{OUT} итог".casefold()
    assert first.natural == ("2.1", None, "3.1", None, first.key)
    assert parsed.rows[1].values["source_text"] == PARTY
    assert parsed.rows[1].values["is_trigger"] is False
    assert parsed.rows[2].values["target_text"] == PARTY


def test_parse_id_warnings_and_duplicate() -> None:
    parsed = parse_flows_xlsx(
        book(
            [
                frow("1.1", OUT, "3.1", code="x-1"),
                frow("1.1", OUT.upper(), "3.1", code=5),  # то же название — дубль
                frow("1.1", f"{OUT} 2", "3.1", code=-5),
                frow("1.1", f"{OUT} 3", "3.1", code=True),
                frow("1.1", f"{OUT} 4", "3.1", code=1.5),
            ]
        )
    )
    assert parsed is not None
    assert [(r.row, r.id) for r in parsed.rows] == [(2, None), (4, None), (5, None), (6, None)]
    assert parsed.errors == [{"row": 3, "code": "duplicate"}]
    assert parsed.warnings == [
        {"row": row, "code": "unknown_id", "number": None} for row in (2, 4, 5, 6)
    ]


def test_parse_row_errors() -> None:
    rows = [
        frow("2.1", OUT, "2.1"),  # 2 — источник и получатель совпадают
        frow("2.1", "я" * 501, "3.1"),  # 3
        frow("2.1", OUT, None, target_text="я" * 301),  # 4
        frow("2.1", OUT, "3.1", note="я" * 2001),  # 5
        frow("2.x", OUT, "3.1"),  # 6
        frow("2.1", OUT, "1" * 51),  # 7
        frow(None, OUT, None, source_text=PARTY, target_text=PARTY),  # 8
        frow("2.1", OUT, "3.1", source_text=PARTY),  # 9
        frow("2.1", OUT, "2.1."),  # 10
        frow("2", OUT, "3.1"),  # 11
        frow("2.1", OUT, "3"),  # 12
        frow("2.1", OUT, "2.1.1"),  # 13
        frow("2.1", OUT, None, trigger="да"),  # 14
        frow("2.1", OUT, "3.1", trigger="может быть"),  # 15
        frow("2.1", OUT, "3.1", trigger=True),  # 16
        frow("2.1", OUT, "3.1", trigger="да"),  # 17 — первая корректная
        frow("2.1", f" {OUT.upper()}", "3.1"),  # 18 — дубль
        frow("1.1", OUT, "3.1", trigger="да"),  # 19 — второй триггер 3.1
        frow("1.1", "\U00020000" * 500, None, target_text="\U00020000" * 300),  # 20
        frow(None, None, None, code=5),  # 21 — только код
        frow(2.10, OUT, "3.1"),  # 22 — номер числом: Excel хранит 2.1
        frow("2.1", OUT, 3.5),  # 23
        frow("2.1", OUT, 3),  # 24 — целое число принимается как номер: «3» — тип
    ]
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert [(e["row"], e["code"]) for e in parsed.errors] == [
        (2, "self_loop"),
        (3, "name_too_long"),
        (4, "text_too_long"),
        (5, "note_too_long"),
        (6, "bad_number"),
        (7, "bad_number"),
        (8, "no_process_end"),
        (9, "number_and_text"),
        (10, "self_loop"),
        (11, "type_end"),
        (12, "type_end"),
        (13, "ancestor_end"),
        (14, "trigger_without_target"),
        (15, "bad_trigger_value"),
        (16, "bad_trigger_value"),
        (18, "duplicate"),
        (19, "two_triggers"),
        (20, "name_too_long"),
        (21, "no_process_end"),
        (22, "number_not_text"),
        (23, "number_not_text"),
        (24, "type_end"),
    ]
    assert all(set(e) == {"row", "code"} for e in parsed.errors)  # без значений ячеек
    assert [r.row for r in parsed.rows] == [17]


def test_parse_too_many_per_process() -> None:
    # один выход 2.1 — разным внешним получателям: строки передач, не строки выходов
    rows = [frow("2.1", OUT, None, target_text=f"{PARTY} {i}") for i in range(MAX_FLOWS)]
    rows.append(frow("1.1", OUT, "2.1"))  # 201-я связь процесса 2.1 — получателем
    rows.append(frow("1.1", OUT, "3.1"))
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [{"row": MAX_FLOWS + 2, "code": "too_many"}]
    assert len(parsed.rows) == MAX_FLOWS + 1


def test_sheet_is_found_by_header_only() -> None:
    # листа нет: книга с одним листом процессов
    assert parse_flows_xlsx(make_process_xlsx()) is None
    # лист процессов не принимается за лист связей, и наоборот
    titles = list(TITLES.values())
    data = book([frow("2.1", OUT, "3.1")])
    parsed = parse_flows_xlsx(data)
    assert parsed is not None and len(parsed.rows) == 1
    assert [p.number for p in parse_processes_xlsx(data).rows] == ["1"]
    only_flows = Workbook()
    ws = only_flows.active
    assert ws is not None
    ws.title = "Бизнес-процессы"  # название листа — не признак: шапка связей
    ws.append(titles)
    ws.append(frow("2.1", OUT, "3.1"))
    buf = io.BytesIO()
    only_flows.save(buf)
    with pytest.raises(XlsxError):
        parse_processes_xlsx(buf.getvalue())
    found = parse_flows_xlsx(buf.getvalue())
    assert found is not None and len(found.rows) == 1
    # лист с другим названием находится по шапке; порядок столбцов и «Код связи» не важны
    renamed = parse_flows_xlsx(book([frow("2.1", OUT, "3.1")], sheet="Связи"))
    assert renamed is not None and len(renamed.rows) == 1
    reordered = [*reversed(titles[1:-1]), "Комментарий"]  # без «Условия» (спринт 39)
    row = [*reversed(frow("2.1", OUT, "3.1", trigger="да")[1:]), "Синт"]
    parsed = parse_flows_xlsx(book([row], reordered))
    assert parsed is not None
    assert (parsed.rows[0].id, parsed.rows[0].values["is_trigger"]) == (None, True)
    # нет любого столбца значений: лист с другим названием не распознан (связи не тронутся),
    # лист «Входы и выходы» — ошибка шапки, а не «листа нет»
    for missing in ("source_number", "source_text", "name", "target_number", "target_text",
                    "is_trigger", "note"):  # fmt: skip
        headers = [t for f, t in TITLES.items() if f != missing]
        assert parse_flows_xlsx(book([], headers, sheet="Связи")) is None, missing
        bad = parse_flows_xlsx(book([frow("2.1", OUT, "3.1")], headers))
        assert bad is not None and bad.rows == [], missing
        assert bad.errors == [{"row": 1, "code": "bad_header"}], missing
    # справочные столбцы «… — название» не обязательны
    headers = [t for f, t in TITLES.items() if f not in ("source_name", "target_name")]
    assert parse_flows_xlsx(book([], headers)) is not None


def test_named_sheet_without_header() -> None:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Бизнес-процессы"
    ws.append(HEADERS)
    ws.append(ROWS[0])
    empty = wb.create_sheet(SHEET)
    buf = io.BytesIO()
    wb.save(buf)
    parsed = parse_flows_xlsx(buf.getvalue())
    assert parsed is not None and parsed.errors == [{"row": 1, "code": "bad_header"}]
    empty.cell(row=3, column=2).value = "Связи (синтетика)"  # первая непустая строка — третья
    empty.cell(row=15, column=1).value = "Код связи"  # шапка ниже первых 10 строк не ищется
    buf = io.BytesIO()
    wb.save(buf)
    parsed = parse_flows_xlsx(buf.getvalue())
    assert parsed is not None and parsed.errors == [{"row": 3, "code": "bad_header"}]


def _with_dimension(data: bytes, ref: str) -> bytes:
    """Книга с подменённым <dimension> у листа связей (файлы не из Excel занижают его)."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            body = src.read(info)
            if info.filename == "xl/worksheets/sheet2.xml":
                patched = re.sub(
                    rb'<dimension ref="[^"]*"', f'<dimension ref="{ref}"'.encode(), body
                )
                assert patched != body
                body = patched
            dst.writestr(info, body)
    return out.getvalue()


def test_understated_dimension_does_not_truncate_sheet() -> None:
    """Заниженный <dimension> не обрезает лист: пропавшие строки стали бы удалениями связей."""
    rows = [frow("2.1", f"{OUT} {i}", "3.1", code=i + 1) for i in range(30)]
    data = _with_dimension(book(rows), "A1:J3")
    parsed = parse_flows_xlsx(data)
    assert parsed is not None and parsed.errors == []
    assert [r.id for r in parsed.rows] == list(range(1, 31))
    assert [p.number for p in parse_processes_xlsx(data).rows] == ["1"]
    narrow = parse_flows_xlsx(_with_dimension(book(rows), "A1:B2"))  # и по ширине
    assert narrow is not None and len(narrow.rows) == 30


def test_parse_too_many_total() -> None:
    rows = [frow(f"{i}.1", OUT, None, target_text=PARTY) for i in range(1, MAX_CONTOUR_FLOWS + 3)]
    rows[1] = frow(None, None, None, code="x")  # строка с ошибкой тоже считается
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [
        {"row": 3, "code": "no_process_end"},
        {"row": MAX_CONTOUR_FLOWS + 2, "code": "too_many_total"},  # первая строка сверх предела
    ]
    assert len(parsed.rows) == MAX_CONTOUR_FLOWS - 1
    assert len(parse_flows_xlsx(book(rows[:MAX_CONTOUR_FLOWS])).rows) == MAX_CONTOUR_FLOWS - 1


def test_parse_output_rows() -> None:
    """Строка «процесс + название, без получателя» — выход без передач (ADR-33)."""
    rows = [
        frow("2.1", f" {OUT} 1 ", None, code=99, note="Синт-примечание"),  # 2 — строка выхода
        frow("2.1", f"{OUT} 2", "3.1"),  # 3 — передача, выход 2.1 «2»
        frow("2.1", f"{OUT.upper()}  2", None),  # 4 — тот же выход, что в передаче: не ошибка
        frow("2.1", f"{OUT} 1", None),  # 5 — повтор строки выхода
        frow("2.1", f"{OUT.upper()} 1", "1.1"),  # 6 — передача выхода из строки 2
        frow("2.1", None, None),  # 7 — ни получателя, ни названия
        frow("2.1", "  ", None, note="Синт"),  # 8 — то же
        frow("2.1", f"{OUT} 3", None, trigger="да"),  # 9 — отметка в строке выхода
        frow("3.1", f"{OUT} 1", None),  # 10 — другой процесс: свой выход
        frow(None, f"{OUT} 4", None, source_text=PARTY),  # 11 — внешний источник без получателя
        frow("2", f"{OUT} 5", None),  # 12 — тип процессов
        frow("2.1", None, None, target_text=PARTY),  # 13 — передача вовне без названия
    ]
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [
        {"row": 5, "code": "duplicate"},
        {"row": 7, "code": "no_recipient"},
        {"row": 8, "code": "no_recipient"},
        {"row": 9, "code": "trigger_without_target"},
        {"row": 11, "code": "no_process_end"},
        {"row": 12, "code": "type_end"},
    ]
    assert parsed.warnings == []  # «Код связи» строки выхода не читается
    assert [r.row for r in parsed.rows] == [3, 6, 13]
    # название передачи — как у выхода (первая строка листа с ним)
    assert [r.values["name"] for r in parsed.rows] == [f"{OUT} 2", f"{OUT} 1", ""]
    assert [(o.row, o.number, o.name, o.key) for o in parsed.outputs] == [
        (2, "2.1", f"{OUT} 1", f"{OUT} 1".casefold()),
        (3, "2.1", f"{OUT} 2", f"{OUT} 2".casefold()),
        (10, "3.1", f"{OUT} 1", f"{OUT} 1".casefold()),
    ]


def test_parse_pair_mixed() -> None:
    """Пара «процесс → процесс»: строки с названием или одна безымянная (ADR-33)."""
    rows = [
        frow("2.1", None, "3.1", trigger="да"),  # 2 — безымянная в паре с названием
        frow("2.1", OUT, "3.1"),  # 3
        frow("1.1", None, "3.1"),  # 4 — безымянная пара без названий — можно
        frow("2.1", None, "1.1"),  # 5
        frow("2.1", OUT, None, target_text=PARTY),  # 6 — вовне: не пара процессов
        frow("2.1", None, None, target_text=PARTY),  # 7
        frow("2.1", f"{OUT} 2", "1.1"),  # 8 — делает пару 2.1 → 1.1 смешанной
    ]
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [{"row": 2, "code": "pair_mixed"}, {"row": 5, "code": "pair_mixed"}]
    assert [r.row for r in parsed.rows] == [3, 4, 6, 7, 8]


def test_parse_pair_mixed_before_other_checks() -> None:
    """pair_mixed — по всем разобранным строкам: строка с названием и сама с ошибкой
    (повтор) делает пару смешанной; безымянная строка не мешает проверкам остальных
    (триггер, повтор)."""
    rows = [
        frow("2.1", None, "3.1", trigger="да"),  # 2 — pair_mixed, триггер 3.1 не занимает
        frow("2.1", OUT, "3.1", trigger="да"),  # 3 — корректна
        frow("2.1", None, "3.1"),  # 4 — pair_mixed, а не duplicate
        frow("1.1", None, "2.1.2"),  # 5 — пара смешанная из-за строки 7
        frow("1.1", OUT, "2.1.2", note="я" * 2001),  # 6 — ошибка в ячейке: пару не задаёт
        frow("1.1", OUT, "2.1.2"),  # 7
        frow("1.1", OUT.upper(), "2.1.2"),  # 8 — повтор строки 7
    ]
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [
        {"row": 2, "code": "pair_mixed"},
        {"row": 4, "code": "pair_mixed"},
        {"row": 5, "code": "pair_mixed"},
        {"row": 6, "code": "note_too_long"},
        {"row": 8, "code": "duplicate"},
    ]
    assert [(r.row, r.values["is_trigger"]) for r in parsed.rows] == [(3, True), (7, False)]
    # строка выхода с номером процесса — в output_rows для проверки перечня
    out = parse_flows_xlsx(book([frow("2.9", OUT, None), frow("2.9", OUT, None)]))
    assert out is not None and out.output_rows == [(2, "2.9")]


def test_parse_output_limits() -> None:
    """Выходов у процесса не больше MAX_OUTPUTS; строки выходов — не передачи: не входят
    в пределы связей процесса и контура."""
    rows = [frow("2.1", f"{OUT} {i}", None) for i in range(MAX_OUTPUTS)]
    rows.append(frow("2.1", f"{OUT} 0", "3.1"))  # выход уже есть — можно
    rows.append(frow("2.1", f"{OUT} new", "3.1"))  # 101-й выход 2.1 — передачей
    rows.append(frow("2.1", f"{OUT} new", None))  # и строкой выхода
    rows.append(frow("1.1", f"{OUT} new", None))  # у другого процесса — можно
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [
        {"row": MAX_OUTPUTS + 3, "code": "too_many_outputs"},
        {"row": MAX_OUTPUTS + 4, "code": "too_many_outputs"},
    ]
    assert len(parsed.outputs) == MAX_OUTPUTS + 1 and len(parsed.rows) == 1
    # MAX_FLOWS передач 2.1 и строки выходов сверх них — без too_many и too_many_total
    flows = [frow("2.1", OUT, None, target_text=f"{PARTY} {i}") for i in range(MAX_FLOWS)]
    parsed = parse_flows_xlsx(book([*flows, *rows[:3]]))
    assert parsed is not None and parsed.errors == []
    assert (len(parsed.rows), len(parsed.outputs)) == (MAX_FLOWS, 4)
    # передачи без названия — не выходы: предел выходов контура не участвует
    total = [frow(f"{i}.1", None, None, target_text=PARTY) for i in range(MAX_CONTOUR_FLOWS)]
    parsed = parse_flows_xlsx(book([*total, frow("2.1", f"{OUT} 2", None)]))
    assert parsed is not None and parsed.errors == []  # строка выхода — не 5001-я передача
    assert (len(parsed.rows), len(parsed.outputs)) == (MAX_CONTOUR_FLOWS, 1)


def test_parse_contour_output_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    """Выходов в листе — в контуре после загрузки — не больше MAX_CONTOUR_OUTPUTS: новый выход
    сверх предела — too_many_outputs_total, строкой выхода и передачей; номер вне перечня
    тоже считается; выход, уже названный в листе, и передача без названия — не ошибка."""
    monkeypatch.setattr(process_flows, "MAX_CONTOUR_OUTPUTS", 3)
    rows = [
        frow("2.1", f"{OUT} 1", None),  # 2
        frow("3.1", f"{OUT} 1", "1.1"),  # 3 — свой выход у 3.1
        frow("9.9", f"{OUT} 2", None),  # 4 — третий выход: номера нет в перечне
        frow("1.1", f"{OUT} 3", None),  # 5 — четвёртый — строкой выхода
        frow("1.1", f"{OUT} 3", "2.1"),  # 6 — и передачей
        frow("2.1", f"{OUT} 1".upper(), "3.1"),  # 7 — выход уже есть
        frow("1.1", None, "3.1"),  # 8 — без названия — не выход
    ]
    parsed = parse_flows_xlsx(book(rows))
    assert parsed is not None
    assert parsed.errors == [
        {"row": 5, "code": "too_many_outputs_total"},
        {"row": 6, "code": "too_many_outputs_total"},
    ]
    assert [(o.row, o.number) for o in parsed.outputs] == [(2, "2.1"), (3, "3.1"), (4, "9.9")]
    assert [r.row for r in parsed.rows] == [3, 7, 8]
