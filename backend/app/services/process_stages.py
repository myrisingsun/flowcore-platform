"""Этапы проекта, гейты с артефактами и этапы процессов (спринт 56, ADR-45).

Этап project_stage: название (уникально по name_key), описание, порядковый номер sort — 1…N без
пропусков. Гейт project_gate завершает этап: код (уникален), название, «кто принимает решение»
(текст), один на этап. Артефакт гейта gate_artifact: запись «Документы и информация» (по
названию, новая создаётся — как у выходов, ADR-35), процесс-источник (может быть пустым)
и условия (без них обязателен всегда); применимость по сценарию считает клиент (ADR-29).

Этапы процесса process_stage — интервалы «с этапа — по этап» включительно, без пересечений;
несколько — повторы, «index из total» — по порядку начала. Типам (уровень 1) этапы не ставятся.
Номер процесса — без FK: удаление процесса строки не трогает («разрыв»). Правка — через карточку
процесса (services.process_edit, версии), столбец «Этапы» листа «Бизнес-процессы» — «2; 4–5».

Новый порядок этапов не сохраняется, если у процесса перечня интервал станет перевёрнутым или
пересечётся с другим. Интервалы «разрыва» порядок не держат (в карточке их не исправить) —
ставшие неверными удаляются. Удаление этапа (после подтверждения) убирает его из интервалов
и удаляет его гейт с артефактами. Изменения — под блокировкой перечня контура.

Названия, описания, коды гейтов и «кто принимает решение» — свободные тексты (могут содержать
ФИО): в логи, change_log и тексты ошибок не попадают — только id, номера и счётчики."""

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    GateArtifact,
    GateArtifactCondition,
    Process,
    ProcessArtifact,
    ProcessStage,
    ProjectGate,
    ProjectStage,
    User,
)
from app.domain import process_stages as rules
from app.domain.process_stages import Interval
from app.services import process_conditions, process_dictionaries
from app.services.process_import import (
    clean_name,
    clean_text,
    contour_lock,
    depth_of,
    is_valid_number,
    normalize_number,
    number_key,
)

log = get_logger(__name__)

STAGE_ENTITY = "project_stage"
GATE_ENTITY = "project_gate"
PROCESS_ENTITY = "process"
FIELD = "stages"  # поле процесса: change_log, process_edit, kept_columns
COLUMN = "Этапы"  # столбец листа «Бизнес-процессы»

NAME_MAX = 200
DESCRIPTION_MAX = 2000
CODE_MAX = 20
DECIDED_BY_MAX = 300
MAX_STAGES = 50  # этапов в контуре (гейтов — не больше: один на этап)
MAX_ARTIFACTS = 100  # артефактов у гейта

NO_STAGE = "Этап не найден"
NO_GATE = "Гейт не найден"
DUP_STAGE = "Такой этап уже есть"
DUP_CODE = "Гейт с таким кодом уже есть"
STAGE_HAS_GATE = "У этапа уже есть гейт — на этап приходится один гейт"
TOO_MANY_STAGES = f"Не больше {MAX_STAGES} этапов"
ORDER_CHANGED = "Состав этапов изменился — обновите данные"
REVERSED = "Конец интервала раньше начала"
OVERLAP = "Интервалы этапов процесса пересекаются"
TYPE_STAGES = "Тип процессов не может иметь этапов"
TYPE_SOURCE = "Тип процессов не может быть источником артефакта"
ARTIFACT_TWICE = "Артефакт указан дважды"
_SHOWN = 10  # номеров процессов в тексте ошибки

Pair = tuple[int, int]  # id этапов: (с этапа, по этап)


def name_key(name: str) -> str:
    """Нормализованные название этапа и код гейта для уникальности и сопоставления строк
    Excel: trim, пробельные символы подряд — один пробел, casefold."""
    return " ".join(name.split()).casefold()


def journal(
    contour: str, user_id: Any, entity: str, key: str, fld: str, comment: str | None = None
) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user_id,
        entity=entity,
        entity_key=key,
        field=fld,
        old_value=None,
        new_value=None,
        comment=comment,
    )


# --- чтение ---------------------------------------------------------------------------------


async def contour_stages(session: AsyncSession, contour: str) -> list[ProjectStage]:
    """Этапы контура по порядку."""
    rows = await session.execute(
        select(ProjectStage)
        .where(ProjectStage.contour == contour)
        .order_by(ProjectStage.sort, ProjectStage.id)
    )
    return list(rows.scalars())


async def _positions(session: AsyncSession, contour: str) -> dict[int, int]:
    """id этапа -> его порядковый номер."""
    return {s.id: s.sort for s in await contour_stages(session, contour)}


async def known_processes(
    session: AsyncSession, contour: str, numbers: Collection[str]
) -> set[str]:
    if not numbers:
        return set()
    found = await session.execute(
        select(Process.number).where(Process.contour == contour, Process.number.in_(numbers))
    )
    return set(found.scalars())


def _stage_out(stage: ProjectStage) -> dict[str, Any]:
    return {
        "id": stage.id,
        "number": stage.sort,
        "name": stage.name,
        "description": stage.description,
    }


async def list_stages(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    return [_stage_out(s) for s in await contour_stages(session, contour)]


async def contour_gates(session: AsyncSession, contour: str) -> list[ProjectGate]:
    """Гейты контура по порядку этапов."""
    rows = await session.execute(
        select(ProjectGate)
        .join(ProjectStage, ProjectStage.id == ProjectGate.stage_id)
        .where(ProjectGate.contour == contour)
        .order_by(ProjectStage.sort, ProjectGate.id)
    )
    return list(rows.scalars())


async def gate_artifacts(
    session: AsyncSession, contour: str, gate_id: int | None = None
) -> list[tuple[GateArtifact, str]]:
    """(артефакт гейта, название записи) контура или одного гейта — по порядку в гейте."""
    stmt = (
        select(GateArtifact, ProcessArtifact.name)
        .join(ProcessArtifact, ProcessArtifact.id == GateArtifact.artifact_id)
        .where(GateArtifact.contour == contour)
        .order_by(GateArtifact.gate_id, GateArtifact.sort, GateArtifact.id)
    )
    if gate_id is not None:
        stmt = stmt.where(GateArtifact.gate_id == gate_id)
    return [(row, name) for row, name in (await session.execute(stmt)).all()]


async def artifact_values(session: AsyncSession, contour: str) -> dict[int, set[int]]:
    """id артефакта гейта -> id значений его условий."""
    rows = await session.execute(
        select(GateArtifactCondition.gate_artifact_id, GateArtifactCondition.value_id).where(
            GateArtifactCondition.contour == contour
        )
    )
    out: dict[int, set[int]] = {}
    for artifact_id, value_id in rows.all():
        out.setdefault(artifact_id, set()).add(value_id)
    return out


async def _gates_out(
    session: AsyncSession, contour: str, gates: Sequence[ProjectGate]
) -> list[dict[str, Any]]:
    only = gates[0].id if len(gates) == 1 else None
    rows = await gate_artifacts(session, contour, only) if gates else []
    values = await artifact_values(session, contour) if rows else {}
    order = (await process_conditions.dictionary(session, contour)).order() if values else {}
    known = await known_processes(
        session, contour, {n for row, _ in rows if (n := row.source_number)}
    )
    grouped: dict[int, list[dict[str, Any]]] = {}
    for row, name in rows:
        grouped.setdefault(row.gate_id, []).append(
            {
                "id": row.id,
                "artifact_id": row.artifact_id,
                "name": name,
                "source_number": row.source_number,
                "source_missing": row.source_number is not None and row.source_number not in known,
                "condition_value_ids": sorted(
                    (v for v in values.get(row.id, ()) if v in order), key=order.__getitem__
                ),
            }
        )
    return [
        {
            "id": g.id,
            "stage_id": g.stage_id,
            "code": g.code,
            "name": g.name,
            "decided_by": g.decided_by,
            "artifacts": grouped.get(g.id, []),
        }
        for g in gates
    ]


async def list_gates(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Гейты контура по порядку этапов с артефактами."""
    return await _gates_out(session, contour, await contour_gates(session, contour))


async def interval_rows(
    session: AsyncSession, contour: str, number: str | None = None
) -> list[ProcessStage]:
    stmt = select(ProcessStage).where(ProcessStage.contour == contour)
    if number is not None:
        stmt = stmt.where(ProcessStage.process_number == number)
    return list((await session.execute(stmt)).scalars())


def _grouped(rows: Iterable[ProcessStage], position: Mapping[int, int]) -> dict[str, list[Pair]]:
    """Номер процесса -> интервалы (id этапов) по порядку начала. Чтение идёт без блокировки:
    интервал с этапом, которого уже нет в position, пропускается."""
    out: dict[str, list[Pair]] = {}
    known = (r for r in rows if r.from_stage_id in position and r.to_stage_id in position)
    for row in sorted(known, key=lambda r: position[r.from_stage_id]):
        out.setdefault(row.process_number, []).append((row.from_stage_id, row.to_stage_id))
    return out


async def process_intervals(
    session: AsyncSession, contour: str, number: str | None = None
) -> dict[str, list[dict[str, int]]]:
    """Номер процесса -> его интервалы по порядку: index — номер повтора с 1, total — всего."""
    rows = await interval_rows(session, contour, number)
    if not rows:
        return {}
    grouped = _grouped(rows, await _positions(session, contour))
    return {
        n: [
            {"from_stage_id": a, "to_stage_id": b, "index": i, "total": len(pairs)}
            for i, (a, b) in enumerate(pairs, start=1)
        ]
        for n, pairs in grouped.items()
    }


async def list_process_stages(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Этапы процессов контура: порядок номеров; process_missing — процесса нет в перечне."""
    found = await process_intervals(session, contour)
    known = await known_processes(session, contour, found.keys())
    return [
        {"process_number": n, "intervals": found[n], "process_missing": n not in known}
        for n in sorted(found, key=number_key)
    ]


async def count_processes(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Сколько номеров с этапами (сводка влияния удаления ветки)."""
    stmt = select(func.count(func.distinct(ProcessStage.process_number))).where(
        ProcessStage.contour == contour, ProcessStage.process_number.in_(list(numbers))
    )
    return int((await session.execute(stmt)).scalar_one())


async def count_sources(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Сколько артефактов гейтов с источником из numbers."""
    stmt = select(func.count()).where(
        GateArtifact.contour == contour, GateArtifact.source_number.in_(list(numbers))
    )
    return int((await session.execute(stmt)).scalar_one())


# --- этапы: создание, правка, порядок, удаление ---------------------------------------------


def _text(raw: object, limit: int, empty: str, too_long: str) -> str:
    text = clean_name(raw)
    if not text:
        raise AppError(422, empty)
    if len(text) > limit:
        raise AppError(422, too_long)
    return text


def _stage_values(data: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "name" in data:
        out["name"] = _text(
            data["name"], NAME_MAX, "Укажите название этапа", "Название этапа слишком длинное"
        )
    if "description" in data:
        out["description"] = clean_text(data["description"]) or None
        if len(out["description"] or "") > DESCRIPTION_MAX:
            raise AppError(422, "Описание этапа слишком длинное")
    return out


async def _get_stage(session: AsyncSession, contour: str, stage_id: int) -> ProjectStage:
    stage = await session.get(ProjectStage, stage_id)
    if stage is None or stage.contour != contour:
        raise AppError(404, NO_STAGE)
    return stage


async def create_stage(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новый этап — последним по порядку. То же название — 409, этапов уже MAX_STAGES — 422."""
    v = {"description": None, **_stage_values(data)}
    await contour_lock(session, contour)
    stages = await contour_stages(session, contour)
    key = name_key(v["name"])
    if any(s.name_key == key for s in stages):
        raise AppError(409, DUP_STAGE)
    if len(stages) >= MAX_STAGES:
        raise AppError(422, TOO_MANY_STAGES)
    stage = ProjectStage(
        contour=contour, name_key=key, sort=len(stages) + 1, created_by=user.id, **v
    )
    session.add(stage)
    await session.flush()
    session.add(journal(contour, user.id, STAGE_ENTITY, str(stage.id), "created"))
    await session.commit()
    log.info("project_stage_created", extra={"contour": contour, "id": stage.id})
    return _stage_out(stage)


async def update_stage(
    session: AsyncSession, contour: str, stage_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка названия и описания; без изменений — без записи в журнал."""
    changes = _stage_values(data)
    await contour_lock(session, contour)
    stage = await _get_stage(session, contour, stage_id)
    changed = [k for k, value in changes.items() if value != getattr(stage, k)]
    if "name" in changed:
        key = name_key(changes["name"])
        if any(
            s.name_key == key and s.id != stage.id for s in await contour_stages(session, contour)
        ):
            raise AppError(409, DUP_STAGE)
        stage.name_key = key
    for k in changed:
        setattr(stage, k, changes[k])
    if changed:
        comment = "поля: " + ", ".join(changed)
        session.add(journal(contour, user.id, STAGE_ENTITY, str(stage.id), "updated", comment))
        await session.commit()
        log.info(
            "project_stage_updated", extra={"contour": contour, "id": stage.id, "fields": changed}
        )
    return _stage_out(stage)


def broken_numbers(rows: Iterable[ProcessStage], position: Mapping[int, int]) -> set[str]:
    """Номера процессов, у которых при порядке position интервал перевёрнут или пересекается
    с другим."""
    return {
        n
        for n, pairs in _grouped(rows, position).items()
        if not rules.valid([(position[a], position[b]) for a, b in pairs])
    }


async def check_order(
    session: AsyncSession, contour: str, position: Mapping[int, int]
) -> tuple[list[str], list[str]]:
    """Что нарушит порядок position (id этапа -> номер): (процессы перечня — порядок
    не сохраняется, «разрывы» — их интервалы удаляются)."""
    broken = broken_numbers(await interval_rows(session, contour), position)
    known = await known_processes(session, contour, broken)
    return sorted(broken & known, key=number_key), sorted(broken - known, key=number_key)


async def drop_intervals(
    session: AsyncSession, contour: str, numbers: Sequence[str], user_id: Any
) -> None:
    """Удаление интервалов «разрывов», ставших неверными при новом порядке (без commit)."""
    if not numbers:
        return
    await session.execute(
        delete(ProcessStage).where(
            ProcessStage.contour == contour, ProcessStage.process_number.in_(numbers)
        )
    )
    for number in numbers:
        comment = "этапы сняты: новый порядок этапов, процесса нет в перечне"
        session.add(journal(contour, user_id, PROCESS_ENTITY, number, FIELD, comment))


async def reorder_stages(
    session: AsyncSession, contour: str, ids: Sequence[int], user: User
) -> list[dict[str, Any]]:
    """Новый порядок: ids — все этапы контура, каждый один раз (иначе 409 — состав изменился).
    Интервал процесса перечня станет перевёрнутым или пересечётся с другим — 409 с номерами
    процессов (поле processes)."""
    await contour_lock(session, contour)
    stages = {s.id: s for s in await contour_stages(session, contour)}
    if sorted(ids) != sorted(stages):
        raise AppError(409, ORDER_CHANGED)
    position = {stage_id: i for i, stage_id in enumerate(ids, start=1)}
    blocked, dangling = await check_order(session, contour, position)
    if blocked:
        shown = ", ".join(blocked[:_SHOWN])
        more = f" и ещё {len(blocked) - _SHOWN}" if len(blocked) > _SHOWN else ""
        raise AppError(
            409,
            f"Новый порядок нарушает этапы процессов {shown}{more}: конец окажется раньше начала "
            "или повторы пересекутся. Сначала измените этапы этих процессов",
            extra={"processes": blocked},
        )
    moved = [s for s in stages.values() if s.sort != position[s.id]]
    if moved:
        await drop_intervals(session, contour, dangling, user.id)
        for stage in moved:
            stage.sort = position[stage.id]
            session.add(journal(contour, user.id, STAGE_ENTITY, str(stage.id), "order"))
        await session.commit()
        log.info("project_stages_reordered", extra={"contour": contour, "moved": len(moved)})
    return await list_stages(session, contour)


async def _impact(
    session: AsyncSession, contour: str, stage: ProjectStage
) -> tuple[dict[str, int], list[ProcessStage]]:
    """Счётчики удаления этапа и интервалы, в которые он входит (в том числе внутри)."""
    position = await _positions(session, contour)
    rows = [
        r
        for r in await interval_rows(session, contour)
        if r.from_stage_id in position
        and r.to_stage_id in position
        and position[r.from_stage_id] <= stage.sort <= position[r.to_stage_id]
    ]
    gate_ids = select(ProjectGate.id).where(
        ProjectGate.contour == contour, ProjectGate.stage_id == stage.id
    )
    gates = len((await session.execute(gate_ids)).all())
    artifacts = await session.execute(
        select(func.count()).where(
            GateArtifact.contour == contour, GateArtifact.gate_id.in_(gate_ids)
        )
    )
    counts = {
        "processes": len({r.process_number for r in rows}),
        "gates": gates,
        "artifacts": int(artifacts.scalar_one()),
    }
    return counts, rows


async def stage_impact(session: AsyncSession, contour: str, stage_id: int) -> dict[str, int]:
    """Сводка перед удалением этапа: процессов, в чьи интервалы он входит, гейтов
    и артефактов гейта."""
    return (await _impact(session, contour, await _get_stage(session, contour, stage_id)))[0]


async def delete_stage(
    session: AsyncSession, contour: str, stage_id: int, confirm: bool, user: User
) -> None:
    """Удаление этапа. Используется процессами или с гейтом и нет confirm — 409 (detail
    с числами, поля processes / gates / artifacts). С подтверждением этап уходит из интервалов
    (край сдвигается, интервал из одного этапа удаляется), его гейт удаляется с артефактами,
    номера следующих этапов уменьшаются на 1."""
    await contour_lock(session, contour)
    stage = await _get_stage(session, contour, stage_id)
    counts, rows = await _impact(session, contour, stage)
    if (counts["processes"] or counts["gates"]) and not confirm:
        raise AppError(
            409,
            f"Этап используется: процессов {counts['processes']}, гейтов {counts['gates']}",
            extra=counts,
        )
    stages = await contour_stages(session, contour)
    position = {s.id: s.sort for s in stages}
    by_number = {s.sort: s.id for s in stages}
    touched = {r.process_number for r in rows}
    before = {n: t for n, t in (await process_cells(session, contour)).items() if n in touched}
    for row in rows:
        interval = (position[row.from_stage_id], position[row.to_stage_id])
        left = rules.without_stage(interval, stage.sort)
        if left is None:
            await session.delete(row)
        else:
            row.from_stage_id, row.to_stage_id = by_number[left[0]], by_number[left[1]]
    await session.flush()  # интервалы ушли с этапа до его удаления (RESTRICT)
    await session.delete(stage)  # гейт, его артефакты и их условия — каскадом
    for s in stages:
        if s.sort > position[stage_id]:
            s.sort -= 1
    comment = (
        f"процессов {counts['processes']}, гейтов {counts['gates']}, "
        f"артефактов {counts['artifacts']}"
    )
    session.add(journal(contour, user.id, STAGE_ENTITY, str(stage_id), "deleted", comment))
    await session.flush()
    after = await process_cells(session, contour)
    for number in sorted(touched, key=number_key):
        text = rules.change_text(before.get(number), after.get(number))
        session.add(
            journal(
                contour,
                user.id,
                PROCESS_ENTITY,
                number,
                FIELD,
                f"удалён этап id {stage_id}: {text}",
            )
        )
    await session.commit()
    log.info("project_stage_deleted", extra={"contour": contour, "id": stage_id, **counts})


# --- гейты и их артефакты -------------------------------------------------------------------


def _gate_values(data: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "code" in data:
        out["code"] = _text(
            data["code"], CODE_MAX, "Укажите код гейта", "Код гейта слишком длинный"
        )
    if "name" in data:
        out["name"] = _text(
            data["name"], NAME_MAX, "Укажите название гейта", "Название гейта слишком длинное"
        )
    if "decided_by" in data:
        out["decided_by"] = clean_name(data["decided_by"]) or None
        if len(out["decided_by"] or "") > DECIDED_BY_MAX:
            raise AppError(422, "Текст «Кто принимает решение» слишком длинный")
    if "stage_id" in data:
        out["stage_id"] = data["stage_id"]
    return out


async def _get_gate(session: AsyncSession, contour: str, gate_id: int) -> ProjectGate:
    gate = await session.get(ProjectGate, gate_id)
    if gate is None or gate.contour != contour:
        raise AppError(404, NO_GATE)
    return gate


async def _check_gate(
    session: AsyncSession, contour: str, v: Mapping[str, Any], gate_id: int | None
) -> None:
    """Этап есть в контуре (404) и свободен, код не занят (409)."""
    others = [g for g in await contour_gates(session, contour) if g.id != gate_id]
    if "stage_id" in v:
        await _get_stage(session, contour, v["stage_id"])
        if any(g.stage_id == v["stage_id"] for g in others):
            raise AppError(409, STAGE_HAS_GATE)
    if "code" in v and any(g.code_key == name_key(v["code"]) for g in others):
        raise AppError(409, DUP_CODE)


async def create_gate(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новый гейт этапа. Этапа нет — 404; у этапа уже есть гейт или код занят — 409."""
    v = {"decided_by": None, **_gate_values(data)}
    await contour_lock(session, contour)
    await _check_gate(session, contour, v, None)
    gate = ProjectGate(contour=contour, code_key=name_key(v["code"]), created_by=user.id, **v)
    session.add(gate)
    await session.flush()
    session.add(journal(contour, user.id, GATE_ENTITY, str(gate.id), "created"))
    await session.commit()
    log.info("project_gate_created", extra={"contour": contour, "id": gate.id})
    return (await _gates_out(session, contour, [gate]))[0]


async def update_gate(
    session: AsyncSession, contour: str, gate_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка гейта, в том числе перенос на другой этап; без изменений — без журнала."""
    changes = _gate_values(data)
    await contour_lock(session, contour)
    gate = await _get_gate(session, contour, gate_id)
    changed = {k: value for k, value in changes.items() if value != getattr(gate, k)}
    if changed:
        await _check_gate(session, contour, changed, gate.id)
        for k, value in changed.items():
            setattr(gate, k, value)
        gate.code_key = name_key(gate.code)
        comment = "поля: " + ", ".join(changed)
        session.add(journal(contour, user.id, GATE_ENTITY, str(gate.id), "updated", comment))
        await session.commit()
        log.info(
            "project_gate_updated",
            extra={"contour": contour, "id": gate.id, "fields": list(changed)},
        )
    return (await _gates_out(session, contour, [gate]))[0]


async def delete_gate(
    session: AsyncSession, contour: str, gate_id: int, confirm: bool, user: User
) -> None:
    """Удаление гейта. Есть артефакты и нет confirm — 409 (поле artifacts — их число);
    с подтверждением артефакты гейта удаляются, записи справочника документов остаются."""
    await contour_lock(session, contour)
    gate = await _get_gate(session, contour, gate_id)
    count = len(await gate_artifacts(session, contour, gate.id))
    if count and not confirm:
        raise AppError(409, f"У гейта есть артефакты: {count}", extra={"artifacts": count})
    await session.delete(gate)
    comment = f"артефактов {count}" if count else None
    session.add(journal(contour, user.id, GATE_ENTITY, str(gate_id), "deleted", comment))
    await session.commit()
    log.info("project_gate_deleted", extra={"contour": contour, "id": gate_id, "artifacts": count})


def artifacts_comment(added: int, removed: int, updated: int) -> str:
    text = f"артефакты: +{added} −{removed}"
    return f"{text}, изменено {updated}" if updated else text


async def set_values(
    session: AsyncSession, contour: str, artifact_id: int, current: set[int], wanted: set[int]
) -> bool:
    """Условия артефакта гейта — набор wanted (без commit); True — набор изменился."""
    if current == wanted:
        return False
    if gone := current - wanted:
        await session.execute(
            delete(GateArtifactCondition).where(
                GateArtifactCondition.contour == contour,
                GateArtifactCondition.gate_artifact_id == artifact_id,
                GateArtifactCondition.value_id.in_(gone),
            )
        )
    session.add_all(
        GateArtifactCondition(contour=contour, gate_artifact_id=artifact_id, value_id=v)
        for v in sorted(wanted - current)
    )
    return True


async def replace_gate_artifacts(
    session: AsyncSession,
    contour: str,
    gate_id: int,
    items: Sequence[Mapping[str, Any]],
    user: User,
) -> dict[str, Any]:
    """Артефакты гейта по порядку заменяют текущие: name — название записи «Документы
    и информация» (новая создаётся), source_number — процесс перечня или null,
    condition_value_ids — условия. Источник, который уже стоит у артефакта, повторно
    не проверяется («разрыв» остаётся редактируемым). Ответ — гейт."""
    await contour_lock(session, contour)
    gate = await _get_gate(session, contour, gate_id)
    names = [
        process_dictionaries._values(ProcessArtifact, {"name": i["name"]})["name"] for i in items
    ]
    if len({process_dictionaries.name_key(n) for n in names}) != len(names):
        raise AppError(422, ARTIFACT_TWICE)
    for value_ids in (i["condition_value_ids"] for i in items):
        await process_conditions.check_values(session, contour, value_ids)
    current = {row.artifact_id: row for row, _ in await gate_artifacts(session, contour, gate.id)}
    values = await artifact_values(session, contour)
    added = updated = 0
    for sort, (item, name) in enumerate(zip(items, names, strict=True), start=1):
        entry = await process_dictionaries.artifact_for(session, contour, name, user)
        row = current.pop(entry.id, None)
        source = normalize_number(item.get("source_number")) or None
        if source is not None and (row is None or row.source_number != source):
            await _check_source(session, contour, source)
        if row is None:
            row = GateArtifact(
                contour=contour,
                gate_id=gate.id,
                artifact_id=entry.id,
                source_number=source,
                sort=sort,
                created_by=user.id,
            )
            session.add(row)
            await session.flush()
            await set_values(session, contour, row.id, set(), set(item["condition_value_ids"]))
            added += 1
            continue
        changed = (row.source_number, row.sort) != (source, sort)
        row.source_number, row.sort = source, sort
        wanted = set(item["condition_value_ids"])
        if await set_values(session, contour, row.id, values.get(row.id, set()), wanted):
            changed = True
        updated += changed
    for gone in current.values():
        await session.delete(gone)
    if added or updated or current:
        comment = artifacts_comment(added, len(current), updated)
        session.add(journal(contour, user.id, GATE_ENTITY, str(gate.id), "artifacts", comment))
    await session.commit()
    log.info(
        "project_gate_artifacts_replaced",
        extra={
            "contour": contour,
            "id": gate.id,
            "added": added,
            "updated": updated,
            "removed": len(current),
        },
    )
    return (await _gates_out(session, contour, [gate]))[0]


async def _check_source(session: AsyncSession, contour: str, number: str) -> None:
    if not is_valid_number(number):
        raise AppError(422, "Некорректный № БП: цифры через точку, например 1.2.3")
    if depth_of(number) == 1:
        raise AppError(422, TYPE_SOURCE)
    if not await known_processes(session, contour, [number]):
        raise AppError(422, f"Процесс {number} не найден в перечне")


# --- этапы процесса -------------------------------------------------------------------------


async def _write(
    session: AsyncSession, contour: str, sets: Mapping[str, Sequence[Pair]], user_id: Any
) -> None:
    """Интервалы процессов заменяют текущие (без commit)."""
    if not sets:
        return
    await session.execute(
        delete(ProcessStage).where(
            ProcessStage.contour == contour, ProcessStage.process_number.in_(list(sets))
        )
    )
    session.add_all(
        ProcessStage(
            contour=contour,
            process_number=number,
            from_stage_id=a,
            to_stage_id=b,
            created_by=user_id,
        )
        for number, pairs in sets.items()
        for a, b in pairs
    )
    await session.flush()


async def set_process_stages(
    session: AsyncSession,
    contour: str,
    number: str,
    items: Sequence[Mapping[str, int]],
    user: User,
) -> tuple[str | None, str | None] | None:
    """Интервалы процесса из карточки (без commit): (было, стало) текстом «2; 4–5» для истории
    правок или None — без изменений. Этапа нет в контуре — 404; тип (уровень 1), конец раньше
    начала, пересечение — 422."""
    if items and depth_of(number) == 1:
        raise AppError(422, TYPE_STAGES)
    position = await _positions(session, contour)
    pairs = [(i["from_stage_id"], i["to_stage_id"]) for i in items]
    if any(stage_id not in position for pair in pairs for stage_id in pair):
        raise AppError(404, NO_STAGE)

    def numbers(found: Iterable[Pair]) -> list[Interval]:
        return [(position[a], position[b]) for a, b in found]

    if rules.reversed_interval(numbers(pairs)):
        raise AppError(422, REVERSED)
    if rules.overlapping(numbers(pairs)):
        raise AppError(422, OVERLAP)
    rows = await interval_rows(session, contour, number)
    current = _grouped(rows, position).get(number, [])
    if set(current) == set(pairs):
        return None
    await _write(session, contour, {number: pairs}, user.id)
    return rules.format_cell(numbers(current)), rules.format_cell(numbers(pairs))


# --- столбец «Этапы» листа «Бизнес-процессы» ------------------------------------------------


@dataclass
class StagePlan:
    """Разница столбца «Этапы» с этапами процессов; без столбца — пусто."""

    report: dict[str, Any]
    sets: dict[str, list[Pair]] = field(default_factory=dict)


async def plan_import(
    session: AsyncSession, contour: str, cells: Sequence[tuple[int, str, object]] | None
) -> StagePlan:
    """cells — (строка, номер, ячейка) процессов файла, None — столбца нет (этапы сохраняются).
    Ячейка заменяет этапы процесса, пустая — очищает. Предупреждения (этапы не меняются):
    bad_stages — ошибка записи, конец раньше начала или пересечение, unknown_stage — этапа
    с таким номером нет, type_stages — у типа (уровень 1) этапов не бывает. changed — изменённые
    процессы: {number, old, new} номерами этапов. Номера ячейки — текущего порядка: файл,
    выгруженный до перестановки этапов, назначит другие этапы, это видно только здесь."""
    warnings: list[dict[str, Any]] = []
    changed: list[dict[str, Any]] = []
    plan = StagePlan({"processes_changed": 0, "changed": changed, "warnings": warnings})
    if cells is None:
        return plan
    stages = await contour_stages(session, contour)
    by_number = {s.sort: s.id for s in stages}
    position = {s.id: s.sort for s in stages}
    current = _grouped(await interval_rows(session, contour), position)
    for row, number, raw in cells:
        code = None
        try:
            intervals = rules.parse_cell(raw)
        except ValueError:
            code = "bad_stages"
        else:
            if intervals and depth_of(number) == 1:
                code = "type_stages"
            elif any(n not in by_number for pair in intervals for n in pair):
                code = "unknown_stage"
        if code:
            warnings.append({"row": row, "code": code, "number": number})
            continue
        pairs = [(by_number[a], by_number[b]) for a, b in intervals]
        old = current.get(number, [])
        if depth_of(number) > 1 and pairs != old:
            plan.sets[number] = pairs
            changed.append(
                {
                    "number": number,
                    "old": rules.format_cell((position[a], position[b]) for a, b in old),
                    "new": rules.format_cell(intervals),
                }
            )
    plan.report["processes_changed"] = len(plan.sets)
    return plan


async def apply_import(session: AsyncSession, contour: str, plan: StagePlan, user_id: Any) -> None:
    """Запись этапов из файла; журнал — по строке на изменённый процесс (без commit)."""
    await _write(session, contour, plan.sets, user_id)
    for item in plan.report["changed"]:
        comment = f"загрузка карты: {rules.change_text(item['old'], item['new'])}"
        session.add(journal(contour, user_id, PROCESS_ENTITY, item["number"], FIELD, comment))


async def process_cells(session: AsyncSession, contour: str) -> dict[str, str]:
    """Номер процесса -> текст столбца «Этапы» выгрузки."""
    position = await _positions(session, contour)
    grouped = _grouped(await interval_rows(session, contour), position)
    return {
        n: text
        for n, pairs in grouped.items()
        if (text := rules.format_cell((position[a], position[b]) for a, b in pairs))
    }
