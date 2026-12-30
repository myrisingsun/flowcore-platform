"""Лист «Как заполнять» шаблонов загрузки (спринт 54): описан каждый столбец, который пишет
шаблон, пометка «Обязательный» совпадает с поведением загрузки, лист не читается как рабочий.
Без БД; данные — «Синт-…»."""

import io
import json
from collections.abc import Callable
from datetime import date
from typing import Any, get_args

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.worksheet.worksheet import Worksheet

from app.core.errors import AppError
from app.demo.requests import REQUESTS_FILE
from app.demo.risk_book import REGISTRY_HEADER, SHEET_TITLES, BookOptions, build_book
from app.demo.risk_book_developer import THEME_DEVELOPER
from app.domain.legal import LINK_TITLES
from app.domain.risk.text import parse_process_refs
from app.services import (
    control_points,
    dictionary_import,
    documents,
    export,
    fm_import,
    fm_template,
    it_systems,
    legal_import,
    org_import,
    org_template,
    process_conditions,
    process_export,
    process_flows,
    process_import,
    process_role_sets,
    process_stages,
    risk_import,
    stage_import,
)
from app.services.request_parse import parse_request_file
from app.services.risk_book import parse_book
from app.services.template_help import HELP_SHEET, HelpKind, add_help_sheet, with_help
from app.services.xlsx import XlsxError

KINDS: tuple[HelpKind, ...] = get_args(HelpKind)
HEAD = ["Лист", "Столбец", "Обязательный", "Что писать", "Пример значения"]
REGISTRY = SHEET_TITLES[3]
LABEL = "Синт-Инженер — Синт-Блок — Синт-Департамент"


def template(kind: HelpKind) -> bytes:
    """Шаблон так, как его собирает сервис (сборка книги — без БД); org и processes —
    с листом «Должности»."""
    if kind == "org":
        return org_template._build([["1"] * len(org_import.TEMPLATE_TITLES)], [LABEL])
    if kind == "processes":
        return process_export._build([], [LABEL], [], [], [], [])
    if kind == "fm":
        return fm_template._build([])
    if kind == "it-systems":
        return export.it_systems_template(it_systems.TEMPLATE_HEADERS, it_systems.SHEET)[0]
    if kind == "legal":
        return legal_import._build([])
    if kind == "risks":
        return risk_import.template_xlsx("mc")
    return dictionary_import._build(kind, [])


def written(kind: HelpKind, data: bytes) -> set[tuple[str, str]]:
    """(лист, заголовок) столбцов рабочих листов; у книги рисков — реестра (лист 3)."""
    wb = load_workbook(io.BytesIO(data))
    if kind == "risks":
        return {(REGISTRY, str(c.value)) for c in wb[REGISTRY][2]}
    return {(ws.title, str(c.value)) for ws in wb.worksheets if ws.title != HELP_SHEET
            for c in ws[1]}  # fmt: skip


def help_table(data: bytes) -> dict[tuple[str, str], tuple[str, str, Any]]:
    """(лист, столбец) -> (обязательный, что писать, пример) листа «Как заполнять»."""
    rows = load_workbook(io.BytesIO(data))[HELP_SHEET].iter_rows(values_only=True)
    assert list(next(rows)) == HEAD
    out: dict[tuple[str, str], tuple[str, str, Any]] = {}
    for row in rows:
        if row[0] is None:  # таблица кончается пустой строкой, ниже — правила
            break
        assert (row[0], row[1]) not in out, row
        out[(str(row[0]), str(row[1]))] = (str(row[2]), str(row[3]), row[4])
    return out


def rules(data: bytes) -> list[str]:
    """Строки под «Правила загрузки»."""
    column = [c.value for c in load_workbook(io.BytesIO(data))[HELP_SHEET]["A"]]
    return [str(v) for v in column[column.index("Правила загрузки") + 1 :]]


@pytest.mark.parametrize("kind", KINDS)
def test_every_template_column_has_help(kind: HelpKind) -> None:
    data = template(kind)
    table = help_table(data)
    assert set(table) == written(kind, data)
    for required, text, _ in table.values():
        assert required in ("да", "нет") and len(text) > 5
    if kind == "legal":
        assert "не менять" in table[(legal_import.SHEET, LINK_TITLES["key"])][1]


@pytest.mark.parametrize("kind", KINDS)
def test_help_sheet_is_last(kind: HelpKind) -> None:
    data = template(kind)
    wb = load_workbook(io.BytesIO(data))
    assert wb.sheetnames[-1] == HELP_SHEET and wb.sheetnames.count(HELP_SHEET) == 1
    assert 2 <= len(rules(data)) <= 4 and all(rules(data))


def test_risk_help_is_twelfth_sheet() -> None:
    for contour in ("developer", "mc"):
        wb = load_workbook(io.BytesIO(risk_import.template_xlsx(contour)))
        assert wb.sheetnames == [*SHEET_TITLES, HELP_SHEET]


def test_with_help_keeps_ready_book() -> None:
    """Готовая книга: рабочий лист не меняется, описаны только листы, которые в ней есть."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = org_import.SHEET
    ws.append(list(org_import.TEMPLATE_TITLES.values()))
    ws.append([1, "Синт-Департамент", None, "Синт-Инженер"])
    buf = io.BytesIO()
    wb.save(buf)
    data = with_help(buf.getvalue(), "org")
    out = load_workbook(io.BytesIO(data))
    assert out.sheetnames == [org_import.SHEET, HELP_SHEET]
    assert [c.value for c in out[org_import.SHEET][2]][:4] == [
        1,
        "Синт-Департамент",
        None,
        "Синт-Инженер",
    ]
    assert {sheet for sheet, _ in help_table(data)} == {org_import.SHEET}


# --- «Обязательный» = без столбца загрузка отвечает ошибкой или пропускает строку ------------

ROWS: dict[HelpKind, dict[str, dict[str, Any]]] = {
    "org": {
        org_import.SHEET: {"department": "Синт-Департамент", "position": "Синт-Инженер"},
    },
    "processes": {
        process_import.SHEET: {"number": "1.1", "name": "Синт-Процесс"},
        process_flows.SHEET: {
            "source_number": "1.1",
            "name": "Синт-Акт",
            "target_text": "Синт-Банк",
        },
        control_points.SHEET: {"process_number": "1.1", "name": "Синт-Точка", "kind": "Веха"},
        process_conditions.SHEET: {"condition": "Синт-Сезон", "value": "Синт-лето"},
        process_role_sets.SHEET: {"process_number": "1.1", "position": LABEL, "role": "Исполняет"},
    },
    "fm": {fm_import.SHEET: {"n": 1}},
    "it-systems": {it_systems.SHEET: {"name": "Синт-ERP"}},
    "legal": {
        legal_import.SHEET: {
            "key": "Синт-Департамент|Синт-Блок|Синт-Инженер",
            "management": "Синт-Инженер",
            "legal_entity": "Синт-Юрлицо",
            "name": "Синт-Техник",
        }
    },
    "artifacts": {"Документы и информация": {"name": "Синт-Акт"}},
    "parties": {"Внешние стороны": {"name": "Синт-Банк"}},
    "points": {control_points.SHEET: {"name": "Синт-Точка", "kind": "Веха"}},
    "conditions": {process_conditions.SHEET: {"condition": "Синт-Сезон", "value": "Синт-лето"}},
    "stages": {
        stage_import.STAGES: {"name": "Синт-Этап"},
        stage_import.GATES: {"code": "Синт-G1", "name": "Синт-Гейт", "stage": "Синт-Этап"},
        stage_import.ARTIFACTS: {"gate": "Синт-G1", "name": "Синт-Акт"},
    },
}
TITLES: dict[HelpKind, dict[str, dict[str, str]]] = {
    "org": {org_import.SHEET: org_import.TEMPLATE_TITLES},
    "processes": {
        process_import.SHEET: {
            **process_import.TITLES,
            process_import.CONDITIONS: process_conditions.COLUMN,
            process_import.STAGES: process_stages.COLUMN,
        },
        process_flows.SHEET: process_flows.TITLES,
        control_points.SHEET: control_points.TITLES,
        process_conditions.SHEET: process_conditions.TITLES,
        process_role_sets.SHEET: process_role_sets.TITLES,
    },
    "fm": {fm_import.SHEET: fm_import.TEMPLATE_TITLES},
    "it-systems": {
        it_systems.SHEET: dict(
            zip([*it_systems.FIELDS, "processes"], it_systems.TEMPLATE_HEADERS, strict=True)
        )
    },
    "legal": {legal_import.SHEET: LINK_TITLES},
    **{  # type: ignore[dict-item]
        kind: {s.sheet: s.titles for s in (spec, *spec.more)}
        for kind, spec in dictionary_import.SPECS.items()
    },
}


def book(kind: HelpKind, without: tuple[str, str] | None = None) -> bytes:
    """Книга загрузки с одной строкой на каждом листе; without — (лист, поле) без столбца."""
    wb = Workbook()
    wb.remove(wb.worksheets[0])
    for sheet, titles in TITLES[kind].items():
        fields = [f for f in titles if (sheet, f) != without]
        ws: Worksheet = wb.create_sheet(sheet)
        ws.append([titles[f] for f in fields])
        ws.append([ROWS[kind][sheet].get(f) for f in fields])
    add_help_sheet(wb, kind)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _org(data: bytes) -> bool:
    return bool(org_import.parse_org_xlsx(data).rows)


def _processes(data: bytes) -> bool:
    processes = process_import.parse_processes_xlsx(data)
    flows = process_flows.parse_flows_xlsx(data)
    points = control_points.parse_points_xlsx(data)
    conditions = process_conditions.parse_conditions_xlsx(data)
    roles = process_role_sets.parse_roles_xlsx(data)
    assert flows is not None and points is not None and conditions is not None
    assert roles is not None
    parts = (processes, flows, points, conditions, roles)
    return all(p.rows and not p.errors for p in parts)


def _dictionary(kind: str) -> Callable[[bytes], bool]:
    def loads(data: bytes) -> bool:
        if kind == "conditions":
            rows, errors = dictionary_import._parse_conditions(data)
        else:
            rows, errors = dictionary_import._parse_flat(kind, data)
        plan, conflicts = dictionary_import._merge_rows(rows)
        diff = dictionary_import._classify(plan, {}, 10, kind == "points")
        return bool(diff.created) and not (errors or conflicts or diff.errors)

    return loads


def _stages(data: bytes) -> bool:
    """Все три листа дали записи без ошибок."""
    plan = stage_import.build_plan(stage_import.parse(data), stage_import.State())
    return not plan.errors and all(plan.created.values())


LOADS: dict[HelpKind, Callable[[bytes], bool]] = {
    "org": _org,
    "processes": _processes,
    "fm": lambda data: bool(fm_import.parse_fm_xlsx(data)),
    "it-systems": lambda data: not it_systems.parse_systems_xlsx(data).errors,
    "legal": lambda data: bool(legal_import.parse_link_xlsx(data).rows),
    **{kind: _dictionary(kind) for kind in dictionary_import.SPECS},  # type: ignore[dict-item]
    "stages": _stages,
}


def loads(kind: HelpKind, data: bytes) -> bool:
    """Строка загружена без ошибок (разбор — тот же, что у загрузки)."""
    try:
        return LOADS[kind](data)
    except AppError:
        return False


@pytest.mark.parametrize("kind", [k for k in KINDS if k != "risks"])
def test_help_required_matches_import(kind: HelpKind) -> None:
    data = book(kind)
    assert loads(kind, data)
    table = help_table(data)
    for sheet, titles in TITLES[kind].items():
        for field, title in titles.items():
            needed = not loads(kind, book(kind, without=(sheet, field)))
            assert table[(sheet, title)][0] == ("да" if needed else "нет"), (sheet, title)


def test_legal_needs_key_or_management() -> None:
    """«Ключ» и «Управленческая должность» — «нет»: достаточно одного столбца; без обоих файл
    не загружается, об этом — правило."""
    sheet, titles = legal_import.SHEET, LINK_TITLES
    fields = [f for f in titles if f not in ("key", "management")]
    wb = Workbook()
    ws = wb.worksheets[0]
    ws.title = sheet
    ws.append([titles[f] for f in fields])
    ws.append([ROWS["legal"][sheet].get(f) for f in fields])
    add_help_sheet(wb, "legal")
    buf = io.BytesIO()
    wb.save(buf)
    assert not loads("legal", buf.getvalue())
    assert loads("legal", book("legal", without=(sheet, "key")))
    assert loads("legal", book("legal", without=(sheet, "management")))
    [rule] = [r for r in rules(buf.getvalue()) if "хотя бы один" in r]
    assert f"«{titles['key']}»" in rule and f"«{titles['management']}»" in rule


@pytest.mark.parametrize("contour", ["developer", "mc"])
@pytest.mark.parametrize("count", [1, 3, 20])
def test_risk_template_objects_and_groups(contour: str, count: int) -> None:
    """Лист 7 шаблона: объекты вписываются под шапкой, группы — под второй шапкой; таблицы
    не смешиваются."""
    wb = load_workbook(io.BytesIO(risk_import.template_xlsx(contour)))
    wb[REGISTRY].append([RISK.get(title) for title in REGISTRY_HEADER])
    ws = wb[SHEET_TITLES[7]]
    heads = {str(c.value): c.row for c in ws["A"] if c.value is not None}
    objects = [f"Синт-Юрлицо {i}" for i in range(count)]
    groups = [f"Синт-Группа {i}" for i in range(count)]
    for title, names in (("Объект (юрлицо)", objects), ("Группа нарушений", groups)):
        for row, name in enumerate(names, start=heads[title] + 1):
            assert ws.cell(row=row, column=1).value is None
            ws.cell(row=row, column=1, value=name)
    buf = io.BytesIO()
    wb.save(buf)
    parsed = parse_book(buf.getvalue())
    assert [name for name, _ in parsed.legal_entities] == objects
    assert parsed.violation_groups == groups
    assert any("лист 7" in r.lower() and "пустую строку" in r for r in rules(buf.getvalue()))


def test_risk_help_process_number_like_date() -> None:
    """Номер вида 1.2.10 без «УК» загрузка принимает за дату — об этом сказано в описании."""
    assert parse_process_refs("1.2.3; 1.2.10") == ["1.2.3"]
    assert parse_process_refs("УК 1.2.10") == ["1.2.10"]
    text = help_table(risk_import.template_xlsx("mc"))[(REGISTRY, "Грейд чек-листа / связи")][1]
    assert "УК 1.2.10" in text


RISK = {
    "ID": "R-01",
    "Риск": "Синт-Риск",
    "Уровень последствий (1–5)": 3,
    "Вероятность (A–E)": "B",
}


def risk_template(row: dict[str, Any]) -> bytes:
    """Шаблон книги рисков с одной дописанной строкой реестра."""
    wb = load_workbook(io.BytesIO(risk_import.template_xlsx("mc")))
    wb[REGISTRY].append([row.get(title) for title in REGISTRY_HEADER])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_risk_help_required_matches_import() -> None:
    """Столбцы реестра читаются по порядку, поэтому проверяется пустая ячейка: нет кода —
    строка пропущена, нет названия, уровня или вероятности — ошибка строки."""
    parsed = parse_book(risk_template(RISK))
    assert [r.code for r in parsed.risks] == ["R-01"] and parsed.errors == []
    table = help_table(risk_import.template_xlsx("mc"))
    for title in REGISTRY_HEADER:
        try:
            needed = bool(parse_book(risk_template({**RISK, title: None})).errors)
        except XlsxError:
            needed = True
        assert table[(REGISTRY, title)][0] == ("да" if needed else "нет"), title


def test_risk_help_warns_about_generic_methodology() -> None:
    """Тексты методики шаблона — общие, а читаются они один раз: правила говорят проверить их
    до первой загрузки."""
    ws = load_workbook(io.BytesIO(risk_import.template_xlsx("mc")))[HELP_SHEET]
    text = " ".join(str(r[0]) for r in ws.iter_rows(values_only=True))
    assert "Тексты методики в шаблоне общие: проверьте и поправьте их до первой загрузки" in text


# --- книга рисков и форма запроса ------------------------------------------------------------


@pytest.mark.parametrize("theme", [None, THEME_DEVELOPER])
def test_blank_risk_book(theme: Any) -> None:
    """Методика и грейды заполнены, остальные листы — только шапки; без тестовых пометок и
    строк, которые попали бы в данные контура."""
    opts = BookOptions(blank=True, demo=True, **({"theme": theme} if theme else {}))
    data = build_book(opts)
    with pytest.raises(XlsxError, match="нет строк с ID R-NN"):
        parse_book(data)
    wb = load_workbook(io.BytesIO(data))
    assert wb.sheetnames == list(SHEET_TITLES)
    text = json.dumps([[*r] for ws in wb for r in ws.iter_rows(values_only=True)],
                      ensure_ascii=False).lower()  # fmt: skip
    for mark in ("синтетика", "тестов", "вымышл", "демонстрационн", "уточнить", "врио"):
        assert mark not in text, mark
    wb[REGISTRY].append([RISK.get(title) for title in REGISTRY_HEADER])
    buf = io.BytesIO()
    wb.save(buf)
    book = parse_book(buf.getvalue())
    assert book.passport and book.rules and len(book.zone_map) == 25 and len(book.levels) == 5
    assert len(book.probability) == 5 and len(book.criteria) == 25
    assert (book.checklist, book.records, book.plan, book.questions) == ([], [], [], [])
    assert (book.legal_entities, book.violation_groups) == ([], [])


BRAND = documents.DocBrand("Синт-Организация", None)


def test_blank_request_has_no_values() -> None:
    draft = parse_request_file("f.docx", documents.blank_request(BRAND))
    assert draft["recognized"] == [] and draft["params"] == {} and draft["milestones"] == {}
    codes = {u["field"] for u in draft["unrecognized"]}
    assert {f"P{i:02d}" for i in range(1, 27)} <= codes


def test_request_docx_from_request_body() -> None:
    """Форма по телу POST /requests разбирается обратно в те же значения (K и фаз в форме
    нет)."""
    data = json.loads(REQUESTS_FILE.read_text(encoding="utf-8"))[0]
    data["milestones"] = {
        "1": {"name": "Синт-Веха", "start": "2027-01-01", "end": "2027-03-01", "phase": "Синт"}
    }
    data["special_conditions"] = "Синт-Условие"
    data["object_type"] = "Отдельный объект"  # один из трёх вариантов формы
    draft = parse_request_file("f.docx", documents.request_docx(data, BRAND))
    assert draft["params"] == {k: v for k, v in data["params"].items() if k.startswith("P")}
    assert draft["request_date"] == date.fromisoformat(data["request_date"])
    for field in (
        "initiator",
        "basis",
        "object_name",
        "object_type",
        "milestones",
        "special_conditions",
    ):
        assert draft[field] == data[field], field
    assert draft["unrecognized"] == []
