from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit
from app.api.schemas import (
    QUERY_KEYS_MAX,
    OrgChartOut,
    OrgPersonOut,
    OrgPositionsTreeOut,
    OrgSubordinationOut,
    QueryKey,
)
from app.db.session import get_session
from app.services import org_people, org_subordination, orgchart

router = APIRouter(tags=["orgchart"])


# response_model_exclude_unset: без with_names поля head.fio и employees не заполняются
# и в JSON их нет; без with_contacts (или без with_names) нет полей email и phone
@router.get("/orgchart", response_model=OrgChartOut, response_model_exclude_unset=True)
async def get_orgchart(
    response: Response,
    import_id: int | None = None,
    department: str | None = None,
    overlay_version_id: int | None = None,
    with_names: bool = False,
    with_contacts: bool = False,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """ФИО (with_names, ADR-07) и контакты (with_contacts, ADR-16) доступны любой
    аутентифицированной роли. with_contacts действует только вместе с with_names: без ФИО
    флаг игнорируется (with_contacts=false в ответе). Ответ с любым из флагов — no-store."""
    if with_names or with_contacts:
        response.headers["Cache-Control"] = "no-store"
    return await orgchart.build_orgchart(
        session, contour, import_id, department, overlay_version_id, with_names, with_contacts
    )


@router.get("/orgchart/subordination", response_model=OrgSubordinationOut)
async def get_subordination(
    key: list[QueryKey] = Query(..., max_length=QUERY_KEYS_MAX),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Административное и матричное подчинение должности последней загрузки оргструктуры
    контура — по всем ключам слитой должности (ADR-19). Любая аутентифицированная роль; без
    ФИО. Нет загрузки или должности — 404."""
    chart = await orgchart.build_orgchart(session, contour, None, None, None, False)
    return org_subordination.subordination(chart, key)


@router.get(
    "/orgchart/positions-tree",
    response_model=OrgPositionsTreeOut,
    response_model_by_alias=True,
    dependencies=[Depends(require_edit())],
)
async def positions_tree(
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Дерево должностей последней загрузки оргструктуры контура «департамент → блок →
    должность (сотрудники)» — выбор роли процесса (ADR-15). Только admin и пользователь
    (ADR-22); ответ no-store (NO_STORE_PREFIXES), ФИО не логируются."""
    return await orgchart.positions_tree(session, contour)


@router.get(
    "/orgchart/people",
    response_model=list[OrgPersonOut],
    dependencies=[Depends(require_edit())],
)
async def search_people(
    q: str = Query("", max_length=100),
    limit: int = Query(20, ge=1, le=org_people.MAX_LIMIT),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Сотрудники текущей оргструктуры контура по ФИО или должности — для полей процесса
    (ADR-14). Только admin и пользователь (ADR-22); ответ no-store (NO_STORE_PREFIXES),
    строка поиска не логируется."""
    return await org_people.search_people(session, contour, q, limit)
