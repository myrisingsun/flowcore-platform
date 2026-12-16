"""Общие помощники матрицы рисков (спринт 17): журнал change_log без ФИО, пометки качества
при сохранении текста, активная методология, текущие оценки, поиск записей контура.

ФИО: тексты владельца, контроля и надзора из книги v3 могут содержать ФИО в скобках —
в журнал они пишутся без скобок (strip_notes); во всех значениях журнала ФИО вида
«Фамилия И.О.» маскируются (mask_person_names)."""

import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import delete, func, select, tuple_
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.base import Base
from app.db.models import ChangeLog, User
from app.domain.risk import (
    BASE_STATUSES,
    PERSONAL_FIELDS,
    STATUS_ACCEPTED,
    STATUS_IN_PROGRESS,
    acceptance_needs_decision,
    flag_fragments,
    mask_person_names,
    normalize_code,
    status_kind,
    strip_notes,
)
from app.services.risk_methodology import Loaded, load

RISK_NOT_FOUND = "Риск не найден"
NO_ACTIVE = "В контуре нет опубликованной версии методологии — загрузите книгу v3"
# поля, значения которых могут содержать ФИО в скобках: в журнал — без скобок
NOTE_FIELDS = frozenset({"owner_text", "control_text", "oversight_text", "owner", "addressee"})


def risk_code(value: str) -> str:
    """Код риска: «r-1» -> «R-01» (нули дополняются до двух знаков)."""
    return normalize_code(value, "R-", 2)


def record_code(value: str) -> str:
    """Код записи комитета: «k-4» -> «K-004»."""
    return normalize_code(value, "K-", 3)


def record_key(code: str, record_id: int) -> str:
    """Ключ журнала записи комитета: код и id — история не смешивается между записями."""
    return f"{code}#{record_id}"


def log_value(fld: str, value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, (list, tuple, set)):
        value = ", ".join(str(v) for v in value)
    text = str(value)
    return mask_person_names(strip_notes(text) if fld in NOTE_FIELDS else text)


@dataclass
class Journal:
    """Запись правок в change_log: кто, когда, объект, поле, было / стало."""

    session: AsyncSession
    contour: str
    user: User
    entries: int = 0

    def add(
        self,
        entity: str,
        key: str,
        fld: str,
        old: Any,
        new: Any,
        comment: str | None = None,
    ) -> None:
        self.session.add(
            ChangeLog(
                contour=self.contour,
                user_id=self.user.id,
                entity=entity,
                entity_key=key[:500],
                field=fld[:100],
                old_value=log_value(fld, old),
                new_value=log_value(fld, new),
                comment=mask_person_names(comment) if comment else None,
            )
        )
        self.entries += 1

    def apply(
        self, entity: str, key: str, obj: Any, values: dict[str, Any], comment: str | None = None
    ) -> list[str]:
        """Изменившиеся поля — в объект и в журнал; возвращает их имена."""
        changed = []
        for fld, new in values.items():
            old = getattr(obj, fld)
            if old != new:
                setattr(obj, fld, new)
                self.add(entity, key, fld, old, new, comment)
                changed.append(fld)
        return changed


async def refresh_flags(
    session: AsyncSession, contour: str, entity: str, key: str, texts: dict[str, str | None]
) -> None:
    """Пометки [уточнить …] / [разрыв …] / [расхождение …] полей texts пересчитываются по
    новому тексту (FR-R-07): прежние флаги этих полей снимаются, найденные — ставятся."""
    await refresh_flags_many(session, contour, entity, {key: texts})


async def refresh_flags_many(
    session: AsyncSession,
    contour: str,
    entity: str,
    items: dict[str, dict[str, str | None]],
) -> None:
    """refresh_flags пакетом: одно удаление по парам (ключ, поле) и одна вставка."""
    pairs = [(key, fld) for key, texts in items.items() for fld in texts]
    if not pairs:
        return
    f = rm.DataQualityFlag
    await session.execute(
        delete(f).where(
            f.contour == contour,
            f.entity == entity,
            tuple_(f.entity_key, f.field).in_(pairs),
        )
    )
    new = []
    for key, texts in items.items():
        for fld, text in texts.items():
            by_kind: dict[str, list[str]] = defaultdict(list)
            personal = (entity, fld) in PERSONAL_FIELDS
            for kind, frag in flag_fragments(text, personal=personal):
                by_kind[kind].append(frag)
            new += [
                f(
                    contour=contour,
                    entity=entity,
                    entity_key=key[:100],
                    field=fld[:50],
                    kind=kind,
                    text="; ".join(frags),
                )  # fmt: skip
                for kind, frags in by_kind.items()
            ]
    session.add_all(new)


async def get_in[T: Base](
    session: AsyncSession, model: type[T], contour: str, obj_id: int | None
) -> T | None:
    """Запись по id только в своём контуре (ADR-08); None — нет id или чужой контур."""
    if obj_id is None:
        return None
    stmt = select(model).where(model.id == obj_id, model.contour == contour)  # type: ignore[attr-defined]
    return await session.scalar(stmt)


async def code_lock(session: AsyncSession, contour: str, kind: str) -> None:
    """Выдача следующего кода (R-NN, K-NNN) — под транзакционной блокировкой (контур, вид):
    одновременные создания получают разные номера, без конфликта уникальности."""
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"risk:{contour}:{kind}")))
    )


async def ensure_statuses(session: AsyncSession, contour: str) -> dict[str, rm.RiskStatus]:
    """Статусы v3 по смыслу (open/in_progress/accepted/closed); недостающие заводятся."""
    rows = list(
        (
            await session.execute(
                select(rm.RiskStatus)
                .where(rm.RiskStatus.contour == contour)
                .order_by(rm.RiskStatus.sort, rm.RiskStatus.id)
            )
        ).scalars()
    )
    by_kind: dict[str, rm.RiskStatus] = {}
    for st in rows:
        kind = status_kind(st.name)
        if kind and kind not in by_kind:
            by_kind[kind] = st
    top = max((st.sort for st in rows), default=0)
    for kind, name in BASE_STATUSES:
        if kind not in by_kind:
            top += 1
            by_kind[kind] = rm.RiskStatus(contour=contour, name=name, sort=top)
            session.add(by_kind[kind])
    await session.flush()
    return by_kind


REVOKED = "статус снят: зона вне зелёной без решения комитета"


async def revoke_acceptance(
    session: AsyncSession, contour: str, zones: dict[int, str | None], jr: "Journal"
) -> list[str]:
    """Риски «Принят» без решения комитета, которые переоценка увела из зелёной зоны,
    переводятся в «В работе» (FR-R-06). zones — risk_id -> новая зона. Возвращает коды."""
    if not zones:
        return []
    statuses = await ensure_statuses(session, contour)
    names = {
        st.id: st.name
        for st in (
            await session.execute(select(rm.RiskStatus).where(rm.RiskStatus.contour == contour))
        ).scalars()
    }
    risks = (
        await session.execute(
            select(rm.Risk).where(
                rm.Risk.contour == contour,
                rm.Risk.id.in_(list(zones)),
                rm.Risk.accepted_record_id.is_(None),
                rm.Risk.accepted_meeting_id.is_(None),
            )
        )
    ).scalars()
    target = statuses[STATUS_IN_PROGRESS]
    out = []
    for risk in risks:
        if status_kind(names.get(risk.status_id or 0)) != STATUS_ACCEPTED:
            continue
        if not acceptance_needs_decision(zones[risk.id]):
            continue
        jr.add("risk", risk.code, "status", names.get(risk.status_id or 0), target.name, REVOKED)
        risk.status_id = target.id
        out.append(risk.code)
    return out


_MEMO = "request_memo"


@contextmanager
def request_memo(session: AsyncSession) -> Iterator[None]:
    """Справочные данные (методология, должности, текущие оценки контура) — один раз на
    ответ только для чтения (главная: блоки разделов загружают их независимо). Вне блока
    with — без запоминания."""
    session.info[_MEMO] = {}
    try:
        yield
    finally:
        session.info.pop(_MEMO, None)


async def memo[T](
    session: AsyncSession, key: tuple[Any, ...], load: Callable[[], Awaitable[T]]
) -> T:
    """Значение load() — в пределах request_memo один раз на ключ."""
    store = session.info.get(_MEMO)
    if store is None:
        return await load()
    if key not in store:
        store[key] = await load()
    return cast(T, store[key])


async def active_methodology(session: AsyncSession, contour: str) -> Loaded:
    return await memo(
        session, ("methodology", contour), lambda: _active_methodology(session, contour)
    )


async def _active_methodology(session: AsyncSession, contour: str) -> Loaded:
    version = await session.scalar(
        select(rm.MethodologyVersion).where(
            rm.MethodologyVersion.contour == contour, rm.MethodologyVersion.status == "published"
        )
    )
    if version is None:
        raise AppError(409, NO_ACTIVE, title="Конфликт")
    return await load(session, version)


async def current_assessments(
    session: AsyncSession, contour: str, risk_ids: Iterable[int] | None = None
) -> dict[int, rm.RiskAssessment]:
    """Текущая (последняя) оценка рисков контура: risk_id -> оценка."""
    if risk_ids is None:
        return await memo(
            session, ("assessments", contour), lambda: _assessments(session, contour, None)
        )
    return await _assessments(session, contour, risk_ids)


async def _assessments(
    session: AsyncSession, contour: str, risk_ids: Iterable[int] | None
) -> dict[int, rm.RiskAssessment]:
    a = rm.RiskAssessment
    stmt = (
        select(a)
        .where(a.contour == contour)
        .order_by(a.risk_id, a.assessed_at.desc(), a.id.desc())
        .ext(distinct_on(a.risk_id))
    )
    if risk_ids is not None:
        stmt = stmt.where(a.risk_id.in_(list(risk_ids)))
    return {x.risk_id: x for x in (await session.execute(stmt)).scalars()}


async def risk_by_code(
    session: AsyncSession, contour: str, code: str, *, alive: bool = False
) -> rm.Risk:
    risk = await session.scalar(
        select(rm.Risk).where(rm.Risk.contour == contour, rm.Risk.code == risk_code(code))
    )
    if risk is None:
        raise AppError(404, RISK_NOT_FOUND)
    if alive and risk.deleted_at is not None:
        raise AppError(409, f"Риск {risk.code} удалён — изменения недоступны", title="Конфликт")
    return risk


async def risks_by_codes(
    session: AsyncSession, contour: str, codes: Iterable[str]
) -> dict[str, rm.Risk]:
    """Неудалённые риски контура по кодам; неизвестный или удалённый код — 422 со списком."""
    wanted = list(dict.fromkeys(risk_code(c) for c in codes))
    rows = (
        await session.execute(
            select(rm.Risk).where(
                rm.Risk.contour == contour,
                rm.Risk.code.in_(wanted),
                rm.Risk.deleted_at.is_(None),
            )
        )
    ).scalars()
    found = {r.code: r for r in rows}
    missing = [c for c in wanted if c not in found]
    if missing:
        raise AppError(
            422,
            "Риски не найдены или удалены: " + ", ".join(missing),
            extra={"codes": missing},
        )
    return {c: found[c] for c in wanted}


async def logins(session: AsyncSession, ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i is not None}
    if not wanted:
        return {}
    rows = await session.execute(select(User.id, User.login).where(User.id.in_(wanted)))
    return {uid: login for uid, login in rows.all()}


async def zones_by_id(session: AsyncSession, contour: str) -> dict[int, rm.Zone]:
    """Зоны всех версий контура (название и цвет зоны оценки — по её версии)."""
    rows = await session.execute(select(rm.Zone).where(rm.Zone.contour == contour))
    return {z.id: z for z in rows.scalars()}


async def version_numbers(session: AsyncSession, contour: str) -> dict[int, str]:
    rows = await session.execute(
        select(rm.MethodologyVersion.id, rm.MethodologyVersion.number).where(
            rm.MethodologyVersion.contour == contour
        )
    )
    return {vid: number for vid, number in rows.all()}
