"""Справочники увязки (спринт 19): ВНД, юрлица, объекты. Чтение — любая роль, правка — admin
и пользователь (ADR-22); данные — по контуру."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    DB_ID_MAX,
    RiskLegalEntityFullOut,
    RiskLegalEntityIn,
    RiskLegalEntityPatch,
    RiskObjectIn,
    RiskObjectOut,
    RiskObjectPatch,
    RiskVndIn,
    RiskVndOut,
    RiskVndPatch,
    VndStatus,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_references as svc

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Не найдено в контуре"}}
IN_USE = {409: {"description": "Используется (used_by) / наименование или код заняты"}}
Id = Annotated[int, Path(ge=1, le=DB_ID_MAX)]


# ---------- ВНД ----------


@router.get("/vnd", response_model=list[RiskVndOut])
async def list_vnd(
    status: VndStatus | None = None,
    process_number: Annotated[str | None, Query(max_length=50)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Реестр ВНД: регламенты из колонки V книги (referenced), пункты плана разработки
    (to_develop) и заведённые вручную; связанные риски."""
    return await svc.list_vnd(session, contour, status, process_number, q)


@router.post("/vnd", response_model=RiskVndOut, status_code=201, responses=IN_USE)
async def create_vnd(
    body: RiskVndIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый ВНД: код уникален в контуре (409), процесс — номер «№ БП»."""
    return await svc.create_vnd(session, contour, body.model_dump(), user)


@router.patch("/vnd/{vnd_id}", response_model=RiskVndOut, responses={**NOT_FOUND, **IN_USE})
async def patch_vnd(
    vnd_id: Id,
    body: RiskVndPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_vnd(session, contour, vnd_id, data, user)


@router.delete("/vnd/{vnd_id}", status_code=204, responses={**NOT_FOUND, **IN_USE})
async def delete_vnd(
    vnd_id: Id,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление неиспользуемого ВНД; связанный с рисками или мероприятиями — 409
    (перевести в статус archived)."""
    await svc.delete_vnd(session, contour, vnd_id, user)
    return Response(status_code=204)


# ---------- юрлица ----------


@router.post(
    "/legal-entities", response_model=RiskLegalEntityFullOut, status_code=201, responses=IN_USE
)
async def create_entity(
    body: RiskLegalEntityIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новое юрлицо (основная организация контура или объектовое): наименование уникально (409)."""
    return await svc.create_entity(session, contour, body.model_dump(), user)


@router.patch(
    "/legal-entities/{entity_id}",
    response_model=RiskLegalEntityFullOut,
    responses={**NOT_FOUND, **IN_USE},
)
async def patch_entity(
    entity_id: Id,
    body: RiskLegalEntityPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Наименование, порядок, коэффициент, активность (is_active=false — архив)."""
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_entity(session, contour, entity_id, data, user)


@router.delete("/legal-entities/{entity_id}", status_code=204, responses={**NOT_FOUND, **IN_USE})
async def delete_entity(
    entity_id: Id,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление неиспользуемого юрлица; используемое — 409 (архивировать)."""
    await svc.delete_entity(session, contour, entity_id, user)
    return Response(status_code=204)


# ---------- объекты ----------


@router.get("/objects", response_model=list[RiskObjectOut])
async def list_objects(
    legal_entity_id: Annotated[int | None, Query(ge=1, le=DB_ID_MAX)] = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Объекты юрлиц: адрес, тип фонда, площадь МОП."""
    return await svc.list_objects(session, contour, legal_entity_id)


@router.post("/objects", response_model=RiskObjectOut, status_code=201, responses=IN_USE)
async def create_object(
    body: RiskObjectIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await svc.create_object(session, contour, body.model_dump(), user)


@router.patch(
    "/objects/{object_id}", response_model=RiskObjectOut, responses={**NOT_FOUND, **IN_USE}
)
async def patch_object(
    object_id: Id,
    body: RiskObjectPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_object(session, contour, object_id, data, user)


@router.delete("/objects/{object_id}", status_code=204, responses=NOT_FOUND)
async def delete_object(
    object_id: Id,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    await svc.delete_object(session, contour, object_id, user)
    return Response(status_code=204)
