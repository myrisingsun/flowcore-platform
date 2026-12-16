"""Мероприятия и контроль исполнения (спринт 20, FR-A-01…08, 10, 11).

- Мероприятие M-NNNN: тип (справочник, смысл по названию), эффект, риски n:m, ответственный
  и соисполнители — должности контура, юрлица, сроки план/факт, бюджет, эскалация на ГД,
  доказательства (risk_evidence), подтверждение контролем, происхождение.
- Статусы и переходы — чистые функции app.domain.risk.actions; просрочка вычисляется.
- Правила зон (FR-A-04): нарушение — risks.plan_gaps (флаг «Нет плана»), пересчёт после
  правки мероприятий, оценок, публикации методологии и загрузок книги.
- «Неназначенные», массовое назначение, слияние дублей (слитая мера не удаляется).
- Задача «Переоценить риск» после подтверждения всех мер; «Мои задачи».

Все запросы фильтруются по контуру (ADR-08). Журнал — change_log (risk_action, ключ — код
M-NNNN; risk — у связанных рисков; risk_task). ФИО: свободные тексты (название, причины,
комментарии) с ФИО — 422; тексты из книги в ответах — с маскированием."""

import hashlib
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date
from typing import Any, NamedTuple, cast

from sqlalchemy import (
    ARRAY,
    Date,
    Integer,
    Numeric,
    any_,
    bindparam,
    case,
    delete,
    func,
    literal,
    literal_column,
    select,
    type_coerce,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import local_date, today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import ChangeLog, Position, User
from app.domain.risk import (
    code_number,
    contains_person_name,
    mask_person_names,
    next_code,
    normalize_code,
    normalize_text,
    public_text,
    status_kind,
)
from app.domain.risk.actions import (
    BASE_ACTION_TYPES,
    CANCELLED,
    CLOSED_STATUSES,
    CONFIRMED,
    DONE,
    FREQUENT_TRANSFERS,
    IN_PROGRESS,
    PLANNED,
    STATUS_LABELS,
    UNASSIGNED,
    DigestItem,
    MetricCounts,
    PlanFacts,
    TransitionFacts,
    ZoneRules,
    action_type_kind,
    all_confirmed,
    allowed_transitions,
    confirmation_error,
    frequent_transfers,
    is_overdue,
    max_zone,
    metrics_of,
    monthly_result_draft,
    overdue_days,
    plan_gaps,
    transition_error,
    zone_rules,
)
from app.domain.risk.matrix import STATUS_CLOSED
from app.services.risk_common import (
    Journal,
    code_lock,
    current_assessments,
    get_in,
    logins,
    record_code,
    risks_by_codes,
)
from app.services.risk_linking import PosInfo, active_starts, position_ref, positions_info

log = get_logger(__name__)

ACTION = "risk_action"
TASK = "risk_task"
PREFIX, WIDTH = "M-", 4
ACTION_NOT_FOUND = "Мероприятие не найдено"
TASK_NOT_FOUND = "Задача не найдена"
NAMES_FORBIDDEN = "Текст содержит ФИО — укажите должность или опишите без ФИО"
MERGED = "Мероприятие {code} слито с {target} — изменения в мероприятии {target}"
RESCHEDULE = (
    "Срок уже назначен: перенос — POST /risk/actions/{code}/reschedule с причиной (FR-A-05)"
)
REASSESS_NOTE = "все мероприятия риска подтверждены — переоцените риск"
REASSESS_VOID = "условие не выполняется"
NO_RESPONSIBLE = "Без ответственного"
NO_OWNER = "Должность владельца не указана"


def action_code(value: str) -> str:
    """Код мероприятия: «m-7» -> «M-0007»."""
    return normalize_code(value, PREFIX, WIDTH)


def today() -> date:
    """Сегодня для сервисов — по часовому поясу сервиса (домен получает дату аргументом)."""
    return today_local()


def no_names(*texts: str | None) -> None:
    """Свободные тексты (название, причины, комментарии) без ФИО — иначе 422."""
    if any(contains_person_name(t) for t in texts):
        raise AppError(422, NAMES_FORBIDDEN)


def _clean(value: Any) -> Any:
    return (value.strip() or None) if isinstance(value, str) else value


def _hash(text: str) -> str:
    return hashlib.sha256(normalize_text(text).encode()).hexdigest()


# ---------- справочник типов ----------


async def ensure_action_types(session: AsyncSession, contour: str) -> dict[int, rm.ActionType]:
    """Типы мероприятий контура (FR-A-01); недостающие по смыслу базовые типы заводятся
    (превентивная, переложение — страхование / договор, разработка ВНД, решение комитета,
    реагирование). Названия — значения справочника, смысл — по началу названия."""
    rows = list(
        (
            await session.execute(
                select(rm.ActionType)
                .where(rm.ActionType.contour == contour)
                .order_by(rm.ActionType.sort, rm.ActionType.id)
            )
        ).scalars()
    )
    kinds = {action_type_kind(t.name) for t in rows}
    names = {t.name.lower() for t in rows}
    top = max((t.sort for t in rows), default=0)
    for kind, name in BASE_ACTION_TYPES:
        if kind not in kinds and name.lower() not in names:
            top += 1
            t = rm.ActionType(contour=contour, name=name, sort=top)
            session.add(t)
            rows.append(t)
    await session.flush()
    return {t.id: t for t in rows}


# ---------- справочные данные ----------


async def zone_rules_by_code(session: AsyncSession, contour: str) -> dict[str, ZoneRules]:
    """Требования зон к мероприятиям — по активной версии методологии (без неё — по
    последней версии контура); оранжевая и красная — всегда строгие."""
    vid = await session.scalar(
        select(rm.MethodologyVersion.id).where(
            rm.MethodologyVersion.contour == contour,
            rm.MethodologyVersion.status == "published",
        )
    )
    stmt = select(rm.Zone).where(rm.Zone.contour == contour)
    stmt = stmt.where(rm.Zone.version_id == vid) if vid else stmt.order_by(rm.Zone.version_id)
    out: dict[str, ZoneRules] = {}
    for z in (await session.execute(stmt)).scalars():
        out[z.code] = zone_rules(
            z.code,
            requires_plan=z.requires_plan,
            requires_deadline=z.requires_deadline,
            requires_control_confirmation=z.requires_control_confirmation,
        )
    return out


def rules_for(zone_code: str | None, by_code: dict[str, ZoneRules]) -> ZoneRules:
    return by_code.get(zone_code or "") or zone_rules(zone_code)


@dataclass
class Refs:
    """Всё для строк мероприятий: риски и их зоны, должности, юрлица, переносы,
    доказательства."""

    today: date
    types: dict[int, rm.ActionType]
    positions: dict[str, PosInfo]
    active: dict[str, list[date | None]]
    risks: dict[int, rm.Risk]
    zones: dict[int, str | None]  # risk_id -> текущая зона
    rules: dict[str, ZoneRules]
    action_risks: dict[int, list[int]]
    risk_actions: dict[int, list[int]]
    entities: dict[int, list[int]]
    entity_names: dict[int, str]
    risk_entities: dict[int, list[int]]
    transfers: dict[int, int]
    evidence: dict[int, list[rm.ActionEvidence]]
    codes: dict[int, str]  # id мероприятия -> код (для «слито с»)
    merged: dict[int, int]  # id слитого мероприятия -> id приёмника
    records: dict[int, str]  # id записи комитета -> K-NNN
    users: dict[uuid.UUID, str]
    # неудалённые риски мероприятия по порядку кодов: считаются один раз на мероприятие
    # (строка, зона, подтверждение, фильтры реестра); Refs живёт в пределах запроса
    _alive: dict[int, list[rm.Risk]] = field(default_factory=dict, repr=False)
    _confirm: dict[str | None, bool] = field(default_factory=dict, repr=False)  # по зоне

    def pos(self, key: str | None) -> dict[str, Any] | None:
        return position_ref(key, self.positions, self.active) if key else None

    def alive_risks(self, action_id: int) -> list[rm.Risk]:
        found = self._alive.get(action_id)
        if found is None:
            out = [self.risks[r] for r in self.action_risks.get(action_id, []) if r in self.risks]
            found = self._alive[action_id] = sorted(
                (r for r in out if r.deleted_at is None), key=lambda r: code_number(r.code)
            )
        return found

    def zone(self, action_id: int) -> str | None:
        return max_zone(self.zones.get(r.id) for r in self.alive_risks(action_id))

    def requires_confirmation(self, action_id: int) -> bool:
        return any(self._confirms(self.zones.get(r.id)) for r in self.alive_risks(action_id))

    def _confirms(self, zone_code: str | None) -> bool:
        found = self._confirm.get(zone_code)
        if found is None:
            found = self._confirm[zone_code] = rules_for(
                zone_code, self.rules
            ).requires_confirmation
        return found

    def control_keys(self, action_id: int) -> list[str]:
        keys: list[str] = []
        for r in self.alive_risks(action_id):
            keys += [k for k in r.control_position_keys or [] if k not in keys]
        return keys

    def entity_ids(self, action_id: int) -> list[int] | None:
        """Юрлица мероприятия: отмеченные явно; без отметок — применимость его рисков
        (None — ко всем юрлицам)."""
        own = self.entities.get(action_id)
        if own:
            return own
        ids: set[int] = set()
        for r in self.alive_risks(action_id):
            applies = self.risk_entities.get(r.id)
            if not applies:
                return None
            ids |= set(applies)
        return sorted(ids)

    def has_result(self, a: rm.Action) -> bool:
        return bool(a.result_comment) or bool(self.evidence.get(a.id))


async def load_refs(
    session: AsyncSession,
    contour: str,
    on: date | None = None,
    action_ids: list[int] | None = None,
    risk_ids: Iterable[int] = (),
    rows: bool = True,
) -> Refs:
    """Справочные данные строк мероприятий. action_ids — только этих мер: риски, оценки и
    применимость — только их рисков (и risk_ids), коды — этих мер, слитых в них и их
    приёмников; без action_ids — весь контур. rows=False — только связи «мера -> риски»,
    риски, зоны и правила зон (остальное пусто): для показателей без строк ответа
    (главная)."""
    ar = select(
        func.array_agg(rm.ActionRisk.action_id), func.array_agg(rm.ActionRisk.risk_id)
    ).where(rm.ActionRisk.contour == contour)
    ent = select(rm.ActionLegalEntity.action_id, rm.ActionLegalEntity.legal_entity_id).where(
        rm.ActionLegalEntity.contour == contour
    )
    tr = (
        select(rm.ActionDueChange.action_id, func.count())
        .where(rm.ActionDueChange.contour == contour)
        .group_by(rm.ActionDueChange.action_id)
    )
    ev = select(rm.ActionEvidence).where(rm.ActionEvidence.contour == contour)
    if action_ids is not None:
        ar = ar.where(rm.ActionRisk.action_id.in_(action_ids))
        ent = ent.where(rm.ActionLegalEntity.action_id.in_(action_ids))
        tr = tr.where(rm.ActionDueChange.action_id.in_(action_ids))
        ev = ev.where(rm.ActionEvidence.action_id.in_(action_ids))
    action_risks: dict[int, list[int]] = defaultdict(list)
    risk_actions: dict[int, list[int]] = defaultdict(list)
    # связи — одной строкой из двух массивов: на 20 000 мер в разы быстрее строки на связь
    aids, rids = (await session.execute(ar)).one()
    for aid, rid in zip(aids or [], rids or [], strict=True):
        action_risks[aid].append(rid)
    if rows or action_ids is not None:
        for aid, rid in zip(aids or [], rids or [], strict=True):
            risk_actions[rid].append(aid)
    rstmt = select(rm.Risk).where(rm.Risk.contour == contour)
    rent = select(rm.RiskLegalEntity.risk_id, rm.RiskLegalEntity.legal_entity_id).where(
        rm.RiskLegalEntity.contour == contour
    )
    wanted: list[int] | None = None
    if action_ids is not None:
        wanted = sorted(set(risk_actions) | set(risk_ids))
        rstmt = rstmt.where(rm.Risk.id.in_(wanted))
        rent = rent.where(rm.RiskLegalEntity.risk_id.in_(wanted))
    risks = {r.id: r for r in (await session.execute(rstmt)).scalars().all()}
    current = await current_assessments(session, contour, wanted)
    refs = Refs(
        today=on or today(),
        types={},
        positions={},
        active={},
        risks=risks,
        zones={rid: a.zone_code for rid, a in current.items()},
        rules=await zone_rules_by_code(session, contour),
        action_risks=action_risks,
        risk_actions=risk_actions,
        entities=defaultdict(list),
        entity_names={},
        risk_entities=defaultdict(list),
        transfers={},
        evidence=defaultdict(list),
        codes={},
        merged={},
        records={},
        users={},
    )
    if rows:
        await _row_refs(session, contour, action_ids, refs, ent, tr, ev, rent)
    return refs


async def _row_refs(
    session: AsyncSession,
    contour: str,
    action_ids: list[int] | None,
    refs: Refs,
    ent: Any,
    tr: Any,
    ev: Any,
    rent: Any,
) -> None:
    """Справочные данные только для строк ответа (load_refs): юрлица, переносы,
    доказательства, коды и слияния, записи комитета, типы, должности."""
    for aid, eid in (await session.execute(ent)).all():
        refs.entities[aid].append(eid)
    found: list[rm.ActionEvidence] = list(
        (await session.execute(ev.order_by(rm.ActionEvidence.id))).scalars()
    )
    for e in found:
        refs.evidence[e.action_id].append(e)
    for rid, eid in (await session.execute(rent)).all():
        refs.risk_entities[rid].append(eid)
    refs.entity_names = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()
    )
    cstmt = select(rm.Action.id, rm.Action.code, rm.Action.merged_into_id).where(
        rm.Action.contour == contour
    )
    if action_ids is not None:
        # коды этих мер, слитых в них и их приёмников (строки: «слито с», карточка: «слиты»)
        ids = bindparam("code_ids", action_ids, type_=ARRAY(Integer))
        into_ids = select(rm.Action.merged_into_id).where(rm.Action.id == any_(ids))
        cstmt = cstmt.where(
            (rm.Action.id == any_(ids))
            | (rm.Action.merged_into_id == any_(ids))
            | rm.Action.id.in_(into_ids.scalar_subquery())
        )
    for aid, code, into in await session.execute(cstmt):
        refs.codes[aid] = code
        if into is not None:
            refs.merged[aid] = into
    refs.records = dict(
        (
            await session.execute(
                select(rm.CommitteeRecord.id, rm.CommitteeRecord.code).where(
                    rm.CommitteeRecord.contour == contour
                )
            )
        ).all()
    )
    refs.types = {
        t.id: t
        for t in (
            await session.execute(select(rm.ActionType).where(rm.ActionType.contour == contour))
        ).scalars()
    }
    refs.positions = await positions_info(session, contour)
    refs.active = await active_starts(session, contour)
    refs.transfers = {aid: n for aid, n in (await session.execute(tr)).all()}
    user_ids = [e.uploaded_by for items in refs.evidence.values() for e in items]
    refs.users = await logins(session, user_ids)


def evidence_out(e: rm.ActionEvidence, users: dict[uuid.UUID, str]) -> dict[str, Any]:
    return {
        "id": e.id,
        "kind": e.kind,
        # ПДн: имя файла хранится как загружено, в выдаче ФИО маскированы
        "file_name": mask_person_names(e.file_name) if e.file_name else None,
        "content_type": e.content_type,
        "size_bytes": e.size_bytes,
        "url": e.url,
        "title": mask_person_names(e.title) if e.title else None,
        "uploaded_at": e.uploaded_at,
        "uploaded_by": users.get(e.uploaded_by) if e.uploaded_by else None,
    }


def action_row(a: rm.Action, refs: Refs) -> dict[str, Any]:
    t = refs.types.get(a.action_type_id) if a.action_type_id else None
    transfers = refs.transfers.get(a.id, 0)
    risks = refs.alive_risks(a.id)
    entity_ids = refs.entities.get(a.id, [])
    return {
        "id": a.id,
        "code": a.code,
        "name": mask_person_names(a.name),
        "purpose": mask_person_names(a.purpose) if a.purpose else None,
        "action_type": None
        if t is None
        else {"id": t.id, "name": t.name, "kind": action_type_kind(t.name)},
        "effect": a.effect,
        "status": a.status,
        "status_label": STATUS_LABELS.get(a.status, a.status),
        "origin": a.origin,
        "risks": [
            {
                "code": r.code,
                "name": r.name,
                "zone_code": refs.zones.get(r.id),
                "owner_position_key": r.owner_position_key,
            }
            for r in risks
        ],
        "zone_code": refs.zone(a.id),
        "responsible_position_key": a.responsible_position_key,
        "responsible_position": refs.pos(a.responsible_position_key),
        "responsible_text": public_text(a.responsible_text),
        "co_executors": [refs.pos(k) for k in a.co_executor_keys or []],
        "legal_entities": [
            {"id": i, "name": refs.entity_names.get(i, str(i))} for i in sorted(entity_ids)
        ],
        "due_plan": a.due_plan,
        "due_fact": a.due_fact,
        "overdue": is_overdue(a.due_plan, a.status, refs.today),
        "overdue_days": overdue_days(a.due_plan, a.status, refs.today),
        "transfers": transfers,
        "frequent_transfers": frequent_transfers(transfers),
        "budget": a.budget,
        "escalation": a.escalation,
        "result_comment": mask_person_names(a.result_comment) if a.result_comment else None,
        "evidence": [evidence_out(e, refs.users) for e in refs.evidence.get(a.id, [])],
        "requires_confirmation": refs.requires_confirmation(a.id),
        "confirmation": None
        if a.confirmed_at is None
        else {
            "position_key": a.confirmed_position_key,
            "position": refs.pos(a.confirmed_position_key),
            "confirmed_at": a.confirmed_at,
            "comment": mask_person_names(a.confirm_comment) if a.confirm_comment else None,
        },
        "cancel_reason": a.cancel_reason,
        "priority": a.priority,
        "committee_record_code": refs.records.get(a.committee_record_id)
        if a.committee_record_id
        else None,
        "vnd_id": a.vnd_id,
        "merged_into": refs.codes.get(a.merged_into_id) if a.merged_into_id else None,
        "merged_at": a.merged_at,
        "created_at": a.created_at,
        "updated_at": a.updated_at,
    }


# ---------- поиск ----------


async def get_action(
    session: AsyncSession, contour: str, code: str, *, alive: bool = False, lock: bool = False
) -> rm.Action:
    stmt = select(rm.Action).where(
        rm.Action.contour == contour, rm.Action.code == action_code(code)
    )
    if lock:
        stmt = stmt.with_for_update()
    a = await session.scalar(stmt)
    if a is None:
        raise AppError(404, ACTION_NOT_FOUND)
    if alive and a.merged_into_id is not None:
        target = await get_in(session, rm.Action, contour, a.merged_into_id)
        raise AppError(
            409, MERGED.format(code=a.code, target=target.code if target else "—"), title="Конфликт"
        )
    return a


async def _actions_by_codes(
    session: AsyncSession, contour: str, codes: Iterable[str]
) -> dict[str, rm.Action]:
    """Неслитые мероприятия по кодам; неизвестный или слитый код — 422 со списком."""
    wanted = list(dict.fromkeys(action_code(c) for c in codes))
    rows = (
        await session.execute(
            select(rm.Action)
            .where(rm.Action.contour == contour, rm.Action.code.in_(wanted))
            .with_for_update()
        )
    ).scalars()
    found = {a.code: a for a in rows if a.merged_into_id is None}
    missing = [c for c in wanted if c not in found]
    if missing:
        raise AppError(
            422,
            "Мероприятия не найдены или слиты: " + ", ".join(missing),
            extra={"codes": missing},
        )
    return {c: found[c] for c in wanted}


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


async def _check_entities(session: AsyncSession, contour: str, ids: list[int]) -> None:
    rows = await session.execute(
        select(rm.LegalEntity.id).where(
            rm.LegalEntity.contour == contour, rm.LegalEntity.id.in_(ids)
        )
    )
    missing = sorted(set(ids) - set(rows.scalars()))
    if missing:
        raise AppError(422, "Юрлица не найдены: " + ", ".join(map(str, missing)))


async def _check_type(session: AsyncSession, contour: str, type_id: int | None) -> None:
    if type_id is not None and await get_in(session, rm.ActionType, contour, type_id) is None:
        raise AppError(422, f"Тип мероприятия не найден: {type_id}")


# ---------- реестр исполнения (FR-A-10) ----------


# фильтры по справочным данным (юрлица, зона, риски и их владельцы) и поиск по
# маскированному названию — в Python (_matches); остальные — в SQL (_sql_filters)
_REF_FILTERS = ("legal_entity_id", "zone", "risk_code", "owner_position_key", "q")


def _transfers(contour: str) -> Any:
    """Подзапрос (action_id, n): число переносов срока мероприятий контура."""
    d = rm.ActionDueChange
    return (
        select(d.action_id, func.count().label("n"))
        .where(d.contour == contour)
        .group_by(d.action_id)
        .subquery()
    )


def _overdue(day: date) -> Any:
    """is_overdue в SQL: срок прошёл, мероприятие не выполнено, не подтверждено и не
    отменено."""
    a = rm.Action
    return a.due_plan.is_not(None) & (a.due_plan < day) & a.status.not_in(CLOSED_STATUSES)


def _sql_filters(
    stmt: Any, f: dict[str, Any], day: date, transfers: Any, positions: dict[str, PosInfo]
) -> Any:
    """Фильтры по колонкам мероприятия — в SQL: слитые, статус, происхождение,
    ответственный и его подразделение, просрочка, частые переносы. transfers — выражение
    числа переносов, positions — должности контура (positions_info)."""
    a = rm.Action
    merged = f.get("merged") or "exclude"
    if merged == "exclude":
        stmt = stmt.where(a.merged_into_id.is_(None))
    elif merged == "only":
        stmt = stmt.where(a.merged_into_id.is_not(None))
    if f.get("status"):
        stmt = stmt.where(a.status.in_(f["status"]))
    if f.get("origin"):
        stmt = stmt.where(a.origin.in_(f["origin"]))
    if f.get("responsible"):
        stmt = stmt.where(a.responsible_position_key.in_(f["responsible"]))
    if f.get("has_responsible") is not None:
        has = func.coalesce(a.responsible_position_key, "") != ""
        stmt = stmt.where(has if f["has_responsible"] else ~has)
    if f.get("subdivision_id"):
        keys = [k for k, p in positions.items() if p.subdivision_id in f["subdivision_id"]]
        stmt = stmt.where(a.responsible_position_key.in_(keys))
    if f.get("overdue") is not None:
        stmt = stmt.where(_overdue(day) if f["overdue"] else ~_overdue(day))
    if f.get("frequent_transfers") is not None:
        frequent = transfers >= FREQUENT_TRANSFERS
        stmt = stmt.where(frequent if f["frequent_transfers"] else ~frequent)
    return stmt


def _matches(i: Any, refs: Refs, f: dict[str, Any]) -> bool:
    """Фильтры, которые не выражаются колонками мероприятия: юрлица, зона, риски и их
    владельцы, поиск по коду и названию (с маскированием ФИО). i — запись id, code, name."""
    if f.get("legal_entity_id"):
        ids = refs.entity_ids(i.id)
        if ids is not None and not set(ids) & set(f["legal_entity_id"]):
            return False
    if f.get("zone") and refs.zone(i.id) not in f["zone"]:
        return False
    if f.get("risk_code"):
        wanted = {normalize_code(c, "R-", 2) for c in f["risk_code"]}
        if not wanted & {r.code for r in refs.alive_risks(i.id)}:
            return False
    if f.get("owner_position_key"):
        owners = {r.owner_position_key for r in refs.alive_risks(i.id)}
        if not owners & set(f["owner_position_key"]):
            return False
    if f.get("q"):
        needle = f["q"].strip().lower()
        if needle not in i.code.lower() and needle not in mask_person_names(i.name).lower():
            return False
    return True


SORTS: dict[str, Callable[[dict[str, Any]], Any]] = {
    "code": lambda r: code_number(r["code"]),
    "due_plan": lambda r: r["due_plan"],
    "status": lambda r: list(STATUS_LABELS).index(r["status"]),
    "transfers": lambda r: r["transfers"],
    "overdue_days": lambda r: r["overdue_days"],
    "updated_at": lambda r: r["updated_at"],
}


def _sql_sort(key: str, day: date, transfers: Any) -> Any:
    """Ключ сортировки SORTS — выражением SQL (code — code_number: цифры кода, без цифр —
    0; overdue_days — как overdue_days)."""
    a = rm.Action
    if key == "code":
        digits = func.nullif(func.regexp_replace(a.code, "[^0-9]", "", "g"), "")
        return func.coalesce(digits, "0").cast(Numeric)
    if key == "status":
        return case({s: n for n, s in enumerate(STATUS_LABELS)}, value=a.status)
    if key == "transfers":
        return transfers
    if key == "overdue_days":
        return case((_overdue(day), literal(day, Date) - a.due_plan), else_=0)
    return {"due_plan": a.due_plan, "updated_at": a.updated_at}[key]


def _order(sort: str, day: date, transfers: Any) -> list[Any]:
    """Порядок страницы: ключ (пустые — в конце при любом направлении), при равенстве —
    по коду по возрастанию."""
    key = _sql_sort(sort.lstrip("-"), day, transfers)
    first = key.desc() if sort.startswith("-") else key.asc()
    return [first.nulls_last(), _sql_sort("code", day, transfers).asc(), rm.Action.id]


async def _metric_counts(session: AsyncSession, stmt: Any) -> MetricCounts:
    """Счётчики показателей одним агрегатным запросом; stmt — select_from мероприятий с
    фильтрами, к которому добавляются колонки счётчиков (n — число переносов)."""
    row = (await session.execute(stmt)).one()
    return MetricCounts(*(int(x) for x in row))


def _counts_stmt(day: date, transfers: Any) -> Any:
    a = rm.Action
    finished = a.status.in_((DONE, CONFIRMED)) & a.due_plan.is_not(None) & a.due_fact.is_not(None)
    no_responsible = func.coalesce(a.responsible_position_key, "") == ""
    return select(
        func.count(),
        func.count().filter(finished),
        func.count().filter(finished & (a.due_fact <= a.due_plan)),
        func.count().filter(_overdue(day)),
        func.count().filter((a.status != CANCELLED) & no_responsible),
        func.coalesce(func.sum(transfers), 0),
    ).select_from(a)


class LightAction(NamedTuple):
    """Лёгкая запись мероприятия (колонки без объекта ORM): доступ к полям в разы быстрее,
    чем к Row, — записи обходятся несколько раз (20 000 мер). Кортеж, а не dataclass:
    сборщик мусора перестаёт отслеживать кортежи без контейнеров — 20 000 записей не
    удлиняют полные сборки."""

    id: int
    status: str
    origin: str
    responsible_position_key: str | None
    co_executor_keys: list[str] | None
    due_plan: date | None
    due_fact: date | None
    confirmed_on: date | None  # дата подтверждения по часовому поясу сервиса


async def light_actions(session: AsyncSession, contour: str) -> list[LightAction]:
    """Лёгкие записи всех неслитых мероприятий контура — одна выборка на запрос для
    «Моих задач» и срезов (главная)."""
    a = rm.Action
    # пустой список соисполнителей — NULL: JSONB не разбирается на каждой из 20 000 строк
    co = type_coerce(func.nullif(a.co_executor_keys, literal_column("'[]'::jsonb")), JSONB)
    stmt = select(
        a.id, a.status, a.origin, a.responsible_position_key, co.label("co_executor_keys"),
        a.due_plan, a.due_fact, a.confirmed_at,
    ).where(a.contour == contour, a.merged_into_id.is_(None))  # fmt: skip
    return [
        LightAction(i, st, o, r, keys, dp, df, local_date(ca))
        for i, st, o, r, keys, dp, df, ca in (await session.execute(stmt)).all()
    ]


async def action_metrics(
    session: AsyncSession, contour: str, on: date | None = None
) -> dict[str, Any]:
    """Показатели реестра исполнения без фильтров — те же, что metrics в GET /risk/actions
    без параметров (слитые меры исключены), одним агрегатным запросом."""
    day = on or today()
    a, tr = rm.Action, _transfers(contour)
    stmt = _counts_stmt(day, func.coalesce(tr.c.n, 0)).outerjoin(tr, tr.c.action_id == a.id)
    stmt = stmt.where(a.contour == contour, a.merged_into_id.is_(None))
    return metrics_of(await _metric_counts(session, stmt))


async def list_actions(
    session: AsyncSession,
    contour: str,
    filters: dict[str, Any],
    on: date | None = None,
) -> dict[str, Any]:
    """Реестр исполнения: фильтры (повторяющиеся значения — «или», разные — «и»),
    показатели по отфильтрованному набору, сортировка и страница. Фильтры по колонкам,
    показатели, сортировка и страница — в SQL; фильтры по справочным данным (юрлица, зона,
    риски, поиск) — по записям (id, код, название) и load_refs контура, дальше — по id
    отобранных. Строки ответа и справочные данные к ним — только для страницы."""
    day = on or today()
    a, tr = rm.Action, _transfers(contour)
    n = func.coalesce(tr.c.n, 0)
    positions = await positions_info(session, contour) if filters.get("subdivision_id") else {}

    ids: list[int] | None = None  # отобранные по справочным данным

    def filtered(stmt: Any) -> Any:
        stmt = stmt.outerjoin(tr, tr.c.action_id == a.id).where(a.contour == contour)
        if ids is not None:
            # одним параметром-массивом: IN (…) на тысячи значений SQLAlchemy раскрывает
            # в литералы заметно дольше самого запроса
            stmt = stmt.where(a.id == any_(bindparam("ids", ids, type_=ARRAY(Integer))))
        return _sql_filters(stmt, filters, day, n, positions)

    refs: Refs | None = None
    if any(filters.get(k) for k in _REF_FILTERS):
        refs = await load_refs(session, contour, day)
        found = (await session.execute(filtered(select(a.id, a.code, a.name)))).all()
        ids = [r.id for r in found if _matches(r, refs, filters)]

    metrics = metrics_of(await _metric_counts(session, filtered(_counts_stmt(day, n))))
    # страница: сначала id (сортировка узких строк), затем объекты страницы по id
    page_stmt = filtered(select(a.id)).order_by(*_order(filters.get("sort") or "code", day, n))
    page_stmt = page_stmt.offset(filters.get("offset") or 0).limit(filters.get("limit"))
    page: list[int] = list((await session.execute(page_stmt)).scalars())
    page_ids = bindparam("page_ids", page, type_=ARRAY(Integer))
    rows = await session.execute(select(a).where(a.contour == contour, a.id == any_(page_ids)))
    by_id = {x.id: x for x in rows.scalars()}
    refs = refs or await load_refs(session, contour, day, action_ids=page)
    return {
        "total": metrics["total"],
        "metrics": metrics,
        "items": [action_row(by_id[i], refs) for i in page],
    }


async def _due_changes(session: AsyncSession, contour: str, a: rm.Action) -> list[dict[str, Any]]:
    rows = list(
        (
            await session.execute(
                select(rm.ActionDueChange)
                .where(rm.ActionDueChange.contour == contour, rm.ActionDueChange.action_id == a.id)
                .order_by(rm.ActionDueChange.changed_at, rm.ActionDueChange.id)
            )
        ).scalars()
    )
    who = await logins(session, (r.changed_by for r in rows))
    return [
        {
            "number": i,
            "old_due": r.old_due,
            "new_due": r.new_due,
            "reason": r.reason,
            "changed_at": r.changed_at,
            "changed_by": who.get(r.changed_by) if r.changed_by else None,
        }
        for i, r in enumerate(rows, start=1)
    ]


async def get_card(
    session: AsyncSession, contour: str, code: str, on: date | None = None
) -> dict[str, Any]:
    a = await get_action(session, contour, code)
    refs = await load_refs(session, contour, on, action_ids=[a.id])
    out = action_row(a, refs)
    out["due_changes"] = await _due_changes(session, contour, a)
    out["control_position_keys"] = refs.control_keys(a.id)
    out["control_positions"] = [refs.pos(k) for k in out["control_position_keys"]]
    facts = TransitionFacts(
        assigned=bool(a.responsible_position_key and a.due_plan), has_result=refs.has_result(a)
    )
    out["allowed_transitions"] = [] if a.merged_into_id else allowed_transitions(a.status, facts)
    out["merged_from"] = sorted(
        (refs.codes[i] for i, target in refs.merged.items() if target == a.id), key=code_number
    )
    return out


# ---------- правила зон: флаг «Нет плана» (FR-A-04) ----------


async def refresh_plan_flags(
    session: AsyncSession, contour: str, risk_ids: Iterable[int] | None = None
) -> list[str]:
    """Пересчёт нарушений правил зоны у неудалённых рисков (risk_ids — только у этих).
    Закрытые риски и риски без оценки флага не имеют. Флаг — производное состояние (как
    пометки качества): в журнал не пишется, причины — plan_gaps. Возвращает коды рисков,
    у которых флаг изменился."""
    await session.flush()
    stmt = select(rm.Risk).where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None))
    if risk_ids is not None:
        ids = list(set(risk_ids))
        if not ids:
            return []
        stmt = stmt.where(rm.Risk.id.in_(ids))
    risks = list((await session.execute(stmt)).scalars())
    if not risks:
        return []
    names = dict(
        (
            await session.execute(
                select(rm.RiskStatus.id, rm.RiskStatus.name).where(rm.RiskStatus.contour == contour)
            )
        ).all()
    )
    current = await current_assessments(session, contour, [r.id for r in risks])
    by_code = await zone_rules_by_code(session, contour)
    facts: dict[int, list[PlanFacts]] = defaultdict(list)
    rows = await session.execute(
        select(rm.ActionRisk.risk_id, rm.Action)
        .join(rm.Action, rm.Action.id == rm.ActionRisk.action_id)
        .where(
            rm.ActionRisk.contour == contour,
            rm.ActionRisk.risk_id.in_([r.id for r in risks]),
            rm.Action.merged_into_id.is_(None),
        )
    )
    for rid, a in rows.all():
        facts[rid].append(
            PlanFacts(
                a.status,
                bool(a.responsible_position_key),
                a.due_plan is not None,
                a.budget is not None,
                a.escalation,
            )  # fmt: skip
        )
    changed = []
    for risk in risks:
        cur = current.get(risk.id)
        closed = status_kind(names.get(risk.status_id or 0)) == STATUS_CLOSED
        gaps = (
            []
            if cur is None or closed
            else plan_gaps(rules_for(cur.zone_code, by_code), facts.get(risk.id, []))
        )
        if list(risk.plan_gaps or []) != gaps:
            risk.plan_gaps = gaps
            changed.append(risk.code)
    return changed


# ---------- задачи владельцу (FR-A-07) ----------


async def sync_reassess_tasks(
    session: AsyncSession, contour: str, risk_ids: Iterable[int], jr: Journal
) -> list[str]:
    """Задача «Переоценить риск» (FR-A-07) по текущему составу и статусам мер риска —
    после любого их изменения (статус, создание, удаление, слияние, связи с рисками,
    загрузки). Все неотменённые меры подтверждены -> открытая задача владельцу (должности
    владельца риска), если после последнего подтверждения задачи ещё не было (закрытая
    переоценкой или вручную не возвращается); условие нарушено -> открытая задача
    отменяется с пометкой «условие не выполняется» (такая задача не мешает поставить новую,
    когда условие снова выполнится). Возвращает коды рисков с изменениями."""
    ids = sorted(set(risk_ids))
    if not ids:
        return []
    await session.flush()
    risks = {
        r.id: r
        for r in (
            await session.execute(
                select(rm.Risk).where(
                    rm.Risk.contour == contour, rm.Risk.id.in_(ids), rm.Risk.deleted_at.is_(None)
                )
            )
        ).scalars()
    }
    statuses: dict[int, list[str]] = defaultdict(list)
    confirmed_at: dict[int, Any] = {}
    for rid, st, at in (
        await session.execute(
            select(rm.ActionRisk.risk_id, rm.Action.status, rm.Action.confirmed_at)
            .join(rm.Action, rm.Action.id == rm.ActionRisk.action_id)
            .where(
                rm.ActionRisk.contour == contour,
                rm.Action.contour == contour,
                rm.ActionRisk.risk_id.in_(list(risks)),
                rm.Action.merged_into_id.is_(None),
            )
        )
    ).all():
        statuses[rid].append(st)
        if at is not None and (confirmed_at.get(rid) is None or at > confirmed_at[rid]):
            confirmed_at[rid] = at
    tasks: dict[int, list[tuple[int, str, Any]]] = defaultdict(list)
    t = rm.RiskTask
    for tid, rid, st, created, note in (
        await session.execute(
            select(t.id, t.risk_id, t.status, t.created_at, t.note).where(
                rm.RiskTask.contour == contour,
                rm.RiskTask.risk_id.in_(list(risks)),
                rm.RiskTask.kind == "reassess",
            )
        )
    ).all():
        # отменённая из-за нарушения условия не мешает поставить задачу снова
        if not (st == "cancelled" and note == REASSESS_VOID):
            tasks[rid].append((tid, st, created))
    changed: list[str] = []
    void: list[int] = []
    for rid, risk in sorted(risks.items()):
        own = tasks.get(rid, [])
        opened = [tid for tid, st, _ in own if st == "open"]
        if all_confirmed(statuses.get(rid, [])):
            last = confirmed_at.get(rid)
            if opened or any(last is None or created >= last for _, _, created in own):
                continue
            session.add(
                rm.RiskTask(
                    contour=contour,
                    kind="reassess",
                    risk_id=rid,
                    position_key=risk.owner_position_key,
                    status="open",
                    note=REASSESS_NOTE,
                )
            )
            jr.add(TASK, risk.code, "reassess", None, "open", REASSESS_NOTE)
            changed.append(risk.code)
        elif opened:
            void += opened
            jr.add(TASK, risk.code, "reassess", "open", "cancelled", REASSESS_VOID)
            changed.append(risk.code)
    if void:
        await session.execute(
            update(rm.RiskTask)
            .where(rm.RiskTask.contour == contour, rm.RiskTask.id.in_(void))
            .values(
                status="cancelled", closed_at=func.now(), closed_by=jr.user.id, note=REASSESS_VOID
            )  # fmt: skip
            .execution_options(synchronize_session="fetch")
        )
    return changed


async def after_actions_change(
    session: AsyncSession, contour: str, risk_ids: Iterable[int], jr: Journal
) -> None:
    """Пересчёт производного состояния рисков после правки их мероприятий: флаг «Нет
    плана» (FR-A-04) и задача «Переоценить риск» (FR-A-07)."""
    ids = set(risk_ids)
    await refresh_plan_flags(session, contour, ids)
    await sync_reassess_tasks(session, contour, ids, jr)


async def close_reassess(
    session: AsyncSession, contour: str, risk: rm.Risk, jr: Journal, user: User
) -> None:
    """Переоценка риска закрывает его задачу «Переоценить риск»."""
    tasks = (
        await session.execute(
            select(rm.RiskTask).where(
                rm.RiskTask.contour == contour,
                rm.RiskTask.risk_id == risk.id,
                rm.RiskTask.kind == "reassess",
                rm.RiskTask.status == "open",
            )
        )
    ).scalars()
    for t in tasks:
        t.status = "done"
        t.closed_at = cast(Any, func.now())
        t.closed_by = user.id
        jr.add(TASK, risk.code, "reassess", "open", "done", "риск переоценён")


def task_out(t: rm.RiskTask, risk: rm.Risk | None, refs: Refs | None) -> dict[str, Any]:
    return {
        "id": t.id,
        "kind": t.kind,
        "title": "Переоценить риск",
        "risk_code": risk.code if risk else None,
        "risk_name": risk.name if risk else None,
        "position_key": t.position_key,
        "position": refs.pos(t.position_key) if refs else None,
        "status": t.status,
        "note": t.note,
        "created_at": t.created_at,
        "closed_at": t.closed_at,
    }


async def list_tasks(
    session: AsyncSession,
    contour: str,
    status: str | None,
    risk_code: str | None,
    limit: int = 500,
) -> list[dict[str, Any]]:
    stmt = select(rm.RiskTask).where(rm.RiskTask.contour == contour)
    if status:
        stmt = stmt.where(rm.RiskTask.status == status)
    if risk_code:
        rid = await session.scalar(
            select(rm.Risk.id).where(
                rm.Risk.contour == contour, rm.Risk.code == normalize_code(risk_code, "R-", 2)
            )
        )
        stmt = stmt.where(rm.RiskTask.risk_id == (rid or 0))
    stmt = stmt.order_by(rm.RiskTask.id.desc()).limit(limit)
    tasks = list((await session.execute(stmt)).scalars())
    refs = await load_refs(session, contour, action_ids=[], risk_ids=[t.risk_id for t in tasks])
    return [task_out(t, refs.risks.get(t.risk_id), refs) for t in tasks]


async def patch_task(
    session: AsyncSession, contour: str, task_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    t = await get_in(session, rm.RiskTask, contour, task_id)
    if t is None:
        raise AppError(404, TASK_NOT_FOUND)
    note = _clean(data.get("note"))
    no_names(note)
    if t.status != "open":
        raise AppError(409, "Задача уже закрыта", title="Конфликт")
    risk = await get_in(session, rm.Risk, contour, t.risk_id)
    jr = Journal(session, contour, user)
    jr.add(TASK, risk.code if risk else str(t.risk_id), t.kind, t.status, data["status"], note)
    t.status = data["status"]
    t.closed_at = cast(Any, func.now())
    t.closed_by = user.id
    if note:
        t.note = note
    await session.commit()
    refs = await load_refs(session, contour, action_ids=[], risk_ids=[t.risk_id])
    return task_out(t, risk, refs)


# ---------- создание, правка, удаление ----------

EDIT_FIELDS = (
    "name",
    "purpose",
    "action_type_id",
    "effect",
    "responsible_position_key",
    "co_executor_keys",
    "due_plan",
    "due_fact",
    "budget",
    "escalation",
    "priority",
    "result_comment",
)
ACTIVE_ASSIGNED = (IN_PROGRESS, DONE, CONFIRMED)


async def _validate(session: AsyncSession, contour: str, values: dict[str, Any]) -> None:
    no_names(
        values.get("name"), values.get("purpose"), values.get("result_comment"),
        values.get("priority"),
    )  # fmt: skip
    if "name" in values and not values["name"]:
        raise AppError(422, "Название мероприятия обязательно")
    await ensure_action_types(session, contour)  # базовые типы — при первой правке
    await _check_type(session, contour, values.get("action_type_id"))
    keys = list(values.get("co_executor_keys") or [])
    if values.get("responsible_position_key"):
        keys.append(values["responsible_position_key"])
    await _check_positions(session, contour, keys)
    if values.get("legal_entity_ids"):
        await _check_entities(session, contour, values["legal_entity_ids"])


async def _set_entities(
    session: AsyncSession, contour: str, a: rm.Action, ids: list[int], jr: Journal
) -> None:
    rows = await session.execute(
        select(rm.ActionLegalEntity.legal_entity_id).where(
            rm.ActionLegalEntity.contour == contour, rm.ActionLegalEntity.action_id == a.id
        )
    )
    old = sorted(rows.scalars())
    new = sorted(dict.fromkeys(ids))
    if old == new:
        return
    await session.execute(
        delete(rm.ActionLegalEntity).where(
            rm.ActionLegalEntity.contour == contour, rm.ActionLegalEntity.action_id == a.id
        )
    )
    session.add_all(
        rm.ActionLegalEntity(action_id=a.id, legal_entity_id=i, contour=contour) for i in new
    )
    jr.add(ACTION, a.code, "legal_entities", old or "все", new or "все")


async def _set_risks(
    session: AsyncSession, contour: str, a: rm.Action, codes: list[str], jr: Journal
) -> set[int]:
    """Связи с рисками заменяются: новые — ручные, существующие сохраняют происхождение.
    Возвращает id рисков, у которых связь изменилась."""
    if not codes:
        raise AppError(422, "Укажите хотя бы один риск мероприятия")
    risks = await risks_by_codes(session, contour, codes)
    rows = await session.execute(
        select(rm.ActionRisk.risk_id).where(
            rm.ActionRisk.contour == contour, rm.ActionRisk.action_id == a.id
        )
    )
    old = set(rows.scalars())
    new = {r.id for r in risks.values()}
    by_id = {r.id: r for r in risks.values()}
    for rid in new - old:
        session.add(rm.ActionRisk(action_id=a.id, risk_id=rid, contour=contour, origin="manual"))
        jr.add("risk", by_id[rid].code, "actions", None, a.code)
    if old - new:
        removed = list(old - new)
        await session.execute(
            delete(rm.ActionRisk).where(
                rm.ActionRisk.contour == contour,
                rm.ActionRisk.action_id == a.id,
                rm.ActionRisk.risk_id.in_(removed),
            )
        )
        for code in (
            await session.execute(
                select(rm.Risk.code).where(rm.Risk.contour == contour, rm.Risk.id.in_(removed))
            )
        ).scalars():
            jr.add("risk", code, "actions", a.code, None)
    if old != new:
        jr.add(ACTION, a.code, "risks", None, ", ".join(sorted(risks, key=code_number)))
    return (old | new) if old != new else set()


def _auto_status(a: rm.Action, jr: Journal) -> None:
    """Не назначено <-> Запланировано по наличию ответственного и срока; у мер в работе
    и дальше ответственный и срок обязательны."""
    assigned = bool(a.responsible_position_key and a.due_plan)
    if a.status == UNASSIGNED and assigned:
        jr.add(ACTION, a.code, "status", UNASSIGNED, PLANNED, "назначены ответственный и срок")
        a.status = PLANNED
    elif a.status == PLANNED and not assigned:
        jr.add(ACTION, a.code, "status", PLANNED, UNASSIGNED, "снят ответственный или срок")
        a.status = UNASSIGNED
    elif a.status in ACTIVE_ASSIGNED and not assigned:
        raise AppError(
            422,
            f"В статусе «{STATUS_LABELS[a.status]}» ответственный и срок обязательны",
        )


async def risk_ids_of(session: AsyncSession, contour: str, *action_ids: int) -> list[int]:
    """Риски мероприятий (одним запросом)."""
    if not action_ids:
        return []
    rows = await session.execute(
        select(rm.ActionRisk.risk_id)
        .where(rm.ActionRisk.contour == contour, rm.ActionRisk.action_id.in_(action_ids))
        .distinct()
    )
    return list(rows.scalars())


def _not_future(due_fact: date | None, on: date) -> None:
    if due_fact is not None and due_fact > on:
        raise AppError(422, "Фактическая дата выполнения не может быть позже сегодняшней")


async def _recheck_confirmation(
    session: AsyncSession, contour: str, a: rm.Action, jr: Journal
) -> None:
    """FR-A-06 при изменении рисков подтверждённой меры: если новая наиболее строгая зона
    требует подтверждения контролем, а должности подтверждения нет среди должностей
    контроля новых рисков, подтверждение снимается — мера возвращается в «Выполнено»."""
    if a.status != CONFIRMED:
        return
    await session.flush()
    refs = await load_refs(session, contour, action_ids=[a.id])
    if not refs.requires_confirmation(a.id) or a.confirmed_position_key in refs.control_keys(a.id):
        return
    note = "риски мероприятия изменились — нужно подтверждение контролем новых рисков"
    jr.add(ACTION, a.code, "status", CONFIRMED, DONE, note)
    jr.add(ACTION, a.code, "confirmed_position", a.confirmed_position_key, None, note)
    a.status = DONE
    a.confirmed_position_key = a.confirmed_at = a.confirmed_by = a.confirm_comment = None


async def create_action(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> str:
    """Ручное мероприятие: код M-NNNN — следующий после наибольшего (под блокировкой);
    статус «Запланировано», если заданы ответственный и срок, иначе «Не назначено»."""
    values = {k: _clean(v) for k, v in data.items()}
    await _validate(session, contour, values)
    risks = await risks_by_codes(session, contour, values.pop("risk_codes"))
    entity_ids = values.pop("legal_entity_ids", None) or []
    await code_lock(session, contour, "action")
    codes = (
        await session.execute(select(rm.Action.code).where(rm.Action.contour == contour))
    ).scalars()
    code = next_code(codes, PREFIX, WIDTH)
    a = rm.Action(
        contour=contour,
        code=code,
        origin="manual",
        origin_ref=code,
        norm_hash=_hash(values["name"]),
        status=UNASSIGNED,
        created_by=user.id,
        co_executor_keys=list(values.pop("co_executor_keys", None) or []),
        escalation=bool(values.pop("escalation", False)),
        **{k: v for k, v in values.items() if k in EDIT_FIELDS},
    )
    session.add(a)
    await session.flush()
    jr = Journal(session, contour, user)
    jr.add(ACTION, code, "created", None, a.name)
    session.add_all(
        rm.ActionRisk(action_id=a.id, risk_id=r.id, contour=contour, origin="manual")
        for r in risks.values()
    )
    for r in risks.values():
        jr.add("risk", r.code, "actions", None, code)
    if entity_ids:
        await _set_entities(session, contour, a, entity_ids, jr)
    _auto_status(a, jr)
    # новая неподтверждённая мера снимает условие задачи «Переоценить риск»
    await after_actions_change(session, contour, [r.id for r in risks.values()], jr)
    await session.commit()
    log.info("risk_action_created", extra={"contour": contour, "action": code})
    return code


async def patch_action(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> None:
    """Правка полей. Срок, уже назначенный, меняется только переносом с причиной
    (reschedule); фактический срок — у выполненных и подтверждённых."""
    a = await get_action(session, contour, code, alive=True, lock=True)
    values = {k: _clean(v) for k, v in data.items()}
    await _validate(session, contour, values)
    if "due_plan" in values and a.due_plan is not None and values["due_plan"] != a.due_plan:
        raise AppError(422, RESCHEDULE.format(code=a.code))
    finished = a.status in (DONE, CONFIRMED)
    if values.get("due_fact") is not None and not finished:
        raise AppError(422, "Фактический срок указывается у выполненного мероприятия")
    _not_future(values.get("due_fact"), today())
    if "escalation" in values and values["escalation"] is None:
        values["escalation"] = False
    if "co_executor_keys" in values:
        values["co_executor_keys"] = list(dict.fromkeys(values["co_executor_keys"] or []))
    if finished and "result_comment" in values:
        evidence = await session.scalar(
            select(func.count()).where(
                rm.ActionEvidence.contour == contour, rm.ActionEvidence.action_id == a.id
            )
        )
        if not values["result_comment"] and not evidence:
            raise AppError(
                422, "У выполненного мероприятия нужен результат: файл, ссылка или комментарий"
            )
    jr = Journal(session, contour, user)
    jr.apply(ACTION, a.code, a, {k: v for k, v in values.items() if k in EDIT_FIELDS})
    touched: set[int] = set()
    if "risk_codes" in values:
        touched |= await _set_risks(session, contour, a, values["risk_codes"] or [], jr)
        if touched:
            await _recheck_confirmation(session, contour, a, jr)
    if "legal_entity_ids" in values:
        await _set_entities(session, contour, a, values["legal_entity_ids"] or [], jr)
    _auto_status(a, jr)
    if jr.entries:
        a.updated_at = cast(Any, func.now())
    touched |= set(await risk_ids_of(session, contour, a.id))
    await after_actions_change(session, contour, touched, jr)
    await session.commit()


async def delete_action(session: AsyncSession, contour: str, code: str, user: User) -> list[str]:
    """Удаление — только мероприятия ручного ввода (из книги — отмена с причиной).
    Возвращает ключи файлов доказательств для удаления с диска после фиксации."""
    a = await get_action(session, contour, code, lock=True)
    if a.origin != "manual":
        raise AppError(
            409,
            f"Мероприятие {a.code} загружено из книги — удаление недоступно, отмените его "
            "с причиной",
            title="Конфликт",
        )
    if await session.scalar(
        select(rm.Action.id).where(rm.Action.contour == contour, rm.Action.merged_into_id == a.id)
    ):
        raise AppError(409, f"С мероприятием {a.code} слиты другие — удаление недоступно",
                       title="Конфликт")  # fmt: skip
    rids = await risk_ids_of(session, contour, a.id)
    keys = list(
        (
            await session.execute(
                select(rm.ActionEvidence.storage_key).where(
                    rm.ActionEvidence.contour == contour,
                    rm.ActionEvidence.action_id == a.id,
                    rm.ActionEvidence.storage_key.is_not(None),
                )
            )
        ).scalars()
    )
    jr = Journal(session, contour, user)
    for rcode in (
        await session.execute(
            select(rm.Risk.code).where(rm.Risk.contour == contour, rm.Risk.id.in_(rids))
        )
    ).scalars():
        jr.add("risk", rcode, "actions", a.code, None)
    jr.add(ACTION, a.code, "deleted", a.name, None)
    await session.delete(a)
    await after_actions_change(session, contour, rids, jr)
    await session.commit()
    return [k for k in keys if k]


# ---------- статусы, перенос срока ----------


async def change_status(
    session: AsyncSession,
    contour: str,
    code: str,
    data: dict[str, Any],
    user: User,
    on: date | None = None,
) -> None:
    """Перевод статуса по допустимым переходам; «Подтверждено» — с должностью контроля
    риска (обязательно для оранжевой и красной зоны и по настройке зоны)."""
    a = await get_action(session, contour, code, alive=True, lock=True)
    target = data["status"]
    reason, comment = _clean(data.get("reason")), _clean(data.get("comment"))
    no_names(reason, comment)
    refs = await load_refs(session, contour, on, action_ids=[a.id])
    facts = TransitionFacts(
        assigned=bool(a.responsible_position_key and a.due_plan),
        has_result=refs.has_result(a),
        reason=reason,
        comment=comment,
    )
    if a.status == target:
        raise AppError(422, f"Мероприятие уже в статусе «{STATUS_LABELS[target]}»")
    error = transition_error(a.status, target, facts)
    if error:
        raise AppError(422, error)
    position = _clean(data.get("control_position_key"))
    if target == CONFIRMED:
        error = confirmation_error(
            refs.requires_confirmation(a.id), position, refs.control_keys(a.id)
        )
        if error:
            raise AppError(422, error)
    jr = Journal(session, contour, user)
    old = a.status
    jr.add(ACTION, a.code, "status", old, target, reason or comment)
    a.status = target
    if target == DONE:
        _not_future(data.get("due_fact"), refs.today)
        jr.apply(ACTION, a.code, a, {"due_fact": data.get("due_fact") or a.due_fact or refs.today})
    if target == CANCELLED:
        jr.apply(ACTION, a.code, a, {"cancel_reason": reason})
    elif old == CANCELLED:
        jr.apply(ACTION, a.code, a, {"cancel_reason": None})
    if target == CONFIRMED:
        a.confirmed_position_key = position
        a.confirmed_at = cast(Any, func.now())
        a.confirmed_by = user.id
        a.confirm_comment = comment
        jr.add(ACTION, a.code, "confirmed_position", None, position)
    elif old == CONFIRMED:  # возврат: подтверждение снимается
        jr.add(ACTION, a.code, "confirmed_position", a.confirmed_position_key, None, comment)
        a.confirmed_position_key = a.confirmed_at = a.confirmed_by = a.confirm_comment = None
    if old in (DONE, CONFIRMED) and target == IN_PROGRESS:
        jr.apply(ACTION, a.code, a, {"due_fact": None})
    a.updated_at = cast(Any, func.now())
    await after_actions_change(session, contour, await risk_ids_of(session, contour, a.id), jr)
    await session.commit()
    log.info("risk_action_status", extra={"contour": contour, "action": a.code, "status": target})


async def _transfer(
    session: AsyncSession,
    contour: str,
    a: rm.Action,
    new_due: date,
    reason: str,
    jr: Journal,
    user: User,
) -> None:
    session.add(
        rm.ActionDueChange(
            contour=contour,
            action_id=a.id,
            old_due=a.due_plan,
            new_due=new_due,
            reason=reason,
            changed_by=user.id,
        )
    )
    jr.add(ACTION, a.code, "due_plan", a.due_plan, new_due, f"перенос срока: {reason}")
    a.due_plan = new_due


async def reschedule(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> None:
    """Перенос срока (FR-A-05): только с причиной; история хранится, третий перенос —
    признак «частые переносы»."""
    a = await get_action(session, contour, code, alive=True, lock=True)
    reason = _clean(data.get("reason"))
    no_names(reason)
    if not reason:
        raise AppError(422, "Перенос срока — только с причиной")
    if a.due_plan is None:
        raise AppError(422, "Срок не назначен — укажите его в карточке мероприятия")
    if a.status in CLOSED_STATUSES:
        raise AppError(
            422, f"Мероприятие в статусе «{STATUS_LABELS[a.status]}» — перенос недоступен"
        )
    if data["due_plan"] == a.due_plan:
        raise AppError(422, "Новый срок совпадает с текущим")
    jr = Journal(session, contour, user)
    await _transfer(session, contour, a, data["due_plan"], reason, jr, user)
    a.updated_at = cast(Any, func.now())
    await session.commit()


# ---------- «Неназначенные»: группы, массовое назначение, слияние (FR-A-03) ----------


async def unassigned(
    session: AsyncSession, contour: str, owner_keys: list[str] | None, on: date | None = None
) -> list[dict[str, Any]]:
    """Мероприятия «Не назначено» по владельцу риска (должности): мера нескольких рисков с
    разными владельцами — в группе каждого."""
    rows = list(
        (
            await session.execute(
                select(rm.Action).where(
                    rm.Action.contour == contour,
                    rm.Action.status == UNASSIGNED,
                    rm.Action.merged_into_id.is_(None),
                )
            )
        ).scalars()
    )
    refs = await load_refs(session, contour, on, action_ids=[a.id for a in rows])
    groups: dict[str | None, dict[str, Any]] = {}
    for a in rows:
        row = action_row(a, refs)
        risks: list[rm.Risk | None] = list(refs.alive_risks(a.id)) or [None]
        for owner in dict.fromkeys(r.owner_position_key if r else None for r in risks):
            if owner_keys and owner not in owner_keys:
                continue
            g = groups.setdefault(
                owner,
                {
                    "owner_position_key": owner,
                    "owner_position": refs.pos(owner),
                    "label": (refs.positions[owner].name if owner in refs.positions else owner)
                    if owner
                    else NO_OWNER,
                    "risks": set(),
                    "actions": [],
                },
            )
            g["risks"] |= {r.code for r in risks if r and r.owner_position_key == owner}
            g["actions"].append(row)
    out = []
    for g in groups.values():
        g["risks"] = sorted(g["risks"], key=code_number)
        g["actions"].sort(key=lambda r: code_number(r["code"]))
        g["count"] = len(g["actions"])
        out.append(g)
    out.sort(key=lambda g: (-g["count"], g["label"] or ""))
    return out


async def bulk_assign(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Массовое назначение ответственного и срока (≤ 200, одна транзакция, запись журнала
    на каждое изменение). Смена уже назначенного срока — перенос с причиной (история и
    счётчик переносов), снятие назначенного срока недоступно."""
    values = {k: _clean(v) for k, v in data.items()}
    reason = values.get("reason")
    no_names(reason)
    if "responsible_position_key" not in values and "due_plan" not in values:
        raise AppError(422, "Укажите ответственного и/или срок")
    if values.get("responsible_position_key"):
        await _check_positions(session, contour, [values["responsible_position_key"]])
    actions = await _actions_by_codes(session, contour, values["codes"])
    jr = Journal(session, contour, user)
    errors: list[dict[str, str]] = []
    changed, changed_ids = 0, []
    for a in actions.values():
        before = jr.entries
        if a.status in CLOSED_STATUSES:
            errors.append({"code": a.code, "message": f"статус «{STATUS_LABELS[a.status]}»"})
            continue
        if "responsible_position_key" in values:
            jr.apply(
                ACTION, a.code, a, {"responsible_position_key": values["responsible_position_key"]}
            )
        due = values.get("due_plan")
        if "due_plan" in values and due != a.due_plan:
            if a.due_plan is None:
                jr.apply(ACTION, a.code, a, {"due_plan": due})
            elif due is None:
                errors.append({"code": a.code, "message": "срок назначен — снять его нельзя"})
                continue
            elif not reason:
                errors.append({"code": a.code, "message": "срок назначен — перенос с причиной"})
                continue
            else:
                await _transfer(session, contour, a, due, reason, jr, user)
        try:
            _auto_status(a, jr)
        except AppError as exc:
            errors.append({"code": a.code, "message": exc.detail})
            continue
        if jr.entries > before:
            changed += 1
            a.updated_at = cast(Any, func.now())
            changed_ids.append(a.id)
    if errors:
        await session.rollback()
        raise AppError(
            422,
            "Операция не выполнена: " + "; ".join(f"{e['code']}: {e['message']}" for e in errors),
            extra={"errors": errors},
        )
    await refresh_plan_flags(session, contour, await risk_ids_of(session, contour, *changed_ids))
    planned = sum(a.status == PLANNED for a in actions.values())
    await session.commit()
    log.info("risk_action_bulk", extra={"contour": contour, "actions": len(actions),
                                         "changed": changed})  # fmt: skip
    return {
        "actions": len(actions),
        "changed": changed,
        "planned": planned,
        "journal_entries": jr.entries,
    }


async def merge(session: AsyncSession, contour: str, data: dict[str, Any], user: User) -> str:
    """Слияние дублей: связи с рисками, юрлица (у источника «все» — у приёмника тоже
    «все»), доказательства и история переносов мер-источников переходят к приёмнику; запись
    комитета и ВНД — если у приёмника пусто. Источники помечаются слитыми (не удаляются).
    Возвращает код приёмника."""
    target_code = action_code(data["target_code"])
    sources = [action_code(c) for c in data["source_codes"]]
    if target_code in sources:
        raise AppError(422, "Мероприятие не сливается само с собой")
    found = await _actions_by_codes(session, contour, [target_code, *sources])
    target = found.pop(target_code)
    jr = Journal(session, contour, user)
    links = {
        rid: origin
        for rid, origin in (
            await session.execute(
                select(rm.ActionRisk.risk_id, rm.ActionRisk.origin).where(
                    rm.ActionRisk.contour == contour, rm.ActionRisk.action_id == target.id
                )
            )
        ).all()
    }
    old_entities = set(
        (
            await session.execute(
                select(rm.ActionLegalEntity.legal_entity_id).where(
                    rm.ActionLegalEntity.contour == contour,
                    rm.ActionLegalEntity.action_id == target.id,
                )
            )
        ).scalars()
    )
    entities = set(old_entities)
    every = not entities  # без отметок — «все» юрлица
    touched: set[int] = set(links)
    risks_added = False
    risk_codes = dict(
        (
            await session.execute(
                select(rm.Risk.id, rm.Risk.code).where(rm.Risk.contour == contour)
            )
        ).all()
    )
    source_ids = [a.id for a in found.values()]
    for a in found.values():
        rows = await session.execute(
            select(rm.ActionRisk.risk_id, rm.ActionRisk.origin).where(
                rm.ActionRisk.contour == contour, rm.ActionRisk.action_id == a.id
            )
        )
        for rid, origin in rows.all():
            touched.add(rid)
            jr.add("risk", risk_codes[rid], "actions", a.code, target.code, "слияние мероприятий")
            if rid not in links:
                links[rid] = origin
                risks_added = True
                session.add(
                    rm.ActionRisk(action_id=target.id, risk_id=rid, contour=contour, origin=origin)
                )
        await session.execute(
            delete(rm.ActionRisk).where(
                rm.ActionRisk.contour == contour, rm.ActionRisk.action_id == a.id
            )
        )
        own = set(
            (
                await session.execute(
                    select(rm.ActionLegalEntity.legal_entity_id).where(
                        rm.ActionLegalEntity.contour == contour,
                        rm.ActionLegalEntity.action_id == a.id,
                    )
                )
            ).scalars()
        )
        if not own:
            every = True
        entities |= own
        for fld in ("committee_record_id", "vnd_id"):
            if getattr(target, fld) is None and getattr(a, fld) is not None:
                jr.apply(ACTION, target.code, target, {fld: getattr(a, fld)}, f"из {a.code}")
        # ранее слитые с источником — к приёмнику
        await session.execute(
            update(rm.Action)
            .where(rm.Action.contour == contour, rm.Action.merged_into_id == a.id)
            .values(merged_into_id=target.id)
        )
        a.merged_into_id = target.id
        a.merged_at = cast(Any, func.now())
        a.updated_at = cast(Any, func.now())
        jr.add(ACTION, a.code, "merged_into", None, target.code, "слияние дублей")
        jr.add(ACTION, target.code, "merged", None, a.code, "слияние дублей")
    new_entities = set() if every else entities
    if new_entities != old_entities:
        await session.execute(
            delete(rm.ActionLegalEntity).where(
                rm.ActionLegalEntity.contour == contour,
                rm.ActionLegalEntity.action_id == target.id,
            )
        )
        session.add_all(
            rm.ActionLegalEntity(action_id=target.id, legal_entity_id=i, contour=contour)
            for i in sorted(new_entities)
        )
        jr.add(ACTION, target.code, "legal_entities", sorted(old_entities) or "все",
               sorted(new_entities) or "все", "слияние дублей")  # fmt: skip
    # доказательства и история переносов источников — в карточке приёмника
    for model, what in ((rm.ActionEvidence, "evidence"), (rm.ActionDueChange, "due_changes")):
        moved = await session.execute(
            update(model)
            .where(model.contour == contour, model.action_id.in_(source_ids))
            .values(action_id=target.id)
            .execution_options(synchronize_session=False)
        )
        if count := cast(Any, moved).rowcount:
            jr.add(ACTION, target.code, what, None, f"перенесено при слиянии: {count}")
    target.updated_at = cast(Any, func.now())
    if risks_added:
        await _recheck_confirmation(session, contour, target, jr)
    await after_actions_change(session, contour, touched, jr)
    await session.commit()
    log.info("risk_action_merge", extra={"contour": contour, "target": target.code,
                                          "sources": len(found)})  # fmt: skip
    return target.code


async def merged_targets(session: AsyncSession, contour: str) -> dict[int, int]:
    """Слитые мероприятия -> мера-приёмник (по цепочке): загрузка книги относит связи
    из файла слитой меры к приёмнику."""
    rows = await session.execute(
        select(rm.Action.id, rm.Action.merged_into_id).where(
            rm.Action.contour == contour, rm.Action.merged_into_id.is_not(None)
        )
    )
    into: dict[int, int] = {aid: target for aid, target in rows.all() if target is not None}
    out: dict[int, int] = {}
    for aid in into:
        seen, cur = {aid}, into[aid]
        while cur in into and into[cur] not in seen:
            seen.add(cur)
            cur = into[cur]
        out[aid] = cur
    return out


# ---------- «Мои задачи» (FR-A-08) ----------


async def user_positions(
    session: AsyncSession, contour: str, user: User, on: date | None = None
) -> list[str]:
    """Должности, на которые пользователь назначен (действующие назначения с учётной
    записью)."""
    on = on or today()
    pa = rm.PositionAssignment
    rows = await session.execute(
        select(pa.position_key)
        .where(
            pa.contour == contour,
            pa.user_id == user.id,
            (pa.started_on.is_(None)) | (pa.started_on <= on),
            (pa.ended_on.is_(None)) | (pa.ended_on >= on),
        )
        .distinct()
    )
    return sorted(rows.scalars())


@dataclass
class _Mine:
    """Отбор «Мои задачи» по должностям пользователя (без строк ответа)."""

    keys: list[str]
    refs: Refs
    # лёгкие записи (id, code, status, ответственный, соисполнители, срок) — все неслитые
    # мероприятия контура; полные строки ответа — только для отобранных (my_tasks)
    by_id: dict[int, Any]
    actions: list[Any]  # мои незакрытые
    risks: list[rm.Risk]  # где моя должность — владелец
    unassigned: list[Any]
    confirmations: list[Any]
    reassess: list[rm.RiskTask]


async def _mine(
    session: AsyncSession,
    contour: str,
    user: User,
    on: date | None,
    refs: Refs | None = None,
    light: list[LightAction] | None = None,
) -> _Mine:
    keys = await user_positions(session, contour, user, on)
    mine = set(keys)
    every = not keys

    def has(*k: str | None) -> bool:
        return every or bool(mine & {x for x in k if x})

    rows = light if light is not None else await light_actions(session, contour)
    refs = refs or await load_refs(session, contour, on)
    risks = [
        r
        for r in refs.risks.values()
        if r.deleted_at is None and (every or r.owner_position_key in mine)
    ]
    my_risk_ids = {r.id for r in risks}
    tasks = list(
        (
            await session.execute(
                select(rm.RiskTask)
                .where(rm.RiskTask.contour == contour, rm.RiskTask.status == "open")
                .order_by(rm.RiskTask.id)
            )
        ).scalars()
    )
    return _Mine(
        keys=keys,
        refs=refs,
        by_id={a.id: a for a in rows},
        actions=[
            a
            for a in rows
            if a.status not in CLOSED_STATUSES
            and has(a.responsible_position_key, *(a.co_executor_keys or []))
        ],
        risks=sorted(risks, key=lambda r: code_number(r.code)),
        unassigned=[
            a
            for a in rows
            if a.status == UNASSIGNED and set(refs.action_risks.get(a.id, [])) & my_risk_ids
        ],
        confirmations=[
            a
            for a in rows
            if a.status == DONE
            and refs.requires_confirmation(a.id)
            and (every or mine & set(refs.control_keys(a.id)))
        ],
        reassess=[
            t
            for t in tasks
            if every
            or t.position_key in mine
            or (refs.risks.get(t.risk_id) and refs.risks[t.risk_id].owner_position_key in mine)
        ],
    )


def _counts(m: _Mine) -> dict[str, int]:
    return {
        "actions": len(m.actions),
        "overdue": sum(is_overdue(a.due_plan, a.status, m.refs.today) for a in m.actions),
        "risks": len(m.risks),
        "reassess": len(m.reassess),
        "unassigned": len(m.unassigned),
        "confirmations": len(m.confirmations),
    }


async def my_tasks(
    session: AsyncSession, contour: str, user: User, on: date | None = None
) -> dict[str, Any]:
    """Мои мероприятия, мои риски и ждущие действия — по должностям пользователя; без
    назначений (до ролевой модели — администратор) — всё."""
    m = await _mine(session, contour, user, on)
    refs = m.refs
    risk_rows = []
    for r in m.risks:
        ids = [i for i in refs.risk_actions.get(r.id, []) if i in m.by_id]
        risk_rows.append(
            {
                "code": r.code,
                "name": r.name,
                "zone_code": refs.zones.get(r.id),
                "owner_position_key": r.owner_position_key,
                "no_plan": bool(r.plan_gaps),
                "plan_gaps": list(r.plan_gaps or []),
                "actions": len(ids),
                "actions_overdue": sum(
                    is_overdue(m.by_id[i].due_plan, m.by_id[i].status, refs.today) for i in ids
                ),
            }
        )
    key = SORTS["code"]
    wanted = {x.id for x in (*m.actions, *m.unassigned, *m.confirmations)}
    wanted_ids = bindparam("ids", sorted(wanted), type_=ARRAY(Integer))
    full = {
        a.id: a
        for a in (
            await session.execute(
                select(rm.Action).where(
                    rm.Action.contour == contour, rm.Action.id == any_(wanted_ids)
                )
            )
        ).scalars()
    }

    def rows(actions: list[Any]) -> list[dict[str, Any]]:
        return sorted((action_row(full[x.id], refs) for x in actions), key=key)

    return {
        "scope": "positions" if m.keys else "all",
        "position_keys": m.keys,
        "positions": [refs.pos(k) for k in m.keys],
        "actions": rows(m.actions),
        "risks": risk_rows,
        "pending": {
            "reassess": [task_out(t, refs.risks.get(t.risk_id), refs) for t in m.reassess],
            "unassigned": rows(m.unassigned),
            "confirmations": rows(m.confirmations),
        },
        "counts": _counts(m),
    }


async def my_task_counts(
    session: AsyncSession,
    contour: str,
    user: User,
    on: date | None = None,
    refs: Refs | None = None,
    light: list[LightAction] | None = None,
) -> dict[str, Any]:
    """Только scope и counts «Моих задач» (главная): тот же отбор, без строк ответа.
    refs и light — уже загруженные load_refs и light_actions контура на ту же дату."""
    m = await _mine(session, contour, user, on, refs, light)
    return {"scope": "positions" if m.keys else "all", "counts": _counts(m)}


# ---------- черновик «Результат за месяц» (FR-A-11) ----------


def digest_item(row: dict[str, Any]) -> DigestItem:
    pos = row["responsible_position"]
    return DigestItem(row["code"], row["name"], row["status"], row["due_plan"],
                      pos["name"] if pos and pos["name"] else None,
                      row["requires_confirmation"])  # fmt: skip


async def monthly_draft(
    session: AsyncSession, contour: str, code: str, on: date | None = None
) -> dict[str, Any]:
    """Черновик из статусов мероприятий записи K-NNN (по записи и по её риску):
    выполненные и просроченные — списком, остальные — числом по статусам. Текст не
    сохраняется: владелец правит его и сохраняет PATCH записи."""
    rec = await session.scalar(
        select(rm.CommitteeRecord).where(
            rm.CommitteeRecord.contour == contour,
            rm.CommitteeRecord.code == record_code(code),
            rm.CommitteeRecord.deleted_at.is_(None),
        )
    )
    if rec is None:
        raise AppError(404, "Запись комитета не найдена")
    ids = set(
        (
            await session.execute(
                select(rm.Action.id).where(
                    rm.Action.contour == contour,
                    rm.Action.committee_record_id == rec.id,
                    rm.Action.merged_into_id.is_(None),
                )
            )
        ).scalars()
    )
    if rec.risk_id is not None:
        ids |= set(
            (
                await session.execute(
                    select(rm.Action.id)
                    .join(rm.ActionRisk, rm.ActionRisk.action_id == rm.Action.id)
                    .where(
                        rm.Action.contour == contour,
                        rm.ActionRisk.risk_id == rec.risk_id,
                        rm.Action.merged_into_id.is_(None),
                    )
                )
            ).scalars()
        )
    rows = list(
        (
            await session.execute(
                select(rm.Action).where(rm.Action.contour == contour, rm.Action.id.in_(list(ids)))
            )
        ).scalars()
    )
    refs = await load_refs(session, contour, on, action_ids=list(ids))
    items = sorted((action_row(a, refs) for a in rows), key=SORTS["code"])
    done = [r for r in items if r["status"] in (DONE, CONFIRMED)]
    overdue = [r for r in items if r["overdue"]]
    rest = Counter(
        r["status"] for r in items if r["status"] not in (DONE, CONFIRMED) and not r["overdue"]
    )
    other = {s: rest[s] for s in STATUS_LABELS if rest.get(s)}
    text = monthly_result_draft(
        [digest_item(r) for r in done], [digest_item(r) for r in overdue], other, refs.today
    )
    return {
        "code": rec.code,
        "draft": text,
        "current": rec.monthly_result,
        "done": [{"code": r["code"], "name": r["name"], "status": r["status"],
                  "due_plan": r["due_plan"], "due_fact": r["due_fact"]} for r in done],
        "overdue": [{"code": r["code"], "name": r["name"], "status": r["status"],
                     "due_plan": r["due_plan"], "due_fact": r["due_fact"]} for r in overdue],
        "other": other,
        "on": refs.today,
    }  # fmt: skip


# ---------- журнал мероприятия ----------


async def journal(
    session: AsyncSession, contour: str, code: str, limit: int
) -> list[dict[str, Any]]:
    a = await get_action(session, contour, code)
    c = ChangeLog
    rows = await session.execute(
        select(c, User.login)
        .outerjoin(User, User.id == c.user_id)
        .where(c.contour == contour, c.entity == ACTION, c.entity_key == a.code)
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
