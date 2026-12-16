from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour
from app.api.schemas import DocumentCatalogItem, OrderPreviewOut
from app.db.session import get_session
from app.services import documents, export

router = APIRouter(tags=["documents"])


def _file(payload: tuple[bytes, str], media_type: str) -> Response:
    data, name = payload
    return Response(
        data,
        media_type=media_type,
        headers={"Content-Disposition": export.content_disposition(name)},
    )


@router.get("/versions/{version_id}/documents/catalog", response_model=list[DocumentCatalogItem])
async def catalog(
    version_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, str]]:
    return documents.catalog(await documents.load_version_data(session, contour, version_id))


@router.get("/versions/{version_id}/documents.zip", response_class=Response)
async def documents_zip(
    version_id: int,
    docs: str | None = Query(
        default=None, max_length=100, description="order,request,result,budget"
    ),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    keys = documents.parse_keys(docs)
    d = await documents.load_version_data(session, contour, version_id)
    return _file(await documents.build_zip(session, d, keys), documents.ZIP_MIME)


@router.get("/versions/{version_id}/documents/order/preview", response_model=OrderPreviewOut)
async def order_preview(
    version_id: int,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return documents.order_preview(await documents.load_version_data(session, contour, version_id))


@router.get("/versions/{version_id}/documents/{key}", response_class=Response)
async def document(
    version_id: int,
    key: documents.DocKey,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    d = await documents.load_version_data(session, contour, version_id)
    spec = documents.SPECS[key]
    media = documents.DOCX_MIME if spec.kind == "docx" else export.XLSX_MIME
    return _file(await documents.build_document(session, d, key), media)
