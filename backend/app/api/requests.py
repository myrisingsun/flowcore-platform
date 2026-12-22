import asyncio
from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_read, require_role
from app.api.schemas import (
    CompareOut,
    GroupResultOut,
    PositionResultOut,
    RequestDraftOut,
    RequestIn,
    RequestOut,
    RequestPage,
    RequestStats,
    VersionOut,
)
from app.core.contours import ensure_calc_available
from app.core.errors import AppError
from app.core.logging import get_logger
from app.core.rbac import Role
from app.db.models import User
from app.db.session import get_session
from app.services import calc, compare, documents, export, request_parse, requests
from app.services.params import params_schema
from app.services.requests import RegistryFilter
from app.services.xlsx import MAX_UPLOAD_BYTES

router = APIRouter(tags=["requests"])
log = get_logger(__name__)
writer = require_role(Role.ADMIN, Role.CALC_USER)


@router.get("/params/schema", response_model=dict[str, Any])
async def schema(contour: str = Depends(current_contour)) -> dict[str, Any]:
    ensure_calc_available(contour)  # параметры объекта — часть методики расчёта контура
    return params_schema()


@router.post("/requests", response_model=RequestOut, status_code=201)
async def create_request(
    body: RequestIn,
    user: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    req = await requests.create_request(session, user, contour, body.model_dump())
    return await requests.request_out(session, req)


@router.post("/requests/parse", response_model=RequestDraftOut)
async def parse_request(
    file: Annotated[UploadFile, File(description="Заполненная форма Прил. 2: .docx или .pdf")],
    _: User = Depends(writer),
    contour: str = Depends(current_contour),
) -> dict[str, Any]:
    """Разбор заполненного запроса в черновик формы «Новый запрос»; запрос не создаётся."""
    ensure_calc_available(contour)
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise AppError(413, "Размер файла превышает 10 МБ", title="Файл слишком большой")
    return await asyncio.to_thread(request_parse.parse_request_file, file.filename or "", data)


def registry_filter(
    date_from: date | None = None,
    date_to: date | None = None,
    object: str | None = Query(default=None, max_length=300),
    initiator: str | None = Query(default=None, max_length=300),
    q: str | None = Query(default=None, max_length=300),
) -> RegistryFilter:
    return RegistryFilter(date_from, date_to, object, initiator, q)


def xlsx_response(payload: tuple[bytes, str]) -> Response:
    data, name = payload
    return Response(
        data,
        media_type=export.XLSX_MIME,
        headers={"Content-Disposition": export.content_disposition(name)},
    )


@router.get("/requests", response_model=RequestPage)
async def list_requests(
    f: RegistryFilter = Depends(registry_filter),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await requests.list_requests(session, contour, f, limit, offset)


@router.get("/requests/stats", response_model=RequestStats)
async def request_stats(
    year: int | None = Query(default=None, ge=2000, le=2100),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await requests.request_stats(session, contour, year)


@router.get("/requests/export/xlsx", response_class=Response)
async def export_registry(
    f: RegistryFilter = Depends(registry_filter),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    return xlsx_response(await export.registry_workbook(session, contour, f))


@router.get("/requests/template.docx", response_class=Response)
async def request_template(
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Незаполненная форма запроса на расчёт (Прил. 2) с логотипом контура — для «Загрузить
    форму»; только контур с методикой расчёта."""
    ensure_calc_available(contour)
    brand = await documents.doc_brand(session, contour)
    data = await asyncio.to_thread(documents.blank_request, brand)
    log.info("request_template", extra={"contour": contour, "user_id": str(user.id)})
    name = export.content_disposition(documents.REQUEST_TEMPLATE_NAME)
    return Response(
        data,
        media_type=documents.DOCX_MIME,
        headers={"Content-Disposition": name, "Cache-Control": "no-store"},
    )


@router.get("/requests/{request_id}", response_model=RequestOut)
async def get_request(
    request_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    req = await requests.get_request(session, contour, request_id)
    return await requests.request_out(session, req)


@router.put("/requests/{request_id}", response_model=RequestOut)
async def update_request(
    request_id: int,
    body: RequestIn,
    _: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    req = await requests.update_request(session, contour, request_id, body.model_dump())
    return await requests.request_out(session, req)


@router.post("/requests/{request_id}/copy", response_model=RequestOut, status_code=201)
async def copy_request(
    request_id: int,
    user: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    req = await requests.copy_request(session, user, contour, request_id)
    return await requests.request_out(session, req)


@router.post("/requests/{request_id}/calculate", response_model=VersionOut, status_code=201)
async def calculate(
    request_id: int,
    user: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await calc.calculate_request(session, user, contour, request_id)


@router.get("/requests/{request_id}/versions", response_model=list[VersionOut])
async def versions(
    request_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    return await calc.list_versions(session, contour, request_id)


@router.get("/versions/{version_id}", response_model=VersionOut)
async def get_version(
    version_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await calc.version_out(session, await calc.get_version(session, contour, version_id))


@router.get(
    "/versions/{version_id}/results",
    response_model=list[PositionResultOut] | list[GroupResultOut],
)
async def results(
    version_id: int,
    group_by: Literal["position", "subdivision", "bu"] = "position",
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    return await calc.version_results(session, contour, version_id, group_by)


GroupBy = Literal["position", "subdivision", "bu"]


@router.get("/versions/{version_id}/export/xlsx", response_class=Response)
async def export_version(
    version_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    return xlsx_response(await export.version_workbook(session, contour, version_id))


@router.get("/compare", response_model=CompareOut)
async def compare_versions(
    left: int,
    right: int,
    group_by: GroupBy = "position",
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await compare.compare_versions(session, contour, left, right, group_by)


@router.get("/compare/export/xlsx", response_class=Response)
async def export_compare(
    left: int,
    right: int,
    group_by: GroupBy = "position",
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    return xlsx_response(await export.compare_workbook(session, contour, left, right, group_by))
