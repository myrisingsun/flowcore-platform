"""Мероприятия и контроль исполнения (спринт 20, FR-A-01…08, 10): реестр исполнения,
карточка, создание, правка, статусы, перенос срока, «Неназначенные», массовое назначение,
слияние дублей, доказательства, задачи владельцу, «Мои задачи».
Чтение — любая роль, правка — admin и пользователь (ADR-22); контуры модуля — risk_module."""

from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes, require_read
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    ActionOrigin,
    ActionStatus,
    QCode,
    QKey,
    RiskActionBulkIn,
    RiskActionBulkOut,
    RiskActionCardOut,
    RiskActionIn,
    RiskActionListOut,
    RiskActionMergeIn,
    RiskActionPatch,
    RiskActionStatusIn,
    RiskEvidenceLinkIn,
    RiskEvidenceOut,
    RiskJournalEntryOut,
    RiskMyTasksOut,
    RiskRescheduleIn,
    RiskTaskOut,
    RiskTaskPatch,
    RiskUnassignedGroupOut,
    ZoneCode,
)
from app.core.errors import AppError
from app.db.models import User
from app.db.session import get_session
from app.services import risk_actions as svc
from app.services import risk_evidence

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Мероприятие не найдено в контуре"}}
CONFLICT = {409: {"description": "Мероприятие слито с другим / удаление недоступно"}}
NO_STORE = {"Cache-Control": "no-store"}
IntList = Annotated[list[int] | None, Query(max_length=100)]
KeyList = Annotated[list[QKey] | None, Query(max_length=100)]
CodeList = Annotated[list[QCode] | None, Query(max_length=100)]
SORT = r"^-?(code|due_plan|status|transfers|overdue_days|updated_at)$"
PAGE_DEFAULT, PAGE_MAX = 500, 5000


def action_filters(
    status: Annotated[list[ActionStatus] | None, Query(max_length=6)] = None,
    overdue: Annotated[bool | None, Query(description="Просрочено (вычисляемый признак)")] = None,
    responsible: Annotated[
        list[QKey] | None, Query(max_length=100, description="Должность ответственного")
    ] = None,
    has_responsible: bool | None = None,
    subdivision_id: Annotated[
        list[int] | None,
        Query(max_length=100, description="Подразделение должности ответственного"),
    ] = None,
    legal_entity_id: Annotated[
        list[int] | None,
        Query(
            max_length=100,
            description="Юрлицо мероприятия (без отметок — по применимости его рисков)",
        ),
    ] = None,
    zone: Annotated[
        list[ZoneCode] | None, Query(max_length=4, description="Наиболее строгая зона рисков")
    ] = None,
    origin: Annotated[list[ActionOrigin] | None, Query(max_length=4)] = None,
    risk_code: CodeList = None,
    owner_position_key: KeyList = None,
    frequent_transfers: bool | None = None,
    merged: Literal["exclude", "include", "only"] = "exclude",
    q: Annotated[str | None, Query(max_length=200, description="Поиск по коду и названию")] = None,
    sort: Annotated[str, Query(pattern=SORT)] = "code",
    limit: Annotated[
        int, Query(ge=1, le=PAGE_MAX, description="Размер страницы (total — всего после фильтров)")
    ] = PAGE_DEFAULT,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    return dict(locals())


@router.get("/actions", response_model=RiskActionListOut)
async def list_actions(
    filters: dict[str, Any] = Depends(action_filters),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Реестр исполнения (FR-A-10): фильтры (повторяющиеся параметры — «или», разные —
    «и»), показатели по отфильтрованному набору (доля в срок, просрочено, без
    ответственного, среднее число переносов). Слитые меры скрыты (merged=include|only)."""
    return await svc.list_actions(session, contour, filters)


@router.post("/actions", response_model=RiskActionCardOut, status_code=201)
async def create_action(
    body: RiskActionIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новое мероприятие (ручной ввод): код M-NNNN — следующий после наибольшего."""
    code = await svc.create_action(session, contour, body.model_dump(exclude_unset=True), user)
    return await svc.get_card(session, contour, code)


@router.get("/actions/unassigned", response_model=list[RiskUnassignedGroupOut])
async def unassigned(
    owner_position_key: KeyList = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """«Неназначенные» (FR-A-03): мероприятия «Не назначено» по должности владельца риска,
    крупные группы сверху."""
    return await svc.unassigned(session, contour, owner_position_key)


@router.post("/actions/bulk-assign", response_model=RiskActionBulkOut)
async def bulk_assign(
    body: RiskActionBulkIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Массовое назначение ответственного и срока (≤ 200) одной транзакцией: ошибка у любой
    меры — 422 со списком, ничего не меняется; журнал — на каждое изменение."""
    return await svc.bulk_assign(session, contour, body.model_dump(exclude_unset=True), user)


@router.post("/actions/merge", response_model=RiskActionCardOut)
async def merge(
    body: RiskActionMergeIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Слияние дублей: остаётся мера-приёмник со всеми связями с рисками; источники
    помечены слитыми (не удаляются), повторная загрузка книги относит их связи к
    приёмнику."""
    code = await svc.merge(session, contour, body.model_dump(), user)
    return await svc.get_card(session, contour, code)


@router.get("/actions/{code}", response_model=RiskActionCardOut, responses=NOT_FOUND)
async def get_action(
    code: str, contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Карточка мероприятия: поля, переносы срока, контроль рисков, допустимые переходы."""
    return await svc.get_card(session, contour, code)


@router.patch(
    "/actions/{code}", response_model=RiskActionCardOut, responses={**NOT_FOUND, **CONFLICT}
)
async def patch_action(
    code: str,
    body: RiskActionPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка полей; назначение ответственного и срока переводит «Не назначено» в
    «Запланировано». Смена назначенного срока — 422 (перенос — …/reschedule)."""
    await svc.patch_action(session, contour, code, body.model_dump(exclude_unset=True), user)
    return await svc.get_card(session, contour, code)


@router.delete("/actions/{code}", status_code=204, responses={**NOT_FOUND, **CONFLICT})
async def delete_action(
    code: str,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление мероприятия ручного ввода (с доказательствами); из книги — 409 (отмена
    с причиной)."""
    keys = await svc.delete_action(session, contour, code, user)
    await risk_evidence.remove_files(contour, keys)
    return Response(status_code=204)


@router.post(
    "/actions/{code}/status", response_model=RiskActionCardOut, responses={**NOT_FOUND, **CONFLICT}
)
async def change_status(
    code: str,
    body: RiskActionStatusIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Перевод статуса по допустимым переходам (allowed_transitions карточки). Подтверждение
    всех мер риска ставит владельцу задачу «Переоценить риск»."""
    await svc.change_status(session, contour, code, body.model_dump(exclude_unset=True), user)
    return await svc.get_card(session, contour, code)


@router.post(
    "/actions/{code}/reschedule",
    response_model=RiskActionCardOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def reschedule(
    code: str,
    body: RiskRescheduleIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Перенос срока с причиной (FR-A-05): история и счётчик переносов; с третьего —
    frequent_transfers."""
    await svc.reschedule(session, contour, code, body.model_dump(), user)
    return await svc.get_card(session, contour, code)


@router.get(
    "/actions/{code}/journal", response_model=list[RiskJournalEntryOut], responses=NOT_FOUND
)
async def journal(
    code: str,
    limit: Annotated[int, Query(ge=1, le=5000)] = 1000,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Журнал мероприятия, новые сверху."""
    return await svc.journal(session, contour, code, limit)


# ---------- доказательства ----------


@router.post(
    "/actions/{code}/evidence",
    response_model=RiskEvidenceOut,
    status_code=201,
    responses={**NOT_FOUND, **CONFLICT, 413: {"description": "Файл больше 20 МБ"}},
)
async def upload_evidence(
    code: str,
    file: Annotated[UploadFile, File()],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Файл-доказательство ≤ 20 МБ: PDF, DOCX, XLSX, PNG, JPG (тип по содержимому должен
    совпадать с расширением; офисные — без макросов)."""
    data = await file.read(risk_evidence.MAX_EVIDENCE_BYTES + 1)
    if len(data) > risk_evidence.MAX_EVIDENCE_BYTES:
        raise AppError(413, "Размер файла превышает 20 МБ", title="Файл слишком большой")
    return await risk_evidence.upload(session, contour, code, file.filename or "", data, user)


@router.post(
    "/actions/{code}/evidence/link",
    response_model=RiskEvidenceOut,
    status_code=201,
    responses={**NOT_FOUND, **CONFLICT},
)
async def add_link(
    code: str,
    body: RiskEvidenceLinkIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Ссылка вместо файла (например, документ в 1С:Документооборот)."""
    return await risk_evidence.add_link(session, contour, code, body.model_dump(), user)


@router.get(
    "/actions/{code}/evidence/{evidence_id}",
    responses={
        **NOT_FOUND,
        200: {"content": {"application/octet-stream": {}}, "description": "Файл"},
    },
    response_class=Response,
)
async def download_evidence(
    code: str,
    evidence_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Файл доказательства: Content-Disposition attachment, Cache-Control no-store."""
    data, name, content_type = await risk_evidence.download(session, contour, code, evidence_id)
    # имя — с маскированными ФИО (download), ASCII-вариант — только печатные символы
    plain = risk_evidence.ascii_name(name)
    disposition = f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(name, safe='')}"
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Content-Disposition": disposition,
            "X-Content-Type-Options": "nosniff",
            **NO_STORE,
        },  # fmt: skip
    )


@router.delete(
    "/actions/{code}/evidence/{evidence_id}",
    status_code=204,
    responses={**NOT_FOUND, **CONFLICT},
)
async def delete_evidence(
    code: str,
    evidence_id: int,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление доказательства (файл удаляется с диска)."""
    await risk_evidence.remove(session, contour, code, evidence_id, user)
    return Response(status_code=204)


# ---------- задачи и «Мои задачи» ----------


@router.get("/tasks", response_model=list[RiskTaskOut])
async def list_tasks(
    status: Literal["open", "done", "cancelled"] | None = None,
    risk_code: Annotated[str | None, Query(max_length=10)] = None,
    limit: Annotated[int, Query(ge=1, le=PAGE_MAX)] = PAGE_DEFAULT,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Задачи владельцам рисков («Переоценить риск»), новые сверху (не больше limit)."""
    return await svc.list_tasks(session, contour, status, risk_code, limit)


@router.patch(
    "/tasks/{task_id}",
    response_model=RiskTaskOut,
    responses={404: {"description": "Задача не найдена"}, 409: {"description": "Закрыта"}},
)
async def patch_task(
    task_id: int,
    body: RiskTaskPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Закрытие задачи вручную (переоценка риска закрывает её сама)."""
    return await svc.patch_task(session, contour, task_id, body.model_dump(), user)


@router.get("/my-tasks", response_model=RiskMyTasksOut)
async def my_tasks(
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """«Мои задачи» (FR-A-08): мои мероприятия, мои риски, ждущие действия — по должностям,
    на которые назначен пользователь; без назначений — всё (scope=all)."""
    return await svc.my_tasks(session, contour, user)
