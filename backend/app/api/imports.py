import asyncio
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ContourAccess, contour_access, current_contour, require_edit
from app.api.requests import xlsx_response
from app.api.schemas import (
    FmImportOut,
    ItSystemImportOut,
    OrgImportOut,
    ProcessImportOut,
    ProcessImportResult,
)
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import OrgImport, ProcessImport, User
from app.db.session import get_session
from app.demo import examples
from app.services import (
    documents,
    export,
    fm_import,
    fm_template,
    it_systems,
    org_import,
    org_template,
    process_import,
)
from app.services.xlsx import MAX_UPLOAD_BYTES

log = get_logger(__name__)
router = APIRouter(prefix="/imports", tags=["imports"])


async def _read(file: UploadFile) -> bytes:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise AppError(413, "Размер файла превышает 10 МБ", title="Файл слишком большой")
    return data


@router.post("/org", response_model=OrgImportOut, status_code=201)
async def upload_org(
    file: Annotated[UploadFile, File()],
    structure_date: Annotated[date | None, Form()] = None,
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> OrgImport:
    data = await _read(file)
    return await org_import.import_org(
        session, contour, file.filename or "", data, user.id, structure_date
    )


@router.get("/org/template.xlsx", response_class=Response)
async def org_template_xlsx(
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Шаблон оргструктуры (ADR-20): последняя загрузка контура в формате импорта, со столбцом
    «Матричное подчинение» и списком должностей. Содержит ФИО, почту и телефон — только admin
    и пользователь (ADR-22), no-store; значения не логируются."""
    response = xlsx_response(await org_template.template_xlsx(session, contour, user.id))
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/org", response_model=list[OrgImportOut])
async def list_org_imports(
    access: ContourAccess = Depends(contour_access), session: AsyncSession = Depends(get_session)
) -> list[OrgImport]:
    """Загрузки оргструктуры контура; report.risk_linking (счётчики, без ФИО) — любой роли."""
    rows = await session.execute(
        select(OrgImport).where(OrgImport.contour == access.contour).order_by(OrgImport.id.desc())
    )
    return list(rows.scalars())


@router.get("/org/{import_id}/report", response_model=OrgImportOut)
async def org_report(
    import_id: int,
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> OrgImport:
    """Отчёт загрузки оргструктуры; report.risk_linking (счётчики, без ФИО) — любой роли."""
    imp = await session.get(OrgImport, import_id)
    if imp is None or imp.contour != access.contour:
        raise AppError(404, "Загрузка не найдена")
    return imp


@router.post("/fm", response_model=FmImportOut, status_code=201)
async def upload_fm(
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> object:
    data = await _read(file)
    return await fm_import.import_fm(session, contour, file.filename or "", data, user.id)


@router.get("/fm/template.xlsx", response_class=Response)
async def fm_template_xlsx(
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Шаблон функциональной матрицы (спринт 54): строки загруженной матрицы, без неё — номера
    и должности контура; номеров нет — только шапка."""
    response = xlsx_response(await fm_template.template_xlsx(session, contour, user.id))
    response.headers["Cache-Control"] = "no-store"
    return response


@router.post("/processes", response_model=ProcessImportResult, status_code=201)
async def upload_processes(
    file: Annotated[UploadFile, File()],
    response: Response,
    dry_run: Annotated[bool, Query()] = False,
    confirm_removed: Annotated[str | None, Query(max_length=64)] = None,
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Загрузка перечня процессов (ADR-23): файл заменяет карту — применяется разница
    (новые, изменённые, удалённые), столбца нет — значения поля сохраняются, ошибка в ячейке —
    значение не меняется (warnings). dry_run=true — предпросмотр: 200, тот же отчёт без записи
    (id = null) и removed_fingerprint. Загрузка с удалениями — только с confirm_removed =
    removed_fingerprint предпросмотра: удаляемые номера другие (или параметра нет) — 409,
    ничего не записано; без удалений параметр не нужен. Лист «Входы и выходы» (ADR-25)
    заменяет связи контура после процессов (report.flows): листа нет — связи не тронуты;
    ошибка в строке листа — связи не применяются и не удаляются, процессы загружаются;
    номер вне перечня — связь сохраняется «разрывом»; удаляемые связи входят
    в removed_fingerprint. Лист «Контрольные точки» (ADR-28) — так же, после связей
    (report.control_points): заменяет привязки точек к процессам, справочник точек только
    пополняется и обновляется; удаляемые привязки входят в removed_fingerprint. Лист
    «Условия» (ADR-29) обрабатывается первым и только пополняет справочник условий
    (report.conditions); столбец «Условия» листов «Бизнес-процессы» и «Входы и выходы»
    задаёт условия процессов и связей (столбца нет — условия сохраняются, conditions
    в kept_columns; ошибка в ячейке процесса — предупреждение, в строке связи — связи
    не применяются). Лист «Роли» (ADR-46) заменяет роли процессов карты (report.roles);
    снимаемые роли входят в removed_fingerprint."""
    data = await _read(file)
    out = await process_import.import_processes(
        session,
        contour,
        file.filename or "",
        data,
        user.id,
        dry_run=dry_run,
        confirm_removed=confirm_removed,
    )
    if dry_run:
        response.status_code = 200
    return out


@router.get("/processes", response_model=list[ProcessImportOut])
async def list_process_imports(
    access: ContourAccess = Depends(contour_access), session: AsyncSession = Depends(get_session)
) -> list[ProcessImport]:
    """Загрузки перечня процессов контура; report.risk_linking (счётчики и номера процессов,
    без ФИО) — любой роли контура."""
    rows = await session.execute(
        select(ProcessImport)
        .where(ProcessImport.contour == access.contour)
        .order_by(ProcessImport.id.desc())
    )
    return list(rows.scalars())


@router.post("/it-systems", response_model=ItSystemImportOut, status_code=201)
async def upload_it_systems(
    file: Annotated[UploadFile, File()],
    user: User = Depends(require_edit()),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Справочник ИТ-систем из .xlsx (колонки по заголовкам: «Наименование», «Производитель/
    Вендор», «Тип», «Описание», «Владелец», «Процессы» — № БП через «;» или «,»). Сверка по
    наименованию: новые создаются, найденные обновляются; «Процессы» задают касание
    функционала целиком."""
    data = await _read(file)
    return await it_systems.import_systems(session, contour, file.filename or "", data, user)


@router.get("/it-systems/template", response_class=Response)
async def it_systems_template(_: str = Depends(current_contour)) -> Response:
    """Шаблон .xlsx для импорта справочника ИТ-систем (шапка и лист «Как заполнять»)."""
    book = await asyncio.to_thread(
        export.it_systems_template, it_systems.TEMPLATE_HEADERS, it_systems.SHEET
    )
    return xlsx_response(book)


@router.get("/examples/{kind}", response_class=Response)
async def example_file(
    kind: examples.ExampleKind,
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Пример файла загрузки с вымышленными данными (спринт 54) — любая роль контура. Из
    настроек контура берутся только название организации и логотип — для формы запроса;
    остальные данные контура не читаются. Нет примера для контура (матрица и запрос в УК) — 404."""
    brand = await documents.doc_brand(session, access.contour)
    data, name, media = await asyncio.to_thread(examples.build, access.contour, kind, brand)
    log.info(
        "import_example",
        extra={
            "contour": access.contour,
            "user_id": str(access.user.id),
            "kind": kind,
            "size": len(data),
        },
    )
    return Response(
        data,
        media_type=media,
        headers={
            "Content-Disposition": export.content_disposition(name),
            "Cache-Control": "no-store",
        },
    )
