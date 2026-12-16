"""Обратная загрузка выгрузки «v3+» (спринт 18, FR-E-05): дифф без применения и выборочное
применение в одной транзакции. Отличие от импорта книги v3 (S15): работает только с выгрузкой
сервиса (маркер в свойствах книги -> risk.exports), методология не трогается.

Правка в файле — значение листа 3 (или листа 11), отличное от значения на момент выгрузки
(baseline). Если поле изменилось и в сервисе после выгрузки (значение отличается от baseline
или есть запись журнала после времени выгрузки) — элемент помечается конфликтом. Поле,
изменённое только в сервисе, в дифф не попадает: файл его не откатывает.

Элементы: новые риски, изменённые поля, изменённые оценки (уровень, вероятность, типы
последствий -> новая запись истории канала file), правки и новые мероприятия листа 11, новые
меры и KRI колонок Q/U (мероприятия и KRI). Статус в файле не применяется (правила FR-R-06 —
в карточке). Всё применённое — в журнал с пометкой «из файла».

ПДн: владелец, контроль, надзор и ответственный из файла с ФИО (шаблон «Фамилия И.О.»)
не применяются — в дифф и в БД ФИО не попадают; в диффе — замаскированный
текст. Маркер выгрузки проверяется по HMAC (SECRET_KEY) и времени выгрузки."""

import asyncio
import hmac
import re
from collections import defaultdict
from datetime import datetime
from typing import Any, cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import ChangeLog, User
from app.domain.risk import (
    STATUS_OPEN,
    evaluate,
    mask_person_names,
    next_code,
    normalize_code,
    parse_risk_refs,
    split_semicolon,
)
from app.domain.risk.actions import (
    CANCELLED,
    CONFIRMED,
    DONE,
    UNASSIGNED,
    TransitionFacts,
    transition_error,
)
from app.services import risk_actions, risk_matrix
from app.services.risk_book import ParsedBook, ParsedRisk, parse_book
from app.services.risk_common import (
    Journal,
    active_methodology,
    code_lock,
    ensure_statuses,
    logins,
    refresh_flags_many,
)
from app.services.risk_export import (
    A_CODE,
    A_NAME,
    A_RESPONSIBLE,
    A_RISKS,
    A_STATUS,
    ACTION_STATUS_LABELS,
    ACTIONS_SHEET,
    MARKER_AT,
    MARKER_CONTOUR,
    MARKER_ID,
    MARKER_SIG,
    load_actions,
    marker_signature,
    norm,
    person,
    read_marker,
    risk_values,
)
from app.services.risk_import import ACTION_TYPE_BY_ORIGIN, _hash
from app.services.risk_methodology import Loaded
from app.services.xlsx import XlsxError, check_upload, custom_properties, open_sheet_rows

log = get_logger(__name__)

NOT_EXPORT = "Файл не является выгрузкой «v3+» этого контура: книгу v3 загрузите через импорт"
SNAPSHOT_EXPORT = "Выгрузка снимка не загружается обратно — выгрузите текущее состояние"
REIMPORT_NOT_FOUND = "Загрузка файла выгрузки не найдена"
ALREADY_APPLIED = "Файл уже применён — для новых правок выгрузите книгу заново"
STALE = "Данные изменились после проверки файла: {items} — загрузите файл заново"
STATUS_NOTE = "Статус меняется в карточке риска (правила «Принят»/«Закрыт», FR-R-06)"
NAME_NOTE = "Уберите ФИО — укажите должность"
NO_TYPES = "Не заданы типы последствий"
FIELD_LABELS = {
    "source": "Источник",
    "category": "Категория",
    "name": "Риск",
    "scenario": "Сценарий / описание",
    "legal_basis": "Нормативная база",
    "measures": "Меры предупреждения",
    "owner": "Владелец риска",
    "control": "Внутренний контроль",
    "oversight": "Внешний надзор",
    "kri": "Индикаторы (KRI)",
    "links": "Связи",
    "origin": "Происхождение записи",
    "status": "Статус",
}
DIFF_FIELDS = tuple(FIELD_LABELS)
REQUIRED = {"source", "category", "name", "owner"}
COLUMNS = {
    "name": "name",
    "scenario": "scenario",
    "legal_basis": "legal_basis",
    "measures": "measures_text",
    "owner": "owner_text",
    "control": "control_text",
    "oversight": "oversight_text",
    "kri": "kri_text",
    "links": "links_text",
}
DICTS: dict[str, tuple[str, type[rm._Dictionary]]] = {
    "source": ("source_id", rm.Source),
    "category": ("category_id", rm.Category),
    "origin": ("origin_id", rm.Origin),
}
DICT_KINDS = {"source": "sources", "category": "categories", "origin": "origins"}
PERSON_FIELDS = ("owner", "control", "oversight")
# поле листа -> поля журнала, правка которых в сервисе после выгрузки — конфликт
LOG_FIELDS = {
    **{f: {f} for f in ("source", "category", "origin", "status")},
    **{f: {col} for f, col in COLUMNS.items()},
    "assessment": {"assessment", "recalc", "consequence_types"},
}
ACTION_FIELDS = {"name": "Мероприятие", "status": "Статус", "responsible": "Ответственный"}
ACTION_COLUMNS = {"name": "name", "status": "status", "responsible": "responsible_text"}
STATUS_BY_LABEL = {label.lower(): code for code, label in ACTION_STATUS_LABELS.items()}
KINDS = ("risk_new", "field", "assessment", "action_field", "action_new")
_ACTION_CODE = re.compile(r"^[MmМм]-\d+$")
CONFIRM_NOTE = (
    "«Подтверждено» из файла не применяется — подтверждение контролем в карточке мероприятия"
)
NEW_STATUS_NOTE = (
    "Статус из файла не применяется: новое мероприятие без ответственного и срока — «Не назначено»"
)


def status_note(a: dict[str, Any], target: str | None) -> str | None:
    """Статус мероприятия из файла (S20) — только по допустимым переходам без причины и
    комментария; подтверждение из файла не применяется. None — применимо."""
    if target is None:
        return None
    if target == CONFIRMED:
        return CONFIRM_NOTE
    facts = TransitionFacts(
        assigned=a.get("assigned", False), has_result=a.get("has_result", False)
    )
    error = transition_error(a["status"], target, facts)
    return f"{error} — статус из файла не применяется" if error else None


# ---------- чтение файла ----------


def file_person(raw: str | None) -> tuple[str | None, bool]:
    """Текст владельца/контроля/надзора/ответственного из файла: (значение в форме выгрузки,
    есть ли в тексте ФИО — шаблон mask_person_names, в том числе в скобках). Без ФИО значение
    совпадает с тем, что пишется в БД."""
    text = norm(raw)
    return person(text), text is not None and mask_person_names(text) != text


def file_values(r: ParsedRisk) -> tuple[dict[str, Any], set[str]]:
    """Строка листа 3 файла в форме значений выгрузки (risk_export.risk_values) и поля
    владельца/контроля/надзора, в которых есть ФИО."""
    persons = {f: file_person(getattr(r, f"{f}_text")) for f in PERSON_FIELDS}
    named = {f for f, (_, has_name) in persons.items() if has_name}
    return {
        "source": r.source,
        "category": r.category,
        "name": r.name,
        "scenario": r.scenario,
        "legal_basis": r.legal_basis,
        "consequences": sorted(r.consequences),
        "level": r.level,
        "probability": r.probability,
        "measures": split_semicolon(r.measures_text),
        "owner": persons["owner"][0],
        "control": persons["control"][0],
        "oversight": persons["oversight"][0],
        "kri": split_semicolon(r.kri_text),
        "links": r.links_text,
        "origin": r.origin,
        "status": r.status,
    }, named


def _cell(row: tuple[Any, ...], i: int) -> str | None:
    if i >= len(row):
        return None
    v = row[i]
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return norm(v)


def read_actions(data: bytes) -> list[dict[str, Any]]:
    """Лист 11: строки после шапки «Код». Нет листа — мероприятий в файле нет."""
    try:
        rows = list(open_sheet_rows(data, ACTIONS_SHEET))
    except XlsxError:
        return []
    out: list[dict[str, Any]] = []
    started = False
    for row in rows:
        if not started:
            started = _cell(row, A_CODE) == "Код"
            continue
        code, name = _cell(row, A_CODE), _cell(row, A_NAME)
        if not code and not name:
            continue
        valid = code is not None and _ACTION_CODE.match(code) is not None
        responsible, named = file_person(_cell(row, A_RESPONSIBLE))
        out.append(
            {
                "code": normalize_code(code, "M-", 4) if code and valid else None,
                "bad_code": code[:50] if code and not valid else None,
                "name": name,
                "status": _cell(row, A_STATUS),
                "risks": parse_risk_refs(_cell(row, A_RISKS)),
                "responsible": responsible,
                "responsible_named": named,
            }
        )
    return out


# ---------- дифф ----------


def show(value: Any) -> str | None:
    if isinstance(value, list):
        return "; ".join(value) or None
    return None if value is None else str(value)


def assessment_of(v: dict[str, Any]) -> tuple[Any, Any, list[str]]:
    return v.get("level"), v.get("probability"), sorted(v.get("consequences") or [])


def show_assessment(a: tuple[Any, Any, list[str]]) -> str | None:
    level, prob, codes = a
    if level is None or prob is None:
        return None
    return f"{prob}{level} ({', '.join(codes) or 'без типов'})"


def preview(method: Loaded, level: int, prob: str, codes: list[str]) -> dict[str, Any]:
    ev = evaluate(level, prob, method.ranks, method.cell_zones)
    return {
        "level": level,
        "probability_code": prob,
        "consequence_codes": codes,
        "priority_code": ev.priority_code,
        "score": ev.score,
        "zone_code": ev.zone_code,
    }


def _assessment_problem(method: Loaded, level: Any, prob: Any, codes: list[str]) -> str | None:
    if level is None or prob is None:
        return "Не заданы уровень и вероятность"
    if prob not in method.ranks:
        return f"Вероятность {prob} отсутствует в шкале методологии"
    if not codes:
        return NO_TYPES  # оценка без типов последствий не принимается (RiskAssessmentIn)
    active = {t.code for t in method.types if t.is_active}
    unknown = [c for c in codes if c not in active]
    return f"Неизвестные типы последствий: {', '.join(unknown)}" if unknown else None


async def _logged(
    session: AsyncSession, contour: str, since: datetime, entities: tuple[str, ...]
) -> dict[tuple[str, str], datetime]:
    """Правки журнала после выгрузки: (ключ, поле) -> время последней."""
    c = ChangeLog
    rows = await session.execute(
        select(c.entity_key, c.field, func.max(c.ts))
        .where(c.contour == contour, c.entity.in_(entities), c.ts > since)
        .group_by(c.entity_key, c.field)
    )
    return {(key, fld): ts for key, fld, ts in rows.all()}


def _changed_at(
    logged: dict[tuple[str, str], datetime], key: str, fields: set[str]
) -> datetime | None:
    found = [ts for (k, f), ts in logged.items() if k == key and f in fields]
    return max(found) if found else None


async def _current(session: AsyncSession, contour: str) -> dict[str, dict[str, Any]]:
    rows = (await risk_matrix.list_risks(session, contour, {"deleted": "include"}))["items"]
    return {r["code"]: r for r in rows}


class _Items:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []

    def add(self, kind: str, label: str, **kw: Any) -> None:
        item: dict[str, Any] = {
            "id": len(self.items) + 1,
            "kind": kind,
            "label": label,
            "risk_code": None,
            "risk_codes": [],
            "action_code": None,
            "field": None,
            "file_value": None,
            "service_value": None,
            "exported_value": None,
            "assessment": None,
            "conflict": False,
            "service_changed_at": None,
            "applicable": True,
            "note": None,
            "data": None,
        }
        item.update(kw)
        if isinstance(item["service_changed_at"], datetime):
            item["service_changed_at"] = item["service_changed_at"].isoformat()
        self.items.append(item)


def _new_dict_value(fld: str, value: Any, dict_names: dict[str, set[str]]) -> str | None:
    """Пометка диффа: значения справочника из файла нет — при применении оно будет создано."""
    if fld not in DICTS or not value or str(value)[:300] in dict_names[fld]:
        return None
    return f"Будет создано значение справочника «{FIELD_LABELS[fld]}»: {value}"


def _risk_items(
    out: _Items,
    method: Loaded,
    book: ParsedBook,
    cur: dict[str, dict[str, Any]],
    base: dict[str, dict[str, Any]],
    logged: dict[tuple[str, str], datetime],
    warnings: list[str],
    dict_names: dict[str, set[str]],
) -> None:
    for r in book.risks:
        fv, named = file_values(r)
        row = cur.get(r.code)
        fa = assessment_of(fv)
        if row is None:
            missing = [FIELD_LABELS[f].lower() for f in ("name", "source", "category", "owner")
                       if not fv[f]]  # fmt: skip
            problem = _assessment_problem(method, *fa)
            if problem:
                missing.append(problem.lower())
            notes = ["Не заполнено: " + "; ".join(missing)] if missing else []
            if named:
                notes.append(NAME_NOTE)
            notes += [n for f in DICTS if (n := _new_dict_value(f, fv[f], dict_names))]
            out.add(
                "risk_new",
                "Новый риск",
                risk_code=r.code,
                file_value=fv["name"],
                assessment=None if problem else preview(method, *fa),
                applicable=not missing and not named,
                note="; ".join(notes) or None,
                data=None if named else fv,
            )
            continue
        if row["deleted"]:
            warnings.append(f"{r.code}: риск удалён в сервисе — строка файла пропущена")
            continue
        cv, bv = risk_values(row), base.get(r.code)
        ca = assessment_of(cv)
        ba = assessment_of(bv) if bv is not None else None
        if fa[0] is not None and fa != ca and fa != ba:
            changed = _changed_at(logged, r.code, LOG_FIELDS["assessment"])
            problem = _assessment_problem(method, *fa)
            out.add(
                "assessment",
                "Оценка",
                risk_code=r.code,
                file_value=show_assessment(fa),
                service_value=show_assessment(ca),
                exported_value=show_assessment(ba) if ba else None,
                assessment=None if problem else preview(method, *fa),
                conflict=bv is None or ca != ba or changed is not None,
                service_changed_at=changed,
                applicable=problem is None,
                note=problem,
                data={"level": fa[0], "probability": fa[1], "consequences": fa[2]},
            )
        for fld in DIFF_FIELDS:
            f, c = fv[fld], cv[fld]
            b = bv.get(fld) if bv is not None else None
            if fld not in named and (f == c or (bv is not None and f == b)):
                continue  # совпадает с сервисом / в файле не правилось
            changed = _changed_at(logged, r.code, LOG_FIELDS[fld])
            note = None
            if fld == "status":
                note = STATUS_NOTE
            elif fld in named:
                note = NAME_NOTE
            elif fld in REQUIRED and not f:
                note = f"Поле «{FIELD_LABELS[fld]}» обязательно"
            blocked = note is not None
            note = note or _new_dict_value(fld, f, dict_names)
            out.add(
                "field",
                FIELD_LABELS[fld],
                risk_code=r.code,
                field=fld,
                file_value=show(f),
                service_value=show(c),
                exported_value=show(b),
                conflict=bv is None or c != b or changed is not None,
                service_changed_at=changed,
                applicable=not blocked,
                note=note,
                data=None if fld in named else f,
            )


def _action_items(
    out: _Items,
    file_actions: list[dict[str, Any]],
    cur: dict[str, dict[str, Any]],
    base: dict[str, dict[str, Any]],
    alive: set[str],
    logged: dict[tuple[str, str], datetime],
    warnings: list[str],
) -> None:
    for fa in file_actions:
        status = STATUS_BY_LABEL.get((fa["status"] or "").lower()) if fa["status"] else None
        bad_status = fa["status"] is not None and status is None
        if fa["bad_code"]:
            out.add(
                "action_new",
                "Строка листа 11",
                risk_codes=fa["risks"],
                file_value=fa["name"],
                applicable=False,
                note=f"Код «{fa['bad_code']}» не по шаблону M-NNNN: строка не применяется; "
                "для нового мероприятия оставьте код пустым",
            )
            continue
        a = cur.get(fa["code"]) if fa["code"] else None
        if a is None:
            if fa["code"]:
                warnings.append(
                    f"{fa['code']}: мероприятие не найдено в сервисе — строка пропущена"
                )
                continue
            unknown = [c for c in fa["risks"] if c not in alive]
            problems = []
            if not fa["name"]:
                problems.append("нет названия")
            if not fa["risks"]:
                problems.append("не указаны риски")
            if unknown:
                problems.append("риски не найдены: " + ", ".join(unknown))
            if bad_status:
                problems.append(f"неизвестный статус «{fa['status']}»")
            if fa["responsible_named"]:
                problems.append(NAME_NOTE)
            notes = list(problems)
            if not problems and status not in (None, UNASSIGNED):
                notes.append(NEW_STATUS_NOTE)  # без ответственного и срока — «Не назначено»
            out.add(
                "action_new",
                "Новое мероприятие",
                risk_codes=fa["risks"],
                file_value=fa["name"],
                applicable=not problems,
                note="; ".join(notes) or None,
                data={
                    "name": fa["name"],
                    "risks": fa["risks"],
                    "status": UNASSIGNED,
                    "responsible": None if fa["responsible_named"] else fa["responsible"],
                },
            )
            continue
        b = base.get(a["code"])
        file_now = {"name": fa["name"], "status": status, "responsible": fa["responsible"]}
        for fld, label in ACTION_FIELDS.items():
            if fld == "status" and fa["status"] is None:
                continue
            f, c = file_now[fld], a[fld]
            bval = b.get(fld) if b is not None else None
            if fld == "status" and bad_status:
                f = fa["status"]
            named = fld == "responsible" and fa["responsible_named"]  # ФИО — всегда правка
            if not named and (f == c or (b is not None and f == bval)):
                continue
            if fld == "name" and not f:
                continue  # пустое название не применяется
            changed = _changed_at(logged, a["code"], {ACTION_COLUMNS[fld]})
            note = None
            if fld == "status" and bad_status:
                note = f"Неизвестный статус «{fa['status']}»"
            elif fld == "status":
                note = status_note(a, f)
            elif named:
                note = NAME_NOTE

            def label_of(v: Any, fld: str = fld) -> str | None:
                return ACTION_STATUS_LABELS.get(v, v) if fld == "status" and v else v

            out.add(
                "action_field",
                f"Мероприятие: {label.lower()}",
                action_code=a["code"],
                risk_codes=a["risks"],
                field=fld,
                file_value=label_of(f),
                service_value=label_of(c),
                exported_value=label_of(bval),
                conflict=b is None or c != bval or changed is not None,
                service_changed_at=changed,
                applicable=note is None,
                note=note,
                data=None if note else f,
            )


def _summary(items: list[dict[str, Any]]) -> dict[str, int]:
    kinds = defaultdict(int)
    for i in items:
        kinds[i["kind"]] += 1
    return {
        "risks_new": kinds["risk_new"],
        "fields": kinds["field"],
        "assessments": kinds["assessment"],
        "actions_new": kinds["action_new"],
        "actions_changed": kinds["action_field"],
        "conflicts": sum(i["conflict"] for i in items),
        "not_applicable": sum(not i["applicable"] for i in items),
    }


async def reimport(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user: User
) -> rm.RiskReimport:
    check_upload(file_name, data)
    marker = read_marker(await asyncio.to_thread(custom_properties, data))
    raw_id = marker.get(MARKER_ID, "")
    if not raw_id.isdigit() or len(raw_id) > 12 or marker.get(MARKER_CONTOUR) != contour:
        raise AppError(422, NOT_EXPORT)
    exp = await session.scalar(
        select(rm.RiskExport).where(
            rm.RiskExport.contour == contour, rm.RiskExport.id == int(raw_id)
        )
    )
    if exp is None:
        raise AppError(422, NOT_EXPORT)
    at = exp.created_at.isoformat()
    sig = marker_signature(exp.id, contour, at)
    if marker.get(MARKER_AT) != at or not hmac.compare_digest(
        marker.get(MARKER_SIG, "").encode(), sig.encode()
    ):
        raise AppError(422, NOT_EXPORT)
    if (exp.filters or {}).get("snapshot_id") is not None:  # FK snapshot_id — SET NULL
        raise AppError(422, SNAPSHOT_EXPORT)
    try:
        book = await asyncio.to_thread(parse_book, data)
        file_actions = await asyncio.to_thread(read_actions, data)
    except XlsxError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("risk_reimport_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать выгрузку матрицы рисков", 400) from None

    method = await active_methodology(session, contour)
    cur = await _current(session, contour)
    logged = await _logged(
        session, contour, exp.created_at, ("risk", "risk_assessment", "risk_action")
    )
    warnings = [
        f"Лист {e['sheet']}, строка {e['row']} ({e['key']}): {e['error']}" for e in book.errors
    ]
    dict_names = {
        fld: set((await session.execute(select(m.name).where(m.contour == contour))).scalars())
        for fld, (_, m) in DICTS.items()
    }
    out = _Items()
    _risk_items(out, method, book, cur, exp.baseline.get("risks", {}), logged, warnings, dict_names)
    actions = {a["code"]: a for a in await load_actions(session, contour)}
    alive = {code for code, row in cur.items() if not row["deleted"]}
    _action_items(
        out, file_actions, actions, exp.baseline.get("actions", {}), alive, logged, warnings
    )
    rec = rm.RiskReimport(
        contour=contour,
        export_id=exp.id,
        file_name=file_name[:300],
        uploaded_by=user.id,
        diff={
            "exported_at": exp.created_at.isoformat(),
            "items": out.items,
            "warnings": warnings,
            "summary": _summary(out.items),
        },
    )
    session.add(rec)
    await session.commit()
    log.info(
        "risk_reimport",
        extra={"contour": contour, "export_id": exp.id, "reimport_id": rec.id,
               **rec.diff["summary"]},
    )  # fmt: skip
    return rec


async def reimport_out(session: AsyncSession, rec: rm.RiskReimport) -> dict[str, Any]:
    await session.refresh(rec)
    who = await logins(session, [rec.uploaded_by, rec.applied_by])
    return {
        "id": rec.id,
        "export_id": rec.export_id,
        "file_name": rec.file_name,
        "created_at": rec.created_at,
        "uploaded_by": who.get(rec.uploaded_by) if rec.uploaded_by else None,
        "exported_at": rec.diff.get("exported_at"),
        "summary": rec.diff.get("summary", {}),
        "items": rec.diff.get("items", []),
        "warnings": rec.diff.get("warnings", []),
        "applied_at": rec.applied_at,
        "applied_by": who.get(rec.applied_by) if rec.applied_by else None,
        "applied": list(rec.applied or []),
    }


# ---------- применение ----------


def _service_now(
    item: dict[str, Any],
    cur: dict[str, dict[str, Any]],
    actions: dict[str, dict[str, Any]],
) -> tuple[bool, Any]:
    """(найден ли объект, текущее значение в форме service_value элемента)."""
    kind = item["kind"]
    if kind in ("field", "assessment"):
        row = cur.get(item["risk_code"])
        if row is None or row["deleted"]:
            return False, None
        values = risk_values(row)
        if kind == "assessment":
            return True, show_assessment(assessment_of(values))
        return True, show(values[item["field"]])
    if kind == "action_field":
        a = actions.get(item["action_code"])
        if a is None:
            return False, None
        value = a[item["field"]]
        if item["field"] == "status":
            value = ACTION_STATUS_LABELS.get(value, value)
        return True, value
    return True, None


class _Apply:
    """Применение выбранных элементов в одной транзакции; журнал — с пометкой «из файла»."""

    def __init__(
        self, session: AsyncSession, contour: str, user: User, export_id: int, method: Loaded
    ) -> None:
        self.s, self.contour, self.user, self.method = session, contour, user, method
        self.export_id = export_id
        self.note = f"из файла (выгрузка №{export_id})"
        self.jr = Journal(session, contour, user)
        self.flags: dict[str, dict[str, str | None]] = defaultdict(dict)
        self.result: dict[str, Any] = {
            "risks_created": [],
            "fields": 0,
            "assessments": 0,
            "actions_created": [],
            "actions_changed": 0,
        }
        self._action_codes: list[str] | None = None
        self._action_type: int | None = None

    async def risk(self, code: str) -> rm.Risk:
        risk = await self.s.scalar(
            select(rm.Risk).where(rm.Risk.contour == self.contour, rm.Risk.code == code)
        )
        if risk is None or risk.deleted_at is not None:
            raise AppError(409, f"Риск {code} удалён или не найден", title="Конфликт")
        return risk

    async def dict_id(self, fld: str, name: str | None) -> int | None:
        if not name:
            return None
        _, model = DICTS[fld]
        found = await self.s.scalar(
            select(model).where(model.contour == self.contour, model.name == name[:300])
        )
        if found is None:
            top = await self.s.scalar(
                select(func.max(model.sort)).where(model.contour == self.contour)
            )
            found = model(contour=self.contour, name=name[:300], sort=(top or 0) + 1)
            self.s.add(found)
            await self.s.flush()
            self.jr.add(
                "risk_methodology", f"dictionary:{DICT_KINDS[fld]}:{found.id}", "created",
                None, found.name, self.note,
            )  # fmt: skip
        return found.id

    async def next_action(self) -> str:
        if self._action_codes is None:
            await code_lock(self.s, self.contour, "action")
            self._action_codes = list(
                (
                    await self.s.execute(
                        select(rm.Action.code).where(rm.Action.contour == self.contour)
                    )
                ).scalars()
            )
        code = next_code(self._action_codes, "M-", 4)
        self._action_codes.append(code)
        return code

    async def measure_type(self) -> int:
        if self._action_type is None:
            name = ACTION_TYPE_BY_ORIGIN["registry_q"]
            found = await self.s.scalar(
                select(rm.ActionType).where(
                    rm.ActionType.contour == self.contour, rm.ActionType.name == name
                )
            )
            if found is None:
                found = rm.ActionType(contour=self.contour, name=name, sort=1)
                self.s.add(found)
                await self.s.flush()
            self._action_type = found.id
        return self._action_type

    async def measures(self, risk: rm.Risk, parts: list[str]) -> None:
        """Новые меры колонки Q -> мероприятия (как импорт: риск + текст, без дублей)."""
        rows = await self.s.execute(
            select(rm.Action.norm_hash).where(
                rm.Action.contour == self.contour,
                rm.Action.origin == "registry_q",
                rm.Action.origin_ref == risk.code,
            )
        )
        known = set(rows.scalars())
        for i, part in enumerate(parts, start=1):
            h = _hash(part)
            if h in known:
                continue
            known.add(h)
            await self.new_action(
                part, [risk], origin="registry_q", ref=risk.code, norm_hash=h, sort=i,
                type_id=await self.measure_type(),
            )  # fmt: skip

    async def kri(self, risk: rm.Risk, parts: list[str]) -> None:
        rows = await self.s.execute(
            select(rm.Kri.norm_hash).where(
                rm.Kri.contour == self.contour, rm.Kri.risk_id == risk.id
            )
        )
        known = set(rows.scalars())
        for i, part in enumerate(parts, start=1):
            h = _hash(part)
            if h not in known:
                known.add(h)
                self.s.add(
                    rm.Kri(contour=self.contour, risk_id=risk.id, name=part, norm_hash=h, sort=i)
                )

    async def new_action(
        self,
        name: str,
        risks: list[rm.Risk],
        *,
        origin: str = "manual",
        ref: str = "",
        norm_hash: str = "",
        sort: int = 0,
        type_id: int | None = None,
        status: str = "unassigned",
        responsible: str | None = None,
    ) -> str:
        code = await self.next_action()
        # ключ uq_actions_contour_origin: у ручного мероприятия — свой код и хэш названия
        ref, norm_hash = ref or code, norm_hash or _hash(name)
        action = rm.Action(
            contour=self.contour,
            code=code,
            action_type_id=type_id,
            name=name,
            status=status,
            origin=origin,
            origin_ref=ref,
            norm_hash=norm_hash,
            responsible_text=responsible,
            sort=sort,
        )
        self.s.add(action)
        await self.s.flush()
        link_origin = "file" if origin == "registry_q" else "manual"  # мера колонки Q — из книги
        self.s.add_all(
            rm.ActionRisk(
                action_id=action.id, risk_id=r.id, contour=self.contour, origin=link_origin
            )  # fmt: skip
            for r in risks
        )
        self.jr.add("risk_action", code, "created", None, name, self.note)
        for r in risks:
            self.jr.add("risk", r.code, "actions", None, code, self.note)
        self.result["actions_created"].append(code)
        return code

    async def set_field(self, risk: rm.Risk, fld: str, value: Any) -> None:
        if fld in DICTS:
            column, model = DICTS[fld]
            new_id = await self.dict_id(fld, value)
            old_id = getattr(risk, column)
            if old_id == new_id:
                return
            old = (
                await self.s.scalar(
                    select(model.name).where(model.contour == self.contour, model.id == old_id)
                )
                if old_id
                else None
            )
            self.jr.add("risk", risk.code, fld, old, value, self.note)
            setattr(risk, column, new_id)
            self.flags[risk.code][fld] = value
            return
        column = COLUMNS[fld]
        new = ("; ".join(value) or None) if isinstance(value, list) else value
        old = getattr(risk, column)
        if old != new:
            self.jr.add("risk", risk.code, column, old, new, self.note)
            setattr(risk, column, new)
            self.flags[risk.code][risk_matrix.TEXT_FLAGS[column]] = new
        if fld == "measures":
            await self.measures(risk, value)
        elif fld == "kri":
            await self.kri(risk, value)

    async def assess(self, risk: rm.Risk, data: dict[str, Any]) -> None:
        await risk_matrix._assess(
            self.s,
            self.contour,
            risk,
            self.method,
            {
                "consequence_types": data["consequences"],
                "level": data["level"],
                "probability_code": data["probability"],
                "justification": f"Из файла выгрузки №{self.export_id}",
            },
            self.jr,
            self.user,
            channel="file",
            comment=self.note,
        )
        self.result["assessments"] += 1

    async def new_risk(self, code: str, v: dict[str, Any]) -> None:
        await code_lock(self.s, self.contour, "risk")
        taken = await self.s.scalar(
            select(rm.Risk.id).where(rm.Risk.contour == self.contour, rm.Risk.code == code)
        )
        if taken is not None:
            raise AppError(409, f"Код {code} уже занят в сервисе", title="Конфликт")
        statuses = await ensure_statuses(self.s, self.contour)
        top = await self.s.scalar(
            select(func.max(rm.Risk.sort)).where(rm.Risk.contour == self.contour)
        )
        risk = rm.Risk(
            contour=self.contour,
            code=code,
            sort=(top or 0) + 1,
            name=v["name"],
            status_id=statuses[STATUS_OPEN].id,
            control_position_keys=[],
        )
        self.s.add(risk)
        await self.s.flush()
        self.jr.add("risk", code, "created", None, v["name"], self.note)
        for fld in DIFF_FIELDS:
            if fld not in ("name", "status") and v.get(fld):
                await self.set_field(risk, fld, v[fld])
        self.flags[code]["name"] = v["name"]
        await self.assess(risk, v)
        self.result["risks_created"].append(code)

    async def action_field(self, code: str, fld: str, value: Any) -> None:
        action = await self.s.scalar(
            select(rm.Action).where(
                rm.Action.contour == self.contour,
                rm.Action.code == code,
                rm.Action.merged_into_id.is_(None),
            )
        )
        if action is None:
            raise AppError(409, f"Мероприятие {code} не найдено или слито", title="Конфликт")
        column = "responsible_text" if fld == "responsible" else fld
        old = getattr(action, column)
        if old == value:
            return
        if fld == "status":  # переходы — как в карточке (S20)
            evidence = await self.s.scalar(
                select(rm.ActionEvidence.id).where(
                    rm.ActionEvidence.contour == self.contour,
                    rm.ActionEvidence.action_id == action.id,
                )
            )
            note = status_note(
                {
                    "status": action.status,
                    "assigned": bool(action.responsible_position_key and action.due_plan),
                    "has_result": bool(action.result_comment) or evidence is not None,
                },
                value,
            )
            if note:
                raise AppError(409, f"{code}: {note}", title="Конфликт")
            if value == DONE and action.due_fact is None:
                on = risk_actions.today()
                self.jr.add("risk_action", code, "due_fact", None, on, self.note)
                action.due_fact = on
            if old == CANCELLED and action.cancel_reason:
                self.jr.add("risk_action", code, "cancel_reason", action.cancel_reason, None,
                            self.note)  # fmt: skip
                action.cancel_reason = None
        self.jr.add("risk_action", code, column, old, value, self.note)
        setattr(action, column, value)
        action.updated_at = cast(Any, func.now())
        self.result["actions_changed"] += 1


async def apply(
    session: AsyncSession, contour: str, reimport_id: int, ids: list[int], user: User
) -> dict[str, Any]:
    rec = await session.scalar(
        select(rm.RiskReimport)
        .where(rm.RiskReimport.contour == contour, rm.RiskReimport.id == reimport_id)
        .with_for_update()
    )
    if rec is None:
        raise AppError(404, REIMPORT_NOT_FOUND)
    if rec.applied_at is not None:
        raise AppError(409, ALREADY_APPLIED, title="Конфликт")
    items = {i["id"]: i for i in rec.diff.get("items", [])}
    wanted = list(dict.fromkeys(ids))
    unknown = [str(i) for i in wanted if i not in items]
    if unknown:
        raise AppError(422, "Элементы не найдены в диффе: " + ", ".join(unknown))
    blocked = [str(i) for i in wanted if not items[i]["applicable"]]
    if blocked:
        raise AppError(422, "Элементы не применяются из файла: " + ", ".join(blocked))

    method = await active_methodology(session, contour)
    cur = await _current(session, contour)
    actions = {a["code"]: a for a in await load_actions(session, contour)}
    stale = []
    for i in wanted:
        item = items[i]
        found, now = _service_now(item, cur, actions)
        key = item["risk_code"] or item["action_code"] or str(i)
        if item["kind"] == "risk_new" and item["risk_code"] in cur:
            stale.append(f"{key} (код занят)")
        elif not found or now != item["service_value"]:
            stale.append(f"{key} {item['label'].lower()}")
    if stale:
        raise AppError(409, STALE.format(items="; ".join(stale)), title="Конфликт")

    ap = _Apply(session, contour, user, rec.export_id, method)
    selected = [items[i] for i in wanted]
    touched: set[str] = set()
    for kind in KINDS:
        for item in (x for x in selected if x["kind"] == kind):
            if kind == "risk_new":
                await ap.new_risk(item["risk_code"], item["data"])
            elif kind == "field":
                risk = await ap.risk(item["risk_code"])
                await ap.set_field(risk, item["field"], item["data"])
                ap.result["fields"] += 1
                touched.add(risk.code)
            elif kind == "assessment":
                await ap.assess(await ap.risk(item["risk_code"]), item["data"])
                touched.add(item["risk_code"])
            elif kind == "action_field":
                await ap.action_field(item["action_code"], item["field"], item["data"])
            else:
                data = item["data"]
                risks = [await ap.risk(c) for c in data["risks"]]
                await ap.new_action(
                    data["name"], risks, status=data["status"], responsible=data["responsible"]
                )
    for code in touched:
        risk = await ap.risk(code)
        risk.updated_at = cast(Any, func.now())
    await refresh_flags_many(session, contour, "risk", dict(ap.flags))
    # правила зон к плану мероприятий (S20, FR-A-04) и задачи «Переоценить риск» (FR-A-07)
    await risk_actions.refresh_plan_flags(session, contour)
    all_risks = await session.execute(select(rm.Risk.id).where(rm.Risk.contour == contour))
    await risk_actions.sync_reassess_tasks(session, contour, all_risks.scalars(), ap.jr)
    rec.applied_at = cast(Any, func.now())
    rec.applied_by = user.id
    rec.applied = wanted
    ap.jr.add(
        "risk_export", str(rec.export_id), "reimport_applied", None,
        f"загрузка №{rec.id}: элементов {len(wanted)}", ap.note,
    )  # fmt: skip
    await session.commit()
    log.info(
        "risk_reimport_applied",
        extra={"contour": contour, "reimport_id": rec.id, "items": len(wanted)},
    )
    return {
        "reimport_id": rec.id,
        "applied": len(wanted),
        **ap.result,
        "journal_entries": ap.jr.entries,
    }
