"""Выгрузка «v3+» (спринт 18): адреса формул листа 2, экранирование строк в формулах,
вид изменения при сравнении снимков, представление значений диффа обратной загрузки,
маскирование ФИО, критерии сводки, защита разбора .xlsx (zip-бомба, лимит строк, маркер)."""

import io
import zipfile

import pytest
from openpyxl import Workbook

from app.services import xlsx
from app.services.risk_export import (
    _criterion,
    _escape,
    _groups,
    _strategy_refs,
    compare_change,
    describe,
    marker_signature,
    person,
)
from app.services.risk_reimport import file_person, show, show_assessment


def _strategy(zones: int) -> list[list[object]]:
    rows: list[list[object]] = [["Матрица"], [], ["Последствия ↓ / Вероятность →", *"ABCDE"]]
    rows += [[f"{lvl}. Уровень", *(f"{p}{lvl}" for p in "ABCDE")] for lvl in range(1, 6)]
    rows += [[], ["Стратегии по зонам"], ["Зона", "Стратегия", "Действия", "Период"]]
    rows += [[f"Зона {i}", "с", "д", "п"] for i in range(zones)]
    rows += [[], ["Справочник код → зона"], ["Код", "Зона"]]
    rows += [[f"{p}{lvl}", "Зона 0"] for lvl in range(1, 6) for p in "ABCDE"]
    return rows


def test_strategy_refs_follow_layout() -> None:
    four = _strategy_refs(_strategy(4), 5)  # как в книге v3: карта — строки 19–43
    assert (four.probs, four.map_codes, four.map_zones) == (
        "$B$3:$F$3", "$A$19:$A$43", "$B$19:$B$43",
    )  # fmt: skip
    three = _strategy_refs(_strategy(3), 5)  # зон меньше — карта выше, формулы за ней
    assert (three.map_codes, three.map_zones) == ("$A$18:$A$42", "$B$18:$B$42")


def test_formula_strings_are_escaped() -> None:
    assert _escape('Категория "А"') == 'Категория ""А""'
    assert describe({"zone": ["orange"], "owner": None, "legal_entity_id": []}) == (
        "zone=['orange']"
    )
    assert describe({}) == "без фильтра"
    # свободный текст фильтра (владелец, поиск) в журнал не пишется
    assert describe({"owner": "Генеральный", "q": "насос", "limit": 5}) == (
        "owner=<задан>, q=<задан>, limit=5"
    )


def test_summary_criterion() -> None:
    assert _criterion("Финансовые") == '"Финансовые"'
    assert _criterion('Риски * ? ~ "А"') == '"Риски ~* ~? ~~ ""А"""'
    assert _criterion("<5 лет") == '"=<5 лет"'  # не оператор сравнения
    assert _criterion("Я" * 255) is not None and _criterion("Я" * 256) is None


def test_summary_groups() -> None:
    order = ["Финансовые", "Правовые", "Кадровые"]
    values = ["Правовые", None, "Переименованная", "Финансовые", "Правовые"]
    assert _groups(values, order) == ["Финансовые", "Правовые", "Переименованная", None]
    assert _groups(["Кадровые"], order) == ["Кадровые"]


def test_person_texts_are_masked() -> None:
    assert person("Главный инженер (Тестов Т.Т.)") == "Главный инженер"
    assert person("Начальник участка Тестов Т.Т.") == "Начальник участка"
    assert person("Т. Т. Тестов, инженер") == "инженер"
    assert person(None) is None
    # из файла: (как в выгрузке, есть ли ФИО)
    assert file_person("Инженер по ОТ [уточнить]") == ("Инженер по ОТ", False)
    assert file_person("Инженер по ОТ (Тестов Т.Т.)") == ("Инженер по ОТ", True)
    assert file_person("Тестов Т.Т.") == (None, True)
    assert file_person(None) == (None, False)


def test_marker_signature() -> None:
    sig = marker_signature(7, "mc", "2026-10-17T10:00:00+00:00")
    assert len(sig) == 64
    assert sig == marker_signature("7", "mc", "2026-10-17T10:00:00+00:00")
    assert sig != marker_signature(8, "mc", "2026-10-17T10:00:00+00:00")
    assert sig != marker_signature(7, "developer", "2026-10-17T10:00:00+00:00")
    assert sig != marker_signature(7, "mc", "2026-10-17T10:00:01+00:00")


def _xlsx(**props: str) -> bytes:
    wb = Workbook()
    for r in range(1, 31):
        wb.active.append([f"Строка {r}", r])  # type: ignore[union-attr]
    if props:
        from openpyxl.packaging.custom import StringProperty

        for name, value in props.items():
            wb.custom_doc_props.append(StringProperty(name=name, value=value))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _with_entry(data: bytes, name: str, size: int, char: bytes = b"a") -> bytes:
    """Книга с записью name из size повторяющихся байт (сжимается в сотни раз)."""
    src = zipfile.ZipFile(io.BytesIO(data))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            if item.filename != name:
                out.writestr(item, src.read(item))
        with out.open(name, "w") as f:
            chunk = char * (1024 * 1024)
            for _ in range(size // len(chunk)):
                f.write(chunk)
    return buf.getvalue()


def test_zip_bomb_rejected() -> None:
    data = _xlsx()
    xlsx.check_upload("a.xlsx", data)  # обычная книга проходит
    bomb = _with_entry(data, "xl/sharedStrings.xml", 64 * 1024 * 1024)
    assert len(bomb) < xlsx.MAX_UPLOAD_BYTES
    with pytest.raises(xlsx.XlsxError) as exc:
        xlsx.check_upload("bomb.xlsx", bomb)
    assert exc.value.status == 422 and exc.value.detail == "Файл повреждён или слишком велик"
    with pytest.raises(xlsx.XlsxError):  # и любой разбор книги
        list(xlsx.open_sheet_rows(bomb, "Sheet"))


def test_unpacked_total_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _xlsx()
    monkeypatch.setattr(xlsx, "MAX_UNPACKED_BYTES", 1000)
    with pytest.raises(xlsx.XlsxError) as exc:
        xlsx.check_upload("a.xlsx", data)
    assert exc.value.status == 422


def test_sheet_row_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _xlsx()
    assert len(list(xlsx.open_sheet_rows(data, "Sheet"))) == 30
    monkeypatch.setattr(xlsx, "MAX_SHEET_ROWS", 20)
    with pytest.raises(xlsx.XlsxError) as exc:
        list(xlsx.open_sheet_rows(data, "Sheet"))
    assert exc.value.status == 422


def test_custom_properties() -> None:
    assert xlsx.custom_properties(_xlsx(a="1", b="mc")) == {"a": "1", "b": "mc"}
    assert xlsx.custom_properties(_xlsx()) == {}
    big = _with_entry(_xlsx(a="1"), "docProps/custom.xml", 1024 * 1024)
    with pytest.raises(xlsx.XlsxError):
        xlsx.custom_properties(big)
    with pytest.raises(xlsx.XlsxError):
        xlsx.custom_properties(b"not a zip")


def test_compare_change() -> None:
    a = {"priority_code": "B2", "score": 4, "zone_code": "yellow"}
    assert compare_change(None, a) == "новый"
    assert compare_change(a, None) == "исключён"
    assert compare_change(a, dict(a)) == "без изменений"
    assert compare_change(a, {**a, "zone_code": "orange"}) == "зона выше"
    assert compare_change(a, {**a, "zone_code": "green"}) == "зона ниже"
    assert compare_change(a, {**a, "priority_code": "D1"}) == "оценка изменена"


def test_reimport_values() -> None:
    assert show(["Мера 1", "Мера 2"]) == "Мера 1; Мера 2"
    assert show([]) is None and show(None) is None and show(4) == "4"
    assert show_assessment((4, "A", ["БЕЗ", "ЮР"])) == "A4 (БЕЗ, ЮР)"
    assert show_assessment((3, "C", [])) == "C3 (без типов)"
    assert show_assessment((None, "C", [])) is None
