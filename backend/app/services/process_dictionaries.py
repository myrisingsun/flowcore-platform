"""Справочники процессов «Документы и информация» и «Внешние стороны» (спринт 45, ADR-35).

Записи контура: название (name_key — только process_flows.name_key), у документов — вид
(ARTIFACT_KINDS, NULL — «вид не указан»), описание, порядок. Выход процесса и передача
с названием ссылаются на запись «Документы и информация», внешний конец передачи — на запись
«Внешние стороны»; их тексты — копии названий записей.

Текст из карточки или листа Excel находит запись по name_key — в копию пишется её написание;
не нашлось — запись создаётся в той же транзакции (вид не указан, в конце порядка). Сама
запись при этом не меняется. В справочнике контура не больше MAX_ENTRIES записей.

Страница справочников (API /process-model/artifacts и /parties): создание (тот же name_key —
409), правка вида и описания, переименование — копии во всех выходах и передачах одной
транзакцией (name_key другой записи — 409, копия не помещается в строку уникального индекса
передачи — 422), удаление только неиспользуемой записи (409 со счётчиками), объединение
«А в Б»: ссылки А переходят к Б, копии получают название Б, совпавшие выходы одного процесса
и передачи с теми же концами склеиваются (остаются выход и передача Б с условиями
и примечанием, отметка «запускает получателя» — если была у любой), А удаляется. Артефакты
гейтов (ADR-45) ссылаются на запись «Документы и информация» без копии названия: используемая
ими запись не удаляется, при объединении они переходят к Б (в гейте с Б строка А удаляется).
Изменения —
под блокировкой перечня контура (process_import.contour_lock): все проверки (занятое название,
длина копии, самообъединение) идут под ней до записи, а нарушение ограничения БД, которого эти
проверки не ждут, — ошибка сервера, а не «Такая запись уже есть».

Названия и описания — свободные тексты: в логи, change_log и тексты ошибок не попадают
(журнал — entity process_artifact / external_party, id записи, в комментарии — id
и счётчики).
"""

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from sqlalchemy import ColumnElement, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    ExternalParty,
    GateArtifact,
    GateArtifactCondition,
    ProcessArtifact,
    ProcessConditionValue,
    ProcessFlow,
    ProcessOutput,
    User,
)
from app.domain import process_stages as rules
from app.services.process_import import clean_name, clean_text, contour_lock

log = get_logger(__name__)

ARTIFACT_KINDS: dict[str, str] = {
    "document": "Документ",
    "information": "Информация",
    "decision": "Решение",
    "material": "Материальный ресурс",
    "other": "Другое",
}
MAX_ENTRIES = 5000  # записей в каждом справочнике контура
FULL = f"В справочнике уже {MAX_ENTRIES} записей"
# поля журнала записи справочника
CREATED = "created"
RENAMED = "renamed"
UPDATED = "updated"
DELETED = "deleted"
MERGED = "merged"
NAME_MAX = {"process_artifact": 500, "external_party": 300}  # символов названия
DESCRIPTION_MAX = 2000

NOT_FOUND = "Запись не найдена"
DUPLICATE = "Такая запись уже есть"
TAKEN = "Такая запись уже есть — объедините записи"
SELF_MERGE = "Нельзя объединить запись с самой собой"
EMPTY = "Укажите название записи"
NAME_TOO_LONG = "Название записи слишком длинное"
DESCRIPTION_TOO_LONG = "Описание записи слишком длинное"
BAD_KIND = "Вид записи — документ, информация, решение, материальный ресурс или другое"

Entry = ProcessArtifact | ExternalParty


def name_key(name: str) -> str:
    """name_key записи — process_flows.name_key (единственный расчёт); импорт при вызове:
    process_flows сам использует этот модуль."""
    from app.services.process_flows import name_key as key  # noqa: PLC0415 — цикл импорта

    return key(name)


def _journal(
    contour: str, user_id: Any, entry: Entry, fld: str, comment: str | None = None
) -> ChangeLog:
    """Журнал записи справочника: entity — имя таблицы, ключ — id, без названия; comment —
    только id и счётчики."""
    return ChangeLog(
        contour=contour,
        user_id=user_id,
        entity=entry.__tablename__,
        entity_key=str(entry.id),
        field=fld,
        old_value=None,
        new_value=None,
        comment=comment,
    )


async def by_key[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str
) -> dict[str, E]:
    """Записи справочника контура: name_key -> запись."""
    rows = await session.execute(select(model).where(model.contour == contour))
    return {e.name_key: e for e in rows.scalars()}


async def add_entries[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, names: Iterable[str], user_id: Any
) -> list[E]:
    """Новые записи по порядку (без commit, под блокировкой перечня контура): названия
    с новыми name_key, без повторов; вид не указан, порядок — после последней записи.
    Справочник переполнится — 422. Журнал — id каждой записи."""
    wanted = list(names)
    if not wanted:
        return []
    count, last = (
        await session.execute(
            select(func.count(), func.max(model.sort)).where(model.contour == contour)
        )
    ).one()
    if count + len(wanted) > MAX_ENTRIES:
        raise AppError(422, FULL)
    created: list[E] = []
    for sort, name in enumerate(wanted, start=(last or 0) + 1):
        entry = model(
            contour=contour,
            name=name,
            name_key=name_key(name),
            sort=sort,
            created_by=user_id,
        )
        session.add(entry)
        created.append(entry)
    await session.flush()
    for entry in created:
        session.add(_journal(contour, user_id, entry, CREATED))
    return created


async def _find[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, key: str
) -> E | None:
    """Запись справочника контура по name_key."""
    stmt = select(model).where(model.contour == contour, model.name_key == key)
    return (await session.execute(stmt)).scalar_one_or_none()


async def _entry_for[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, name: str, user: User
) -> E:
    found = await _find(session, model, contour, name_key(name))
    if found is not None:
        return found
    [entry] = await add_entries(session, model, contour, [name], user.id)
    return entry


async def artifact_for(
    session: AsyncSession, contour: str, name: str, user: User
) -> ProcessArtifact:
    """Запись «Документы и информация» для названия: по name_key или новая (без commit,
    под блокировкой перечня контура). name — не пустой name_key."""
    return await _entry_for(session, ProcessArtifact, contour, name, user)


async def party_for(session: AsyncSession, contour: str, name: str, user: User) -> ExternalParty:
    """Запись «Внешние стороны» для текста конца: по name_key или новая (без commit, под
    блокировкой перечня контура). name — не пустой name_key."""
    return await _entry_for(session, ExternalParty, contour, name, user)


class SheetEntries[E: (ProcessArtifact, ExternalParty)]:
    """Сопоставление текстов листа загрузки со справочником контура (без записи в БД):
    известный name_key — написание записи, новый — написание первого текста (added, по
    порядку появления). После add_missing у каждого ключа есть id."""

    def __init__(self, model: type[E], existing: Mapping[str, E]) -> None:
        self.model: type[E] = model
        self.names = {k: e.name for k, e in existing.items()}
        self.ids = {k: e.id for k, e in existing.items()}
        self.added: list[str] = []  # name_key новых записей

    def name(self, text: str) -> str:
        """Написание записи для текста (новый ключ запоминается с этим написанием)."""
        key = name_key(text)
        if key not in self.names:
            self.names[key] = text
            self.added.append(key)
        return self.names[key]

    def id_of(self, text: str | None) -> int | None:
        """id записи текста (пусто — None)."""
        key = name_key(text or "")
        return self.ids[key] if key else None

    @property
    def full(self) -> bool:
        """С новыми записями справочник больше MAX_ENTRIES."""
        return len(self.names) > MAX_ENTRIES


async def sheet_entries[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str
) -> SheetEntries[E]:
    return SheetEntries(model, await by_key(session, model, contour))


async def add_missing[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, contour: str, entries: SheetEntries[E], user_id: Any
) -> None:
    """Записи для новых ключей листа (без commit): id — в entries.ids."""
    created = await add_entries(
        session, entries.model, contour, (entries.names[k] for k in entries.added), user_id
    )
    entries.ids.update({e.name_key: e.id for e in created})


# --- страница справочников: чтение, создание, правка, удаление, объединение -----------------


def artifact_out(entry: ProcessArtifact) -> dict[str, Any]:
    return {
        "id": entry.id,
        "name": entry.name,
        "kind": entry.kind,
        "description": entry.description,
        "sort": entry.sort,
    }


def party_out(entry: ExternalParty) -> dict[str, Any]:
    return {
        "id": entry.id,
        "name": entry.name,
        "description": entry.description,
        "sort": entry.sort,
    }


def _out(entry: Entry) -> dict[str, Any]:
    return artifact_out(entry) if isinstance(entry, ProcessArtifact) else party_out(entry)


async def _ordered[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str
) -> list[E]:
    rows = await session.execute(
        select(model).where(model.contour == contour).order_by(model.sort, model.id)
    )
    return list(rows.scalars())


async def list_artifacts(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Записи «Документы и информация» контура по порядку (sort, id)."""
    return [artifact_out(e) for e in await _ordered(session, ProcessArtifact, contour)]


async def list_parties(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Записи «Внешние стороны» контура по порядку (sort, id)."""
    return [party_out(e) for e in await _ordered(session, ExternalParty, contour)]


def _key_too_long(key: str, *texts: str | None) -> bool:
    """process_flows.key_too_long: name_key и внешняя сторона не помещаются в строку
    уникального индекса передачи (импорт при вызове — цикл импорта)."""
    from app.services.process_flows import key_too_long  # noqa: PLC0415 — цикл импорта

    return key_too_long(key, *texts)


def _copy_too_long(model: type[Entry]) -> AppError:
    """422: копия названия записи не помещается в строку уникального индекса передачи —
    прежний текст выхода (документы и информация) или связи (внешние стороны)."""
    from app.services import process_flows, process_outputs  # noqa: PLC0415 — цикл импорта

    if model is ProcessArtifact:
        return AppError(422, process_outputs.TOO_LONG)
    return AppError(422, process_flows.MESSAGES["name_too_long"])


def _values(model: type[Entry], data: Mapping[str, Any]) -> dict[str, Any]:
    """Переданные поля запроса в значения записи: название — в одну строку (как у выхода
    и концов связи), описание — как после выгрузки в Excel и загрузки обратно. Значения
    в текст ошибки не попадают."""
    out: dict[str, Any] = {}
    if "name" in data:
        out["name"] = clean_name(data["name"])
        key = name_key(out["name"])
        if not key:
            raise AppError(422, EMPTY)
        if len(out["name"]) > NAME_MAX[model.__tablename__] or _key_too_long(key):
            raise AppError(422, NAME_TOO_LONG)
    if "kind" in data:
        if data["kind"] is not None and data["kind"] not in ARTIFACT_KINDS:
            raise AppError(422, BAD_KIND)
        out["kind"] = data["kind"]
    if "description" in data:
        out["description"] = clean_text(data["description"]) or None
        if len(out["description"] or "") > DESCRIPTION_MAX:
            raise AppError(422, DESCRIPTION_TOO_LONG)
    return out


async def _get[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, entry_id: int
) -> E:
    entry = await session.get(model, entry_id)
    if entry is None or entry.contour != contour:
        raise AppError(404, NOT_FOUND)
    return entry


async def _outputs(session: AsyncSession, contour: str, entry: Entry) -> list[ProcessOutput]:
    """Выходы с записью «Документы и информация» по id (у внешней стороны выходов нет)."""
    if not isinstance(entry, ProcessArtifact):
        return []
    rows = await session.execute(
        select(ProcessOutput)
        .where(ProcessOutput.contour == contour, ProcessOutput.artifact_id == entry.id)
        .order_by(ProcessOutput.id)
    )
    return list(rows.scalars())


async def _flows(session: AsyncSession, contour: str, entry: Entry) -> list[ProcessFlow]:
    """Передачи с записью по id: название (документы и информация) или конец (стороны)."""
    refers: ColumnElement[bool]
    if isinstance(entry, ProcessArtifact):
        refers = ProcessFlow.artifact_id == entry.id
    else:
        refers = or_(
            ProcessFlow.source_party_id == entry.id, ProcessFlow.target_party_id == entry.id
        )
    rows = await session.execute(
        select(ProcessFlow).where(ProcessFlow.contour == contour, refers).order_by(ProcessFlow.id)
    )
    return list(rows.scalars())


async def _gate_rows(session: AsyncSession, contour: str, entry: Entry) -> list[GateArtifact]:
    """Артефакты гейтов с записью «Документы и информация» (у внешней стороны их нет)."""
    if not isinstance(entry, ProcessArtifact):
        return []
    rows = await session.execute(
        select(GateArtifact)
        .where(GateArtifact.contour == contour, GateArtifact.artifact_id == entry.id)
        .order_by(GateArtifact.id)
    )
    return list(rows.scalars())


def _processes(outputs: Iterable[ProcessOutput], flows: Iterable[ProcessFlow]) -> int:
    """Процессов затронуто: у выхода — его процесс, у передачи — источник-процесс, иначе
    получатель (как номер в журнале связей)."""
    numbers = {o.process_number for o in outputs}
    numbers |= {f.source_number or f.target_number or "" for f in flows}
    return len(numbers)


def _party_texts(flow: ProcessFlow, party_id: int, name: str) -> tuple[str | None, str | None]:
    """Тексты концов передачи: конец-запись party_id получает название name."""
    return (
        name if flow.source_party_id == party_id else flow.source_text,
        name if flow.target_party_id == party_id else flow.target_text,
    )


def _rename_copies(
    entry: Entry,
    name: str,
    key: str,
    outputs: Sequence[ProcessOutput],
    flows: Sequence[ProcessFlow],
) -> None:
    """Новое название записи и её копий (без commit): у документа — выходы и передачи
    (название и name_key), у стороны — тексты её концов. Копия не помещается в строку
    уникального индекса передачи — 422 до любых изменений."""
    if isinstance(entry, ProcessArtifact):
        if any(_key_too_long(key, f.source_text, f.target_text) for f in flows):
            raise _copy_too_long(ProcessArtifact)
        for output in outputs:
            output.name, output.name_key = name, key
        for flow in flows:
            flow.name, flow.name_key = name, key
    else:
        if any(_key_too_long(f.name_key, *_party_texts(f, entry.id, name)) for f in flows):
            raise _copy_too_long(ExternalParty)
        for flow in flows:
            flow.source_text, flow.target_text = _party_texts(flow, entry.id, name)
    entry.name, entry.name_key = name, key


def _uses_comment(
    entry: Entry, outputs: Sequence[ProcessOutput], flows: Sequence[ProcessFlow]
) -> str:
    """Комментарий журнала переименования: только счётчики."""
    processes = _processes(outputs, flows)
    if isinstance(entry, ProcessArtifact):
        return f"процессов {processes}, выходов {len(outputs)}, связей {len(flows)}"
    return f"процессов {processes}, связей {len(flows)}"


async def _create[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новая запись (admin и пользователь): то же название без учёта регистра и пробелов —
    409; справочник полон — 422; порядок — после последней записи; журнал — created."""
    v = _values(model, data)
    await contour_lock(session, contour)
    if await _find(session, model, contour, name_key(v["name"])) is not None:
        raise AppError(409, DUPLICATE)
    [entry] = await add_entries(session, model, contour, [v["name"]], user.id)
    for k in ("kind", "description"):
        if k in v:
            setattr(entry, k, v[k])
    await session.commit()
    log.info(f"{model.__tablename__}_created", extra={"contour": contour, "id": entry.id})
    return _out(entry)


async def _update[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession,
    model: type[E],
    contour: str,
    entry_id: int,
    data: Mapping[str, Any],
    user: User,
) -> dict[str, Any]:
    """Правка записи: переданные поля заменяются; без изменений — без записи в журнал.
    Новое название (и только другое написание) меняет копии во всех выходах и передачах
    одной транзакцией — журнал renamed со счётчиками; name_key другой записи — 409, копия
    не помещается в ключ передачи — 422. Вид и описание — журнал updated, без значений."""
    changes = _values(model, data)
    await contour_lock(session, contour)
    entry = await _get(session, model, contour, entry_id)
    renamed = "name" in changes and changes["name"] != entry.name
    if renamed:
        key = name_key(changes["name"])
        if key != entry.name_key and await _find(session, model, contour, key) is not None:
            raise AppError(409, TAKEN)
        outputs = await _outputs(session, contour, entry)
        flows = await _flows(session, contour, entry)
        _rename_copies(entry, changes["name"], key, outputs, flows)
        comment = _uses_comment(entry, outputs, flows)
        session.add(_journal(contour, user.id, entry, RENAMED, comment))
    changed = [
        k for k in ("kind", "description") if k in changes and changes[k] != getattr(entry, k)
    ]
    for k in changed:
        setattr(entry, k, changes[k])
    if changed:
        session.add(_journal(contour, user.id, entry, UPDATED))
    if renamed or changed:
        await session.commit()
        event = f"{model.__tablename__}_{RENAMED if renamed else UPDATED}"
        log.info(event, extra={"contour": contour, "id": entry.id, "fields": changed})
    return _out(entry)


async def _delete[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession, model: type[E], contour: str, entry_id: int, user: User
) -> None:
    """Удаление неиспользуемой записи. Есть выход, передача или артефакт гейта с ней — 409
    «Используется: процессов N, связей M[, артефактов гейтов K]» (процессы — как
    в _processes)."""
    await contour_lock(session, contour)
    entry = await _get(session, model, contour, entry_id)
    outputs = await _outputs(session, contour, entry)
    flows = await _flows(session, contour, entry)
    gates = len(await _gate_rows(session, contour, entry))
    if outputs or flows or gates:
        text = f"Используется: процессов {_processes(outputs, flows)}, связей {len(flows)}"
        raise AppError(409, f"{text}, артефактов гейтов {gates}" if gates else text)
    await session.delete(entry)
    session.add(_journal(contour, user.id, entry, DELETED))
    await session.commit()
    log.info(f"{model.__tablename__}_deleted", extra={"contour": contour, "id": entry_id})


_NATURAL = ("source_number", "source_text", "target_number", "target_text", "name_key")


def _natural(flow: ProcessFlow, values: Mapping[str, Any]) -> tuple[Any, ...]:
    """Концы и name_key передачи (uq_process_flow_ends_name) с новыми значениями values."""
    return tuple(values.get(k, getattr(flow, k)) for k in _NATURAL)


def _merged_values(
    flow: ProcessFlow, source: Entry, into: Entry, moved: Mapping[int, ProcessOutput]
) -> dict[str, Any]:
    """Новые значения передачи записи source после перехода к into: название и выход
    (выход, склеенный с выходом into, — тот выход) или концы-записи и их тексты."""
    if isinstance(into, ProcessArtifact):
        output = moved.get(flow.output_id) if flow.output_id is not None else None
        return {
            "artifact_id": into.id,
            "name": into.name,
            "name_key": into.name_key,
            "output_id": output.id if output is not None else flow.output_id,
        }
    values: dict[str, Any] = {}
    if flow.source_party_id == source.id:
        values |= {"source_party_id": into.id, "source_text": into.name}
    if flow.target_party_id == source.id:
        values |= {"target_party_id": into.id, "target_text": into.name}
    return values


async def _gate_conditions(
    session: AsyncSession, contour: str, rows: Iterable[GateArtifact]
) -> dict[int, dict[int, set[int]]]:
    """id артефакта гейта -> условие -> значения."""
    found = await session.execute(
        select(
            GateArtifactCondition.gate_artifact_id,
            ProcessConditionValue.condition_id,
            ProcessConditionValue.id,
        )
        .join(ProcessConditionValue, ProcessConditionValue.id == GateArtifactCondition.value_id)
        .where(
            GateArtifactCondition.contour == contour,
            GateArtifactCondition.gate_artifact_id.in_([r.id for r in rows]),
        )
    )
    out: dict[int, dict[int, set[int]]] = {}
    for row_id, condition_id, value_id in found.all():
        out.setdefault(row_id, {}).setdefault(condition_id, set()).add(value_id)
    return out


def _source_dropped(row: GateArtifact, kept: GateArtifact) -> bool:
    """Источники обоих артефактов указаны и разные: при склейке источник row снимается."""
    return None not in (row.source_number, kept.source_number) and (
        row.source_number != kept.source_number
    )


async def _merge_gate_rows(
    session: AsyncSession,
    contour: str,
    source: Entry,
    into: Entry,
    gates: Sequence[GateArtifact],
    into_rows: Mapping[int, GateArtifact],
    user: User,
) -> None:
    """Артефакты гейтов при объединении документов (без commit): строка source переходит к into,
    а в гейте, где into уже есть, склеивается с его строкой. Склеенный артефакт обязателен везде,
    где был обязателен любой из двух (rules.merged_conditions); пустой источник берётся у source,
    из двух разных остаётся источник into — второй назван в журнале гейта. into_rows — id гейта ->
    строка into."""
    conditions = await _gate_conditions(session, contour, [*gates, *into_rows.values()])
    for row in gates:
        comment = f"объединение документов: запись {source.id} в {into.id}"
        kept = into_rows.get(row.gate_id)
        if kept is None:
            row.artifact_id = into.id
        else:
            old = conditions.get(kept.id, {})
            new = rules.merged_conditions(old, conditions.get(row.id, {}))
            had, wanted = (set().union(*c.values()) for c in (old, new))
            if gone := had - wanted:
                await session.execute(
                    delete(GateArtifactCondition).where(
                        GateArtifactCondition.contour == contour,
                        GateArtifactCondition.gate_artifact_id == kept.id,
                        GateArtifactCondition.value_id.in_(gone),
                    )
                )
            session.add_all(
                GateArtifactCondition(contour=contour, gate_artifact_id=kept.id, value_id=v)
                for v in sorted(wanted - had)
            )
            comment += f", строки склеены, условия: +{len(wanted - had)} −{len(gone)}"
            if _source_dropped(row, kept):
                comment += f", источник {kept.source_number}, снят {row.source_number}"
            kept.source_number = kept.source_number or row.source_number
            await session.delete(row)
        session.add(
            ChangeLog(
                contour=contour,
                user_id=user.id,
                entity="project_gate",
                entity_key=str(row.gate_id),
                field="artifacts",
                comment=comment,
            )
        )
    await session.flush()


async def _merge[E: (ProcessArtifact, ExternalParty)](
    session: AsyncSession,
    model: type[E],
    contour: str,
    source_id: int,
    into_id: int,
    user: User,
    dry_run: bool,
) -> dict[str, int]:
    """Объединение записи source_id в into_id. Выход source у процесса, где есть выход into,
    склеивается с ним (передачи переходят к выходу into); передача, совпавшая после перехода
    с передачей into (концы и name_key), склеивается с ней: условия и примечание — into,
    отметка «запускает получателя» — если была у любой; остальные выходы и передачи
    ссылаются на into с его названием; артефакты гейтов переходят к into, а в гейте, где into
    уже есть, остаётся его строка (_merge_gate_rows); запись source удаляется.
    422 — запись с самой собой или копия не помещается в ключ передачи; 404 — записи нет
    в контуре. dry_run — только счётчики (как в ответе), без изменений. Журнал source — merged, id
    into и счётчики."""
    if source_id == into_id:
        raise AppError(422, SELF_MERGE)
    await contour_lock(session, contour)
    source = await _get(session, model, contour, source_id)
    into = await _get(session, model, contour, into_id)
    outputs = await _outputs(session, contour, source)
    flows = await _flows(session, contour, source)
    targets = {o.process_number: o for o in await _outputs(session, contour, into)}
    moved = {o.id: targets[o.process_number] for o in outputs if o.process_number in targets}
    existing = {_natural(f, {}): f for f in await _flows(session, contour, into)}
    gates = await _gate_rows(session, contour, source)
    values = {f.id: _merged_values(f, source, into, moved) for f in flows}
    collapsed: list[tuple[ProcessFlow, ProcessFlow]] = []
    repointed: list[ProcessFlow] = []
    for flow in flows:
        natural = _natural(flow, values[flow.id])
        if natural in existing:
            collapsed.append((flow, existing[natural]))
        elif _key_too_long(natural[4], natural[1], natural[3]):
            raise _copy_too_long(model)
        else:
            repointed.append(flow)
    into_gates = {g.gate_id: g for g in await _gate_rows(session, contour, into)}
    glued = [(g, into_gates[g.gate_id]) for g in gates if g.gate_id in into_gates]
    counts = {
        "processes": _processes(outputs, flows),
        "outputs_merged": len(moved),
        "flows_merged": len(collapsed),
        "gate_artifacts": len(gates),
        "gate_artifacts_merged": len(glued),
        "gate_sources_dropped": sum(_source_dropped(row, kept) for row, kept in glued),
    }
    if dry_run:
        return counts
    for gone, _ in collapsed:
        await session.delete(gone)  # условия — каскадом
    await session.flush()  # отметка триггера переходит после удаления: частичный индекс
    for gone, kept in collapsed:
        kept.is_trigger = kept.is_trigger or gone.is_trigger
    for flow in repointed:
        for k, value in values[flow.id].items():
            setattr(flow, k, value)
    await session.flush()  # передачи ушли со склеиваемых выходов до их удаления
    for output in outputs:
        if output.id in moved:
            await session.delete(output)
        else:
            output.artifact_id, output.name, output.name_key = into.id, into.name, into.name_key
    await _merge_gate_rows(session, contour, source, into, gates, into_gates, user)
    await session.delete(source)
    comment = (
        f"в запись {into.id}: процессов {counts['processes']}, "
        f"выходов {counts['outputs_merged']}, передач {counts['flows_merged']}"
    )
    if gates:
        comment += f", артефактов гейтов {len(gates)}"
    session.add(_journal(contour, user.id, source, MERGED, comment))
    await session.commit()
    log.info(
        f"{model.__tablename__}_merged",
        extra={"contour": contour, "id": source_id, "into_id": into_id, **counts},
    )
    return counts


async def create_artifact(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    return await _create(session, ProcessArtifact, contour, data, user)


async def update_artifact(
    session: AsyncSession, contour: str, entry_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    return await _update(session, ProcessArtifact, contour, entry_id, data, user)


async def delete_artifact(session: AsyncSession, contour: str, entry_id: int, user: User) -> None:
    await _delete(session, ProcessArtifact, contour, entry_id, user)


async def merge_artifacts(
    session: AsyncSession, contour: str, source_id: int, into_id: int, user: User, dry_run: bool
) -> dict[str, int]:
    return await _merge(session, ProcessArtifact, contour, source_id, into_id, user, dry_run)


async def create_party(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    return await _create(session, ExternalParty, contour, data, user)


async def update_party(
    session: AsyncSession, contour: str, entry_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    return await _update(session, ExternalParty, contour, entry_id, data, user)


async def delete_party(session: AsyncSession, contour: str, entry_id: int, user: User) -> None:
    await _delete(session, ExternalParty, contour, entry_id, user)


async def merge_parties(
    session: AsyncSession, contour: str, source_id: int, into_id: int, user: User, dry_run: bool
) -> dict[str, int]:
    return await _merge(session, ExternalParty, contour, source_id, into_id, user, dry_run)
