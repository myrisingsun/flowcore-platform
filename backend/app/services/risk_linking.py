"""Увязка рисков с процессами, оргструктурой и юрлицами контура (спринт 19, ADR-09).

- Должности — справочник positions контура; владелец риска — должность, «назначен» —
  есть действующее назначение (risk.position_assignments) на сегодня, иначе вакансия.
- Назначения из оргструктуры: загрузка оргструктуры в контур модуля открывает назначения по
  строкам с сотрудником и закрывает исчезнувшие; сотрудник — ссылка на строку org_rows.
- Сопоставление текста книги (владелец, контроль, «кто реагирует», юрлицо записи
  комитета) — журнал досопоставления (risk.match_aliases), затем однозначное название.
  Неоднозначное и несопоставленное — в отчёт с кандидатами.
- Повторная загрузка книги, оргструктуры и перечня процессов вызывает relink: однозначное
  досопоставляется, остальное остаётся в отчёте.

ПДн (ADR-07): ФИО сотрудников читаются из org_rows только для сравнения строк при
повторной загрузке оргструктуры и никуда не выводятся — ни в ответы модуля рисков, ни
в журнал, ни в логи. Тексты из книги выводятся без скобок, ФИО в них маскируются."""

import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, cast

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import (
    BusinessUnit,
    OrgImport,
    OrgRow,
    Position,
    Process,
    Subdivision,
    User,
    UserContourRole,
)
from app.domain.process_roles import is_vacant
from app.domain.risk import (
    ZONE_ORDER,
    code_number,
    contains_person_name,
    mask_person_names,
    public_text,
    split_semicolon,
    strip_notes,
)
from app.domain.risk.actions import CLOSED_STATUSES
from app.domain.risk.analytics import round1
from app.domain.risk.linking import (
    EXTERNAL,
    PositionName,
    Resolver,
    alias_group_id,
    alias_norm,
    candidates,
    descends,
    group_id,
    is_active,
    link_mentions,
    lookup_alias,
    match_key,
    resolved_keys,
    similarity,
    unmatched_parts,
)
from app.services.process_import import contour_lock, normalize_number
from app.services.risk_common import (
    Journal,
    active_methodology,
    current_assessments,
    get_in,
    logins,
    memo,
    zones_by_id,
)
from app.services.risk_methodology import Loaded

log = get_logger(__name__)

ASSIGNMENT = "risk_assignment"
LINKING = "risk_linking"
SOURCE_LABELS = {"org": "оргструктура", "manual": "вручную"}
ASSIGNMENT_NOT_FOUND = "Назначение не найдено"
NAMES_FORBIDDEN = "Текст содержит ФИО — укажите должность или орган"
NOT_IN_STRUCTURE = "Должности нет в последней загрузке оргструктуры контура"
GROUP_NOT_FOUND = "Текст для сопоставления не найден — обновите отчёт"
TOP = 5
MANUAL, AUTO, EXCLUDED = "manual", "auto", "excluded"


def today() -> date:
    """Сегодня — по часовому поясу сервиса (TIMEZONE)."""
    return today_local()


# ---------- должности и назначения ----------


@dataclass(frozen=True)
class PosInfo:
    key: str
    name: str
    department: str | None
    block: str | None
    subdivision_id: int | None
    subdivision: str | None
    business_unit_id: int | None
    business_unit: str | None
    # должность есть в последней загрузке оргструктуры контура (иначе — неактивна:
    # не сопоставляется и не предлагается)
    in_structure: bool = True


async def structure_keys(session: AsyncSession, contour: str) -> set[str] | None:
    """Ключи должностей последней загрузки оргструктуры контура; загрузок нет — None
    (тогда действующими считаются все должности контура)."""
    imp_id = await session.scalar(
        select(func.max(OrgImport.id)).where(OrgImport.contour == contour)
    )
    if imp_id is None:
        return None
    rows = await session.execute(select(OrgRow.key).where(OrgRow.import_id == imp_id).distinct())
    return set(rows.scalars())


async def positions_info(session: AsyncSession, contour: str) -> dict[str, PosInfo]:
    return await memo(session, ("positions", contour), lambda: _positions_info(session, contour))


async def _positions_info(session: AsyncSession, contour: str) -> dict[str, PosInfo]:
    current = await structure_keys(session, contour)
    rows = await session.execute(
        select(
            Position.key,
            Position.name,
            Position.department,
            Position.block,
            Subdivision.id,
            Subdivision.name,
            BusinessUnit.id,
            BusinessUnit.name,
        )
        .outerjoin(Subdivision, Subdivision.id == Position.subdivision_id)
        .outerjoin(BusinessUnit, BusinessUnit.id == Subdivision.business_unit_id)
        .where(Position.contour == contour)
        .order_by(Position.id)
    )
    return {r[0]: PosInfo(*r, in_structure=current is None or r[0] in current) for r in rows.all()}


def current_names(infos: dict[str, PosInfo]) -> list[PositionName]:
    """Должности для сопоставления и кандидатов — только из последней оргструктуры."""
    return [PositionName(p.key, p.name) for p in infos.values() if p.in_structure]


async def active_starts(
    session: AsyncSession, contour: str, on: date | None = None
) -> dict[str, list[date | None]]:
    """Действующие на дату назначения: ключ должности -> даты начала."""
    on = on or today()
    pa = rm.PositionAssignment
    rows = await session.execute(
        select(pa.position_key, pa.started_on).where(
            pa.contour == contour,
            (pa.started_on.is_(None)) | (pa.started_on <= on),
            (pa.ended_on.is_(None)) | (pa.ended_on >= on),
        )
    )
    out: dict[str, list[date | None]] = defaultdict(list)
    for key, started in rows.all():
        out[key].append(started)
    return out


def position_ref(
    key: str, infos: dict[str, PosInfo], active: dict[str, list[date | None]]
) -> dict[str, Any]:
    """Должность для ответов модуля рисков: название, место в оргструктуре и признак
    «назначен» (без сотрудника)."""
    info = infos.get(key)
    starts = active.get(key, [])
    dated = [d for d in starts if d is not None]
    return {
        "key": key,
        "name": info.name if info else None,
        "department": info.department if info else None,
        "block": info.block if info else None,
        "subdivision_id": info.subdivision_id if info else None,
        "subdivision": info.subdivision if info else None,
        "business_unit_id": info.business_unit_id if info else None,
        "business_unit": info.business_unit if info else None,
        "in_structure": info is not None and info.in_structure,
        "assigned": bool(starts),
        "assignments": len(starts),
        "assigned_since": min(dated) if dated else None,
    }


@dataclass
class LinkRefs:
    """Справочные данные увязки для строк реестра и карточки."""

    positions: dict[str, PosInfo]
    active: dict[str, list[date | None]]
    processes: dict[int, list[str]]  # risk_id -> номера процессов

    def ref(self, key: str) -> dict[str, Any]:
        return position_ref(key, self.positions, self.active)


async def link_refs(session: AsyncSession, contour: str, risk_id: int | None = None) -> LinkRefs:
    stmt = (
        select(rm.RiskProcess.risk_id, rm.RiskProcess.process_number)
        .where(rm.RiskProcess.contour == contour)
        .order_by(rm.RiskProcess.process_number)
    )
    if risk_id is not None:
        stmt = stmt.where(rm.RiskProcess.risk_id == risk_id)
    processes: dict[int, list[str]] = defaultdict(list)
    for rid, number in (await session.execute(stmt)).all():
        processes[rid].append(number)
    return LinkRefs(
        positions=await positions_info(session, contour),
        active=await active_starts(session, contour),
        processes=processes,
    )


async def list_positions(
    session: AsyncSession, contour: str, q: str | None, limit: int
) -> list[dict[str, Any]]:
    """Должности контура для выбора владельца, контроля и «кто реагирует»: название,
    место в оргструктуре, признак «назначен»."""
    infos = await positions_info(session, contour)
    active = await active_starts(session, contour)
    items = [p for p in infos.values() if p.in_structure]
    if q and q.strip():
        needle = match_key(q)
        items = [
            p
            for p in items
            if needle in match_key(p.name)
            or needle in match_key(p.department)
            or needle in match_key(p.block)
        ]
    items.sort(key=lambda p: (p.name.lower(), p.department or "", p.key))
    return [position_ref(p.key, infos, active) for p in items[:limit]]


async def _check_position(
    session: AsyncSession, contour: str, key: str, *, current: bool = False
) -> None:
    """Должность контура; current — и в последней загрузке оргструктуры."""
    found = await session.scalar(
        select(Position.id).where(Position.contour == contour, Position.key == key)
    )
    if found is None:
        raise AppError(422, f"Должность не найдена в контуре: {key}")
    keys = await structure_keys(session, contour) if current else None
    if keys is not None and key not in keys:
        raise AppError(422, NOT_IN_STRUCTURE)


def _assignment_text(a: rm.PositionAssignment) -> str:
    """Назначение для журнала — без сотрудника: id, даты, источник."""
    since = a.started_on.isoformat() if a.started_on else "—"
    until = a.ended_on.isoformat() if a.ended_on else "—"
    return f"#{a.id}: {since} – {until} ({SOURCE_LABELS.get(a.source, a.source)})"


def _assignment_out(
    a: rm.PositionAssignment, infos: dict[str, PosInfo], who: dict[uuid.UUID, str]
) -> dict[str, Any]:
    info = infos.get(a.position_key)
    return {
        "id": a.id,
        "position_key": a.position_key,
        "position_name": info.name if info else None,
        "department": info.department if info else None,
        "source": a.source,
        "started_on": a.started_on,
        "ended_on": a.ended_on,
        "active": is_active(a.started_on, a.ended_on, today()),
        "org_import_id": a.org_import_id,
        "org_row_id": a.org_row_id,
        "employee_code": a.employee_code,
        "user_login": who.get(a.user_id) if a.user_id else None,
        "comment": a.comment,
        "created_at": a.created_at,
        "updated_at": a.updated_at,
    }


async def list_assignments(
    session: AsyncSession,
    contour: str,
    position_key: str | None,
    active: bool | None,
    source: str | None,
) -> list[dict[str, Any]]:
    pa = rm.PositionAssignment
    stmt = select(pa).where(pa.contour == contour)
    if position_key:
        stmt = stmt.where(pa.position_key == position_key)
    if source:
        stmt = stmt.where(pa.source == source)
    rows = list(
        (await session.execute(stmt.order_by(pa.position_key, pa.started_on, pa.id))).scalars()
    )
    if active is not None:
        rows = [a for a in rows if is_active(a.started_on, a.ended_on, today()) == active]
    infos = await positions_info(session, contour)
    who = await logins(session, (a.user_id for a in rows))
    return [_assignment_out(a, infos, who) for a in rows]


async def _assignment(
    session: AsyncSession, contour: str, assignment_id: int
) -> rm.PositionAssignment:
    a = await get_in(session, rm.PositionAssignment, contour, assignment_id)
    if a is None:
        raise AppError(404, ASSIGNMENT_NOT_FOUND)
    return a


async def _one(session: AsyncSession, contour: str, a: rm.PositionAssignment) -> dict[str, Any]:
    await session.refresh(a)
    who = await logins(session, [a.user_id])
    return _assignment_out(a, await positions_info(session, contour), who)


def _check_dates(started: date | None, ended: date | None) -> None:
    if started is not None and ended is not None and ended < started:
        raise AppError(422, "Дата окончания назначения раньше даты начала")


async def _check_refs(session: AsyncSession, contour: str, data: dict[str, Any]) -> None:
    """Сотрудник назначения — строка оргструктуры контура или учётная запись с ролью
    в контуре; комментарий — без ФИО (ADR-07)."""
    if contains_person_name(data.get("comment")):
        raise AppError(422, NAMES_FORBIDDEN)
    if data.get("org_row_id") is not None:
        found = await session.scalar(
            select(OrgRow.id)
            .join(OrgImport, OrgImport.id == OrgRow.import_id)
            .where(OrgRow.id == data["org_row_id"], OrgImport.contour == contour)
        )
        if found is None:
            raise AppError(422, "Строка оргструктуры не найдена в контуре")
    if data.get("user_id") is not None:
        # только активная учётная запись: отключённую назначить нельзя (ADR-22)
        role = await session.scalar(
            select(UserContourRole.role)
            .join(User, User.id == UserContourRole.user_id)
            .where(
                UserContourRole.user_id == data["user_id"],
                UserContourRole.contour == contour,
                User.is_active,
            )
        )
        if role is None and not await session.scalar(
            select(User.is_admin).where(User.id == data["user_id"], User.is_active)
        ):
            raise AppError(422, "Учётная запись не найдена или не имеет роли в контуре")


async def create_assignment(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Ручное назначение: должность контура, даты, сотрудник — строка оргструктуры,
    учётная запись или табельный код (всё необязательно, ФИО не принимается)."""
    await _check_position(session, contour, data["position_key"], current=True)
    _check_dates(data.get("started_on"), data.get("ended_on"))
    await _check_refs(session, contour, data)
    a = rm.PositionAssignment(contour=contour, source="manual", **data)
    session.add(a)
    await session.flush()
    Journal(session, contour, user).add(ASSIGNMENT, a.position_key, "created", None,
                                        _assignment_text(a), a.comment)  # fmt: skip
    await session.commit()
    return await _one(session, contour, a)


async def patch_assignment(
    session: AsyncSession, contour: str, assignment_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Даты и комментарий (у назначений из оргструктуры тоже: закрыть датой); сотрудник
    и должность у назначения из оргструктуры не меняются."""
    a = await _assignment(session, contour, assignment_id)
    if a.source == "org" and data.keys() & {"org_row_id", "user_id", "employee_code"}:
        raise AppError(409, "Сотрудник назначения из оргструктуры меняется загрузкой оргструктуры")
    _check_dates(data.get("started_on", a.started_on), data.get("ended_on", a.ended_on))
    await _check_refs(session, contour, data)
    before = _assignment_text(a)
    changed = [f for f, v in data.items() if getattr(a, f) != v]
    for f in changed:
        setattr(a, f, data[f])
    if changed:
        a.updated_at = cast(Any, func.now())
        await session.flush()
        Journal(session, contour, user).add(ASSIGNMENT, a.position_key, ", ".join(changed),
                                            before, _assignment_text(a))  # fmt: skip
    await session.commit()
    return await _one(session, contour, a)


async def delete_assignment(
    session: AsyncSession, contour: str, assignment_id: int, user: User
) -> None:
    """Удаляется только ручное назначение (ошибочное); назначение из оргструктуры
    закрывается датой окончания."""
    a = await _assignment(session, contour, assignment_id)
    if a.source == "org":
        raise AppError(409, "Назначение из оргструктуры не удаляется — укажите дату окончания")
    Journal(session, contour, user).add(ASSIGNMENT, a.position_key, "deleted",
                                        _assignment_text(a), None)  # fmt: skip
    await session.delete(a)
    await session.commit()


def _person_key(value: str | None) -> str:
    """Ключ сравнения сотрудника строк оргструктуры (только в памяти, не выводится)."""
    return " ".join((value or "").lower().replace("ё", "е").split())


async def sync_from_org(
    session: AsyncSession, contour: str, imp: OrgImport, jr: Journal
) -> dict[str, int]:
    """Назначения по загрузке оргструктуры: строка с сотрудником -> действующее назначение
    на её должность; сотрудник, оставшийся на должности, сохраняет назначение (ссылка
    переходит на новую строку; в т.ч. назначение, закрытое будущей датой, — второе не
    создаётся); исчезнувший — назначение закрывается днём до даты структуры. Строка без
    сотрудника или «вакансия» назначения не даёт. Назначения не удаляются: структура
    с датой раньше начала назначения его не трогает (история более поздней структуры
    сохраняется), новое назначение по такой структуре заканчивается до него."""
    on = imp.structure_date or today()
    rows = (
        await session.execute(
            select(OrgRow.id, OrgRow.key, OrgRow.fio)
            .where(OrgRow.import_id == imp.id)
            .order_by(OrgRow.row_no)
        )
    ).all()
    new: dict[str, list[tuple[int, str]]] = defaultdict(list)
    vacancies = 0
    for row_id, key, fio in rows:
        if is_vacant(fio):
            vacancies += 1
        else:
            new[key].append((row_id, _person_key(fio)))
    pa = rm.PositionAssignment
    old_rows = (
        await session.execute(
            select(pa, OrgRow.fio)
            .outerjoin(OrgRow, OrgRow.id == pa.org_row_id)
            .where(
                pa.contour == contour,
                pa.source == "org",
                pa.ended_on.is_(None) | (pa.ended_on >= on),  # действует на дату структуры
            )
            .order_by(pa.started_on.nulls_first(), pa.id)
        )
    ).all()
    old: dict[str, list[tuple[rm.PositionAssignment, str | None]]] = defaultdict(list)
    for a, fio in old_rows:
        old[a.position_key].append((a, _person_key(fio) if fio else None))
    opened = closed = kept = 0
    end = on - timedelta(days=1)
    for key in sorted(new.keys() | old.keys()):
        before = sum(1 for a, _ in old.get(key, []) if is_active(a.started_on, a.ended_on, on))
        pending = list(old.get(key, []))
        later = [a.started_on for a, _ in pending if a.started_on is not None and a.started_on > on]
        until = min(later) - timedelta(days=1) if later else None
        o = c = 0
        for row_id, person in new.get(key, []):
            match = next((x for x in pending if x[1] == person), None)
            if match is not None:
                pending.remove(match)
                match[0].org_row_id, match[0].org_import_id = row_id, imp.id
                kept += 1
                continue
            session.add(
                pa(
                    contour=contour,
                    position_key=key,
                    source="org",
                    started_on=on,
                    ended_on=until,
                    org_import_id=imp.id,
                    org_row_id=row_id,
                )
            )
            o += 1
        for a, _ in pending:
            if a.started_on is not None and a.started_on > on:
                continue  # из более поздней структуры — эта (старая) его не отменяет
            # открыто той же датой структуры (исправленный файл) — действовало только в этот день
            close_on = on if a.started_on == on else end
            if a.ended_on is None or a.ended_on > close_on:
                a.ended_on = close_on
                a.updated_at = cast(Any, func.now())
                c += 1
        if o or c:
            jr.add(ASSIGNMENT, key, "assignments", before, before - c + o,
                   f"загрузка оргструктуры №{imp.id}: открыто {o}, закрыто {c}")  # fmt: skip
        opened, closed = opened + o, closed + c
    await session.flush()
    return {"opened": opened, "closed": closed, "kept": kept, "vacancies": vacancies}


# ---------- сопоставление текста ----------


async def resolver(session: AsyncSession, contour: str) -> Resolver:
    infos = await positions_info(session, contour)
    aliases = (
        await session.execute(
            select(rm.MatchAlias).where(
                rm.MatchAlias.contour == contour, rm.MatchAlias.kind == "position"
            )
        )
    ).scalars()
    return Resolver(
        positions=current_names(infos),
        aliases={
            a.text_norm: (EXTERNAL if a.external else a.position_key or EXTERNAL) for a in aliases
        },
    )


async def entity_resolver(session: AsyncSession, contour: str) -> dict[str, int]:
    """Ключ текста -> id юрлица: однозначные названия юрлиц и журнал досопоставления
    (ключ или хэш текста — поиск через lookup_alias)."""
    by_name: dict[str, list[int]] = defaultdict(list)
    for eid, name in (
        await session.execute(
            select(rm.LegalEntity.id, rm.LegalEntity.name).where(rm.LegalEntity.contour == contour)
        )
    ).all():
        by_name[match_key(name)].append(eid)
    out = {k: v[0] for k, v in by_name.items() if len(v) == 1}
    aliases = (
        await session.execute(
            select(rm.MatchAlias.text_norm, rm.MatchAlias.legal_entity_id).where(
                rm.MatchAlias.contour == contour, rm.MatchAlias.kind == "legal_entity"
            )
        )
    ).all()
    out.update({k: eid for k, eid in aliases if eid is not None})
    return out


async def _alive_risks(session: AsyncSession, contour: str) -> list[rm.Risk]:
    rows = await session.execute(
        select(rm.Risk).where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None))
    )
    return alive(rows.scalars())


def alive(risks: Iterable[rm.Risk]) -> list[rm.Risk]:
    """Неудалённые риски по порядку кодов."""
    return sorted((r for r in risks if r.deleted_at is None), key=lambda r: code_number(r.code))


async def _maybe_method(session: AsyncSession, contour: str) -> Loaded | None:
    try:
        return await active_methodology(session, contour)
    except AppError:
        return None


async def rule_links(session: AsyncSession, contour: str) -> dict[int, dict[str, str]]:
    """Номер правила -> {ключ должности: origin}, в т.ч. исключения (excluded)."""
    rows = await session.execute(
        select(
            rm.GradeRulePosition.rule_no,
            rm.GradeRulePosition.position_key,
            rm.GradeRulePosition.origin,
        ).where(rm.GradeRulePosition.contour == contour)
    )
    out: dict[int, dict[str, str]] = defaultdict(dict)
    for no, key, origin in rows.all():
        out[no][key] = origin
    return out


def linked(have: dict[str, str]) -> dict[str, str]:
    """Связи правила без исключений (снятых вручную должностей)."""
    return {k: o for k, o in have.items() if o != EXCLUDED}


async def _sync_rules(
    session: AsyncSession, contour: str, res: Resolver, method: Loaded | None, jr: Journal
) -> int:
    """Автосвязи правил с должностями = сопоставленные части «кто реагирует»; ручные
    связи и исключения (снятые вручную) не трогаются. Возвращает число правил, у которых
    связи изменились."""
    if method is None:
        return 0
    links = await rule_links(session, contour)
    changed = 0
    for rule in method.rules:
        have = links.get(rule.sort, {})
        auto = {k for k, o in have.items() if o == "auto"}
        wanted = set(resolved_keys(rule.responders_text, res)) - {
            k for k, o in have.items() if o != "auto"
        }
        if auto == wanted:
            continue
        for key in auto - wanted:
            await session.execute(
                delete(rm.GradeRulePosition).where(
                    rm.GradeRulePosition.contour == contour,
                    rm.GradeRulePosition.rule_no == rule.sort,
                    rm.GradeRulePosition.position_key == key,
                )
            )
        session.add_all(
            rm.GradeRulePosition(contour=contour, rule_no=rule.sort, position_key=k, origin="auto")
            for k in sorted(wanted - auto)
        )
        after = sorted((set(linked(have)) - auto) | wanted)
        jr.add("risk_grade_rule", str(rule.sort), "positions", sorted(linked(have)), after,
               "автосопоставление «кто реагирует»")  # fmt: skip
        changed += 1
    await session.flush()
    return changed


async def refresh_process_flags(session: AsyncSession, contour: str) -> list[str]:
    """Пометки «разрыв» поля processes у рисков = связи с номерами, которых нет в перечне
    процессов контура (сверка по тексту: пометки импорта с тем же текстом сохраняются).
    Возвращает номера-разрывы."""
    numbers = set(
        (await session.execute(select(Process.number).where(Process.contour == contour))).scalars()
    )
    links = (
        await session.execute(
            select(rm.Risk.code, rm.RiskProcess.process_number)
            .join(rm.RiskProcess, rm.RiskProcess.risk_id == rm.Risk.id)
            .where(rm.Risk.contour == contour)
        )
    ).all()
    wanted = {(code, f"Процесс {n} отсутствует в перечне") for code, n in links if n not in numbers}
    f = rm.DataQualityFlag
    existing = (
        await session.execute(
            select(f).where(
                f.contour == contour, f.entity == "risk", f.field == "processes", f.kind == "gap"
            )
        )
    ).scalars()
    seen: set[tuple[str, str | None]] = set()
    for flag in existing:
        pair = (flag.entity_key, flag.text)
        if pair in wanted and pair not in seen:
            seen.add(pair)
        else:
            await session.delete(flag)
    session.add_all(
        f(contour=contour, entity="risk", entity_key=code, field="processes", kind="gap", text=t)
        for code, t in sorted(wanted - seen)
    )
    await session.flush()
    return sorted({n for _, n in links if n not in numbers}, key=_number_key)


def _number_key(number: str) -> tuple[int, ...]:
    return tuple(int(x) if x.isdigit() else 0 for x in number.split("."))


def fill_owner(risk: rm.Risk, res: Resolver) -> str | None:
    """Должность владельца по тексту, если она не выбрана и не снята вручную."""
    if risk.owner_position_origin == MANUAL or risk.owner_position_key or not risk.owner_text:
        return None
    keys = resolved_keys(risk.owner_text, res)
    return keys[0] if keys else None


def missing_controls(risk: rm.Risk, res: Resolver) -> list[str]:
    """Сопоставленные по тексту должности контроля, которых нет у риска и которые не сняты
    вручную."""
    have = set(risk.control_position_keys or []) | set(risk.control_positions_excluded or [])
    return [k for k in resolved_keys(risk.control_text, res) if k not in have]


async def link_committee_entities(
    session: AsyncSession, contour: str, jr: Journal, comment: str
) -> int:
    """Юрлица неудалённых записей комитета без юрлица — по названию или журналу
    досопоставления. Возвращает число сопоставленных записей."""
    entities = await entity_resolver(session, contour)
    records = 0
    for rec in (
        await session.execute(
            select(rm.CommitteeRecord).where(
                rm.CommitteeRecord.contour == contour,
                rm.CommitteeRecord.deleted_at.is_(None),
                rm.CommitteeRecord.legal_entity_id.is_(None),
                rm.CommitteeRecord.legal_entity_text.is_not(None),
            )
        )
    ).scalars():
        eid = lookup_alias(entities, match_key(rec.legal_entity_text))
        if eid is not None:
            rec.legal_entity_id = eid
            jr.add("risk_committee", f"{rec.code}#{rec.id}", "legal_entity_id", None, eid, comment)
            records += 1
    await session.flush()
    return records


async def relink(
    session: AsyncSession, contour: str, jr: Journal, comment: str, *, dry_run: bool = False
) -> dict[str, Any]:
    """Досопоставление однозначного: владелец (если должность не выбрана и не снята
    вручную), недостающие должности контроля (кроме снятых вручную), автосвязи правил
    реагирования, юрлица записей комитета без юрлица, пометки «разрыв» процессов. Ручной
    выбор не меняется. Коммит — у вызывающего; dry_run — предпросмотр загрузки перечня
    (вызывающий откатит транзакцию), отмечается в логе."""
    res = await resolver(session, contour)
    owners = controls = 0
    for risk in await _alive_risks(session, contour):
        key = fill_owner(risk, res)
        if key is not None:
            jr.add("risk", risk.code, "owner_position_key", None, key, comment)
            risk.owner_position_key, risk.owner_position_origin = key, AUTO
            owners += 1
        add = missing_controls(risk, res)
        if add:
            have = list(risk.control_position_keys or [])
            jr.add("risk", risk.code, "control_position_keys", have, have + add, comment)
            risk.control_position_keys = have + add
            controls += 1
    rules = await _sync_rules(session, contour, res, await _maybe_method(session, contour), jr)
    records = await link_committee_entities(session, contour, jr, comment)
    gaps = await refresh_process_flags(session, contour)
    await session.flush()
    out = {
        "owners": owners,
        "controls": controls,
        "rules": rules,
        "legal_entities": records,
        "process_gaps": gaps,
    }
    counts = {k: v for k, v in out.items() if k != "process_gaps"}
    log.info("risk_relink", extra={"contour": contour, "dry_run": dry_run, **counts})
    return out


async def unmatched_counts(
    session: AsyncSession, contour: str, risks: Iterable[rm.Risk] | None = None
) -> dict[str, int]:
    """Сводка несопоставленного для ответов досопоставления и загрузок — без кандидатов
    (без расчёта похожести). risks — уже загруженные риски контура (любые, в т.ч.
    удалённые)."""
    summary = (await report(session, contour, light=True, risks=risks))["summary"]
    return cast(dict[str, int], summary["unmatched"])


async def relink_now(session: AsyncSession, contour: str, user: User) -> dict[str, Any]:
    """Досопоставление по запросу — под блокировкой перечня процессов контура (пометки
    «разрыв»)."""
    await contour_lock(session, contour)
    jr = Journal(session, contour, user)
    out = await relink(session, contour, jr, "досопоставление по запросу")
    out["unmatched"] = await unmatched_counts(session, contour)
    await session.commit()
    return out


class _System:
    """Автор записи журнала без учётной записи (служебная операция)."""

    id = None


async def journal_for(session: AsyncSession, contour: str, user_id: uuid.UUID | None) -> Journal:
    """Журнал от имени пользователя загрузки (без учётной записи — служебная запись)."""
    user = await session.get(User, user_id) if user_id else None
    return Journal(session, contour, user or cast(User, _System()))


async def after_org_import(
    session: AsyncSession, contour: str, imp: OrgImport, user_id: uuid.UUID | None
) -> dict[str, Any]:
    """Загрузка оргструктуры в контур модуля рисков: назначения и досопоставление. Пометки
    «разрыв» процессов — под блокировкой перечня процессов контура (как создание и удаление
    процессов): иначе параллельное изменение перечня оставит устаревшую пометку."""
    await contour_lock(session, contour)
    jr = await journal_for(session, contour, user_id)
    assignments = await sync_from_org(session, contour, imp, jr)
    result = await relink(session, contour, jr, f"загрузка оргструктуры №{imp.id}")
    result["unmatched"] = await unmatched_counts(session, contour)
    return {"assignments": assignments, "relink": result}


async def after_process_import(
    session: AsyncSession,
    contour: str,
    user_id: uuid.UUID | None,
    import_id: int,
    *,
    dry_run: bool = False,
) -> dict[str, Any]:
    jr = await journal_for(session, contour, user_id)
    result = await relink(
        session, contour, jr, f"загрузка перечня процессов №{import_id}", dry_run=dry_run
    )
    result["unmatched"] = await unmatched_counts(session, contour)
    return result


# ---------- отчёт несопоставленного ----------


def _cands(text: str, infos: dict[str, PosInfo]) -> list[dict[str, Any]]:
    out = []
    for p, score in candidates(text, current_names(infos)):
        info = infos[p.key]
        out.append(
            {
                "key": p.key,
                "name": p.name,
                "department": info.department,
                "block": info.block,
                "score": score,
            }
        )
    return out


def _group(
    groups: dict[str, dict[str, Any]], part: str, ref_field: str, ref: Any, res: Resolver
) -> None:
    """Группа отчёта по ключу текста: текст без скобок с маскированными ФИО, id — хэш
    ключа (по нему сопоставление применяется к исходному тексту), has_person_name — текст
    с ФИО (исправить в книге/карточке)."""
    key = match_key(part)
    g = groups.get(key)
    if g is None:
        clean = strip_notes(part)
        g = groups[key] = {
            "text": mask_person_names(clean),
            "id": group_id(key),
            "has_person_name": contains_person_name(clean),
            "risks": [],
            "rules": [],
            "ambiguous": len(res.same_name(part)) > 1,
            "candidates": [],
        }
    if ref not in g[ref_field]:
        g[ref_field].append(ref)


async def report(
    session: AsyncSession,
    contour: str,
    *,
    light: bool = False,
    risks: Iterable[rm.Risk] | None = None,
) -> dict[str, Any]:
    """Несопоставленное: владельцы, контроль, «кто реагирует» правил, процессы-разрывы,
    юрлица записей комитета — по тексту, с рисками/правилами и кандидатами. Плюс сводка
    ссылок колонки V (ВНД и процессы). light — без кандидатов (для сводок)."""
    res = await resolver(session, contour)
    infos = await positions_info(session, contour)
    active = await active_starts(session, contour)
    risks = alive(risks) if risks is not None else await _alive_risks(session, contour)
    owners: dict[str, dict[str, Any]] = {}
    controls: dict[str, dict[str, Any]] = {}
    external: dict[str, dict[str, Any]] = {}
    owner_risks: set[str] = set()
    control_risks: set[str] = set()
    for r in risks:
        for p in unmatched_parts(r.owner_text, res, [r.owner_position_key]):
            _group(owners, p, "risks", r.code, res)
            owner_risks.add(r.code)
        for p in unmatched_parts(r.control_text, res, r.control_position_keys or []):
            _group(controls, p, "risks", r.code, res)
            control_risks.add(r.code)
        for p in split_semicolon(r.owner_text) + split_semicolon(r.control_text):
            if res.resolve(p) == EXTERNAL:
                _group(external, p, "risks", r.code, res)
    method = await _maybe_method(session, contour)
    links = {no: linked(have) for no, have in (await rule_links(session, contour)).items()}
    responders: dict[str, dict[str, Any]] = {}
    rules_open: set[int] = set()
    rules_total = len(method.rules) if method else 0
    for rule in method.rules if method else []:
        for p in unmatched_parts(rule.responders_text, res, list(links.get(rule.sort, {}))):
            _group(responders, p, "rules", rule.sort, res)
            rules_open.add(rule.sort)
        for p in split_semicolon(rule.responders_text):
            if res.resolve(p) == EXTERNAL:
                _group(external, p, "rules", rule.sort, res)
    if not light:
        for groups in (owners, controls, responders):
            for g in groups.values():
                g["candidates"] = _cands(g["text"], infos)

    numbers = set(
        (await session.execute(select(Process.number).where(Process.contour == contour))).scalars()
    )
    code_by_id = {r.id: r.code for r in risks}
    proc_links = (
        await session.execute(
            select(rm.RiskProcess.risk_id, rm.RiskProcess.process_number).where(
                rm.RiskProcess.contour == contour
            )
        )
    ).all()
    gaps: dict[str, list[str]] = defaultdict(list)
    for rid, number in proc_links:
        if number not in numbers and rid in code_by_id:
            gaps[number].append(code_by_id[rid])
    vnd_links = (
        await session.execute(
            select(rm.RiskVnd.risk_id, rm.RiskVnd.vnd_id).where(rm.RiskVnd.contour == contour)
        )
    ).all()
    alive_vnd = [(rid, v) for rid, v in vnd_links if rid in code_by_id]
    alive_proc = [(rid, n) for rid, n in proc_links if rid in code_by_id]
    mentions = [link_mentions(r.links_text) for r in risks]

    entity_rows = (
        await session.execute(
            select(rm.LegalEntity.id, rm.LegalEntity.name).where(rm.LegalEntity.contour == contour)
        )
    ).all()
    le_groups: dict[str, dict[str, Any]] = {}
    for rec in await _open_records(session, contour):
        text = strip_notes(rec.legal_entity_text)
        key = match_key(text)
        if not key or key == "все":
            continue
        eg = le_groups.get(key)
        if eg is None:
            eg = le_groups[key] = {
                "text": mask_person_names(text),
                "id": group_id(key),
                "has_person_name": contains_person_name(text),
                "records": [],
                "risks": [],
                "candidates": []
                if light
                else [
                    {"id": eid, "name": name, "score": sc}
                    for eid, name in entity_rows
                    if (sc := similarity(text, name)) >= 0.5
                ],
            }
        eg["records"].append(rec.code)
        code = code_by_id.get(rec.risk_id or 0)
        if code and code not in eg["risks"]:
            eg["risks"].append(code)

    def ordered(groups: dict[str, dict[str, Any]], ref: str) -> list[dict[str, Any]]:
        return sorted(groups.values(), key=lambda g: (-len(g[ref]), g["text"].lower()))

    owned = [r for r in risks if r.owner_position_key]
    summary = {
        "risks": len(risks),
        "owners_linked": len(owned),
        "owners_vacant": sum(1 for r in owned if not active.get(r.owner_position_key or "")),
        "rules": rules_total,
        "rules_linked": sum(1 for rule in method.rules if links.get(rule.sort)) if method else 0,
        "unmatched": {
            "owners": len(owner_risks),
            "controls": len(control_risks),
            "responders": len(rules_open),
            "processes": len(gaps),
            "legal_entities": sum(len(g["records"]) for g in le_groups.values()),
        },
        "references": {
            "mentions": sum(m.vnd + m.processes for m in mentions),
            "vnd_mentions": sum(m.vnd for m in mentions),
            "process_mentions": sum(m.processes for m in mentions),
            "codes": len({v for _, v in alive_vnd}) + len({n for _, n in alive_proc}),
            "vnd_links": len(alive_vnd),
            "vnd_codes": len({v for _, v in alive_vnd}),
            "process_links": len(alive_proc),
            "process_codes": len({n for _, n in alive_proc}),
            "process_gaps": sorted(gaps, key=_number_key),
        },
    }
    return {
        "summary": summary,
        "owners": ordered(owners, "risks"),
        "controls": ordered(controls, "risks"),
        "responders": ordered(responders, "rules"),
        "external": sorted(external.values(), key=lambda g: g["text"].lower()),
        "processes": [
            {"number": n, "risks": sorted(c, key=code_number)}
            for n, c in sorted(gaps.items(), key=lambda x: _number_key(x[0]))
        ],
        "legal_entities": ordered(le_groups, "records"),
    }


async def _open_records(session: AsyncSession, contour: str) -> list[rm.CommitteeRecord]:
    """Неудалённые записи комитета без юрлица."""
    rows = await session.execute(
        select(rm.CommitteeRecord)
        .where(
            rm.CommitteeRecord.contour == contour,
            rm.CommitteeRecord.deleted_at.is_(None),
            rm.CommitteeRecord.legal_entity_id.is_(None),
        )
        .order_by(rm.CommitteeRecord.code)
    )
    return list(rows.scalars())


# ---------- досопоставление ----------


@dataclass(frozen=True)
class _Text:
    """Текст для досопоставления: label — без скобок, ФИО маскированы (в журнал и
    словарь); key — ключ сопоставления; norm — ключ записи словаря (текст с ФИО — хэш);
    gid — идентификатор группы отчёта (в журнал вместо текста)."""

    label: str
    key: str
    norm: str
    gid: str


def _text_of(clean: str) -> _Text:
    key = match_key(clean)
    if not key:
        raise AppError(422, "Пустой текст для сопоставления")
    hashed = contains_person_name(clean) or len(key) > 500
    return _Text(mask_person_names(clean)[:500], key, alias_norm(key, hashed), group_id(key))


def _clean_text(text: str) -> _Text:
    """Введённый текст: без скобок; ФИО — 422 (в журнал и словарь не пишется)."""
    clean = strip_notes(text)
    if contains_person_name(text) or contains_person_name(clean):
        raise AppError(422, NAMES_FORBIDDEN)
    return _text_of(clean)


async def _group_texts(session: AsyncSession, contour: str, kind: str) -> dict[str, str]:
    """Идентификатор группы -> исходный текст (без скобок): части владельца, контроля
    и «кто реагирует» (kind position) или «Объект (юрлицо)» записей комитета."""
    texts: list[str] = []
    if kind == "position":
        for r in await _alive_risks(session, contour):
            texts += split_semicolon(r.owner_text) + split_semicolon(r.control_text)
        method = await _maybe_method(session, contour)
        for rule in method.rules if method else []:
            texts += split_semicolon(rule.responders_text)
    else:
        texts = [rec.legal_entity_text or "" for rec in await _open_records(session, contour)]
    out: dict[str, str] = {}
    for t in texts:
        clean = strip_notes(t)
        if match_key(clean):
            out.setdefault(group_id(match_key(clean)), clean)
    return out


async def _target_text(
    session: AsyncSession, contour: str, kind: str, text: str | None, group: str | None
) -> _Text:
    if group is None:
        return _clean_text(text or "")
    found = (await _group_texts(session, contour, kind)).get(group)
    if found is None:
        raise AppError(404, GROUP_NOT_FOUND)
    return _text_of(found)


async def _alias(session: AsyncSession, contour: str, kind: str, norm: str) -> rm.MatchAlias | None:
    return await session.scalar(
        select(rm.MatchAlias).where(
            rm.MatchAlias.contour == contour,
            rm.MatchAlias.kind == kind,
            rm.MatchAlias.text_norm == norm,
        )
    )


def _alias_target(a: rm.MatchAlias | None) -> str | None:
    if a is None:
        return None
    if a.kind == "legal_entity":
        return f"юрлицо #{a.legal_entity_id}"
    return "внешняя роль" if a.external else a.position_key


def _has_part(text: str | None, key: str) -> bool:
    return any(match_key(p) == key for p in split_semicolon(text))


async def match_position(
    session: AsyncSession,
    contour: str,
    text: str | None,
    group: str | None,
    position_key: str | None,
    user: User,
) -> dict[str, Any]:
    """Массовое сопоставление текста (или группы отчёта по id — к исходному тексту, даже
    если в отчёте он маскирован) с должностью последней оргструктуры (или «внешней ролью»
    при position_key = None): запись в журнал досопоставления и применение ко всем рискам
    (владелец без должности, недостающий контроль) и правилам реагирования с этим текстом.
    Повторное сопоставление того же текста с другой должностью переводит автосвязи,
    поставленные прежним сопоставлением; ручной выбор не меняется. Под блокировкой перечня
    процессов контура: досопоставление пересчитывает пометки «разрыв»."""
    await contour_lock(session, contour)
    t = await _target_text(session, contour, "position", text, group)
    if position_key is not None:
        await _check_position(session, contour, position_key, current=True)
    jr = Journal(session, contour, user)
    alias = await _alias(session, contour, "position", t.norm)
    old_target = alias.position_key if alias and not alias.external else None
    before = _alias_target(alias)
    if alias is None:
        alias = rm.MatchAlias(contour=contour, kind="position", text_norm=t.norm, label=t.label)
        session.add(alias)
    alias.position_key, alias.external = position_key, position_key is None
    alias.label, alias.created_by = t.label, user.id
    jr.add(LINKING, f"position:{t.gid}", "alias", before, _alias_target(alias), t.label)
    comment = f"досопоставление «{t.label}»"
    moved = 0
    if old_target and old_target != position_key:  # перевод автосвязей прежнего сопоставления
        for risk in await _alive_risks(session, contour):
            if (
                risk.owner_position_key == old_target
                and risk.owner_position_origin != MANUAL
                and _has_part(risk.owner_text, t.key)
            ):
                jr.add("risk", risk.code, "owner_position_key", old_target, position_key, comment)
                risk.owner_position_key = position_key
                risk.owner_position_origin = AUTO if position_key else None
                moved += 1
            keys = list(risk.control_position_keys or [])
            if (
                old_target in keys
                and old_target not in (risk.control_positions_manual or [])
                and _has_part(risk.control_text, t.key)
            ):
                new = [k for k in keys if k != old_target]
                excluded = risk.control_positions_excluded or []
                if position_key and position_key not in new and position_key not in excluded:
                    new.append(position_key)
                jr.add("risk", risk.code, "control_position_keys", keys, new, comment)
                risk.control_position_keys = new
                moved += 1
    await session.flush()
    out = await relink(session, contour, jr, comment)
    out["moved"] = moved
    out["unmatched"] = await unmatched_counts(session, contour)
    out["alias"] = alias_out(alias, await positions_info(session, contour), {})
    out["journal_entries"] = jr.entries
    await session.commit()
    return out


async def match_legal_entity(
    session: AsyncSession,
    contour: str,
    text: str | None,
    group: str | None,
    legal_entity_id: int,
    user: User,
) -> dict[str, Any]:
    """Сопоставление текста «Объект (юрлицо)» записей комитета (или группы отчёта по id)
    с юрлицом контура: применяется ко всем записям с этим текстом без юрлица и при
    повторной загрузке. Под блокировкой перечня процессов контура (пометки «разрыв»)."""
    await contour_lock(session, contour)
    t = await _target_text(session, contour, "legal_entity", text, group)
    entity = await get_in(session, rm.LegalEntity, contour, legal_entity_id)
    if entity is None:
        raise AppError(422, "Юрлицо не найдено в контуре")
    jr = Journal(session, contour, user)
    alias = await _alias(session, contour, "legal_entity", t.norm)
    before, old_id = _alias_target(alias), alias.legal_entity_id if alias else None
    if alias is None:
        alias = rm.MatchAlias(contour=contour, kind="legal_entity", text_norm=t.norm, label=t.label)
        session.add(alias)
    alias.legal_entity_id, alias.label, alias.created_by = entity.id, t.label, user.id
    jr.add(LINKING, f"legal_entity:{t.gid}", "alias", before, _alias_target(alias), t.label)
    comment = f"досопоставление «{t.label}»"
    moved = 0
    if old_id and old_id != entity.id:
        for rec in (
            await session.execute(
                select(rm.CommitteeRecord).where(
                    rm.CommitteeRecord.contour == contour,
                    rm.CommitteeRecord.deleted_at.is_(None),
                    rm.CommitteeRecord.legal_entity_id == old_id,
                )
            )
        ).scalars():
            if match_key(rec.legal_entity_text) == t.key:
                jr.add("risk_committee", f"{rec.code}#{rec.id}", "legal_entity_id", old_id,
                       entity.id, comment)  # fmt: skip
                rec.legal_entity_id = entity.id
                moved += 1
    await session.flush()
    out = await relink(session, contour, jr, comment)
    out["moved"] = moved
    out["unmatched"] = await unmatched_counts(session, contour)
    out["alias"] = alias_out(alias, {}, {entity.id: entity.name})
    out["journal_entries"] = jr.entries
    await session.commit()
    return out


def alias_out(
    a: rm.MatchAlias, infos: dict[str, PosInfo], entities: dict[int, str]
) -> dict[str, Any]:
    info = infos.get(a.position_key or "")
    return {
        "id": a.id,
        "kind": a.kind,
        "group_id": alias_group_id(a.text_norm),
        "text": mask_person_names(a.label),
        "position_key": a.position_key,
        "position_name": info.name if info else None,
        "external": a.external,
        "legal_entity_id": a.legal_entity_id,
        "legal_entity_name": entities.get(a.legal_entity_id or 0),
        "created_at": a.created_at,
    }


async def list_aliases(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    rows = list(
        (
            await session.execute(
                select(rm.MatchAlias)
                .where(rm.MatchAlias.contour == contour)
                .order_by(rm.MatchAlias.kind, rm.MatchAlias.label, rm.MatchAlias.id)
            )
        ).scalars()
    )
    entities = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()
    )
    infos = await positions_info(session, contour)
    return [alias_out(a, infos, entities) for a in rows]


async def delete_alias(session: AsyncSession, contour: str, alias_id: int, user: User) -> None:
    """Сопоставление удаляется из журнала; уже выбранные должности рисков остаются,
    автосвязи правил пересчитываются. Под блокировкой перечня процессов контура (пометки
    «разрыв»)."""
    await contour_lock(session, contour)
    alias = await get_in(session, rm.MatchAlias, contour, alias_id)
    if alias is None:
        raise AppError(404, "Сопоставление не найдено")
    jr = Journal(session, contour, user)
    label = mask_person_names(alias.label)
    jr.add(LINKING, f"{alias.kind}:{alias_group_id(alias.text_norm)}", "alias",
           _alias_target(alias), None, label)  # fmt: skip
    await session.delete(alias)
    await session.flush()
    await relink(session, contour, jr, f"сопоставление «{label}» удалено")
    await session.commit()


# ---------- связи риска ----------


async def put_risk_processes(
    session: AsyncSession, contour: str, risk: rm.Risk, numbers: list[str], user: User
) -> None:
    """Процессы риска = numbers (номера «№ БП»; номера вне перечня — связь «разрыв»).
    Новые связи — ручные; повторная загрузка книги их не снимает. Под блокировкой перечня
    процессов контура: пометки «разрыв» не расходятся с параллельным созданием и удалением
    процессов."""
    await contour_lock(session, contour)
    wanted = list(dict.fromkeys(normalize_number(n) for n in numbers if normalize_number(n)))
    rows = (
        await session.execute(
            select(rm.RiskProcess).where(
                rm.RiskProcess.contour == contour, rm.RiskProcess.risk_id == risk.id
            )
        )
    ).scalars()
    have = {p.process_number: p for p in rows}
    jr = Journal(session, contour, user)
    if set(have) == set(wanted):
        return
    for n in set(have) - set(wanted):
        await session.delete(have[n])
    session.add_all(
        rm.RiskProcess(risk_id=risk.id, process_number=n, contour=contour, origin="manual")
        for n in wanted
        if n not in have
    )
    jr.add("risk", risk.code, "processes", sorted(have, key=_number_key),
           sorted(wanted, key=_number_key))  # fmt: skip
    risk.updated_at = cast(Any, func.now())
    await session.flush()
    await refresh_process_flags(session, contour)
    await session.commit()


async def put_risk_vnd(
    session: AsyncSession, contour: str, risk: rm.Risk, vnd_ids: list[int], user: User
) -> None:
    wanted = list(dict.fromkeys(vnd_ids))
    found = {
        v.id: v
        for v in (
            await session.execute(
                select(rm.Vnd).where(rm.Vnd.contour == contour, rm.Vnd.id.in_(wanted))
            )
        ).scalars()
    }
    missing = [i for i in wanted if i not in found]
    if missing:
        raise AppError(422, "ВНД не найдены: " + ", ".join(map(str, missing)))
    rows = (
        await session.execute(
            select(rm.RiskVnd).where(rm.RiskVnd.contour == contour, rm.RiskVnd.risk_id == risk.id)
        )
    ).scalars()
    have = {link.vnd_id: link for link in rows}
    if set(have) == set(wanted):
        return
    names = dict(
        (
            await session.execute(
                select(rm.Vnd.id, rm.Vnd.source_key).where(
                    rm.Vnd.contour == contour, rm.Vnd.id.in_(set(have) | set(wanted))
                )
            )
        ).all()
    )
    for i in set(have) - set(wanted):
        await session.delete(have[i])
    session.add_all(
        rm.RiskVnd(risk_id=risk.id, vnd_id=i, contour=contour, origin="manual")
        for i in wanted
        if i not in have
    )
    Journal(session, contour, user).add(
        "risk", risk.code, "vnd", sorted(names[i] for i in have), sorted(names[i] for i in wanted)
    )
    risk.updated_at = cast(Any, func.now())
    await session.commit()


async def put_risk_legal_entities(
    session: AsyncSession, contour: str, risk: rm.Risk, ids: list[int], user: User
) -> None:
    """Применимость к юрлицам — только исключения: пустой список — все юрлица."""
    wanted = list(dict.fromkeys(ids))
    names = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()
    )
    missing = [i for i in wanted if i not in names]
    if missing:
        raise AppError(422, "Юрлица не найдены: " + ", ".join(map(str, missing)))
    have = list(
        (
            await session.execute(
                select(rm.RiskLegalEntity.legal_entity_id).where(
                    rm.RiskLegalEntity.contour == contour, rm.RiskLegalEntity.risk_id == risk.id
                )
            )
        ).scalars()
    )
    if set(have) == set(wanted):
        return
    await session.execute(
        delete(rm.RiskLegalEntity).where(
            rm.RiskLegalEntity.contour == contour, rm.RiskLegalEntity.risk_id == risk.id
        )
    )
    session.add_all(
        rm.RiskLegalEntity(risk_id=risk.id, legal_entity_id=i, contour=contour) for i in wanted
    )
    Journal(session, contour, user).add(
        "risk",
        risk.code,
        "legal_entities",
        sorted(names[i] for i in have) or "все",
        sorted(names[i] for i in wanted) or "все",
    )
    risk.updated_at = cast(Any, func.now())
    await session.commit()


async def put_rule_positions(
    session: AsyncSession, contour: str, rule_no: int, keys: list[str], user: User
) -> None:
    """Должности «кто реагирует» правила = keys: выбранные вручную — ручные связи,
    автосвязи из списка сохраняются; снятые — исключения (автосопоставление их не
    возвращает)."""
    method = await active_methodology(session, contour)
    if rule_no not in {r.sort for r in method.rules}:
        raise AppError(404, "Правило реагирования не найдено")
    wanted = list(dict.fromkeys(keys))
    if wanted:
        found = set(
            (
                await session.execute(
                    select(Position.key).where(
                        Position.contour == contour, Position.key.in_(wanted)
                    )
                )
            ).scalars()
        )
        missing = [k for k in wanted if k not in found]
        if missing:
            raise AppError(422, "Должности не найдены в контуре: " + ", ".join(missing))
    have = (await rule_links(session, contour)).get(rule_no, {})
    current = linked(have)
    if set(current) == set(wanted):
        return
    grp = rm.GradeRulePosition
    for key in (set(current) - set(wanted)) | (set(wanted) & (set(have) - set(current))):
        await session.execute(
            update(grp)
            .where(grp.contour == contour, grp.rule_no == rule_no, grp.position_key == key)
            .values(origin=MANUAL if key in wanted else EXCLUDED)
        )
    session.add_all(
        grp(contour=contour, rule_no=rule_no, position_key=k, origin=MANUAL)
        for k in wanted
        if k not in have
    )
    Journal(session, contour, user).add(
        "risk_grade_rule", str(rule_no), "positions", sorted(current), sorted(wanted)
    )
    await session.commit()


async def rule_positions(
    session: AsyncSession, contour: str, method: Loaded
) -> dict[int, dict[str, Any]]:
    """Номер правила -> должности «кто реагирует» и несопоставленные части текста."""
    res = await resolver(session, contour)
    refs = await link_refs(session, contour)
    links = await rule_links(session, contour)
    out: dict[int, dict[str, Any]] = {}
    for rule in method.rules:
        have = linked(links.get(rule.sort, {}))
        out[rule.sort] = {
            "responder_positions": [{**refs.ref(k), "origin": have[k]} for k in sorted(have)],
            "responders_unmatched": [
                mask_person_names(p) for p in unmatched_parts(rule.responders_text, res, list(have))
            ],
        }
    return out


def manual_choice(risk: rm.Risk, values: dict[str, Any]) -> None:
    """Выбор должностей в карточке (создание, правка, массовая операция): владелец —
    ручной, если должность выбрана или изменена; должности контроля — добавленные
    становятся ручными, снятые — исключениями (досопоставление и загрузки их не
    возвращают). Вызывать до записи значений в риск."""
    if "owner_position_key" in values:
        key = values["owner_position_key"]
        if key is not None or risk.owner_position_key is not None:
            risk.owner_position_origin = MANUAL
    if "control_position_keys" in values:
        old = list(risk.control_position_keys or [])
        new = list(values["control_position_keys"] or [])
        added, removed = set(new) - set(old), set(old) - set(new)
        manual = [k for k in risk.control_positions_manual or [] if k not in removed]
        excluded = [k for k in risk.control_positions_excluded or [] if k not in added]
        risk.control_positions_manual = manual + sorted(added - set(manual))
        risk.control_positions_excluded = excluded + sorted(removed - set(excluded))


# ---------- процессы: панель и профиль ----------


def _zones() -> dict[str, int]:
    return {**dict.fromkeys(ZONE_ORDER, 0), "none": 0}


async def _risk_briefs(
    session: AsyncSession, contour: str, risks: Iterable[rm.Risk]
) -> list[dict[str, Any]]:
    risks = list(risks)
    current = await current_assessments(session, contour, [r.id for r in risks])
    zones = await zones_by_id(session, contour)
    refs = await link_refs(session, contour)
    out = []
    for r in risks:
        a = current.get(r.id)
        zone = zones.get(a.zone_id) if a and a.zone_id is not None else None
        owner = refs.ref(r.owner_position_key) if r.owner_position_key else None
        out.append(
            {
                "code": r.code,
                "name": r.name,
                "priority_code": a.priority_code if a else None,
                "score": a.score if a else None,
                "zone_code": a.zone_code if a else None,
                "zone_name": zone.name if zone else None,
                "zone_color": zone.color if zone else None,
                "owner_text": public_text(r.owner_text),
                "owner_position": owner,
                "owner_vacant": owner is not None and not owner["assigned"],
                "process_numbers": refs.processes.get(r.id, []),
            }
        )
    return out


def _profile(briefs: list[dict[str, Any]]) -> dict[str, Any]:
    zones = _zones()
    scores = [b["score"] for b in briefs if b["score"] is not None]
    for b in briefs:
        zones[b["zone_code"] if b["zone_code"] in zones else "none"] += 1
    return {
        "total": len(briefs),
        "zones": zones,
        "avg_score": float(avg) if (avg := round1(scores)) is not None else None,  # как лист 4
        "max_score": max(scores) if scores else None,
        "vacant_owners": sum(1 for b in briefs if b["owner_vacant"]),
    }


def _top(briefs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(briefs, key=lambda b: (-(b["score"] or 0), code_number(b["code"])))[:TOP]


async def _process_links(session: AsyncSession, contour: str) -> list[tuple[rm.Risk, str]]:
    rows = await session.execute(
        select(rm.Risk, rm.RiskProcess.process_number)
        .join(rm.RiskProcess, rm.RiskProcess.risk_id == rm.Risk.id)
        .where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None))
    )
    return [(r, n) for r, n in rows.all()]


async def process_risks(
    session: AsyncSession, contour: str, number: str, descendants: bool
) -> dict[str, Any]:
    """Панель процесса: риски процесса (с подпроцессами при descendants), профиль риска
    (число по зонам, средний и максимальный балл, вакантные владельцы), топ по баллу."""
    number = normalize_number(number)
    proc = await session.get(Process, (contour, number))
    links = await _process_links(session, contour)
    picked: dict[int, rm.Risk] = {}
    for risk, n in links:
        if n == number or (descendants and descends(n, number)):
            picked[risk.id] = risk
    if proc is None and not any(n == number for _, n in links):
        raise AppError(404, "Процесс не найден ни в перечне, ни в связях рисков")
    briefs = await _risk_briefs(
        session, contour, sorted(picked.values(), key=lambda r: code_number(r.code))
    )
    return {
        "number": number,
        "name": proc.name if proc else None,
        "in_list": proc is not None,
        "status": "linked" if proc is not None else "gap",
        "descendants": descendants,
        "profile": _profile(briefs),
        "top": _top(briefs),
        "risks": briefs,
    }


async def process_profiles(
    session: AsyncSession, contour: str, with_empty: bool
) -> list[dict[str, Any]]:
    """Профиль риска по процессам: прямые риски и риски с подпроцессами (агрегация вверх
    по дереву номеров), по зонам; номера вне перечня — со статусом «разрыв»."""
    procs = list(
        (
            await session.execute(
                select(Process).where(Process.contour == contour).order_by(Process.sort)
            )
        ).scalars()
    )
    links = await _process_links(session, contour)
    risks = {r.id: r for r, _ in links}
    briefs = {b["code"]: b for b in await _risk_briefs(session, contour, risks.values())}
    direct: dict[str, set[str]] = defaultdict(set)
    for risk, n in links:
        direct[n].add(risk.code)
    rows: list[tuple[str, str | None, str | None, int, bool]] = [
        (p.number, p.name, p.parent_number, p.depth, True) for p in procs
    ]
    known = {p.number for p in procs}
    for n in sorted(set(direct) - known, key=_number_key):
        rows.append((n, None, n.rsplit(".", 1)[0] if "." in n else None, n.count(".") + 1, False))
    out = []
    for number, name, parent, depth, in_list in rows:
        codes = {c for n, cs in direct.items() if descends(n, number) for c in cs}
        if not codes and not with_empty:
            continue
        prof = _profile([briefs[c] for c in codes])
        out.append(
            {
                "number": number,
                "name": name,
                "parent_number": parent,
                "depth": depth,
                "in_list": in_list,
                "status": "linked" if in_list else "gap",
                "direct_risks": len(direct.get(number, set())),
                **prof,
            }
        )
    # родитель вне выдачи (номер-разрыв без предка в перечне) — корень: дерево строится
    present = {p["number"] for p in out}
    for p in out:
        if p["parent_number"] not in present:
            p["parent_number"] = None
    return out


# ---------- срезы по подразделениям ----------


async def subdivision_slices(
    session: AsyncSession, contour: str, role: str, tree: str
) -> dict[str, Any]:
    """Риски по должностям владельца (role=owner) или контроля (control) с агрегацией вверх:
    tree=org — департамент → блок → должность (оргструктура), summary — бизнес-юнит →
    подразделение → должность (свод). Риск в узле считается один раз."""
    risks = await _alive_risks(session, contour)
    briefs = {b["code"]: b for b in await _risk_briefs(session, contour, risks)}
    refs = await link_refs(session, contour)
    by_key: dict[str, set[str]] = defaultdict(set)
    without: set[str] = set()
    for r in risks:
        keys = (
            [r.owner_position_key] if role == "owner" and r.owner_position_key
            else list(r.control_position_keys or []) if role == "control" else []
        )  # fmt: skip
        if not keys:
            without.add(r.code)
        for k in keys:
            by_key[k].add(r.code)

    def path(key: str) -> tuple[str, str]:
        info = refs.positions.get(key)
        if info is None:
            return "Нет в оргструктуре", "—"
        if tree == "org":
            return info.department or "—", info.block or "Руководство департамента"
        return info.business_unit or "—", info.subdivision or "—"

    def node(name: str, codes: set[str]) -> dict[str, Any]:
        return {"name": name, **_profile([briefs[c] for c in sorted(codes)]), "risk_codes":
                sorted(codes, key=code_number)}  # fmt: skip

    level1: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    leaves: dict[tuple[str, str], list[str]] = defaultdict(list)
    for key, codes in by_key.items():
        a, b = path(key)
        level1[a][b] |= codes
        leaves[(a, b)].append(key)
    nodes = []
    for a in sorted(level1):
        children = []
        for b in sorted(level1[a]):
            positions = []
            for key in sorted(leaves[(a, b)], key=lambda k: refs.ref(k)["name"] or k):
                ref = refs.ref(key)
                positions.append({**node(ref["name"] or key, by_key[key]), "key": key,
                                  "vacant": not ref["assigned"]})  # fmt: skip
            children.append({**node(b, level1[a][b]), "positions": positions})
        nodes.append({**node(a, set().union(*level1[a].values())), "children": children})
    return {
        "role": role,
        "tree": tree,
        "total": node("Все риски", {r.code for r in risks}),
        "without_position": node("Без должности", without),
        "nodes": nodes,
    }


# ---------- риски должности (спринт 27) ----------


async def position_risks(session: AsyncSession, contour: str, key: str) -> list[dict[str, Any]]:
    """Текущие (неудалённые) риски, где должность — владелец, контроль (действующий набор
    control_position_keys: ручные добавления и исключения уже учтены, как в срезах) или
    ответственный за мероприятие риска. actions_open — открытые мероприятия риска (без
    слитых). Сортировка: зона от красной к зелёной, без оценки — в конце, затем код.
    Без ФИО."""
    risks = await _alive_risks(session, contour)
    by_id = {r.id: r for r in risks}
    a, ar = rm.Action, rm.ActionRisk
    actions = await session.execute(
        select(ar.risk_id, a.status, a.responsible_position_key)
        .join(a, a.id == ar.action_id)
        .where(a.contour == contour, a.merged_into_id.is_(None), ar.risk_id.in_(list(by_id)))
    )
    open_count: dict[int, int] = defaultdict(int)
    responsible: set[int] = set()
    for risk_id, status, resp in actions.all():
        if status not in CLOSED_STATUSES:
            open_count[risk_id] += 1
        if resp == key:
            responsible.add(risk_id)
    found: list[tuple[rm.Risk, list[str]]] = []
    for r in risks:
        roles = [
            role
            for role, hit in (
                ("owner", r.owner_position_key == key),
                ("control", key in (r.control_position_keys or [])),
                ("action", r.id in responsible),
            )
            if hit
        ]
        if roles:
            found.append((r, roles))
    current = await current_assessments(session, contour, [r.id for r, _ in found])
    zones = await zones_by_id(session, contour)
    rank = {z: i for i, z in enumerate(ZONE_ORDER)}
    out = []
    for r, roles in found:
        cur = current.get(r.id)
        zone = zones.get(cur.zone_id) if cur and cur.zone_id is not None else None
        out.append(
            {
                "risk_id": r.id,
                "code": r.code,
                "name": r.name,
                "zone": cur.zone_code if cur else None,
                "zone_name": zone.name if zone else None,
                "score": cur.score if cur else None,
                "roles": roles,
                "actions_open": open_count[r.id],
            }
        )
    return sorted(out, key=lambda x: (-rank.get(x["zone"] or "", -1), code_number(x["code"])))
