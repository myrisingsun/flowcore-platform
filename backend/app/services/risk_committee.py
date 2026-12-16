"""Снимки матрицы и комитет по рискам (спринт 17, FR-R-09, FR-R-10).

Снимок — неизменяемая копия рисков (без удалённых), их текущих и целевых оценок и версии
методологии на дату (payload JSONB; UPDATE/DELETE запрещены триггером snapshots_immutable).
Заседание: дата, номер протокола, участники (должности и органы — без ФИО); при создании
заседания делается снимок. Записи K-NNN — риск, событие, юрлицо, статус, план, срок,
результат за месяц, эскалация; приоритет и зона фиксируются по текущей оценке риска.
Записи удаляются мягко (deleted_at), код K-NNN не переиспользуется. Правки — в change_log
(entity risk_snapshot / risk_committee; ключ записи — «K-NNN#id»)."""

from collections import Counter
from datetime import date
from typing import Any, cast

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import User
from app.domain.risk import (
    ZONE_ORDER,
    code_number,
    mask_person_names,
    next_code,
    normalize_code,
    strip_notes,
)
from app.services.risk_common import (
    Journal,
    active_methodology,
    code_lock,
    current_assessments,
    get_in,
    logins,
    record_code,
    record_key,
    refresh_flags,
    risk_by_code,
    risk_code,
)
from app.services.risk_matrix import _refs, _row

log = get_logger(__name__)

SNAPSHOT_NOT_FOUND = "Снимок не найден"
MEETING_NOT_FOUND = "Заседание комитета не найдено"
RECORD_NOT_FOUND = "Запись комитета не найдена"
RECORD_PREFIX, RECORD_WIDTH = "K-", 3
# поле записи -> поле пометки качества (как в импорте книги v3)
RECORD_FLAGS = {
    "registered_text": "registered",
    "event": "event",
    "legal_entity_text": "legal_entity",
    "owner_text": "owner",
    "status": "status",
    "plan_text": "plan",
    "due_text": "due",
    "monthly_result": "monthly_result",
    "escalation": "escalation",
}
RECORD_FIELDS = (
    "registered_on",
    "event",
    "legal_entity_id",
    "owner_text",
    "status",
    "plan_text",
    "due_text",
    "monthly_result",
    "escalation",
)


# ---------- снимки ----------


def _snapshot_item(row: dict[str, Any], entity_names: dict[int, str]) -> dict[str, Any]:
    cur = row["current"] or {}
    target = row["target"]
    return {
        "code": row["code"],
        "name": row["name"],
        "source": (row["source"] or {}).get("name"),
        "category": (row["category"] or {}).get("name"),
        "status": (row["status"] or {}).get("name"),
        "origin": (row["origin"] or {}).get("name"),
        "owner_text": _clean_person(row["owner_text"]),
        "owner_position_key": row["owner_position_key"],
        # назначение на дату снимка (S19): признак «назначен», без сотрудника
        "owner_vacant": row["owner_vacant"] if row["owner_position_key"] else None,
        "control_text": _clean_person(row["control_text"]),
        "control_position_keys": row["control_position_keys"],
        "process_numbers": row["process_numbers"],
        "consequence_codes": row["consequence_codes"],
        "legal_entities": [entity_names.get(i, str(i)) for i in row["legal_entity_ids"]],
        "level": cur.get("level"),
        "probability_code": cur.get("probability_code"),
        "priority_code": cur.get("priority_code"),
        "score": cur.get("score"),
        "zone_code": cur.get("zone_code"),
        "assessed_at": cur["assessed_at"].isoformat() if cur.get("assessed_at") else None,
        "assessment_version": cur.get("version_number"),
        "target_level": target["level"],
        "target_probability_code": target["probability_code"],
        "target_due": target["due"].isoformat() if target["due"] else None,
    }


async def _payload(session: AsyncSession, contour: str) -> tuple[int, dict[str, Any]]:
    method = await active_methodology(session, contour)
    risks = (
        await session.execute(
            select(rm.Risk).where(rm.Risk.contour == contour, rm.Risk.deleted_at.is_(None))
        )
    ).scalars()
    refs = await _refs(session, contour)
    names = dict(
        (
            await session.execute(
                select(rm.LegalEntity.id, rm.LegalEntity.name).where(
                    rm.LegalEntity.contour == contour
                )
            )
        ).all()
    )
    rows = sorted((_row(r, refs) for r in risks), key=lambda r: code_number(r["code"]))
    items = [_snapshot_item(r, names) for r in rows]
    return method.version.id, {
        "version": {"id": method.version.id, "number": method.version.number},
        "risks": items,
    }


async def make_snapshot(
    session: AsyncSession, contour: str, snapshot_date: date, kind: str, user: User
) -> rm.Snapshot:
    """Снимок в текущей транзакции (коммит — у вызывающего)."""
    version_id, payload = await _payload(session, contour)
    snap = rm.Snapshot(
        contour=contour,
        snapshot_date=snapshot_date,
        kind=kind,
        version_id=version_id,
        payload=payload,
        created_by=user.id,
    )
    session.add(snap)
    await session.flush()
    Journal(session, contour, user).add(
        "risk_snapshot", str(snap.id), "created", None,
        f"{snapshot_date.isoformat()} {kind}: рисков {len(payload['risks'])}",
    )  # fmt: skip
    return snap


def _zones(items: list[dict[str, Any]]) -> dict[str, int]:
    counts = Counter(i.get("zone_code") for i in items)
    out = {z: counts.get(z, 0) for z in ZONE_ORDER}
    out["none"] = len(items) - sum(out.values())
    return out


async def _snapshot_meetings(session: AsyncSession, contour: str) -> dict[int, int]:
    rows = await session.execute(
        select(rm.CommitteeMeeting.snapshot_id, rm.CommitteeMeeting.id).where(
            rm.CommitteeMeeting.contour == contour, rm.CommitteeMeeting.snapshot_id.is_not(None)
        )
    )
    return {sid: mid for sid, mid in rows.all() if sid is not None}


def _snapshot_brief(
    s: rm.Snapshot, who: dict[Any, str], meetings: dict[int, int]
) -> dict[str, Any]:
    items = s.payload.get("risks", [])
    return {
        "id": s.id,
        "snapshot_date": s.snapshot_date,
        "kind": s.kind,
        "version_id": s.version_id,
        "version_number": (s.payload.get("version") or {}).get("number"),
        "created_at": s.created_at,
        "created_by": who.get(s.created_by) if s.created_by else None,
        "meeting_id": meetings.get(s.id),
        "risks": len(items),
        "zones": _zones(items),
    }


async def create_snapshot(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """Ручной снимок (вид manual) на сегодня или прошедшую дату; снимок вида committee
    создаётся только с заседанием."""
    today = today_local()
    snapshot_date = data.get("snapshot_date") or today
    if snapshot_date > today:
        raise AppError(422, "Дата снимка не может быть позже сегодняшней")
    snap = await make_snapshot(session, contour, snapshot_date, "manual", user)
    await session.commit()
    log.info("risk_snapshot", extra={"contour": contour, "snapshot_id": snap.id})
    return await get_snapshot(session, contour, snap.id)


async def list_snapshots(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    rows = list(
        (
            await session.execute(
                select(rm.Snapshot)
                .where(rm.Snapshot.contour == contour)
                .order_by(rm.Snapshot.snapshot_date.desc(), rm.Snapshot.id.desc())
            )
        ).scalars()
    )
    who = await logins(session, (s.created_by for s in rows))
    meetings = await _snapshot_meetings(session, contour)
    return [_snapshot_brief(s, who, meetings) for s in rows]


async def _snapshot(session: AsyncSession, contour: str, snapshot_id: int) -> rm.Snapshot:
    snap = await session.scalar(
        select(rm.Snapshot).where(rm.Snapshot.contour == contour, rm.Snapshot.id == snapshot_id)
    )
    if snap is None:
        raise AppError(404, SNAPSHOT_NOT_FOUND)
    return snap


async def get_snapshot(session: AsyncSession, contour: str, snapshot_id: int) -> dict[str, Any]:
    snap = await _snapshot(session, contour, snapshot_id)
    who = await logins(session, [snap.created_by])
    out = _snapshot_brief(snap, who, await _snapshot_meetings(session, contour))
    out["items"] = snap.payload.get("risks", [])
    return out


# ---------- заседания ----------


async def _meeting(session: AsyncSession, contour: str, meeting_id: int) -> rm.CommitteeMeeting:
    m = await session.scalar(
        select(rm.CommitteeMeeting).where(
            rm.CommitteeMeeting.contour == contour, rm.CommitteeMeeting.id == meeting_id
        )
    )
    if m is None:
        raise AppError(404, MEETING_NOT_FOUND)
    return m


async def _meeting_out(
    session: AsyncSession, contour: str, meetings: list[rm.CommitteeMeeting]
) -> list[dict[str, Any]]:
    ids = [m.id for m in meetings]
    counts = dict(
        (
            await session.execute(
                select(rm.CommitteeRecord.meeting_id, func.count())
                .where(
                    rm.CommitteeRecord.contour == contour,
                    rm.CommitteeRecord.meeting_id.in_(ids),
                    rm.CommitteeRecord.deleted_at.is_(None),
                )
                .group_by(rm.CommitteeRecord.meeting_id)
            )
        ).all()
    )
    snap_ids = [m.snapshot_id for m in meetings if m.snapshot_id]
    dates = dict(
        (
            await session.execute(
                select(rm.Snapshot.id, rm.Snapshot.snapshot_date).where(
                    rm.Snapshot.contour == contour, rm.Snapshot.id.in_(snap_ids)
                )
            )
        ).all()
    )
    return [
        {
            "id": m.id,
            "meeting_date": m.meeting_date,
            "protocol_ref": m.protocol_ref,
            "participants": m.participants,
            "origin": m.origin,
            "snapshot_id": m.snapshot_id,
            "snapshot_date": dates.get(m.snapshot_id) if m.snapshot_id else None,
            "records": counts.get(m.id, 0),
            "created_at": m.created_at,
        }
        for m in meetings
    ]


async def list_meetings(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    rows = list(
        (
            await session.execute(
                select(rm.CommitteeMeeting)
                .where(rm.CommitteeMeeting.contour == contour)
                .order_by(
                    rm.CommitteeMeeting.meeting_date.desc().nulls_last(),
                    rm.CommitteeMeeting.id.desc(),
                )
            )
        ).scalars()
    )
    return await _meeting_out(session, contour, rows)


async def get_meeting(session: AsyncSession, contour: str, meeting_id: int) -> dict[str, Any]:
    m = await _meeting(session, contour, meeting_id)
    out = (await _meeting_out(session, contour, [m]))[0]
    out["items"] = await list_records(session, contour, meeting_id=m.id)
    return out


def _clean(data: dict[str, Any]) -> dict[str, Any]:
    return {k: (v.strip() or None) if isinstance(v, str) else v for k, v in data.items()}


def _mask_participants(values: dict[str, Any]) -> dict[str, Any]:
    """Участники — должности и органы: ФИО вида «Фамилия И.О.» не сохраняются."""
    if values.get("participants"):
        values["participants"] = mask_person_names(values["participants"])
    return values


def _clean_person(text: str | None) -> str | None:
    return mask_person_names(strip_notes(text)) or None


async def create_meeting(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    values = _mask_participants(_clean(data))
    m = rm.CommitteeMeeting(contour=contour, origin="manual", **values)
    session.add(m)
    await session.flush()
    snap = await make_snapshot(session, contour, values["meeting_date"], "committee", user)
    m.snapshot_id = snap.id
    Journal(session, contour, user).add(
        "risk_committee", f"meeting:{m.id}", "created", None,
        f"{values['meeting_date'].isoformat()} {values.get('protocol_ref') or ''}".strip(),
    )  # fmt: skip
    await session.commit()
    log.info("risk_meeting", extra={"contour": contour, "meeting_id": m.id, "snapshot_id": snap.id})
    return await get_meeting(session, contour, m.id)


async def patch_meeting(
    session: AsyncSession, contour: str, meeting_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    m = await _meeting(session, contour, meeting_id)
    values = _mask_participants(_clean(data))
    if "meeting_date" in values and values["meeting_date"] is None:
        raise AppError(422, "Дата заседания обязательна")
    Journal(session, contour, user).apply("risk_committee", f"meeting:{m.id}", m, values)
    await session.commit()
    return await get_meeting(session, contour, m.id)


async def delete_meeting(session: AsyncSession, contour: str, meeting_id: int, user: User) -> None:
    """Удаление заседания без записей; снимок заседания остаётся (неизменяем)."""
    m = await _meeting(session, contour, meeting_id)
    n = await session.scalar(
        select(func.count())
        .select_from(rm.CommitteeRecord)
        .where(rm.CommitteeRecord.contour == contour, rm.CommitteeRecord.meeting_id == m.id)
    )
    if n:  # и удалённые записи: история записи ссылается на заседание
        raise AppError(409, f"У заседания есть записи комитета ({n}, с удалёнными)",
                       title="Конфликт")  # fmt: skip
    used = await session.scalar(
        select(rm.Risk.code).where(rm.Risk.contour == contour, rm.Risk.accepted_meeting_id == m.id)
    )
    if used:
        raise AppError(409, f"Заседание — решение комитета по риску {used}", title="Конфликт")
    Journal(session, contour, user).add(
        "risk_committee", f"meeting:{m.id}", "deleted", m.meeting_date, None
    )
    await session.execute(
        delete(rm.CommitteeMeeting).where(
            rm.CommitteeMeeting.contour == contour, rm.CommitteeMeeting.id == m.id
        )
    )
    await session.commit()


# ---------- записи K-NNN ----------


def _snap_value(snap: rm.Snapshot | None, risk_code: str | None, key: str) -> Any:
    if snap is None or risk_code is None:
        return None
    item = next((i for i in snap.payload.get("risks", []) if i.get("code") == risk_code), None)
    return item.get(key) if item else None


async def list_records(
    session: AsyncSession,
    contour: str,
    *,
    meeting_id: int | None = None,
    risk_code: str | None = None,
    record_id: int | None = None,
) -> list[dict[str, Any]]:
    r = rm.CommitteeRecord
    stmt = (
        select(r, rm.Risk.code, rm.Risk.name, rm.CommitteeMeeting, rm.LegalEntity.name)
        .join(rm.CommitteeMeeting, rm.CommitteeMeeting.id == r.meeting_id)
        .outerjoin(rm.Risk, rm.Risk.id == r.risk_id)
        .outerjoin(rm.LegalEntity, rm.LegalEntity.id == r.legal_entity_id)
        .where(r.contour == contour, r.deleted_at.is_(None))
    )
    if meeting_id is not None:
        stmt = stmt.where(r.meeting_id == meeting_id)
    if risk_code:
        stmt = stmt.where(rm.Risk.code == normalize_code(risk_code, "R-", 2))
    if record_id is not None:
        stmt = stmt.where(r.id == record_id)
    rows = (await session.execute(stmt)).all()
    risk_ids = [rec.risk_id for rec, *_ in rows if rec.risk_id]
    current = await current_assessments(session, contour, risk_ids)
    snap_ids = {m.snapshot_id for _, _, _, m, _ in rows if m.snapshot_id}
    snaps = {
        s.id: s
        for s in (
            await session.execute(
                select(rm.Snapshot).where(
                    rm.Snapshot.contour == contour, rm.Snapshot.id.in_(snap_ids)
                )
            )
        ).scalars()
    }
    out = []
    for rec, code, name, meeting, entity_name in rows:
        cur = current.get(rec.risk_id) if rec.risk_id else None
        snap = snaps.get(meeting.snapshot_id) if meeting.snapshot_id else None
        out.append(
            {
                "id": rec.id,
                "code": rec.code,
                "meeting_id": rec.meeting_id,
                "meeting_date": meeting.meeting_date,
                "protocol_ref": meeting.protocol_ref,
                "risk_code": code,
                "risk_name": name,
                "registered_on": rec.registered_on,
                "registered_text": rec.registered_text,
                "event": rec.event,
                "legal_entity_id": rec.legal_entity_id,
                "legal_entity_text": rec.legal_entity_text,
                "legal_entity_name": entity_name,
                "owner_text": rec.owner_text,
                "priority_code": rec.priority_code,
                "zone_code": rec.zone_code,
                "status": rec.status,
                "plan_text": rec.plan_text,
                "due_text": rec.due_text,
                "monthly_result": rec.monthly_result,
                "escalation": rec.escalation,
                "current_priority_code": cur.priority_code if cur else None,
                "current_zone_code": cur.zone_code if cur else None,
                "snapshot_priority_code": _snap_value(snap, code, "priority_code"),
                "snapshot_zone_code": _snap_value(snap, code, "zone_code"),
            }
        )
    out.sort(key=lambda x: code_number(x["code"]))
    return out


async def _record(session: AsyncSession, contour: str, code: str) -> rm.CommitteeRecord:
    rec = await session.scalar(
        select(rm.CommitteeRecord).where(
            rm.CommitteeRecord.contour == contour,
            rm.CommitteeRecord.code == record_code(code),
            rm.CommitteeRecord.deleted_at.is_(None),
        )
    )
    if rec is None:
        raise AppError(404, RECORD_NOT_FOUND)
    return rec


async def get_record(session: AsyncSession, contour: str, code: str) -> dict[str, Any]:
    rec = await _record(session, contour, code)
    return (await list_records(session, contour, record_id=rec.id))[0]


async def _check_refs(session: AsyncSession, contour: str, values: dict[str, Any]) -> None:
    if values.get("meeting_id") is not None:
        await _meeting(session, contour, values["meeting_id"])
    if values.get("legal_entity_id") is not None:
        found = await get_in(session, rm.LegalEntity, contour, values["legal_entity_id"])
        if found is None:
            raise AppError(422, "Юрлицо не найдено")


async def _risk_eval(
    session: AsyncSession, contour: str, risk_code_: str
) -> tuple[rm.Risk, dict[str, Any]]:
    """Риск записи и приоритет/зона по его текущей оценке (фиксируются в записи)."""
    risk = await risk_by_code(session, contour, risk_code_, alive=True)
    cur = (await current_assessments(session, contour, [risk.id])).get(risk.id)
    return risk, {
        "priority_code": cur.priority_code if cur else None,
        "zone_code": cur.zone_code if cur else None,
    }


async def _record_flags(
    session: AsyncSession, contour: str, rec: rm.CommitteeRecord, changed: list[str]
) -> None:
    texts = {RECORD_FLAGS[f]: getattr(rec, f) for f in changed if f in RECORD_FLAGS}
    await refresh_flags(session, contour, "committee_record", rec.code, texts)


async def create_record(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    values = _clean(data)
    await _check_refs(session, contour, values)
    risk, fixed = await _risk_eval(session, contour, values.pop("risk_code"))
    await code_lock(session, contour, "committee_record")
    codes = (
        await session.execute(
            select(rm.CommitteeRecord.code).where(rm.CommitteeRecord.contour == contour)
        )
    ).scalars()  # с удалёнными: коды не переиспользуются
    code = next_code(codes, RECORD_PREFIX, RECORD_WIDTH)
    rec = rm.CommitteeRecord(contour=contour, code=code, risk_id=risk.id, **fixed, **values)
    session.add(rec)
    await session.flush()
    jr = Journal(session, contour, user)
    key = record_key(code, rec.id)
    jr.add("risk_committee", key, "created", None, code)
    jr.add("risk_committee", key, "risk", None, risk.code)
    jr.add("risk", risk.code, "committee_records", None, code)
    await _record_flags(session, contour, rec, list(RECORD_FLAGS))
    await session.commit()
    return await get_record(session, contour, code)


async def patch_record(
    session: AsyncSession, contour: str, code: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    rec = await _record(session, contour, code)
    values = _clean(data)
    if "meeting_id" in values and values["meeting_id"] is None:
        raise AppError(422, "Заседание записи обязательно")
    if "risk_code" in values and values["risk_code"] is None:
        raise AppError(422, "Риск записи обязателен")
    await _check_refs(session, contour, values)
    jr = Journal(session, contour, user)
    key = record_key(rec.code, rec.id)
    new_code = values.pop("risk_code", None)
    old = await get_in(session, rm.Risk, contour, rec.risk_id)
    if new_code and (old is None or old.code != risk_code(new_code)):
        # перенос на другой риск: приоритет и зона фиксируются заново
        decided = await session.scalar(
            select(rm.Risk.code).where(
                rm.Risk.contour == contour, rm.Risk.accepted_record_id == rec.id
            )
        )
        if decided:
            raise AppError(
                409,
                f"Запись {rec.code} — решение о принятии риска {decided}; перенос невозможен",
                title="Конфликт",
            )
        risk, fixed = await _risk_eval(session, contour, new_code)
        jr.add("risk_committee", key, "risk", old.code if old else None, risk.code)
        if old is not None:
            jr.add("risk", old.code, "committee_records", rec.code, None)
        jr.add("risk", risk.code, "committee_records", None, rec.code)
        rec.risk_id = risk.id
        jr.apply("risk_committee", key, rec, fixed)
    plain = {k: v for k, v in values.items() if k in (*RECORD_FIELDS, "meeting_id")}
    changed = jr.apply("risk_committee", key, rec, plain)
    await _record_flags(session, contour, rec, changed)
    await session.commit()
    return await get_record(session, contour, rec.code)


async def delete_record(session: AsyncSession, contour: str, code: str, user: User) -> None:
    """Мягкое удаление: запись скрыта, код K-NNN не переиспользуется, история сохраняется."""
    rec = await _record(session, contour, code)
    used = await session.scalar(
        select(rm.Risk.code).where(rm.Risk.contour == contour, rm.Risk.accepted_record_id == rec.id)
    )
    if used:
        raise AppError(
            409, f"Запись {rec.code} — решение комитета по риску {used}", title="Конфликт"
        )
    action = await session.scalar(
        select(rm.Action.code).where(
            rm.Action.contour == contour, rm.Action.committee_record_id == rec.id
        )
    )
    if action:
        raise AppError(409, f"Запись {rec.code} связана с мероприятием {action}", title="Конфликт")
    jr = Journal(session, contour, user)
    jr.add("risk_committee", record_key(rec.code, rec.id), "deleted", rec.code, None)
    risk = await get_in(session, rm.Risk, contour, rec.risk_id)
    if risk is not None:
        jr.add("risk", risk.code, "committee_records", rec.code, None)
    await refresh_flags(
        session, contour, "committee_record", rec.code, dict.fromkeys(RECORD_FLAGS.values())
    )
    rec.deleted_at = cast(Any, func.now())
    await session.commit()
