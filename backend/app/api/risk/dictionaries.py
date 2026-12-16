"""Справочники модуля рисков (FR-M-08): чтение — любая роль, правка — admin
и пользователь (ADR-22); данные — по контуру."""

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.schemas import (
    RiskDictionaryItemIn,
    RiskDictionaryItemOut,
    RiskDictionaryItemPatch,
    RiskDictionaryKind,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_dictionaries as svc

admin = require_edit()
router = APIRouter(prefix="/dictionaries", dependencies=[Depends(require_edit_for_writes)])


@router.get("/{kind}", response_model=list[RiskDictionaryItemOut])
async def list_items(
    kind: RiskDictionaryKind,
    include_archived: bool = False,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Значения справочника по порядку; архивные — с include_archived=true."""
    return await svc.list_items(session, contour, kind, include_archived)


@router.post("/{kind}", response_model=RiskDictionaryItemOut, status_code=201)
async def create_item(
    kind: RiskDictionaryKind,
    body: RiskDictionaryItemIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новое значение; наименование уникально без учёта регистра (иначе 409)."""
    return await svc.create_item(session, contour, kind, body.model_dump(), user)


@router.put("/{kind}/{item_id}", response_model=RiskDictionaryItemOut)
async def update_item(
    kind: RiskDictionaryKind,
    item_id: int,
    body: RiskDictionaryItemPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Наименование, порядок; is_active=false — архивировать, true — восстановить."""
    data = body.model_dump(exclude_unset=True)
    return await svc.update_item(session, contour, kind, item_id, data, user)


@router.delete(
    "/{kind}/{item_id}",
    response_model=RiskDictionaryItemOut,
    responses={409: {"description": "Значение используется: used_by — коды записей"}},
)
async def delete_item(
    kind: RiskDictionaryKind,
    item_id: int,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Удаление = архивирование (is_active=false). Используемое значение — 409, в ответе
    used_by: коды рисков R-NN (для типов мероприятий — M-NNNN, для чек-листа — «№ N»)."""
    return await svc.archive_item(session, contour, kind, item_id, user)
