"""Юридические должности и файл связки с управленческими (спринт 29). Чтение — любая роль
контура, правка — admin и пользователь (ADR-22)."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Path, Query, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit, require_read
from app.api.imports import _read
from app.api.requests import xlsx_response
from app.api.schemas import (
    QUERY_KEYS_MAX,
    JdSections,
    JdTemplateOut,
    JdVersionOut,
    LegalImportOut,
    LegalPositionDetail,
    LegalPositionIn,
    LegalPositionOut,
    LegalPositionPatch,
    LegalUnlinkedOut,
    QueryKey,
)
from app.db.models import User
from app.db.session import get_session
from app.services import documents, export, jd_templates, legal_import, legal_positions

router = APIRouter(prefix="/legal", tags=["legal"])
admin = require_edit()
BIGINT_MAX = 2**63 - 1
# id вне BigInteger — 422 проверки параметра, а не ошибка БД (500)
PositionId = Annotated[int, Path(ge=1, le=BIGINT_MAX)]


@router.post("/imports", response_model=LegalImportOut, status_code=201)
async def upload_links(
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Файл связки .xlsx: строка — юридическая должность (юрлицо, подразделение, должность,
    ставки) и её управленческая (скрытый «Ключ» или «Департамент / Блок / Управленческая
    должность»). Файл главный для связей; ручные должности не деактивируются."""
    data = await _read(file)
    report = await legal_import.import_links(session, contour, file.filename or "", data, user)
    return {"report": report}


@router.get(
    "/imports/template.xlsx",
    response_class=Response,
    dependencies=[Depends(require_read)],
)
async def links_template(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> Response:
    """Шаблон файла связки, заполненный из текущей оргструктуры и юридических должностей."""
    data = await legal_import.template_xlsx(session, contour)
    return xlsx_response((data, legal_import.TEMPLATE_NAME))


@router.get("/positions", response_model=list[LegalPositionOut])
async def list_positions(
    legal_entity: str | None = None,
    subdivision: str | None = None,
    active: bool | None = None,
    management_key: list[QueryKey] | None = Query(None, max_length=QUERY_KEYS_MAX),
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Юридические должности контура со связью и признаками собственной правки содержания ДИ.
    Фильтры — точное совпадение, если параметр передан (пустое подразделение — без
    подразделения); без active — и активные, и неактивные. management_key (можно несколько —
    все ключи слитой должности) — связанные с этими управленческими должностями."""
    return await legal_positions.list_positions(
        session, contour, legal_entity, subdivision, active, management_key
    )


@router.post("/positions", response_model=LegalPositionDetail, status_code=201)
async def create_position(
    body: LegalPositionIn,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Ручная юридическая должность; связь и содержание ДИ — правкой. Такая же (юрлицо,
    подразделение, название) уже есть — 409."""
    return await legal_positions.create(session, contour, body.model_dump(), user)


@router.get("/positions/{id}", response_model=LegalPositionDetail)
async def get_position(
    id: PositionId,
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Карточка: собственная правка содержания ДИ и то, что даёт связанная управленческая
    (suggested)."""
    return await legal_positions.detail(session, contour, id)


@router.patch("/positions/{id}", response_model=LegalPositionDetail)
async def update_position(
    id: PositionId,
    body: LegalPositionPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Название (только у ручных должностей, иначе 409), ставки, связь (management_key — ключ
    должности последней загрузки оргструктуры, иначе 422), правка функций и требований ДИ.
    null снимает значение."""
    return await legal_positions.update(
        session, contour, id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/positions/{id}", status_code=204)
async def delete_position(
    id: PositionId,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаляются только должности, заведённые вручную; из файла связки — 409."""
    await legal_positions.delete(session, contour, id, user)
    return Response(status_code=204)


@router.get("/unlinked", response_model=list[LegalUnlinkedOut])
async def unlinked_positions(
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Управленческие должности текущей оргструктуры без активных юридических."""
    return await legal_positions.unlinked(session, contour)


@router.get("/jd-template", response_model=JdTemplateOut)
async def get_jd_template(
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Текущая версия формы ДИ: разделы и допустимые метки. Первое обращение создаёт версию 1
    из типовой формы."""
    return jd_templates.out(await jd_templates.current(session, contour, with_docx=False))


@router.get("/jd-template.docx", response_class=Response)
async def download_jd_template(
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """DOCX текущей версии формы."""
    row = await jd_templates.current(session, contour)
    return Response(
        row.docx,
        media_type=documents.DOCX_MIME,
        headers={"Content-Disposition": export.content_disposition(row.file_name)},
    )


@router.post("/jd-template", response_model=JdTemplateOut, status_code=201)
async def upload_jd_template(
    file: Annotated[UploadFile, File()],
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая версия формы из .docx (до 5 МБ, в распакованном виде до 20 МБ, XML-часть до 2 МБ;
    только обычные части и связи; без макросов, внешних связей, внедрённых объектов, исправлений
    и меток в кодах полей; метки — только из списка marks). Поля Word, кроме номеров страниц,
    заменяются их текстом; автор, примечания и другие личные свойства документа не сохраняются.
    Тексты разделов остаются прежними."""
    data = await file.read(jd_templates.MAX_DOCX_BYTES + 1)
    row = await jd_templates.upload(session, contour, file.filename or "", data, user)
    return jd_templates.out(row)


@router.put("/jd-template/sections", response_model=JdTemplateOut)
async def put_jd_sections(
    body: JdSections,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Тексты разделов «Общие положения», «Права», «Ответственность» (до 20 000 символов
    каждый): новая версия с прежним DOCX."""
    row = await jd_templates.set_sections(session, contour, body.model_dump(), user)
    return jd_templates.out(row)


@router.get("/jd-template/versions", response_model=list[JdVersionOut])
async def jd_template_versions(
    _: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Версии формы контура от новой к старой."""
    return await jd_templates.versions(session, contour)
