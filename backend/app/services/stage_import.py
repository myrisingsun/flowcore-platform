"""Загрузка этапов и гейтов из Excel (спринт 56, ADR-45): вид stages справочников процессов
(services.dictionary_import — вход, отчёт и общие правила: пустая ячейка не меняет поле, ничего
не удаляется, ошибка в любой строке — ничего не записано).

Листы: «Этапы» (обязателен; запись — по названию, «№» — место в порядке), «Гейты» (по коду, этап —
названием), «Артефакты гейтов» (по коду гейта и названию документа). Листов «Гейты»
и «Артефакты гейтов» может не быть. План строится чистой функцией build_plan по состоянию контура;
порядок этапов после загрузки — 1…N без пропусков.

Коды ошибок сверх общих: bad_stage_number — «№» не целое число от 1; number_taken — «№» занят
другим этапом; order_conflict — порядок нарушит этапы процесса; empty_code / code_too_long —
код гейта; code_not_text — код стал в Excel датой или дробным числом; no_stage — у нового гейта не
указан этап; unknown_stage; stage_taken — у этапа уже есть
гейт; decided_by_too_long; unknown_gate; number_not_text / bad_process / no_process — источник;
bad_conditions — запись условий или неизвестное значение. Значения ячеек в отчёт не попадают."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import date, time
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import GateArtifact, Process, ProcessArtifact, ProjectGate, ProjectStage, User
from app.services import process_conditions, process_dictionaries, process_stages
from app.services.dictionary_import import (
    CONFLICT,
    DESCRIPTION_TOO_LONG,
    EMPTY_NAME,
    LIMIT,
    NAME_TOO_LONG,
    SPECS,
    Entry,
    Plan,
    Row,
    Spec,
    _columns,
    _merge_rows,
    _no_sheet,
)
from app.services.process_conditions import Pair
from app.services.process_import import (
    clean_name,
    clean_text,
    depth_of,
    is_valid_number,
    normalize_number,
)
from app.services.process_stages import name_key
from app.services.xlsx import find_sheet_rows, first_row_number

SPEC = SPECS["stages"]
STAGES, GATES, ARTIFACTS = SPEC.sheet, *(s.sheet for s in SPEC.more)
_SEP = "\x00"  # ключ артефакта: код гейта и название документа

Error = dict[str, Any]  # {sheet, row, code}


def _error(sheet: str, row: int, code: str) -> Error:
    return {"sheet": sheet, "row": row, "code": code}


# --- разбор ---------------------------------------------------------------------------------


@dataclass
class Parsed:
    """Строки листов и ошибки; mentioned — ключи всех названных этапов и гейтов, в том числе
    строк с ошибкой: ссылка на них — не ещё одна ошибка."""

    rows: dict[str, list[Row]] = field(
        default_factory=lambda: {STAGES: [], GATES: [], ARTIFACTS: []}
    )
    errors: list[Error] = field(default_factory=list)
    mentioned: dict[str, set[str]] = field(default_factory=lambda: {STAGES: set(), GATES: set()})


def _number(raw: object) -> int | None:
    """«№» этапа: целое от 1; пусто — None; иначе ValueError."""
    text = normalize_number(raw)
    if not text:
        return None
    if not (text.isascii() and text.isdigit() and 1 <= int(text) <= 9999):
        raise ValueError
    return int(text)


def _stage_row(row_no: int, raw: Mapping[str, Any]) -> Row | str:
    name = clean_name(raw.get("name"))
    if not name:
        return EMPTY_NAME
    if len(name) > process_stages.NAME_MAX:
        return NAME_TOO_LONG
    fields: dict[str, Any] = {}
    try:
        if (number := _number(raw.get("number"))) is not None:
            fields["number"] = number
    except ValueError:
        return "bad_stage_number"
    if description := clean_text(raw.get("description")):
        if len(description) > process_stages.DESCRIPTION_MAX:
            return DESCRIPTION_TOO_LONG
        fields["description"] = description
    return Row(row_no, name, name_key(name), fields)


def _not_text(raw: object) -> bool:
    """Код, который Excel превратил в дату или дробное число: исходного текста уже нет."""
    return isinstance(raw, date | time) or (isinstance(raw, float) and not raw.is_integer())


def _gate_row(row_no: int, raw: Mapping[str, Any]) -> Row | str:
    if _not_text(raw.get("code")):
        return "code_not_text"
    code = clean_name(raw.get("code"))
    if not code:
        return "empty_code"
    if len(code) > process_stages.CODE_MAX:
        return "code_too_long"
    fields: dict[str, Any] = {}
    if name := clean_name(raw.get("name")):
        if len(name) > process_stages.NAME_MAX:
            return NAME_TOO_LONG
        fields["name"] = name
    if decided_by := clean_name(raw.get("decided_by")):
        if len(decided_by) > process_stages.DECIDED_BY_MAX:
            return "decided_by_too_long"
        fields["decided_by"] = decided_by
    if stage := clean_name(raw.get("stage")):
        fields["stage"] = name_key(stage)
    return Row(row_no, code, name_key(code), fields)


def _artifact_row(row_no: int, raw: Mapping[str, Any]) -> Row | str:
    if _not_text(raw.get("gate")):
        return "code_not_text"
    gate = name_key(clean_name(raw.get("gate")))
    if not gate:
        return "empty_code"
    name = clean_name(raw.get("name"))
    key = process_dictionaries.name_key(name)
    if not key:
        return EMPTY_NAME
    if len(name) > process_dictionaries.NAME_MAX[
        "process_artifact"
    ] or process_dictionaries._key_too_long(key):
        return NAME_TOO_LONG
    fields: dict[str, Any] = {}
    source = raw.get("source_number")
    if isinstance(source, float) and not source.is_integer():  # 2.10 числом Excel хранит как 2.1
        return "number_not_text"
    if number := normalize_number(source):
        if not is_valid_number(number) or depth_of(number) == 1:
            return "bad_process"
        fields["source_number"] = number
    try:
        groups = process_conditions.parse_cell(raw.get("conditions"))
    except ValueError:
        return "bad_conditions"
    if groups:
        fields["conditions"] = frozenset((c, v) for c, values in groups.items() for v in values)
    return Row(row_no, name, f"{gate}{_SEP}{key}", fields, gate)


_PARSERS: dict[str, tuple[str, Callable[[int, Mapping[str, Any]], Row | str]]] = {
    STAGES: ("name", _stage_row),  # столбец, по которому узнаётся шапка, и разбор строки
    GATES: ("code", _gate_row),
    ARTIFACTS: ("name", _artifact_row),
}


def _parse_sheet(spec: Spec, data: bytes, parsed: Parsed) -> None:
    head, parse = _PARSERS[spec.sheet]
    found = find_sheet_rows(data, spec.sheet, lambda r: head in _columns(spec, r), only=True)
    if found is None:
        if spec.sheet == STAGES or first_row_number(data, spec.sheet) is not None:
            raise _no_sheet(spec)
        return
    (_, header), *body = found
    cols = _columns(spec, header)
    for row_no, cells in body:
        raw = {f: cells[i] if i < len(cells) else None for f, i in cols.items()}
        if spec.sheet in parsed.mentioned:
            parsed.mentioned[spec.sheet].add(name_key(clean_name(raw.get(head))))
        item = parse(row_no, raw)
        if isinstance(item, str):
            parsed.errors.append(_error(spec.sheet, row_no, item))
        else:
            parsed.rows[spec.sheet].append(item)


def parse(data: bytes) -> Parsed:
    """Строки трёх листов. Нет листа «Этапы» или лист без нужных столбцов — 422."""
    parsed = Parsed()
    for spec in (SPEC, *SPEC.more):
        _parse_sheet(spec, data, parsed)
    return parsed


# --- план -----------------------------------------------------------------------------------


@dataclass
class State:
    """Записи контура по ключам загрузки."""

    stages: dict[str, ProjectStage] = field(default_factory=dict)
    gates: dict[str, ProjectGate] = field(default_factory=dict)
    artifacts: dict[str, GateArtifact] = field(default_factory=dict)  # ключ — как у строк листа
    values: dict[int, set[Pair]] = field(default_factory=dict)  # id артефакта гейта -> условия
    processes: set[str] = field(default_factory=set)  # номера перечня
    pairs: set[Pair] = field(default_factory=set)  # известные значения условий
    documents: set[str] = field(default_factory=set)  # name_key «Документы и информация»


@dataclass
class StageImport:
    """План записи: entries — записи листов, order — ключи этапов по порядку."""

    entries: dict[str, Plan] = field(default_factory=dict)
    order: list[str] = field(default_factory=list)
    created: dict[str, list[str]] = field(default_factory=dict)
    updated: dict[str, list[str]] = field(default_factory=dict)
    unchanged: dict[str, list[str]] = field(default_factory=dict)
    errors: list[Error] = field(default_factory=list)

    def put(self, sheet: str, key: str, exists: bool, changed: bool) -> None:
        where = self.created if not exists else self.updated if changed else self.unchanged
        where[sheet].append(key)

    def fail(self, sheet: str, entry: Entry, code: str, fld: str | None = None) -> None:
        """Ошибка в строках записи (fld — только в тех, где поле указано)."""
        self.errors += [
            _error(sheet, r.row, code) for r in entry.rows if fld is None or fld in r.fields
        ]


def _order(plan: StageImport, state: State) -> list[str]:
    """Порядок этапов: «№» из файла, у остальных — прежний номер, новые без «№» — в конец."""
    entries = plan.entries[STAGES]
    numbers = {k: s.sort for k, s in state.stages.items()}
    numbers |= {k: e.fields["number"] for k, e in entries.items() if "number" in e.fields}
    taken: dict[int, list[str]] = {}
    for key, number in numbers.items():
        taken.setdefault(number, []).append(key)
    for keys in taken.values():
        if len(keys) > 1:
            for key in keys:
                if key in entries:
                    plan.fail(STAGES, entries[key], "number_taken", "number")
    ordered = sorted(numbers, key=numbers.__getitem__)
    return ordered + [k for k in entries if k not in numbers]


def _plan_stages(plan: StageImport, state: State) -> None:
    entries = plan.entries[STAGES]
    plan.order = _order(plan, state)
    position = {k: i for i, k in enumerate(plan.order, start=1)}
    room = process_stages.MAX_STAGES - len(state.stages)
    for i, key in enumerate(k for k in entries if k not in state.stages):
        if i >= room:
            plan.errors.append(_error(STAGES, entries[key].rows[0].row, LIMIT))
    for key, entry in entries.items():
        stage = state.stages.get(key)
        changed = stage is not None and (
            stage.sort != position[key]
            or entry.fields.get("description", stage.description) != stage.description
        )
        plan.put(STAGES, key, stage is not None, changed)


def _plan_gates(plan: StageImport, state: State, parsed: Parsed) -> None:
    entries = plan.entries[GATES]
    known = state.stages.keys() | parsed.mentioned[STAGES]
    stage_keys = {s.id: k for k, s in state.stages.items()}
    # этап мог быть удалён между чтениями (предпросмотр — без блокировки)
    stage_of = {
        k: stage_keys[g.stage_id] for k, g in state.gates.items() if g.stage_id in stage_keys
    }
    for key, entry in entries.items():
        gate, stage = state.gates.get(key), entry.fields.get("stage")
        if stage is not None and stage not in known:
            plan.fail(GATES, entry, "unknown_stage", "stage")
            continue
        if gate is None and "name" not in entry.fields:
            plan.fail(GATES, entry, EMPTY_NAME)
        if gate is None and stage is None:
            plan.fail(GATES, entry, "no_stage")
            continue
        changed = gate is not None and any(
            value != (stage_of.get(key) if f == "stage" else getattr(gate, f))
            for f, value in entry.fields.items()
        )
        plan.put(GATES, key, gate is not None, changed)
        if stage is not None:
            stage_of[key] = stage
    owners: dict[str, list[str]] = {}
    for key, stage in stage_of.items():
        owners.setdefault(stage, []).append(key)
    for keys in owners.values():
        if len(keys) > 1:
            for key in keys:
                if key in entries:
                    plan.fail(GATES, entries[key], "stage_taken", "stage")


def _plan_artifacts(plan: StageImport, state: State, parsed: Parsed) -> None:
    entries = plan.entries[ARTIFACTS]
    known = state.gates.keys() | parsed.mentioned[GATES]
    count: dict[str, int] = {}
    for key in state.artifacts:
        gate_key = key.split(_SEP)[0]
        count[gate_key] = count.get(gate_key, 0) + 1
    documents = set(state.documents)
    for key, entry in entries.items():
        gate_key, document = key.split(_SEP)
        row = state.artifacts.get(key)
        source = entry.fields.get("source_number")
        if gate_key not in known:
            plan.fail(ARTIFACTS, entry, "unknown_gate")
            continue
        # «разрыв», который уже стоит у артефакта, — не ошибка: шаблон загружается обратно
        if source and source not in state.processes and (not row or row.source_number != source):
            plan.fail(ARTIFACTS, entry, "no_process", "source_number")
        conditions = entry.fields.get("conditions")
        if conditions and not conditions <= state.pairs:
            plan.fail(ARTIFACTS, entry, "bad_conditions", "conditions")
        if row is None:
            count[gate_key] = count.get(gate_key, 0) + 1
            documents.add(document)
            if (
                count[gate_key] > process_stages.MAX_ARTIFACTS
                or len(documents) > process_dictionaries.MAX_ENTRIES
            ):
                plan.errors.append(_error(ARTIFACTS, entry.rows[0].row, LIMIT))
        changed = row is not None and (
            (source is not None and source != row.source_number)
            or (conditions is not None and conditions != state.values.get(row.id, set()))
        )
        plan.put(ARTIFACTS, key, row is not None, changed)


def build_plan(parsed: Parsed, state: State) -> StageImport:
    """План загрузки: без БД. Записи со строками-конфликтами дальше не проверяются."""
    plan = StageImport(errors=list(parsed.errors))
    for sheet, rows in parsed.rows.items():
        entries, conflicts = _merge_rows(rows)
        bad = {e["row"] for e in conflicts}
        plan.errors += [_error(sheet, row, CONFLICT) for row in bad]
        plan.entries[sheet] = {
            k: e for k, e in entries.items() if not any(r.row in bad for r in e.rows)
        }
        plan.created[sheet], plan.updated[sheet], plan.unchanged[sheet] = [], [], []
    _plan_stages(plan, state)
    _plan_gates(plan, state, parsed)
    _plan_artifacts(plan, state, parsed)
    return plan


# --- состояние контура и запись -------------------------------------------------------------


async def load_state(session: AsyncSession, contour: str) -> State:
    dictionary = await process_conditions.dictionary(session, contour)
    pairs = dictionary.keys()
    gates = {g.id: g for g in await process_stages.contour_gates(session, contour)}
    numbers = await session.execute(select(Process.number).where(Process.contour == contour))
    documents = await process_dictionaries.by_key(session, ProcessArtifact, contour)
    return State(
        stages={s.name_key: s for s in await process_stages.contour_stages(session, contour)},
        gates={g.code_key: g for g in gates.values()},
        artifacts={
            f"{gates[row.gate_id].code_key}{_SEP}{process_dictionaries.name_key(name)}": row
            for row, name in await process_stages.gate_artifacts(session, contour)
            if row.gate_id in gates
        },
        values={
            i: {pairs[v] for v in ids if v in pairs}
            for i, ids in (await process_stages.artifact_values(session, contour)).items()
        },
        processes=set(numbers.scalars()),
        pairs=set(pairs.values()),
        documents=set(documents),
    )


async def _write_stages(
    session: AsyncSession, contour: str, plan: StageImport, state: State, user: User
) -> dict[str, ProjectStage]:
    stages = dict(state.stages)
    entries = plan.entries[STAGES]
    for sort, key in enumerate(plan.order, start=1):
        if key not in stages:
            stages[key] = ProjectStage(
                contour=contour, name=entries[key].name, name_key=key, created_by=user.id
            )
            session.add(stages[key])
        stages[key].sort = sort
        if key in entries and "description" in entries[key].fields:
            stages[key].description = entries[key].fields["description"]
    await session.flush()
    return stages


async def _write_gates(
    session: AsyncSession,
    contour: str,
    plan: StageImport,
    state: State,
    stages: Mapping[str, ProjectStage],
    user: User,
) -> dict[str, ProjectGate]:
    gates = dict(state.gates)
    for key, entry in plan.entries[GATES].items():
        values = dict(entry.fields)
        if "stage" in values:
            values["stage_id"] = stages[values.pop("stage")].id
        if key not in gates:
            gates[key] = ProjectGate(
                contour=contour, code=entry.name, code_key=key, created_by=user.id
            )
            session.add(gates[key])
        for fld, value in values.items():
            setattr(gates[key], fld, value)
    await session.flush()
    return gates


async def _write_artifacts(
    session: AsyncSession,
    contour: str,
    plan: StageImport,
    state: State,
    gates: Mapping[str, ProjectGate],
    user: User,
) -> None:
    entries = plan.entries[ARTIFACTS]
    pairs = (await process_conditions.dictionary(session, contour)).keys()
    ids = {pair: value_id for value_id, pair in pairs.items()}
    last: dict[int, int] = {}
    for row in state.artifacts.values():
        last[row.gate_id] = max(last.get(row.gate_id, 0), row.sort)
    counts: dict[int, list[int]] = {}  # id гейта -> [новых, изменённых]
    for key in (*plan.created[ARTIFACTS], *plan.updated[ARTIFACTS]):
        gate_key, _ = key.split(_SEP)
        gate_id, fields = gates[gate_key].id, entries[key].fields
        existing = state.artifacts.get(key)
        if existing is None:
            document = await process_dictionaries.artifact_for(
                session, contour, entries[key].name, user
            )
            last[gate_id] = last.get(gate_id, 0) + 1
            row = GateArtifact(
                contour=contour,
                gate_id=gate_id,
                artifact_id=document.id,
                sort=last[gate_id],
                created_by=user.id,
            )
            session.add(row)
        else:
            row = existing
        if "source_number" in fields:
            row.source_number = fields["source_number"]
        await session.flush()
        if "conditions" in fields:
            current = {ids[p] for p in state.values.get(row.id, set())}
            wanted = {ids[p] for p in fields["conditions"]}
            await process_stages.set_values(session, contour, row.id, current, wanted)
        counts.setdefault(gate_id, [0, 0])[existing is not None] += 1
    for gate_id, (added, updated) in sorted(counts.items()):
        comment = process_stages.artifacts_comment(added, 0, updated)
        session.add(
            process_stages.journal(
                contour, user.id, process_stages.GATE_ENTITY, str(gate_id), "artifacts", comment
            )
        )


async def run(
    session: AsyncSession, contour: str, parsed: Parsed, user: User, dry_run: bool
) -> StageImport:
    """План загрузки и, если ошибок нет и это не предпросмотр, запись (без commit)."""
    state = await load_state(session, contour)
    plan = build_plan(parsed, state)
    # порядок проверяется по известным этапам: интервалы ссылаются только на них
    position = {
        state.stages[k].id: i for i, k in enumerate(plan.order, start=1) if k in state.stages
    }
    blocked, dangling = await process_stages.check_order(session, contour, position)
    if blocked:
        entries = plan.entries[STAGES]
        for key in plan.updated[STAGES]:
            if "number" in entries[key].fields and (
                state.stages[key].sort != position[state.stages[key].id]
            ):
                plan.fail(STAGES, entries[key], "order_conflict", "number")
    if plan.errors or dry_run:
        return plan
    await process_stages.drop_intervals(session, contour, dangling, user.id)
    stages = await _write_stages(session, contour, plan, state, user)
    gates = await _write_gates(session, contour, plan, state, stages, user)
    await _write_artifacts(session, contour, plan, state, gates, user)
    written: tuple[tuple[str, str, Mapping[str, Any]], ...] = (
        (STAGES, process_stages.STAGE_ENTITY, stages),
        (GATES, process_stages.GATE_ENTITY, gates),
    )
    for sheet, entity, records in written:
        for action, keys in (("created", plan.created[sheet]), ("updated", plan.updated[sheet])):
            for key in keys:
                session.add(
                    process_stages.journal(contour, user.id, entity, str(records[key].id), action)
                )
    return plan


# --- шаблон ---------------------------------------------------------------------------------


async def template_lines(session: AsyncSession, contour: str) -> list[list[list[Any]]]:
    """Строки листов шаблона (порядок столбцов — как в SPECS)."""
    stages = await process_stages.contour_stages(session, contour)
    gates = await process_stages.contour_gates(session, contour)
    stage_names = {s.id: s.name for s in stages}
    codes = {g.id: g.code for g in gates}
    dictionary = await process_conditions.dictionary(session, contour)
    values = await process_stages.artifact_values(session, contour)
    rows = await process_stages.gate_artifacts(session, contour)
    # этап или гейт мог быть удалён между чтениями: его строк в шаблоне нет
    gates = [g for g in gates if g.stage_id in stage_names]
    order = {g.id: i for i, g in enumerate(gates)}
    rows = [r for r in rows if r[0].gate_id in order]
    return [
        [[s.sort, s.name, s.description] for s in stages],
        [[g.code, g.name, g.decided_by, stage_names[g.stage_id]] for g in gates],
        [
            [codes[row.gate_id], name, row.source_number, dictionary.cell(values.get(row.id, ()))]
            for row, name in sorted(rows, key=lambda r: order[r[0].gate_id])
        ],
    ]
