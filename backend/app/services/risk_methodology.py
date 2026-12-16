"""Методология рисков как версионируемый объект (спринт 16, FR-M-01…12).

Жизненный цикл: черновик (копия активной опубликованной) -> опубликована -> архив; в контуре
не больше одной опубликованной и одного черновика (частичные уникальные индексы 0013).
Опубликованная и архивная версии неизменны — правится только черновик. Публикация в одной
транзакции архивирует прежнюю версию и пересчитывает текущие оценки рисков: у рисков, чей
код, балл или зона меняются, в историю добавляется оценка канала recalc; прежние записи
не меняются. Все запросы фильтруются по контуру; изменения пишутся в change_log
(entity risk_methodology, ключ «номер:раздел:запись»)."""

import io
import re
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, cast

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import delete, func, inspect, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.base import Base
from app.db.models import ChangeLog, User
from app.domain.risk import (
    CurrentAssessment,
    check_zone_map,
    diff_versions,
    impact,
)
from app.services.export import write_text

log = get_logger(__name__)

ENTITY = "risk_methodology"
NOT_FOUND = "Версия методологии не найдена"
NOT_DRAFT = "Опубликованная и архивная версии методологии не изменяются — создайте черновик"
DRAFT_EXISTS = "В контуре уже есть черновик методологии"
NO_ACTIVE = "В контуре нет опубликованной версии методологии"
RECALC = "пересчёт по методологии v{number}"
# таблицы версии, копируемые в черновик как есть (зоны и карта — отдельно: карта ссылается
# на зоны новой версии)
COPY_MODELS: tuple[type[Base], ...] = (
    rm.ConsequenceType,
    rm.ConsequenceLevel,
    rm.ConsequenceCriterion,
    rm.FinThreshold,
    rm.ProbabilityScale,
    rm.Grade,
    rm.GradeRule,
)
ZONE_FIELDS = (
    "name",
    "strategy",
    "owner_actions",
    "report_period",
    "color",
    "sort",
    "escalation_to",
    "escalation_term",
    "requires_plan",
    "requires_deadline",
    "requires_control_confirmation",
)
GRADE_FIELDS = ("norm_term", "norm_value", "norm_unit", "description", "sort")
RULE_FIELDS = (
    "source",
    "trigger",
    "grade_code",
    "norm_term",
    "responders_text",
    "action",
    "recorded_in",
)
_NUMBER_RE = re.compile(r"^(\d+)\.(\d+)$")
_CELL_RE = re.compile(r"([A-E])([1-5])", re.ASCII)


# ---------- загрузка ----------


@dataclass
class Loaded:
    version: rm.MethodologyVersion
    types: list[rm.ConsequenceType]
    levels: list[rm.ConsequenceLevel]
    criteria: list[rm.ConsequenceCriterion]
    fin: list[rm.FinThreshold]
    probability: list[rm.ProbabilityScale]
    zones: list[rm.Zone]
    cells: list[rm.ZoneMapCell]
    grades: list[rm.Grade]
    rules: list[rm.GradeRule]

    @property
    def ranks(self) -> dict[str, int]:
        return {p.code: p.rank for p in self.probability}

    @property
    def cell_zones(self) -> dict[str, str]:
        """Код ячейки -> код зоны."""
        zones = {z.id: z.code for z in self.zones}
        return {c.code: zones[c.zone_id] for c in self.cells}


async def _rows[T: Base](
    session: AsyncSession, contour: str, model: type[T], vid: int, *order: Any
) -> list[T]:
    stmt = (
        select(model)
        .where(model.contour == contour, model.version_id == vid)  # type: ignore[attr-defined]
        .order_by(*order)
    )
    return list((await session.execute(stmt)).scalars())


async def load(session: AsyncSession, version: rm.MethodologyVersion) -> Loaded:
    vid, c = version.id, version.contour
    return Loaded(
        version=version,
        types=await _rows(session, c, rm.ConsequenceType, vid, rm.ConsequenceType.sort),
        levels=await _rows(session, c, rm.ConsequenceLevel, vid, rm.ConsequenceLevel.level),
        criteria=await _rows(
            session,
            c,
            rm.ConsequenceCriterion,
            vid,
            rm.ConsequenceCriterion.level,
            rm.ConsequenceCriterion.type_code,
        ),
        fin=await _rows(session, c, rm.FinThreshold, vid, rm.FinThreshold.level),
        probability=await _rows(session, c, rm.ProbabilityScale, vid, rm.ProbabilityScale.rank),
        zones=await _rows(session, c, rm.Zone, vid, rm.Zone.sort, rm.Zone.id),
        cells=await _rows(
            session, c, rm.ZoneMapCell, vid, rm.ZoneMapCell.level, rm.ZoneMapCell.probability_code
        ),
        grades=await _rows(session, c, rm.Grade, vid, rm.Grade.sort, rm.Grade.code),
        rules=await _rows(session, c, rm.GradeRule, vid, rm.GradeRule.sort),
    )


async def get_version(
    session: AsyncSession, contour: str, version_id: int
) -> rm.MethodologyVersion:
    v = await session.scalar(
        select(rm.MethodologyVersion).where(
            rm.MethodologyVersion.contour == contour, rm.MethodologyVersion.id == version_id
        )
    )
    if v is None:
        raise AppError(404, NOT_FOUND)
    return v


async def _draft(
    session: AsyncSession, contour: str, version_id: int, *, lock: bool = False
) -> rm.MethodologyVersion:
    if lock:  # публикация: строка черновика блокируется, статус перечитывается
        v = await session.scalar(
            select(rm.MethodologyVersion)
            .where(rm.MethodologyVersion.contour == contour, rm.MethodologyVersion.id == version_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if v is None:
            raise AppError(404, NOT_FOUND)
    else:
        v = await get_version(session, contour, version_id)
    if v.status != "draft":
        raise AppError(409, NOT_DRAFT, title="Конфликт")
    return v


async def _active(session: AsyncSession, contour: str) -> rm.MethodologyVersion | None:
    return await session.scalar(
        select(rm.MethodologyVersion).where(
            rm.MethodologyVersion.contour == contour, rm.MethodologyVersion.status == "published"
        )
    )


async def _login(session: AsyncSession, user_id: Any) -> str | None:
    return (
        None
        if user_id is None
        else await session.scalar(select(User.login).where(User.id == user_id))
    )


def brief(v: rm.MethodologyVersion, author: str | None) -> dict[str, Any]:
    return {
        "id": v.id,
        "number": v.number,
        "status": v.status,
        "published_at": v.published_at,
        "created_at": v.created_at,
        "updated_at": v.updated_at,
        "comment": v.comment,
        "protocol_ref": v.protocol_ref,
        "based_on_id": v.based_on_id,
        "author": author,
    }


async def list_versions(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    rows = await session.execute(
        select(rm.MethodologyVersion, User.login)
        .outerjoin(User, User.id == rm.MethodologyVersion.author_id)
        .where(rm.MethodologyVersion.contour == contour)
        .order_by(rm.MethodologyVersion.id.desc())
    )
    return [brief(v, login) for v, login in rows.all()]


def _warnings(m: Loaded) -> list[dict[str, str]]:
    return [
        {"kind": w.kind, "cell": w.cell, "message": w.message}
        for w in check_zone_map(m.cell_zones, m.ranks)
    ]


async def version_out(session: AsyncSession, version: rm.MethodologyVersion) -> dict[str, Any]:
    await session.refresh(version)
    m = await load(session, version)
    zones = {z.id: z.code for z in m.zones}
    return {
        **brief(version, await _login(session, version.author_id)),
        "passport": dict(version.passport or {}),
        "consequence_types": [
            {"code": t.code, "name": t.name, "sort": t.sort, "is_active": t.is_active}
            for t in m.types
        ],
        "consequence_levels": [{"level": lv.level, "name": lv.name} for lv in m.levels],
        "criteria": [
            {"level": c.level, "type_code": c.type_code, "text": c.text} for c in m.criteria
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
            }
            for p in m.probability
        ],
        "zones": [{"code": z.code, **{f: getattr(z, f) for f in ZONE_FIELDS}} for z in m.zones],
        "zone_map": [
            {
                "code": c.code,
                "probability_code": c.probability_code,
                "level": c.level,
                "zone_code": zones.get(c.zone_id),
            }
            for c in m.cells
        ],
        "grades": [{"code": g.code, **{f: getattr(g, f) for f in GRADE_FIELDS}} for g in m.grades],
        "rules": [{"sort": r.sort, **{f: getattr(r, f) for f in RULE_FIELDS}} for r in m.rules],
        "rating": {
            "rating_base": version.rating_base,
            "rating_divisor": version.rating_divisor,
            "object_coefficients": {
                k: Decimal(v) for k, v in (version.object_coefficients or {}).items()
            },
        },
        "warnings": _warnings(m),
    }


# ---------- журнал ----------


def _str(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    return str(value)


@dataclass
class _Log:
    session: AsyncSession
    contour: str
    user: User
    version: rm.MethodologyVersion

    def add(
        self,
        key: str,
        fld: str,
        old: Any,
        new: Any,
        comment: str | None = None,
        entity: str = ENTITY,
    ) -> None:
        self.session.add(
            ChangeLog(
                contour=self.contour,
                user_id=self.user.id,
                entity=entity,
                entity_key=key[:500],
                field=fld[:100],
                old_value=_str(old),
                new_value=_str(new),
                comment=comment or f"Методология v{self.version.number}",
            )
        )

    def apply(self, obj: Any, values: dict[str, Any], section: str, key: str) -> None:
        """Поля, которые действительно изменились, — в объект и в журнал."""
        for fld, new in values.items():
            old = getattr(obj, fld)
            if old != new:
                setattr(obj, fld, new)
                self.add(f"{self.version.number}:{section}:{key}", fld, old, new)


async def _commit(session: AsyncSession, version: rm.MethodologyVersion) -> None:
    version.updated_at = cast(Any, func.now())  # правка разделов — тоже изменение версии
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise AppError(
            409, "Изменение нарушает уникальность данных версии", title="Конфликт"
        ) from None


# ---------- черновик ----------


def next_number(numbers: Iterable[str]) -> str:
    """Минорный +1 к наибольшему номеру вида «X.Y» (1.0 -> 1.1, 1.9 -> 1.10)."""
    parsed = [(int(m.group(1)), int(m.group(2))) for n in numbers if (m := _NUMBER_RE.match(n))]
    major, minor = max(parsed, default=(1, -1))
    return f"{major}.{minor + 1}"


def _clone[T: Base](obj: T, **override: Any) -> T:
    cols = {a.key for a in inspect(type(obj)).column_attrs} - {"id"}
    return type(obj)(**({k: getattr(obj, k) for k in cols} | override))


async def create_draft(session: AsyncSession, contour: str, user: User) -> rm.MethodologyVersion:
    versions = list(
        (
            await session.execute(
                select(rm.MethodologyVersion).where(rm.MethodologyVersion.contour == contour)
            )
        ).scalars()
    )
    if any(v.status == "draft" for v in versions):
        raise AppError(409, DRAFT_EXISTS, title="Конфликт")
    active = next((v for v in versions if v.status == "published"), None)
    if active is None:
        raise AppError(409, NO_ACTIVE, title="Конфликт")
    draft = rm.MethodologyVersion(
        contour=contour,
        number=next_number(v.number for v in versions),
        status="draft",
        author_id=user.id,
        passport=dict(active.passport or {}),
        rating_base=active.rating_base,
        rating_divisor=active.rating_divisor,
        object_coefficients=dict(active.object_coefficients or {}),
        based_on_id=active.id,
    )
    session.add(draft)
    try:
        await session.flush()
    except IntegrityError:  # параллельно создан другой черновик
        await session.rollback()
        raise AppError(409, DRAFT_EXISTS, title="Конфликт") from None
    src = await load(session, active)
    for model in COPY_MODELS:
        for row in await _rows(session, contour, model, active.id):
            session.add(_clone(row, version_id=draft.id))
    zone_ids: dict[int, int] = {}
    for z in src.zones:
        new_zone = _clone(z, version_id=draft.id)
        session.add(new_zone)
        await session.flush()
        zone_ids[z.id] = new_zone.id
    for c in src.cells:
        session.add(_clone(c, version_id=draft.id, zone_id=zone_ids[c.zone_id]))
    _Log(session, contour, user, draft).add(
        f"{draft.number}:version", "created", None, "draft", f"Черновик из версии {active.number}"
    )
    await session.commit()
    log.info("risk_methodology_draft", extra={"contour": contour, "version_id": draft.id})
    return draft


async def delete_draft(session: AsyncSession, contour: str, version_id: int, user: User) -> None:
    draft = await _draft(session, contour, version_id)
    _Log(session, contour, user, draft).add(
        f"{draft.number}:version", "deleted", "draft", None, "Черновик удалён"
    )
    await session.delete(draft)
    await session.commit()


# ---------- правка разделов черновика ----------


def _by_key[T](items: Iterable[T], key: Any) -> dict[Any, T]:
    return {key(i): i for i in items}


def _unknown(what: str, keys: Iterable[Any]) -> None:
    missing = sorted(str(k) for k in keys)
    if missing:
        raise AppError(422, f"{what}: нет в версии — {', '.join(missing)}")


def _unique(what: str, keys: list[Any]) -> None:
    dup = sorted(str(k) for k, n in Counter(keys).items() if n > 1)
    if dup:
        raise AppError(422, f"{what}: повторяются — {', '.join(dup)}")


async def _edit(
    session: AsyncSession, contour: str, version_id: int, user: User
) -> tuple[Loaded, _Log]:
    draft = await _draft(session, contour, version_id)
    return await load(session, draft), _Log(session, contour, user, draft)


async def update_types(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Типы последствий", [i["code"] for i in items])
    rows = _by_key(m.types, lambda t: t.code)
    _unknown("Типы последствий", {i["code"] for i in items} - set(rows))
    for i in items:
        lg.apply(
            rows[i["code"]],
            {k: i[k] for k in ("name", "sort", "is_active")},
            "consequence_types",
            i["code"],
        )
    await _commit(session, m.version)
    return m.version


async def update_levels(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Уровни последствий", [i["level"] for i in items])
    rows = _by_key(m.levels, lambda lv: lv.level)
    for i in items:
        row = rows.get(i["level"])
        if row is None:
            session.add(rm.ConsequenceLevel(contour=contour, version_id=m.version.id, **i))
            lg.add(f"{m.version.number}:consequence_levels:{i['level']}", "name", None, i["name"])
        else:
            lg.apply(row, {"name": i["name"]}, "consequence_levels", str(i["level"]))
    await _commit(session, m.version)
    return m.version


async def update_criteria(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    keys = [(i["level"], i["type_code"]) for i in items]
    _unique("Критерии", [f"{lv}:{t}" for lv, t in keys])
    _unknown("Типы последствий", {t for _, t in keys} - {t.code for t in m.types})
    rows = _by_key(m.criteria, lambda c: (c.level, c.type_code))
    for i in items:
        key = f"{i['level']}:{i['type_code']}"
        row = rows.get((i["level"], i["type_code"]))
        if row is None:
            session.add(rm.ConsequenceCriterion(contour=contour, version_id=m.version.id, **i))
            lg.add(f"{m.version.number}:criteria:{key}", "text", None, i["text"])
        else:
            lg.apply(row, {"text": i["text"]}, "criteria", key)
    await _commit(session, m.version)
    return m.version


async def update_fin(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Пороги ФИН", [i["level"] for i in items])
    rows = _by_key(m.fin, lambda f: f.level)
    for i in items:
        values = {k: i[k] for k in ("min_rub", "max_rub", "text")}
        row = rows.get(i["level"])
        if row is None:
            session.add(
                rm.FinThreshold(
                    contour=contour, version_id=m.version.id, level=i["level"], **values
                )
            )
            for fld, v in values.items():
                lg.add(f"{m.version.number}:fin_thresholds:{i['level']}", fld, None, v)
        else:
            lg.apply(row, values, "fin_thresholds", str(i["level"]))
    await _commit(session, m.version)
    return m.version


async def update_probability(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Шкала вероятности", [i["code"] for i in items])
    rows = _by_key(m.probability, lambda p: p.code)
    _unknown("Шкала вероятности", {i["code"] for i in items} - set(rows))
    ranks = {**m.ranks, **{i["code"]: i["rank"] for i in items}}
    if sorted(ranks.values()) != list(range(1, len(ranks) + 1)):
        raise AppError(422, "Ранги шкалы вероятности должны быть перестановкой 1–5 без повторов")
    for i in items:
        lg.apply(
            rows[i["code"]],
            {k: i[k] for k in ("rank", "definition", "application_rule")},
            "probability",
            i["code"],
        )
    await _commit(session, m.version)
    return m.version


async def update_cell(
    session: AsyncSession, contour: str, version_id: int, code: str, zone_code: str, user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    match = _CELL_RE.fullmatch(code)
    if match is None or match.group(1) not in m.ranks:
        raise AppError(404, "Ячейка вне карты 5×5 (ожидается код A1…E5)")
    prob, level = match.group(1), int(match.group(2))
    code = f"{prob}{level}"
    zones = _by_key(m.zones, lambda z: z.code)
    if zone_code not in zones:
        raise AppError(422, f"Зона «{zone_code}» отсутствует в версии")
    cells = _by_key(m.cells, lambda c: c.code)
    by_id = {z.id: z.code for z in m.zones}
    cell = cells.get(code)
    key = f"{m.version.number}:zone_map:{code}"
    if cell is None:
        session.add(
            rm.ZoneMapCell(
                contour=contour,
                version_id=m.version.id,
                code=code,
                probability_code=prob,
                level=level,
                zone_id=zones[zone_code].id,
            )
        )
        lg.add(key, "zone", None, zone_code)
    elif cell.zone_id != zones[zone_code].id:
        lg.add(key, "zone", by_id.get(cell.zone_id), zone_code)
        cell.zone_id = zones[zone_code].id
    await _commit(session, m.version)
    return m.version


async def update_zones(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Зоны", [i["code"] for i in items])
    rows = _by_key(m.zones, lambda z: z.code)
    _unknown("Зоны", {i["code"] for i in items} - set(rows))
    for i in items:
        lg.apply(rows[i["code"]], {f: i[f] for f in ZONE_FIELDS}, "zones", i["code"])
    await _commit(session, m.version)
    return m.version


async def update_grades(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    m, lg = await _edit(session, contour, version_id, user)
    _unique("Грейды", [i["code"].strip().upper() for i in items])
    rows = _by_key(m.grades, lambda g: g.code)
    for i in items:
        code = i["code"].strip().upper()
        values = {f: i[f] for f in GRADE_FIELDS}
        row = rows.get(code)
        if row is None:
            session.add(rm.Grade(contour=contour, version_id=m.version.id, code=code, **values))
            lg.add(f"{m.version.number}:grades:{code}", "created", None, code)
        else:
            lg.apply(row, values, "grades", code)
    await _commit(session, m.version)
    return m.version


async def replace_rules(
    session: AsyncSession, contour: str, version_id: int, items: list[dict[str, Any]], user: User
) -> rm.MethodologyVersion:
    """Правила реагирования заменяются списком целиком; порядок — порядок списка."""
    m, lg = await _edit(session, contour, version_id, user)
    grades = {g.code for g in m.grades}
    _unknown("Грейды правил", {i["grade_code"].upper() for i in items if i["grade_code"]} - grades)
    old = {r.sort: r for r in m.rules}
    for n, i in enumerate(items, start=1):
        values = {f: i[f] for f in RULE_FIELDS}
        if values["grade_code"]:
            values["grade_code"] = values["grade_code"].upper()
        row = old.get(n)
        if row is None:
            session.add(rm.GradeRule(contour=contour, version_id=m.version.id, sort=n, **values))
            lg.add(f"{m.version.number}:rules:{n}", "created", None, values["trigger"])
        else:
            lg.apply(row, values, "rules", str(n))
    extra = [s for s in old if s > len(items)]
    for s in extra:
        lg.add(f"{m.version.number}:rules:{s}", "deleted", old[s].trigger, None)
    if extra:
        await session.execute(
            delete(rm.GradeRule).where(
                rm.GradeRule.version_id == m.version.id, rm.GradeRule.sort.in_(extra)
            )
        )
    await _commit(session, m.version)
    return m.version


async def update_rating(
    session: AsyncSession, contour: str, version_id: int, data: dict[str, Any], user: User
) -> rm.MethodologyVersion:
    draft = await _draft(session, contour, version_id)
    lg = _Log(session, contour, user, draft)
    lg.apply(
        draft,
        {"rating_base": data["rating_base"], "rating_divisor": data["rating_divisor"]},
        "rating",
        "params",
    )
    coefs = {k.strip(): _str(v) for k, v in data["object_coefficients"].items() if k.strip()}
    old = dict(draft.object_coefficients or {})
    for name in sorted(set(old) | set(coefs)):
        if old.get(name) != coefs.get(name):
            lg.add(
                f"{draft.number}:object_coefficients:{name}",
                "coefficient",
                old.get(name),
                coefs.get(name),
            )
    draft.object_coefficients = cast(dict[str, str], coefs)
    await _commit(session, draft)
    return draft


# ---------- анализ влияния и публикация ----------


@dataclass
class _Current:
    risk_id: int
    code: str
    name: str
    assessment: rm.RiskAssessment


async def current_assessments(session: AsyncSession, contour: str) -> list[_Current]:
    """Текущая (последняя) оценка каждого риска контура."""
    a = rm.RiskAssessment
    rows = await session.execute(
        select(a, rm.Risk.code, rm.Risk.name)
        .join(rm.Risk, rm.Risk.id == a.risk_id)
        .where(a.contour == contour, rm.Risk.contour == contour)
        .order_by(a.risk_id, a.assessed_at.desc(), a.id.desc())
        .ext(distinct_on(a.risk_id))
    )
    return [_Current(x.risk_id, code, name, x) for x, code, name in rows.all()]


async def _impact(
    session: AsyncSession, contour: str, m: Loaded
) -> tuple[Any, dict[str, _Current]]:
    current = {c.code: c for c in await current_assessments(session, contour)}
    result = impact(
        (
            CurrentAssessment(
                c.code,
                c.assessment.level,
                c.assessment.probability_code,
                c.assessment.priority_code,
                c.assessment.score,
                c.assessment.zone_code,
            )
            for c in current.values()
        ),
        m.ranks,
        m.cell_zones,
    )
    return result, current


async def impact_out(session: AsyncSession, contour: str, version_id: int) -> dict[str, Any]:
    draft = await _draft(session, contour, version_id)
    m = await load(session, draft)
    result, current = await _impact(session, contour, m)
    active = await _active(session, contour)
    return {
        "version_id": draft.id,
        "active_version_id": active.id if active else None,
        "total": result.total,
        "changed": len(result.rows),
        "zone_changed": result.zone_changed,
        "rows": [
            {
                "risk_id": current[r.risk].risk_id,
                "risk": r.risk,
                "name": current[r.risk].name,
                "old_code": r.old_code,
                "old_score": r.old_score,
                "old_zone": r.old_zone,
                "new_code": r.new_code,
                "new_score": r.new_score,
                "new_zone": r.new_zone,
                "zone_changed": r.zone_changed,
            }
            for r in result.rows
        ],
    }


async def publish(
    session: AsyncSession,
    contour: str,
    version_id: int,
    data: dict[str, Any],
    user: User,
) -> rm.MethodologyVersion:
    draft = await _draft(session, contour, version_id, lock=True)
    lg = _Log(session, contour, user, draft)
    number = data.get("number") or draft.number
    if number != draft.number:
        taken = await session.scalar(
            select(rm.MethodologyVersion.id).where(
                rm.MethodologyVersion.contour == contour, rm.MethodologyVersion.number == number
            )
        )
        if taken is not None:
            raise AppError(409, f"Версия {number} уже есть в контуре", title="Конфликт")
        lg.add(f"{draft.number}:version", "number", draft.number, number)
        draft.number = number
    comment = data["comment"].strip()
    active = await _active(session, contour)
    if active is not None:
        active.status = "archived"
        lg.add(f"{active.number}:version", "status", "published", "archived", comment)
        await session.flush()  # индекс «одна опубликованная»: сначала архив
    draft.status = "published"
    draft.published_at = today_local()
    draft.comment = comment
    draft.protocol_ref = (data.get("protocol_ref") or "").strip() or None
    lg.add(f"{draft.number}:version", "status", "draft", "published", comment)

    m = await load(session, draft)
    result, current = await _impact(session, contour, m)
    zones = {z.code: z.id for z in m.zones}
    justification = RECALC.format(number=draft.number)
    for r in result.rows:
        prev = current[r.risk].assessment
        session.add(
            rm.RiskAssessment(
                contour=contour,
                risk_id=prev.risk_id,
                version_id=draft.id,
                assessed_by=user.id,
                level=prev.level,
                probability_code=prev.probability_code,
                priority_code=r.new_code,
                score=r.new_score,
                zone_id=zones.get(r.new_zone) if r.new_zone else None,
                zone_code=r.new_zone,
                justification=justification,
                channel="recalc",
            )
        )
        lg.add(
            r.risk,
            "recalc",
            f"{r.old_code}/{r.old_score}/{r.old_zone}",
            f"{r.new_code}/{r.new_score}/{r.new_zone}",
            justification,
            entity="risk_assessment",
        )
    # «Принят» без решения комитета, ушедший пересчётом из зелёной зоны, -> «В работе»
    from app.services.risk_actions import refresh_plan_flags  # noqa: PLC0415
    from app.services.risk_common import Journal, revoke_acceptance  # noqa: PLC0415

    await session.flush()
    await revoke_acceptance(
        session,
        contour,
        {current[r.risk].risk_id: r.new_zone for r in result.rows},
        Journal(session, contour, user),
    )
    # требования зон к плану мероприятий — по опубликованной версии (S20, FR-A-04)
    await refresh_plan_flags(session, contour)
    await _commit(session, draft)
    log.info(
        "risk_methodology_published",
        extra={"contour": contour, "version_id": draft.id, "recalc": len(result.rows)},
    )
    return draft


# ---------- дифф ----------


def snapshot(m: Loaded) -> dict[str, dict[str, dict[str, str | None]]]:
    """Версия как «раздел -> запись -> поле -> значение строкой» для диффа."""
    v = m.version
    zones = {z.id: z.code for z in m.zones}

    def row(obj: Any, fields: Iterable[str]) -> dict[str, str | None]:
        return {f: _str(getattr(obj, f)) for f in fields}

    return {
        "passport": {k: {"text": val} for k, val in (v.passport or {}).items()},
        "rating": {"params": row(v, ("rating_base", "rating_divisor"))},
        "object_coefficients": {
            k: {"coefficient": _str(Decimal(c))} for k, c in (v.object_coefficients or {}).items()
        },
        "consequence_types": {t.code: row(t, ("name", "sort", "is_active")) for t in m.types},
        "consequence_levels": {str(lv.level): row(lv, ("name",)) for lv in m.levels},
        "criteria": {f"{c.level}:{c.type_code}": row(c, ("text",)) for c in m.criteria},
        "fin_thresholds": {str(f.level): row(f, ("min_rub", "max_rub", "text")) for f in m.fin},
        "probability": {
            p.code: row(p, ("rank", "definition", "application_rule")) for p in m.probability
        },
        "zones": {z.code: row(z, ZONE_FIELDS) for z in m.zones},
        "zone_map": {c.code: {"zone": zones.get(c.zone_id)} for c in m.cells},
        "grades": {g.code: row(g, GRADE_FIELDS) for g in m.grades},
        "rules": {str(r.sort): row(r, RULE_FIELDS) for r in m.rules},
    }


async def diff(session: AsyncSession, contour: str, a_id: int, b_id: int) -> dict[str, Any]:
    a = await get_version(session, contour, a_id)
    b = await get_version(session, contour, b_id)
    items = diff_versions(snapshot(await load(session, a)), snapshot(await load(session, b)))
    return {
        "a": brief(a, await _login(session, a.author_id)),
        "b": brief(b, await _login(session, b.author_id)),
        "items": [
            {
                "section": i.section,
                "key": i.key,
                "field": i.field,
                "change": i.change,
                "a": i.a,
                "b": i.b,
            }
            for i in items
        ],
    }


# ---------- выгрузка листов 0–2, 5 структуры v3 ----------

SHEET_TITLES = (
    "0. Читать первым",
    "1. Карта определения",
    "2. Приоритет и стратегия",
    "5. Грейды — источники",
)
_BOLD = Font(bold=True)
# первая ячейка строк-шапок (выделяются жирным)
_HEADS = (
    "Раздел",
    "Уровень последствий",
    "Код",
    "Зона",
    "Источник",
    "Последствия ↓ / Вероятность →",
)
_ZONE_FILL = {"green": "C6EFCE", "yellow": "FFEB9C", "orange": "F8CBAD", "red": "FF9999"}


def _sheets(m: Loaded) -> list[list[list[Any]]]:
    """Строки четырёх листов: те же шапки и расположение, что в книге v3."""
    v = m.version
    types = m.types
    criteria = {(c.level, c.type_code): c.text for c in m.criteria}
    probs = [p.code for p in m.probability]
    zones = {z.id: z for z in m.zones}
    cells = {c.code: zones.get(c.zone_id) for c in m.cells}

    s0: list[list[Any]] = [[f"Методология управления рисками, версия {v.number}"]]
    s0.append(["Раздел", "Содержание"])
    s0 += [[k, val] for k, val in (v.passport or {}).items()]

    s1: list[list[Any]] = [
        ["Карта определения риска — уровень последствий и вероятность"],
        ["Уровень последствий — по наибольшему из типов"],
        ["Оценивается по наибольшему последствию"],
        ["Уровень последствий", *(t.name for t in types)],
    ]
    for lv in m.levels:
        s1.append([f"{lv.level}. {lv.name}", *(criteria.get((lv.level, t.code)) for t in types)])
    s1 += [[], ["Шкала вероятности (A → E)"], ["Код", "Определение", "Как применять"]]
    s1 += [[p.code, p.definition, p.application_rule] for p in m.probability]

    s2: list[list[Any]] = [["Матрица приоритета (последствия × вероятность)"], []]
    s2.append(["Последствия ↓ / Вероятность →", *probs])
    for lv in m.levels:
        s2.append([f"{lv.level}. {lv.name}", *(f"{p}{lv.level}" for p in probs)])
    s2 += [[], ["Стратегии по зонам"]]
    s2.append(["Зона", "Стратегия", "Что делает владелец риска", "Периодичность отчёта"])
    s2 += [[z.name, z.strategy, z.owner_actions, z.report_period] for z in m.zones if z.strategy]
    s2 += [[], ["Справочник код → зона"], ["Код", "Зона"]]
    for lv in m.levels:
        for p in probs:
            zone = cells.get(f"{p}{lv.level}")
            s2.append([f"{p}{lv.level}", zone.name if zone else None])

    s5: list[list[Any]] = [["Критерии и нормо-сроки реагирования"]]
    s5.append(
        ["Источник", "Триггер (что произошло)", "Грейд", "Нормо-срок реакции", "Кто реагирует",
         "Действие по регламенту", "Куда фиксируется"]
    )  # fmt: skip
    s5 += [[getattr(r, f) for f in RULE_FIELDS] for r in m.rules]
    return [s0, s1, s2, s5]


def _write(ws: Worksheet, rows: list[list[Any]]) -> None:
    for r, values in enumerate(rows, start=1):
        for c, value in enumerate(values, start=1):
            if value is None:
                continue
            cell = ws.cell(row=r, column=c)
            if isinstance(value, str):
                write_text(cell, value)
            else:
                cell.value = value


def _colorize(ws: Worksheet, m: Loaded) -> None:
    """Ячейки матрицы приоритета (строки 4–8 листа 2) — цветом зоны карты."""
    zones = {z.id: z.code for z in m.zones}
    cells = {c.code: zones.get(c.zone_id) for c in m.cells}
    for row in ws.iter_rows(min_row=4, max_row=3 + len(m.levels), min_col=2):
        for cell in row:
            color = _ZONE_FILL.get(cells.get(str(cell.value or "")) or "")
            if color:
                cell.fill = PatternFill("solid", start_color=color, end_color=color)


async def export_xlsx(session: AsyncSession, contour: str, version_id: int) -> tuple[bytes, str]:
    version = await get_version(session, contour, version_id)
    m = await load(session, version)
    wb = Workbook()
    first = cast(Worksheet, wb.active)
    sheets = [first] + [cast(Worksheet, wb.create_sheet()) for _ in SHEET_TITLES[1:]]
    for ws, title, rows in zip(sheets, SHEET_TITLES, _sheets(m), strict=True):
        ws.title = title
        _write(ws, rows)
        for r, values in enumerate(rows, start=1):
            if len(values) > 1 and values[0] in _HEADS:
                for c in range(1, len(values) + 1):
                    ws.cell(row=r, column=c).font = _BOLD
        ws.column_dimensions["A"].width = 40
        for col in "BCDEFG":
            ws.column_dimensions[col].width = 32
    _colorize(sheets[2], m)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), f"Методология рисков {contour} v{version.number}.xlsx"
