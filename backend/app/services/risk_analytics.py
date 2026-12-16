"""Срезы и аналитика модуля рисков (спринт 21, FR-S-01…05, 07, FR-E-09).

Срез — режим (текущая оценка, целевая, снимок) и фильтры реестра; из него строятся
тепловая карта 5×5, сводная «строки × колонки», дашборд, список рисков ячейки и выгрузки
в Excel. Агрегаты — чистые функции app.domain.risk.analytics; данные среза собираются
несколькими запросами на весь контур (реестр — risk_matrix.list_risks, мероприятия рисков
— одним запросом), без N+1.

Режим «снимок»: состав рисков, оценка, справочники, владелец, юрлица, процессы — из снимка
(payload); флаги, мероприятия и место должности в оргструктуре — текущие (как у выгрузки
снимка в S18); у рисков снимка, удалённых после него, текущих флагов, «Нет плана» и
мероприятий нет. Какие показатели и измерения ответа взяты на сегодня — current_fields.
Несколько снимков (snapshot_id повторяется) — измерение «снимок» в сводной.

Каждая ячейка несёт cell — ограничения для GET /risk/analytics/risks (тот же режим и
фильтры) и, если ограничение выражается фильтром реестра, registry — параметры
GET /risk/risks, которые заменяют одноимённые параметры среза. Тексты владельца — без скобок
и ФИО (public_text). Ключи значений — id, коды или хэши (должность, текст владельца, значение
справочника снимка вне текущего справочника): текст в URL, журнал и лист «Параметры» не
попадает; cell проверяется по формату ключа измерения."""

import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import PatternFill
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.models import Process, User
from app.domain.risk import (
    ZONE_ORDER,
    code_number,
    evaluate,
    public_text,
    status_kind,
)
from app.domain.risk.actions import CANCELLED, STATUS_LABELS, is_overdue
from app.domain.risk.analytics import (
    NONE,
    TOTAL,
    ActionFacts,
    Fact,
    Measures,
    concentration,
    execution_by_month,
    matches_cells,
    pivot,
    process_group,
    snapshot_diff,
)
from app.domain.risk.linking import descends, group_id, match_key
from app.services import risk_actions, risk_export, risk_linking, risk_matrix
from app.services.export import DATE_FMT, _new_workbook, _table, _workbook_bytes
from app.services.process_import import normalize_number, number_key
from app.services.risk_committee import _snapshot
from app.services.risk_common import Journal, active_methodology
from app.services.risk_methodology import _ZONE_FILL, Loaded, get_version, load

MODES = ("current", "target", "snapshot")
SNAPSHOTS_MAX = 12
TOP = 10
DIMENSIONS: dict[str, str] = {
    "category": "Категория",
    "source": "Источник",
    "zone": "Зона",
    "priority": "Код приоритета",
    "consequence": "Тип последствий",
    "owner": "Владелец",
    "subdivision": "Подразделение владельца",
    "legal_entity": "Юрлицо",
    "process": "Процесс",
    "status": "Статус",
    "action_origin": "Происхождение мероприятий",
    "flag": "Флаги качества",
    "actions": "Мероприятия",
    "version": "Версия методологии",
    "snapshot": "Снимок",
}
MULTI_PARAMS = ("consequence", "legal_entity_id", "process", "flag")  # «или» в реестре
NONE_LABELS = {
    "category": "Без категории",
    "source": "Без источника",
    "zone": "Без оценки",
    "priority": "Без оценки",
    "consequence": "Без типа последствий",
    "owner": "Без владельца",
    "subdivision": "Без подразделения",
    "legal_entity": "Юрлиц нет",
    "process": "Без процесса",
    "status": "Без статуса",
    "action_origin": "Без мероприятий",
    "flag": "Без флагов",
    "version": "Без оценки",
}
FLAG_LABELS = {"clarify": "Уточнить", "gap": "Разрыв", "mismatch": "Расхождение"}
ACTIONS_LABELS = {
    "no_plan": "Нет плана",
    "with_actions": "Есть мероприятия",
    "no_actions": "Нет мероприятий",
}
ORIGIN_LABELS = {
    "registry_q": "Колонка Q реестра",
    "committee": "Решение комитета",
    "dev_plan": "План разработки",
    "manual": "Ручной ввод",
}
KIND_LABELS = {"committee": "комитет", "manual": "ручной"}
CELL_MAX = 100  # длина «измерение:значение»
_ID = r"[0-9]{1,10}"
_HASH = r"[0-9a-f]{16}"
# формат ключа значения измерения (кроме NONE); значения вне формата — 422 без эха
_CELL_KEYS: dict[str, re.Pattern[str]] = {
    dim: re.compile(rx)
    for dim, rx in {
        "category": rf"{_ID}|n:{_HASH}",
        "source": rf"{_ID}|n:{_HASH}",
        "status": rf"{_ID}|n:{_HASH}",
        "subdivision": _ID,
        "legal_entity": _ID,
        "snapshot": _ID,
        "owner": rf"[pt]:{_HASH}",
        "priority": r"[A-E][1-5]",
        "process": r"[0-9.]{1,20}",
        "consequence": r"[^\W_][\w\-]{0,19}",  # код типа последствий версии («ФИН»)
        "version": r"[0-9]{1,4}(\.[0-9]{1,4}){0,3}",
    }.items()
}
_CELL_ENUMS: dict[str, tuple[str, ...]] = {
    "zone": ZONE_ORDER,
    "flag": rm.FLAG_KINDS,
    "actions": tuple(ACTIONS_LABELS),
    "action_origin": rm.ACTION_ORIGINS,
}
# режим «снимок»: что берётся на сегодня (измерения, показатели, фильтры) — current_fields
CURRENT_DIMS = ("subdivision", "action_origin", "flag", "actions")
CURRENT_FILTERS = ("flag", "has_flags", "no_plan", "owner_subdivision_id")
CURRENT_LABELS = {
    "subdivision": "подразделение владельца",
    "action_origin": "происхождение мероприятий",
    "flag": "флаги качества",
    "actions": "мероприятия / «Нет плана»",
    "has_flags": "наличие флагов",
    "no_plan": "«Нет плана»",
    "owner_subdivision_id": "подразделение владельца",
    "overdue_actions": "просроченные мероприятия",
    "risks_with_flags": "риски с флагами",
    "open_flags": "открытые флаги",
    "open_questions": "вопросы калибровки",
    "execution": "исполнение по месяцам",
}


def today() -> date:
    return today_local()


# ---------- данные среза ----------


# мера риска для среза: id, origin, status, due_plan, due_fact, confirmed_on — лёгкая запись
# мероприятия как есть (без копии на каждую из 20 000 мер)
ActLink = risk_actions.LightAction


@dataclass
class Slice:
    mode: str
    method: Loaded  # версия методологии: названия и цвета зон, сетка 5×5
    snapshots: list[rm.Snapshot]
    filters: dict[str, Any]
    facts: list[Fact] = field(default_factory=list)
    items: dict[str, dict[str, Any]] = field(default_factory=dict)  # id факта -> строка
    labels: dict[str, dict[str, str]] = field(default_factory=lambda: defaultdict(dict))
    order: dict[str, dict[str, Any]] = field(default_factory=lambda: defaultdict(dict))
    actions: dict[int, list[ActLink]] = field(default_factory=dict)  # risk_id -> меры
    risk_ids: dict[str, int] = field(default_factory=dict)  # код -> id неудалённого риска
    flag_counts: dict[str, int] = field(default_factory=dict)  # id факта -> число пометок
    owner_positions: dict[str, str] = field(default_factory=dict)  # ключ «p:…» -> должность
    today: date = field(default_factory=today_local)

    @property
    def zones(self) -> dict[str, rm.Zone]:
        return {z.code: z for z in self.method.zones}

    def label(self, dim: str, key: str) -> str:
        if key == NONE:
            return NONE_LABELS.get(dim, "—")
        return self.labels[dim].get(key, key)

    def sort_key(self, dim: str, key: str) -> tuple[int, Any]:
        if key == NONE:
            return (2, 0)
        return (0, self.order[dim].get(key, (9_999, key)))


async def _actions_by_risk(session: AsyncSession, contour: str) -> dict[int, list[ActLink]]:
    """Неслитые мероприятия рисков контура: risk_id -> меры."""
    pairs: dict[int, list[int]] = defaultdict(list)
    for aid, rid in (
        await session.execute(
            select(rm.ActionRisk.action_id, rm.ActionRisk.risk_id).where(
                rm.ActionRisk.contour == contour
            )
        )
    ).all():
        pairs[aid].append(rid)
    return act_links(await risk_actions.light_actions(session, contour), pairs)


def act_links(rows: Iterable[Any], action_risks: dict[int, list[int]]) -> dict[int, list[ActLink]]:
    """Меры рисков из лёгких записей мероприятий (risk_actions.light_actions — неслитые
    меры контура) и связей «мера -> риски»: risk_id -> меры."""
    out: dict[int, list[ActLink]] = defaultdict(list)
    for r in rows:
        for rid in action_risks.get(r.id, ()):
            out[rid].append(r)
    return out


async def _dict_order(session: AsyncSession, contour: str) -> dict[str, dict[str, Any]]:
    """Справочники (категории, источники, статусы, происхождение): id -> (sort, id) и
    название -> id для снимков."""
    out: dict[str, dict[str, Any]] = {}
    for dim, model in (
        ("category", rm.Category),
        ("source", rm.Source),
        ("status", rm.RiskStatus),
        ("origin", rm.Origin),
    ):
        rows = await session.execute(
            select(model.id, model.name, model.sort).where(model.contour == contour)
        )
        items = rows.all()
        out[dim] = {
            "order": {str(i): (s, i) for i, _, s in items},
            "names": {i: n for i, n, _ in items},
            "ids": {n: i for i, n, _ in items},
        }
    return out


@dataclass
class _Ctx:
    """Справочные данные для фактов: справочники, юрлица, процессы, должности."""

    dicts: dict[str, dict[str, Any]]
    entities: list[tuple[int, str, int]]  # id, название, sort
    processes: dict[str, str]
    positions: dict[str, risk_linking.PosInfo]
    flags: dict[str, list[str]]  # код риска -> типы пометок (текущие)
    plan_gaps: dict[str, bool]  # код риска -> «Нет плана» (текущий)


async def _ctx(session: AsyncSession, contour: str, risks: list[rm.Risk] | None = None) -> _Ctx:
    """risks — уже загруженные риски контура (все, в т.ч. удалённые) для «Нет плана»."""
    entities = (
        await session.execute(
            select(rm.LegalEntity.id, rm.LegalEntity.name, rm.LegalEntity.sort)
            .where(rm.LegalEntity.contour == contour)
            .order_by(rm.LegalEntity.sort, rm.LegalEntity.id)
        )
    ).all()
    processes = dict(
        (
            await session.execute(
                select(Process.number, Process.name).where(Process.contour == contour)
            )
        ).all()
    )
    flags: dict[str, list[str]] = defaultdict(list)
    for key, kind in (
        await session.execute(
            select(rm.DataQualityFlag.entity_key, rm.DataQualityFlag.kind).where(
                rm.DataQualityFlag.contour == contour, rm.DataQualityFlag.entity == "risk"
            )
        )
    ).all():
        flags[key].append(kind)
    pairs = (
        [(r.code, r.plan_gaps) for r in risks]
        if risks is not None
        else (
            await session.execute(
                select(rm.Risk.code, rm.Risk.plan_gaps).where(rm.Risk.contour == contour)
            )
        ).all()
    )
    gaps = {code: bool(g) for code, g in pairs}
    return _Ctx(
        dicts=await _dict_order(session, contour),
        entities=[(i, n, s) for i, n, s in entities],
        processes=processes,
        positions=await risk_linking.positions_info(session, contour),
        flags=flags,
        plan_gaps=gaps,
    )


def _dict_key(ctx: _Ctx, dim: str, value_id: int | None, name: str | None) -> str:
    """Ключ значения справочника: id (текущий справочник), для снимка — по названию;
    названия нет в текущем справочнике — «n:» и хэш названия (текст в ключ не попадает)."""
    if value_id is None and name:
        value_id = ctx.dicts[dim]["ids"].get(name)
        if value_id is None:
            return "n:" + group_id(name)
    return NONE if value_id is None else str(value_id)


def _owner_key(position_key: str | None, text: str | None) -> str:
    """Ключ владельца: должность — «p:» и хэш ключа должности, текст — «t:» и хэш текста."""
    if position_key:
        return "p:" + group_id(position_key)
    key = match_key(text)
    return "t:" + group_id(key) if key else NONE


@dataclass
class _Raw:
    """Значения риска среза до ключей измерений (общие для текущего состояния и снимка)."""

    id: str
    code: str
    name: str
    risk_id: int | None
    category: tuple[int | None, str | None]
    source: tuple[int | None, str | None]
    status: tuple[int | None, str | None]
    priority: str | None
    score: int | None
    zone: str | None
    level: int | None
    consequences: list[str]
    owner_key: str | None
    owner_text: str | None
    entities: list[int]  # пусто — все юрлица
    processes: list[str]
    version: str | None
    snapshot: rm.Snapshot | None = None


def _add_fact(s: Slice, ctx: _Ctx, r: _Raw) -> None:
    """Факт и строка среза; подписи и порядок значений измерений."""
    lb, od = s.labels, s.order
    dims: dict[str, tuple[str, ...]] = {}
    for dim, (vid, name) in (("category", r.category), ("source", r.source),
                             ("status", r.status)):  # fmt: skip
        key = _dict_key(ctx, dim, vid, name)
        dims[dim] = (key,)
        if key != NONE:
            lb[dim][key] = name or key
            od[dim][key] = ctx.dicts[dim]["order"].get(key, (9_999, name or key))
    dims["zone"] = (r.zone,) if r.zone else ()
    if r.zone:
        zone = s.zones.get(r.zone)
        lb["zone"][r.zone] = zone.name if zone else r.zone
        od["zone"][r.zone] = ZONE_ORDER.index(r.zone) if r.zone in ZONE_ORDER else 9
    dims["priority"] = (r.priority,) if r.priority else ()
    if r.priority:
        lb["priority"][r.priority] = r.priority
        od["priority"][r.priority] = (-(r.level or 0), r.priority)
    types = {t.code: t for t in s.method.types}
    dims["consequence"] = tuple(r.consequences)
    for c in r.consequences:
        lb["consequence"][c] = types[c].name if c in types else c
        od["consequence"][c] = (types[c].sort if c in types else 99, c)
    okey = _owner_key(r.owner_key, r.owner_text)
    dims["owner"] = () if okey == NONE else (okey,)
    if r.owner_key:
        s.owner_positions[okey] = r.owner_key
    info = ctx.positions.get(r.owner_key) if r.owner_key else None
    if okey != NONE:
        label = (info.name if info else r.owner_key) if r.owner_key else (r.owner_text or "")
        lb["owner"][okey] = label or okey
        od["owner"][okey] = (label or okey).lower()
    sub = str(info.subdivision_id) if info and info.subdivision_id is not None else NONE
    dims["subdivision"] = () if sub == NONE else (sub,)
    if sub != NONE and info is not None:
        lb["subdivision"][sub] = info.subdivision or sub
        od["subdivision"][sub] = (info.subdivision or sub).lower()
    ents = r.entities or [i for i, _, _ in ctx.entities]
    dims["legal_entity"] = tuple(str(i) for i in ents)
    for i, n, srt in ctx.entities:
        lb["legal_entity"][str(i)] = n
        od["legal_entity"][str(i)] = (srt, i)
    groups = sorted({process_group(n) for n in r.processes}, key=number_key)
    dims["process"] = tuple(groups)
    for g in groups:
        lb["process"][g] = f"{g} {ctx.processes[g]}" if g in ctx.processes else g
        od["process"][g] = number_key(g)
    acts = s.actions.get(r.risk_id, []) if r.risk_id is not None else []
    origins = sorted({a.origin for a in acts})
    dims["action_origin"] = tuple(origins)
    for o in origins:
        lb["action_origin"][o] = ORIGIN_LABELS.get(o, o)
        od["action_origin"][o] = list(ORIGIN_LABELS).index(o) if o in ORIGIN_LABELS else 9
    # флаги и «Нет плана» — текущие, только у неудалённого риска (в снимке — тоже)
    alive = r.risk_id is not None
    marks = ctx.flags.get(r.code, []) if alive else []
    s.flag_counts[r.id] = len(marks)
    kinds = sorted(set(marks))
    dims["flag"] = tuple(kinds)
    for k in kinds:
        lb["flag"][k] = FLAG_LABELS.get(k, k)
        od["flag"][k] = list(FLAG_LABELS).index(k) if k in FLAG_LABELS else 9
    live = [a for a in acts if a.status != CANCELLED]  # «Есть мероприятия» — неотменённые
    gap = alive and ctx.plan_gaps.get(r.code, False)
    plan = "no_plan" if gap else "with_actions" if live else "no_actions"
    dims["actions"] = (plan,)
    lb["actions"][plan] = ACTIONS_LABELS[plan]
    od["actions"][plan] = list(ACTIONS_LABELS).index(plan)
    dims["version"] = (r.version,) if r.version else ()
    if r.version:
        lb["version"][r.version] = f"v{r.version}"
        od["version"][r.version] = tuple(int(x) if x.isdigit() else 0 for x in r.version.split("."))
    if r.snapshot is not None:
        sid = str(r.snapshot.id)
        dims["snapshot"] = (sid,)
        kind = KIND_LABELS.get(r.snapshot.kind, r.snapshot.kind)
        lb["snapshot"][sid] = f"{r.snapshot.snapshot_date:%d.%m.%Y} ({kind})"
        od["snapshot"][sid] = (r.snapshot.snapshot_date, r.snapshot.id)
    overdue = frozenset(a.id for a in acts if is_overdue(a.due_plan, a.status, s.today))
    s.facts.append(Fact(r.id, r.code, r.score, r.zone, dims, overdue))
    zone = s.zones.get(r.zone) if r.zone else None
    s.items[r.id] = {
        "id": r.id,
        "risk_id": r.risk_id,
        "applies": "explicit" if r.entities else "all",
        "code": r.code,
        "name": r.name,
        "snapshot_id": r.snapshot.id if r.snapshot else None,
        "snapshot_date": r.snapshot.snapshot_date if r.snapshot else None,
        "category": r.category[1],
        "source": r.source[1],
        "status": r.status[1],
        "owner": s.label("owner", okey) if okey != NONE else None,
        "owner_position_key": r.owner_key,
        "priority_code": r.priority,
        "score": r.score,
        "zone_code": r.zone,
        "zone_name": zone.name if zone else None,
        "zone_color": zone.color if zone else None,
        "overdue_actions": len(overdue),
    }


async def _current(
    session: AsyncSession,
    contour: str,
    s: Slice,
    ctx: _Ctx,
    risks: Iterable[rm.Risk] | None = None,
) -> None:
    filters = {**s.filters, "deleted": "exclude"}
    rows = (await risk_matrix.list_risks(session, contour, filters, risks))["items"]
    for row in rows:
        ev = row["target"] if s.mode == "target" else (row["current"] or {})
        cur = row["current"] or {}
        _add_fact(
            s,
            ctx,
            _Raw(
                id=row["code"],
                code=row["code"],
                name=row["name"],
                risk_id=row["id"],
                category=((row["category"] or {}).get("id"), (row["category"] or {}).get("name")),
                source=((row["source"] or {}).get("id"), (row["source"] or {}).get("name")),
                status=((row["status"] or {}).get("id"), (row["status"] or {}).get("name")),
                priority=ev.get("priority_code"),
                score=ev.get("score"),
                zone=ev.get("zone_code"),
                level=ev.get("level"),
                consequences=list(row["consequence_codes"]),
                owner_key=row["owner_position_key"],
                owner_text=row["owner_text"],
                entities=list(row["legal_entity_ids"]),
                processes=list(row["process_numbers"]),
                version=cur.get("version_number"),
            ),
        )


def _snap_target(item: dict[str, Any], m: Loaded) -> tuple[str | None, int | None, str | None]:
    lvl, prob = item.get("target_level"), item.get("target_probability_code")
    if lvl is None or not prob or prob not in m.ranks:
        return None, None, None
    ev = evaluate(int(lvl), prob, m.ranks, m.cell_zones)
    return ev.priority_code, ev.score, ev.zone_code


def _snap_ok(  # noqa: C901
    item: dict[str, Any], f: dict[str, Any], ctx: _Ctx, m: Loaded, alive: bool
) -> bool:
    """Фильтры реестра на риске снимка — по правилам risk_matrix._matches: справочники и
    юрлица — по названиям (в снимке — названия), флаги и «Нет плана» — текущие (у риска,
    удалённого после снимка, их нет)."""

    def by_name(dim: str, key: str, value: str | None) -> bool:
        wanted = f.get(key)
        return not wanted or value in {ctx.dicts[dim]["names"].get(i) for i in wanted}

    if not (
        by_name("source", "source_id", item.get("source"))
        and by_name("category", "category_id", item.get("category"))
        and by_name("status", "status_id", item.get("status"))
        and by_name("origin", "origin_id", item.get("origin"))
    ):
        return False
    if f.get("status_kind") and status_kind(item.get("status")) not in f["status_kind"]:
        return False
    if f.get("zone") and item.get("zone_code") not in f["zone"]:
        return False
    if f.get("priority") and item.get("priority_code") not in {p.upper() for p in f["priority"]}:
        return False
    if f.get("level") and item.get("level") not in f["level"]:
        return False
    probs = {p.upper() for p in f.get("probability") or []}
    if probs and item.get("probability_code") not in probs:
        return False
    types = set(item.get("consequence_codes") or [])
    if f.get("consequence") and not set(f["consequence"]) & types:
        return False
    if f.get("legal_entity_id"):
        own = item.get("legal_entities") or []
        names = {n for i, n, _ in ctx.entities if i in f["legal_entity_id"]}
        if own and not set(own) & names:
            return False
    key = item.get("owner_position_key")
    if f.get("owner_position_key") and key not in f["owner_position_key"]:
        return False
    if f.get("owner_vacant") is not None and bool(item.get("owner_vacant")) != f["owner_vacant"]:
        return False
    if f.get("owner_subdivision_id"):
        info = ctx.positions.get(key or "")
        if info is None or info.subdivision_id not in f["owner_subdivision_id"]:
            return False
    numbers = item.get("process_numbers") or []
    if f.get("process") and not any(
        descends(n, normalize_number(w)) for n in numbers for w in f["process"]
    ):
        return False
    if f.get("owner") and f["owner"].lower() not in (item.get("owner_text") or "").lower():
        return False
    kinds = set(ctx.flags.get(item["code"], [])) if alive else set()
    if f.get("flag") and not set(f["flag"]) & kinds:
        return False
    if f.get("has_flags") is not None and bool(kinds) != f["has_flags"]:
        return False
    gap = alive and ctx.plan_gaps.get(item["code"], False)
    if f.get("no_plan") is not None and gap != f["no_plan"]:
        return False
    tp, _, tz = _snap_target(item, m)
    if f.get("target_priority") and tp not in {p.upper() for p in f["target_priority"]}:
        return False
    if f.get("target_zone") and tz not in f["target_zone"]:
        return False
    if f.get("q"):
        needle = f["q"].strip().lower()
        fields = ("code", "name", "owner_text", "control_text")
        if not any(needle in (item.get(k) or "").lower() for k in fields):
            return False
    return True


async def _snapshots(session: AsyncSession, contour: str, s: Slice, ctx: _Ctx) -> None:
    entity_ids = {n: i for i, n, _ in ctx.entities}
    many = len(s.snapshots) > 1
    for snap in s.snapshots:
        m = s.method if snap is s.snapshots[-1] else await _method_of(session, contour, snap)
        for item in snap.payload.get("risks", []):
            if not _snap_ok(item, s.filters, ctx, m, item["code"] in s.risk_ids):
                continue
            ev: tuple[str | None, int | None, str | None] = (
                item.get("priority_code"), item.get("score"), item.get("zone_code"),
            )  # fmt: skip
            _add_fact(
                s,
                ctx,
                _Raw(
                    id=f"{snap.id}:{item['code']}" if many else item["code"],
                    code=item["code"],
                    name=item.get("name") or "",
                    risk_id=s.risk_ids.get(item["code"]),
                    category=(None, item.get("category")),
                    source=(None, item.get("source")),
                    status=(None, item.get("status")),
                    priority=ev[0],
                    score=ev[1],
                    zone=ev[2],
                    level=item.get("level"),
                    consequences=list(item.get("consequence_codes") or []),
                    owner_key=item.get("owner_position_key"),
                    owner_text=public_text(item.get("owner_text")),
                    entities=[
                        entity_ids[n] for n in item.get("legal_entities") or [] if n in entity_ids
                    ],  # fmt: skip
                    processes=list(item.get("process_numbers") or []),
                    version=item.get("assessment_version"),
                    snapshot=snap,
                ),
            )


async def _method_of(session: AsyncSession, contour: str, snap: rm.Snapshot) -> Loaded:
    return await load(session, await get_version(session, contour, snap.version_id))


async def build(
    session: AsyncSession,
    contour: str,
    mode: str,
    snapshot_ids: list[int] | None,
    filters: dict[str, Any],
    actions: dict[int, list[ActLink]] | None = None,
    risks: Iterable[rm.Risk] | None = None,
) -> Slice:
    """Данные среза: факты (по риску; в режиме нескольких снимков — по риску в снимке).
    actions — уже собранные меры рисков контура (act_links), risks — уже загруженные риски
    контура (режим current); иначе загружаются."""
    ids = list(dict.fromkeys(snapshot_ids or []))
    if mode == "snapshot":
        if not ids:
            raise AppError(422, "Для режима «снимок» укажите snapshot_id")
        if len(ids) > SNAPSHOTS_MAX:
            raise AppError(422, f"Не больше {SNAPSHOTS_MAX} снимков в срезе")
        snaps = [await _snapshot(session, contour, i) for i in ids]
        snaps.sort(key=lambda x: (x.snapshot_date, x.id))
        method = await _method_of(session, contour, snaps[-1])
    else:
        if ids:
            raise AppError(422, "snapshot_id указывается только в режиме «снимок»")
        snaps = []
        method = await active_methodology(session, contour)
    s = Slice(mode=mode, method=method, snapshots=snaps, filters=filters)
    s.actions = actions if actions is not None else await _actions_by_risk(session, contour)
    loaded = list(risks) if risks is not None else None
    ctx = await _ctx(session, contour, loaded)
    if snaps:
        s.risk_ids = dict(
            (
                await session.execute(
                    select(rm.Risk.code, rm.Risk.id).where(
                        rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None)
                    )
                )
            ).all()
        )
        await _snapshots(session, contour, s, ctx)
    else:
        await _current(session, contour, s, ctx, loaded)
    return s


# ---------- переход к списку ----------


def registry_params(
    mode: str, dim: str, key: str, positions: dict[str, str] | None = None
) -> dict[str, list[str]] | None:
    """Параметры GET /risk/risks для значения измерения (None — фильтром реестра не
    выражается: тогда список ячейки — GET /risk/analytics/risks с cell). positions — ключ
    владельца «p:…» -> ключ должности."""
    if mode == "snapshot":
        return None
    if key == NONE:
        return {"has_flags": ["false"]} if dim == "flag" else None
    target = mode == "target"
    simple = {
        "category": "category_id",
        "source": "source_id",
        "status": "status_id",
        "subdivision": "owner_subdivision_id",
        "legal_entity": "legal_entity_id",
        "consequence": "consequence",
        "flag": "flag",
        "zone": "target_zone" if target else "zone",
        "priority": "target_priority" if target else "priority",
    }
    if dim in ("category", "source", "status", "subdivision", "legal_entity"):
        return {simple[dim]: [key]} if key.isdigit() else None
    if dim in simple:
        return {simple[dim]: [key]}
    if dim == "owner" and key in (positions or {}):
        return {"owner_position_key": [(positions or {})[key]]}
    if dim == "process" and "." in key:
        return {"process": [key]}
    if dim == "actions" and key == "no_plan":
        return {"no_plan": ["true"]}
    return None


_UPPER_PARAMS = ("priority", "target_priority")  # коды в реестре — без учёта регистра


def _param_values(key: str, value: Any) -> set[str] | None:
    if value in (None, [], ""):
        return None
    items = value if isinstance(value, list) else [value]
    out = {str(v).lower() if isinstance(v, bool) else str(v) for v in items}
    return {v.upper() for v in out} if key in _UPPER_PARAMS else out


def merge_registry(
    mode: str,
    filters: dict[str, Any],
    cells: list[tuple[str, str]],
    positions: dict[str, str] | None = None,
) -> dict[str, list[str]] | None:
    """Параметры реестра ячейки поверх параметров среза. None — не выражается или
    конфликтует с фильтром среза по тому же параметру: у измерения с несколькими
    значениями — любой другой набор (замена потеряла бы фильтр), у однозначного
    (приоритет, зона, справочник, должность, «Нет плана» …) — значение ячейки вне фильтра
    (реестр показал бы риски, которых в срезе нет; список ячейки — пустой/верный)."""
    out: dict[str, list[str]] = {}
    for dim, key in cells:
        params = registry_params(mode, dim, key, positions)
        if params is None:
            return None
        for k, v in params.items():
            base = _param_values(k, filters.get(k))
            if base is not None and (base != set(v) if k in MULTI_PARAMS else not set(v) <= base):
                return None
            if k in out and out[k] != v:
                return None
            out[k] = v
    return out


def _drill(s: Slice, cells: list[tuple[str, str]]) -> dict[str, Any]:
    return {
        "cell": [f"{d}:{k}" for d, k in cells],
        "registry": merge_registry(s.mode, s.filters, cells, s.owner_positions),
    }


def valid_key(dim: str, key: str) -> bool:
    """Ключ значения измерения по формату (id, код, хэш или значение перечня)."""
    if key == NONE:
        return True
    if dim in _CELL_ENUMS:
        return key in _CELL_ENUMS[dim]
    rx = _CELL_KEYS.get(dim)
    return rx is not None and rx.fullmatch(key) is not None


def parse_cells(values: Iterable[str]) -> list[tuple[str, str]]:
    """Ячейки «измерение:значение» со строгой проверкой ключа. Ошибка — без значения (в
    значение мог попасть свободный текст, например ФИО)."""
    out = []
    for raw in values:
        dim, sep, key = raw.partition(":")
        if dim not in DIMENSIONS:
            raise AppError(422, "Ячейка среза: неизвестное измерение")
        if not sep or len(raw) > CELL_MAX or not valid_key(dim, key):
            raise AppError(
                422, f"Ячейка среза: недопустимое значение измерения «{DIMENSIONS[dim]}»"
            )
        out.append((dim, key))
    return out


def cells_note(cells: list[tuple[str, str]]) -> list[str]:
    """Ячейки для журнала и листа «Параметры»: проверенные ключи (id, коды, хэши)."""
    return [f"{d}:{k}" for d, k in cells]


def current_fields(
    s: Slice, dims: Iterable[str | None] = (), measures: Iterable[str] = ()
) -> list[str]:
    """Режим «снимок»: показатели, измерения и фильтры ответа, взятые на сегодня (не из
    снимка). В других режимах — пусто."""
    if s.mode != "snapshot":
        return []
    out = [*measures, *(d for d in dims if d in CURRENT_DIMS)]
    out += [k for k in CURRENT_FILTERS if s.filters.get(k) not in (None, [], "")]
    return list(dict.fromkeys(out))


def _measures_out(m: Measures) -> dict[str, Any]:
    return {
        "count": m.count,
        "avg_score": float(m.avg_score) if m.avg_score is not None else None,
        "max_score": m.max_score,
        "orange": m.orange,
        "red": m.red,
        "overdue_actions": m.overdue_actions,
    }


def _snapshots_out(s: Slice) -> list[dict[str, Any]]:
    return [
        {"id": x.id, "snapshot_date": x.snapshot_date, "kind": x.kind,
         "version_number": (x.payload.get("version") or {}).get("number")}
        for x in s.snapshots
    ]  # fmt: skip


def _head(s: Slice) -> dict[str, Any]:
    return {
        "mode": s.mode,
        "snapshots": _snapshots_out(s),
        "version_number": s.method.version.number,
        "zones": [
            {"code": z.code, "name": z.name, "color": z.color}
            for z in sorted(s.method.zones, key=lambda z: (z.sort, z.id))
        ],
    }


# ---------- тепловая карта (FR-S-01) ----------


async def heatmap(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any],
) -> dict[str, Any]:  # fmt: skip
    """Карта 5×5 по версии методологии среза: в ячейке — число рисков и их коды, зона
    ячейки — по карте зон версии. outside — риски без оценки (или с кодом вне сетки).
    Порядок — как лист 2 книги v3 и экран: уровни 1…5 сверху вниз, вероятность A…E."""
    if mode == "snapshot" and len(set(snapshot_ids or [])) > 1:
        raise AppError(422, "Тепловая карта строится по одному снимку")
    s = await build(session, contour, mode, snapshot_ids, filters)
    return heatmap_of(s)


def heatmap_of(s: Slice) -> dict[str, Any]:
    m = s.method
    probs = [p.code for p in sorted(m.probability, key=lambda p: p.rank)]
    levels = sorted({lv.level for lv in m.levels} or {1, 2, 3, 4, 5})
    by_code: dict[str, list[str]] = defaultdict(list)
    for f in s.facts:
        pc = f.dims.get("priority")
        if pc:
            by_code[pc[0]].append(f.code)
    zones, cell_zones = s.zones, m.cell_zones
    cells = []
    placed = 0
    for level in levels:
        for p in probs:
            code = f"{p}{level}"
            zc = cell_zones.get(code)
            zone = zones.get(zc) if zc else None
            codes = sorted(by_code.get(code, []), key=code_number)
            placed += len(codes)
            cells.append(
                {
                    "code": code,
                    "level": level,
                    "probability_code": p,
                    "zone_code": zc,
                    "zone_name": zone.name if zone else None,
                    "zone_color": zone.color if zone else None,
                    "count": len(codes),
                    "risk_codes": codes,
                    **_drill(s, [("priority", code)]),
                }
            )
    names = {lv.level: lv.name for lv in m.levels}
    return {
        **_head(s),
        "current_fields": current_fields(s),
        "total": len(s.facts),
        "outside": len(s.facts) - placed,
        "probabilities": [
            {"code": p.code, "rank": p.rank, "definition": p.definition}
            for p in sorted(m.probability, key=lambda p: p.rank)
        ],  # fmt: skip
        "levels": [{"level": lv, "name": names.get(lv)} for lv in levels],
        "cells": cells,
    }


# ---------- сводная (FR-S-02) ----------


def _check_dims(s: Slice, rows: str, cols: str | None) -> None:
    for d in (rows, cols):
        if d is not None and d not in DIMENSIONS:
            raise AppError(422, f"Неизвестное измерение: {d}")
    if "snapshot" in (rows, cols) and s.mode != "snapshot":
        raise AppError(422, "Измерение «снимок» — только в режиме «снимок»")
    if rows == cols:
        raise AppError(422, "Строки и колонки — разные измерения")


async def pivot_slice(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], rows: str, cols: str | None,
) -> dict[str, Any]:  # fmt: skip
    s = await build(session, contour, mode, snapshot_ids, filters)
    _check_dims(s, rows, cols)
    return pivot_of(s, rows, cols)


def pivot_of(s: Slice, rows: str, cols: str | None) -> dict[str, Any]:
    """Строки × колонки: значения ячеек, итоги строк и колонок (риск — один раз), общий
    итог; у каждой ячейки и итога — переход к списку (cell, registry)."""
    p = pivot(s.facts, rows, cols)
    row_keys = sorted(p.rows, key=lambda k: s.sort_key(rows, k))
    col_keys = sorted(p.cols, key=lambda k: s.sort_key(cols, k)) if cols else [TOTAL]

    def axis(dim: str | None, keys: list[str]) -> list[dict[str, Any]]:
        if dim is None:
            return [{"key": TOTAL, "label": "Всего"}]
        return [{"key": k, "label": s.label(dim, k)} for k in keys]

    def cons(r: str | None, c: str | None) -> list[tuple[str, str]]:
        out = []
        if r is not None:
            out.append((rows, r))
        if c is not None and cols is not None:
            out.append((cols, c))
        return out

    return {
        **_head(s),
        "current_fields": current_fields(s, (rows, cols), ("overdue_actions",)),
        "rows_dim": rows,
        "cols_dim": cols,
        "rows": axis(rows, row_keys),
        "cols": axis(cols, col_keys),
        "cells": [
            {"row": r, "col": c, **_measures_out(p.cells[(r, c)]), **_drill(s, cons(r, c))}
            for r in row_keys
            for c in col_keys
            if (r, c) in p.cells
        ],  # fmt: skip
        "row_totals": [
            {"key": r, **_measures_out(p.row_totals[r]), **_drill(s, cons(r, None))}
            for r in row_keys
        ],
        "col_totals": [
            {"key": c, **_measures_out(p.col_totals[c]), **_drill(s, cons(None, c))}
            for c in col_keys
        ],
        "total": {**_measures_out(p.total), **_drill(s, [])},
    }


# ---------- список рисков ячейки ----------


async def risks_list(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], cells: list[str], limit: int | None, offset: int,
) -> dict[str, Any]:  # fmt: skip
    """Риски ячейки любого среза (cell — «измерение:значение», до двух) по порядку кодов
    (в режиме нескольких снимков — по дате снимка)."""
    parsed = parse_cells(cells)
    if mode != "snapshot" and any(d == "snapshot" for d, _ in parsed):
        raise AppError(422, "Измерение «снимок» — только в режиме «снимок»")
    s = await build(session, contour, mode, snapshot_ids, filters)
    known = {t.code for t in s.method.types} | set(s.labels["consequence"])
    if any(d == "consequence" and k != NONE and k not in known for d, k in parsed):
        raise AppError(422, "Ячейка среза: недопустимое значение измерения «Тип последствий»")
    return list_of(s, parsed, limit, offset)


def list_of(
    s: Slice, cells: list[tuple[str, str]], limit: int | None = None, offset: int = 0
) -> dict[str, Any]:
    picked = [f for f in s.facts if matches_cells(f, cells)]
    rows = sorted(
        (s.items[f.id] for f in picked),
        key=lambda r: (r["snapshot_date"] or date.min, r["snapshot_id"] or 0,
                       code_number(r["code"])),
    )  # fmt: skip
    return {
        **_head(s),
        "current_fields": current_fields(s, (d for d, _ in cells), ("overdue_actions",)),
        "total": len(rows),
        "items": rows[offset : offset + limit if limit else None],
    }


# ---------- дашборд (FR-S-03) ----------


async def dashboard(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any],
) -> dict[str, Any]:  # fmt: skip
    if mode == "snapshot" and len(set(snapshot_ids or [])) > 1:
        raise AppError(422, "Дашборд строится по одному снимку")
    s = await build(session, contour, mode, snapshot_ids, filters)
    return dashboard_of(s, await open_questions(session, contour))


async def open_questions(session: AsyncSession, contour: str) -> int:
    """Открытые вопросы калибровки контура (дашборд, главная)."""
    questions = (
        await session.execute(
            select(rm.CalibrationQuestion.status).where(rm.CalibrationQuestion.contour == contour)
        )
    ).scalars()
    return sum(1 for q in questions if q == "open")


DASHBOARD_CURRENT = ("no_plan", "overdue_actions", "risks_with_flags", "open_flags",
                     "open_questions", "execution")  # fmt: skip


def dashboard_counts(s: Slice, open_questions: int) -> dict[str, Any]:
    """Счётчики дашборда (главная — только они): всего, по зонам, «Нет плана», просроченные
    меры, риски с пометками и пометки, открытые вопросы."""
    zones = {z: 0 for z in (*ZONE_ORDER, NONE)}
    for f in s.facts:
        zones[f.zone if f.zone in ZONE_ORDER else NONE] += 1
    overdue: set[int] = set()
    for f in s.facts:
        overdue |= f.overdue
    flags = [f for f in s.facts if f.dims.get("flag")]
    return {
        "total": len(s.facts),
        "by_zone": zones,
        "no_plan": sum(1 for f in s.facts if f.keys("actions")[0] == "no_plan"),
        "overdue_actions": len(overdue),
        "risks_with_flags": len(flags),
        "open_flags": sum(s.flag_counts.get(f.id, 0) for f in flags),  # пометки, как в реестре
        "open_questions": open_questions,
    }


def dashboard_of(s: Slice, open_questions: int) -> dict[str, Any]:
    counts = dashboard_counts(s, open_questions)
    total = counts["total"]
    acts: dict[int, ActLink] = {}
    for f in s.facts:
        for a in s.actions.get(s.items[f.id]["risk_id"] or 0, []):
            acts[a.id] = a
    top = sorted(s.facts, key=lambda f: (-(f.score or 0), code_number(f.code)))[:TOP]
    owners = concentration((f.keys("owner")[0] for f in s.facts), total)
    return {
        **_head(s),
        "current_fields": current_fields(s, (), DASHBOARD_CURRENT),
        **counts,
        "no_plan_drill": _drill(s, [("actions", "no_plan")]),
        "top": [s.items[f.id] for f in top if f.score is not None],
        "owners": [
            {
                "key": o.key,
                "label": s.label("owner", o.key),
                "position_key": s.owner_positions.get(o.key),
                "count": o.count,
                "share": float(o.share),
                **_drill(s, [("owner", o.key)]),
            }
            for o in owners
        ],
        "execution": [
            {"month": x.month, "done": x.done, "confirmed": x.confirmed, "overdue": x.overdue}
            for x in execution_by_month(
                (
                    ActionFacts(a.id, a.status, a.due_plan, a.due_fact, a.confirmed_on)
                    for a in acts.values()
                ),
                s.today,
            )
        ],  # fmt: skip
    }


# ---------- сравнение снимков (FR-S-04) ----------


def _eval(item: dict[str, Any] | None) -> dict[str, Any] | None:
    if item is None:
        return None
    return {k: item.get(k) for k in ("priority_code", "score", "zone_code")}


async def compare(session: AsyncSession, contour: str, a_id: int, b_id: int) -> dict[str, Any]:
    """Сравнение снимков «было» (a) и «стало» (b): матрица переходов зон 4×4 (риски с зоной
    в обоих), новые и исключённые риски, изменения оценки. Та же функция сравнения, что
    у выгрузки snapshots-compare.xlsx."""
    sa, sb = await _snapshot(session, contour, a_id), await _snapshot(session, contour, b_id)
    diff = snapshot_diff(sa.payload.get("risks", []), sb.payload.get("risks", []))

    def brief(x: rm.Snapshot) -> dict[str, Any]:
        return {"id": x.id, "snapshot_date": x.snapshot_date, "kind": x.kind,
                "version_number": (x.payload.get("version") or {}).get("number"),
                "risks": len(x.payload.get("risks", []))}  # fmt: skip

    def row(d: Any) -> dict[str, Any]:
        return {
            "code": d.code,
            "name": (d.b or d.a or {}).get("name"),
            "a": _eval(d.a),
            "b": _eval(d.b),
            "score_delta": d.score_delta,
            "change": d.change,
        }

    changed = diff.changed
    return {
        "a": brief(sa),
        "b": brief(sb),
        "zones": list(ZONE_ORDER),
        "transitions": [
            {
                "from_zone": x,
                "to_zone": y,
                "count": len(diff.transitions[(x, y)]),
                "risk_codes": list(diff.transitions[(x, y)]),
            }
            for x in ZONE_ORDER
            for y in ZONE_ORDER
        ],  # fmt: skip
        "new": [row(d) for d in changed if d.a is None],
        "closed": [row(d) for d in changed if d.b is None],
        "changes": [row(d) for d in changed if d.a is not None and d.b is not None],
        "unchanged": len(diff.rows) - len(changed),
    }


# ---------- профиль юрлица и объекта (FR-S-05) ----------


async def _entity(session: AsyncSession, contour: str, entity_id: int) -> rm.LegalEntity:
    e = await session.scalar(
        select(rm.LegalEntity).where(
            rm.LegalEntity.contour == contour, rm.LegalEntity.id == entity_id
        )
    )
    if e is None:
        raise AppError(404, "Юрлицо не найдено")
    return e


async def _profile(session: AsyncSession, contour: str, entity_id: int | None) -> dict[str, Any]:
    """Риски, применимые к юрлицу (без отметок — ко всем; с отметками — если юрлицо
    отмечено), их зоны и исполнение мероприятий по юрлицу (юрлица меры: отмеченные явно,
    без отметок — применимость её рисков). entity_id None — объект без юрлица: риски
    «для всех» и меры «для всех»."""
    s = await build(session, contour, "current", None, {})
    everyone = {f.code for f in s.facts if s.items[f.id]["applies"] == "all"}
    facts = [
        f
        for f in s.facts
        if (f.code in everyone if entity_id is None else str(entity_id) in f.keys("legal_entity"))
    ]
    zones = {z: 0 for z in (*ZONE_ORDER, NONE)}
    for f in facts:
        zones[f.zone if f.zone in ZONE_ORDER else NONE] += 1
    measures = _measures_out(pivot(facts, "zone", None).total)
    filters: dict[str, Any] = {"merged": "exclude"}
    if entity_id is not None:
        filters["legal_entity_id"] = [entity_id]
    acts = await risk_actions.list_actions(session, contour, filters)
    items = acts["items"]
    if entity_id is None:  # объект без юрлица: только меры «для всех»
        items = [
            a
            for a in items
            if not a["legal_entities"] and all(r["code"] in everyone for r in a["risks"])
        ]
    by_status = {k: 0 for k in STATUS_LABELS}
    for a in items:
        by_status[a["status"]] = by_status.get(a["status"], 0) + 1
    return {
        "total": len(facts),
        "excluded": len(s.facts) - len(facts),
        "zones": zones,
        **{k: measures[k] for k in ("avg_score", "max_score", "orange", "red")},
        "risks": [s.items[f.id] for f in sorted(facts, key=lambda f: code_number(f.code))],
        "actions": {
            "total": len(items),
            "by_status": by_status,
            "overdue": sum(1 for a in items if a["overdue"]),
            "metrics": acts["metrics"] if entity_id is not None else None,
        },
        "registry": {"legal_entity_id": [str(entity_id)]} if entity_id is not None else None,
    }


async def legal_entity_profile(
    session: AsyncSession, contour: str, entity_id: int
) -> dict[str, Any]:
    e = await _entity(session, contour, entity_id)
    objects = (
        await session.execute(
            select(rm.RiskObject)
            .where(rm.RiskObject.contour == contour, rm.RiskObject.legal_entity_id == e.id)
            .order_by(rm.RiskObject.sort, rm.RiskObject.id)
        )
    ).scalars()
    return {
        "legal_entity": {"id": e.id, "name": e.name, "is_active": e.is_active},
        "objects": [_object_brief(o) for o in objects],
        **await _profile(session, contour, e.id),
    }


def _object_brief(o: rm.RiskObject) -> dict[str, Any]:
    return {
        "id": o.id,
        "name": o.name,
        "address": o.address,
        "fund_type": o.fund_type,
        "mop_area": o.mop_area,
        "legal_entity_id": o.legal_entity_id,
        "is_active": o.is_active,
    }


async def object_profile(session: AsyncSession, contour: str, object_id: int) -> dict[str, Any]:
    """Профиль объекта — профиль его юрлица (единица среза в MVP — юрлицо, решение 10)."""
    o = await session.scalar(
        select(rm.RiskObject).where(rm.RiskObject.contour == contour, rm.RiskObject.id == object_id)
    )
    if o is None:
        raise AppError(404, "Объект не найден")
    e = await _entity(session, contour, o.legal_entity_id) if o.legal_entity_id else None
    return {
        "object": _object_brief(o),
        "legal_entity": {"id": e.id, "name": e.name, "is_active": e.is_active} if e else None,
        **await _profile(session, contour, e.id if e else None),
    }


# ---------- риски по процессам (FR-E-09) ----------

PROCESSES_SCHEMA = "risk-processes/1"


async def processes_json(session: AsyncSession, contour: str) -> dict[str, Any]:
    """Выгрузка «риски по процессам» для витрины бизнес-архитектуры: процессы перечня и
    номера-разрывы, профиль с подпроцессами и прямые риски процесса (текущая оценка)."""
    method = await active_methodology(session, contour)
    profiles = await risk_linking.process_profiles(session, contour, with_empty=True)
    rows = (await risk_matrix.list_risks(session, contour, {}))["items"]
    direct: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        cur = r["current"] or {}
        for n in r["process_numbers"]:
            direct[n].append(
                {
                    "code": r["code"],
                    "name": r["name"],
                    "category": (r["category"] or {}).get("name"),
                    "source": (r["source"] or {}).get("name"),
                    "status": (r["status"] or {}).get("name"),
                    "priority_code": cur.get("priority_code"),
                    "score": cur.get("score"),
                    "zone_code": cur.get("zone_code"),
                    "zone_name": cur.get("zone_name"),
                    "owner_position_key": r["owner_position_key"],
                    "owner_position_name": (r["owner_position"] or {}).get("name"),
                    "owner_vacant": r["owner_vacant"],
                }
            )
    return {
        "schema_version": PROCESSES_SCHEMA,
        "contour": contour,
        "generated_on": today(),
        "methodology_version": method.version.number,
        "zones": [
            {"code": z.code, "name": z.name, "color": z.color}
            for z in sorted(method.zones, key=lambda z: (z.sort, z.id))
        ],
        "processes": [
            {
                "number": p["number"],
                "name": p["name"],
                "parent_number": p["parent_number"],
                "depth": p["depth"],
                "status": p["status"],
                "profile": {k: p[k] for k in ("total", "zones", "avg_score", "max_score")},
                "risks": direct.get(p["number"], []),
            }
            for p in profiles
        ],
    }


# ---------- выгрузка срезов в Excel (FR-S-07) ----------

_MEASURE_COLUMNS: list[tuple[str, str | None]] = [
    ("Число рисков", None),
    ("Средний балл", "0.0"),
    ("Макс. балл", None),
    ("Оранжевая зона", None),
    ("Красная зона", None),
    ("Просрочено мероприятий", None),
]
MODE_LABELS = {"current": "текущая оценка", "target": "целевая оценка", "snapshot": "снимок"}


def _measure_cells(m: dict[str, Any]) -> list[Any]:
    return [m["count"], m["avg_score"], m["max_score"], m["orange"], m["red"],
            m["overdue_actions"]]  # fmt: skip


def _params_sheet(wb: Workbook, data: dict[str, Any], filters: dict[str, Any]) -> None:
    ws = wb.create_sheet("Параметры")
    snaps = ", ".join(f"{x['snapshot_date']:%d.%m.%Y}" for x in data["snapshots"]) or "—"
    rows = [
        ["Режим", MODE_LABELS.get(data["mode"], data["mode"])],
        ["Снимки", snaps],
        ["Методология", f"v{data['version_number']}"],
        ["Фильтры", risk_export.describe(filters)],
        ["Сформировано", f"{today():%d.%m.%Y}"],
    ]
    if data.get("current_fields"):  # режим «снимок»: что взято на сегодня
        labels = dict.fromkeys(CURRENT_LABELS.get(k, k) for k in data["current_fields"])
        rows.insert(2, ["На сегодня (не из снимка)", ", ".join(labels)])
    _table(ws, [("Параметр", None), ("Значение", None)], rows)


async def _journal(
    session: AsyncSession, contour: str, user: User, kind: str, name: str, comment: str
) -> None:
    Journal(session, contour, user).add("risk_export", kind, "exported", None, name, comment)
    await session.commit()


async def pivot_xlsx(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], rows: str, cols: str | None, user: User,
) -> tuple[bytes, str]:  # fmt: skip
    """Сводная: лист «Сводная» — строки × колонки (число рисков) с итогами, как на экране;
    лист «Значения» — все значения ячеек и итогов строк."""
    data = await pivot_slice(session, contour, mode, snapshot_ids, filters, rows, cols)
    rlabels = {r["key"]: r["label"] for r in data["rows"]}
    clabels = {c["key"]: c["label"] for c in data["cols"]}
    cells = {(c["row"], c["col"]): c for c in data["cells"]}
    wb, ws = _new_workbook("Сводная")
    head: list[tuple[str, str | None]] = [(DIMENSIONS[rows], None)]
    head += [(c["label"], None) for c in data["cols"]]
    if cols:
        head.append(("Итого", None))
    ctotal = {c["key"]: c for c in data["col_totals"]}
    rtotal = {r["key"]: r for r in data["row_totals"]}
    table = []
    for r in data["rows"]:
        line = [r["label"]] + [cells.get((r["key"], c["key"]), {}).get("count", 0)
                               for c in data["cols"]]  # fmt: skip
        if cols:
            line.append(rtotal[r["key"]]["count"])
        table.append(line)
    total = ["ИТОГО"] + [ctotal[c["key"]]["count"] for c in data["cols"]]
    if cols:
        total.append(data["total"]["count"])
    _table(ws, head, table, total)
    vrows = [[rlabels[c["row"]], clabels[c["col"]], *_measure_cells(c)] for c in data["cells"]]
    vrows += [[rlabels[r["key"]], "Итого", *_measure_cells(r)] for r in data["row_totals"]]
    col_title = DIMENSIONS[cols] if cols else "Колонка"
    _table(wb.create_sheet("Значения"),
           [(DIMENSIONS[rows], None), (col_title, None), *_MEASURE_COLUMNS], vrows,
           ["ИТОГО", "", *_measure_cells(data["total"])])  # fmt: skip
    _params_sheet(wb, data, filters)
    name = f"Сводная по рискам {contour} {today():%Y-%m-%d}.xlsx"
    await _journal(session, contour, user, "pivot", name,
                   f"Сводная {rows} × {cols or '—'} ({mode}): строк {len(table)}; "
                   f"{risk_export.describe(filters)}")  # fmt: skip
    return _workbook_bytes(wb), name


async def heatmap_xlsx(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], user: User,
) -> tuple[bytes, str]:  # fmt: skip
    """Тепловая карта: лист «Карта» — сетка уровень × вероятность с цветом зоны; лист
    «Ячейки» — 25 ячеек (код, зона, число рисков, коды рисков), как на экране."""
    data = await heatmap(session, contour, mode, snapshot_ids, filters)
    wb, ws = _new_workbook("Карта")
    probs = [p["code"] for p in data["probabilities"]]
    by_code = {c["code"]: c for c in data["cells"]}
    grid = [
        [f"{lv['level']}. {lv['name'] or ''}".strip()]
        + [by_code[f"{p}{lv['level']}"]["count"] for p in probs]
        for lv in data["levels"]
    ]
    _table(ws, [("Последствия ↓ / Вероятность →", None), *((p, None) for p in probs)], grid)
    for r, lv in enumerate(data["levels"], 2):
        for c, p in enumerate(probs, 2):
            color = _ZONE_FILL.get(by_code[f"{p}{lv['level']}"]["zone_code"] or "")
            if color:
                ws.cell(r, c).fill = PatternFill("solid", start_color=color, end_color=color)
    _table(
        wb.create_sheet("Ячейки"),
        [("Код", None), ("Уровень", None), ("Вероятность", None), ("Зона", None),
         ("Число рисков", None), ("Риски", None)],
        [[c["code"], c["level"], c["probability_code"], c["zone_name"] or c["zone_code"],
          c["count"], ", ".join(c["risk_codes"]) or None] for c in data["cells"]],
    )  # fmt: skip
    _params_sheet(wb, data, filters)
    name = f"Тепловая карта рисков {contour} {today():%Y-%m-%d}.xlsx"
    await _journal(session, contour, user, "heatmap", name,
                   f"Тепловая карта ({mode}): рисков {data['total']}; "
                   f"{risk_export.describe(filters)}")  # fmt: skip
    return _workbook_bytes(wb), name


def _risk_line(r: dict[str, Any]) -> list[Any]:
    return [r["code"], r["name"], r["category"], r["source"], r["status"], r["owner"],
            r["priority_code"], r["score"], r["zone_name"] or r["zone_code"],
            r["overdue_actions"]]  # fmt: skip


_RISK_COLUMNS: list[tuple[str, str | None]] = [
    ("ID", None), ("Риск", None), ("Категория", None), ("Источник", None), ("Статус", None),
    ("Владелец", None), ("Приоритет", None), ("Балл", None), ("Зона", None),
    ("Просрочено мероприятий", None),
]  # fmt: skip


async def dashboard_xlsx(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], user: User,
) -> tuple[bytes, str]:  # fmt: skip
    """Дашборд: показатели, топ-10 по баллу, концентрация владельцев, исполнение по месяцам."""
    data = await dashboard(session, contour, mode, snapshot_ids, filters)
    names = {z["code"]: z["name"] for z in data["zones"]}
    wb, ws = _new_workbook("Показатели")
    rows: list[list[Any]] = [["Всего рисков", data["total"]]]
    rows += [[names.get(z, z), data["by_zone"][z]] for z in ZONE_ORDER]
    rows += [
        ["Без оценки", data["by_zone"][NONE]],
        ["Риски без плана", data["no_plan"]],
        ["Просроченные мероприятия", data["overdue_actions"]],
        ["Риски с флагами качества", data["risks_with_flags"]],
        ["Открытые флаги качества", data["open_flags"]],
        ["Открытые вопросы калибровки", data["open_questions"]],
    ]
    _table(ws, [("Показатель", None), ("Значение", None)], rows)
    _table(wb.create_sheet("Топ-10"), _RISK_COLUMNS, [_risk_line(r) for r in data["top"]])
    _table(
        wb.create_sheet("Владельцы"),
        [("Владелец", None), ("Рисков", None), ("Доля", "0.0%")],
        [[o["label"], o["count"], o["share"]] for o in data["owners"]],
    )
    _table(
        wb.create_sheet("Исполнение"),
        [("Месяц", None), ("Выполнено", None), ("Подтверждено", None), ("Просрочено", None)],
        [[m["month"], m["done"], m["confirmed"], m["overdue"]] for m in data["execution"]],
    )
    _params_sheet(wb, data, filters)
    name = f"Дашборд рисков {contour} {today():%Y-%m-%d}.xlsx"
    await _journal(session, contour, user, "dashboard", name,
                   f"Дашборд ({mode}): рисков {data['total']}; "
                   f"{risk_export.describe(filters)}")  # fmt: skip
    return _workbook_bytes(wb), name


async def risks_xlsx(
    session: AsyncSession, contour: str, mode: str, snapshot_ids: list[int] | None,
    filters: dict[str, Any], cells: list[str], limit: int | None, offset: int, user: User,
) -> tuple[bytes, str]:  # fmt: skip
    """Список рисков ячейки: строк — столько же, сколько в ответе GET /risk/analytics/risks."""
    data = await risks_list(session, contour, mode, snapshot_ids, filters, cells, limit, offset)
    wb, ws = _new_workbook("Риски")
    many = len(data["snapshots"]) > 1
    columns = ([("Снимок", DATE_FMT)] if many else []) + _RISK_COLUMNS
    _table(ws, columns, [([r["snapshot_date"]] if many else []) + _risk_line(r)
                         for r in data["items"]])  # fmt: skip
    shown = {**filters, "cell": cells_note(parse_cells(cells))}  # проверенные ключи, без текста
    _params_sheet(wb, data, shown)
    name = f"Срез рисков {contour} {today():%Y-%m-%d}.xlsx"
    await _journal(session, contour, user, "slice", name,
                   f"Срез ({mode}): строк {len(data['items'])}; "
                   f"{risk_export.describe(shown)}")  # fmt: skip
    return _workbook_bytes(wb), name
