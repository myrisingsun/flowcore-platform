"""Очередь заданий и уведомления пользователя (спринт 29, ADR-18). Чтение и отметка
своих уведомлений прочитанными — любая роль контура, создание и отмена — admin и
пользователь (ADR-22); задания и уведомления — текущего контура, уведомления — только
свои. Ответы — no-store (main)."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit, require_read
from app.api.schemas import (
    JobIn,
    JobOut,
    UserNotificationFeedOut,
    UserNotificationOut,
    UserNotificationsMarkedOut,
)
from app.db.models import User
from app.db.session import get_session
from app.services import export, jobs, user_notifications

router = APIRouter(tags=["jobs"])
admin = require_edit()
BIGINT_MAX = 2**63 - 1


@router.post("/jobs", response_model=JobOut, status_code=201)
async def create_job(
    body: JobIn,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Пакет ДИ в очередь: одна должность, подразделение юрлица, юрлицо или все; DOCX или
    PDF. Нет должностей — 422; у пользователя уже 3 задания в очереди и в работе — 409."""
    scope = body.scope.model_dump(exclude_none=True)
    return await jobs.create(session, contour, user, scope, body.format)


@router.get("/jobs", response_model=list[JobOut])
async def list_jobs(
    active: bool | None = None,
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Задания контура, новые сверху (50). active=true — в очереди и в работе, false —
    завершённые."""
    return await jobs.list_jobs(session, contour, active)


@router.get("/jobs/{id}", response_model=JobOut)
async def get_job(
    id: uuid.UUID,
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await jobs.get(session, contour, id)


@router.post("/jobs/{id}/cancel", response_model=JobOut)
async def cancel_job(
    id: uuid.UUID,
    _: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Только задание в очереди; в работе и завершённое — 409."""
    return await jobs.cancel(session, contour, id)


@router.get(
    "/jobs/{id}/result",
    response_class=FileResponse,
    responses={200: {"content": {"application/octet-stream": {}}, "description": "Файл"}},
)
async def job_result(
    id: uuid.UUID,
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> FileResponse:
    """Результат: .docx / .pdf одной ДИ или .zip пакета. Не выполнено — 409; срок хранения
    (7 дней) истёк или файла нет — 410 «Результат удалён»."""
    path, name, media_type = await jobs.result_file(session, contour, id)
    return FileResponse(
        path,
        media_type=media_type,
        headers={
            "Content-Disposition": export.content_disposition(name),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/notifications", response_model=UserNotificationFeedOut)
async def notifications_feed(
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Свои уведомления о заданиях в контуре: 30 последних, unread — непрочитанных."""
    return await user_notifications.feed(session, contour, user)


@router.post("/notifications/{notification_id}/read", response_model=UserNotificationOut)
async def notification_read(
    notification_id: Annotated[int, Path(ge=1, le=BIGINT_MAX)],
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await user_notifications.mark_read(session, contour, notification_id, user)


@router.post("/notifications/read-all", response_model=UserNotificationsMarkedOut)
async def notifications_read_all(
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    return await user_notifications.mark_all_read(session, contour, user)
