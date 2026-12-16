from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, Numeric, and_, cast, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import CONTOUR_CODES, ensure_calc_available, number_prefix
from app.core.errors import AppError
from app.db.models import CalcVersion, Driver, Position, Request, User
from app.domain.params import Issue, check_rules, validate_params
from app.domain.reference import norm_status
from app.services.org_import import facts_of_import, latest_import_id
from app.services.params import params_schema

MSK = timezone(timedelta(hours=3))
# ключ advisory-блокировки нумерации = база + 10000 * индекс контура + год
# (developer — индекс 0: ключ прежний)
NUMBER_LOCK_BASE = 7_000_000


def issue_dict(issue: Issue) -> dict[str, Any]:
    return {"code": issue.code, "fields": list(issue.fields), "message": issue.message}


def warnings_of(params: dict[str, Any]) -> list[Issue]:
    """Предупреждения по правилам P04+P05 ≤ P03 и P07+P08+P09 = P06: не блокируют сохранение."""
    return check_rules(params, list(params_schema().get("validation", [])))


def check_params(params: dict[str, Any]) -> None:
    issues = validate_params(params, params_schema())
    if issues:
        raise AppError(
            422,
            "Некорректные значения параметров",
            extra={
                "errors": [{"field": i.fields[0], "message": i.message} for i in issues],
            },
        )


async def _next_number(session: AsyncSession, contour: str) -> str:
    """Нумерация в контуре: developer — ЧС-ГГГГ-NNN, mc — УК-ЧС-ГГГГ-NNN. Блокировка
    контура и года держится до конца транзакции; уникальный индекс — страховка."""
    year = datetime.now(MSK).year
    lock = NUMBER_LOCK_BASE + 10_000 * CONTOUR_CODES.index(contour) + year
    await session.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": lock})
    prefix = number_prefix(contour, year)
    last = (
        await session.execute(
            select(func.max(cast(func.substr(Request.number, len(prefix) + 1), Integer))).where(
                Request.contour == contour, Request.number.like(prefix + "%")
            )
        )
    ).scalar_one()
    return f"{prefix}{(last or 0) + 1:03d}"


async def create_request(
    session: AsyncSession, user: User, contour: str, data: dict[str, Any]
) -> Request:
    ensure_calc_available(contour)
    check_params(data["params"])
    req = Request(
        **data, contour=contour, created_by=user.id, number=await _next_number(session, contour)
    )
    session.add(req)
    await session.commit()
    return req


async def get_request(session: AsyncSession, contour: str, request_id: int) -> Request:
    req = await session.get(Request, request_id)
    if req is None or req.contour != contour:
        raise AppError(404, "Запрос не найден")
    return req


async def update_request(
    session: AsyncSession, contour: str, request_id: int, data: dict[str, Any]
) -> Request:
    ensure_calc_available(contour)
    check_params(data["params"])
    req = await get_request(session, contour, request_id)
    for name, value in data.items():
        setattr(req, name, value)
    await session.commit()
    await session.refresh(req)  # updated_at выставляет БД
    return req


async def copy_request(session: AsyncSession, user: User, contour: str, request_id: int) -> Request:
    ensure_calc_available(contour)
    src = await get_request(session, contour, request_id)
    new = Request(
        contour=contour,
        number=await _next_number(session, contour),
        request_date=date.today(),
        initiator=src.initiator,
        basis=src.basis,
        object_name=src.object_name,
        object_type=src.object_type,
        params=dict(src.params),
        milestones=dict(src.milestones),
        special_conditions=src.special_conditions,
        copied_from_id=src.id,
        created_by=user.id,
    )
    session.add(new)
    await session.commit()
    return new


async def login_of(session: AsyncSession, user_id: Any) -> str | None:
    if user_id is None:
        return None
    return (
        await session.execute(select(User.login).where(User.id == user_id))
    ).scalar_one_or_none()


async def request_out(session: AsyncSession, req: Request) -> dict[str, Any]:
    return {
        "id": req.id,
        "number": req.number,
        "request_date": req.request_date,
        "initiator": req.initiator,
        "basis": req.basis,
        "object_name": req.object_name,
        "object_type": req.object_type,
        "params": req.params,
        "milestones": req.milestones,
        "special_conditions": req.special_conditions,
        "copied_from_id": req.copied_from_id,
        "created_by": await login_of(session, req.created_by),
        "created_at": req.created_at,
        "updated_at": req.updated_at,
        "warnings": [issue_dict(w) for w in warnings_of(req.params)],
    }


@dataclass(frozen=True)
class RegistryFilter:
    date_from: date | None = None
    date_to: date | None = None
    object: str | None = None
    initiator: str | None = None
    q: str | None = None


def _contains(column: Any, text_: str) -> Any:
    escaped = text_.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return column.ilike(f"%{escaped}%", escape="\\")


def _registry_where(contour: str, f: RegistryFilter) -> list[Any]:
    cond: list[Any] = [Request.contour == contour]
    if f.date_from:
        cond.append(Request.request_date >= f.date_from)
    if f.date_to:
        cond.append(Request.request_date <= f.date_to)
    if f.object and f.object.strip():
        cond.append(_contains(Request.object_name, f.object.strip()))
    if f.initiator and f.initiator.strip():
        cond.append(_contains(Request.initiator, f.initiator.strip()))
    if f.q and f.q.strip():
        term = f.q.strip()
        cond.append(
            or_(
                _contains(Request.number, term),
                _contains(Request.object_name, term),
                _contains(Request.initiator, term),
                _contains(func.coalesce(Request.basis, ""), term),
            )
        )
    return cond


def _dec_or_none(value: Any) -> Decimal | None:
    return None if value is None else Decimal(str(value))


async def list_requests(
    session: AsyncSession, contour: str, f: RegistryFilter, limit: int = 50, offset: int = 0
) -> dict[str, Any]:
    """Страница реестра контура: два запроса (количество и страница с итогами последней
    версии)."""
    where = _registry_where(contour, f)
    total = (
        await session.execute(select(func.count()).select_from(Request).where(*where))
    ).scalar_one()
    latest = (
        select(
            CalcVersion.request_id,
            func.max(CalcVersion.version_no).label("vn"),
            func.count().label("cnt"),
        )
        .where(CalcVersion.contour == contour)
        .group_by(CalcVersion.request_id)
        .subquery()
    )
    rows = await session.execute(
        select(
            Request.id,
            Request.number,
            Request.request_date,
            Request.object_name,
            Request.initiator,
            latest.c.cnt,
            CalcVersion.id.label("version_id"),
            CalcVersion.version_no,
            CalcVersion.totals["total"].label("total"),
        )
        .outerjoin(latest, latest.c.request_id == Request.id)
        .outerjoin(
            CalcVersion,
            and_(CalcVersion.request_id == Request.id, CalcVersion.version_no == latest.c.vn),
        )
        .where(*where)
        .order_by(Request.request_date.desc(), Request.id.desc())
        .limit(limit)
        .offset(offset)
    )
    items: list[dict[str, Any]] = []
    for r in rows.all():
        t = r.total
        items.append(
            {
                "id": r.id,
                "number": r.number,
                "request_date": r.request_date,
                "object_name": r.object_name,
                "initiator": r.initiator,
                "versions_count": r.cnt or 0,
                "latest_version_id": r.version_id,
                "version_no": r.version_no,
                "fact_total": t["fact"] if t else None,
                "units_s0": t["units_s0"] if t else None,
                "units_s1": t["units_s1"] if t else None,
                "delta_units": t["delta_units"] if t else None,
                "fte_s0": _dec_or_none(t["fte_s0"]) if t else None,
                "fte_s1": _dec_or_none(t["fte_s1"]) if t else None,
                "delta_fte": _dec_or_none(t["delta_fte"]) if t else None,
            }
        )
    return {"items": items, "total": total}


async def request_stats(session: AsyncSession, contour: str, year: int | None) -> dict[str, Any]:
    year = year or datetime.now(MSK).year
    in_year = and_(
        Request.contour == contour,
        Request.request_date >= date(year, 1, 1),
        Request.request_date <= date(year, 12, 31),
    )
    latest = (
        select(CalcVersion.request_id, func.max(CalcVersion.version_no).label("vn"))
        .where(CalcVersion.contour == contour)
        .group_by(CalcVersion.request_id)
        .subquery()
    )
    total = CalcVersion.totals["total"]
    count, delta_units, delta_fte = (
        await session.execute(
            select(
                func.count(Request.id),
                func.coalesce(func.sum(cast(total["delta_units"].astext, Integer)), 0),
                func.coalesce(func.sum(cast(total["delta_fte"].astext, Numeric)), 0),
            )
            .select_from(Request)
            .outerjoin(latest, latest.c.request_id == Request.id)
            .outerjoin(
                CalcVersion,
                and_(CalcVersion.request_id == Request.id, CalcVersion.version_no == latest.c.vn),
            )
            .where(in_year)
        )
    ).one()
    facts = await facts_of_import(session, await latest_import_id(session, contour))
    bases = dict(
        (
            await session.execute(
                select(Driver.code, Driver.base_value).where(Driver.contour == contour)
            )
        ).all()
    )
    positions = await session.execute(
        select(Position.key, Position.calc_type, Position.norm_input, Position.driver_code).where(
            Position.contour == contour, Position.is_active.is_(True)
        )
    )
    undefined = sum(
        1
        for key, calc_type, norm_input, driver_code in positions.all()
        if norm_status(
            calc_type,
            norm_input,
            bases.get(driver_code) if driver_code else None,
            facts.get(key, 0),
        )
        == "undefined"
    )
    return {
        "year": year,
        "requests_in_year": count,
        "total_delta_units": int(delta_units),
        "total_delta_fte": Decimal(delta_fte),
        "positions_undefined_norm": undefined,
    }
