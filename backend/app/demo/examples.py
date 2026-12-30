"""Примеры файлов загрузки (спринт 54, ADR-43): вымышленная организация демо-набора (ADR-38).

Файлы одного контура согласованы: загруженные по порядку в пустой контур, они не дают ошибок
и несопоставленных строк. БД не читается, данные контура в примеры не попадают; от контура
зависят только автор и логотип формы запроса. Строятся функциями демо-набора. Номера процессов
ИТ-систем и матрицы у Застройщика здесь свои: в демо-наборе они расставлены условно. Синхронно
(CPU) — через asyncio.to_thread."""

# ruff: noqa: S311 — зерно демо-набора, не криптография

import io
import json
import random
from pathlib import Path
from typing import Any, Literal, cast

from openpyxl import Workbook, load_workbook

from app.core.contours import DEVELOPER
from app.core.errors import AppError
from app.demo import SEED, extras, mc, org, processes
from app.demo.common import neutral_positions
from app.demo.developer import developer_risk_book
from app.demo.requests import REQUESTS_FILE
from app.demo.stages import stage_sheets
from app.services import fm_import, it_systems, legal_import
from app.services.dictionary_import import SPECS
from app.services.documents import DOCX_MIME, DocBrand, request_docx
from app.services.export import XLSX_MIME, _table, _workbook_bytes
from app.services.template_help import HelpKind, add_help_sheet, with_help

ExampleKind = Literal[
    "org",
    "processes",
    "fm",
    "it-systems",
    "legal",
    "artifacts",
    "parties",
    "points",
    "conditions",
    "stages",
    "risks",
    "request",
    "diagram",
]
BPMN_MIME = "application/xml"  # как у файла схемы процесса
BPMN_FILE = Path(__file__).parent / "data" / "process.bpmn"
NO_EXAMPLE = "Для этого контура примера нет"
CALC_ONLY = ("fm", "request")  # только контур с методикой расчёта
OBJECT_TYPE = "Отдельный объект"  # тип из вариантов формы запроса
# график вех запроса: (веха, начало, окончание, код фазы или пусто); сроки — по P11…P16 примера.
# Столбец «Примечание» формы на экране — список «Фаза», поэтому в нём только коды фаз
MILESTONES = (
    ("Вход в портфель", "2027-01-01", "", ""),
    ("ИРД и проектирование", "2027-01-01", "2028-06-01", "F1"),
    ("Получение РНС", "2028-06-01", "", ""),
    ("Строительно-монтажные работы", "2028-07-01", "2030-12-01", "F2"),
    ("Активная фаза продаж", "2028-07-01", "2031-06-01", "F3"),
    ("Получение РВЭ", "2030-12-01", "", ""),
    ("Передача лотов собственникам", "2031-01-01", "2031-06-01", "F4"),
    ("Гарантийное сопровождение", "2031-07-01", "2036-06-01", "F5"),
)
NAMES: dict[ExampleKind, str] = {
    "org": "Пример_Оргструктура.xlsx",
    "processes": "Пример_Карта_процессов.xlsx",
    "fm": "Пример_Функциональная_матрица.xlsx",
    "it-systems": "Пример_ИТ-системы.xlsx",
    "legal": "Пример_Связка_должностей.xlsx",
    "artifacts": "Пример_Документы_и_информация.xlsx",
    "parties": "Пример_Внешние_стороны.xlsx",
    "points": "Пример_Контрольные_точки.xlsx",
    "conditions": "Пример_Условия.xlsx",
    "stages": "Пример_Этапы_и_гейты.xlsx",
    "risks": "Пример_Матрица_рисков.xlsx",
    "request": "Пример_Запрос.docx",
    "diagram": "Пример_Схема_процесса.bpmn",
}
# процессы ИТ-систем Застройщика по смыслу: система -> номера
SYSTEM_PROCESSES = {
    "ERP-система": "3.1.1; 5.2.2; 5.3",
    "CRM продаж": "4.1; 4.1.1; 4.1.2",
    "Электронный документооборот": "1.2; 2.1; 6.2",
    "BIM-платформа": "2.1; 2.1.1; 2.1.2",
    "Портал сотрудников": "6.2; 6.2.1",
    "Система бюджетирования": "5.1; 5.1.1",
}
# строка матрицы («№ п/п») -> процесс, в котором участвует должность без роли в карте процессов
FM_PARTICIPATES = {
    1: "1.1", 3: "1.1", 4: "4.1", 6: "4.1", 7: "1.1", 16: "2.1.1", 18: "2.1.2", 19: "5.1.1",
    21: "3.2.2", 23: "3.2.2", 25: "4.1", 26: "4.1", 27: "4.1.2", 29: "4.3", 30: "4.3",
    34: "4.3.1", 37: "4.3", 39: "4.1.2", 40: "4.1.2", 44: "4.3",
    45: "4.2.1", 46: "4.2", 48: "1.2.1", 49: "6.2", 51: "5.1",
}  # fmt: skip

Rows = list[list[Any]]


def _styled(sheets: dict[str, Rows], kind: HelpKind) -> bytes:
    """Книга в оформлении шаблонов: лист -> строки (первая — шапка) и «Как заполнять»."""
    wb = Workbook()
    wb.remove(wb.worksheets[0])
    for title, (head, *lines) in sheets.items():
        _table(wb.create_sheet(title), [(str(h), None) for h in head], lines)
    if kind == "legal":  # «Ключ» скрыт, как в шаблоне
        wb[legal_import.SHEET].column_dimensions["A"].hidden = True
    add_help_sheet(wb, kind)
    return _workbook_bytes(wb)


def _sheets(data: bytes) -> dict[str, Rows]:
    wb = load_workbook(io.BytesIO(data))
    return {ws.title: [list(r) for r in ws.iter_rows(values_only=True)] for ws in wb.worksheets}


def _org(contour: str) -> bytes:
    if contour == DEVELOPER:
        return org.developer_org_xlsx(random.Random(SEED), neutral_positions())
    return mc.mc_org_xlsx(random.Random(SEED + 1))


def _processes(contour: str) -> bytes:
    if contour == DEVELOPER:
        return processes.developer_processes_xlsx(org.position_labels(neutral_positions()))
    return mc.mc_processes_xlsx()


def _it_systems(contour: str) -> Rows:
    if contour == DEVELOPER:
        systems = [(*s[:-1], SYSTEM_PROCESSES[s[0]]) for s in extras.SYSTEMS]
        return extras.it_rows(systems, {p[0] for p in processes.PROCESSES})
    return extras.it_rows(mc.SYSTEMS, {p[0] for p in mc.PROCESSES})


def _legal(contour: str) -> Rows:
    if contour == DEVELOPER:
        return extras.legal_rows(neutral_positions(), org.ENTITIES)
    staff = [
        {
            "department": department,
            "block": block,
            "position": position,
            "rate": count + ((block, position) == mc.VACANT),
        }
        for department, block, position, count in mc.STAFF
    ]
    return extras.legal_rows(staff, (mc.ENTITY,))


def _fm_texts(_: int, p: dict[str, Any]) -> tuple[str, str, str]:
    """Функции, требования и процессы должности: владелец — как в карте процессов, менеджер и
    методолог — участники; функции — по названиям процессов, требования — по уровню должности.
    Процессы верхнего уровня (номер без точки) матрица не читает."""
    role = (p["position"], p["department"])
    low = [row for row in processes.PROCESSES if "." in row[0]]
    own = [row[0] for row in low if row[2] == role]
    part = [row[0] for row in low if role in row[3:5] and row[0] not in own]
    if not own and not part:
        part = [FM_PARTICIPATES[p["fm_row"]]]
    title = p["position"].lower()
    head = title == "ceo" or "директор" in title or title.startswith("руководитель")
    if head:
        needs = "Высшее профильное образование, опыт руководства от пяти лет"
    elif title.startswith(("главный", "ведущий", "старший")):
        needs = "Высшее профильное образование, опыт работы от трёх лет"
    else:
        needs = "Профильное образование, опыт работы от одного года"
    names = {row[0]: f"«{row[1]}»" for row in low}
    parts = (
        ("Отвечает за результат", "Владеет", own),
        ("Согласует решения" if head else "Выполняет задачи", "Участвует", part),
    )
    return (
        ". ".join(f"{duty}: {', '.join(names[n] for n in ns)}" for duty, _, ns in parts if ns),
        needs,
        "; ".join(f"{word} {', '.join(ns)}" for _, word, ns in parts if ns),
    )


def _artifacts() -> Rows:
    """Документы и информация связей демо-процессов: вид и откуда поступают."""
    names = {p[0]: p[1] for p in processes.PROCESSES}
    rows: Rows = []
    for source, name, *_ in processes.FLOWS:
        origin = (
            f"Передаёт внешняя сторона «{source[1:]}»"
            if source.startswith("@")
            else f"Результат процесса {source} «{names[source]}»"
        )
        rows.append([name, processes.ARTIFACT_KINDS.get(name, "Документ"), origin])
    return rows


def _dictionary(contour: str, kind: str) -> Rows:
    """Лист справочника с шапкой."""
    demo = contour == DEVELOPER
    if kind == "conditions":
        return processes.condition_rows(processes.CONDITIONS if demo else mc.CONDITIONS)
    lines: dict[str, Rows] = {
        "artifacts": _artifacts() if demo else [list(a) for a in mc.ARTIFACTS],
        "parties": [list(p) for p in (processes.PARTIES.items() if demo else mc.PARTIES)],
        "points": [list(p[1:4]) for p in processes.POINTS]
        if demo
        else [list(p) for p in mc.POINTS],
    }
    return [list(SPECS[kind].titles.values()), *lines[kind]]


def _request(brand: DocBrand) -> bytes:
    first = json.loads(REQUESTS_FILE.read_text(encoding="utf-8"))[0]
    milestones = {
        str(i): {"name": name, "start": start, "end": end, "phase": phase}
        for i, (name, start, end, phase) in enumerate(MILESTONES, 1)
    }
    return request_docx({**first, "object_type": OBJECT_TYPE, "milestones": milestones}, brand)


def build(contour: str, kind: ExampleKind, brand: DocBrand) -> tuple[bytes, str, str]:
    """(файл, имя, MIME). Нет примера для контура — AppError(404)."""
    if kind in CALC_ONLY and contour != DEVELOPER:
        raise AppError(404, NO_EXAMPLE)
    name = NAMES[kind]
    if kind == "request":
        return _request(brand), name, DOCX_MIME
    if kind == "diagram":
        return BPMN_FILE.read_bytes(), name, BPMN_MIME
    if kind == "risks":
        book = developer_risk_book() if contour == DEVELOPER else mc.mc_risk_book()
        return with_help(book, kind), name, XLSX_MIME
    sheets: dict[str, Rows]
    if kind == "org":
        sheets = _sheets(_org(contour))
    elif kind == "processes":
        sheets = _sheets(_processes(contour))
    elif kind == "fm":
        positions = org.org_positions(neutral_positions())  # без «[нет в оргструктуре]»
        sheets = {fm_import.SHEET: extras.fm_rows(positions, _fm_texts)}
    elif kind == "it-systems":
        sheets = {it_systems.SHEET: _it_systems(contour)}
    elif kind == "legal":
        sheets = {legal_import.SHEET: _legal(contour)}
    elif kind == "stages":
        sheets = stage_sheets(contour)
    else:
        sheets = {SPECS[kind].sheet: _dictionary(contour, kind)}
    return _styled(sheets, cast(HelpKind, kind)), name, XLSX_MIME
