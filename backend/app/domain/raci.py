"""Матрица RACI (спринт 61, ADR-48): процессы по столбцам управленческой структуры, старшая
роль в ячейке, итоги. Чистые функции без I/O: вход — части ответов API в их форме (дерево
GET /process-model/structure, перечень, роли, этапы и условия GET /process-model).

Экран считает то же самое в браузере; оба расчёта проверяет общий набор docs/tests/raci.
Применимость процесса в сценарии — правило ADR-29 (scenario.ts): условие с невыбранным
значением процесс не исключает, неприменимость наследуется от предка по номеру.

Участники (спринт 64, ADR-49) — узлы структуры любых уровней строками «b:<блок>»,
«d:<блок>|<направление>», «p:<ключ должности>». Строка узла сравнивается с запросом целиком:
в названиях бывает «|».

Этапы и гейты (спринт 65, ADR-49): группы показывают те же строки по этапам; документ гейта
обязателен по правилу экрана (gates.ts, gateState), роли документа — роли процесса-источника."""

from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from typing import Any, Literal, get_args

from app.domain.process_roles import short_fio
from app.domain.process_stages import Interval

Level = Literal["block", "direction", "position"]
RowsMode = Literal["processes", "stages", "gates"]
Stage = int | Literal["none"] | None  # id этапа, «Без этапа», все
Item = Mapping[str, Any]
_LEVELS: tuple[Level, ...] = get_args(Level)  # сверху вниз

# роль -> буква, по старшинству (ADR-46)
LETTERS = {"owner": "A", "executor": "R", "participant": "C", "informed": "I"}
_ORDER = "".join(LETTERS.values())

WITHOUT_STAGE = "Без этапа"
NO_SOURCE = "источник не указан"
SOURCE_OFF = "источник не действует в сценарии"


@dataclass(frozen=True)
class Column:
    id: tuple[str, ...]  # ключи узлов сверху вниз: id направления в разных блоках повторяется
    name: str
    path: tuple[str, ...]  # названия узлов выше
    person: str | None  # только у должности


@dataclass(frozen=True)
class Row:
    number: str
    code: str
    name: str
    stages: tuple[Interval, ...]  # номера этапов по порядку начала
    mark: str | None  # «A вне структуры», «A нет»
    cells: tuple[str, ...]  # буква или пусто — по порядку столбцов


@dataclass(frozen=True)
class Document:
    """Обязательный документ гейта с ролями процесса-источника."""

    name: str
    source: str | None  # номер
    code: str | None  # код и название источника; нет в перечне — None
    process: str | None
    note: str | None  # почему ячейки пустые
    mark: str | None  # пометка источника, как у строки процесса; с note — None
    cells: tuple[str, ...]


@dataclass(frozen=True)
class Gate:
    code: str
    name: str
    decided_by: str | None
    documents: tuple[Document, ...]


@dataclass(frozen=True)
class Group:
    stage: int | None  # номер этапа; None — «Без этапа»
    name: str
    rows: tuple[str, ...]  # номера процессов по порядку номеров
    gate: Gate | None


@dataclass(frozen=True)
class Matrix:
    columns: tuple[Column, ...]
    rows: tuple[Row, ...]
    totals: dict[str, tuple[int, ...]]  # буква -> число по столбцам
    empty_columns: int  # столбцы без ролей у этих строк: их добавляет флажок
    hidden_rows: int  # применимые процессы без роли у участников; от all_rows не зависит
    unknown: int  # участники, которых нет в структуре
    hidden_documents: int  # обязательные документы без роли у участников; от all_rows не зависит
    groups: tuple[Group, ...]  # строки по этапам; у строк «Процессы» — пусто

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _number_key(number: str) -> tuple[int, ...]:
    return tuple(int(part) if part.isdigit() else 0 for part in number.split("."))


def _person(position: Item) -> str:
    """«Фамилия И.О.», «Фамилия И.О. и ещё 2», «Вакансия»."""
    names = [short_fio(e["fio"]) for e in position["employees"]]
    if not names:
        return "Вакансия"
    return f"{names[0]} и ещё {len(names) - 1}" if len(names) > 1 else names[0]


@dataclass
class _Columns:
    columns: list[Column]
    marked: list[bool]  # столбец — сам отмеченный узел: виден и без ролей
    by_key: dict[str, tuple[int, ...]]  # любой ключ должности -> столбцы, в которые она входит
    found: set[str]  # найденные участники


def _columns(blocks: Iterable[Item], level: Level, participants: Collection[str]) -> _Columns:
    """Столбцы в порядке дерева, узел перед подчинёнными. Без участников — все узлы уровня.
    Отмеченный узел раскрывается до уровня; узел этого уровня или глубже — сам столбец."""
    out = _Columns([], [], {}, set())
    target = _LEVELS.index(level)
    wanted = set(participants)

    def visit(
        names: set[str], above: tuple[int, ...], inside: bool, column: Column
    ) -> tuple[tuple[int, ...], bool]:
        """Столбцы, в которые входит узел, и отмечен ли он сам или узел выше."""
        depth = len(column.path)
        chosen = names & wanted
        out.found |= chosen
        marked = bool(chosen) and depth >= target
        if marked or (depth == target and inside):
            above = (*above, len(out.columns))
            out.columns.append(column)
            out.marked.append(marked)
        return above, inside or bool(chosen)

    for b in blocks:
        top = visit({f"b:{b['id']}"}, (), not wanted, Column((b["id"],), b["name"], (), None))
        for d in b["directions"]:
            ids, path = (b["id"], d["id"]), (b["name"], d["name"])
            sub = visit({f"d:{b['id']}|{d['id']}"}, *top, Column(ids, d["name"], path[:1], None))
            for p in d["positions"]:
                # ключ, занятый должностью выше, ведёт к ней — и у ролей, и у участников
                keys = [k for k in (p["key"], *p["keys"]) if k not in out.by_key]
                column = Column((*ids, p["key"]), p["name"], path, _person(p))
                at, _ = visit({f"p:{k}" for k in keys}, *sub, column)
                out.by_key.update(dict.fromkeys(keys, at))
    return out


def _conditions_met(
    conditions: Iterable[Item], value_ids: Iterable[int]
) -> Callable[[Iterable[int]], bool]:
    """Проверка набора значений при выборе: по каждому условию набора значение не выбрано или
    входит в набор (scenario.ts, conditionsMet)."""
    condition_of = {v["id"]: c["id"] for c in conditions for v in c["values"]}
    chosen = {condition_of[v]: v for v in value_ids if v in condition_of}

    def met(ids: Iterable[int]) -> bool:
        allowed: dict[int, set[int]] = {}
        for value in ids:
            if value in condition_of:
                allowed.setdefault(condition_of[value], set()).add(value)
        return all(c not in chosen or chosen[c] in values for c, values in allowed.items())

    return met


def inapplicable(
    numbers: Iterable[str],
    conditions: Iterable[Item],
    process_conditions: Iterable[Item],
    value_ids: Iterable[int],
) -> set[str]:
    """Процессы, не применимые при выбранных значениях: сами или из-за предка."""
    met = _conditions_met(conditions, value_ids)
    failing = {
        row["process_number"]
        for row in process_conditions
        if not row["process_missing"] and not met(row["value_ids"])
    }
    out: set[str] = set()
    for number in numbers:
        parts = number.split(".")
        if any(".".join(parts[:depth]) in failing for depth in range(1, len(parts) + 1)):
            out.add(number)
    return out


def _mark(has_owner: bool, outside: set[str]) -> str | None:
    marks = [] if has_owner else ["A нет"]
    if outside:
        marks.append(f"{', '.join(x for x in _ORDER if x in outside)} вне структуры")
    return " · ".join(marks) or None


def _code(process: Item) -> str:
    """Код по карте процессов; пустой и «—» — номер."""
    code = (process["map_code"] or "").strip()
    return process["number"] if code in ("", "—", "-") else code


def _in_stage(row: Row, number: int | None) -> bool:
    """Интервал процесса включает этап; None — у процесса нет этапов."""
    if number is None:
        return not row.stages
    return any(first <= number <= last for first, last in row.stages)


def _with_roles(gate: Gate | None) -> Gate | None:
    """Гейт с документами, где у участников есть роль; нет таких — гейт не показан."""
    documents = tuple(d for d in gate.documents if any(d.cells)) if gate else ()
    return replace(gate, documents=documents) if gate and documents else None


def raci_matrix(
    *,
    blocks: Iterable[Item],
    processes: Iterable[Item],
    process_roles: Iterable[Item],
    stages: Iterable[Item],
    process_stages: Iterable[Item],
    gates: Iterable[Item],
    conditions: Iterable[Item],
    process_conditions: Iterable[Item],
    level: Level,
    value_ids: Sequence[int] = (),
    show_empty: bool = False,
    participants: Collection[str] = (),
    all_rows: bool = False,
    rows_mode: RowsMode = "processes",
    stage: Stage = None,
) -> Matrix:
    """Строки — применимые процессы уровня 2 и глубже: по начальному этапу, затем по номеру,
    без этапа — в конце. Столбцы — узлы уровня level; без ролей — только с show_empty.

    С участниками столбцы — отмеченные узлы и раскрытые из них, строки — процессы, где у этих
    столбцов есть роль (all_rows — все). Не найден ни один участник — ни столбцов, ни строк.

    rows_mode «stages» и «gates» добавляют группы: процесс — в каждом своём этапе, гейт — после
    процессов этапа. rows и totals — уникальные процессы; stage оставляет один этап."""
    tree = _columns(blocks, level, participants)
    columns = tree.columns
    index = {p["number"]: p for p in processes}
    off = inapplicable(index, conditions, process_conditions, value_ids)
    roles = {r["process_number"]: r["roles"] for r in process_roles if not r["process_missing"]}
    stage_no = {s["id"]: s["number"] for s in stages}
    spans = {
        r["process_number"]: sorted(
            (stage_no[i["from_stage_id"]], stage_no[i["to_stage_id"]])
            for i in r["intervals"]
            if i["from_stage_id"] in stage_no and i["to_stage_id"] in stage_no
        )
        for r in process_stages
        if not r["process_missing"]
    }

    def letters(p: Item) -> tuple[tuple[str, ...], str | None]:
        """Буквы процесса по столбцам и пометка."""
        found: list[tuple[str, str | None]] = [
            (LETTERS[r["role"]], r["position_key"]) for r in roles.get(p["number"], ())
        ]
        has_owner = bool(p["owner_key"] or (p["owner"] or "").strip())
        if has_owner:
            found.append(("A", p["owner_key"]))  # владелец-текст — без ключа
        cells = [""] * len(columns)
        outside: set[str] = set()
        for letter, key in found:
            places = tree.by_key.get(key) if key else None
            if places is None:
                outside.add(letter)
                continue
            for at in places:
                if not cells[at] or _ORDER.index(letter) < _ORDER.index(cells[at]):
                    cells[at] = letter
        return tuple(cells), _mark(has_owner, outside)

    rows: list[Row] = []
    for number, p in index.items():
        if "." in number and number not in off:
            cells, mark = letters(p)
            span = tuple(spans.get(number, ()))
            rows.append(Row(number, _code(p), p["name"], span, mark, cells))
    rows.sort(
        key=lambda r: (not r.stages, r.stages[0][0] if r.stages else 0, _number_key(r.number))
    )

    met = _conditions_met(conditions, value_ids)

    def document(artifact: Item) -> Document:
        number = artifact["source_number"]
        source = None if artifact["source_missing"] else index.get(number)
        cells, note, mark = ("",) * len(columns), None, None
        if number is None:
            note = NO_SOURCE
        elif source is None:
            note = f"процесса {number} нет в перечне"
        elif number in off:
            note = SOURCE_OFF
        else:
            cells, mark = letters(source)
        code, name = (_code(source), source["name"]) if source else (None, None)
        return Document(artifact["name"], number, code, name, note, mark, cells)

    # этапы по порядку, «Без этапа» — последним: номер, название, гейт
    sections: list[tuple[int | None, str, Gate | None]] = []
    if rows_mode != "processes":
        gate_of = {
            g["stage_id"]: Gate(
                g["code"],
                g["name"],
                g["decided_by"],
                tuple(document(a) for a in g["artifacts"] if met(a["condition_value_ids"])),
            )
            for g in gates
            if rows_mode == "gates" and stage in (None, g["stage_id"])
        }
        sections = [
            (s["number"], s["name"], gate_of.get(s["id"]))
            for s in sorted(stages, key=lambda s: s["number"])
            if stage in (None, s["id"])
        ]
        if stage in (None, "none"):
            sections.append((None, WITHOUT_STAGE, None))
        rows = [r for r in rows if any(_in_stage(r, number) for number, _, _ in sections)]

    hidden_rows = hidden_documents = 0
    if participants:
        with_role = [r for r in rows if any(r.cells)]
        hidden_rows = len(rows) - len(with_role)
        hidden_documents = sum(
            not any(d.cells) for _, _, gate in sections if gate for d in gate.documents
        )
        if not all_rows or not tree.found:
            rows = with_role
            sections = [(n, name, _with_roles(gate)) for n, name, gate in sections]

    lines = [r.cells for r in rows]
    lines += [d.cells for _, _, gate in sections if gate for d in gate.documents]
    empty = [not tree.marked[i] and not any(x[i] for x in lines) for i in range(len(columns))]
    keep = [i for i in range(len(columns)) if show_empty or not empty[i]]

    def kept(cells: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(cells[i] for i in keep)

    by_number = sorted(rows, key=lambda r: _number_key(r.number))
    groups: list[Group] = []
    for no, name, gate in sections:
        inside = tuple(r.number for r in by_number if _in_stage(r, no))
        if gate:
            gate = replace(
                gate, documents=tuple(replace(d, cells=kept(d.cells)) for d in gate.documents)
            )
        if inside or gate:
            groups.append(Group(no, name, inside, gate))
    return Matrix(
        columns=tuple(columns[i] for i in keep),
        rows=tuple(replace(r, cells=kept(r.cells)) for r in rows),
        totals={x: tuple(sum(r.cells[i] == x for r in rows) for i in keep) for x in _ORDER},
        empty_columns=empty.count(True),
        hidden_rows=hidden_rows,
        unknown=len(set(participants) - tree.found),
        hidden_documents=hidden_documents,
        groups=tuple(groups),
    )
