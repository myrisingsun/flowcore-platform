"""Редактор карты процессов (спринт 33, ADR-23): создание процесса, следующий свободный
номер, состав ветки перед удалением (impact) и удаление ветки.

Номер — ключ связанных данных (правки, оценки зрелости и ИТ, ИТ-системы, документы, схема
процесса — ADR-41, строки ФМ, риски): после создания не меняется; при удалении процесса эти
записи остаются по номеру, а предложение номера пропускает номера с любой из них. Введённый
номер с собственной историей процесса (правки, оценки, ИТ-системы процесса, документы, схема)
— 409; внешние ссылки на номер (связи рисков, строки ФМ, функции ИТ-систем, связи процессов —
входы и выходы, ADR-25, привязки контрольных точек, ADR-28, условия процесса, ADR-29, этапы
процесса и источник артефакта гейта, ADR-45, роли процесса, ADR-46) создание
не запрещают: так снимается «разрыв». Ветка номера N — сам N и все процессы контура с номером
«N.…» (по префиксу номера, включая процессы без родителя в перечне); она же — занятость номера
при предложении следующего и место нового процесса в перечне. Создание и удаление — под
блокировкой перечня контура (process_import.contour_lock); в контуре модуля рисков после них
пересчитываются пометки «разрыв» у рисков (risk_linking.refresh_process_flags).

Код по карте (спринт 34, ADR-24): подсказка кода нового процесса — suggest_map_code
(правила — services.process_codes); без поля map_code в запросе создания код подставляет сервер
под той же блокировкой; код по схеме, занятый другим процессом контура, — 409.

ПДн: значения полей (роли, свободные тексты) в логи и change_log не пишутся — только номер,
поле «created» / «deleted» и число процессов ветки.
"""

from collections.abc import Iterable, Mapping
from typing import Any

from sqlalchemy import Select, delete, func, or_, select, true, union, update
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import RISK_CONTOURS
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db import risk_models as rm
from app.db.models import (
    ChangeLog,
    FmImport,
    FmRow,
    FmRowProcess,
    GateArtifact,
    ItSystem,
    ItSystemFunction,
    Process,
    ProcessApplicability,
    ProcessAssessment,
    ProcessControlPoint,
    ProcessDiagram,
    ProcessEdit,
    ProcessFlow,
    ProcessItAssessment,
    ProcessItSystem,
    ProcessLink,
    ProcessOutput,
    ProcessRole,
    ProcessStage,
    User,
)
from app.services import (
    control_points,
    process_codes,
    process_conditions,
    process_edit,
    process_flows,
    process_role_sets,
    process_stages,
    risk_linking,
)
from app.services.process_import import (
    DEFAULT_UNIT,
    clean_text,
    contour_lock,
    depth_of,
    fingerprint,
    get_process,
    is_valid_number,
    needs_clarification,
    normalize_number,
    number_key,
    parent_of,
)

log = get_logger(__name__)

ENTITY = process_edit.ENTITY
MAX_KIND = 200  # processes.kind: тип верхнего уровня по умолчанию — его название


async def _parent(session: AsyncSession, contour: str, number: str | None) -> Process | None:
    """Родитель по номеру (None — корень); нет в перечне контура — 422."""
    if number is None:
        return None
    parent = await session.get(Process, (contour, normalize_number(number)))
    if parent is None:
        raise AppError(422, "Родительский процесс не найден в перечне")
    return parent


def _under(column: Any, parent: str | None) -> Any:
    """Условие «номер — под префиксом родителя „родитель.“» (для корня — любой номер)."""
    return column.startswith(f"{parent}.", autoescape=True) if parent else true()


# собственная история процесса по номеру — перешла бы к новому процессу с этим номером
OWN_HISTORY = (ProcessEdit, ProcessAssessment, ProcessItAssessment, ProcessItSystem, ProcessLink)


async def _history_numbers(
    session: AsyncSession, contour: str, parent: str | None, *, own_only: bool = False
) -> set[str]:
    """Номера под родителем, у которых есть история: собственная (правки, оценки зрелости
    и ИТ, ИТ-системы процесса, документы, схема — ADR-41) и, кроме own_only, внешние ссылки
    на номер (функции ИТ-систем, строки ФМ, связи рисков, связи процессов — входы и выходы,
    выходы процесса, привязки контрольных точек, условия процесса, этапы и роли процесса,
    источник артефакта гейта)."""
    n = "n"
    queries: list[Select[Any]] = [
        select(t.process_number.label(n)).where(
            t.contour == contour, _under(t.process_number, parent)
        )
        for t in OWN_HISTORY
    ]
    # схема процесса (ADR-41): столбец number, не process_number
    queries.append(
        select(ProcessDiagram.number.label(n)).where(
            ProcessDiagram.contour == contour, _under(ProcessDiagram.number, parent)
        )
    )
    if not own_only:
        # связи (ADR-25): номер — источник или получатель; столбца process_number у связи нет
        queries.extend(
            select(end.label(n)).where(
                ProcessFlow.contour == contour, end.is_not(None), _under(end, parent)
            )
            for end in (ProcessFlow.source_number, ProcessFlow.target_number)
        )
        # привязки контрольных точек (ADR-28), условия процесса (ADR-29), выходы процесса
        # (ADR-33: как связи — номер не предлагается, введённый вручную закрывает «разрыв»)
        queries.extend(
            select(t.process_number.label(n)).where(
                t.contour == contour, _under(t.process_number, parent)
            )
            for t in (
                ProcessControlPoint,
                ProcessApplicability,
                ProcessOutput,
                ProcessStage,
                ProcessRole,
            )
        )
        queries.append(
            select(GateArtifact.source_number.label(n)).where(
                GateArtifact.contour == contour,
                GateArtifact.source_number.is_not(None),
                _under(GateArtifact.source_number, parent),
            )
        )
        queries.append(
            select(ItSystemFunction.process_number.label(n))
            .join(ItSystem, ItSystem.id == ItSystemFunction.it_system_id)
            .where(ItSystem.contour == contour, _under(ItSystemFunction.process_number, parent))
        )
        queries.append(
            select(FmRowProcess.process_number.label(n))
            .join(FmRow, FmRow.id == FmRowProcess.fm_row_id)
            .join(FmImport, FmImport.id == FmRow.import_id)
            .where(FmImport.contour == contour, _under(FmRowProcess.process_number, parent))
        )
        queries.append(
            select(rm.RiskProcess.process_number.label(n)).where(
                rm.RiskProcess.contour == contour, _under(rm.RiskProcess.process_number, parent)
            )
        )
    found: Iterable[str] = (await session.execute(union(*queries))).scalars()
    return {x for x in found if parent_of(x) == parent}


def _child_of(number: str, parent: str | None) -> str:
    """Номер подпроцесса parent, в ветке которого number (number — под parent или корень)."""
    return ".".join(number.split(".")[: depth_of(parent) + 1 if parent else 1])


async def next_number(session: AsyncSession, contour: str, parent: str | None) -> str:
    """Следующий свободный номер под родителем: после наибольшего занятого. Номер занят,
    если есть процесс с этим номером или под его префиксом (процесс без родителя в перечне);
    номера с историей пропускаются. Родителя нет в перечне — 422."""
    found = await _parent(session, contour, parent)
    parent_number = found.number if found else None
    taken = {
        _child_of(n, parent_number)
        for n in (
            await session.execute(
                select(Process.number).where(
                    Process.contour == contour, _under(Process.number, parent_number)
                )
            )
        ).scalars()
    }
    used = taken | await _history_numbers(session, contour, parent_number)
    prefix = f"{parent_number}." if parent_number else ""
    k = max((number_key(n)[-1] for n in taken), default=0) + 1
    while f"{prefix}{k}" in used:
        k += 1
    return f"{prefix}{k}"


async def suggest_map_code(
    session: AsyncSession, contour: str, parent_number: str | None
) -> str | None:
    """Подсказка кода по карте нового процесса под родителем (ADR-24): процесс в типе —
    свободная буква, подпроцесс — «префикс.N», новый тип или префикс не определяется — None.
    Родителя нет в перечне контура — 422."""
    parent = await _parent(session, contour, parent_number)
    if parent is None:
        return None
    rows = (
        await session.execute(
            select(Process.parent_number, Process.map_code).where(
                Process.contour == contour, Process.map_code.is_not(None)
            )
        )
    ).all()
    return process_codes.suggest_code(
        parent.depth,
        parent.map_code,
        (code for pn, code in rows if pn == parent.number),
        (code for _, code in rows),
    )


async def _insert_sort(
    session: AsyncSession, contour: str, number: str, parent: Process | None
) -> int:
    """Место нового процесса: после веток (по префиксу номера) братьев с меньшим номером,
    иначе сразу после родителя (корень без предыдущего — в начало перечня)."""
    parent_number = parent.number if parent else None
    rows = (
        await session.execute(
            select(Process.number, Process.sort).where(
                Process.contour == contour, _under(Process.number, parent_number)
            )
        )
    ).all()
    level = depth_of(number) - 1  # сегмент номера брата под родителем
    k = number_key(number)[level]
    before = [s for n, s in rows if number_key(n)[level] < k]
    if before:
        return 1 + max(before)
    return 1 + (parent.sort if parent else 0)


async def create_process(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> Process:
    """Новый процесс (admin и пользователь). data — поля ProcessCreate (переданные). Номер —
    введённый (номер родителя и ещё одна цифра; без parent_number родитель — по номеру; занят
    или есть собственная история процесса — 409) или следующий свободный. Родителя нет
    в перечне — 422. Подпроцесс берёт тип родителя, у корня — введённый, по умолчанию его
    название. Ключа map_code в data нет — код подставляется по родителю (suggest_map_code,
    ADR-24), ключ есть (в том числе null или пустая строка) — значение пользователя; код по
    схеме, занятый другим процессом контура, — 409. Заполненные поля — версии в process_edit,
    в change_log — одна запись «created»."""
    await contour_lock(session, contour)
    number = normalize_number(data["number"]) if data.get("number") else None
    if number is not None and not is_valid_number(number):
        raise AppError(422, "Некорректный № БП: цифры через точку, например 1.2.3")
    parent_ref = data.get("parent_number") or (parent_of(number) if number else None)
    parent = await _parent(session, contour, parent_ref)
    parent_number = parent.number if parent else None
    if parent is not None and data.get("kind") is not None:
        raise AppError(422, "Тип подпроцесса берётся от родителя")
    if number is None:
        number = await next_number(session, contour, parent_number)
    elif parent_of(number) != parent_number:
        raise AppError(
            422,
            f"Номер подпроцесса — «{parent_number}.N»"
            if parent_number
            else "Номер процесса верхнего уровня — одно число",
        )
    if await session.get(Process, (contour, number)) is not None:
        raise AppError(409, "Процесс с таким номером уже есть в перечне")
    # введённый номер с собственной историей: правки, оценки и документы удалённого процесса
    # перешли бы к новому (загрузка файла — источник карты, её это не касается); внешние
    # ссылки (риски, ФМ, функции ИТ-систем) не мешают — так снимается «разрыв»
    if data.get("number") and number in await _history_numbers(
        session, contour, parent_number, own_only=True
    ):
        raise AppError(
            409, f"У номера {number} есть история удалённого процесса — выберите другой номер"
        )
    changes = {k: v for k, v in data.items() if k not in ("parent_number", "number", "kind")}
    if "map_code" not in changes:  # код не передан — по родителю, под блокировкой контура
        changes["map_code"] = await suggest_map_code(session, contour, parent_number)
    resolved = await process_edit.resolve_changes(session, contour, changes, None)
    await process_edit.check_map_code(session, contour, resolved["map_code"][0], None)
    name = resolved["name"][0]
    kind = clean_text(data.get("kind")) or None
    if parent is None and kind is None and name is not None and len(name) > MAX_KIND:
        raise AppError(422, "Тип верхнего уровня — до 200 символов: укажите тип")
    sort = await _insert_sort(session, contour, number, parent)
    await session.execute(
        update(Process)
        .where(Process.contour == contour, Process.sort >= sort)
        .values(sort=Process.sort + 1)
    )
    process = Process(
        contour=contour,
        number=number,
        parent_number=parent_number,
        depth=depth_of(number),
        sort=sort,
        kind=parent.kind if parent else (kind or name),
        duration_unit=DEFAULT_UNIT,
    )
    # версии — до добавления процесса в сессию: autoflush запросов версий не пишет его без названия
    await process_edit.write_versions(session, contour, process, resolved, user, journal=False)
    process.needs_clarification = needs_clarification(process)
    session.add(process)
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=number,
            field="created",
            old_value=None,
            new_value=None,
        )
    )
    await session.flush()
    if contour in RISK_CONTOURS:  # номер мог быть «разрывом» у рисков — пометка снимается
        await risk_linking.refresh_process_flags(session, contour)
    await session.commit()
    await session.refresh(process)
    log.info("process_created", extra={"contour": contour, "number": number})
    return process


async def _branch(session: AsyncSession, contour: str, number: str) -> list[str]:
    """Номера ветки по префиксу: процесс N и все процессы контура с номером «N.…» (включая
    процессы без родителя в перечне), по порядку номеров — N первым. Процесса нет — 404."""
    root = await get_process(session, contour, number)
    found = await session.execute(
        select(Process.number).where(
            Process.contour == contour,
            or_(Process.number == root.number, _under(Process.number, root.number)),
        )
    )
    return sorted(found.scalars(), key=number_key)


async def _count(session: AsyncSession, stmt: Any) -> int:
    return int((await session.execute(stmt)).scalar_one())


async def impact(session: AsyncSession, contour: str, number: str) -> dict[str, Any]:
    """Что затронет удаление ветки: процессы ветки (fingerprint — значение ?expected= у
    удаления) и записи, которые останутся по номерам ветки."""
    branch = await _branch(session, contour, number)

    def counted(model: Any) -> Any:
        return select(func.count()).where(
            model.contour == contour, model.process_number.in_(branch)
        )

    systems = union(
        select(ProcessItSystem.it_system_id.label("id")).where(
            ProcessItSystem.contour == contour, ProcessItSystem.process_number.in_(branch)
        ),
        select(ItSystemFunction.it_system_id.label("id"))
        .join(ItSystem, ItSystem.id == ItSystemFunction.it_system_id)
        .where(ItSystem.contour == contour, ItSystemFunction.process_number.in_(branch)),
    ).subquery()
    # строки ФМ — по последней загрузке номера строки (как должности процесса)
    latest = (
        select(FmRow.id)
        .join(FmImport, FmImport.id == FmRow.import_id)
        .where(FmImport.contour == contour)
        .ext(distinct_on(FmRow.n))
        .order_by(FmRow.n, FmRow.import_id.desc())
        .subquery()
    )
    fm_rows = select(func.count(func.distinct(FmRowProcess.fm_row_id))).where(
        FmRowProcess.fm_row_id.in_(select(latest.c.id)), FmRowProcess.process_number.in_(branch)
    )
    risks = (
        select(func.count(func.distinct(rm.RiskProcess.risk_id)))
        .join(rm.Risk, rm.Risk.id == rm.RiskProcess.risk_id)
        .where(
            rm.RiskProcess.contour == contour,
            rm.RiskProcess.process_number.in_(branch),
            rm.Risk.deleted_at.is_(None),
        )
    )
    return {
        "number": branch[0],
        "fingerprint": fingerprint(branch),
        "processes": len(branch),
        "subprocesses": len(branch) - 1,
        "maturity_assessments": await _count(session, counted(ProcessAssessment)),
        "it_assessments": await _count(session, counted(ProcessItAssessment)),
        "it_systems": await _count(session, select(func.count()).select_from(systems)),
        "documents": await _count(session, counted(ProcessLink)),
        "edits": await _count(session, counted(ProcessEdit)),
        "fm_rows": await _count(session, fm_rows),
        "risks": await _count(session, risks),
        "flows": await process_flows.count_touching(session, contour, branch),
        "control_points": await control_points.count_links(session, contour, branch),
        "conditions": await process_conditions.count_processes(session, contour, branch),
        "stages": await process_stages.count_processes(session, contour, branch),
        "gate_artifacts": await process_stages.count_sources(session, contour, branch),
        "roles": await process_role_sets.count_roles(session, contour, branch),
        "diagrams": await _count(
            session,
            select(func.count()).where(
                ProcessDiagram.contour == contour, ProcessDiagram.number.in_(branch)
            ),
        ),
    }


async def delete_branch(
    session: AsyncSession, contour: str, number: str, expected: str, user: User
) -> int:
    """Удаление ветки целиком (admin и пользователь). expected — fingerprint ветки из impact:
    состав изменился — 409. Связанные записи остаются по номерам; в change_log — «deleted»
    на каждый номер ветки. Возвращает число удалённых процессов."""
    await contour_lock(session, contour)
    branch = await _branch(session, contour, number)
    if fingerprint(branch) != expected:
        raise AppError(409, "Состав ветки изменился: обновите данные и подтвердите удаление")
    await session.execute(
        delete(Process).where(Process.contour == contour, Process.number.in_(branch))
    )
    root = branch[0]
    session.add_all(
        ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=n,
            field="deleted",
            old_value=None,
            new_value=None,
            comment=f"ветка: процессов {len(branch)}" if n == root else f"в составе ветки {root}",
        )
        for n in branch
    )
    if contour in RISK_CONTOURS:  # связи рисков с номерами ветки — «разрыв»
        await risk_linking.refresh_process_flags(session, contour)
    await session.commit()
    log.info(
        "process_branch_deleted",
        extra={"contour": contour, "number": root, "processes": len(branch)},
    )
    return len(branch)
