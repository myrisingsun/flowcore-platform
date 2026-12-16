"""Снимки матрицы и комитет по рискам (спринт 17, FR-R-09, FR-R-10): чтение —
любая роль, правка — admin и пользователь (ADR-22); контуры модуля — risk_module."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    RiskMeetingDetailOut,
    RiskMeetingIn,
    RiskMeetingOut,
    RiskMeetingPatch,
    RiskMonthlyDraftOut,
    RiskRecordIn,
    RiskRecordOut,
    RiskRecordPatch,
    RiskSnapshotBriefOut,
    RiskSnapshotIn,
    RiskSnapshotOut,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_actions
from app.services import risk_committee as svc

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Не найдено в контуре"}}
CONFLICT = {409: {"description": "Нет опубликованной методологии / запись используется"}}


# ---------- снимки ----------


@router.post("/snapshots", response_model=RiskSnapshotOut, status_code=201, responses=CONFLICT)
async def create_snapshot(
    body: RiskSnapshotIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Неизменяемый снимок матрицы (FR-R-09): риски (без удалённых), текущие и целевые
    оценки, версия методологии; дата по умолчанию — сегодня."""
    return await svc.create_snapshot(session, contour, body.model_dump(), user)


@router.get("/snapshots", response_model=list[RiskSnapshotBriefOut])
async def list_snapshots(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Снимки контура, новые сверху: число рисков и по зонам."""
    return await svc.list_snapshots(session, contour)


@router.get("/snapshots/{snapshot_id}", response_model=RiskSnapshotOut, responses=NOT_FOUND)
async def get_snapshot(
    snapshot_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await svc.get_snapshot(session, contour, snapshot_id)


# ---------- заседания ----------


@router.get("/committee/meetings", response_model=list[RiskMeetingOut])
async def list_meetings(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Заседания комитета, новые сверху."""
    return await svc.list_meetings(session, contour)


@router.post(
    "/committee/meetings", response_model=RiskMeetingDetailOut, status_code=201, responses=CONFLICT
)
async def create_meeting(
    body: RiskMeetingIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Заседание (дата, протокол, участники — должности/органы без ФИО) и снимок матрицы на
    дату заседания в одной транзакции."""
    return await svc.create_meeting(session, contour, body.model_dump(), user)


@router.get(
    "/committee/meetings/{meeting_id}", response_model=RiskMeetingDetailOut, responses=NOT_FOUND
)
async def get_meeting(
    meeting_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Заседание и его записи K-NNN."""
    return await svc.get_meeting(session, contour, meeting_id)


@router.patch(
    "/committee/meetings/{meeting_id}", response_model=RiskMeetingDetailOut, responses=NOT_FOUND
)
async def patch_meeting(
    meeting_id: int,
    body: RiskMeetingPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Дата, протокол, участники; снимок заседания не меняется."""
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_meeting(session, contour, meeting_id, data, user)


@router.delete(
    "/committee/meetings/{meeting_id}", status_code=204, responses={**NOT_FOUND, **CONFLICT}
)
async def delete_meeting(
    meeting_id: int,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление заседания без записей (снимок остаётся); с записями или как решение по
    риску — 409."""
    await svc.delete_meeting(session, contour, meeting_id, user)
    return Response(status_code=204)


# ---------- записи K-NNN ----------


@router.get("/committee/records", response_model=list[RiskRecordOut])
async def list_records(
    meeting_id: int | None = None,
    risk_code: Annotated[str | None, Query(max_length=10)] = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Записи комитета: зафиксированный приоритет, текущий и на дату снимка заседания."""
    return await svc.list_records(session, contour, meeting_id=meeting_id, risk_code=risk_code)


@router.post(
    "/committee/records", response_model=RiskRecordOut, status_code=201, responses=NOT_FOUND
)
async def create_record(
    body: RiskRecordIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая запись: код K-NNN — следующий после наибольшего; приоритет и зона — по текущей
    оценке риска."""
    return await svc.create_record(session, contour, body.model_dump(), user)


@router.get("/committee/records/{code}", response_model=RiskRecordOut, responses=NOT_FOUND)
async def get_record(
    code: str, contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    return await svc.get_record(session, contour, code)


@router.patch("/committee/records/{code}", response_model=RiskRecordOut, responses=NOT_FOUND)
async def patch_record(
    code: str,
    body: RiskRecordPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка полей записи; смена риска фиксирует приоритет и зону по его текущей оценке."""
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_record(session, contour, code, data, user)


@router.get(
    "/committee/records/{code}/monthly-result-draft",
    response_model=RiskMonthlyDraftOut,
    responses=NOT_FOUND,
)
async def monthly_result_draft(
    code: str, contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Черновик «Результат за месяц» (FR-A-11) из статусов мероприятий записи и её риска:
    выполненные и просроченные — списком. Не сохраняется: текст правится и сохраняется
    PATCH записи (monthly_result)."""
    return await risk_actions.monthly_draft(session, contour, code)


@router.delete("/committee/records/{code}", status_code=204, responses={**NOT_FOUND, **CONFLICT})
async def delete_record(
    code: str,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление записи; решение по риску или связь с мероприятием — 409."""
    await svc.delete_record(session, contour, code, user)
    return Response(status_code=204)
