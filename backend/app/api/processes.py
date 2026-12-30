from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Path, Query, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit, require_read, require_role
from app.api.requests import xlsx_response
from app.api.schemas import (
    MaturityIn,
    MaturityOut,
    ProcessCreate,
    ProcessDiagramOut,
    ProcessEditOut,
    ProcessImpactOut,
    ProcessItHistoryOut,
    ProcessItIn,
    ProcessItOut,
    ProcessLinkIn,
    ProcessLinkOut,
    ProcessNextNumberOut,
    ProcessNode,
    ProcessNumber,
    ProcessOut,
    ProcessOwnersOut,
    ProcessPatch,
    ProcessPosition,
)
from app.core.errors import AppError
from app.core.rbac import Role
from app.db.models import Process, User
from app.db.session import get_session
from app.services import (
    it_maturity,
    maturity,
    process_diagrams,
    process_edit,
    process_editor,
    process_export,
    process_flows,
    process_import,
    process_links,
    process_owners,
    process_role_sets,
    process_roles,
    process_stages,
    reference,
)
from app.services.export import content_disposition
from app.services.xlsx import MAX_UPLOAD_BYTES

router = APIRouter(prefix="/processes", tags=["processes"])
writer = require_role(Role.ADMIN, Role.CALC_USER)
admin = require_edit()
BIGINT_MAX = 2**63 - 1
# отпечаток (impact.fingerprint, removed_fingerprint) — 16 hex; длиннее не принимается
Fingerprint = Annotated[str, Query(min_length=1, max_length=64)]


def path_number(number: str) -> str:
    """№ БП из пути: «2.7.6.1.» -> «2.7.6.1»; не ASCII-цифры через точку, ведущие нули или
    длиннее 50 символов — 422 (process_import.is_valid_number, как загрузка и создание)."""
    normalized = process_import.normalize_number(number)
    if not process_import.is_valid_number(normalized):
        raise AppError(422, "Некорректный № БП: цифры через точку, например 1.2.3")
    return normalized


Number = Annotated[str, Depends(path_number)]


def _with_level(
    p: Process,
    levels: dict[str, int],
    it: it_maturity.ItState,
    roles: process_roles.RoleView,
    triggers: dict[str, dict[str, Any]],
    stages: dict[str, list[dict[str, int]]],
    role_sets: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    return {
        **ProcessOut.model_validate(p).model_dump(),
        **roles.fields(p),
        "trigger_input": triggers.get(p.number),
        "stages": stages.get(p.number, []),
        "roles": role_sets.get(p.number, []),
        "clarify_fields": process_import.clarify_fields(p),
        "maturity_level": levels.get(p.number),
        **it.fields(p.number),
    }


@router.get("", response_model=list[ProcessOut])
async def list_processes(
    kind: str | None = None,
    business_unit: str | None = None,
    q: str | None = None,
    needs_clarification: bool | None = None,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    rows = await process_import.list_processes(
        session, contour, kind, business_unit, q, needs_clarification
    )
    levels = await maturity.current_levels(session, contour)
    it = await it_maturity.state(session, contour)
    roles = await process_roles.role_view(session, contour, rows)
    triggers = await process_flows.trigger_inputs(session, contour)
    stages = await process_stages.process_intervals(session, contour)
    role_sets = await process_role_sets.process_roles(session, contour)
    return [_with_level(p, levels, it, roles, triggers, stages, role_sets) for p in rows]


@router.post("", response_model=ProcessOut, status_code=201)
async def create_process(
    body: ProcessCreate,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый процесс (admin и пользователь, ADR-23): номер — введённый или следующий свободный
    под родителем (занят — 409, родителя нет — 422), подпроцесс берёт тип родителя. Введённый
    номер с собственной историей (правки, оценки, ИТ-системы процесса, документы) — 409;
    связи рисков, строки ФМ, функции ИТ-систем и связи процессов (входы и выходы) создание
    не запрещают: «разрыв» снимается. Код по карте (ADR-24): поля map_code в теле нет — сервер
    подставляет код по родителю под блокировкой перечня контура (как map_code из GET
    /processes/next-number: процесс в типе — свободная буква, подпроцесс — «префикс.N», иначе
    без кода); поле есть — значение пользователя (null или пустая строка — без кода). Код по
    схеме («А», «А1», «А.1.2»), уже занятый другим процессом контура, — 409 «Код … уже у
    процесса …».
    Заполненные поля — версии в истории правок; в журнале — «created» без значений."""
    # exclude_unset: ключ map_code есть в data, только если он передан в теле (в том числе null)
    p = await process_editor.create_process(
        session, contour, body.model_dump(exclude_unset=True), user
    )
    return await _one(session, contour, p)


# маршруты без {number} объявлены до /{number}, иначе их путь будет принят за номер
@router.get("/next-number", response_model=ProcessNextNumberOut)
async def next_number(
    parent: Annotated[ProcessNumber | None, Query()] = None,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Следующий свободный номер под родителем (без parent — верхний уровень): номера с
    историей (правки, оценки, ИТ, документы, связи, ФМ, риски) пропускаются. Родителя нет — 422.
    map_code — подсказка кода по карте (ADR-24): процесс в типе — свободная буква (в контуре
    без буквенных кодов — null), подпроцесс — «префикс.N» (префикс не определяется — null),
    новый тип — null."""
    number = await process_editor.next_number(session, contour, (parent or "").strip() or None)
    parent_number = process_import.parent_of(number)
    return {
        "parent_number": parent_number,
        "number": number,
        "map_code": await process_editor.suggest_map_code(session, contour, parent_number),
    }


@router.get("/export/xlsx", response_class=Response)
async def export_processes(
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Карта процессов в формате загрузки (ADR-23): лист «Бизнес-процессы» (роли — подписи
    должностей), лист «Входы и выходы» (связи, ADR-25), лист «Должности». Всем ролям, как PDF
    карты (ADR-12); no-store."""
    return xlsx_response(await process_export.processes_xlsx(session, contour, user.id))


@router.get("/tree", response_model=list[ProcessNode])
async def process_tree(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    levels = await maturity.current_levels(session, contour)
    it = await it_maturity.state(session, contour)
    triggers = await process_flows.trigger_inputs(session, contour)
    stages = await process_stages.process_intervals(session, contour)
    role_sets = await process_role_sets.process_roles(session, contour)
    return await process_import.process_tree(
        session,
        contour,
        lambda n: {
            "maturity_level": levels.get(n),
            **it.fields(n),
            "trigger_input": triggers.get(n),
            "stages": stages.get(n, []),
            "roles": role_sets.get(n, []),
        },
    )


@router.get("/owners", response_model=ProcessOwnersOut, response_model_by_alias=True)
async def owners(
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Кто владеет какими процессами: сотрудники должностей-владельцев по последней загрузке
    оргструктуры и несопоставленные владельцы. ФИО и тексты владельцев — всем ролям, no-store;
    в лог — только счётчики."""
    return await process_owners.process_owners(session, contour, user.id)


@router.get("/{number}", response_model=ProcessOut)
async def get_process(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    p = await process_import.get_process(session, contour, number)
    return await _one(session, contour, p)


async def _one(session: AsyncSession, contour: str, p: Process) -> dict[str, Any]:
    levels = await maturity.current_levels(session, contour)
    it = await it_maturity.state(session, contour)
    # подпись «выбрано через Фамилия И.О.» — только в карточке, не в перечне и дереве
    roles = await process_roles.role_view(session, contour, [p], with_via=True)
    triggers = await process_flows.trigger_inputs(session, contour, p.number)
    stages = await process_stages.process_intervals(session, contour, p.number)
    role_sets = await process_role_sets.process_roles(session, contour, p.number)
    return _with_level(p, levels, it, roles, triggers, stages, role_sets)


@router.patch("/{number}", response_model=ProcessOut)
async def edit_process(
    number: Number,
    body: ProcessPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Ручная правка полей карточки, кроме номера, родителя и типа (ADR-14, ADR-15, ADR-23):
    роль — ключ должности последней загрузки оргструктуры контура (null — очистить), свободного
    текста нет; via_person — id строки оргструктуры, если должность выбрана через сотрудника
    (ФИО берётся на сервере). Новая версия — только для изменённых полей; загрузка файла
    правки не сохраняет — файл заменяет карту. Новый код по схеме («А», «А1», «А.1.2»), уже
    занятый другим процессом контура, — 409 «Код … уже у процесса …» (ADR-24).
    trigger_flow_id (ADR-25): id входа этого процесса — он становится триггером, отметка
    с других входов снимается (не вход процесса — 422), null — триггера-входа нет; в истории
    правок не отражается, в журнале — номер связи.
    stages (ADR-45): интервалы этапов заменяют текущие, [] — этапов нет; версия в истории
    правок — номера этапов («2; 4–5»). 422 — тип процессов (уровень 1), конец интервала раньше
    начала, интервалы пересекаются; 404 — этапа нет в контуре.
    roles (ADR-46): набор {role, position_key} заменяет текущий, [] — ролей нет; версия
    в истории правок. 422 — роль owner (владелец — owner_key), тип процессов, должность дважды
    в одной роли, новая должность вне текущей оргструктуры контура."""
    p = await process_edit.edit_process(
        session, contour, number, body.model_dump(exclude_unset=True), user
    )
    return await _one(session, contour, p)


@router.get("/{number}/impact", response_model=ProcessImpactOut)
async def process_impact(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Что затронет удаление ветки: процесс и все процессы с номером «N.…» (fingerprint — для
    ?expected= у DELETE) и записи, которые останутся по номерам (flows — связи с номерами
    ветки: останутся «разрывом»)."""
    return await process_editor.impact(session, contour, number)


@router.delete("/{number}", status_code=204)
async def delete_process(
    number: Number,
    expected: Fingerprint,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление ветки целиком (admin и пользователь, ADR-23): expected — fingerprint из impact,
    состав ветки изменился — 409. Оценки, правки, ИТ, документы, строки ФМ и связи рисков
    остаются по номерам; в УК у рисков — пометка «разрыв»."""
    await process_editor.delete_branch(session, contour, number, expected, user)
    return Response(status_code=204)


@router.get("/{number}/history", response_model=list[ProcessEditOut])
async def edit_history(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Версии ручных правок процесса, новые сверху (значения могут содержать ФИО — no-store)."""
    return await process_edit.history(session, contour, number)


@router.get("/{number}/links", response_model=list[ProcessLinkOut])
async def list_links(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[Any]:
    """Ссылки на нормативные документы и схемы процесса (любая роль контура)."""
    return await process_links.list_links(session, contour, number)


@router.post("/{number}/links", response_model=ProcessLinkOut, status_code=201)
async def add_link(
    number: Number,
    body: ProcessLinkIn,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Any:
    """Новая ссылка (admin и пользователь): http/https, до 50 на процесс; иначе 422 без значения."""
    return await process_links.add_link(session, contour, number, body.model_dump(), user)


@router.delete("/{number}/links/{link_id}", status_code=204)
async def delete_link(
    number: Number,
    link_id: Annotated[int, Path(ge=1, le=BIGINT_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление ссылки (admin и пользователь); ссылка другого процесса или контура — 404."""
    await process_links.delete_link(session, contour, number, link_id, user)
    return Response(status_code=204)


@router.get("/{number}/diagram", response_model=ProcessDiagramOut)
async def get_diagram(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Сведения о схеме процесса (любая роль); нет процесса или схемы — 404."""
    return await process_diagrams.get_meta(session, contour, number)


@router.get("/{number}/diagram/file", response_class=Response)
async def get_diagram_file(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Файл схемы (BPMN или PDF) вложением; подписи внутри могут содержать ФИО — no-store."""
    d = await process_diagrams.get_file(session, contour, number)
    media = "application/xml" if d.kind == "bpmn" else "application/pdf"
    return Response(
        d.content,
        media_type=media,
        headers={
            "Content-Disposition": content_disposition(d.filename),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.post("/{number}/diagram", response_model=ProcessDiagramOut)
async def upload_diagram(
    number: Number,
    file: Annotated[UploadFile, File()],
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Загрузка схемы (admin и пользователь): BPMN с разметкой или PDF до 10 МБ; заменяет
    прежнюю. Тип проверяется по содержимому; ошибки без имени файла."""
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise AppError(413, "Размер файла превышает 10 МБ", title="Файл слишком большой")
    return await process_diagrams.upload(session, contour, number, file.filename or "", data, user)


@router.delete("/{number}/diagram", status_code=204)
async def delete_diagram(
    number: Number,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление схемы (admin и пользователь); нет схемы — 404."""
    await process_diagrams.delete(session, contour, number, user)
    return Response(status_code=204)


@router.get("/{number}/positions", response_model=list[ProcessPosition])
async def process_positions(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Должности-владельцы (сначала) и участники процесса; связь по номеру через строку ФМ."""
    return await reference.process_positions(session, contour, number)


@router.put("/{number}/maturity", response_model=MaturityOut)
async def assess_maturity(
    number: Number,
    body: MaturityIn,
    user: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая оценка зрелости (0–5) — становится текущей; прежние остаются в истории."""
    return await maturity.assess(session, contour, number, body.level, body.comment, user)


@router.get("/{number}/maturity/history", response_model=list[MaturityOut])
async def maturity_history(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Все оценки процесса, новые сверху."""
    return await maturity.history(session, contour, number)


@router.put("/{number}/it", response_model=ProcessItOut)
async def assess_it(
    number: Number,
    body: ProcessItIn,
    user: User = Depends(writer),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая ИТ-оценка процесса (автоматизация 1–5) — становится текущей, прежние остаются
    в истории; набор ИТ-систем заменяется. Системы — только активные системы текущего контура,
    иначе 422."""
    return await it_maturity.assess(
        session, contour, number, body.automation, body.comment, body.it_system_ids, user
    )


@router.get("/{number}/it/history", response_model=list[ProcessItHistoryOut])
async def it_history(
    number: Number,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Все ИТ-оценки процесса, новые сверху (смена набора систем — в журнале, поле systems)."""
    return await it_maturity.history(session, contour, number)
