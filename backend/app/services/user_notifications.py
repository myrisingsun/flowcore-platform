"""Уведомления пользователя о заданиях очереди (спринт 29): «ДИ сформированы» / «Задание не
выполнено». Адресат — автор задания; видны только ему и только в контуре задания. Одно
уведомление на задание: повторное выполнение (после перезапуска обработчика) второго не
создаёт. Текст — числа, подпись области и текст ошибки сервиса, без ФИО и значений данных."""

import uuid
from datetime import datetime
from typing import Any, cast

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db.models import Job, User, UserNotification

FEED_LIMIT = 30
NOT_FOUND = "Уведомление не найдено"


async def notify(
    session: AsyncSession,
    *,
    contour: str,
    user_id: uuid.UUID | None,
    job_id: uuid.UUID,
    kind: str,
    title: str,
    body: str,
) -> bool:
    """Уведомление о задании в текущей транзакции (без commit); уже есть по этому заданию в его
    контуре или автора нет — не создаётся."""
    if user_id is None:
        return False
    exists = await session.scalar(
        select(UserNotification.id)
        .where(UserNotification.contour == contour, UserNotification.job_id == job_id)
        .limit(1)
    )
    if exists is not None:
        return False
    session.add(
        UserNotification(
            contour=contour, user_id=user_id, kind=kind, title=title, body=body, job_id=job_id
        )
    )
    return True


def out(n: UserNotification, expires_at: datetime | None = None) -> dict[str, Any]:
    return {
        "id": n.id,
        "kind": n.kind,
        "title": n.title,
        "body": n.body,
        "job_id": n.job_id,
        "read": n.read_at is not None,
        "read_at": n.read_at,
        "created_at": n.created_at,
        "expires_at": expires_at,
    }


def _own(contour: str, user: User) -> Any:
    return (UserNotification.contour == contour) & (UserNotification.user_id == user.id)


def _with_expiry() -> Any:
    """Уведомление и срок хранения результата его задания (задание того же контура)."""
    return select(UserNotification, Job.expires_at).outerjoin(
        Job, (Job.id == UserNotification.job_id) & (Job.contour == UserNotification.contour)
    )


async def feed(session: AsyncSession, contour: str, user: User) -> dict[str, Any]:
    """Свои уведомления контура, новые сверху (FEED_LIMIT); unread — число непрочитанных."""
    cond = _own(contour, user)
    unread = await session.scalar(
        select(func.count())
        .select_from(UserNotification)
        .where(cond, UserNotification.read_at.is_(None))
    )
    rows = await session.execute(
        _with_expiry()
        .where(cond)
        .order_by(UserNotification.created_at.desc(), UserNotification.id.desc())
        .limit(FEED_LIMIT)
    )
    return {"unread": unread or 0, "items": [out(n, expires) for n, expires in rows.all()]}


async def mark_read(
    session: AsyncSession, contour: str, notification_id: int, user: User
) -> dict[str, Any]:
    stmt = _with_expiry().where(_own(contour, user), UserNotification.id == notification_id)
    row = (await session.execute(stmt)).one_or_none()
    if row is None:
        raise AppError(404, NOT_FOUND)
    item, expires = row
    if item.read_at is None:
        item.read_at = cast(Any, func.now())
        await session.commit()
        await session.refresh(item)
    return out(item, expires)


async def mark_all_read(session: AsyncSession, contour: str, user: User) -> dict[str, int]:
    result = await session.execute(
        update(UserNotification)
        .where(_own(contour, user), UserNotification.read_at.is_(None))
        .values(read_at=func.now())
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return {"marked": int(cast(Any, result).rowcount or 0)}
