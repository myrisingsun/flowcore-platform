"""Учебная форма запроса ЧС-2026-001 (Прил. 2) в DOCX и PDF — генерируется в тестах.

Данные обезличены: вместо ФИО везде «[ФИО]». Параметры совпадают с эталоном case_01.
"""

import io
import random
import tempfile
from datetime import datetime
from functools import cache
from pathlib import Path
from typing import Any

from docx import Document
from docxtpl import Listing
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fpdf import FPDF
from PIL import Image

from app.services.documents import (
    DocBrand,
    fmt_value,
    milestone_rows,
    object_type_line,
    render_docx,
)
from app.services.params import params_schema

FIXTURES = Path(__file__).resolve().parent
FONT = FIXTURES / "OpenSans_400Regular.ttf"
FIO = "[ФИО]"

NUMBER = "ЧС-2026-001"
REQUEST_DATE = "2026-10-15"
DATE_LONG = "«15» октября 2026 г."
INITIATOR_CELL = f"Должность: Руководитель проекта (Проектный офис), ФИО: {FIO}"
INITIATOR = "Руководитель проекта (Проектный офис)"
BASIS_OPTION = "Вхождение (старт реализации) нового объекта в портфель ГК"
REQUISITES = "протокол ИК № [__] от 10.10.2026"
BASIS = f"{BASIS_OPTION}; {REQUISITES}"
OBJECT_NAME = "ЖК апартаментов «Пример», очередь 1"
OBJECT_TYPE = "Очередь"
STAGE = "ИРД и проектирование"
COMPOSITION = "Корпуса 1, 2, 3 (апартаменты), подземный паркинг"
LEGAL_ENTITY = "ООО «СЗ Пример»"
SPECIAL = (
    "Пиковое пересечение фаз: РД и СМР идут параллельно, продажи стартуют через месяц после "
    "РНС — для расчёта численности учитывать одновременно проектирование, СМР и продажи. "
    "Гостиничный оператор не планируется."
)

PARAMS: dict[str, Any] = {
    "P01": 3,
    "P02": 65000,
    "P03": 42000,
    "P04": 38000,
    "P05": 4000,
    "P06": 720,
    "P07": 650,
    "P08": 20,
    "P09": 50,
    "P10": "бизнес",
    "P11": "2027-01-01",
    "P12": 18,
    "P13": 30,
    "P14": 36,
    "P15": 6,
    "P16": 60,
    "P17": 20,
    "P18": 35,
    "P19": 150,
    "P20": 9000,
    "P21": 450,
    "P22": "генподряд",
    "P23": 25,
    "P24": "да",
    "P25": "да",
    "P26": 0,
}

# (веха, первое число месяца плановой даты, примечание)
MILESTONES: list[tuple[str, str, str]] = [
    ("Вход в портфель / начало реализации", "2027-01-01", ""),
    ("Начало проектирования", "2027-01-01", "стадия П"),
    ("Положительное заключение экспертизы", "2027-12-01", ""),
    ("Получение РНС", "2028-02-01", ""),
    ("Начало СМР", "2028-03-01", "параллельно с РД"),
    ("Старт продаж", "2028-04-01", "после РНС"),
    ("Получение РВЭ", "2030-08-01", ""),
    ("Начало передачи лотов собственникам", "2030-09-01", ""),
    ("Завершение передачи лотов", "2031-02-01", ""),
    ("Окончание гарантийного сопровождения", "2036-02-01", ""),
]


def expected_milestones() -> dict[str, dict[str, str]]:
    """Вехи в формате RequestIn.milestones (как их отправляет форма «Новый запрос»)."""
    return {
        str(i): {"name": name, "start": start, "end": "", "phase": note}
        for i, (name, start, note) in enumerate(MILESTONES, 1)
    }


def _month(iso: str) -> str:
    return f"{iso[5:7]}.{iso[:4]}"


def _raw(code: str) -> str:
    """Значение в форме — как печатает documents.fmt_value (пробел-разделитель, дд.мм.гггг)."""
    return fmt_value(PARAMS[code])


GROUPS = {
    "P01": "А. Масштаб объекта",
    "P11": "Б. Сроки реализации (по укрупнённому КСГ)",
    "P17": "В. Интенсивность нагрузки",
    "P24": "Г. Организационно-финансовые условия",
}


# ---------- DOCX по шаблону сервиса ----------


def _tick(doc: Any, option: str) -> None:
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    for run in p.runs:
                        if f"☐ {option}" in run.text:
                            run.text = run.text.replace(f"☐ {option}", f"☒ {option}")


def _fill(doc: Any, label: str, value: str) -> None:
    for table in doc.tables:
        for row in table.rows:
            if row.cells[0].text.startswith(label):
                row.cells[1].text = value


@cache
def template_docx() -> bytes:
    """templates/request_pr2.docx, заполненный тем же путём, что documents.build_request,
    затем отмечены флажки основания и стадии (как заполняет инициатор)."""
    context = {
        "request": {
            "number": NUMBER,
            "date": "15.10.2026",
            "date_long": DATE_LONG,
            "object_name": OBJECT_NAME,
            "initiator": INITIATOR_CELL,
            "basis": REQUISITES,
        },
        "pv": {code: _raw(code) for code in PARAMS},
        "object_type_line": object_type_line(OBJECT_TYPE),
        "milestones": milestone_rows(expected_milestones()),
        "special_conditions": Listing(SPECIAL),
    }
    data = render_docx("request_pr2.docx", context, datetime(2026, 10, 15), DocBrand("Синт", None))
    doc = Document(io.BytesIO(data))
    _tick(doc, BASIS_OPTION)
    _tick(doc, STAGE)
    _fill(doc, "Состав", COMPOSITION)
    _fill(doc, "Юридическое лицо", LEGAL_ENTITY)
    _fill(doc, "Руководитель проекта", FIO)
    signatures = doc.tables[5]
    signatures.rows[1].cells[1].text = FIO
    signatures.rows[2].cells[1].text = FIO
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


# ---------- DOCX «вручную»: объединённые ячейки, свои строки, другой порядок ----------

MANUAL_RAW: dict[str, str] = {
    "P02": "65000",
    "P10": "Бизнес",
    "P11": "01.01.2027 г.",
    "P20": "9 000,0",
    "P22": "ГЕНПОДРЯД",
    "P24": "Да",
    "P25": "ДА",
}


def manual_docx(
    overrides: dict[str, str] | None = None,
    initiator: str = f"ФИО: {FIO}\nДолжность: {INITIATOR}",
) -> bytes:
    raw = {code: _raw(code) for code in PARAMS} | MANUAL_RAW | (overrides or {})
    doc = Document()
    doc.add_paragraph("Запрос на расчёт численности по новому объекту")
    head = doc.add_table(rows=0, cols=3)
    for label, value in (
        ("Регистрационный №", NUMBER),
        ("Дата запроса:", "15.10.2026"),
        ("Инициатор", initiator),
        ("Основание", f"☐ Изменение программы\n☒ {BASIS_OPTION}\nРеквизиты: {REQUISITES}"),
    ):
        cells = head.add_row().cells
        cells[0].text = label
        cells[1].merge(cells[2]).text = value  # значение на две колонки
    doc.add_paragraph("1. СВЕДЕНИЯ ОБ ОБЪЕКТЕ")
    obj = doc.add_table(rows=0, cols=2)
    for label, value in (
        ("Наименование объекта", OBJECT_NAME),
        ("Тип объекта", "очередь"),
        ("Руководитель проекта (РП)", FIO),
    ):
        cells = obj.add_row().cells
        cells[0].text, cells[1].text = label, value
    doc.add_paragraph("2. Базовые параметры объекта")
    table = doc.add_table(rows=1, cols=5)
    for cell, text in zip(
        table.rows[0].cells, ("Код", "Параметр", "Ед.", "Значение", "Комментарий"), strict=True
    ):
        cell.text = text
    codes = list(PARAMS)
    random.Random(6).shuffle(codes)  # noqa: S311 — детерминированный порядок строк
    for i, code in enumerate(codes):
        if i % 7 == 0:  # своя строка-группа на всю ширину
            cells = table.add_row().cells
            cells[0].merge(cells[4]).text = "Группа параметров (добавлена инициатором)"
        if i == 10:
            table.add_row()  # пустая строка
            cells = table.add_row().cells
            cells[0].text, cells[1].text, cells[3].text = "P27", "Своя строка инициатора", "5"
        cells = table.add_row().cells
        cells[0].text = "Р05" if code == "P05" else code  # кириллическая «Р»
        if code in ("P03", "P06"):
            cells[1].merge(cells[2]).text = f"Параметр {code}, шт"  # имя и единица объединены
        else:
            cells[1].text, cells[2].text = f"Параметр {code}", ""
        cells[3].text = raw[code]
    doc.add_paragraph("3. График ключевых вех")
    ms = doc.add_table(rows=1, cols=3)
    for cell, text in zip(ms.rows[0].cells, ("Веха", "Дата", "Примечание"), strict=True):
        cell.text = text
    for name, start, note in MILESTONES:
        cells = ms.add_row().cells
        cells[0].text, cells[1].text, cells[2].text = name, _month(start), note
    ms.add_row()  # пустой хвост таблицы
    doc.add_paragraph("4. Особые условия и требования")
    doc.add_paragraph(SPECIAL)
    doc.add_paragraph("5. СОГЛАСОВАНИЕ И ПРИЁМ ЗАПРОСА")
    sig = doc.add_table(rows=1, cols=2)
    sig.rows[0].cells[0].text, sig.rows[0].cells[1].text = "Инициатор", FIO
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


# ---------- PDF ----------


def _rect(pen: TTGlyphPen, x0: int, y0: int, x1: int, y1: int, outer: bool) -> None:
    """Контур по часовой стрелке (заливка) или против (вырез)."""
    pts = [(x0, y0), (x0, y1), (x1, y1), (x1, y0)]
    if not outer:
        pts = [pts[0], *reversed(pts[1:])]
    pen.moveTo(pts[0])
    for pt in pts[1:]:
        pen.lineTo(pt)
    pen.closePath()


def _box_glyph(kind: str) -> Any:
    pen = TTGlyphPen(None)
    if kind in ("empty", "checked"):
        _rect(pen, 100, -50, 800, 650, outer=True)
        _rect(pen, 160, 10, 740, 590, outer=False)
    if kind == "checked":
        _rect(pen, 300, 150, 600, 450, outer=True)
    if kind == "rub":
        _rect(pen, 150, 0, 250, 700, outer=True)
    return pen.glyph()


def _box_font(path: Path) -> None:
    """Мини-шрифт с ☐/☒/₽: в Open Sans этих глифов нет, а без них fpdf2 их выбрасывает."""
    names = [".notdef", "box", "boxx", "rub"]
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap({0x2610: "box", 0x2612: "boxx", 0x20BD: "rub"})
    fb.setupGlyf(
        {
            ".notdef": _box_glyph("none"),
            "box": _box_glyph("empty"),
            "boxx": _box_glyph("checked"),
            "rub": _box_glyph("rub"),
        }
    )
    fb.setupHorizontalMetrics(dict.fromkeys(names, (900, 0)))
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({"familyName": "Boxes", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.save(str(path))


def _new_pdf(tmp: Path) -> FPDF:
    pdf = FPDF(format="A4")
    pdf.set_margins(10, 10, 10)
    pdf.add_page()
    pdf.add_font("opensans", "", str(FONT))
    _box_font(tmp / "boxes.ttf")  # fpdf2 читает шрифт лениво: каталог живёт до output()
    pdf.add_font("boxes", "", str(tmp / "boxes.ttf"))
    pdf.set_font("opensans", size=9)
    pdf.set_fallback_fonts(["boxes"])
    return pdf


def _para(pdf: FPDF, text: str) -> None:
    pdf.multi_cell(0, 5, text, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(1)


def _table(pdf: FPDF, widths: tuple[int, ...], rows: list[list[str]], borders: bool) -> None:
    with pdf.table(
        col_widths=widths,
        first_row_as_headings=False,
        borders_layout="ALL" if borders else "NONE",
        line_height=5,
        text_align="LEFT",
    ) as table:
        for values in rows:
            row = table.row()
            if len(values) == 1 and len(widths) > 1:
                row.cell(values[0], colspan=len(widths))
            else:
                for v in values:
                    row.cell(v)
    pdf.ln(2)


@cache
def form_pdf(borders: bool = True) -> bytes:
    """PDF с текстовым слоем с раскладкой формы Прил. 2 (таблицы с линиями или без)."""
    with tempfile.TemporaryDirectory() as tmp:
        return _form_pdf(_new_pdf(Path(tmp)), borders)


def _form_pdf(pdf: FPDF, borders: bool) -> bytes:
    for line in (
        "Приложение 2",
        "к Регламенту бизнес-процесса С.3.2 «Управление численностью Застройщика»",
        "ЗАПРОС НА РАСЧЁТ ЧИСЛЕННОСТИ ПО НОВОМУ ОБЪЕКТУ",
        "(проекту / очереди)",
    ):
        _para(pdf, line)
    basis = (
        f"☒ {BASIS_OPTION}\n☐ Изменение Производственной программы ГК\n"
        f"Реквизиты решения (протокол / приказ, №, дата): {REQUISITES}"
    )
    _table(
        pdf,
        (55, 135),
        [
            ["Регистрационный №", NUMBER],
            ["Дата запроса", DATE_LONG],
            ["Кому", "Директору по персоналу Застройщика"],
            ["От кого (Инициатор)", INITIATOR_CELL],
            ["Основание запроса", basis],
        ],
        borders,
    )
    _para(pdf, "1. СВЕДЕНИЯ ОБ ОБЪЕКТЕ")
    stage = "   ".join(
        f"{'☒' if s == STAGE else '☐'} {s}"
        for s in ("Площадка / предпроект", STAGE, "СМР", "Продажи", "Передача")
    )
    _table(
        pdf,
        (55, 135),
        [
            ["Наименование проекта / очереди / объекта", OBJECT_NAME],
            ["Тип", object_type_line(OBJECT_TYPE)],
            ["Состав (перечень объектов, корпусов)", COMPOSITION],
            ["Адрес / местоположение", "г. Пример, ул. Учебная, 1"],
            ["Юридическое лицо (застройщик по РНС)", LEGAL_ENTITY],
            ["Руководитель проекта (РП)", FIO],
            ["Текущая стадия на дату запроса", stage],
        ],
        borders,
    )
    _para(pdf, "2. БАЗОВЫЕ ПАРАМЕТРЫ ОБЪЕКТА (ДРАЙВЕРЫ РАСЧЁТА)")
    _para(
        pdf,
        "Параметры являются входными данными Модели расчёта численности (Приложение 1). "
        "Коды параметров совпадают с кодами листа «Параметры объекта» модели.",
    )
    rows = [["Код", "Параметр", "Ед. изм.", "Значение", "Статус¹", "Источник²"]]
    for p in params_schema()["object_params"]:
        if p["code"] in GROUPS:
            rows.append([GROUPS[p["code"]]])
        status = "Оценка" if p["code"] in ("P21", "P23") else "Утв."
        rows.append([p["code"], p["name"], p["unit"], _raw(p["code"]), status, "ФЭМ"])
    _table(pdf, (12, 80, 22, 26, 20, 30), rows, borders)
    _para(pdf, "¹ Статус: «Утв.» — из утверждённого документа; «Оценка» — предварительное.")
    _para(pdf, "3. УКРУПНЁННЫЙ ГРАФИК КЛЮЧЕВЫХ ВЕХ (ИЗ КСГ ПРОЕКТА)")
    _para(pdf, "Используется для распределения численности по фазам проекта.")
    _table(
        pdf,
        (90, 45, 55),
        [["Веха", "Плановая дата (мес., год)", "Примечание"]]
        + [[n, _month(s), note] for n, s, note in MILESTONES],
        borders,
    )
    _para(pdf, "4. ОСОБЫЕ УСЛОВИЯ И ТРЕБОВАНИЯ")
    _para(
        pdf,
        "Указываются условия, влияющие на трудоёмкость и не отражённые в параметрах раздела 2 "
        "(премиальные сервисы, гостиничный оператор, нестандартные инженерные решения, "
        "требования банка / партнёра и т.п.).",
    )
    _table(pdf, (190,), [[SPECIAL]], borders)
    _para(pdf, "5. СОГЛАСОВАНИЕ И ПРИЁМ ЗАПРОСА")
    _table(
        pdf,
        (80, 50, 30, 30),
        [
            ["Роль", "ФИО", "Подпись", "Дата"],
            ["Инициатор (Проектный офис / Руководитель объекта)", FIO, "", ""],
            ["Операционный директор (согласовано)", FIO, "", ""],
        ],
        borders,
    )
    return bytes(pdf.output())


def scan_pdf() -> bytes:
    """«Скан»: страница-картинка без текстового слоя."""
    pdf = FPDF(format="A4")
    pdf.add_page()
    pdf.image(Image.new("RGB", (200, 280), "white"), x=10, y=10, w=190)
    return bytes(pdf.output())
