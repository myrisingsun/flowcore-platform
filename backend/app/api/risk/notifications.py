"""Уведомления модуля рисков (спринт 20, FR-A-09): лента («колокольчик»), отметка
прочитанным, формирование дайджеста и напоминаний по запросу, настройки контура.
Доставка — только в сервисе (почта подключается позже каналом доставки).
Чтение — любая роль, правка — admin и пользователь (ADR-22), в том числе отметка
прочитанным: состояние прочтения общее на контур; контуры модуля — risk_module."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes, require_read
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    RiskMarkedOut,
    RiskNotificationFeedOut,
    RiskNotificationOut,
    RiskNotificationRunIn,
    RiskNotificationRunOut,
    RiskNotificationSettingsIn,
    RiskNotificationSettingsOut,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_notifications as svc

admin = require_edit()
router = APIRouter(prefix="/notifications", dependencies=[Depends(require_edit_for_writes)])


@router.get("", response_model=RiskNotificationFeedOut)
async def feed(
    unread_only: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Лента уведомлений, новые сверху; unread — число непрочитанных. Видны адресованные
    должностям пользователя и общие; без назначений — все уведомления контура."""
    return await svc.feed(session, contour, user, unread_only, limit)


@router.post("/{notification_id}/read", response_model=RiskNotificationOut)
async def mark_read(
    notification_id: int,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await svc.mark_read(session, contour, notification_id, user)


@router.post("/read-all", response_model=RiskMarkedOut)
async def mark_all_read(
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    return await svc.mark_all_read(session, contour, user)


@router.post("/run", response_model=RiskNotificationRunOut)
async def run_now(
    body: RiskNotificationRunIn | None = None,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """«Сформировать сейчас»: напоминания за N дней и (digest=true) дайджест недели —
    в ленту и журнал. По расписанию — `python -m app.cli risk-digest`."""
    digest = True if body is None else body.digest
    return await svc.run(session, contour, digest=digest, user=user)


@router.get("/settings", response_model=RiskNotificationSettingsOut)
async def get_settings(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    return svc.settings_out(await svc.get_settings_row(session, contour))


@router.put("/settings", response_model=RiskNotificationSettingsOut)
async def put_settings(
    body: RiskNotificationSettingsIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Напоминание за N дней (1…60, по умолчанию 7), день недели дайджеста (1…7)."""
    return await svc.put_settings(session, contour, body.model_dump(exclude_unset=True), user)
