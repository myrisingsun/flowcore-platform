"""Уведомления модуля рисков (FR-A-09): еженедельный дайджест (просрочено, срок ≤ 7 дней,
ждёт подтверждения) и напоминание за N дней до срока (N — настройка контура в БД).

Формирование — run(): по расписанию (CLI `python -m app.cli risk-digest`, cron) или по
запросу администратора. Повторный запуск идемпотентен: дайджест — один на неделю
(ISO-неделя; «сформировать сейчас» обновляет его), напоминание — одно на мероприятие и срок.

Доставка — через каналы (DeliveryChannel). Реализован канал «в сервисе» (лента
уведомлений); почта подключается позже ещё одним каналом без изменения формирования и
хранения: отметки доставки по каналам — notifications.deliveries. Тексты — коды, названия
мероприятий (ФИО маскированы) и должности; ФИО сотрудников в уведомления не попадают."""

from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Any, Protocol, cast

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import ChangeLog, User
from app.domain.risk.actions import (
    build_digest,
    digest_text,
    fmt_date,
    reminder_due,
    reminder_text,
)
from app.services.risk_actions import (
    action_row,
    digest_item,
    load_refs,
    today,
    user_positions,
)
from app.services.risk_common import code_lock

log = get_logger(__name__)

NOTIFICATION = "risk_notification"
IN_APP = "in_app"
DEFAULT_REMINDER_DAYS = 7
DEFAULT_DIGEST_WEEKDAY = 1  # понедельник


class DeliveryChannel(Protocol):
    """Канал доставки уведомления. deliver отмечает доставку в n.deliveries[name]."""

    name: str

    async def deliver(self, session: AsyncSession, n: rm.Notification) -> None: ...


class InAppChannel:
    """Канал «в сервисе»: уведомление уже лежит в ленте — отметка доставки."""

    name = IN_APP

    async def deliver(self, session: AsyncSession, n: rm.Notification) -> None:
        n.deliveries = {
            **(n.deliveries or {}),
            self.name: {"status": "delivered", "at": datetime.now(UTC).isoformat()},
        }


def channels() -> Sequence[DeliveryChannel]:
    """Включённые каналы. Почта (SMTP) не реализована: новый канал добавляется сюда."""
    return (InAppChannel(),)


# ---------- настройки ----------


def settings_out(s: rm.NotificationSettings | None) -> dict[str, Any]:
    return {
        "reminder_days": s.reminder_days if s else DEFAULT_REMINDER_DAYS,
        "digest_weekday": s.digest_weekday if s else DEFAULT_DIGEST_WEEKDAY,
        "channels": [c.name for c in channels()],
        "updated_at": s.updated_at if s else None,
    }


async def get_settings_row(session: AsyncSession, contour: str) -> rm.NotificationSettings | None:
    return await session.get(rm.NotificationSettings, contour)


async def put_settings(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    s = await get_settings_row(session, contour)
    if s is None:
        s = rm.NotificationSettings(
            contour=contour,
            reminder_days=DEFAULT_REMINDER_DAYS,
            digest_weekday=DEFAULT_DIGEST_WEEKDAY,
        )
        session.add(s)
    for fld in ("reminder_days", "digest_weekday"):
        if fld in data and data[fld] is not None and getattr(s, fld) != data[fld]:
            session.add(
                ChangeLog(
                    contour=contour,
                    user_id=user.id,
                    entity=NOTIFICATION,
                    entity_key="settings",
                    field=fld,
                    old_value=str(getattr(s, fld)),
                    new_value=str(data[fld]),
                )
            )
            setattr(s, fld, data[fld])
    s.updated_by = user.id
    s.updated_at = cast(Any, func.now())
    await session.commit()
    await session.refresh(s)
    return settings_out(s)


# ---------- формирование ----------


def week_key(on: date) -> str:
    year, week, _ = on.isocalendar()
    return f"digest:{year}-W{week:02d}"


def out(n: rm.Notification) -> dict[str, Any]:
    return {
        "id": n.id,
        "kind": n.kind,
        "title": n.title,
        "body": n.body,
        "position_key": n.position_key,
        "payload": n.payload,
        "deliveries": n.deliveries,
        "read": n.read_at is not None,
        "read_at": n.read_at,
        "created_at": n.created_at,
        "updated_at": n.updated_at,
    }


async def run(
    session: AsyncSession,
    contour: str,
    on: date | None = None,
    *,
    digest: bool | None = None,
    user: User | None = None,
) -> dict[str, Any]:
    """Напоминания (всегда) и дайджест: digest=True — сформировать (обновить недельный),
    None — только в день недели из настроек, False — без дайджеста."""
    on = on or today()
    await code_lock(session, contour, "notifications")
    s = await get_settings_row(session, contour)
    days = s.reminder_days if s else DEFAULT_REMINDER_DAYS
    weekday = s.digest_weekday if s else DEFAULT_DIGEST_WEEKDAY
    actions = list(
        (
            await session.execute(
                select(rm.Action).where(
                    rm.Action.contour == contour, rm.Action.merged_into_id.is_(None)
                )
            )
        ).scalars()
    )
    refs = await load_refs(session, contour, on)
    rows = {a.id: action_row(a, refs) for a in actions}
    items = {a.id: digest_item(rows[a.id]) for a in actions}
    existing = set(
        (
            await session.execute(
                select(rm.Notification.dedup_key).where(rm.Notification.contour == contour)
            )
        ).scalars()
    )
    user_id = user.id if user else None
    touched: list[rm.Notification] = []
    reminders = []
    for a in sorted(actions, key=lambda a: a.code):
        if not reminder_due(a.due_plan, a.status, on, days):
            continue
        key = f"reminder:{a.code}:{a.due_plan.isoformat() if a.due_plan else ''}"
        if key in existing:
            continue
        # адресаты — ответственный и соисполнители (должности)
        addressees = list(
            dict.fromkeys(k for k in (a.responsible_position_key, *(a.co_executor_keys or [])) if k)
        )
        n = rm.Notification(
            contour=contour,
            kind="reminder",
            dedup_key=key,
            position_key=a.responsible_position_key,
            title=f"Срок мероприятия {a.code} — {fmt_date(a.due_plan)}",
            body=reminder_text(items[a.id], on),
            payload={
                "action_code": a.code,
                "due_plan": a.due_plan.isoformat() if a.due_plan else None,
                "days": days,
                "position_keys": addressees,
            },  # fmt: skip
            deliveries={},
        )
        session.add(n)
        touched.append(n)
        reminders.append(a.code)
        session.add(
            ChangeLog(
                contour=contour,
                user_id=user_id,
                entity=NOTIFICATION,
                entity_key=key,
                field="created",
                new_value=f"напоминание {a.code}",
            )  # fmt: skip
        )
    digest_out = None
    if digest or (digest is None and on.isoweekday() == weekday):
        d = build_digest(items.values(), on)
        key = week_key(on)
        payload = {
            "on": on.isoformat(),
            "overdue": [i.code for i in d.overdue],
            "due_soon": [i.code for i in d.due_soon],
            "awaiting_confirmation": [i.code for i in d.awaiting_confirmation],
        }
        title = f"Дайджест мероприятий на {fmt_date(on)}"
        body = digest_text(d, on)
        found = await session.scalar(
            select(rm.Notification).where(
                rm.Notification.contour == contour, rm.Notification.dedup_key == key
            )
        )
        created = found is None
        if found is None:
            n = rm.Notification(contour=contour, kind="digest", dedup_key=key, deliveries={},
                                title=title, body=body, payload=payload)  # fmt: skip
            session.add(n)
            touched.append(n)
        elif digest:  # «сформировать сейчас»: недельный дайджест обновляется
            found.title, found.body, found.payload = title, body, payload
            found.read_at = found.read_by = None
            found.updated_at = cast(Any, func.now())
            touched.append(found)
        counts = {k: len(v) for k, v in payload.items() if isinstance(v, list)}
        if created or digest:
            session.add(
                ChangeLog(
                    contour=contour,
                    user_id=user_id,
                    entity=NOTIFICATION,
                    entity_key=key,
                    field="created" if created else "updated",
                    new_value=", ".join(f"{k}: {v}" for k, v in counts.items()),
                )
            )
        digest_out = {"key": key, "created": created, **counts}
    await session.flush()
    for n in touched:
        for ch in channels():
            await ch.deliver(session, n)
    await session.commit()
    log.info(
        "risk_notifications",
        extra={"contour": contour, "reminders": len(reminders),
               "digest": digest_out["key"] if digest_out else None},
    )  # fmt: skip
    return {"on": on, "digest": digest_out, "reminders_created": len(reminders),
            "reminders": reminders}  # fmt: skip


# ---------- лента ----------


async def _visible(session: AsyncSession, contour: str, user: User) -> Any:
    """Условие видимости: адресованные должностям пользователя (ответственному и
    соисполнителям — payload.position_keys) и общие; без назначений (до ролевой модели —
    администратор) — все уведомления контура."""
    n = rm.Notification
    cond = n.contour == contour
    keys = await user_positions(session, contour, user)
    if keys:
        cond = cond & (
            n.position_key.is_(None)
            | n.position_key.in_(keys)
            | n.payload["position_keys"].has_any(array(keys))
        )
    return cond


async def feed(
    session: AsyncSession, contour: str, user: User, unread_only: bool, limit: int
) -> dict[str, Any]:
    n = rm.Notification
    cond = await _visible(session, contour, user)
    unread = await session.scalar(select(func.count()).where(cond, n.read_at.is_(None)))
    stmt = select(n).where(cond)
    if unread_only:
        stmt = stmt.where(n.read_at.is_(None))
    rows = await session.execute(stmt.order_by(n.created_at.desc(), n.id.desc()).limit(limit))
    return {"unread": unread or 0, "items": [out(x) for x in rows.scalars()]}


async def mark_read(
    session: AsyncSession, contour: str, notification_id: int, user: User
) -> dict[str, Any]:
    n = rm.Notification
    cond = await _visible(session, contour, user)
    item = await session.scalar(select(n).where(cond, n.id == notification_id))
    if item is None:
        raise AppError(404, "Уведомление не найдено")
    if item.read_at is None:
        item.read_at = cast(Any, func.now())
        item.read_by = user.id
        await session.commit()
        await session.refresh(item)
    return out(item)


async def mark_all_read(session: AsyncSession, contour: str, user: User) -> dict[str, int]:
    n = rm.Notification
    cond = await _visible(session, contour, user)
    result = await session.execute(
        update(n)
        .where(cond, n.read_at.is_(None))
        .values(read_at=func.now(), read_by=user.id)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return {"marked": cast(Any, result).rowcount or 0}
