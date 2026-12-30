"""Роли процесса — ссылки на должности (спринт 27, ADR-15): текст роли при чтении.

Если у роли задан ключ должности, текст = «Должность — Фамилия И.О.[, …]» по последней
загрузке оргструктуры контура (вакансия — «Должность — вакансия»). ФИО в processes и
process_edit.new_value не хранится; via_person последней правки роли — «выбрано через
сотрудника» (только в карточке процесса, with_via). Подстановка — запросы на весь перечень
(строки оргструктуры по ключам и последние правки ролей), без N+1. ФИО в логи не пишутся.

Слитая должность: в органиграмме и дереве выбора пустой блок и буквальный «Руководство
департамента» — один блок, одна должность приходит под несколькими ключами (ключ содержит
исходный блок). Ключи-братья (тот же департамент, тот же блок по _block_key, то же название)
считаются одной должностью: сотрудники роли — по всем ключам.

Excel карты процессов (спринт 33, ADR-23): роль с ключом выгружается подписью должности
«Должность — Блок — Департамент» (как ADR-20), при загрузке подпись снова даёт ключ
(LabelIndex).
"""

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import func, select, tuple_
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import OrgImport, OrgRow, ProcessEdit
from app.domain.process_roles import is_vacant, role_text
from app.domain.reference import EMPTY_BLOCK, label_match_key, position_label
from app.services.orgchart import _block_key

ROLES = ("owner", "manager", "methodologist")


def key_field(role: str) -> str:
    return f"{role}_key"


def latest_import_subquery(contour: str) -> Any:
    """id последней загрузки оргструктуры контура (скалярный подзапрос)."""
    return select(func.max(OrgImport.id)).where(OrgImport.contour == contour).scalar_subquery()


@dataclass
class MergedPosition:
    """Должность последней загрузки оргструктуры с ключами-братьями (слитая должность)."""

    name: str
    keys: list[str] = field(default_factory=list)  # в порядке строк загрузки
    # (id строки, ключ, ФИО) по всем ключам — в порядке строк загрузки
    rows: list[tuple[int, str, str | None]] = field(default_factory=list)
    label: str = ""  # «Должность — Блок — Департамент» (domain.reference.position_label)
    department: str = ""
    block: str = ""  # отображаемое имя блока: пустой блок — EMPTY_BLOCK
    first_row_no: int = 0  # row_no первой строки должности в загрузке


async def merged_positions(
    session: AsyncSession, contour: str, keys: Iterable[str]
) -> dict[str, MergedPosition]:
    """Ключ -> должность последней загрузки оргструктуры контура со всеми ключами-братьями
    (тот же департамент, тот же блок по _block_key, то же название). Ключа нет в загрузке —
    нет в ответе. Два запроса на любой набор ключей."""
    wanted = set(keys)
    if not wanted:
        return {}
    latest = latest_import_subquery(contour)
    own = (
        await session.execute(
            select(OrgRow.department, OrgRow.position_norm)
            .where(OrgRow.import_id == latest, OrgRow.key.in_(wanted))
            .distinct()
        )
    ).all()
    if not own:
        return {}
    rows = await session.execute(
        select(
            OrgRow.id,
            OrgRow.row_no,
            OrgRow.key,
            OrgRow.department,
            OrgRow.block,
            OrgRow.position_norm,
            OrgRow.fio,
        )
        .where(
            OrgRow.import_id == latest,
            tuple_(OrgRow.department, OrgRow.position_norm).in_([tuple(o) for o in own]),
        )
        .order_by(OrgRow.row_no)
    )
    groups: dict[tuple[str, str, str], MergedPosition] = {}
    by_key: dict[str, MergedPosition] = {}
    for row_id, row_no, key, department, block, name, fio in rows.all():
        group = groups.setdefault(
            (department, _block_key(block), name),
            MergedPosition(
                name,
                label=position_label(department, block, name),
                department=department,
                block=_block_key(block) or EMPTY_BLOCK,
                first_row_no=row_no,
            ),
        )
        if key not in group.keys:
            group.keys.append(key)
        group.rows.append((row_id, key, fio))
        by_key.setdefault(key, group)
    return {k: by_key[k] for k in wanted if k in by_key}


async def keys_by_fio(session: AsyncSession, contour: str, like: str) -> set[str]:
    """Ключи должностей последней загрузки оргструктуры, где ФИО сотрудника подходит под
    шаблон ILIKE (с ключами-братьями слитой должности) — поиск перечня по ФИО роли.
    Шаблон (строка поиска) не логируется."""
    found = (
        await session.execute(
            select(OrgRow.key)
            .where(OrgRow.import_id == latest_import_subquery(contour), OrgRow.fio.ilike(like))
            .distinct()
        )
    ).scalars()
    merged = await merged_positions(session, contour, found)
    return {k for pos in merged.values() for k in pos.keys}


def key_label(key: str, positions: dict[str, MergedPosition]) -> str | None:
    """Подпись должности по ключу: из последней загрузки оргструктуры, а для ключа, которого
    там уже нет, — из частей ключа «департамент|блок|должность» (make_key). Ключ другого вида —
    None."""
    pos = positions.get(key)
    if pos is not None:
        return pos.label
    parts = key.split("|")
    if len(parts) != 3 or not parts[0] or not parts[2]:
        return None
    return position_label(parts[0], parts[1] or None, parts[2])


def label_text(label: str) -> str:
    """Подпись без лишних пробелов — для точного сравнения с ячейкой Excel."""
    return " ".join(label.split())


@dataclass
class LabelIndex:
    """Подписи должностей последней загрузки оргструктуры контура (загрузка Excel карты
    процессов): ключ сравнения подписи (label_match_key) -> ключ первой строки должности;
    подпись, совпавшая с несколькими должностями, — None (ключ не назначается). exact — то же
    по точному тексту подписи (label_text): различает должности, у которых ключи сравнения
    равны, — уточнения в скобках ключ отбрасывает."""

    by_label: dict[str, str | None] = field(default_factory=dict)
    exact: dict[str, str | None] = field(default_factory=dict)
    names: dict[str, str] = field(default_factory=dict)  # ключ -> название должности


async def label_index(session: AsyncSession, contour: str) -> LabelIndex:
    """Один запрос по строкам последней загрузки оргструктуры контура. Должность —
    (департамент, блок по _block_key, название), как слияние в органиграмме."""
    rows = await session.execute(
        select(OrgRow.key, OrgRow.department, OrgRow.block, OrgRow.position_norm)
        .where(OrgRow.import_id == latest_import_subquery(contour))
        .order_by(OrgRow.row_no)
    )
    first: dict[tuple[str, str, str], str] = {}
    groups: dict[str, set[tuple[str, str, str]]] = {}
    exact: dict[str, set[tuple[str, str, str]]] = {}
    index = LabelIndex()
    for key, department, block, name in rows.all():
        pos = (department, _block_key(block), name)
        first.setdefault(pos, key)
        index.names.setdefault(key, name)
        label = position_label(department, block, name)
        groups.setdefault(label_match_key(label), set()).add(pos)
        exact.setdefault(label_text(label), set()).add(pos)

    def single(found: dict[str, set[tuple[str, str, str]]]) -> dict[str, str | None]:
        return {k: first[next(iter(v))] if len(v) == 1 else None for k, v in found.items()}

    index.by_label, index.exact = single(groups), single(exact)
    return index


@dataclass
class RoleView:
    # ключ должности -> должность последней загрузки с ключами-братьями и сотрудниками
    positions: dict[str, MergedPosition] = field(default_factory=dict)
    # номер -> роль -> (via_person, дата, new_key) последней правки роли
    via: dict[str, dict[str, tuple[str | None, datetime, str | None]]] = field(default_factory=dict)

    def fields(self, p: Any) -> dict[str, Any]:
        """Поля ответа процесса: текст ролей с ключом, *_key и roles_meta."""
        out: dict[str, Any] = {}
        meta: list[dict[str, Any]] = []
        for role in ROLES:
            key = getattr(p, key_field(role))
            out[key_field(role)] = key
            if key is None:
                continue
            pos = self.positions.get(key)
            fios = [fio for _, _, fio in pos.rows] if pos else []
            if pos:
                out[role] = role_text(pos.name, fios)
            via, at, edit_key = self.via.get(p.number, {}).get(role, (None, None, None))
            if edit_key != key:  # ключ сменила загрузка файла (ADR-23) — подпись не к месту
                via = None
            meta.append(
                {
                    "role": role,
                    "key": key,
                    "keys": list(pos.keys) if pos else [key],
                    "position": pos.name if pos else getattr(p, role),
                    "in_orgchart": pos is not None,
                    "vacant": pos is not None and all(is_vacant(fio) for fio in fios),
                    "via_person": via,
                    "via_at": at if via else None,
                }
            )
        out["roles_meta"] = meta
        return out


async def role_view(
    session: AsyncSession, contour: str, processes: Iterable[Any], with_via: bool = False
) -> RoleView:
    """with_via — подпись «выбрано через Фамилия И.О.» (ФИО из правки): только карточка
    процесса GET /processes/{number} и ответы POST / PATCH; в перечне и дереве — None.
    Подпись показывается, только если new_key последней правки роли совпадает с текущим
    ключом (ключ могла сменить загрузка файла)."""
    procs = list(processes)
    keys = {k for p in procs for r in ROLES if (k := getattr(p, key_field(r)))}
    if not keys:
        return RoleView()
    view = RoleView(positions=await merged_positions(session, contour, keys))
    if not with_via:
        return view
    numbers = [p.number for p in procs if any(getattr(p, key_field(r)) for r in ROLES)]
    edits = await session.execute(
        select(
            ProcessEdit.process_number,
            ProcessEdit.field,
            ProcessEdit.via_person,
            ProcessEdit.created_at,
            ProcessEdit.new_key,
        )
        .where(
            ProcessEdit.contour == contour,
            ProcessEdit.field.in_(ROLES),
            ProcessEdit.process_number.in_(numbers),
        )
        .ext(distinct_on(ProcessEdit.process_number, ProcessEdit.field))
        .order_by(ProcessEdit.process_number, ProcessEdit.field, ProcessEdit.version.desc())
    )
    for number, role, via, at, new_key in edits.all():
        view.via.setdefault(number, {})[role] = (via, at, new_key)
    return view
