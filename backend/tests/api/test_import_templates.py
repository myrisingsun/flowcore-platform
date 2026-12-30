"""Шаблоны загрузок (спринт 54): пустой шаблон с одной строкой загружается без ошибок, шаблон
заполненного контура — без изменений, лист «Как заполнять» не подменяет рабочий; матрица,
книга рисков и форма запроса. Данные — «Синт-…»."""

import io
import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

import httpx
import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import risk_models as rm
from app.db.models import (
    BusinessUnit,
    ControlPoint,
    ExternalParty,
    FmImport,
    ItSystem,
    LegalImport,
    LegalPosition,
    OrgImport,
    Position,
    ProcessArtifact,
    ProcessCondition,
    ProcessImport,
    ProjectStage,
    Subdivision,
)
from app.demo.risk_book import REGISTRY_HEADER, SHEET_TITLES
from app.domain.legal import LINK_TITLES
from app.services import fm_import, org_import, process_conditions, process_import
from app.services.documents import DOCX_MIME
from app.services.seed import load_seed
from app.services.template_help import HELP_SHEET
from tests.api.test_processes import API, XLSX, login
from tests.conftest import SEED_DIR

DEV = {"X-Contour": "developer"}
MC = {"X-Contour": "mc"}
FM_URL = f"{API}/imports/fm/template.xlsx"
RISK_URL = f"{API}/risk/imports/template.xlsx"
REQUEST_URL = f"{API}/requests/template.docx"
DICT = f"{API}/process-model/dictionaries"
DEP, BLOCK, POS = "Синт-Департамент", "Синт-Блок", "Синт-Инженер"

Report = dict[str, Any]


def _row(titles: Any, values: dict[str, Any]) -> list[Any]:
    return [values.get(field) for field in titles]


@dataclass(frozen=True)
class Case:
    template: str
    upload: str
    sheet: str
    row: list[Any]  # одна дописанная строка
    model: Any  # запись, по которой видно, что загрузка что-то записала
    missing: str  # текст ошибки файла без рабочего листа
    loaded: Callable[[Report], bool]
    unchanged: Callable[[Report], bool]


def _dictionary(kind: str, sheet: str, row: list[Any], model: Any) -> Case:
    return Case(
        f"{DICT}/{kind}/template.xlsx",
        f"{DICT}/{kind}/import",
        sheet,
        row,
        model,
        f"В файле нет листа «{sheet}» с нужными столбцами",
        lambda b: (b["created"], b["updated"], b["unchanged"], b["errors"]) == (1, 0, 0, []),
        lambda b: (b["created"], b["updated"], b["unchanged"], b["errors"]) == (0, 0, 1, []),
    )


CASES: dict[str, Case] = {
    "org": Case(
        f"{API}/imports/org/template.xlsx",
        f"{API}/imports/org",
        org_import.SHEET,
        _row(
            org_import.TEMPLATE_TITLES,
            {
                "level": 3,
                "department": DEP,
                "fio": "Синт-Сотрудник 001",
                "position": POS,
                "block": BLOCK,
                "email": "synt-001@example.invalid",
                "phone": "+7 000 000-00-01",
            },
        ),
        OrgImport,
        "В файле нет листа «Оргструктура»",
        lambda b: (
            b["rows_count"] == 1
            and len(b["report"]["new"]) == 1
            and b["report"]["invalid_emails"] == 0
        ),
        lambda b: (
            b["rows_count"] == 1
            and not (b["report"]["new"] or b["report"]["changed"] or b["report"]["missing"])
        ),
    ),
    "processes": Case(
        f"{API}/processes/export/xlsx",
        f"{API}/imports/processes",
        process_import.SHEET,
        _row(
            process_import.TITLES,
            {
                "number": "1.10",
                "name": "Синт-Процесс",
                "duration_value": 5,
                "duration_unit": "часы",
            },
        ),
        ProcessImport,
        "В файле не найден лист с колонками «№ БП» и «Наименование бизнес-процесса»",
        lambda b: len(b["report"]["new"]) == 1 and _process_clean(b["report"]),
        lambda b: (
            b["report"]["unchanged"] == 1
            and not (b["report"]["new"] or b["report"]["changed"] or b["report"]["removed"])
            and _process_clean(b["report"])
        ),
    ),
    "fm": Case(
        FM_URL,
        f"{API}/imports/fm",
        fm_import.SHEET,
        _row(
            fm_import.TEMPLATE_TITLES,
            {"n": 1, "head_position": POS, "functions": "Синт-Функции", "driver_text": "Синт"},
        ),
        FmImport,
        "В файле нет листа «Функциональная матрица»",
        lambda b: (b["rows_count"], b["matched"], b["unmatched"]) == (1, 1, 0),
        lambda b: (b["rows_count"], b["matched"], b["unmatched"]) == (1, 1, 0),
    ),
    "it-systems": Case(
        f"{API}/imports/it-systems/template",
        f"{API}/imports/it-systems",
        "ИТ-системы",
        ["Синт-ERP", "Синт-Вендор", "Синт-Учётная", None, None, None],
        ItSystem,
        "В файле не найден лист с колонкой «Наименование»",
        lambda b: len(b["new"]) == 1 and b["errors"] == [],
        lambda b: b["unchanged"] == 1 and b["errors"] == [],
    ),
    "legal": Case(
        f"{API}/legal/imports/template.xlsx",
        f"{API}/legal/imports",
        "Связка",
        _row(
            LINK_TITLES,
            {
                "department": DEP,
                "block": BLOCK,
                "management": POS,
                "legal_entity": "Синт-Юрлицо",
                "name": "Синт-Техник",
                "rate": 0.5,
            },
        ),
        LegalImport,
        "Не найдены обязательные столбцы: «Юридическое лицо», «Должность (юр.)», "
        "«Ключ» или «Управленческая должность»",
        lambda b: _legal(b["report"], added=1),
        lambda b: _legal(b["report"], added=0),
    ),
    "artifacts": _dictionary(
        "artifacts",
        "Документы и информация",
        ["Синт-Акт", "Документ", "Синт-о"],
        ProcessArtifact,
    ),
    "parties": _dictionary("parties", "Внешние стороны", ["Синт-Банк", "Синт-о"], ExternalParty),
    "points": _dictionary(
        "points", "Контрольные точки", ["Синт-Точка", "Веха", "Синт-о"], ControlPoint
    ),
    "conditions": _dictionary(
        "conditions",
        process_conditions.SHEET,
        ["Синт-Сезон", "Синт-лето", "Синт-о"],
        ProcessCondition,
    ),
    "stages": _dictionary("stages", "Этапы", [None, "Синт-Этап", "Синт-о"], ProjectStage),
    "risks": Case(
        RISK_URL,
        f"{API}/risk/imports/v3",
        SHEET_TITLES[3],
        _row(
            REGISTRY_HEADER,
            {  # без кода, балла и зоны
                "ID": "R-01",
                "Источник риска": "Синт-Источник",
                "Категория": "Синт-Категория",
                "Риск": "Синт-Риск",
                "ФИН": "ДА",
                "Уровень последствий (1–5)": 4,
                "Вероятность (A–E)": "B",
                "Меры предупреждения (контроль)": "Синт-Мера 1; Синт-Мера 2",
                "Статус": "Открыт",
            },
        ),
        rm.RiskImport,
        "В книге 10 листов, ожидается не меньше 11",
        lambda b: (
            b["report"]["errors"] == []
            and b["report"]["summary"]["risks"] == 1
            and b["report"]["summary"]["zones"]["orange"] == 1
            and b["report"]["flags"]["total"] == 0
        ),
        lambda b: True,  # реестр шаблона всегда пуст — повтор не проверяется
    ),
}


def _process_clean(report: Report) -> bool:
    parts = (report["flows"], report["control_points"], report["conditions"])
    if report["stages"]["warnings"] or report["roles"]["errors"]:
        return False
    return not (report["errors"] or report["warnings"]) and not any(
        p["errors"] or p["warnings"] for p in parts
    )


def _legal(report: Report, added: int) -> bool:
    numbers = {k: v for k, v in report.items() if isinstance(v, int) and k != "management_only"}
    lists = [v for v in report.values() if isinstance(v, list)]
    return numbers == {**dict.fromkeys(numbers, 0), "added": added} and not any(lists)


async def get(
    client: httpx.AsyncClient, url: str, headers: dict[str, str] | None = None
) -> httpx.Response:
    r = await client.get(url, headers=headers or DEV)
    assert r.status_code == 200, r.text
    return r


async def send(
    client: httpx.AsyncClient, url: str, data: bytes, headers: dict[str, str] | None = None
) -> httpx.Response:
    return await client.post(url, files={"file": ("f.xlsx", data, XLSX)}, headers=headers or DEV)


def saved(wb: Workbook) -> bytes:
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def rows(data: bytes, sheet: str) -> list[list[Any]]:
    return [list(r) for r in load_workbook(io.BytesIO(data))[sheet].iter_rows(values_only=True)]


async def add_position(db: AsyncSession, n: int, name: str, contour: str = "developer") -> None:
    """Должность со строкой матрицы n (в сервисе — из seed)."""
    bu = BusinessUnit(contour=contour, name=f"Синт-БЮ {name}")
    db.add(bu)
    await db.flush()
    sub = Subdivision(contour=contour, business_unit_id=bu.id, name="Синт-Подразделение")
    db.add(sub)
    await db.flush()
    db.add(
        Position(
            contour=contour,
            key=f"{DEP}|{BLOCK}|{name}",
            subdivision_id=sub.id,
            department=DEP,
            block=BLOCK,
            name=name,
            calc_type="fixed",
            fm_row_n=n,
        )
    )
    await db.commit()


async def one_row(client: httpx.AsyncClient, db: AsyncSession, kind: str) -> httpx.Response:
    """Пустой шаблон контура с одной дописанной строкой — загрузка."""
    case = CASES[kind]
    wb = load_workbook(io.BytesIO((await get(client, case.template)).content))
    wb[case.sheet].append(case.row)
    if kind == "legal":  # управленческая должность связки — из оргструктуры
        assert (await one_row(client, db, "org")).status_code == 201
    if kind == "fm":  # номер матрицы — у должности контура
        await add_position(db, 1, POS)
    return await send(client, case.upload, saved(wb))


@pytest.mark.parametrize("kind", list(CASES))
async def test_empty_template_plus_one_row(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, kind: str
) -> None:
    await login(client, "admin")
    r = await one_row(client, db, kind)
    assert r.status_code == 201, r.text
    assert CASES[kind].loaded(r.json()), r.text


@pytest.mark.parametrize("kind", [k for k in CASES if k not in ("it-systems", "risks")])
async def test_template_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, kind: str
) -> None:
    """Шаблон заполненного контура, загруженный без правок, ничего не меняет."""
    case = CASES[kind]
    await login(client, "admin")
    assert (await one_row(client, db, kind)).status_code == 201
    first = (await get(client, case.template)).content
    assert len(rows(first, case.sheet)) == 2
    r = await send(client, case.upload, first)
    assert r.status_code == 201, r.text
    assert case.unchanged(r.json()), r.text
    second = (await get(client, case.template)).content
    for sheet in load_workbook(io.BytesIO(first)).sheetnames:
        assert rows(second, sheet) == rows(first, sheet), sheet


@pytest.mark.parametrize("kind", list(CASES))
async def test_missing_work_sheet_is_not_help(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, kind: str
) -> None:
    """Рабочий лист удалён, «Как заполнять» остался: та же ошибка, что у файла без листа."""
    case = CASES[kind]
    await login(client, "admin")
    wb = load_workbook(io.BytesIO((await get(client, case.template)).content))
    del wb[case.sheet]
    assert HELP_SHEET in wb.sheetnames
    r = await send(client, case.upload, saved(wb))
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == case.missing
    count = await db.execute(select(func.count()).select_from(case.model))
    assert count.scalar_one() == 0


def help_rules(data: bytes) -> str:
    column = [r[0] for r in rows(data, HELP_SHEET)]
    return "\n".join(str(v) for v in column[column.index("Правила загрузки") + 1 :])


async def test_legal_link_removed_and_changed_by_help(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Связь скачанного шаблона меняется и снимается так, как сказано в «Как заполнять»:
    «Ключ» очищен. С заполненным ключом понятные столбцы связь не меняют."""
    await login(client, "admin")
    org = Workbook()
    ws = org.worksheets[0]
    ws.title = org_import.SHEET
    ws.append(list(org_import.TEMPLATE_TITLES.values()))
    for block, name in ((BLOCK, POS), ("Синт-Блок 2", "Синт-Прораб")):
        values = {"department": DEP, "position": name, "block": block}
        ws.append(_row(org_import.TEMPLATE_TITLES, values))
    assert (await send(client, CASES["org"].upload, saved(org))).status_code == 201
    case = CASES["legal"]
    fields = list(LINK_TITLES)

    async def upload(match: tuple[str, str], cells: dict[str, Any]) -> tuple[str | None, Report]:
        """Скачанный шаблон с правкой ячеек одной строки -> (связь в БД, отчёт)."""
        data = (await get(client, case.template)).content
        assert "очистите «Ключ»" in help_rules(data)
        wb = load_workbook(io.BytesIO(data))
        assert wb[case.sheet].column_dimensions["A"].hidden
        lines = wb[case.sheet].iter_rows(min_row=2)
        line = next(r for r in lines if r[fields.index(match[0])].value == match[1])
        for field, value in cells.items():
            line[fields.index(field)].value = value
        r = await send(client, case.upload, saved(wb))
        assert r.status_code == 201, r.text
        link = await db.execute(
            select(LegalPosition.management_key).where(
                LegalPosition.contour == "developer", LegalPosition.name == "Синт-Техник"
            )
        )
        return link.scalar_one(), r.json()["report"]

    old, new = f"{DEP}|{BLOCK}|{POS}", f"{DEP}|Синт-Блок 2|Синт-Прораб"
    key, _ = await upload(
        ("management", POS), {"legal_entity": "Синт-Юрлицо", "name": "Синт-Техник"}
    )
    assert key == old
    row = ("name", "Синт-Техник")
    other = {"block": "Синт-Блок 2", "management": "Синт-Прораб"}
    key, report = await upload(row, other)  # ключ главнее понятных столбцов
    assert key == old and len(report["key_mismatch"]) == 1
    key, report = await upload(row, {"management": None})
    assert key == old and report["links_changed"] == 0
    key, report = await upload(row, {"key": None, **other})
    assert key == new and (report["links_changed"], report["key_mismatch"]) == (1, [])
    key, report = await upload(row, {"key": None, "management": None})
    assert key is None and report["links_changed"] == 1


async def test_risk_empty_cells_by_help(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Повторная загрузка книги рисков — как в правилах «Как заполнять»: пустые ячейки очищают
    тексты и связи из файла; прежние оценка, мероприятия, KRI и ручной владелец остаются."""
    await login(client, "admin")
    case = CASES["risks"]

    async def upload(values: dict[str, Any]) -> Report:
        wb = load_workbook(io.BytesIO((await get(client, case.template)).content))
        wb[case.sheet].append(_row(REGISTRY_HEADER, {"ID": "R-01", "Риск": "Синт-Риск", **values}))
        r = await send(client, case.upload, saved(wb))
        assert r.status_code == 201, r.text
        report: Report = r.json()["report"]
        return report

    async def names(model: Any) -> set[str]:
        return set((await db.execute(select(model.name))).scalars())

    grades = {"Уровень последствий (1–5)": 4, "Вероятность (A–E)": "B"}
    measures = "Меры предупреждения (контроль)"
    kri = "Индикаторы раннего предупреждения (KRI)"
    full = {
        "Источник риска": "Синт-Источник",
        "Категория": "Синт-Категория",
        "Сценарий / описание": "Синт-Сценарий",
        "ФИН": "ДА",
        measures: "Синт-Мера 1; Синт-Мера 2",
        "Владелец риска": "Синт-Владелец",
        kri: "Синт-Показатель",
        "Грейд чек-листа / связи": "1.2.3",
        "Статус": "Открыт",
    }
    assert (await upload({**grades, **full}))["errors"] == []
    risk = (await db.execute(select(rm.Risk))).scalar_one()
    risk.owner_position_key, risk.owner_position_origin = "Синт|Синт|Синт", "manual"
    await db.commit()

    # изменённый текст меры и KRI — новая запись рядом со старой
    await upload({**grades, **full, measures: "Синт-Мера 3", kri: "Синт-Показатель 2"})
    assert await names(rm.Action) == {"Синт-Мера 1", "Синт-Мера 2", "Синт-Мера 3"}
    assert await names(rm.Kri) == {"Синт-Показатель", "Синт-Показатель 2"}

    report = await upload({})
    assert len(report["errors"]) == 1  # нет уровня и вероятности
    await db.refresh(risk)
    texts = (risk.scenario, risk.measures_text, risk.kri_text, risk.owner_text, risk.links_text)
    assert texts == (None,) * 5
    assert (risk.source_id, risk.category_id, risk.status_id) == (None, None, None)
    for model in (rm.RiskConsequenceType, rm.RiskProcess):
        assert (await db.execute(select(func.count()).select_from(model))).scalar_one() == 0
    assert (risk.owner_position_key, risk.owner_position_origin) == ("Синт|Синт|Синт", "manual")
    assert len(await names(rm.Action)) == 3 and len(await names(rm.Kri)) == 2
    assessed = (await db.execute(select(rm.RiskAssessment.priority_code))).scalars().all()
    assert list(assessed) == ["B4"]

    # лишнее мероприятие из книги: удалить нельзя, отменить с причиной — можно
    code = (
        await db.execute(select(rm.Action.code).where(rm.Action.name == "Синт-Мера 1"))
    ).scalar_one()
    gone = await client.delete(f"{API}/risk/actions/{code}", headers=DEV)
    assert gone.status_code == 409 and "отмените" in gone.json()["detail"]


async def test_process_bad_rows_by_help(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Карта процессов: строка с ошибкой в номере — процесса в файле нет (удаляется), строка
    без названия — процесс остаётся."""
    await login(client, "admin")
    case = CASES["processes"]

    def lines(*items: tuple[Any, str | None]) -> bytes:
        wb = Workbook()
        ws = wb.worksheets[0]
        ws.title = case.sheet
        ws.append(list(process_import.TITLES.values()))
        for number, name in items:
            ws.append(_row(process_import.TITLES, {"number": number, "name": name}))
        return saved(wb)

    data = lines(("1.10", "Синт-1"), ("1.2", "Синт-2"), ("1.3", "Синт-3"))
    assert (await send(client, case.upload, data)).status_code == 201
    data = lines((1.1, "Синт-1"), ("1.2", None), ("1.3", "Синт-3"))
    r = await send(client, f"{case.upload}?dry_run=true", data)
    assert r.status_code in (200, 201), r.text
    report = r.json()["report"]
    assert [p["number"] for p in report["removed"]] == ["1.10"] and len(report["errors"]) == 2


async def test_fm_template_has_position_numbers(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Матрицы нет — строка на каждый номер должностей контура; загружена — её строки;
    в УК номеров нет — только шапка."""
    await load_seed(db, Path(SEED_DIR))
    numbers = await db.execute(
        select(Position.fm_row_n).where(Position.fm_row_n.is_not(None)).distinct()
    )
    expected = sorted(n for n in numbers.scalars() if n is not None)
    assert expected
    await login(client, "admin")
    r = await get(client, FM_URL)
    name = unquote(r.headers["content-disposition"].split("''")[1])
    assert name == "Шаблон_Функциональная_матрица.xlsx"
    head, *lines = rows(r.content, fm_import.SHEET)
    assert head == list(fm_import.TEMPLATE_TITLES.values())
    col = {f: i for i, f in enumerate(fm_import.TEMPLATE_TITLES)}
    assert [line[col["n"]] for line in lines] == expected
    assert all(line[col["head_position"]] and line[col["driver_text"]] for line in lines)

    # первая загрузка — две строки, вторая — одна из них: действует последняя строка номера
    def matrix(*items: tuple[int, str]) -> bytes:
        wb = Workbook()
        ws = wb.active
        assert ws is not None
        ws.title = fm_import.SHEET
        ws.append(head)
        for n, text in items:
            ws.append(_row(fm_import.TEMPLATE_TITLES, {"n": n, "functions": text}))
        return saved(wb)

    first, second = expected[:2]
    for data in (matrix((first, "Синт-1"), (second, "Синт-2")), matrix((second, "Синт-3"))):
        assert (await send(client, f"{API}/imports/fm", data)).status_code == 201
    lines = rows((await get(client, FM_URL)).content, fm_import.SHEET)[1:]
    assert [(line[col["n"]], line[col["functions"]]) for line in lines] == [
        (first, "Синт-1"),
        (second, "Синт-3"),
    ]

    assert rows((await get(client, FM_URL, MC)).content, fm_import.SHEET) == [head]


async def test_fm_does_not_reach_positions_added_by_org_upload(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Строка матрицы видна только у должности с номером; у добавленной загрузкой оргструктуры
    номера нет, и порядок загрузок этого не меняет — как написано у зоны и в «Как заполнять»."""
    await add_position(db, 1, "Синт-Техник")
    await login(client, "admin")
    assert (await one_row(client, db, "org")).status_code == 201  # добавляет POS
    template = (await get(client, FM_URL)).content
    assert [line[0] for line in rows(template, fm_import.SHEET)[1:]] == [1]
    wb = load_workbook(io.BytesIO(template))
    functions = list(fm_import.TEMPLATE_TITLES).index("functions") + 1
    wb[fm_import.SHEET].cell(row=2, column=functions, value="Синт-функции")
    wb[fm_import.SHEET].append(
        _row(fm_import.TEMPLATE_TITLES, {"n": 2, "head_position": POS, "functions": "Синт-2"})
    )
    r = await send(client, f"{API}/imports/fm", saved(wb))
    assert (r.json()["matched"], r.json()["unmatched"]) == (1, 1)

    async def card(name: str) -> dict[str, Any]:
        key = quote(f"{DEP}|{BLOCK}|{name}", safe="")
        out: dict[str, Any] = (await get(client, f"{API}/positions/{key}")).json()
        return out

    assert (await card("Синт-Техник"))["fm"]["functions"] == "Синт-функции"
    assert (await card(POS))["fm"] is None

    rules = " ".join(str(c) for line in rows(template, HELP_SHEET) for c in line if c)
    assert "добавленных загрузкой оргструктуры, номера нет" in rules


async def test_fm_template_shared_number(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Несколько должностей с одним номером — одна строка, названия перечислены."""
    await add_position(db, 7, "Синт-Инженер")
    await add_position(db, 7, "Синт-Техник")
    await login(client, "admin")
    [line] = rows((await get(client, FM_URL)).content, fm_import.SHEET)[1:]
    values = dict(zip(fm_import.TEMPLATE_TITLES, line, strict=True))
    assert values["n"] == 7 and values["head_position"] == "Синт-Инженер; Синт-Техник"
    assert values["driver_text"] == "Фиксированная численность"


async def test_blank_request_form(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Форма запроса — любой роли; пустая форма разбирается, значений в ней нет; в УК —
    как остальные маршруты расчёта."""
    await login(client, "viewer")
    r = await get(client, REQUEST_URL)
    assert r.headers["content-type"] == DOCX_MIME
    name = unquote(r.headers["content-disposition"].split("''")[1])
    assert name == "Шаблон_Запрос_на_расчёт.docx"
    await login(client, "admin")
    parsed = await client.post(
        f"{API}/requests/parse", files={"file": (name, r.content, DOCX_MIME)}, headers=DEV
    )
    assert parsed.status_code == 200, parsed.text
    assert not [f for f in parsed.json()["recognized"] if f.startswith("P")]
    other = await client.get(REQUEST_URL, headers=MC)
    schema = await client.get(f"{API}/params/schema", headers=MC)
    assert (other.status_code, other.json()["detail"]) == (409, schema.json()["detail"])


@pytest.mark.parametrize("url", [FM_URL, RISK_URL, REQUEST_URL])
async def test_new_templates_no_store_and_log(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    url: str,
) -> None:
    """no-store; в логе — контур, пользователь и вид файла, без значений ячеек."""
    await add_position(db, 1, POS)
    await login(client, "admin")
    caplog.set_level(logging.INFO)
    assert (await get(client, url)).headers["cache-control"] == "no-store"
    messages = {FM_URL: "fm_template", RISK_URL: "risk_template", REQUEST_URL: "request_template"}
    [record] = [r for r in caplog.records if r.getMessage() == messages[url]]
    assert record.__dict__["contour"] == "developer" and record.__dict__["user_id"]
    assert not any("Синт-" in str(r.__dict__) for r in caplog.records)


EXAMPLES_URL = f"{API}/imports/examples"


async def test_new_routes_errors_no_store(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Ошибки шаблонов, матрицы и примеров — тоже no-store; остальные загрузки и запросы
    этим не затронуты."""
    client.cookies.clear()
    seen = [(await client.get(url), 401) for url in (FM_URL, REQUEST_URL, f"{EXAMPLES_URL}/org")]
    await login(client, "viewer")
    seen.append((await client.get(FM_URL, headers=DEV), 403))
    await login(client, "admin")
    seen += [
        (await client.get(REQUEST_URL, headers=MC), 409),
        (await client.get(f"{EXAMPLES_URL}/fm", headers=MC), 404),
        (await client.get(f"{EXAMPLES_URL}/categories", headers=DEV), 422),
        (await send(client, f"{API}/imports/fm", b"not a book"), 400),
    ]
    for r, status in seen:
        assert r.status_code == status, r.text
        assert r.headers.get("cache-control") == "no-store", (r.request.url.path, status)
    for path in ("/imports/org/999999/report", "/requests/999999", "/requests/stats"):
        r = await client.get(f"{API}{path}", headers=DEV)
        assert "cache-control" not in r.headers, path
