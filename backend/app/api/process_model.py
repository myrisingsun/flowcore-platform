"""Процессная модель: связи процессов — входы и выходы (спринт 35, ADR-25), контрольные
точки (спринт 38, ADR-28), условия и сценарии (спринт 39, ADR-29), выходы процессов и их
распределение по последователям (спринт 43, ADR-33), справочники «Документы и информация»
и «Внешние стороны» (спринт 45, ADR-35), этапы и гейты (спринт 56, ADR-45),
роли процессов (спринт 57, ADR-46), дерево структуры для сетки (спринт 60, ADR-48),
выгрузка матрицы RACI (спринт 61, ADR-48).

Чтение — любая роль контура, изменение — admin и пользователь (require_edit_for_writes на
роутере). Названия, описания, примечания и внешние стороны — свободные тексты: ответы
no-store (app.main.NO_STORE_PREFIXES), в текстах ошибок — только номера процессов и
счётчики."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, File, Path, Query, Response, UploadFile
from pydantic import AfterValidator, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit_for_writes, require_read
from app.api.processes import Number, path_number
from app.api.requests import xlsx_response
from app.api.schemas import (
    ArtifactIn,
    ArtifactOut,
    ArtifactPatch,
    ConditionImpactOut,
    ConditionIn,
    ConditionOut,
    ConditionPatch,
    ConditionValueIn,
    ConditionValueOut,
    ControlPointIn,
    ControlPointOut,
    ControlPointPatch,
    DictionaryImportOut,
    DistributionIn,
    FlowCreate,
    FlowOut,
    FlowPatch,
    GateArtifactsIn,
    GateIn,
    GateOut,
    GatePatch,
    LinkIn,
    MergeIn,
    MergeOut,
    OutputCreate,
    OutputOut,
    OutputPatch,
    PartyIn,
    PartyOut,
    PartyPatch,
    ProcessConditionsIn,
    ProcessConditionsOut,
    ProcessModelOut,
    ProcessPointOut,
    ProcessPointsIn,
    ProcessStructureOut,
    RolesFillOut,
    ScenarioIn,
    ScenarioOut,
    ScenarioPatch,
    StageImpactOut,
    StageIn,
    StageOrderIn,
    StageOut,
    StagePatch,
)
from app.core.errors import AppError
from app.db.models import User
from app.db.session import get_session
from app.domain.raci import Level, RowsMode
from app.services import (
    control_points,
    dictionary_import,
    orgchart,
    process_conditions,
    process_dictionaries,
    process_flows,
    process_outputs,
    process_role_sets,
    process_stages,
    raci_export,
)
from app.services.xlsx import MAX_UPLOAD_BYTES

router = APIRouter(
    prefix="/process-model",
    tags=["process-model"],
    dependencies=[Depends(require_edit_for_writes)],
)
FlowIdPath = Annotated[int, Path(alias="id", ge=1, le=2**63 - 1)]
PointIdPath = Annotated[int, Path(alias="id", ge=1, le=2**63 - 1)]
IdPath = Annotated[int, Path(alias="id", ge=1, le=2**63 - 1)]


def _source(source: str) -> str:
    return path_number(source)


def _target(target: str) -> str:
    return path_number(target)


# участник матрицы RACI (ADR-49): b:<блок>, d:<блок>|<направление> (id направления бывает пустым),
# p:<ключ должности>; управляющие символы — как в PositionKey
_TEXT = r"[^\x00-\x08\x0b\x0c\x0e-\x1f]"
Participant = Annotated[
    str, Field(max_length=610, pattern=rf"^(b:{_TEXT}+|d:{_TEXT}+\|{_TEXT}*|p:{_TEXT}+)$")
]


def _no_repeats(who: list[str] | None) -> list[str] | None:
    if who and len(set(who)) != len(who):
        raise ValueError("Участник указан дважды")  # без значения: это тексты оргструктуры
    return who


Source = Annotated[str, Depends(_source)]
Target = Annotated[str, Depends(_target)]


@router.get("", response_model=ProcessModelOut)
async def process_model(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Связи контура по порядку (sort, id): источник, получатель, название, примечание,
    триггер, признаки «разрыва» (номер указан, процесса нет в перечне). Справочник
    контрольных точек (sort, id) с числом привязок и привязки точек к процессам (порядок
    номеров, затем sort, id). Справочник условий (sort, id; значения — sort, id) с числами
    использования, условия процессов (порядок номеров) и сценарии (sort, id); условия связей
    — condition_value_ids у связей. Выходы процессов (порядок номеров, затем sort, id);
    передача выхода — output_id у связи. Справочники «Документы и информация» и «Внешние
    стороны» (sort, id); ссылки — artifact_id у выхода и связи, source_party_id /
    target_party_id у связи. Этапы проекта и гейты по порядку, артефакты — у гейта; этапы
    процессов (порядок номеров). Роли процессов — исполняет, участвует, информируется; тексты
    ролей содержат ФИО. owners_missing — процессы, чей владелец не найден в текущей
    оргструктуре."""
    return {
        "flows": await process_flows.list_flows(session, contour),
        "outputs": await process_outputs.list_outputs(session, contour),
        "artifacts": await process_dictionaries.list_artifacts(session, contour),
        "parties": await process_dictionaries.list_parties(session, contour),
        "control_points": await control_points.list_points(session, contour),
        "process_points": await control_points.list_links(session, contour),
        "conditions": await process_conditions.list_conditions(session, contour),
        "process_conditions": await process_conditions.list_process_conditions(session, contour),
        "scenarios": await process_conditions.list_scenarios(session, contour),
        "stages": await process_stages.list_stages(session, contour),
        "gates": await process_stages.list_gates(session, contour),
        "process_stages": await process_stages.list_process_stages(session, contour),
        "process_roles": await process_role_sets.list_process_roles(session, contour),
        "owners_missing": await process_role_sets.list_owners_missing(session, contour),
    }


@router.get("/structure", response_model=ProcessStructureOut)
async def process_structure(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Управленческая структура контура для сетки «Этапы и гейты»: блок → направление →
    должность с ФИО (ADR-07) или признаком вакансии. Любая роль контура, без почты и телефона.
    keys должности — все её ключи: по ним соединяются роли, владельцы и ответственные из
    GET /process-model и /processes. Оргструктуры нет — import = null, blocks пуст."""
    return await orgchart.management_tree(session, contour)


@router.get("/raci.xlsx", response_class=Response)
async def raci_xlsx(
    level: Annotated[Level, Query(description="Столбцы: блок, направление или должность")],
    scenario_id: Annotated[int | None, Query(ge=1, le=2**63 - 1)] = None,
    value_ids: Annotated[
        list[Annotated[int, Field(ge=1, le=2**63 - 1)]] | None,
        Query(description="Значения условий без сценария; параметр повторяется"),
    ] = None,
    show_empty: Annotated[bool, Query(description="Со столбцами без ролей")] = False,
    who: Annotated[
        list[Participant] | None,
        Query(
            max_length=30,
            description="Участники — узлы оргструктуры, параметр повторяется, до 30 без повторов: "
            "`b:<блок>`, `d:<блок>|<направление>`, `p:<ключ должности>`; id — из "
            "GET /process-model/structure. Нет параметра — вся структура",
        ),
        AfterValidator(_no_repeats),
    ] = None,
    all_rows: Annotated[
        bool,
        Query(description="С участниками: и процессы, где у них нет роли. Без who не действует"),
    ] = False,
    rows: Annotated[
        RowsMode, Query(description="Строки: процессы, по этапам, этапы и гейты с документами")
    ] = "processes",
    stage: Annotated[
        Annotated[int, Field(ge=1, le=2**63 - 1)] | Literal["none"] | None,
        Query(description="id этапа или `none` — «Без этапа»; с rows=processes не действует"),
    ] = None,
    user: User = Depends(require_read),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Матрица RACI в Excel — строки и столбцы как на экране при том же уровне, сценарии,
    участниках и флажках; у должностей — с ФИО (ADR-07). Любая роль контура. who — отмеченный
    узел раскрывается до level, узел этого уровня или глубже — сам столбец; строки — процессы,
    где у участников есть роль. Участник, которого нет в оргструктуре, пропускается; не найден
    ни один — файл с пояснением. rows=stages — процесс под каждым своим этапом, rows=gates — ещё
    гейты и их обязательные в сценарии документы с ролями процесса-источника; итоги считают
    каждый процесс один раз. 422: неизвестный уровень или вид строк, неверный этап, сценарий
    вместе со значениями, значение или условие дважды; больше 30 участников, неверный формат или
    повтор; 404 — сценария, значения или этапа нет в контуре."""
    return xlsx_response(
        await raci_export.raci_xlsx(
            session,
            contour,
            user.id,
            level,
            scenario_id,
            value_ids or [],
            show_empty,
            who or [],
            all_rows,
            rows,
            stage,
        )
    )


@router.post("/roles/fill-from-matrix", response_model=RolesFillOut)
async def fill_roles(
    dry_run: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """«Участвует» — участникам функциональной матрицы, у которых в процессе ещё нет роли
    (владелец — тоже роль). Прежние роли не меняются, повторный запуск ничего не добавляет.
    dry_run — предпросмотр без записи; применение считает заново. Контур, где матрица
    не связана с должностями (УК), — 422."""
    return await process_role_sets.fill_from_matrix(session, contour, user, dry_run)


@router.post("/flows", response_model=FlowOut, status_code=201)
async def create_flow(
    body: FlowCreate,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая связь. 422: на стороне номер и текст вместе; ни один конец не процесс; концы
    совпадают; процесса нет в перечне; конец — тип (уровень 1), предок или потомок другого
    конца; у процесса уже 200 связей или в контуре уже 5000; триггер без процесса-получателя;
    значение условия дважды. 404 — значения условия нет в контуре. 409 — такая связь
    (те же концы и название без учёта регистра и пробелов) уже есть. is_trigger — отметка
    переносится с другого входа получателя."""
    return await process_flows.create_flow(
        session, contour, body.model_dump(exclude_unset=True), user
    )


@router.patch("/flows/{id}", response_model=FlowOut)
async def update_flow(
    flow_id: FlowIdPath,
    body: FlowPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка связи: переданные поля заменяются. Проверяются только изменённые концы — связь
    с «разрывом» остаётся редактируемой. Получатель сменён или убран без is_trigger в теле —
    отметка триггера переносится на новый процесс-получатель, без него снимается. Связи нет
    в контуре — 404. condition_value_ids: null или нет ключа — без изменений, [] — без
    условий."""
    return await process_flows.update_flow(
        session, contour, flow_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/flows/{id}", status_code=204)
async def delete_flow(
    flow_id: FlowIdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление связи вместе с её условиями; связи нет в контуре — 404."""
    await process_flows.delete_flow(session, contour, flow_id, user)
    return Response(status_code=204)


@router.post("/outputs", response_model=OutputOut, status_code=201)
async def create_output(
    body: OutputCreate,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый выход процесса. targets — процессы-получатели: связь создаётся, передача без
    названия у пары заменяется передачей выхода; external — внешние получатели. 422:
    процесса нет в перечне или это тип; пустое название; у процесса уже 100 выходов;
    получатель — тот же процесс, тип, предок или потомок, нет в перечне; у процесса уже 200
    связей или в контуре 5000. 409 — такой выход у процесса уже есть."""
    return await process_outputs.create_output(session, contour, body.model_dump(), user)


@router.patch("/outputs/{id}", response_model=OutputOut)
async def rename_output(
    output_id: IdPath,
    body: OutputPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Переименование выхода вместе с названием его передач. 404 — выхода нет в контуре;
    409 — название занято у процесса."""
    return await process_outputs.rename_output(session, contour, output_id, body.name, user)


@router.delete("/outputs/{id}", status_code=204)
async def delete_output(
    output_id: IdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление выхода с его передачами и их условиями; связь процессов без передач остаётся
    передачей без названия. 404 — выхода нет в контуре."""
    await process_outputs.delete_output(session, contour, output_id, user)
    return Response(status_code=204)


@router.put("/links/{source}/{target}", response_model=list[FlowOut])
async def set_link(
    source: Source,
    target: Target,
    body: LinkIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Набор связи source → target: передачи пары сводятся к выходам набора (лишние
    удаляются с условиями, оставшиеся сохраняют id, условия и триггер). Пустой набор —
    связь без названия. 422: концы не проходят проверку; выход не принадлежит
    процессу-источнику; пределы связей. 404 — выхода нет в контуре. Ответ — передачи пары."""
    return await process_outputs.set_link(session, contour, source, target, body.output_ids, user)


@router.delete("/links/{source}/{target}", status_code=204)
async def delete_link(
    source: Source,
    target: Target,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление связи source → target со всеми передачами; выходы остаются у источника.
    404 — передач нет."""
    await process_outputs.delete_link(session, contour, source, target, user)
    return Response(status_code=204)


@router.put("/processes/{number}/distribution", response_model=list[FlowOut])
async def set_distribution(
    number: Number,
    body: DistributionIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Распределение выходов процесса по последователям одной транзакцией: меняются только
    связи с перечисленными target (правила — как у PUT /links). 422: последователь дважды.
    Ответ — исходящие связи процесса с процессами."""
    return await process_outputs.set_distribution(
        session, contour, number, [link.model_dump() for link in body.links], user
    )


@router.post("/artifacts", response_model=ArtifactOut, status_code=201)
async def create_artifact(
    body: ArtifactIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая запись «Документы и информация». 409 — запись с тем же названием (без учёта
    регистра и пробелов) уже есть; 422 — в справочнике контура уже 5000 записей."""
    return await process_dictionaries.create_artifact(session, contour, body.model_dump(), user)


@router.patch("/artifacts/{id}", response_model=ArtifactOut)
async def update_artifact(
    entry_id: IdPath,
    body: ArtifactPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка записи: переданные поля заменяются (null у вида и описания — очистить). Новое
    название меняет название всех выходов и передач с записью одной транзакцией. 404 —
    записи нет в контуре; 409 — название другой записи (объедините записи); 422 — название
    не помещается в ключ передачи с её внешней стороной."""
    return await process_dictionaries.update_artifact(
        session, contour, entry_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/artifacts/{id}", status_code=204)
async def delete_artifact(
    entry_id: IdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление неиспользуемой записи. 404 — записи нет в контуре; 409 — есть выходы или
    передачи с записью: detail «Используется: процессов N, связей M»."""
    await process_dictionaries.delete_artifact(session, contour, entry_id, user)
    return Response(status_code=204)


@router.post("/artifacts/{id}/merge", response_model=MergeOut)
async def merge_artifact(
    entry_id: IdPath,
    body: MergeIn,
    dry_run: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    """Объединение записи в into_id: выходы и передачи переходят к into_id с его названием,
    выходы одного процесса и передачи с теми же концами склеиваются (условия и примечание —
    into_id, отметка «запускает получателя» — если была у любой), запись удаляется. dry_run
    — только сводка. 422 — запись с самой собой, название не помещается в ключ передачи;
    404 — записи нет в контуре."""
    return await process_dictionaries.merge_artifacts(
        session, contour, entry_id, body.into_id, user, dry_run
    )


@router.post("/parties", response_model=PartyOut, status_code=201)
async def create_party(
    body: PartyIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая внешняя сторона. 409 — запись с тем же названием (без учёта регистра
    и пробелов) уже есть; 422 — в справочнике контура уже 5000 записей."""
    return await process_dictionaries.create_party(session, contour, body.model_dump(), user)


@router.patch("/parties/{id}", response_model=PartyOut)
async def update_party(
    entry_id: IdPath,
    body: PartyPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка внешней стороны: переданные поля заменяются (null у описания — очистить).
    Новое название меняет тексты концов всех передач одной транзакцией. 404 — записи нет
    в контуре; 409 — название другой записи; 422 — не помещается в ключ передачи."""
    return await process_dictionaries.update_party(
        session, contour, entry_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/parties/{id}", status_code=204)
async def delete_party(
    entry_id: IdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление неиспользуемой внешней стороны. 404 — записи нет в контуре; 409 — есть
    передачи с ней: detail «Используется: процессов N, связей M»."""
    await process_dictionaries.delete_party(session, contour, entry_id, user)
    return Response(status_code=204)


@router.post("/parties/{id}/merge", response_model=MergeOut)
async def merge_party(
    entry_id: IdPath,
    body: MergeIn,
    dry_run: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    """Объединение внешней стороны в into_id: концы передач переходят к into_id с его
    названием, передачи с теми же концами склеиваются (условия и примечание — into_id,
    отметка «запускает получателя» — если была у любой), запись удаляется. dry_run — только
    сводка. 422 — запись с самой собой, не помещается в ключ передачи; 404 — записи нет
    в контуре."""
    return await process_dictionaries.merge_parties(
        session, contour, entry_id, body.into_id, user, dry_run
    )


DictionaryKindPath = Annotated[dictionary_import.DictionaryKind, Path(alias="kind")]


@router.get("/dictionaries/{kind}/template.xlsx", response_class=Response)
async def dictionary_template(
    kind: DictionaryKindPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Шаблон справочника (artifacts, parties, points, conditions, stages): один лист (у stages —
    «Этапы», «Гейты», «Артефакты гейтов»), шапка по столбцам справочника и его текущие записи
    (у условий — строка на значение). Любая роль
    контура; no-store."""
    return xlsx_response(await dictionary_import.template_xlsx(session, contour, kind, user))


@router.post(
    "/dictionaries/{kind}/import",
    response_model=DictionaryImportOut,
    response_model_exclude_unset=True,  # sheet и sheets — только у этапов и гейтов
    status_code=201,
)
async def import_dictionary(
    kind: DictionaryKindPath,
    file: Annotated[UploadFile, File()],
    response: Response,
    dry_run: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Загрузка справочника из .xlsx: новые записи создаются, найденные по названию
    (без учёта регистра и пробелов) обновляются, ничего не удаляется. Пустая ячейка и
    отсутствующий столбец — поле не меняется; разные значения поля у одной записи в файле —
    conflict. dry_run=true — сводка без записи (200); применение — 201. Нет листа с шапкой
    справочника — 422; ошибки строк при применении — 422 (errors в теле), ничего не записано.
    stages: обязателен лист «Этапы»; у ошибок — sheet, счётчики по листам — sheets."""
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise AppError(413, "Размер файла превышает 10 МБ", title="Файл слишком большой")
    out = await dictionary_import.import_dictionary(
        session, contour, kind, file.filename or "", data, user, dry_run
    )
    if dry_run:
        response.status_code = 200
    return out


@router.post("/dictionaries/stages", response_model=StageOut, status_code=201)
async def create_stage(
    body: StageIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый этап проекта — последним по порядку. 409 — такой этап уже есть; 422 — в контуре
    уже 50 этапов."""
    return await process_stages.create_stage(session, contour, body.model_dump(), user)


@router.put("/dictionaries/stages/order", response_model=list[StageOut])
async def reorder_stages(
    body: StageOrderIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Новый порядок этапов. 409: ids — не все этапы контура; порядок сделал бы интервал
    процесса перевёрнутым или пересекающимся — номера процессов в detail и поле processes."""
    return await process_stages.reorder_stages(session, contour, body.ids, user)


@router.patch("/dictionaries/stages/{id}", response_model=StageOut)
async def update_stage(
    stage_id: IdPath,
    body: StagePatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка названия и описания. 404 — этапа нет в контуре; 409 — название занято."""
    return await process_stages.update_stage(
        session, contour, stage_id, body.model_dump(exclude_unset=True), user
    )


@router.get("/dictionaries/stages/{id}/impact", response_model=StageImpactOut)
async def stage_impact(
    stage_id: IdPath,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    """Сводка перед удалением этапа: затронутых процессов, гейтов и артефактов гейта."""
    return await process_stages.stage_impact(session, contour, stage_id)


@router.delete("/dictionaries/stages/{id}", status_code=204)
async def delete_stage(
    stage_id: IdPath,
    confirm: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление этапа. На нём идут процессы или у него есть гейт и нет ?confirm=true — 409:
    detail «Этап используется: процессов N, гейтов M», поля processes, gates, artifacts.
    С подтверждением этап уходит из интервалов процессов (край сдвигается, интервал из одного
    этапа удаляется), гейт удаляется с артефактами."""
    await process_stages.delete_stage(session, contour, stage_id, confirm, user)
    return Response(status_code=204)


@router.post("/dictionaries/gates", response_model=GateOut, status_code=201)
async def create_gate(
    body: GateIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый гейт этапа. 404 — этапа нет в контуре; 409 — у этапа уже есть гейт, код занят."""
    return await process_stages.create_gate(session, contour, body.model_dump(), user)


@router.patch("/dictionaries/gates/{id}", response_model=GateOut)
async def update_gate(
    gate_id: IdPath,
    body: GatePatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка гейта: переданные поля заменяются. 404 — гейта или этапа нет в контуре; 409 —
    у этапа уже есть гейт, код занят."""
    return await process_stages.update_gate(
        session, contour, gate_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/dictionaries/gates/{id}", status_code=204)
async def delete_gate(
    gate_id: IdPath,
    confirm: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление гейта. Есть артефакты и нет ?confirm=true — 409 (поле artifacts — их число)."""
    await process_stages.delete_gate(session, contour, gate_id, confirm, user)
    return Response(status_code=204)


@router.put("/dictionaries/gates/{id}/artifacts", response_model=GateOut)
async def replace_gate_artifacts(
    gate_id: IdPath,
    body: GateArtifactsIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Артефакты гейта по порядку (до 100) заменяют текущие; ответ — гейт. 422: артефакт
    дважды; источник — тип процессов или его нет в перечне (уже сохранённый источник
    повторно не проверяется); значение условия дважды. 404 — гейта или значения нет."""
    return await process_stages.replace_gate_artifacts(
        session, contour, gate_id, [i.model_dump() for i in body.items], user
    )


@router.post("/control-points", response_model=ControlPointOut, status_code=201)
async def create_control_point(
    body: ControlPointIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новая контрольная точка справочника контура. 409 — точка с тем же названием (без
    учёта регистра и пробелов) уже есть."""
    return await control_points.create_point(session, contour, body.model_dump(), user)


@router.patch("/control-points/{id}", response_model=ControlPointOut)
async def update_control_point(
    point_id: PointIdPath,
    body: ControlPointPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка точки: переданные поля заменяются. Точки нет в контуре — 404; название занято
    — 409."""
    return await control_points.update_point(
        session, contour, point_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/control-points/{id}", status_code=204)
async def delete_control_point(
    point_id: PointIdPath,
    confirm: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление точки; точки нет в контуре — 404. Точка привязана к процессам и нет
    ?confirm=true — 409: detail «Точка привязана к процессам: N», поле uses = N (число
    привязок). С подтверждением привязки удаляются вместе с точкой."""
    await control_points.delete_point(session, contour, point_id, confirm, user)
    return Response(status_code=204)


@router.put("/processes/{number}/control-points", response_model=list[ProcessPointOut])
async def replace_process_points(
    number: Number,
    body: ProcessPointsIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Точки процесса по порядку (до 50) заменяют текущие; ответ — точки процесса в том же
    порядке. 422: процесса нет в перечне; тип процессов (уровень 1); точка дважды;
    ответственная должность не найдена в оргструктуре. 404 — точки нет в контуре.
    responsible_key = null — отвечает владелец процесса."""
    return await control_points.replace_links(
        session, contour, number, [i.model_dump() for i in body.items], user
    )


@router.post("/conditions", response_model=ConditionOut, status_code=201)
async def create_condition(
    body: ConditionIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новое условие со значениями в заданном порядке. 422: в названии «:», «;» или «|»;
    значение дважды; в контуре уже 100 условий. 409 — условие с тем же названием (без учёта
    регистра и пробелов) уже есть."""
    return await process_conditions.create_condition(session, contour, body.model_dump(), user)


@router.patch("/conditions/{id}", response_model=ConditionOut)
async def update_condition(
    condition_id: IdPath,
    body: ConditionPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка условия: переданные поля заменяются. Условия нет в контуре — 404; название
    занято — 409."""
    return await process_conditions.update_condition(
        session, contour, condition_id, body.model_dump(exclude_unset=True), user
    )


@router.get("/conditions/{id}/impact", response_model=ConditionImpactOut)
async def condition_impact(
    condition_id: IdPath,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    """Сводка перед удалением условия: процессов, связей и сценариев с его значениями."""
    return await process_conditions.condition_impact(session, contour, condition_id)


@router.delete("/conditions/{id}", status_code=204)
async def delete_condition(
    condition_id: IdPath,
    confirm: Annotated[bool, Query()] = False,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление условия; условия нет в контуре — 404. Используется и нет ?confirm=true — 409:
    detail «Условие используется: процессов N, связей M, сценариев K», поля processes, flows,
    scenarios. С подтверждением удаляются значения, условия процессов и связей и значения
    сценариев."""
    await process_conditions.delete_condition(session, contour, condition_id, confirm, user)
    return Response(status_code=204)


@router.post("/conditions/{id}/values", response_model=ConditionValueOut, status_code=201)
async def add_condition_value(
    condition_id: IdPath,
    body: ConditionValueIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новое значение условия. 404 — условия нет в контуре; 422 — у условия уже 50 значений
    или в названии разделитель; 409 — такое значение у условия уже есть."""
    return await process_conditions.add_value(
        session, contour, condition_id, body.model_dump(), user
    )


@router.patch("/condition-values/{id}", response_model=ConditionValueOut)
async def update_condition_value(
    value_id: IdPath,
    body: ConditionValueIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Переименование значения. 404 — значения нет в контуре; 409 — название занято."""
    return await process_conditions.update_value(
        session, contour, value_id, body.model_dump(), user
    )


@router.delete("/condition-values/{id}", status_code=204)
async def delete_condition_value(
    value_id: IdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление значения. 409: используется — detail «Значение используется: процессов N,
    связей M, сценариев K», поля processes, flows, scenarios; последнее значение условия."""
    await process_conditions.delete_value(session, contour, value_id, user)
    return Response(status_code=204)


@router.put("/processes/{number}/conditions", response_model=ProcessConditionsOut)
async def replace_process_conditions(
    number: Number,
    body: ProcessConditionsIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Значения условий процесса заменяют текущие (пусто — действует всегда). 422: процесса
    нет в перечне; тип процессов (уровень 1); значение дважды. 404 — значения нет в контуре."""
    return await process_conditions.replace_process_conditions(
        session, contour, number, body.value_ids, user
    )


@router.post("/scenarios", response_model=ScenarioOut, status_code=201)
async def create_scenario(
    body: ScenarioIn,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый сценарий: одно значение на условие. 422: условие дважды; значение не относится
    к условию; в контуре уже 100 сценариев. 404 — значения нет в контуре. 409 — сценарий
    с тем же названием уже есть."""
    return await process_conditions.create_scenario(session, contour, body.model_dump(), user)


@router.patch("/scenarios/{id}", response_model=ScenarioOut)
async def update_scenario(
    scenario_id: IdPath,
    body: ScenarioPatch,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка сценария: переданные поля заменяются, values — заменяют значения. Сценария нет
    в контуре — 404."""
    return await process_conditions.update_scenario(
        session, contour, scenario_id, body.model_dump(exclude_unset=True), user
    )


@router.delete("/scenarios/{id}", status_code=204)
async def delete_scenario(
    scenario_id: IdPath,
    user: User = Depends(require_edit_for_writes),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление сценария; сценария нет в контуре — 404."""
    await process_conditions.delete_scenario(session, contour, scenario_id, user)
    return Response(status_code=204)
