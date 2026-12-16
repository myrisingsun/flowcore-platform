"""Настройки интерфейса пользователя (спринт 25): только свои, без контура и change_log."""

import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import UiPreference, User

log = get_logger(__name__)

MAX_PER_USER = 200


async def get(session: AsyncSession, user_id: uuid.UUID, key: str) -> UiPreference:
    pref = await session.scalar(
        select(UiPreference).where(UiPreference.user_id == user_id, UiPreference.key == key)
    )
    if pref is None:
        raise AppError(404, "Настройка не найдена")
    return pref


async def list_by_prefix(
    session: AsyncSession, user_id: uuid.UUID, prefix: str
) -> list[UiPreference]:
    rows = await session.scalars(
        select(UiPreference)
        .where(
            UiPreference.user_id == user_id, UiPreference.key.startswith(prefix, autoescape=True)
        )
        .order_by(UiPreference.key)
    )
    return list(rows)


async def put(
    session: AsyncSession, user_id: uuid.UUID, key: str, value: dict[str, Any]
) -> UiPreference:
    """Upsert. Существующая настройка обновляется без блокировок; новая — под блокировкой
    строки пользователя (параллельные вставки не обходят лимит), сверх MAX_PER_USER — 409."""
    mine = (UiPreference.user_id == user_id, UiPreference.key == key)
    opts = {"populate_existing": True}
    upd = (
        update(UiPreference)
        .where(*mine)
        .values(value=value, updated_at=func.now())
        .returning(UiPreference)
    )
    pref: UiPreference | None = (await session.scalars(upd, execution_options=opts)).first()
    if pref is None:
        await session.execute(select(User.id).where(User.id == user_id).with_for_update())
        count = await session.scalar(
            select(func.count()).select_from(UiPreference).where(UiPreference.user_id == user_id)
        )
        exists = await session.scalar(select(UiPreference.id).where(*mine))
        if exists is None and (count or 0) >= MAX_PER_USER:
            raise AppError(409, f"Не более {MAX_PER_USER} настроек интерфейса на пользователя")
        ins = insert(UiPreference).values(user_id=user_id, key=key, value=value)
        stmt = ins.on_conflict_do_update(
            constraint="uq_ui_preferences_user_id_key",
            set_={"value": ins.excluded.value, "updated_at": func.now()},
        ).returning(UiPreference)
        pref = (await session.scalars(stmt, execution_options=opts)).one()
    await session.commit()
    log.debug("ui_preference_saved", extra={"key": key})
    return pref


async def delete(session: AsyncSession, user_id: uuid.UUID, key: str) -> None:
    """Сброс: идемпотентно (нет настройки — тоже 204)."""
    pref = await session.scalar(
        select(UiPreference).where(UiPreference.user_id == user_id, UiPreference.key == key)
    )
    if pref is not None:
        await session.delete(pref)
        await session.commit()
        log.info("ui_preference_reset", extra={"key": key})
