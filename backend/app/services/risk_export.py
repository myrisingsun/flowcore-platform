"""Выгрузки модуля рисков (спринт 18, FR-E-01…04, 06, 08).

Книга «v3+»: листы 0–10 в структуре книги v3 — те же колонки, порядок и ID (выгрузку читают
parse_book и импорт S15) — и листы 11 «Мероприятия», 12 «Увязка», 13 «История оценок».
Приоритет, балл, зона реестра (N/O/P), зона реестра комитета (H), сводка листа 4 и итоги
листа 7 — живые формулы, как в исходнике; списки (уровень, вероятность, статус); условное
форматирование зон; стиль исходника (FR-E-02). Меры и KRI — через «; ».

ПДн: тексты пользователя пишутся с защитой от formula injection (write_text); владелец,
контроль, надзор, ответственные, адресаты — без скобок (strip_notes) и с маскированием ФИО
(mask_person_names); свободные тексты реестра комитета и обоснования оценок — с маскированием
ФИО; колонка «Управляющий» листа 7 и автор оценки не выгружаются. В журнале и
risk.exports.filters текст фильтра владельца не хранится.

Маркер выгрузки — свойства документа (id выгрузки, контур, время, HMAC от них на SECRET_KEY):
по нему обратная загрузка находит выгрузку в risk.exports и её baseline (значения листов 3 и 11
на момент выгрузки)."""

import hashlib
import hmac
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Any, cast
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.cell import Cell
from openpyxl.formatting.rule import FormulaRule
from openpyxl.packaging.custom import StringProperty
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.styles.cell_style import StyleArray
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import now_local, today_local
from app.core.config import get_settings
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import Position, Process, User
from app.domain.reference import clean
from app.domain.risk import (
    code_number,
    mask_person_names,
    split_semicolon,
    strip_notes,
)
from app.domain.risk.actions import STATUS_LABELS, fmt_date, is_overdue
from app.domain.risk.analytics import compare_change as compare_change  # реэкспорт (S18)
from app.domain.risk.analytics import snapshot_diff
from app.services import risk_linking, risk_matrix, service_settings
from app.services.documents import doc_brand, render_docx
from app.services.export import (
    _DANGEROUS,
    _ILLEGAL,
    DATE_FMT,
    DATETIME_FMT,
    _new_workbook,
    _table,
    _workbook_bytes,
    write_text,
)
from app.services.risk_committee import _snapshot
from app.services.risk_common import Journal, active_methodology
from app.services.risk_methodology import _HEADS, _ZONE_FILL, Loaded, _sheets, get_version, load
from app.services.xlsx_writer import LightCell, add_rows, bind, bind_text, excel_number

log = get_logger(__name__)

SHEET_TITLES = (
    "0. Читать первым",
    "1. Карта определения",
    "2. Приоритет и стратегия",
    "3. Реестр рисков",
    "4. Сводка",
    "5. Грейды — источники",
    "6. Объектовый чек-лист",
    "7. KRI по объектам",
    "8. Реестр комитета",
    "9. План разработки",
    "10. Вопросы",
    "11. Мероприятия",
    "12. Увязка",
    "13. История оценок",
)
REGISTRY, SUMMARY, STRATEGY = SHEET_TITLES[3], SHEET_TITLES[4], SHEET_TITLES[2]
ACTIONS_SHEET = SHEET_TITLES[11]
# маркер выгрузки — пользовательские свойства документа
MARKER_ID, MARKER_CONTOUR, MARKER_AT, MARKER_SIG = (
    "hc_risk_export_id",
    "hc_risk_contour",
    "hc_risk_exported_at",
    "hc_risk_signature",
)
# файлы, выгруженные до спринта 47, несли другой префикс: читается единственный префикс,
# у которого есть все четыре свойства (если новых в файле нет)
MARKER_PROP = re.compile(r"^([a-z]{2,16})_risk_(export_id|contour|exported_at|signature)$")
MARKER_KEYS = ("export_id", "contour", "exported_at", "signature")
REGISTRY_HEADER = (
    "ID",
    "Источник риска",
    "Категория",
    "Риск",
    "Сценарий / описание",
    "Нормативная база / практика",
    # G–K — коды типов последствий версии
    "Уровень последствий (1–5)",
    "Вероятность (A–E)",
    "Приоритет",
    "Балл",
    "Зона / стратегия",
    "Меры предупреждения (контроли)",
    "Владелец риска",
    "Внутренний контроль",
    "Внешний надзор / контрагент",
    "Индикаторы раннего предупреждения (KRI)",
    "Грейд чек-листа / связь с процессами",
    "Происхождение записи",
    "Статус",
)
ACTION_HEADER = (
    "Код",
    "Мероприятие",
    "Тип",
    "Происхождение",
    "Статус",
    "Риски",
    "Ответственный",
    "Приоритет",
    "Назначение",
    # S20: исполнение (загружаются обратно только название, статус и ответственный)
    "Ответственный (должность)",
    "Срок план",
    "Срок факт",
    "Переносов",
    "Просрочено",
    "Бюджет, ₽",
)
A_CODE, A_NAME, A_STATUS, A_RISKS, A_RESPONSIBLE = 0, 1, 4, 5, 6  # колонки листа 11
ACTION_STATUS_LABELS = dict(STATUS_LABELS)  # статусы мероприятий (S20: и «Подтверждено»)
ACTION_ORIGIN_LABELS = {
    "registry_q": "Колонка Q реестра",
    "committee": "Решение комитета",
    "dev_plan": "План разработки",
    "manual": "Ручной ввод",
}
CHANNEL_LABELS = {"ui": "Интерфейс", "file": "Файл", "recalc": "Пересчёт"}
TEXT_FIELDS = (
    "source",
    "category",
    "name",
    "scenario",
    "legal_basis",
    "owner",
    "control",
    "oversight",
    "links",
    "origin",
    "status",
)
LIST_FIELDS = ("measures", "kri")
ASSESSMENT_FIELDS = ("level", "probability", "consequences")
NO_FILTER = "без фильтра"
NO_CATEGORY, NO_SOURCE = "Без категории", "Без источника"
TEXT_FILTERS = ("owner", "q")  # свободный текст фильтра: в журнал и filters — без значения
SET = "<задан>"
_CRITERION_MAX = 255  # длина строкового литерала формулы Excel

_HEAD_FILL = PatternFill("solid", start_color="7AB648", end_color="7AB648")
_HEAD_FONT = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
_TITLE_FONT = Font(name="Calibri", size=12, bold=True)
_FONT = Font(name="Calibri", size=10)
_ALT_FILL = PatternFill("solid", start_color="E8F5D9", end_color="E8F5D9")
_INPUT_FILL = PatternFill("solid", start_color="FFF2CC", end_color="FFF2CC")
_WRAP = Alignment(wrap_text=True, vertical="center")
_HEAD_ALIGN = Alignment(wrap_text=True, vertical="center", horizontal="center")
# ширины колонок исходника по листам
_WIDTHS: dict[int, dict[str, float]] = {
    0: {"A": 18, "B": 120},
    1: {"A": 24, "B": 32, "C": 32, "D": 32, "E": 32, "F": 32},
    2: {"A": 40, "B": 44, "C": 60, "D": 24, "E": 16, "F": 16},
    3: {"A": 7, "B": 16, "C": 17, "D": 26, "E": 40, "F": 34, "G": 6, "H": 6, "I": 6, "J": 6,
        "K": 6, "L": 10, "M": 10, "N": 9, "O": 7, "P": 22, "Q": 46, "R": 26, "S": 26, "T": 18,
        "U": 30, "V": 22, "W": 22, "X": 10},
    4: {"A": 46, "B": 14, "C": 14, "D": 12, "E": 16, "F": 14},
    5: {"A": 18, "B": 40, "C": 7, "D": 30, "E": 34, "F": 44, "G": 26},
    6: {"A": 5, "B": 7, "C": 16, "D": 14, "E": 30, "F": 30, "G": 13, "H": 25, "I": 40, "J": 16},
    7: {"A": 34, "B": 16, "C": 16, "D": 12, "E": 12, "F": 12, "G": 12, "H": 12},
    8: {"A": 9, "B": 10, "C": 12, "D": 20, "E": 20, "F": 20, "G": 20, "H": 20, "I": 20, "J": 20,
        "K": 20, "L": 20, "M": 11},
    9: {"A": 5, "B": 34, "C": 34, "D": 22, "E": 34, "F": 12},
    10: {"A": 5, "B": 40, "C": 44, "D": 30},
    11: {"A": 10, "B": 50, "C": 26, "D": 20, "E": 16, "F": 16, "G": 30, "H": 14, "I": 30},
    12: {"A": 8, "B": 36, "C": 26, "D": 30, "E": 26, "F": 30, "G": 30, "H": 20, "I": 30,
         "J": 16, "K": 16, "L": 16, "M": 34},
    13: {"A": 8, "B": 17, "C": 9, "D": 11, "E": 10, "F": 7, "G": 24, "H": 12, "I": 12, "J": 18,
         "K": 50},
}  # fmt: skip


class Formula(str):
    """Формула ячейки: пишется как есть (тексты пользователя — только через write_text)."""


def norm(value: Any) -> str | None:
    """Текст ячейки так, как его читает parse_book: trim, неразрывные пробелы; пусто — None."""
    return clean(value) or None


def person(value: str | None) -> str | None:
    """Текст владельца/контроля/надзора/ответственного/адресата: ФИО (в том числе вне скобок)
    и скобки «(…)», «[…]» убираются. Маскирование — до strip_notes: она срезает точку в конце
    («Тестов Т.Т.» -> «Тестов Т.Т»), и шаблон ФИО перестал бы совпадать."""
    return norm(strip_notes(mask_person_names(value)))


def masked(value: str | None) -> str | None:
    """Свободный текст с маскированием ФИО (скобки сохраняются)."""
    return norm(mask_person_names(value)) if value else None


def read_marker(props: dict[str, str]) -> dict[str, str]:
    """Маркер выгрузки из свойств книги: префикс hc_risk_*, иначе — единственный другой
    префикс с полным набором из четырёх свойств; нет такого — пустые значения."""
    found: dict[str, set[str]] = {}
    for name in props:
        m = MARKER_PROP.match(name)
        if m:
            found.setdefault(m[1], set()).add(m[2])
    full = [pre for pre, keys in found.items() if keys == set(MARKER_KEYS)]
    prefix = "hc" if "hc" in full else full[0] if len(full) == 1 else None
    names = (MARKER_ID, MARKER_CONTOUR, MARKER_AT, MARKER_SIG)
    return {
        name: props.get(f"{prefix}_risk_{key}", "") if prefix else ""
        for name, key in zip(names, MARKER_KEYS, strict=True)
    }


def marker_signature(export_id: int | str, contour: str, created_at: str) -> str:
    """HMAC-SHA256 маркера выгрузки на SECRET_KEY: id|contour|created_at."""
    key = get_settings().SECRET_KEY.encode()
    msg = f"{export_id}|{contour}|{created_at}".encode()
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def to_local(value: datetime) -> datetime:
    """Excel не хранит часовой пояс: время — по поясу сервиса (TIMEZONE), без tzinfo."""
    if not value.tzinfo:
        return value
    return value.astimezone(ZoneInfo(get_settings().TIMEZONE)).replace(tzinfo=None)


def _escape(text: str) -> str:
    """Строка внутри формулы: кавычки удваиваются (не выйти из строкового литерала)."""
    return text.replace('"', '""')


# ---------- параметры ----------


@dataclass
class ExportParams:
    """FR-E-03: текущее состояние или снимок, версия методологии, фильтр (юрлицо, зона,
    владелец — текст или должность)."""

    snapshot_id: int | None = None
    version_id: int | None = None
    legal_entity_id: list[int] = field(default_factory=list)
    zone: list[str] = field(default_factory=list)
    owner: str | None = None
    owner_position_key: list[str] = field(default_factory=list)

    @property
    def filtered(self) -> bool:
        return bool(self.legal_entity_id or self.zone or self.owner or self.owner_position_key)

    def registry_filters(self) -> dict[str, Any]:
        return {
            "legal_entity_id": self.legal_entity_id,
            "zone": self.zone,
            "owner": self.owner,
            "owner_position_key": self.owner_position_key,
        }

    def as_dict(self) -> dict[str, Any]:
        """Параметры для risk.exports.filters: текст владельца не хранится (owner — задан ли)."""
        return {"snapshot_id": self.snapshot_id, "version_id": self.version_id,
                **self.registry_filters(), "owner": bool(self.owner)}  # fmt: skip


def describe(params: dict[str, Any]) -> str:
    """Фильтры для журнала: свободный текст (владелец, поиск) — только «<задан>»."""
    parts = [
        f"{k}={SET if k in TEXT_FILTERS else v}"
        for k, v in params.items()
        if v not in (None, [], "")
    ]
    return ", ".join(parts) or NO_FILTER


# ---------- значения листа 3 ----------


def risk_values(row: dict[str, Any]) -> dict[str, Any]:
    """Строка реестра (risk_matrix._row) -> значения листа 3 в форме разбора книги."""
    cur = row.get("current") or {}
    return {
        "source": norm((row["source"] or {}).get("name")),
        "category": norm((row["category"] or {}).get("name")),
        "name": norm(row["name"]),
        "scenario": norm(row["scenario"]),
        "legal_basis": norm(row["legal_basis"]),
        "consequences": sorted(row["consequence_codes"]),
        "level": cur.get("level"),
        "probability": cur.get("probability_code"),
        "measures": split_semicolon(row["measures_text"]),
        "owner": person(row["owner_text"]),
        "control": person(row["control_text"]),
        "oversight": person(row["oversight_text"]),
        "kri": split_semicolon(row["kri_text"]),
        "links": norm(row["links_text"]),
        "origin": norm((row["origin"] or {}).get("name")),
        "status": norm((row["status"] or {}).get("name")),
    }


# ---------- данные книги ----------


@dataclass
class _Book:
    contour: str
    method: Loaded
    note: str
    risks: list[dict[str, Any]]  # code, risk_id, values
    statuses: list[str]
    sources: list[str]
    categories: list[str]
    checklist: list[list[Any]] = field(default_factory=list)
    grades_note: str = ""
    entities: list[tuple[str, Decimal]] = field(default_factory=list)
    groups: list[str] = field(default_factory=list)
    records: list[list[Any]] = field(default_factory=list)
    plan: list[list[Any]] = field(default_factory=list)
    questions: list[list[Any]] = field(default_factory=list)
    actions: list[dict[str, Any]] = field(default_factory=list)
    links: list[list[Any]] = field(default_factory=list)
    history: list[list[Any]] = field(default_factory=list)


async def _names[T: rm._Dictionary](
    session: AsyncSession, model: type[T], contour: str
) -> list[str]:
    rows = await session.execute(
        select(model.name).where(model.contour == contour).order_by(model.sort, model.id)
    )
    return list(rows.scalars())


async def _version(
    session: AsyncSession, contour: str, params: ExportParams, snap: rm.Snapshot | None
) -> Loaded:
    if params.version_id is not None:
        return await load(session, await get_version(session, contour, params.version_id))
    if snap is not None:
        return await load(session, await get_version(session, contour, snap.version_id))
    return await active_methodology(session, contour)


def _snap_match(item: dict[str, Any], p: ExportParams, entity_names: dict[int, str]) -> bool:
    """Фильтр строки снимка — те же правила, что у реестра (risk_matrix._matches)."""
    if p.zone and item.get("zone_code") not in p.zone:
        return False
    if p.legal_entity_id:
        own = item.get("legal_entities") or []
        wanted = {entity_names.get(i) for i in p.legal_entity_id}
        if own and not set(own) & wanted:
            return False
    if p.owner and p.owner.lower() not in (item.get("owner_text") or "").lower():
        return False
    return not (p.owner_position_key and item.get("owner_position_key") not in p.owner_position_key)


async def _snapshot_rows(
    session: AsyncSession, contour: str, snap: rm.Snapshot, p: ExportParams
) -> list[dict[str, Any]]:
    """Снимок: состав рисков, оценка, справочники, владелец и контроль — из снимка; тексты,
    которых в снимке нет (сценарий, база, меры, надзор, KRI, связи), — текущие."""
    entity_names = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()
    )
    risks = {
        r.code: r
        for r in (
            await session.execute(select(rm.Risk).where(rm.Risk.contour == contour))
        ).scalars()
    }
    out = []
    for item in snap.payload.get("risks", []):
        if not _snap_match(item, p, entity_names):
            continue
        risk = risks.get(item["code"])
        out.append(
            {
                "code": item["code"],
                "risk_id": risk.id if risk else None,
                "values": {
                    "source": norm(item.get("source")),
                    "category": norm(item.get("category")),
                    "name": norm(item.get("name")),
                    "scenario": norm(risk.scenario) if risk else None,
                    "legal_basis": norm(risk.legal_basis) if risk else None,
                    "consequences": sorted(item.get("consequence_codes") or []),
                    "level": item.get("level"),
                    "probability": item.get("probability_code"),
                    "measures": split_semicolon(risk.measures_text) if risk else [],
                    "owner": person(item.get("owner_text")),
                    "control": person(item.get("control_text")),
                    "oversight": person(risk.oversight_text) if risk else None,
                    "kri": split_semicolon(risk.kri_text) if risk else [],
                    "links": norm(risk.links_text) if risk else None,
                    "origin": norm(item.get("origin")),
                    "status": norm(item.get("status")),
                },
            }
        )
    out.sort(key=lambda r: code_number(r["code"]))
    return out


async def _load(session: AsyncSession, contour: str, p: ExportParams) -> tuple[_Book, Any]:
    snap = await _snapshot(session, contour, p.snapshot_id) if p.snapshot_id else None
    method = await _version(session, contour, p, snap)
    if snap is None:
        rows = (await risk_matrix.list_risks(session, contour, p.registry_filters()))["items"]
        risks = [{"code": r["code"], "risk_id": r["id"], "values": risk_values(r)} for r in rows]
        note = "текущее состояние"
    else:
        risks = await _snapshot_rows(session, contour, snap, p)
        note = f"снимок от {snap.snapshot_date:%d.%m.%Y}"
    book = _Book(
        contour=contour,
        method=method,
        note=note,
        risks=risks,
        statuses=await _names(session, rm.RiskStatus, contour),
        sources=await _names(session, rm.Source, contour),
        categories=await _names(session, rm.Category, contour),
    )
    ids = {r["risk_id"] for r in risks if r["risk_id"] is not None}
    codes = {r["code"] for r in risks}
    await _checklist(session, book)
    await _objects(session, book)
    await _records(session, book, codes if p.filtered else None)
    action_links = await _risk_codes_by(session, contour, rm.ActionRisk, "action_id")
    await _plan(session, book, action_links)
    await _questions(session, book)
    await _actions(session, book, codes if p.filtered else None, action_links)
    await _links(session, book, ids)
    await _history(session, book, ids, snap)
    return book, snap


async def _risk_codes_by(
    session: AsyncSession, contour: str, model: Any, left: str
) -> dict[int, list[str]]:
    """Связи «объект -> коды рисков» таблицы n:m (по порядку кодов)."""
    lcol = getattr(model, left)
    rows = await session.execute(
        select(lcol, rm.Risk.code)
        .join(rm.Risk, rm.Risk.id == model.risk_id)
        .where(model.contour == contour, rm.Risk.deleted_at.is_(None))
    )
    out: dict[int, list[str]] = defaultdict(list)
    numbers: dict[str, int] = {}  # code_number — один раз на код
    for obj_id, code in rows.all():
        out[obj_id].append(code)
        if code not in numbers:
            numbers[code] = code_number(code)
    return {k: sorted(v, key=numbers.__getitem__) for k, v in out.items()}


async def _checklist(session: AsyncSession, b: _Book) -> None:
    c = b.contour
    areas = dict(
        (
            await session.execute(
                select(rm.ChecklistArea.id, rm.ChecklistArea.name).where(
                    rm.ChecklistArea.contour == c
                )
            )
        ).all()
    )
    cats = dict(
        (
            await session.execute(
                select(rm.ChecklistCategory.id, rm.ChecklistCategory.name).where(
                    rm.ChecklistCategory.contour == c
                )
            )
        ).all()
    )
    links = await _risk_codes_by(session, c, rm.ChecklistItemRisk, "item_id")
    items = await session.execute(
        select(rm.ChecklistItem)
        .where(rm.ChecklistItem.contour == c)
        .order_by(rm.ChecklistItem.number)
    )
    for i in items.scalars():
        b.checklist.append(
            [i.number, i.grade_code, i.norm_term, areas.get(i.area_id), i.violation_group,
             i.violation, cats.get(i.category_id), i.legal_basis, i.update_note,
             ", ".join(links.get(i.id, [])) or None]
        )  # fmt: skip
    b.grades_note = "; ".join(
        f"Грейд {g.code} — {g.norm_term}" for g in b.method.grades if g.norm_term
    )


async def _objects(session: AsyncSession, b: _Book) -> None:
    coefs = b.method.version.object_coefficients or {}
    rows = await session.execute(
        select(rm.LegalEntity)
        .where(rm.LegalEntity.contour == b.contour)
        .order_by(rm.LegalEntity.sort, rm.LegalEntity.id)
    )
    for e in rows.scalars():
        coef = coefs.get(e.name)
        value = Decimal(coef) if coef is not None else e.coefficient
        b.entities.append((e.name, value if value is not None else Decimal(1)))
    b.groups = await _names(session, rm.ViolationGroup, b.contour)


async def _records(session: AsyncSession, b: _Book, codes: set[str] | None) -> None:
    r = rm.CommitteeRecord
    rows = await session.execute(
        select(r, rm.Risk.code, rm.LegalEntity.name)
        .outerjoin(rm.Risk, rm.Risk.id == r.risk_id)
        .outerjoin(rm.LegalEntity, rm.LegalEntity.id == r.legal_entity_id)
        .where(r.contour == b.contour, r.deleted_at.is_(None))
    )
    items = []
    for rec, risk_code, entity in rows.all():
        if codes is not None and risk_code is not None and risk_code not in codes:
            continue
        text = rec.legal_entity_text
        if entity and strip_notes(text).lower() != strip_notes(entity).lower():
            text = entity  # юрлицо выбрано в сервисе — его название
        items.append(
            [rec.code, risk_code, rec.registered_on or rec.registered_text, masked(rec.event),
             text, person(rec.owner_text), rec.priority_code, None, rec.status,
             masked(rec.plan_text), rec.due_text, masked(rec.monthly_result),
             masked(rec.escalation)]
        )  # fmt: skip
    b.records = sorted(items, key=lambda x: code_number(x[0]))


async def _plan(session: AsyncSession, b: _Book, links: dict[int, list[str]]) -> None:
    c = b.contour
    by_vnd: dict[int, list[str]] = defaultdict(list)
    actions = await session.execute(
        select(rm.Action.id, rm.Action.vnd_id).where(
            rm.Action.contour == c, rm.Action.origin == "dev_plan", rm.Action.vnd_id.is_not(None)
        )
    )
    for aid, vid in actions.all():
        by_vnd[vid] += [code for code in links.get(aid, []) if code not in by_vnd[vid]]
    rows = await session.execute(
        select(rm.Vnd)
        .where(rm.Vnd.contour == c, rm.Vnd.plan_no.is_not(None))
        .order_by(rm.Vnd.plan_no)
    )
    for v in rows.scalars():
        risks = sorted(by_vnd.get(v.id, []), key=code_number)
        b.plan.append(
            [v.plan_no, v.name, v.purpose, ", ".join(risks) or None, person(v.responsible_text),
             v.priority]
        )  # fmt: skip


async def _questions(session: AsyncSession, b: _Book) -> None:
    rows = await session.execute(
        select(rm.CalibrationQuestion)
        .where(rm.CalibrationQuestion.contour == b.contour)
        .order_by(rm.CalibrationQuestion.number)
    )
    b.questions = [[q.number, q.question, q.purpose, person(q.addressee)] for q in rows.scalars()]


async def load_actions(
    session: AsyncSession,
    contour: str,
    codes: set[str] | None = None,
    links: dict[int, list[str]] | None = None,
) -> list[dict[str, Any]]:
    """Мероприятия контура с рисками (codes — только связанные с этими рисками); слитые
    (S20) не выгружаются. assigned/has_result — для проверки переходов статуса из файла.
    Название и назначение — свободные тексты: с маскированием ФИО (одна функция для листа
    11 книги «v3+», реестра мероприятий, пакета к комитету и сверки обратной загрузки —
    baseline, файл и сервис сравниваются в одном виде). links — связи «мера -> коды
    рисков» (_risk_codes_by), если уже загружены. Строки — колонками, без объектов ORM."""
    if links is None:
        links = await _risk_codes_by(session, contour, rm.ActionRisk, "action_id")
    a = rm.Action
    rows = await session.execute(
        select(a.id, a.code, a.name, rm.ActionType.name, a.origin, a.status,
               a.responsible_text, a.priority, a.purpose, a.responsible_position_key,
               a.due_plan, a.due_fact, a.budget, a.result_comment)
        .outerjoin(rm.ActionType, rm.ActionType.id == a.action_type_id)
        .where(a.contour == contour, a.merged_into_id.is_(None))
    )  # fmt: skip
    positions = dict(
        (
            await session.execute(
                select(Position.key, Position.name).where(Position.contour == contour)
            )
        ).all()
    )
    transfers = dict(
        (
            await session.execute(
                select(rm.ActionDueChange.action_id, func.count())
                .where(rm.ActionDueChange.contour == contour)
                .group_by(rm.ActionDueChange.action_id)
            )
        ).all()
    )
    with_evidence = set(
        (
            await session.execute(
                select(rm.ActionEvidence.action_id).where(rm.ActionEvidence.contour == contour)
            )
        ).scalars()
    )
    today = today_local()
    out = []
    for (aid, code, name, type_name, origin, status, responsible_text, priority, purpose,
         key, due_plan, due_fact, budget, result_comment) in rows.all():  # fmt: skip
        risks = links.get(aid, [])
        if codes is not None and not set(risks) & codes:
            continue
        out.append(
            {
                "id": aid,
                "code": code,
                "name": masked(name),
                "type": type_name,
                "origin": origin,
                "status": status,
                "risks": risks,
                "responsible": action_responsible(responsible_text),
                "priority": priority,
                "purpose": masked(purpose),
                "responsible_position": positions.get(key, key) if key else None,
                "due_plan": due_plan,
                "due_fact": due_fact,
                "transfers": transfers.get(aid, 0),
                "overdue": is_overdue(due_plan, status, today),
                "budget": budget,
                "assigned": bool(key and due_plan),
                "has_result": bool(result_comment) or aid in with_evidence,
            }
        )
    out.sort(key=lambda x: code_number(x["code"]))
    return out


def action_cells(a: dict[str, Any]) -> list[Any]:
    """Строка листа 11 и плоского реестра мероприятий."""
    return [
        a["code"],
        a["name"],
        a["type"],
        ACTION_ORIGIN_LABELS.get(a["origin"], a["origin"]),
        ACTION_STATUS_LABELS.get(a["status"], a["status"]),
        ", ".join(a["risks"]) or None,
        a["responsible"],
        a["priority"],
        a["purpose"],
        a["responsible_position"],
        fmt_date(a["due_plan"]) if a["due_plan"] else None,
        fmt_date(a["due_fact"]) if a["due_fact"] else None,
        a["transfers"],
        "да" if a["overdue"] else None,
        a["budget"],
    ]


def action_responsible(text: str | None) -> str | None:
    return person(text)


async def _actions(
    session: AsyncSession, b: _Book, codes: set[str] | None, links: dict[int, list[str]]
) -> None:
    b.actions = await load_actions(session, b.contour, codes, links)


async def _links(session: AsyncSession, b: _Book, ids: set[int]) -> None:
    """Лист 12: владелец и контроль (текст и должность), процессы (номер вне перечня —
    «разрыв»), ВНД, юрлица, чек-лист, правила реагирования; S19 — признак «владелец
    назначен / вакансия» и место должности владельца в оргструктуре. Сотрудники (ФИО)
    не выгружаются."""
    c = b.contour
    links = await risk_linking.link_refs(session, c)
    risks = {
        r.id: r
        for r in (
            await session.execute(select(rm.Risk).where(rm.Risk.contour == c, rm.Risk.id.in_(ids)))
        ).scalars()
    }
    positions: dict[str, str] = dict(
        (
            await session.execute(select(Position.key, Position.name).where(Position.contour == c))
        ).all()  # type: ignore[arg-type]
    )
    processes: dict[str, str] = dict(
        (
            await session.execute(select(Process.number, Process.name).where(Process.contour == c))
        ).all()  # type: ignore[arg-type]
    )

    async def pairs(stmt: Any) -> dict[int, list[str]]:
        out: dict[int, list[str]] = defaultdict(list)
        for rid, value in (await session.execute(stmt)).all():
            if rid in ids and value is not None:
                out[rid].append(str(value))
        return out

    procs = await pairs(
        select(rm.RiskProcess.risk_id, rm.RiskProcess.process_number)
        .where(rm.RiskProcess.contour == c)
        .order_by(rm.RiskProcess.process_number)
    )
    vnd = await pairs(
        select(rm.RiskVnd.risk_id, rm.Vnd.source_key)
        .join(rm.Vnd, rm.Vnd.id == rm.RiskVnd.vnd_id)
        .where(rm.RiskVnd.contour == c)
        .order_by(rm.Vnd.source_key)
    )
    entities = await pairs(
        select(rm.RiskLegalEntity.risk_id, rm.LegalEntity.name)
        .join(rm.LegalEntity, rm.LegalEntity.id == rm.RiskLegalEntity.legal_entity_id)
        .where(rm.RiskLegalEntity.contour == c)
        .order_by(rm.LegalEntity.sort, rm.LegalEntity.id)
    )
    checklist = await pairs(
        select(rm.ChecklistItemRisk.risk_id, rm.ChecklistItem.number)
        .join(rm.ChecklistItem, rm.ChecklistItem.id == rm.ChecklistItemRisk.item_id)
        .where(rm.ChecklistItemRisk.contour == c)
        .order_by(rm.ChecklistItem.number)
    )
    rules = await pairs(
        select(rm.GradeRuleRisk.risk_id, rm.GradeRuleRisk.rule_no)
        .where(rm.GradeRuleRisk.contour == c)
        .order_by(rm.GradeRuleRisk.rule_no)
    )
    for item in b.risks:
        rid = item["risk_id"]
        risk = risks.get(rid) if rid is not None else None
        v = item["values"]
        owner_pos = risk.owner_position_key if risk else None
        controls = list(risk.control_position_keys or []) if risk else []
        owner = links.ref(owner_pos) if owner_pos else None
        place = " / ".join(x for x in (owner["department"], owner["block"]) if x) if owner else ""
        b.links.append(
            [
                item["code"],
                v["name"],
                v["owner"],
                positions.get(owner_pos, owner_pos) if owner_pos else None,
                v["control"],
                "; ".join(positions.get(k, k) for k in controls) or None,
                "; ".join(
                    f"{n} {processes[n]}" if n in processes else f"{n} (разрыв: нет в перечне)"
                    for n in procs.get(rid or 0, [])
                )
                or None,
                "; ".join(vnd.get(rid or 0, [])) or None,
                "; ".join(entities.get(rid or 0, [])) or "все",
                ", ".join(checklist.get(rid or 0, [])) or None,
                ", ".join(rules.get(rid or 0, [])) or None,
                None if owner is None else ("назначен" if owner["assigned"] else "вакансия"),
                place or None,
            ]
        )


async def _history(
    session: AsyncSession, b: _Book, ids: set[int], snap: rm.Snapshot | None
) -> None:
    a = rm.RiskAssessment
    stmt = (
        select(a, rm.Risk.code, rm.Zone.name, rm.MethodologyVersion.number)
        .join(rm.Risk, rm.Risk.id == a.risk_id)
        .outerjoin(rm.Zone, rm.Zone.id == a.zone_id)
        .outerjoin(rm.MethodologyVersion, rm.MethodologyVersion.id == a.version_id)
        .where(a.contour == b.contour, a.risk_id.in_(ids))
        .order_by(a.assessed_at, a.id)
    )
    if snap is not None:
        stmt = stmt.where(a.assessed_at <= snap.created_at)
    rows = [
        [code, to_local(x.assessed_at), x.level, x.probability_code, x.priority_code, x.score,
         zone or x.zone_code, number, CHANNEL_LABELS.get(x.channel, x.channel),
         ", ".join(x.consequence_codes or []) or None,
         norm(mask_person_names(x.justification))]
        for x, code, zone, number in (await session.execute(stmt)).all()
    ]  # fmt: skip
    b.history = sorted(rows, key=lambda r: code_number(r[0]))  # устойчиво: внутри — по дате


# ---------- запись листов ----------


def _put(ws: Worksheet, r: int, c: int, value: Any) -> None:
    if value is not None:
        _set(ws.cell(row=r, column=c), value)


def _set(cell: Cell, value: Any) -> None:
    if isinstance(value, Formula):
        cell.value = str(value)
    elif isinstance(value, str):
        write_text(cell, value)
    elif isinstance(value, datetime):
        cell.value = to_local(value)
        cell.number_format = DATETIME_FMT
    elif isinstance(value, date):
        cell.value = value
        cell.number_format = DATE_FMT
    elif isinstance(value, Decimal):
        cell.value = _decimal(value)
    else:
        cell.value = value


def _decimal(value: Decimal) -> int | float | None:
    """Число ячейки; NaN, ±∞ и вне диапазона Excel — пустая ячейка."""
    if not excel_number(value):
        return None
    return int(value) if value == value.to_integral_value() else float(value)


def _style_head(ws: Worksheet, r: int, ncols: int) -> None:
    for c in range(1, ncols + 1):
        cell = ws.cell(row=r, column=c)
        cell.fill, cell.font, cell.alignment = _HEAD_FILL, _HEAD_FONT, _HEAD_ALIGN


def _title(ws: Worksheet, text: str, ncols: int) -> None:
    _put(ws, 1, 1, text)
    ws.cell(row=1, column=1).font = _TITLE_FONT
    if ncols > 1:
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=ncols)


def _table_sheet(
    ws: Worksheet,
    title: str,
    header: list[str],
    rows: list[list[Any]],
    *,
    pre: list[str] | None = None,
    autofilter: bool = True,
    freeze: str | None = None,
    fills: dict[int, PatternFill] | None = None,
) -> int:
    """Лист-таблица в стиле v3: строка 1 — заголовок, затем пояснения pre, шапка (#7AB648,
    белый жирный), строки с чередованием #E8F5D9 (fills — заливка колонок поверх, номер
    колонки -> заливка). Строки — лёгкими строками (xlsx_writer). Возвращает номер строки
    шапки."""
    _title(ws, title, len(header))
    head = 2
    for line in pre or []:
        _put(ws, head, 1, line)
        ws.merge_cells(start_row=head, start_column=1, end_row=head, end_column=len(header))
        head += 1
    for c, h in enumerate(header, 1):
        _put(ws, head, c, h)
    _style_head(ws, head, len(header))
    _light_rows(ws, head + 1, len(header), rows, fills or {})
    ws.freeze_panes = freeze or f"A{head + 1}"
    if autofilter:
        last = get_column_letter(len(header))
        ws.auto_filter.ref = f"A{head}:{last}{head + max(len(rows), 1)}"
    return head


def _light_value(value: Any) -> tuple[Any, str, Any, bool]:
    """Значение, тип, вид формата числа и quotePrefix ячейки — как после _set."""
    if value is None:
        return None, "n", None, False
    if type(value) is str:
        v, dt = bind_text(_ILLEGAL.sub("", value), clean=True)
        if v.startswith(_DANGEROUS):
            return v, "s", None, True
        return v, dt, None, False
    if isinstance(value, Formula):
        v, dt = bind(str(value))
        return v, dt, None, False
    if isinstance(value, str):
        return _light_value(str(value))
    if isinstance(value, datetime):
        v, dt = bind(to_local(value))
        return v, dt, DATETIME_FMT, False
    if isinstance(value, date):
        return value, "d", DATE_FMT, False
    if isinstance(value, Decimal):
        value = _decimal(value)
    v, dt = bind(value)
    return v, dt, None, False


def _light_rows(
    ws: Worksheet, first: int, ncols: int, rows: list[list[Any]], fills: dict[int, PatternFill]
) -> None:
    """Строки таблицы листа лёгкими строками. Стиль ячейки — общий для ячеек одного вида
    (чередование, формат числа, quotePrefix), получен штатно на отдельной ячейке (_set,
    шрифт, выравнивание, заливка) — как прежний кэш стиля; заливка колонок fills —
    поверх, после всех строк (порядок регистрации стилей книги — прежний)."""
    styles: dict[tuple[bool, Any, bool], StyleArray] = {}
    out: dict[int, list[LightCell]] = {}
    for i, values in enumerate(rows):
        alt = i % 2 == 1
        cells: list[LightCell] = []
        for c in range(1, ncols + 1):
            value = values[c - 1] if c - 1 < len(values) else None
            v, dt, fmt, quote = _light_value(value)
            style = styles.get((alt, fmt, quote))
            if style is None:
                scratch = Cell(ws)
                if value is not None:
                    _set(scratch, value)
                scratch.font, scratch.alignment = _FONT, _WRAP
                if alt:
                    scratch.fill = _ALT_FILL
                style = styles[(alt, fmt, quote)] = scratch._style
            cells.append((c, v, dt, style))
        out[first + i] = cells
    filled: dict[tuple[bytes, int], StyleArray] = {}
    for i in range(len(rows)):
        cells = out[first + i]
        for c, fill in fills.items():
            col, v, dt, base = cells[c - 1]
            key = (base.tobytes(), id(fill))
            if key not in filled:
                scratch = Cell(ws, style_array=base)
                scratch.fill = fill
                filled[key] = scratch._style
            cells[c - 1] = (col, v, dt, filled[key])
    add_rows(ws, out)


def _widths(ws: Worksheet, sheet: int) -> None:
    for col, width in _WIDTHS.get(sheet, {}).items():
        ws.column_dimensions[col].width = width


def _methodology_sheet(ws: Worksheet, rows: list[list[Any]], zone_codes: dict[str, str]) -> None:
    """Листы 0–2, 5 — строки выгрузки методологии; шапки — цветом шапки v3, строки стратегий
    зон (лист 2) — цветом зоны."""
    for r, values in enumerate(rows, start=1):
        for c, value in enumerate(values, start=1):
            _put(ws, r, c, value)
        if len(values) > 1 and values[0] in _HEADS:
            _style_head(ws, r, len(values))
        elif r == 1 and values:
            ws.cell(row=1, column=1).font = _TITLE_FONT
        color = _ZONE_FILL.get(zone_codes.get(str(values[0]) if values else "", ""))
        if color and len(values) > 2:  # строка стратегии зоны (не справочник «код → зона»)
            ws.cell(row=r, column=1).fill = PatternFill("solid", start_color=color, end_color=color)


@dataclass
class _Refs:
    """Адреса листа 2, на которые ссылаются формулы реестра и комитета."""

    probs: str  # $B$3:$F$3 — коды вероятности по рангу
    map_codes: str  # $A$19:$A$43
    map_zones: str  # $B$19:$B$43


def _strategy_refs(s2: list[list[Any]], nprobs: int) -> _Refs:
    head = next(i for i, row in enumerate(s2, start=1) if row and row[0] in _HEADS)
    start = next(
        i for i, row in enumerate(s2, start=1) if row[:2] == ["Код", "Зона"]
    )  # шапка справочника «код → зона»
    end = start + sum(1 for row in s2[start:] if row) if start < len(s2) else start
    last = get_column_letter(1 + nprobs)
    return _Refs(
        probs=f"$B${head}:${last}${head}",
        map_codes=f"$A${start + 1}:$A${end}",
        map_zones=f"$B${start + 1}:$B${end}",
    )


def _zone_formula(ref: _Refs, cell: str, fallback: str) -> Formula:
    s = f"'{STRATEGY}'!"
    return Formula(
        f"=IFERROR(INDEX({s}{ref.map_zones},MATCH({cell},{s}{ref.map_codes},0)),"
        f'"{_escape(fallback)}")'
    )


def _registry_sheet(ws: Worksheet, b: _Book, ref: _Refs) -> int:
    """Лист 3: колонки A–X книги v3, N/O/P — формулы исходника. Возвращает последнюю строку."""
    types = [t.code for t in b.method.types]
    header = [*REGISTRY_HEADER[:6], *types, *REGISTRY_HEADER[6:]]
    s = f"'{STRATEGY}'!"
    rows = []
    for i, item in enumerate(b.risks):
        r, v = 3 + i, item["values"]
        rows.append(
            [item["code"], v["source"], v["category"], v["name"], v["scenario"], v["legal_basis"],
             *("ДА" if t in v["consequences"] else None for t in types), v["level"],
             v["probability"], Formula(f"=M{r}&L{r}"),
             Formula(f'=IFERROR(L{r}*MATCH(M{r},{s}{ref.probs},0),"")'),
             _zone_formula(ref, f"N{r}", "проверить код"), "; ".join(v["measures"]) or None,
             v["owner"], v["control"], v["oversight"], "; ".join(v["kri"]) or None, v["links"],
             v["origin"], v["status"]]
        )  # fmt: skip
    title = (
        f"Реестр рисков ({b.note}) — жёлтые колонки заполняет/калибрует владелец риска; "
        "приоритет, балл и зона считаются автоматически"
    )
    level_idx, prob_idx = header.index(REGISTRY_HEADER[6]) + 1, header.index(REGISTRY_HEADER[7]) + 1
    fills = {level_idx: _INPUT_FILL, prob_idx: _INPUT_FILL}  # жёлтые колонки — ввод владельца
    _table_sheet(ws, title, header, rows, freeze="E3", fills=fills)
    last = 2 + max(len(rows), 1)
    col = {name: get_column_letter(i) for i, name in enumerate(header, 1)}
    level_col, prob_col = col[REGISTRY_HEADER[6]], col[REGISTRY_HEADER[7]]
    status_col, zone_col = col[REGISTRY_HEADER[-1]], col[REGISTRY_HEADER[10]]
    levels = ",".join(str(lv.level) for lv in b.method.levels) or "1,2,3,4,5"
    probs = ",".join(p.code for p in b.method.probability)
    _list(ws, f"{level_col}3:{level_col}{last}", levels)
    _list(ws, f"{prob_col}3:{prob_col}{last}", probs)
    statuses = ",".join(n for n in b.statuses if "," not in n and '"' not in n)
    if statuses and len(statuses) <= 255:
        _list(ws, f"{status_col}3:{status_col}{last}", statuses)
    for z in b.method.zones:
        color = _ZONE_FILL.get(z.code)
        if color:
            ws.conditional_formatting.add(
                f"{zone_col}3:{zone_col}{last}",
                FormulaRule(
                    formula=[f'LEFT(${zone_col}3,3)="{_escape(z.name[:3])}"'],
                    fill=PatternFill("solid", start_color=color, end_color=color),
                ),
            )
    ws.row_dimensions[2].height = 43.5
    return last


def _list(ws: Worksheet, ref: str, values: str) -> None:
    dv = DataValidation(type="list", formula1=f'"{values}"', allow_blank=True)
    dv.add(ref)
    ws.add_data_validation(dv)


def _criterion(name: str) -> str | None:
    """Критерий COUNTIF/AVERAGEIF «равно name» строковым литералом: * ? ~ экранируются «~»,
    ведущий оператор сравнения — через «=». Длиннее 255 символов — None (ссылка на ячейку)."""
    text = "".join("~" + ch if ch in "~*?" else ch for ch in name)
    if text[:1] in ("=", "<", ">"):
        text = "=" + text
    literal = f'"{_escape(text)}"'
    return literal if len(literal) - 2 <= _CRITERION_MAX else None


def _groups(values: list[str | None], order: list[str]) -> list[str | None]:
    """Группы сводки: значения выгруженных рисков — в порядке справочника, затем прочие
    (снимок: значение могли переименовать) в порядке появления; пустое (None) — последним."""
    used = set(values)
    out: list[str | None] = [n for n in order if n in used]
    out += [v for v in dict.fromkeys(values) if v is not None and v not in out]
    return out + [None] if None in used else out


def _summary_sheet(ws: Worksheet, b: _Book, last: int) -> None:
    """Лист 4: COUNTIF, ROUND(AVERAGEIF; 1), SUMPRODUCT(MAX(…)), оранжевые/красные по
    LEFT(P; 3) — формулы исходника по категориям, источникам и зонам выгруженных рисков.
    Отличия от исходника (FR-E-04, 0 ошибок): средний балл — в IFERROR(…; ""), в MAX балл
    берётся как "0"&O (пустой O риска без оценки не даёт #VALUE!), название группы в
    SUMPRODUCT — ссылкой на ячейку A; группа без значения («Без категории») и названия
    длиннее 255 символов — через SUMPRODUCT по равенству."""
    reg = f"'{REGISTRY}'!"
    zone_rng, score_rng = f"{reg}P3:P{last}", f"{reg}O3:O{last}"
    num_score = f'("0"&{score_rng})'
    prefix = {z.code: z.name[:3] for z in b.method.zones}
    orange, red = _escape(prefix.get("orange", "Ора")), _escape(prefix.get("red", "Кра"))
    head = ["Число рисков", "Средний балл", "Макс. балл", "Оранжевая зона", "Красная зона"]
    rows: list[list[Any]] = [["Сводка реестра рисков"], [], ["Категория", *head]]

    def group(col: str, name: str | None, empty: str) -> list[Any]:
        r = len(rows) + 1
        rng = f"{reg}{col}3:{col}{last}"
        target = '""' if name is None else f"$A{r}"
        eq = f"({rng}={target})"
        crit = _criterion(name) if name is not None else None
        if crit is not None:
            count = f"=COUNTIF({rng},{crit})"
            avg = f'=IFERROR(ROUND(AVERAGEIF({rng},{crit},{score_rng}),1),"")'
        else:
            count = f"=SUMPRODUCT(--{eq})"
            avg = (
                f"=IFERROR(ROUND(SUMPRODUCT({eq}*{num_score})/"
                f'SUMPRODUCT({eq}*({score_rng}<>"")),1),"")'
            )
        return [
            empty if name is None else name,
            Formula(count),
            Formula(avg),
            Formula(f"=SUMPRODUCT(MAX({eq}*{num_score}))"),
            Formula(f'=SUMPRODUCT({eq}*(LEFT({zone_rng},3)="{orange}"))'),
            Formula(f'=SUMPRODUCT({eq}*(LEFT({zone_rng},3)="{red}"))'),
        ]

    heads = [3]
    first = len(rows) + 1
    for n in _groups([r["values"]["category"] for r in b.risks], b.categories):
        rows.append(group("C", n, NO_CATEGORY))
    end = len(rows)
    rows.append(
        ["ИТОГО", Formula(f"=SUM(B{first}:B{end})"), None, None,
         Formula(f"=SUM(E{first}:E{end})"), Formula(f"=SUM(F{first}:F{end})")]
    )  # fmt: skip
    rows += [[], ["По источникам риска"], ["Источник риска", *head]]
    heads.append(len(rows))
    for n in _groups([r["values"]["source"] for r in b.risks], b.sources):
        rows.append(group("B", n, NO_SOURCE))
    rows += [[], ["По зонам"], ["Зона", "Число рисков"]]
    heads.append(len(rows))
    for z in b.method.zones:
        r = len(rows) + 1
        crit = _criterion(z.name)
        count = f"=COUNTIF({zone_rng},{crit})" if crit else f"=SUMPRODUCT(--({zone_rng}=$A{r}))"
        rows.append([z.name, Formula(count)])
    for r, values in enumerate(rows, start=1):
        for c, value in enumerate(values, start=1):
            _put(ws, r, c, value)
    ws.cell(row=1, column=1).font = _TITLE_FONT
    for r in heads:
        _style_head(ws, r, len(rows[r - 1]))
    ws.cell(row=end + 1, column=1).font = Font(name="Calibri", size=10, bold=True)
    ws.freeze_panes = "A4"


def _num(value: Decimal) -> str:
    return str(int(value)) if value == value.to_integral_value() else format(value.normalize(), "f")


def _objects_sheet(ws: Worksheet, b: _Book) -> None:
    """Лист 7: юрлица с коэффициентом и итогами по месяцам (формулы на блоки юрлиц), блоки
    «группа нарушений × месяц» с баллом 10 − нарушения × коэффициент / делитель. Колонка
    «Управляющий» не заполняется (ФИО)."""
    v = b.method.version
    base, div = _num(v.rating_base), _num(v.rating_divisor)
    header = ["Объект (юрлицо)", "Управляющий", "Площадь МОП, м² [уточнить]", "Коэффициент",
              "Итог — М1", "Итог — М2", "Итог — М3", "Средний"]  # fmt: skip
    _title(ws, "KRI по объектам — нарушения чек-листа по группам и рейтинг", len(header))
    _put(ws, 2, 1, f"Балл группы = {base} − (число нарушений × коэффициент / {div}); итог "
                   "объекта — среднее по группам; рейтинг — среднее за три месяца")  # fmt: skip
    for c, h in enumerate(header, 1):
        _put(ws, 4, c, h)
    _style_head(ws, 4, len(header))
    n, g = len(b.entities), len(b.groups)
    block = 6 + n  # первая строка блока первого юрлица
    for k, (name, coef) in enumerate(b.entities):
        r = 5 + k
        total = block + k * (g + 4) + 2 + g  # строка «Итог объекта» блока
        values: list[Any] = [name, None, None, coef]
        if g:
            values += [Formula(f"=F{total}"), Formula(f"=G{total}"), Formula(f"=H{total}"),
                       Formula(f"=ROUND(AVERAGE(E{r}:G{r}),2)")]  # fmt: skip
        for c, value in enumerate(values, 1):
            _put(ws, r, c, value)
        if not g:
            continue
        start = block + k * (g + 4)
        _put(ws, start, 1, name)
        ws.cell(row=start, column=1).font = Font(name="Calibri", size=10, bold=True)
        sub = ["Группа нарушений", "Нарушений — М1", "Нарушений — М2", "Нарушений — М3", None,
               "Балл — М1", "Балл — М2", "Балл — М3"]  # fmt: skip
        for c, h in enumerate(sub, 1):
            _put(ws, start + 1, c, h)
        _style_head(ws, start + 1, len(sub))
        for j, group_name in enumerate(b.groups):
            gr = start + 2 + j
            _put(ws, gr, 1, group_name)
            for c in (2, 3, 4):
                _put(ws, gr, c, 0)
                ws.cell(row=gr, column=c).fill = _INPUT_FILL
            for c, src in ((6, "B"), (7, "C"), (8, "D")):
                _put(ws, gr, c, Formula(f"={base}-{src}{gr}*$D${r}/{div}"))
        _put(ws, total, 1, "Итог объекта")
        for c, col in ((6, "F"), (7, "G"), (8, "H")):
            avg = f"=ROUND(AVERAGE({col}{start + 2}:{col}{start + 1 + g}),2)"
            _put(ws, total, c, Formula(avg))
    ws.freeze_panes = "A5"


def _committee_sheet(ws: Worksheet, b: _Book, ref: _Refs) -> None:
    header = ["ID записи", "Риск (ID реестра)", "Дата регистрации", "Риск / событие",
              "Объект (юрлицо)", "Владелец риска", "Приоритет", "Зона / стратегия", "Статус",
              "Превентивные меры / план", "Срок", "Результат за месяц",
              "Эскалация (да/нет)"]  # fmt: skip
    rows = []
    for i, rec in enumerate(b.records):
        row = list(rec)
        row[7] = _zone_formula(ref, f"G{3 + i}", "")
        rows.append(row)
    _table_sheet(
        ws,
        "Реестр рисков и протокол комитета по рискам (ежемесячно)",
        header,
        rows,
        autofilter=False,
        freeze="C3",
    )


def _actions_sheet(ws: Worksheet, b: _Book) -> None:
    rows = [action_cells(a) for a in b.actions]
    head = _table_sheet(
        ws,
        "Мероприятия — меры колонки Q, решения комитета, план разработки (правки статуса, "
        "названия и ответственного загружаются обратно; статус — по допустимым переходам, "
        "«Подтверждено» — только в сервисе; новая строка без кода — новое мероприятие)",
        list(ACTION_HEADER),
        rows,
    )
    last = head + max(len(rows), 1) + 200  # место для новых строк
    _list(ws, f"E{head + 1}:E{last}", ",".join(ACTION_STATUS_LABELS.values()))


def build_workbook(b: _Book, marker: dict[str, str], author: str) -> Workbook:
    m = b.method
    wb = Workbook()
    sheets = [cast(Worksheet, wb.active)] + [
        cast(Worksheet, wb.create_sheet()) for _ in SHEET_TITLES[1:]
    ]
    for ws, title in zip(sheets, SHEET_TITLES, strict=True):
        ws.title = title
    s0, s1, s2, s5 = _sheets(m)
    s0[0] = [f"{s0[0][0]} · выгрузка «v3+» ({b.note})"]
    zone_codes = {z.name: z.code for z in m.zones}
    for i, rows in ((0, s0), (1, s1), (2, s2)):
        _methodology_sheet(sheets[i], rows, zone_codes)
    ref = _strategy_refs(s2, len(m.probability))
    colors = {z.id: z.code for z in m.zones}
    cells = {c.code: colors.get(c.zone_id) for c in m.cells}
    for row in sheets[2].iter_rows(min_row=4, max_row=3 + len(m.levels), min_col=2):
        for cell in row:
            color = _ZONE_FILL.get(cells.get(str(cell.value or "")) or "")
            if color:
                cell.fill = PatternFill("solid", start_color=color, end_color=color)
    last = _registry_sheet(sheets[3], b, ref)
    _summary_sheet(sheets[4], b, last)
    _table_sheet(sheets[5], s5[0][0], s5[1], s5[2:], freeze="A3")
    _table_sheet(
        sheets[6],
        "Объектовый чек-лист эксплуатации — грейды и нормо-сроки",
        ["№", "Грейд", "Нормо-срок", "Область", "Группа нарушений", "Нарушение", "Категория",
         "Нормативная база (кратко)", "Примечание об актуализации",
         "Связанный риск (реестр)"],
        b.checklist,
        pre=[b.grades_note or "Грейды — по методологии"],
    )  # fmt: skip
    _objects_sheet(sheets[7], b)
    _committee_sheet(sheets[8], b, ref)
    _table_sheet(
        sheets[9],
        "План разработки недостающих регламентов, реестров и приложений",
        ["№", "Документ / инструмент", "Назначение", "Закрывает риски",
         "Ответственный за разработку", "Приоритет"],
        b.plan,
    )  # fmt: skip
    _table_sheet(
        sheets[10],
        "Открытые вопросы для калибровки реестра",
        ["№", "Вопрос", "Зачем нужен ответ", "Кому адресован"],
        b.questions,
        autofilter=False,
    )
    _actions_sheet(sheets[11], b)
    _table_sheet(
        sheets[12],
        "Увязка рисков с процессами и оргструктурой",
        ["ID риска", "Риск", "Владелец риска", "Должность владельца (оргструктура)",
         "Внутренний контроль", "Должности контроля", "Процессы", "ВНД",
         "Юрлица (применимость)", "Позиции чек-листа", "Правила реагирования",
         "Владелец назначен", "Должность владельца: департамент / блок"],
        b.links,
        freeze="C3",
    )  # fmt: skip
    _table_sheet(
        sheets[13],
        "История оценок рисков (новые записи — снизу)",
        ["ID риска", "Дата оценки", "Уровень", "Вероятность", "Приоритет", "Балл", "Зона",
         "Версия методологии", "Канал", "Типы последствий", "Обоснование"],
        b.history,
        freeze="B3",
    )  # fmt: skip
    for i, ws in enumerate(sheets):
        _widths(ws, i)
    for name, value in marker.items():
        wb.custom_doc_props.append(StringProperty(name=name, value=value))
    wb.properties.title = "Матрица управления рисками «v3+»"
    wb.properties.creator = author
    return wb


# ---------- книга «v3+» ----------


def baseline(b: _Book) -> dict[str, Any]:
    """Значения листов 3 и 11 на момент выгрузки (для обратной загрузки)."""
    return {
        "risks": {r["code"]: r["values"] for r in b.risks},
        "actions": {
            a["code"]: {"name": a["name"], "status": a["status"], "responsible": a["responsible"]}
            for a in b.actions
        },
    }


async def export_book(
    session: AsyncSession, contour: str, params: ExportParams, user: User
) -> tuple[bytes, str]:
    """Книга «v3+» (FR-E-01…03): метаданные и baseline — в risk.exports, маркер — в книгу,
    выгрузка — в журнал (кто, что, с какими фильтрами)."""
    data, name, _ = await export_book_data(session, contour, params, user)
    return data, name


async def export_book_data(
    session: AsyncSession, contour: str, params: ExportParams, user: User
) -> tuple[bytes, str, _Book]:
    """export_book и данные книги (пакет к комитету берёт из них мероприятия — без
    повторной загрузки)."""
    b, snap = await _load(session, contour, params)
    exp = rm.RiskExport(
        contour=contour,
        file_name="",
        created_by=user.id,
        version_id=b.method.version.id,
        snapshot_id=snap.id if snap else None,
        filters=params.as_dict(),
        risks=len(b.risks),
        baseline=baseline(b) if snap is None else {},
    )
    session.add(exp)
    await session.flush()
    await session.refresh(exp, ["created_at"])
    stamp = to_local(exp.created_at)
    exp.file_name = f"Матрица рисков v3+ {contour} №{exp.id} {stamp:%Y-%m-%d}.xlsx"
    at = exp.created_at.isoformat()
    marker = {
        MARKER_ID: str(exp.id),
        MARKER_CONTOUR: contour,
        MARKER_AT: at,
        MARKER_SIG: marker_signature(exp.id, contour, at),
    }
    data = _workbook_bytes(
        build_workbook(b, marker, await service_settings.org_label(session, contour))
    )
    Journal(session, contour, user).add(
        "risk_export",
        str(exp.id),
        "book_v3",
        None,
        exp.file_name,
        f"Книга «v3+»: {b.note}, методология v{b.method.version.number}, рисков "
        f"{len(b.risks)}; {describe(params.registry_filters())}",
    )
    await session.commit()
    log.info("risk_export_book", extra={"contour": contour, "export_id": exp.id,
                                        "risks": len(b.risks)})  # fmt: skip
    return data, exp.file_name, b


# ---------- плоские выгрузки (FR-E-06) ----------


def _journal_export(
    session: AsyncSession, contour: str, user: User, kind: str, name: str, comment: str
) -> None:
    Journal(session, contour, user).add("risk_export", kind, "exported", None, name, comment)


async def registry_xlsx(
    session: AsyncSession, contour: str, filters: dict[str, Any], user: User
) -> tuple[bytes, str]:
    """Срез реестра с фильтрами, сортировкой и страницей экрана: строк столько же, сколько
    в ответе GET /risk/risks с теми же параметрами."""
    rows = (await risk_matrix.list_risks(session, contour, filters))["items"]
    wb, ws = _new_workbook("Реестр рисков")
    columns: list[tuple[str, str | None]] = [
        ("ID", None), ("Риск", None), ("Источник", None), ("Категория", None),
        ("Статус", None), ("Уровень", None), ("Вероятность", None), ("Приоритет", None),
        ("Балл", None), ("Зона", None), ("Владелец риска", None), ("Внутренний контроль", None),
        ("Целевая оценка", None), ("Срок целевой", DATE_FMT), ("Юрлица", None),
        ("Пометки качества", None), ("Удалён", None),
    ]  # fmt: skip
    names: dict[int, str] = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()  # type: ignore[arg-type]
    )
    data = []
    for r in rows:
        cur, target = r["current"] or {}, r["target"]
        data.append(
            [r["code"], r["name"], (r["source"] or {}).get("name"),
             (r["category"] or {}).get("name"), (r["status"] or {}).get("name"),
             cur.get("level"), cur.get("probability_code"), cur.get("priority_code"),
             cur.get("score"), cur.get("zone_name") or cur.get("zone_code"),
             person(r["owner_text"]), person(r["control_text"]), target.get("priority_code"),
             target.get("due"),
             "; ".join(names.get(i, str(i)) for i in r["legal_entity_ids"]) or "все",
             ", ".join(r["flag_kinds"]) or None, "да" if r["deleted"] else None]
        )  # fmt: skip
    _table(ws, columns, data)
    name = f"Реестр рисков {contour} {today_local():%Y-%m-%d}.xlsx"
    _journal_export(session, contour, user, "registry", name,
                    f"Срез реестра: строк {len(data)}; {describe(filters)}")  # fmt: skip
    await session.commit()
    return _workbook_bytes(wb), name


async def actions_xlsx(
    session: AsyncSession,
    contour: str,
    status: list[str],
    origin: list[str],
    risk_codes: list[str],
    user: User,
) -> tuple[bytes, str]:
    """Реестр мероприятий с фильтрами (статус, происхождение, риск)."""
    items = await load_actions(session, contour)
    items = [
        a
        for a in items
        if (not status or a["status"] in status)
        and (not origin or a["origin"] in origin)
        and (not risk_codes or set(a["risks"]) & set(risk_codes))
    ]
    wb, ws = _new_workbook("Мероприятия")
    columns: list[tuple[str, str | None]] = [(h, None) for h in ACTION_HEADER]
    _table(ws, columns, [action_cells(a) for a in items], light=True)
    name = f"Мероприятия по рискам {contour} {today_local():%Y-%m-%d}.xlsx"
    filters = {"status": status, "origin": origin, "risk": risk_codes}
    _journal_export(session, contour, user, "actions", name,
                    f"Реестр мероприятий: строк {len(items)}; {describe(filters)}")  # fmt: skip
    await session.commit()
    return _workbook_bytes(wb), name


async def snapshots_compare_xlsx(
    session: AsyncSession, contour: str, a_id: int, b_id: int, user: User
) -> tuple[bytes, str]:
    """Сравнение двух снимков: строка на каждый риск из любого из снимков."""
    sa, sb = await _snapshot(session, contour, a_id), await _snapshot(session, contour, b_id)
    diff = snapshot_diff(sa.payload.get("risks", []), sb.payload.get("risks", []))
    la, lb = f"{sa.snapshot_date:%d.%m.%Y}", f"{sb.snapshot_date:%d.%m.%Y}"
    columns: list[tuple[str, str | None]] = [
        ("ID", None), ("Риск", None), (f"Приоритет {la}", None), (f"Балл {la}", None),
        (f"Зона {la}", None), (f"Приоритет {lb}", None), (f"Балл {lb}", None),
        (f"Зона {lb}", None), ("Изменение", None),
    ]  # fmt: skip
    rows = []
    for d in diff.rows:
        x, y = d.a, d.b
        rows.append(
            [d.code, (y or x or {}).get("name"), *(
                (x or {}).get(k) for k in ("priority_code", "score", "zone_code")
            ), *((y or {}).get(k) for k in ("priority_code", "score", "zone_code")),
             d.change]
        )  # fmt: skip
    wb, ws = _new_workbook("Сравнение снимков")
    _table(ws, columns, rows)
    dates = f"{sa.snapshot_date:%Y-%m-%d} и {sb.snapshot_date:%Y-%m-%d}"
    name = f"Сравнение снимков {contour} {dates}.xlsx"
    _journal_export(session, contour, user, "snapshots", name,
                    f"Сравнение снимков {sa.id} и {sb.id}: строк {len(rows)}")  # fmt: skip
    await session.commit()
    return _workbook_bytes(wb), name


# ---------- паспорт риска (FR-E-08) ----------

PASSPORT_TEMPLATE = "risk_passport.docx"
DASH = "—"


def _eval_text(e: dict[str, Any] | None) -> str:
    if not e or not e.get("priority_code"):
        return DASH
    zone = e.get("zone_name") or e.get("zone_code") or DASH
    return f"{e['priority_code']} · балл {e['score']} · {zone}"


def _position_text(ref: dict[str, Any] | None) -> str:
    """Должность для паспорта: название и департамент (без сотрудника)."""
    if ref is None:
        return ""
    name = ref["name"] or ref["key"]
    return f"{name} ({ref['department']})" if ref.get("department") else name


def passport_context(card: dict[str, Any], types: dict[str, str]) -> dict[str, Any]:
    def s(value: Any) -> str:
        return DASH if value in (None, "", []) else str(value)

    cur, target = card["current"], card["target"]
    target_text = DASH
    if target.get("level") and target.get("probability_code"):
        target_text = f"{target.get('priority_code') or ''} (уровень {target['level']}, " \
                      f"вероятность {target['probability_code']})"  # fmt: skip
        if target.get("due"):
            target_text += f", срок {target['due']:%d.%m.%Y}"
    return {
        "code": card["code"],
        "name": card["name"],
        "generated": f"{today_local():%d.%m.%Y}",
        "deleted": "Риск удалён" if card["deleted"] else "",
        "source": s((card["source"] or {}).get("name")),
        "category": s((card["category"] or {}).get("name")),
        "status": s((card["status"] or {}).get("name")),
        "owner": s(person(card["owner_text"])),
        "control": s(person(card["control_text"])),
        "oversight": s(person(card["oversight_text"])),
        "scenario": s(card["scenario"]),
        "legal_basis": s(card["legal_basis"]),
        "consequences": s(", ".join(types.get(c, c) for c in card["consequence_codes"])),
        "links": s(card["links_text"]),
        # увязка (S19): должности и признак «назначен» — без сотрудников
        "owner_position": s(_position_text(card["owner_position"])),
        "owner_assigned": DASH
        if card["owner_position"] is None
        else (
            "назначен" if card["owner_position"]["assigned"] else "вакансия — владелец не назначен"
        ),
        "control_positions": s("; ".join(_position_text(p) for p in card["control_positions"])),
        "processes": s(
            "; ".join(
                f"{p['number']} {p['name']}" if p["name"] else f"{p['number']} (разрыв)"
                for p in card["processes"]
            )
        ),
        "vnd": s("; ".join(v["code"] or v["name"] for v in card["vnd"])),
        "legal_entities": "; ".join(e["name"] for e in card["legal_entities"]) or "все",
        "current": _eval_text(cur),
        "assessed": f"{to_local(cur['assessed_at']):%d.%m.%Y}" if cur else DASH,
        "version": s(cur.get("version_number") if cur else None),
        "target": target_text,
        "history": [
            {
                "date": f"{to_local(h['assessed_at']):%d.%m.%Y}",
                "code": s(h["priority_code"]),
                "score": s(h["score"]),
                "zone": s(h.get("zone_name") or h.get("zone_code")),
                "version": s(h["version_number"]),
                "channel": CHANNEL_LABELS.get(h["channel"], h["channel"]),
                "justification": s(norm(mask_person_names(h["justification"]))),
            }
            for h in card["history"]
        ],
        "actions": [
            {
                "code": a["code"],
                "name": a["name"],
                "type": s(a["action_type"]),
                "status": ACTION_STATUS_LABELS.get(a["status"], a["status"]),
                "responsible": s(action_responsible(a["responsible_text"])),
            }
            for a in card["actions"]
        ],
        "kri": [k["name"] for k in card["kri"]],
    }


async def passport_docx(
    session: AsyncSession, contour: str, code: str, user: User
) -> tuple[bytes, str]:
    """Паспорт риска для рассылки владельцу: описание, текущая и целевая оценка, история
    оценок, мероприятия со статусом, KRI. Шаблон — templates/risk_passport.docx (docxtpl)."""
    card = await risk_matrix.get_card(session, contour, code)
    method = await risk_matrix._maybe_active(session, contour)
    types = {t.code: t.name for t in method.types} if method else {}
    context = passport_context(card, types)
    brand = await doc_brand(session, contour)
    data = render_docx(PASSPORT_TEMPLATE, context, now_local(), brand)
    name = f"Паспорт риска {card['code']} {contour}.docx"
    _journal_export(session, contour, user, "passport", name, f"Паспорт риска {card['code']}")
    await session.commit()
    return data, name
