"""Матрица рисков (спринт 17, FR-R-01…07, 12, 13): реестр, карточка, создание, правка,
оценка с историей, целевая оценка, статусы, мягкое удаление, массовые операции, флаги
качества, журнал.

Все запросы фильтруются по контуру (ADR-08). Оценка считается чистыми функциями
app.domain.risk по активной версии методологии; каждая оценка — новая запись истории,
прежние не меняются. Правки пишутся в change_log (entity risk / risk_assessment, ключ —
код риска R-NN) без ФИО: тексты владельца и контроля — без скобок."""

from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import ChangeLog, Position, Process, User
from app.domain.risk import (
    STATUS_ACCEPTED,
    STATUS_CLOSED,
    STATUS_OPEN,
    ZONE_ORDER,
    acceptance_needs_decision,
    code_number,
    evaluate,
    next_code,
    normalize_code,
    public_text,
    status_kind,
)
from app.domain.risk.actions import is_overdue
from app.domain.risk.linking import descends
from app.services import risk_actions
from app.services.process_import import normalize_number
from app.services.risk_common import (
    Journal,
    active_methodology,
    code_lock,
    current_assessments,
    ensure_statuses,
    get_in,
    logins,
    record_code,
    record_key,
    refresh_flags,
    refresh_flags_many,
    revoke_acceptance,
    risk_by_code,
    risks_by_codes,
    version_numbers,
    zones_by_id,
)
from app.services.risk_linking import LinkRefs, link_refs, manual_choice
from app.services.risk_methodology import Loaded

log = get_logger(__name__)

RISK_PREFIX, RISK_WIDTH = "R-", 2
# текстовое поле риска -> поле пометки качества (как в импорте книги v3)
TEXT_FLAGS = {
    "name": "name",
    "scenario": "scenario",
    "legal_basis": "legal_basis",
    "measures_text": "measures",
    "owner_text": "owner",
    "control_text": "control",
    "oversight_text": "oversight",
    "kri_text": "kri",
    "links_text": "links",
    "links_comment": "links_comment",
}
# ссылка на справочник -> (поле журнала и пометки, модель)
DICT_FIELDS: dict[str, tuple[str, type[rm._Dictionary]]] = {
    "source_id": ("source", rm.Source),
    "category_id": ("category", rm.Category),
    "origin_id": ("origin", rm.Origin),
    "status_id": ("status", rm.RiskStatus),
}
REQUIRED = {
    "source_id": "источник",
    "category_id": "категория",
    "name": "название",
    "owner_text": "владелец",
}
PLAIN_FIELDS = (
    *TEXT_FLAGS,
    "source_id",
    "category_id",
    "origin_id",
    "owner_position_key",
    "control_position_keys",
    "target_level",
    "target_probability_code",
    "target_due",
)
RISK_LOG_ENTITIES = ("risk", "risk_assessment", "risk_action", "risk_task")
CLOSE_REASON = "Для статуса «Закрыт» укажите причину закрытия"
ACCEPT_DECISION = (
    "Риск {code} в зоне «{zone}»: статус «Принят» вне зелёной зоны требует ссылки на решение "
    "комитета — укажите запись K-NNN этого риска или заседание"
)


# ---------- справочники и проверки ----------


async def _dict_names(session: AsyncSession, contour: str) -> dict[str, dict[int, str]]:
    out: dict[str, dict[int, str]] = {}
    for fld, (_, model) in DICT_FIELDS.items():
        rows = await session.execute(select(model.id, model.name).where(model.contour == contour))
        out[fld] = {i: n for i, n in rows.all()}
    return out


async def _check_dict(session: AsyncSession, contour: str, fld: str, value: int | None) -> None:
    if value is None:
        return
    _, model = DICT_FIELDS[fld]
    found = await session.scalar(
        select(model.id).where(model.contour == contour, model.id == value)
    )
    if found is None:
        raise AppError(422, f"Значение справочника не найдено: {DICT_FIELDS[fld][0]} {value}")


async def _check_positions(session: AsyncSession, contour: str, keys: Iterable[str]) -> None:
    wanted = {k for k in keys if k}
    if not wanted:
        return
    rows = await session.execute(
        select(Position.key).where(Position.contour == contour, Position.key.in_(wanted))
    )
    missing = sorted(wanted - set(rows.scalars()))
    if missing:
        raise AppError(422, "Должности не найдены в контуре: " + ", ".join(missing))


async def _check_entities(session: AsyncSession, contour: str, ids: list[int]) -> dict[int, str]:
    rows = await session.execute(
        select(rm.LegalEntity.id, rm.LegalEntity.name).where(
            rm.LegalEntity.contour == contour, rm.LegalEntity.id.in_(ids)
        )
    )
    found = {i: n for i, n in rows.all()}
    missing = [i for i in ids if i not in found]
    if missing:
        raise AppError(422, "Юрлица не найдены: " + ", ".join(map(str, missing)))
    return found


async def _risk_types(
    session: AsyncSession, contour: str, risk_id: int | None
) -> dict[int, list[str]]:
    stmt = (
        select(rm.RiskConsequenceType.risk_id, rm.ConsequenceType.code)
        .join(
            rm.ConsequenceType, rm.ConsequenceType.id == rm.RiskConsequenceType.consequence_type_id
        )
        .where(rm.RiskConsequenceType.contour == contour)
        .order_by(rm.RiskConsequenceType.risk_id, rm.ConsequenceType.sort, rm.ConsequenceType.code)
    )
    if risk_id is not None:
        stmt = stmt.where(rm.RiskConsequenceType.risk_id == risk_id)
    out: dict[int, list[str]] = defaultdict(list)
    for rid, code in (await session.execute(stmt)).all():
        if code not in out[rid]:
            out[rid].append(code)
    return out


# ---------- строки реестра ----------


@dataclass
class _Refs:
    dicts: dict[str, dict[int, str]]
    zones: dict[int, rm.Zone]
    versions: dict[int, str]
    method: Loaded | None
    current: dict[int, rm.RiskAssessment]
    types: dict[int, list[str]]
    entities: dict[int, list[int]]
    flags: dict[str, list[str]]  # код риска -> типы пометок
    links: LinkRefs  # должности, действующие назначения, процессы (S19)


async def _maybe_active(session: AsyncSession, contour: str) -> Loaded | None:
    try:
        return await active_methodology(session, contour)
    except AppError:
        return None


async def _refs(session: AsyncSession, contour: str, risk_id: int | None = None) -> _Refs:
    ids = None if risk_id is None else [risk_id]
    ent_stmt = select(rm.RiskLegalEntity.risk_id, rm.RiskLegalEntity.legal_entity_id).where(
        rm.RiskLegalEntity.contour == contour
    )
    flag_stmt = select(rm.DataQualityFlag.entity_key, rm.DataQualityFlag.kind).where(
        rm.DataQualityFlag.contour == contour, rm.DataQualityFlag.entity == "risk"
    )
    if risk_id is not None:
        ent_stmt = ent_stmt.where(rm.RiskLegalEntity.risk_id == risk_id)
    entities: dict[int, list[int]] = defaultdict(list)
    for rid, eid in (await session.execute(ent_stmt)).all():
        entities[rid].append(eid)
    flags: dict[str, list[str]] = defaultdict(list)
    for key, kind in (await session.execute(flag_stmt)).all():
        flags[key].append(kind)
    return _Refs(
        dicts=await _dict_names(session, contour),
        zones=await zones_by_id(session, contour),
        versions=await version_numbers(session, contour),
        method=await _maybe_active(session, contour),
        current=await current_assessments(session, contour, ids),
        types=await _risk_types(session, contour, risk_id),
        entities=entities,
        flags=flags,
        links=await link_refs(session, contour, risk_id),
    )


def _ref(names: dict[int, str], value: int | None) -> dict[str, Any] | None:
    return None if value is None or value not in names else {"id": value, "name": names[value]}


def _eval(a: rm.RiskAssessment, refs: _Refs) -> dict[str, Any]:
    zone = refs.zones.get(a.zone_id) if a.zone_id is not None else None
    return {
        "level": a.level,
        "probability_code": a.probability_code,
        "priority_code": a.priority_code,
        "score": a.score,
        "zone_code": a.zone_code,
        "zone_name": zone.name if zone else None,
        "zone_color": zone.color if zone else None,
    }


def _target(risk: rm.Risk, method: Loaded | None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "level": risk.target_level,
        "probability_code": risk.target_probability_code,
        "priority_code": None,
        "score": None,
        "zone_code": None,
        "due": risk.target_due,
    }
    lvl, prob = risk.target_level, risk.target_probability_code
    if lvl is not None and prob and method is not None and prob in method.ranks:
        ev = evaluate(lvl, prob, method.ranks, method.cell_zones)
        out.update(priority_code=ev.priority_code, score=ev.score, zone_code=ev.zone_code)
    return out


def _row(risk: rm.Risk, refs: _Refs) -> dict[str, Any]:
    a = refs.current.get(risk.id)
    status_name = refs.dicts["status_id"].get(risk.status_id) if risk.status_id else None
    kinds = refs.flags.get(risk.code, [])
    owner = refs.links.ref(risk.owner_position_key) if risk.owner_position_key else None
    return {
        "id": risk.id,
        "code": risk.code,
        "sort": risk.sort,
        "name": risk.name,
        "scenario": risk.scenario,
        "legal_basis": risk.legal_basis,
        "source": _ref(refs.dicts["source_id"], risk.source_id),
        "category": _ref(refs.dicts["category_id"], risk.category_id),
        "origin": _ref(refs.dicts["origin_id"], risk.origin_id),
        "status": _ref(refs.dicts["status_id"], risk.status_id),
        "status_kind": status_kind(status_name),
        "status_reason": risk.status_reason,
        "consequence_codes": refs.types.get(risk.id, []),
        "measures_text": risk.measures_text,
        # ПДн: тексты из книги могут содержать ФИО — без скобок, ФИО маскированы
        "owner_text": public_text(risk.owner_text),
        "owner_position_key": risk.owner_position_key,
        "control_text": public_text(risk.control_text),
        "control_position_keys": list(risk.control_position_keys or []),
        # увязка (S19): должность и признак «назначен» — без сотрудника
        "owner_position": owner,
        "owner_vacant": owner is not None and not owner["assigned"],
        "control_positions": [refs.links.ref(k) for k in risk.control_position_keys or []],
        "owner_position_origin": risk.owner_position_origin,
        "control_positions_manual": list(risk.control_positions_manual or []),
        "control_positions_excluded": list(risk.control_positions_excluded or []),
        "process_numbers": refs.links.processes.get(risk.id, []),
        "oversight_text": public_text(risk.oversight_text),
        "kri_text": risk.kri_text,
        "links_text": risk.links_text,
        "links_comment": risk.links_comment,
        "current": None
        if a is None
        else {
            **_eval(a, refs),
            "assessment_id": a.id,
            "assessed_at": a.assessed_at,
            "version_id": a.version_id,
            "version_number": refs.versions.get(a.version_id),
        },
        "target": _target(risk, refs.method),
        "legal_entity_ids": sorted(refs.entities.get(risk.id, [])),
        "flag_kinds": sorted(set(kinds)),
        "flag_count": len(kinds),
        # правила зоны к плану мероприятий (S20, FR-A-04): флаг «Нет плана»
        "no_plan": bool(risk.plan_gaps),
        "plan_gaps": list(risk.plan_gaps or []),
        "deleted": risk.deleted_at is not None,
        "deleted_at": risk.deleted_at,
        "deleted_reason": risk.deleted_reason,
        "updated_at": risk.updated_at,
    }


# ---------- реестр ----------

SEARCH_FIELDS = ("code", "name", "scenario", "legal_basis", "measures_text", "owner_text",
                 "control_text", "oversight_text", "kri_text", "links_text",
                 "links_comment")  # fmt: skip


def _matches(row: dict[str, Any], f: dict[str, Any]) -> bool:  # noqa: C901
    def ref_in(key: str, wanted: list[int] | None) -> bool:
        return not wanted or (row[key] is not None and row[key]["id"] in wanted)

    cur = row["current"] or {}
    if not (
        ref_in("source", f.get("source_id"))
        and ref_in("category", f.get("category_id"))
        and ref_in("status", f.get("status_id"))
        and ref_in("origin", f.get("origin_id"))
    ):
        return False
    if f.get("status_kind") and row["status_kind"] not in f["status_kind"]:
        return False
    if f.get("zone") and cur.get("zone_code") not in f["zone"]:
        return False
    if f.get("priority") and cur.get("priority_code") not in {p.upper() for p in f["priority"]}:
        return False
    if f.get("level") and cur.get("level") not in f["level"]:
        return False
    if f.get("probability") and cur.get("probability_code") not in {
        p.upper() for p in f["probability"]
    }:
        return False
    if f.get("consequence") and not set(f["consequence"]) & set(row["consequence_codes"]):
        return False
    if f.get("legal_entity_id"):
        own = row["legal_entity_ids"]
        if own and not set(own) & set(f["legal_entity_id"]):
            return False
    if f.get("owner_position_key") and row["owner_position_key"] not in f["owner_position_key"]:
        return False
    if f.get("owner_vacant") is not None and row["owner_vacant"] != f["owner_vacant"]:
        return False
    if (
        f.get("owner_subdivision_id")
        and (row["owner_position"] or {}).get("subdivision_id") not in f["owner_subdivision_id"]
    ):
        return False
    if f.get("process") and not any(
        descends(n, normalize_number(w)) for n in row["process_numbers"] for w in f["process"]
    ):
        return False
    if f.get("owner") and f["owner"].lower() not in (row["owner_text"] or "").lower():
        return False
    if f.get("flag") and not set(f["flag"]) & set(row["flag_kinds"]):
        return False
    if f.get("no_plan") is not None and row["no_plan"] != f["no_plan"]:
        return False
    if f.get("has_flags") is not None and bool(row["flag_count"]) != f["has_flags"]:
        return False
    target = row["target"]
    if f.get("target_priority") and target["priority_code"] not in {
        p.upper() for p in f["target_priority"]
    }:
        return False
    if f.get("target_zone") and target["zone_code"] not in f["target_zone"]:
        return False
    if f.get("q"):
        needle = f["q"].strip().lower()
        if not any(needle in (row[k] or "").lower() for k in SEARCH_FIELDS):
            return False
    return True


def _sort_key(field: str) -> Callable[[dict[str, Any]], Any]:
    zone_rank = {z: i for i, z in enumerate(ZONE_ORDER)}

    def name_of(key: str) -> Callable[[dict[str, Any]], Any]:
        return lambda r: (r[key] or {}).get("name")

    def cur(key: str) -> Callable[[dict[str, Any]], Any]:
        return lambda r: (r["current"] or {}).get(key)

    getters: dict[str, Callable[[dict[str, Any]], Any]] = {
        "code": lambda r: code_number(r["code"]),
        "name": lambda r: r["name"].lower(),
        "score": cur("score"),
        "priority": cur("priority_code"),
        "level": cur("level"),
        "probability": cur("probability_code"),
        "zone": lambda r: zone_rank.get((r["current"] or {}).get("zone_code") or ""),
        "category": name_of("category"),
        "source": name_of("source"),
        "status": name_of("status"),
        "origin": name_of("origin"),
        "owner": lambda r: (r["owner_text"] or "").lower() or None,
        "updated_at": lambda r: r["updated_at"],
        "target_due": lambda r: r["target"]["due"],
    }
    return getters[field]


async def list_risks(
    session: AsyncSession,
    contour: str,
    filters: dict[str, Any],
    loaded: Iterable[rm.Risk] | None = None,
) -> dict[str, Any]:
    """Реестр (FR-R-01): все риски контура одним проходом (до 1000 записей), фильтры,
    поиск и сортировка в памяти. deleted: exclude | include | only. loaded — уже
    загруженные риски контура (все, в т.ч. удалённые) вместо выборки."""
    deleted = filters.get("deleted", "exclude")
    if loaded is not None:
        keep = {"exclude": False, "only": True}.get(deleted)
        risks = [r for r in loaded if keep is None or (r.deleted_at is not None) == keep]
    else:
        stmt = select(rm.Risk).where(rm.Risk.contour == contour)
        if deleted == "exclude":
            stmt = stmt.where(rm.Risk.deleted_at.is_(None))
        elif deleted == "only":
            stmt = stmt.where(rm.Risk.deleted_at.is_not(None))
        risks = list((await session.execute(stmt)).scalars())
    refs = await _refs(session, contour)
    rows = [row for row in (_row(r, refs) for r in risks) if _matches(row, filters)]
    sort = filters.get("sort") or "code"
    desc = sort.startswith("-")
    getter = _sort_key(sort.lstrip("-"))
    code_key = _sort_key("code")
    rows.sort(key=code_key)
    present = [r for r in rows if getter(r) is not None]
    absent = [r for r in rows if getter(r) is None]
    present.sort(key=getter, reverse=desc)
    rows = present + absent  # пустые значения — в конце при любом направлении
    offset, limit = filters.get("offset") or 0, filters.get("limit")
    page = rows[offset : offset + limit if limit else None]
    return {"total": len(rows), "items": page}


# ---------- карточка ----------


async def _history(session: AsyncSession, risk: rm.Risk, refs: _Refs) -> list[dict[str, Any]]:
    rows = list(
        (
            await session.execute(
                select(rm.RiskAssessment)
                .where(
                    rm.RiskAssessment.contour == risk.contour,
                    rm.RiskAssessment.risk_id == risk.id,
                )
                .order_by(rm.RiskAssessment.assessed_at.desc(), rm.RiskAssessment.id.desc())
            )
        ).scalars()
    )
    who = await logins(session, (a.assessed_by for a in rows))
    return [
        {
            **_eval(a, refs),
            "id": a.id,
            "assessed_at": a.assessed_at,
            "assessed_by": who.get(a.assessed_by) if a.assessed_by else None,
            "version_id": a.version_id,
            "version_number": refs.versions.get(a.version_id),
            "consequence_codes": list(a.consequence_codes or []),
            "justification": a.justification,
            "channel": a.channel,
        }
        for a in rows
    ]


def legal_entity_out(e: rm.LegalEntity) -> dict[str, Any]:
    return {
        "id": e.id,
        "name": e.name,
        "sort": e.sort,
        "coefficient": e.coefficient,
        "is_active": e.is_active,
    }


async def list_legal_entities(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Юрлица контура по порядку (sort, затем id)."""
    rows = await session.execute(
        select(rm.LegalEntity)
        .where(rm.LegalEntity.contour == contour)
        .order_by(rm.LegalEntity.sort, rm.LegalEntity.id)
    )
    return [legal_entity_out(e) for e in rows.scalars()]


def record_brief(r: rm.CommitteeRecord) -> dict[str, Any]:
    return {
        "id": r.id,
        "code": r.code,
        "meeting_id": r.meeting_id,
        "event": r.event,
        "status": r.status,
        "priority_code": r.priority_code,
    }


def flag_out(f: rm.DataQualityFlag) -> dict[str, Any]:
    return {
        "id": f.id,
        "entity": f.entity,
        "entity_key": f.entity_key,
        "field": f.field,
        "kind": f.kind,
        "text": f.text,
        "from_import": f.import_id is not None,
        "created_at": f.created_at,
        "risk_code": f.entity_key if f.entity == "risk" else None,
    }


async def get_card(session: AsyncSession, contour: str, code: str) -> dict[str, Any]:
    risk = await risk_by_code(session, contour, code)
    refs = await _refs(session, contour, risk.id)
    rid, s = risk.id, session
    out = _row(risk, refs)
    out["history"] = await _history(s, risk, refs)

    record = await get_in(s, rm.CommitteeRecord, contour, risk.accepted_record_id)
    meeting = await get_in(s, rm.CommitteeMeeting, contour, risk.accepted_meeting_id)
    out["decision_record"] = record_brief(record) if record else None
    out["decision_meeting"] = (
        {
            "id": meeting.id,
            "meeting_date": meeting.meeting_date,
            "protocol_ref": meeting.protocol_ref,
        }
        if meeting
        else None
    )
    out["deleted_by"] = (
        (await logins(s, [risk.deleted_by])).get(risk.deleted_by) if risk.deleted_by else None
    )

    actions = await s.execute(
        select(rm.Action, rm.ActionType.name)
        .join(rm.ActionRisk, rm.ActionRisk.action_id == rm.Action.id)
        .outerjoin(rm.ActionType, rm.ActionType.id == rm.Action.action_type_id)
        .where(
            rm.Action.contour == contour,
            rm.ActionRisk.risk_id == rid,
            rm.Action.merged_into_id.is_(None),
        )
        .order_by(rm.Action.code)
    )
    on = risk_actions.today()
    out["actions"] = [
        {
            "id": a.id,
            "code": a.code,
            "name": a.name,
            "status": a.status,
            "origin": a.origin,
            "action_type": type_name,
            "responsible_text": a.responsible_text,
            "responsible_position_key": a.responsible_position_key,
            "due_plan": a.due_plan,
            "overdue": is_overdue(a.due_plan, a.status, on),
        }
        for a, type_name in actions.all()
    ]
    kri = await s.execute(
        select(rm.Kri).where(rm.Kri.contour == contour, rm.Kri.risk_id == rid).order_by(rm.Kri.sort)
    )
    out["kri"] = [
        {
            "id": k.id,
            "name": k.name,
            "formula": k.formula,
            "source": k.source,
            "period": k.period,
            "sort": k.sort,
        }  # fmt: skip
        for k in kri.scalars()
    ]
    items = await s.execute(
        select(rm.ChecklistItem, rm.ChecklistArea.name)
        .join(rm.ChecklistItemRisk, rm.ChecklistItemRisk.item_id == rm.ChecklistItem.id)
        .outerjoin(rm.ChecklistArea, rm.ChecklistArea.id == rm.ChecklistItem.area_id)
        .where(rm.ChecklistItem.contour == contour, rm.ChecklistItemRisk.risk_id == rid)
        .order_by(rm.ChecklistItem.number)
    )
    out["checklist_items"] = [
        {
            "id": i.id,
            "number": i.number,
            "grade_code": i.grade_code,
            "area": area,
            "violation": i.violation,
        }  # fmt: skip
        for i, area in items.all()
    ]
    rule_nos = set(
        (
            await s.execute(
                select(rm.GradeRuleRisk.rule_no).where(
                    rm.GradeRuleRisk.contour == contour, rm.GradeRuleRisk.risk_id == rid
                )
            )
        ).scalars()
    )
    rules = refs.method.rules if refs.method else []
    out["grade_rules"] = [
        {"rule_no": r.sort, "grade_code": r.grade_code, "source": r.source, "trigger": r.trigger}
        for r in rules
        if r.sort in rule_nos
    ]
    numbers = list(
        (
            await s.execute(
                select(rm.RiskProcess.process_number)
                .where(rm.RiskProcess.contour == contour, rm.RiskProcess.risk_id == rid)
                .order_by(rm.RiskProcess.process_number)
            )
        ).scalars()
    )
    names = dict(
        (
            await s.execute(
                select(Process.number, Process.name).where(
                    Process.contour == contour, Process.number.in_(numbers)
                )
            )
        ).all()
    )
    origins = dict(
        (
            await s.execute(
                select(rm.RiskProcess.process_number, rm.RiskProcess.origin).where(
                    rm.RiskProcess.contour == contour, rm.RiskProcess.risk_id == rid
                )
            )
        ).all()
    )
    out["processes"] = [
        {
            "number": n,
            "name": names.get(n),
            "status": "linked" if n in names else "gap",
            "origin": origins.get(n, "file"),
        }
        for n in numbers
    ]
    vnd = await s.execute(
        select(rm.Vnd)
        .join(rm.RiskVnd, rm.RiskVnd.vnd_id == rm.Vnd.id)
        .where(rm.Vnd.contour == contour, rm.RiskVnd.risk_id == rid)
        .order_by(rm.Vnd.source_key)
    )
    out["vnd"] = [
        {"id": v.id, "code": v.code, "name": v.name, "status": v.status} for v in vnd.scalars()
    ]
    entities = await s.execute(
        select(rm.LegalEntity)
        .join(rm.RiskLegalEntity, rm.RiskLegalEntity.legal_entity_id == rm.LegalEntity.id)
        .where(rm.LegalEntity.contour == contour, rm.RiskLegalEntity.risk_id == rid)
        .order_by(rm.LegalEntity.sort, rm.LegalEntity.id)
    )
    out["legal_entities"] = [legal_entity_out(e) for e in entities.scalars()]
    flags = await s.execute(
        select(rm.DataQualityFlag)
        .where(
            rm.DataQualityFlag.contour == contour,
            rm.DataQualityFlag.entity == "risk",
            rm.DataQualityFlag.entity_key == risk.code,
        )
        .order_by(rm.DataQualityFlag.field, rm.DataQualityFlag.id)
    )
    out["flags"] = [flag_out(f) for f in flags.scalars()]
    questions = await s.execute(
        select(rm.CalibrationQuestion)
        .join(rm.QuestionRisk, rm.QuestionRisk.question_id == rm.CalibrationQuestion.id)
        .where(rm.CalibrationQuestion.contour == contour, rm.QuestionRisk.risk_id == rid)
        .order_by(rm.CalibrationQuestion.number)
    )
    out["questions"] = [
        {"id": q.id, "number": q.number, "question": q.question, "status": q.status}
        for q in questions.scalars()
    ]
    records = await s.execute(
        select(rm.CommitteeRecord)
        .where(
            rm.CommitteeRecord.contour == contour,
            rm.CommitteeRecord.risk_id == rid,
            rm.CommitteeRecord.deleted_at.is_(None),
        )
        .order_by(rm.CommitteeRecord.code)
    )
    out["committee_records"] = [record_brief(r) for r in records.scalars()]
    return out


# ---------- оценка ----------


def _summary(a: rm.RiskAssessment | None) -> str | None:
    return None if a is None else f"{a.priority_code}/{a.score}/{a.zone_code or '—'}"


async def _assess(
    session: AsyncSession,
    contour: str,
    risk: rm.Risk,
    method: Loaded,
    data: dict[str, Any],
    jr: Journal,
    user: User,
    *,
    channel: str = "ui",
    comment: str | None = None,
) -> rm.RiskAssessment:
    """Новая запись истории оценки; channel — ui (интерфейс) или file (обратная загрузка
    выгрузки), comment — пометка в журнале."""
    types = {t.code: t for t in method.types if t.is_active}
    wanted = list(dict.fromkeys(c.strip().upper() for c in data["consequence_types"]))
    unknown = [c for c in wanted if c not in types]
    if unknown:
        raise AppError(422, "Неизвестные типы последствий: " + ", ".join(unknown))
    prob = data["probability_code"].strip().upper()
    if prob not in method.ranks:
        raise AppError(422, f"Вероятность {prob} отсутствует в шкале методологии")
    level = int(data["level"])
    ev = evaluate(level, prob, method.ranks, method.cell_zones)
    zone_ids = {z.code: z.id for z in method.zones}
    codes = [t.code for t in method.types if t.code in wanted]

    prev = (await current_assessments(session, contour, [risk.id])).get(risk.id)
    old_codes = (await _risk_types(session, contour, risk.id)).get(risk.id, [])
    new = rm.RiskAssessment(
        contour=contour,
        risk_id=risk.id,
        version_id=method.version.id,
        assessed_by=user.id,
        level=level,
        probability_code=prob,
        priority_code=ev.priority_code,
        score=ev.score,
        zone_id=zone_ids.get(ev.zone_code) if ev.zone_code else None,
        zone_code=ev.zone_code,
        justification=data["justification"].strip(),
        channel=channel,
        consequence_codes=codes,
    )
    session.add(new)
    await session.execute(
        delete(rm.RiskConsequenceType).where(
            rm.RiskConsequenceType.contour == contour, rm.RiskConsequenceType.risk_id == risk.id
        )
    )
    session.add_all(
        rm.RiskConsequenceType(risk_id=risk.id, consequence_type_id=types[c].id, contour=contour)
        for c in codes
    )
    note = comment or f"оценка в интерфейсе, методология v{method.version.number}"
    jr.add("risk_assessment", risk.code, "assessment", _summary(prev), _summary(new), note)
    if old_codes != codes:
        jr.add("risk", risk.code, "consequence_types", old_codes, codes, comment)
    await session.flush()
    # «Принят» без решения, ушедший из зелёной зоны, -> «В работе» (FR-R-06)
    await revoke_acceptance(session, contour, {risk.id: ev.zone_code}, jr)
    # правила зоны к плану мероприятий (FR-A-04) и задача «Переоценить риск» (FR-A-07)
    await risk_actions.refresh_plan_flags(session, contour, [risk.id])
    await risk_actions.close_reassess(session, contour, risk, jr, user)
    risk.updated_at = cast(Any, func.now())
    return new


async def add_assessment(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    risk = await risk_by_code(session, contour, code, alive=True)
    method = await active_methodology(session, contour)
    jr = Journal(session, contour, user)
    new = await _assess(session, contour, risk, method, data, jr, user)
    await session.commit()
    await session.refresh(new)
    refs = await _refs(session, contour, risk.id)
    return next(h for h in await _history(session, risk, refs) if h["id"] == new.id)


async def hints(
    session: AsyncSession,
    contour: str,
    types: list[str],
    level: int | None,
    probability: str | None,
) -> dict[str, Any]:
    m = await active_methodology(session, contour)
    active = [t for t in m.types if t.is_active]
    chosen = {c.strip().upper() for c in types} & {t.code for t in active} or {
        t.code for t in active
    }
    preview = None
    prob = (probability or "").strip().upper()
    if level is not None and prob in m.ranks:
        ev = evaluate(level, prob, m.ranks, m.cell_zones)
        zone = next((z for z in m.zones if z.code == ev.zone_code), None)
        preview = {
            "level": level,
            "probability_code": prob,
            "priority_code": ev.priority_code,
            "score": ev.score,
            "zone_code": ev.zone_code,
            "zone_name": zone.name if zone else None,
            "zone_color": zone.color if zone else None,
        }
    order = {t.code: t.sort for t in active}
    return {
        "version_id": m.version.id,
        "version_number": m.version.number,
        "types": [{"code": t.code, "name": t.name} for t in active],
        "levels": [
            {
                "level": lv.level,
                "name": lv.name,
                "criteria": [
                    {"type_code": c.type_code, "text": c.text}
                    for c in sorted(m.criteria, key=lambda c: order.get(c.type_code, 0))
                    if c.level == lv.level and c.type_code in chosen
                ],
            }
            for lv in m.levels
            if level is None or lv.level == level
        ],
        "fin_thresholds": [
            {"level": f.level, "min_rub": f.min_rub, "max_rub": f.max_rub, "text": f.text}
            for f in m.fin
        ],
        "probability": [
            {
                "code": p.code,
                "rank": p.rank,
                "definition": p.definition,
                "application_rule": p.application_rule,
            }  # fmt: skip
            for p in m.probability
        ],
        "preview": preview,
    }


# ---------- статусы ----------


async def _change_status(
    session: AsyncSession,
    contour: str,
    risk: rm.Risk,
    data: dict[str, Any],
    statuses: dict[int, rm.RiskStatus],
    zone: tuple[str | None, str | None],
    jr: Journal,
) -> None:
    """Смена статуса с правилами FR-R-06; zone — (код, название) текущей оценки."""
    status = statuses.get(data["status_id"])
    if status is None:
        raise AppError(422, "Статус риска не найден")
    kind = status_kind(status.name)
    reason = (data.get("status_reason") or "").strip() or None
    if kind == STATUS_CLOSED and reason is None:
        raise AppError(422, CLOSE_REASON)
    record: rm.CommitteeRecord | None = None
    meeting: rm.CommitteeMeeting | None = None
    if kind == STATUS_ACCEPTED:
        if data.get("decision_record_code"):
            rcode = record_code(data["decision_record_code"])
            record = await session.scalar(
                select(rm.CommitteeRecord).where(
                    rm.CommitteeRecord.contour == contour,
                    rm.CommitteeRecord.code == rcode,
                    rm.CommitteeRecord.deleted_at.is_(None),
                )
            )
            if record is None:
                raise AppError(422, f"Запись комитета {rcode} не найдена")
            if record.risk_id != risk.id:
                raise AppError(422, f"Запись комитета {rcode} относится к другому риску")
        if data.get("decision_meeting_id") is not None:
            meeting = await get_in(
                session, rm.CommitteeMeeting, contour, data["decision_meeting_id"]
            )
            if meeting is None:
                raise AppError(422, "Заседание комитета не найдено")
        has_decision = (
            record is not None
            or meeting is not None
            or risk.accepted_record_id is not None
            or risk.accepted_meeting_id is not None
        )
        if acceptance_needs_decision(zone[0]) and not has_decision:
            raise AppError(422, ACCEPT_DECISION.format(code=risk.code, zone=zone[1] or "без зоны"))
    old_status = statuses.get(risk.status_id) if risk.status_id else None
    old_kind = status_kind(old_status.name) if old_status else None
    if risk.status_id != status.id:
        jr.add("risk", risk.code, "status", old_status.name if old_status else None, status.name)
        risk.status_id = status.id
    if reason is not None or kind == STATUS_CLOSED:
        jr.apply("risk", risk.code, risk, {"status_reason": reason})
    elif old_kind == STATUS_CLOSED:  # уход из «Закрыт» — причина закрытия снимается
        jr.apply("risk", risk.code, risk, {"status_reason": None})
    new_record = (
        record.id if record else (risk.accepted_record_id if kind == STATUS_ACCEPTED else None)
    )
    new_meeting = (
        meeting.id if meeting else (risk.accepted_meeting_id if kind == STATUS_ACCEPTED else None)
    )
    if new_record != risk.accepted_record_id:
        old = await get_in(session, rm.CommitteeRecord, contour, risk.accepted_record_id)
        jr.add("risk", risk.code, "decision_record", old.code if old else None,
               record.code if record else None)  # fmt: skip
        risk.accepted_record_id = new_record
    if new_meeting != risk.accepted_meeting_id:
        jr.add("risk", risk.code, "decision_meeting", risk.accepted_meeting_id, new_meeting)
        risk.accepted_meeting_id = new_meeting


async def _statuses(session: AsyncSession, contour: str) -> dict[int, rm.RiskStatus]:
    await ensure_statuses(session, contour)
    rows = await session.execute(select(rm.RiskStatus).where(rm.RiskStatus.contour == contour))
    return {s.id: s for s in rows.scalars()}


def _zone_of(
    a: rm.RiskAssessment | None, zones: dict[int, rm.Zone]
) -> tuple[str | None, str | None]:
    if a is None:
        return None, None
    zone = zones.get(a.zone_id) if a.zone_id is not None else None
    return a.zone_code, zone.name if zone else a.zone_code


# ---------- создание, правка, удаление ----------


def _apply_fields(
    jr: Journal, risk: rm.Risk, values: dict[str, Any], dicts: dict[str, dict[int, str]]
) -> list[str]:
    changed = []
    for fld, new in values.items():
        old = getattr(risk, fld)
        if old == new:
            continue
        setattr(risk, fld, new)
        if fld in DICT_FIELDS:
            names = dicts[fld]
            jr.add("risk", risk.code, DICT_FIELDS[fld][0], names.get(old) if old else None,
                   names.get(new) if new else None)  # fmt: skip
        else:
            jr.add("risk", risk.code, fld, old, new)
        changed.append(fld)
    return changed


def _flag_texts(
    risk: rm.Risk, changed: Iterable[str], dicts: dict[str, dict[int, str]]
) -> dict[str, str | None]:
    texts: dict[str, str | None] = {}
    for fld in changed:
        if fld in TEXT_FLAGS:
            texts[TEXT_FLAGS[fld]] = getattr(risk, fld)
        elif fld in DICT_FIELDS:
            value = getattr(risk, fld)
            texts[DICT_FIELDS[fld][0]] = dicts[fld].get(value) if value else None
    return texts


async def _refresh_risk_flags(
    session: AsyncSession,
    contour: str,
    risk: rm.Risk,
    changed: Iterable[str],
    dicts: dict[str, dict[int, str]],
) -> None:
    await refresh_flags(session, contour, "risk", risk.code, _flag_texts(risk, changed, dicts))


def _check_decision(values: dict[str, Any]) -> None:
    decision = values.get("decision_record_code") or values.get("decision_meeting_id") is not None
    if decision and values.get("status_id") is None:
        raise AppError(422, "Решение комитета указывается вместе со статусом «Принят» (status_id)")


def _clean(data: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k, v in data.items():
        if isinstance(v, str):
            v = v.strip() or None
        if k == "target_probability_code" and v:
            v = v.upper()
        out[k] = v
    return out


async def _validate(session: AsyncSession, contour: str, data: dict[str, Any]) -> None:
    for fld, label in REQUIRED.items():
        if fld in data and data[fld] is None:
            raise AppError(422, f"Поле «{label}» обязательно")
    for fld in ("source_id", "category_id", "origin_id"):
        if fld in data:
            await _check_dict(session, contour, fld, data[fld])
    keys = list(data.get("control_position_keys") or [])
    if data.get("owner_position_key"):
        keys.append(data["owner_position_key"])
    await _check_positions(session, contour, keys)


async def create_risk(session: AsyncSession, contour: str, data: dict[str, Any], user: User) -> str:
    method = await active_methodology(session, contour)
    assessment = data.pop("assessment")
    values = _clean(data)
    await _validate(session, contour, values)
    statuses = await ensure_statuses(session, contour)
    await code_lock(session, contour, "risk")
    rows = (
        await session.execute(select(rm.Risk.code, rm.Risk.sort).where(rm.Risk.contour == contour))
    ).all()
    code = next_code((c for c, _ in rows), RISK_PREFIX, RISK_WIDTH)
    risk = rm.Risk(
        contour=contour,
        code=code,
        sort=max((s for _, s in rows), default=0) + 1,
        status_id=statuses[STATUS_OPEN].id,
        control_position_keys=values.pop("control_position_keys", None) or [],
        **values,
    )
    # должности, выбранные при создании, — ручной выбор (досопоставление их не меняет)
    risk.owner_position_origin = "manual" if risk.owner_position_key else None
    risk.control_positions_manual = list(risk.control_position_keys)
    session.add(risk)
    await session.flush()
    jr = Journal(session, contour, user)
    jr.add("risk", code, "created", None, risk.name)
    await _assess(session, contour, risk, method, assessment, jr, user)
    dicts = await _dict_names(session, contour)
    await _refresh_risk_flags(session, contour, risk, [*TEXT_FLAGS, *DICT_FIELDS], dicts)
    await session.commit()
    log.info("risk_created", extra={"contour": contour, "risk": code})
    return code


async def patch_risk(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> None:
    risk = await risk_by_code(session, contour, code, alive=True)
    values = _clean(data)
    _check_decision(values)
    await _validate(session, contour, values)
    jr = Journal(session, contour, user)
    if values.get("status_id") is not None:
        statuses = await _statuses(session, contour)
        current = (await current_assessments(session, contour, [risk.id])).get(risk.id)
        zone = _zone_of(current, await zones_by_id(session, contour))
        await _change_status(session, contour, risk, values, statuses, zone, jr)
    elif "status_reason" in values:
        jr.apply("risk", risk.code, risk, {"status_reason": values["status_reason"]})
    dicts = await _dict_names(session, contour)
    plain = {k: v for k, v in values.items() if k in PLAIN_FIELDS}
    if "control_position_keys" in plain:
        plain["control_position_keys"] = list(plain["control_position_keys"] or [])
    manual_choice(risk, plain)
    changed = _apply_fields(jr, risk, plain, dicts)
    status_set = ["status_id"] if values.get("status_id") is not None else []
    await _refresh_risk_flags(session, contour, risk, [*changed, *status_set], dicts)
    if status_set:  # «Закрыт» снимает флаг «Нет плана», уход из него — пересчитывает
        await risk_actions.refresh_plan_flags(session, contour, [risk.id])
    if jr.entries:
        risk.updated_at = cast(Any, func.now())
    await session.commit()


async def delete_risk(
    session: AsyncSession, contour: str, code: str, reason: str, user: User
) -> None:
    risk = await risk_by_code(session, contour, code, alive=True)
    reason = reason.strip()
    if not reason:
        raise AppError(422, "Укажите причину удаления риска")
    risk.deleted_at = cast(Any, func.now())
    risk.deleted_by = user.id
    risk.deleted_reason = reason
    Journal(session, contour, user).add("risk", risk.code, "deleted", None, reason)
    await session.commit()
    log.info("risk_deleted", extra={"contour": contour, "risk": risk.code})


# ---------- массовые операции ----------


async def bulk(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Одна транзакция: при ошибке у любого риска ничего не меняется (422 со списком)."""
    _check_decision(data)
    risks = await risks_by_codes(session, contour, data["codes"])
    values = _clean({k: data[k] for k in ("owner_text", "owner_position_key") if k in data})
    if "owner_text" in values and values["owner_text"] is None:
        raise AppError(422, "Поле «владелец» обязательно")
    await _validate(session, contour, values)
    entity_ids = data.get("legal_entity_ids")
    entity_names = await _check_entities(session, contour, entity_ids) if entity_ids else {}
    jr = Journal(session, contour, user)
    dicts = await _dict_names(session, contour)
    statuses = await _statuses(session, contour) if data.get("status_id") is not None else {}
    current = await current_assessments(session, contour, [r.id for r in risks.values()])
    zones = await zones_by_id(session, contour)
    links: dict[int, list[int]] = defaultdict(list)
    if entity_ids is not None:
        rows = await session.execute(
            select(rm.RiskLegalEntity.risk_id, rm.RiskLegalEntity.legal_entity_id).where(
                rm.RiskLegalEntity.contour == contour,
                rm.RiskLegalEntity.risk_id.in_([r.id for r in risks.values()]),
            )
        )
        for rid, eid in rows.all():
            links[rid].append(eid)
        all_names = dict(
            (
                await session.execute(
                    select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                        rm.LegalEntity.contour == contour
                    )
                )
            ).all()
        )
    errors: list[dict[str, str]] = []
    changed_risks = 0
    flag_texts: dict[str, dict[str, str | None]] = {}
    for risk in risks.values():
        before = jr.entries
        manual_choice(risk, values)
        changed = _apply_fields(jr, risk, values, dicts)
        if data.get("status_id") is not None:
            try:
                zone = _zone_of(current.get(risk.id), zones)
                await _change_status(session, contour, risk, data, statuses, zone, jr)
            except AppError as exc:
                errors.append({"code": risk.code, "message": exc.detail})
                continue
            changed.append("status_id")
        flag_texts[risk.code] = _flag_texts(risk, changed, dicts)
        if entity_ids is not None and sorted(links[risk.id]) != sorted(entity_ids):
            old = sorted(all_names.get(i, str(i)) for i in links[risk.id])
            new = sorted(entity_names[i] for i in entity_ids)
            await session.execute(
                delete(rm.RiskLegalEntity).where(
                    rm.RiskLegalEntity.contour == contour, rm.RiskLegalEntity.risk_id == risk.id
                )
            )
            session.add_all(
                rm.RiskLegalEntity(risk_id=risk.id, legal_entity_id=i, contour=contour)
                for i in dict.fromkeys(entity_ids)
            )
            jr.add("risk", risk.code, "legal_entities", old or "все", new or "все")
        if jr.entries > before:
            changed_risks += 1
            risk.updated_at = cast(Any, func.now())
    if not errors:
        await refresh_flags_many(session, contour, "risk", flag_texts)  # пакетом
        if data.get("status_id") is not None:
            ids = [r.id for r in risks.values()]
            await risk_actions.refresh_plan_flags(session, contour, ids)
    if errors:
        await session.rollback()
        raise AppError(
            422,
            "Операция не выполнена: " + "; ".join(f"{e['code']}: {e['message']}" for e in errors),
            extra={"errors": errors},
        )
    await session.commit()
    log.info(
        "risk_bulk",
        extra={
            "contour": contour,
            "risks": len(risks),
            "changed": changed_risks,
            "entries": jr.entries,
        },  # fmt: skip
    )
    return {"risks": len(risks), "changed": changed_risks, "journal_entries": jr.entries}


# ---------- флаги и журнал ----------


async def list_flags(
    session: AsyncSession,
    contour: str,
    kind: str | None,
    entity: str | None,
    risk_code: str | None,
) -> list[dict[str, Any]]:
    """Открытые пометки качества контура; пометки удалённых рисков не показываются."""
    f = rm.DataQualityFlag
    stmt = select(f).where(f.contour == contour)
    if kind:
        stmt = stmt.where(f.kind == kind)
    if entity:
        stmt = stmt.where(f.entity == entity)
    if risk_code:
        stmt = stmt.where(f.entity == "risk", f.entity_key == normalize_code(risk_code, "R-", 2))
    deleted = select(rm.Risk.code).where(
        rm.Risk.contour == contour, rm.Risk.deleted_at.is_not(None)
    )
    stmt = stmt.where(or_(f.entity != "risk", f.entity_key.not_in(deleted)))
    rows = list((await session.execute(stmt)).scalars())
    rows.sort(key=lambda x: (x.entity, code_number(x.entity_key), x.entity_key, x.field, x.id))
    return [flag_out(x) for x in rows]


async def journal(
    session: AsyncSession, contour: str, code: str, limit: int
) -> list[dict[str, Any]]:
    """Журнал риска и связанных объектов: записи комитета, вопросы, позиции чек-листа."""
    risk = await risk_by_code(session, contour, code)
    rid = risk.id
    # записи комитета — по id (ключ журнала «K-NNN#id»), включая удалённые
    records = [
        record_key(code, rec_id)
        for code, rec_id in (
            await session.execute(
                select(rm.CommitteeRecord.code, rm.CommitteeRecord.id).where(
                    rm.CommitteeRecord.contour == contour, rm.CommitteeRecord.risk_id == rid
                )
            )
        ).all()
    ]
    questions = (
        select(func.cast(rm.CalibrationQuestion.number, ChangeLog.entity_key.type))
        .join(rm.QuestionRisk, rm.QuestionRisk.question_id == rm.CalibrationQuestion.id)
        .where(rm.CalibrationQuestion.contour == contour, rm.QuestionRisk.risk_id == rid)
    )
    items = (
        select(func.cast(rm.ChecklistItem.number, ChangeLog.entity_key.type))
        .join(rm.ChecklistItemRisk, rm.ChecklistItemRisk.item_id == rm.ChecklistItem.id)
        .where(rm.ChecklistItem.contour == contour, rm.ChecklistItemRisk.risk_id == rid)
    )
    c = ChangeLog
    rows = await session.execute(
        select(c, User.login)
        .outerjoin(User, User.id == c.user_id)
        .where(
            c.contour == contour,
            or_(
                and_(c.entity.in_(RISK_LOG_ENTITIES), c.entity_key == risk.code),
                and_(c.entity == "risk_committee", c.entity_key.in_(records)),
                and_(c.entity == "risk_question", c.entity_key.in_(questions)),
                and_(c.entity == "risk_checklist", c.entity_key.in_(items)),
            ),
        )
        .order_by(c.ts.desc(), c.id.desc())
        .limit(limit)
    )
    return [
        {
            "id": e.id,
            "ts": e.ts,
            "user": login,
            "entity": e.entity,
            "entity_key": e.entity_key,
            "field": e.field,
            "old_value": e.old_value,
            "new_value": e.new_value,
            "comment": e.comment,
        }
        for e, login in rows.all()
    ]
