"""Справочники увязки модуля рисков (спринт 19): ВНД (код, статус, процесс), юрлица
и объекты (адрес, тип фонда, площадь МОП). Только контур модуля (mc), фильтр по контуру
во всех запросах (ADR-08). Изменения — в change_log (entity risk_reference, ключ
«vnd:id» / «legal_entity:id» / «object:id»).

ПДн: «ответственный» ВНД из книги может содержать ФИО — выводится без скобок и
с маскированием; на вводе ФИО (ответственный ВНД, наименования юрлиц и объектов) не
принимаются (422). Создание и переименование юрлица досопоставляет записи комитета
без юрлица по тексту «Объект (юрлицо)»."""

import uuid
from collections import defaultdict
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.models import Process, User
from app.domain.risk import code_number, contains_person_name, public_text
from app.services import risk_linking
from app.services.process_import import normalize_number
from app.services.risk_common import Journal, get_in

ENTITY = "risk_reference"
VND_NOT_FOUND = "ВНД не найден"
ENTITY_NOT_FOUND = "Юрлицо не найдено"
OBJECT_NOT_FOUND = "Объект не найден"
NAMES_FORBIDDEN = "Укажите должность или подразделение, без ФИО"


def _clean(data: dict[str, Any]) -> dict[str, Any]:
    return {k: (v.strip() or None) if isinstance(v, str) else v for k, v in data.items()}


def _no_names(*texts: str | None) -> None:
    for text in texts:
        if contains_person_name(text):
            raise AppError(422, NAMES_FORBIDDEN)


def _named(values: dict[str, Any], *, create: bool) -> dict[str, Any]:
    """Наименование юрлица/объекта: обязательно (пробелы — 422), без ФИО."""
    if (create or "name" in values) and not values.get("name"):
        raise AppError(422, "Поле «name» обязательно")
    _no_names(values.get("name"))
    return values


def _apply(
    jr: Journal, key: str, obj: Any, values: dict[str, Any], required: tuple[str, ...] = ()
) -> list[str]:
    for fld in required:
        if fld in values and values[fld] is None:
            raise AppError(422, f"Поле «{fld}» обязательно")
    return jr.apply(ENTITY, key, obj, values)


# ---------- ВНД ----------


async def _process_names(session: AsyncSession, contour: str) -> dict[str, str]:
    rows = await session.execute(
        select(Process.number, Process.name).where(Process.contour == contour)
    )
    return {n: name for n, name in rows.all()}


async def _vnd_risks(session: AsyncSession, contour: str) -> dict[int, list[str]]:
    rows = await session.execute(
        select(rm.RiskVnd.vnd_id, rm.Risk.code)
        .join(rm.Risk, rm.Risk.id == rm.RiskVnd.risk_id)
        .where(rm.RiskVnd.contour == contour, rm.Risk.deleted_at.is_(None))
    )
    out: dict[int, list[str]] = defaultdict(list)
    for vid, code in rows.all():
        out[vid].append(code)
    for codes in out.values():
        codes.sort(key=code_number)
    return out


def _vnd_out(v: rm.Vnd, procs: dict[str, str], risks: dict[int, list[str]]) -> dict[str, Any]:
    number = v.process_number
    return {
        "id": v.id,
        "source_key": v.source_key,
        "code": v.code,
        "name": v.name,
        "status": v.status,
        "process_number": number,
        "process_name": procs.get(number) if number else None,
        "process_status": None if not number else ("linked" if number in procs else "gap"),
        "plan_no": v.plan_no,
        "purpose": v.purpose,
        "responsible_text": public_text(v.responsible_text),
        "priority": v.priority,
        "risk_codes": risks.get(v.id, []),
        "created_at": v.created_at,
        "updated_at": v.updated_at,
    }


async def list_vnd(
    session: AsyncSession,
    contour: str,
    status: str | None,
    process_number: str | None,
    q: str | None,
) -> list[dict[str, Any]]:
    stmt = select(rm.Vnd).where(rm.Vnd.contour == contour)
    if status:
        stmt = stmt.where(rm.Vnd.status == status)
    if process_number:
        stmt = stmt.where(rm.Vnd.process_number == normalize_number(process_number))
    rows = list((await session.execute(stmt)).scalars())
    if q and q.strip():
        needle = q.strip().lower()
        rows = [v for v in rows if needle in f"{v.code or ''} {v.name} {v.purpose or ''}".lower()]
    rows.sort(key=lambda v: (v.code is None, v.code or "", v.plan_no or 0, v.id))
    procs = await _process_names(session, contour)
    risks = await _vnd_risks(session, contour)
    return [_vnd_out(v, procs, risks) for v in rows]


async def _vnd(session: AsyncSession, contour: str, vnd_id: int) -> rm.Vnd:
    v = await get_in(session, rm.Vnd, contour, vnd_id)
    if v is None:
        raise AppError(404, VND_NOT_FOUND)
    return v


async def _vnd_one(session: AsyncSession, contour: str, v: rm.Vnd) -> dict[str, Any]:
    await session.refresh(v)
    procs = await _process_names(session, contour)
    return _vnd_out(v, procs, await _vnd_risks(session, contour))


async def _code_taken(
    session: AsyncSession, contour: str, code: str, own_id: int | None = None
) -> None:
    stmt = select(rm.Vnd.id).where(
        rm.Vnd.contour == contour,
        (func.lower(rm.Vnd.code) == code.lower()) | (func.lower(rm.Vnd.source_key) == code.lower()),
    )
    if own_id is not None:
        stmt = stmt.where(rm.Vnd.id != own_id)
    if await session.scalar(stmt.limit(1)) is not None:
        raise AppError(409, f"ВНД с кодом {code} уже есть в контуре")


def _vnd_values(data: dict[str, Any]) -> dict[str, Any]:
    values = _clean(data)
    _no_names(values.get("responsible_text"))
    if values.get("process_number"):
        values["process_number"] = normalize_number(values["process_number"]) or None
    return values


async def create_vnd(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Новый ВНД; без кода — ключ «manual:…» (код можно задать позже)."""
    values = _vnd_values(data)
    if values.get("code"):
        await _code_taken(session, contour, values["code"])
    key = values.get("code") or f"manual:{uuid.uuid4().hex[:12]}"
    v = rm.Vnd(contour=contour, source_key=key, **values)
    session.add(v)
    await session.flush()
    Journal(session, contour, user).add(ENTITY, f"vnd:{v.id}", "created", None,
                                        v.code or v.name)  # fmt: skip
    await session.commit()
    return await _vnd_one(session, contour, v)


async def patch_vnd(
    session: AsyncSession, contour: str, vnd_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    v = await _vnd(session, contour, vnd_id)
    values = _vnd_values(data)
    if values.get("code") and values["code"] != v.code:
        await _code_taken(session, contour, values["code"], v.id)
    changed = _apply(Journal(session, contour, user), f"vnd:{v.id}", v, values, ("name", "status"))
    if changed:
        v.updated_at = cast(Any, func.now())
    await session.commit()
    return await _vnd_one(session, contour, v)


async def delete_vnd(session: AsyncSession, contour: str, vnd_id: int, user: User) -> None:
    """Удаление — только неиспользуемого ВНД (иначе 409 со списком рисков и мероприятий);
    используемый ВНД переводится в статус «archived»."""
    v = await _vnd(session, contour, vnd_id)
    risks = (await _vnd_risks(session, contour)).get(v.id, [])
    actions = sorted(
        (
            await session.execute(
                select(rm.Action.code).where(rm.Action.contour == contour, rm.Action.vnd_id == v.id)
            )
        ).scalars()
    )
    if risks or actions:
        raise AppError(
            409,
            "ВНД используется: " + ", ".join(risks + actions) + " — переведите в архив",
            extra={"used_by": risks + actions},
        )
    Journal(session, contour, user).add(ENTITY, f"vnd:{v.id}", "deleted", v.code or v.name, None)
    await session.delete(v)
    await session.commit()


# ---------- юрлица ----------


def entity_out(e: rm.LegalEntity, objects: int = 0) -> dict[str, Any]:
    return {
        "id": e.id,
        "name": e.name,
        "sort": e.sort,
        "coefficient": e.coefficient,
        "is_active": e.is_active,
        "objects": objects,
    }


async def _entity(session: AsyncSession, contour: str, entity_id: int) -> rm.LegalEntity:
    e = await get_in(session, rm.LegalEntity, contour, entity_id)
    if e is None:
        raise AppError(404, ENTITY_NOT_FOUND)
    return e


async def _entity_name_taken(
    session: AsyncSession, contour: str, name: str, own_id: int | None = None
) -> None:
    stmt = select(rm.LegalEntity.id).where(
        rm.LegalEntity.contour == contour, func.lower(rm.LegalEntity.name) == name.lower()
    )
    if own_id is not None:
        stmt = stmt.where(rm.LegalEntity.id != own_id)
    if await session.scalar(stmt.limit(1)) is not None:
        raise AppError(409, "Юрлицо с таким наименованием уже есть")


async def _object_counts(session: AsyncSession, contour: str) -> dict[int, int]:
    rows = await session.execute(
        select(rm.RiskObject.legal_entity_id, func.count())
        .where(rm.RiskObject.contour == contour, rm.RiskObject.legal_entity_id.is_not(None))
        .group_by(rm.RiskObject.legal_entity_id)
    )
    return {eid: n for eid, n in rows.all() if eid is not None}


async def _entity_one(session: AsyncSession, contour: str, e: rm.LegalEntity) -> dict[str, Any]:
    await session.refresh(e)
    return entity_out(e, (await _object_counts(session, contour)).get(e.id, 0))


async def create_entity(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    values = _named(_clean(data), create=True)
    await _entity_name_taken(session, contour, values["name"])
    if values.get("sort") is None:
        top = await session.scalar(
            select(func.max(rm.LegalEntity.sort)).where(rm.LegalEntity.contour == contour)
        )
        values["sort"] = (top or 0) + 1
    e = rm.LegalEntity(contour=contour, **{k: v for k, v in values.items() if v is not None})
    session.add(e)
    await session.flush()
    jr = Journal(session, contour, user)
    jr.add(ENTITY, f"legal_entity:{e.id}", "created", None, e.name)
    await risk_linking.link_committee_entities(session, contour, jr, f"юрлицо «{e.name}»")
    await session.commit()
    return await _entity_one(session, contour, e)


async def patch_entity(
    session: AsyncSession, contour: str, entity_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    e = await _entity(session, contour, entity_id)
    values = _named(_clean(data), create=False)
    if values.get("name") and values["name"] != e.name:
        await _entity_name_taken(session, contour, values["name"], e.id)
    jr = Journal(session, contour, user)
    changed = _apply(jr, f"legal_entity:{e.id}", e, values, ("name", "sort", "is_active"))
    if "name" in changed:
        await session.flush()
        await risk_linking.link_committee_entities(session, contour, jr, f"юрлицо «{e.name}»")
    await session.commit()
    return await _entity_one(session, contour, e)


async def delete_entity(session: AsyncSession, contour: str, entity_id: int, user: User) -> None:
    """Удаление — только неиспользуемого юрлица: применимость рисков, записи комитета,
    объекты — 409 со списком (используемое архивируется: is_active=false)."""
    e = await _entity(session, contour, entity_id)
    risks = sorted(
        (
            await session.execute(
                select(rm.Risk.code)
                .join(rm.RiskLegalEntity, rm.RiskLegalEntity.risk_id == rm.Risk.id)
                .where(
                    rm.RiskLegalEntity.contour == contour,
                    rm.RiskLegalEntity.legal_entity_id == e.id,
                )
            )
        ).scalars(),
        key=code_number,
    )
    records = sorted(
        (
            await session.execute(
                select(rm.CommitteeRecord.code).where(
                    rm.CommitteeRecord.contour == contour,
                    rm.CommitteeRecord.legal_entity_id == e.id,
                )
            )
        ).scalars()
    )
    objects = (await _object_counts(session, contour)).get(e.id, 0)
    used = risks + records + ([f"объектов: {objects}"] if objects else [])
    if used:
        raise AppError(
            409,
            "Юрлицо используется: " + ", ".join(used) + " — переведите в архив",
            extra={"used_by": used},
        )
    Journal(session, contour, user).add(ENTITY, f"legal_entity:{e.id}", "deleted", e.name, None)
    await session.delete(e)
    await session.commit()


# ---------- объекты ----------


def object_out(o: rm.RiskObject, entities: dict[int, str]) -> dict[str, Any]:
    return {
        "id": o.id,
        "name": o.name,
        "legal_entity_id": o.legal_entity_id,
        "legal_entity_name": entities.get(o.legal_entity_id or 0),
        "address": o.address,
        "fund_type": o.fund_type,
        "mop_area": o.mop_area,
        "sort": o.sort,
        "is_active": o.is_active,
        "created_at": o.created_at,
        "updated_at": o.updated_at,
    }


async def _entity_names(session: AsyncSession, contour: str) -> dict[int, str]:
    rows = await session.execute(
        select(rm.LegalEntity.id, rm.LegalEntity.name).where(rm.LegalEntity.contour == contour)
    )
    return {i: n for i, n in rows.all()}


async def list_objects(
    session: AsyncSession, contour: str, legal_entity_id: int | None
) -> list[dict[str, Any]]:
    stmt = select(rm.RiskObject).where(rm.RiskObject.contour == contour)
    if legal_entity_id is not None:
        stmt = stmt.where(rm.RiskObject.legal_entity_id == legal_entity_id)
    rows = (await session.execute(stmt.order_by(rm.RiskObject.sort, rm.RiskObject.name))).scalars()
    entities = await _entity_names(session, contour)
    return [object_out(o, entities) for o in rows]


async def _object(session: AsyncSession, contour: str, object_id: int) -> rm.RiskObject:
    o = await get_in(session, rm.RiskObject, contour, object_id)
    if o is None:
        raise AppError(404, OBJECT_NOT_FOUND)
    return o


async def _object_values(
    session: AsyncSession, contour: str, data: dict[str, Any]
) -> dict[str, Any]:
    values = _clean(data)
    if values.get("legal_entity_id") is not None:
        await _entity(session, contour, values["legal_entity_id"])
    if isinstance(values.get("mop_area"), Decimal) and values["mop_area"] < 0:
        raise AppError(422, "Площадь МОП не может быть отрицательной")
    return values


async def _object_name_taken(
    session: AsyncSession, contour: str, name: str, own_id: int | None = None
) -> None:
    stmt = select(rm.RiskObject.id).where(
        rm.RiskObject.contour == contour, func.lower(rm.RiskObject.name) == name.lower()
    )
    if own_id is not None:
        stmt = stmt.where(rm.RiskObject.id != own_id)
    if await session.scalar(stmt.limit(1)) is not None:
        raise AppError(409, "Объект с таким наименованием уже есть")


async def _object_one(session: AsyncSession, contour: str, o: rm.RiskObject) -> dict[str, Any]:
    await session.refresh(o)
    return object_out(o, await _entity_names(session, contour))


async def create_object(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    values = _named(await _object_values(session, contour, data), create=True)
    await _object_name_taken(session, contour, values["name"])
    o = rm.RiskObject(contour=contour, **{k: v for k, v in values.items() if v is not None})
    session.add(o)
    await session.flush()
    Journal(session, contour, user).add(ENTITY, f"object:{o.id}", "created", None, o.name)
    await session.commit()
    return await _object_one(session, contour, o)


async def patch_object(
    session: AsyncSession, contour: str, object_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    o = await _object(session, contour, object_id)
    values = _named(await _object_values(session, contour, data), create=False)
    if values.get("name") and values["name"] != o.name:
        await _object_name_taken(session, contour, values["name"], o.id)
    changed = _apply(Journal(session, contour, user), f"object:{o.id}", o, values,
                     ("name", "sort", "is_active"))  # fmt: skip
    if changed:
        o.updated_at = cast(Any, func.now())
    await session.commit()
    return await _object_one(session, contour, o)


async def delete_object(session: AsyncSession, contour: str, object_id: int, user: User) -> None:
    o = await _object(session, contour, object_id)
    Journal(session, contour, user).add(ENTITY, f"object:{o.id}", "deleted", o.name, None)
    await session.delete(o)
    await session.commit()
