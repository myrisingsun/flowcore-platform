"""Пакет документов по версии расчёта (FR-15): приказ, запрос, результат, бюджет ФОТ.

Документы не хранятся: генерируются из версии детерминированно. Метки времени файлов —
дата расчёта версии, записи zip — фиксированная дата, поэтому одна версия даёт одинаковые байты.
ФИО в документы не попадают: в calc_results их нет, подписи оставлены пустыми для ручного ввода.
"""

import asyncio
import io
import re
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

import openpyxl
from docx.document import Document as DocxDocument
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.oxml.shape import CT_Inline
from docx.shared import Emu
from docxtpl import DocxTemplate, Listing
from jinja2 import Environment, StrictUndefined
from openpyxl.drawing.image import Image as XlImage
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.db.models import BusinessUnit, CalcVersion, Request
from app.services import branding, export, service_settings
from app.services.calc import get_version, version_results
from app.services.params import params_schema
from app.services.requests import get_request

TEMPLATES_DIR = Path(__file__).resolve().parents[2] / "templates"
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
ZIP_MIME = "application/zip"
ZIP_EPOCH = (1980, 1, 1, 0, 0, 0)

DocKey = Literal["order", "request", "result", "budget"]
BUDGET_SHEET = "Бюджет ФОТ"
BUDGET_FIRST_ROW, BUDGET_LAST_ROW = 8, 67  # строки шаблона Прил. 4, на которые ссылаются формулы
NBSP = " "
_MONTHS = (
    "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split()
)
_ISO_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_ISO_MONTH = re.compile(r"^(\d{4})-(\d{2})(?:-\d{2})?$")


@dataclass(frozen=True)
class DocSpec:
    key: DocKey
    title: str
    appendix: int
    kind: Literal["docx", "xlsx"]


DOCS: tuple[DocSpec, ...] = (
    DocSpec("order", "Приказ об утверждении численности и ФОТ (Прил. 5)", 5, "docx"),
    DocSpec("request", "Запрос на расчёт численности (Прил. 2)", 2, "docx"),
    DocSpec("result", "Результат расчёта по должностям и своды (Прил. 1)", 1, "xlsx"),
    DocSpec("budget", "Бюджет ФОТ по объекту (Прил. 4)", 4, "xlsx"),
)
SPECS: dict[str, DocSpec] = {d.key: d for d in DOCS}


# ---------- допущение: доля на объект ----------


def object_share(business_unit: str, subdivision: str | None) -> Decimal:
    """Доля занятости на объект (1 = 100 %).

    В РБП и формах (Прил. 4/5) доля < 100 % — для должностей общих функций, распределяемых на
    несколько объектов; формулы расчёта и данных для неё в модели нет, поэтому весь прирост
    относится на объект целиком. Единственная точка, где появится правило распределения.
    """
    return Decimal(1)


# ---------- форматирование ----------


def _group(n: int) -> str:
    return f"{n:,}".replace(",", NBSP)


def fmt_fte(x: Decimal) -> str:
    return f"{x:,.2f}".replace(",", NBSP).replace(".", ",")


def fmt_value(v: Any) -> str:
    """Значение параметра для текста документа (русский формат)."""
    if v is None or v == "":
        return ""
    if isinstance(v, bool):
        return "да" if v else "нет"
    if isinstance(v, int):
        return _group(v)
    if isinstance(v, float | Decimal):
        d = Decimal(str(v))
        if d == d.to_integral_value():
            return _group(int(d))
        return f"{d:,.4f}".rstrip("0").replace(",", NBSP).replace(".", ",")
    text = str(v).strip()
    if m := _ISO_DATE.match(text):
        return f"{m[3]}.{m[2]}.{m[1]}"
    return text


def fmt_date(d: date) -> str:
    return d.strftime("%d.%m.%Y")


def fmt_date_long(d: date) -> str:
    return f"«{d.day:02d}» {_MONTHS[d.month - 1]} {d.year} г."


def _month_year(v: Any) -> str:
    text = str(v or "").strip()
    if m := _ISO_MONTH.match(text):
        return f"{m[2]}.{m[1]}"
    return text


_UNITS_M = "ноль один два три четыре пять шесть семь восемь девять".split()
_UNITS_F = "ноль одна две три четыре пять шесть семь восемь девять".split()
_TEENS = (
    "десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать "
    "шестнадцать семнадцать восемнадцать девятнадцать".split()
)
_TENS = "_ _ двадцать тридцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто".split()
_HUNDREDS = "_ сто двести триста четыреста пятьсот шестьсот семьсот восемьсот девятьсот".split()


def _triple(n: int, feminine: bool) -> list[str]:
    units = _UNITS_F if feminine else _UNITS_M
    words = [_HUNDREDS[n // 100]] if n >= 100 else []
    n %= 100
    if 10 <= n < 20:
        words.append(_TEENS[n - 10])
    else:
        if n >= 20:
            words.append(_TENS[n // 10])
        if n % 10:
            words.append(units[n % 10])
    return words


def _plural(n: int, one: str, few: str, many: str) -> str:
    if 10 <= n % 100 < 20 or n % 10 == 0 or n % 10 >= 5:
        return many
    return one if n % 10 == 1 else few


def int_words(n: int) -> str:
    """Число прописью для «штатных единиц» (женский род), до 999 999 999."""
    if n == 0:
        return "ноль"
    sign, n = ("минус ", -n) if n < 0 else ("", n)
    words: list[str] = []
    for div, forms, feminine in (
        (1_000_000, ("миллион", "миллиона", "миллионов"), False),
        (1_000, ("тысяча", "тысячи", "тысяч"), True),
        (1, None, True),
    ):
        part = n // div % 1000
        if part:
            words += _triple(part, feminine)
            if forms:
                words.append(_plural(part, *forms))
    return sign + " ".join(words)


def units_noun(n: int) -> str:
    return _plural(abs(n), "штатная единица", "штатные единицы", "штатных единиц")


# ---------- данные версии ----------


@dataclass
class VersionData:
    req: Request
    version: CalcVersion
    positions: list[dict[str, Any]]
    subdivisions: list[dict[str, Any]]
    business_units: list[str]

    @property
    def stamp(self) -> datetime:
        return self.version.calculated_at.replace(tzinfo=None)


async def load_version_data(session: AsyncSession, contour: str, version_id: int) -> VersionData:
    version = await get_version(session, contour, version_id)
    req = await get_request(session, contour, version.request_id)
    bus = (
        (
            await session.execute(
                select(BusinessUnit.name)
                .where(BusinessUnit.contour == contour)
                .order_by(BusinessUnit.sort, BusinessUnit.id)
            )
        )
        .scalars()
        .all()
    )
    return VersionData(
        req=req,
        version=version,
        positions=await version_results(session, contour, version_id, "position"),
        subdivisions=await version_results(session, contour, version_id, "subdivision"),
        business_units=list(bus),
    )


# ---------- имена файлов ----------

_BAD_NAME_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def _clean(text: str, limit: int = 80) -> str:
    text = re.sub(r"\s+", " ", _BAD_NAME_CHARS.sub("_", text)).strip(" .")
    return text[:limit].strip(" .") or "объект"


def filename(spec: DocSpec, req: Request) -> str:
    """`<Номер запроса>_<Прил. N>_<объект>.<ext>`."""
    return f"{_clean(req.number, 40)}_Прил. {spec.appendix}_{_clean(req.object_name)}.{spec.kind}"


def catalog(d: VersionData) -> list[dict[str, str]]:
    return [
        {"key": s.key, "title": s.title, "filename": filename(s, d.req), "kind": s.kind}
        for s in DOCS
    ]


# ---------- Приложение 1 приказа ----------


def order_rows(d: VersionData) -> list[dict[str, Any]]:
    """Подразделения с приростом штатных единиц (delta_units ≠ 0): строки Приложения 1.

    Итог шт. ед. совпадает с итогом версии; FTE — сумма по показанным строкам (дробный прирост
    FTE без изменения шт. ед. в приказ не выносится)."""
    rows = []
    for r in d.subdivisions:
        if not r["delta_units"]:
            continue
        share = object_share(r["business_unit"], r["subdivision"])
        rows.append(
            {
                "business_unit": r["business_unit"],
                "subdivision": r["subdivision"],
                "units": int(r["delta_units"]),
                "share": share,
                "fte": (Decimal(r["delta_fte"]) * share).quantize(Decimal("0.001")),
            }
        )
    return rows


def order_preview(d: VersionData) -> dict[str, Any]:
    rows = order_rows(d)
    return {
        "number": d.req.number,
        "date": d.req.request_date,
        "object_name": d.req.object_name,
        "initiator": d.req.initiator,
        "rows": rows,
        "totals": {
            "units": sum(r["units"] for r in rows),
            "fte": sum((r["fte"] for r in rows), Decimal(0)).quantize(Decimal("0.001")),
        },
    }


# ---------- оформление: автор и логотип контура ----------

LOGO_EMU_HEIGHT = 480693  # высота логотипа в колонтитуле (как у прежней картинки шаблона)
LOGO_EMU_MAX_WIDTH = 2876666
LOGO_XLSX_HEIGHT = 50  # px
LOGO_XLSX_MAX_WIDTH = 300  # px


@dataclass(frozen=True)
class DocBrand:
    """Автор документа и логотип контура; logo_png None — режим default или hidden."""

    author: str
    logo_png: bytes | None


async def doc_brand(session: AsyncSession, contour: str) -> DocBrand:
    current = await branding.get(session, contour)
    logo = current.image if current is not None and current.mode == branding.CUSTOM else None
    return DocBrand(await service_settings.org_label(session, contour), logo)


def _logo_size(png: bytes, height: int, max_width: int) -> tuple[int, int]:
    """(ширина, высота) по пропорции; шире предела — высота уменьшается."""
    with Image.open(io.BytesIO(png)) as img:
        w, h = img.size
    width = max(1, round(w * height / h))
    if width > max_width:
        return max_width, max(1, round(h * max_width / w))
    return width, height


def _add_logo_to_headers(doc: DocxDocument, png: bytes) -> None:
    """Логотип в начало первого абзаца каждого колонтитула: по одной картинке на часть.

    python-docx отдаёт связанной секции колонтитул предыдущей, поэтому обходим связи документа
    и пропускаем повторы одной части. После docxtpl части колонтитулов — обычные XmlPart без
    add_picture: связь на картинку и w:inline создаём так же, как это делает StoryPart."""
    width, height = _logo_size(png, LOGO_EMU_HEIGHT, LOGO_EMU_MAX_WIDTH)
    seen: set[int] = set()
    for rel in doc.part.rels.values():
        part = rel.target_part if rel.reltype == RT.HEADER else None
        if part is None or id(part) in seen:
            continue
        seen.add(id(part))
        first = part.element.find(f".//{qn('w:p')}")
        if first is None:
            continue
        run = OxmlElement("w:r")
        if first.pPr is not None:  # картинка — в начало абзаца, после его свойств
            first.pPr.addnext(run)
        else:
            first.insert(0, run)
        image_part = part.package.get_or_add_image_part(io.BytesIO(png))
        rid = part.relate_to(image_part, RT.IMAGE)
        ids = [int(v) for v in part.element.xpath("//@id") if v.isdigit()]
        inline = CT_Inline.new_pic_inline(
            max(ids, default=0) + 1, rid, image_part.filename, Emu(width), Emu(height)
        )
        run.add_drawing(inline)


# ---------- docx ----------


_CORE_STAMP = re.compile(r"(<dcterms:(?:created|modified)\b[^>]*>)[^<]*(</dcterms:)")


def stable_zip(data: bytes, stamp: datetime) -> bytes:
    """Перепаковка zip для детерминизма байтов: фиксированные даты записей, метки времени
    docProps/core.xml (openpyxl ставит «сейчас» при сохранении) — дата расчёта версии."""
    iso = stamp.strftime("%Y-%m-%dT%H:%M:%SZ")
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            content = src.read(info)
            if info.filename == "docProps/core.xml":
                content = _CORE_STAMP.sub(
                    lambda m: f"{m[1]}{iso}{m[2]}", content.decode("utf-8")
                ).encode("utf-8")
            zi = zipfile.ZipInfo(info.filename, ZIP_EPOCH)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            dst.writestr(zi, content)
    return out.getvalue()


def render_docx(template: str, context: dict[str, Any], stamp: datetime, brand: DocBrand) -> bytes:
    tpl = DocxTemplate(TEMPLATES_DIR / template)
    tpl.render(
        context, jinja_env=Environment(undefined=StrictUndefined, autoescape=True), autoescape=True
    )
    props = tpl.docx.core_properties
    props.created = props.modified = stamp
    props.author, props.last_modified_by = brand.author, ""
    if brand.logo_png:
        _add_logo_to_headers(tpl.docx, brand.logo_png)
    buf = io.BytesIO()
    tpl.save(buf)
    return stable_zip(buf.getvalue(), stamp)


def _request_ctx(d: VersionData) -> dict[str, Any]:
    r = d.req
    return {
        "number": r.number,
        "date": fmt_date(r.request_date),
        "date_long": fmt_date_long(r.request_date),
        "object_name": r.object_name,
        "initiator": r.initiator,
        "basis": r.basis or "",
    }


def _request_form(
    request: dict[str, Any],
    params: dict[str, Any],
    object_type: str | None,
    milestones: list[dict[str, str]],
    special_conditions: str | None,
) -> dict[str, Any]:
    """Контекст формы запроса request_pr2.docx; request — поля _request_ctx."""
    return {
        "request": request,
        "pv": {
            p["code"]: fmt_value(params.get(p["code"])) for p in params_schema()["object_params"]
        },
        "object_type_line": object_type_line(object_type),
        "milestones": milestones,
        "special_conditions": Listing(special_conditions or ""),
    }


def build_order(d: VersionData, brand: DocBrand) -> bytes:
    rows = order_rows(d)
    units = sum(r["units"] for r in rows)
    fte = sum((r["fte"] for r in rows), Decimal(0))
    context = {
        "request": _request_ctx(d),
        "version": {"no": d.version.version_no},
        "rows": [
            {
                "no": i,
                "business_unit": r["business_unit"],
                "subdivision": r["subdivision"] or "",
                "units": _group(r["units"]),
                "share_pct": fmt_value(r["share"] * 100),
                "fte": fmt_fte(r["fte"]),
            }
            for i, r in enumerate(rows, 1)
        ],
        "totals": {"units": _group(units), "fte": fmt_fte(fte)},
        "units_words": int_words(units),
        "units_noun": units_noun(units),
        "bu_rows": [{"no": i, "name": n} for i, n in enumerate(d.business_units, 1)],
    }
    return render_docx("order_pr5.docx", context, d.stamp, brand)


_OBJECT_TYPES = ("Проект", "Очередь", "Отдельный объект")


def object_type_line(object_type: str | None) -> str:
    given = (object_type or "").strip()
    chosen = next((t for t in _OBJECT_TYPES if t.lower() == given.lower()), None)
    line = "   ".join(f"{'☒' if t == chosen else '☐'} {t}" for t in _OBJECT_TYPES)
    return line + (f"   (тип в запросе: {given})" if given and not chosen else "")


def milestone_rows(milestones: dict[str, Any]) -> list[dict[str, str]]:
    def order(kv: tuple[str, Any]) -> tuple[int, int]:
        return (0, int(kv[0])) if kv[0].isdigit() else (1, 0)

    rows = []
    for key, m in sorted((milestones or {}).items(), key=order):
        item = m if isinstance(m, dict) else {"start": m}
        start, end = _month_year(item.get("start")), _month_year(item.get("end"))
        rows.append(
            {
                "name": str(item.get("name") or key),
                "period": f"{start} – {end}" if start and end else start or end,
                "note": str(item.get("phase") or ""),
            }
        )
    return rows


def build_request(d: VersionData, brand: DocBrand) -> bytes:
    context = _request_form(
        _request_ctx(d),
        d.version.snapshot["object"],  # значения, по которым посчитана версия
        d.req.object_type,
        milestone_rows(d.req.milestones),
        d.req.special_conditions,
    )
    return render_docx("request_pr2.docx", context, d.stamp, brand)


REQUEST_TEMPLATE_NAME = "Шаблон_Запрос_на_расчёт.docx"
_INITIATOR = "Должность: "  # разбор формы берёт должность только после этой подписи
_BLANK_MILESTONES = 5  # пустых строк графика вех в незаполненной форме


def request_docx(data: dict[str, Any], brand: DocBrand) -> bytes:
    """Форма запроса (Прил. 2), заполненная по полям тела POST /requests, — без записи
    в БД и номера. Дата — date или ISO-строка."""
    raw = data["request_date"]
    day = raw if isinstance(raw, date) else date.fromisoformat(raw)
    request = {
        "number": "",
        "date": fmt_date(day),
        "date_long": fmt_date_long(day),
        "object_name": data["object_name"],
        "initiator": f"{_INITIATOR}{data['initiator']}",
        "basis": data.get("basis") or "",
    }
    context = _request_form(
        request,
        data["params"],
        data.get("object_type"),
        milestone_rows(data.get("milestones") or {}),
        data.get("special_conditions"),
    )
    return render_docx("request_pr2.docx", context, datetime.combine(day, time()), brand)


def blank_request(brand: DocBrand) -> bytes:
    """Незаполненная форма запроса: без значений, с пустыми строками графика вех."""
    request = dict.fromkeys(("number", "date", "date_long", "object_name", "basis"), "")
    empty = {"name": "", "period": "", "note": ""}
    context = _request_form(
        {**request, "initiator": _INITIATOR}, {}, None, [empty] * _BLANK_MILESTONES, None
    )
    stamp = datetime.combine(today_local(), time())
    return render_docx("request_pr2.docx", context, stamp, brand)


# ---------- xlsx ----------


def _budget_lines(d: VersionData) -> list[tuple[str, str, str, int]]:
    """(БЮ, подразделение, должность, шт. ед.): должности с приростом; если не помещаются
    в 60 строк шаблона — по подразделениям."""
    lines = [
        (r["business_unit"], r["subdivision"], r["position"], int(r["delta_units"]))
        for r in d.positions
        if r["delta_units"]
    ]
    capacity = BUDGET_LAST_ROW - BUDGET_FIRST_ROW + 1
    if len(lines) > capacity:
        lines = [
            (r["business_unit"], r["subdivision"], "Все должности подразделения", r["delta_units"])
            for r in d.subdivisions
            if r["delta_units"]
        ]
    if len(lines) > capacity:
        raise AppError(
            422,
            f"Прирост по {len(lines)} подразделениям не помещается в шаблон Прил. 4 "
            f"({capacity} строк).",
        )
    return lines


def _template_bu(name: str, allowed: list[str]) -> str:
    """Название БЮ как в справочнике шаблона (SUMIF «Свода по БЮ» сравнивает точно)."""
    if name in allowed:
        return name
    return next((a for a in allowed if a.startswith(f"{name} (")), name)


def build_budget(d: VersionData, brand: DocBrand) -> bytes:
    wb = openpyxl.load_workbook(TEMPLATES_DIR / "budget_pr4.xlsx")  # не read_only: формулы целы
    ws = wb[BUDGET_SHEET]
    allowed = [
        str(v)
        for (v,) in wb["Параметры"].iter_rows(min_row=23, max_row=29, max_col=1, values_only=True)
        if v
    ]
    for i, (bu, sub, position, units) in enumerate(_budget_lines(d)):
        row = BUDGET_FIRST_ROW + i
        export.write_text(ws.cell(row, 2), _template_bu(bu, allowed))  # B: бизнес-юнит
        export.write_text(ws.cell(row, 3), sub)  # C: подразделение
        export.write_text(ws.cell(row, 4), position)  # D: должность
        ws.cell(row, 7).value = units  # G: численность, шт. ед.
        ws.cell(row, 8).value = float(object_share(bu, sub))  # H: доля на объект (формат 0 %)
    params = wb["Параметры"]
    export.write_text(params["B8"], d.req.object_name)
    export.write_text(params["B9"], d.req.number)
    export.write_text(params["B10"], f"v{d.version.version_no}")
    start = str(d.version.snapshot["object"].get("P11") or "")
    if m := _ISO_DATE.match(start):
        params["B11"].value = date(int(m[1]), int(m[2]), int(m[3]))
        params["B11"].number_format = "DD.MM.YYYY"
    wb.properties.creator, wb.properties.lastModifiedBy = brand.author, None
    if brand.logo_png:
        width, height = _logo_size(brand.logo_png, LOGO_XLSX_HEIGHT, LOGO_XLSX_MAX_WIDTH)
        for sheet in wb:
            logo = XlImage(io.BytesIO(brand.logo_png))
            logo.width, logo.height = width, height
            sheet.add_image(logo, "A1")
    wb.properties.created = wb.properties.modified = d.stamp
    wb.calculation.fullCalcOnLoad = True  # значений формул в файле нет — Excel пересчитает
    buf = io.BytesIO()
    wb.save(buf)
    return stable_zip(buf.getvalue(), d.stamp)


# ---------- сборка ----------


async def build_document(
    session: AsyncSession, d: VersionData, key: DocKey, brand: DocBrand | None = None
) -> tuple[bytes, str]:
    brand = brand or await doc_brand(session, d.version.contour)
    if key == "result":
        data, _ = await export.version_workbook(session, d.version.contour, d.version.id)
        data = await asyncio.to_thread(stable_zip, data, d.stamp)
    else:
        builder = {"order": build_order, "request": build_request, "budget": build_budget}[key]
        data = await asyncio.to_thread(builder, d, brand)
    return data, filename(SPECS[key], d.req)


def parse_keys(raw: str | None) -> list[DocKey]:
    """`order,request` -> ключи в каноническом порядке; неизвестный ключ — 422."""
    if raw is None:
        return [d.key for d in DOCS]
    wanted = [k.strip() for k in raw.split(",") if k.strip()]
    unknown = [k for k in wanted if k not in SPECS]
    if unknown or not wanted:
        detail = (
            "Неизвестный документ: " + ", ".join(unknown)
            if unknown
            else "Не выбран ни один документ"
        )
        raise AppError(
            422,
            detail,
            extra={"errors": [{"field": "docs", "message": "Допустимо: " + ", ".join(SPECS)}]},
        )
    return [d.key for d in DOCS if d.key in wanted]


async def build_zip(session: AsyncSession, d: VersionData, keys: list[DocKey]) -> tuple[bytes, str]:
    brand = await doc_brand(session, d.version.contour)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        for key in keys:
            data, name = await build_document(session, d, key, brand)
            zi = zipfile.ZipInfo(name, ZIP_EPOCH)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            zf.writestr(zi, data)
    return out.getvalue(), f"{_clean(d.req.number, 40)}_Документы_{_clean(d.req.object_name)}.zip"
