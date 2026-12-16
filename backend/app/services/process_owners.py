"""Владельцы процессов (спринт 48): кто (сотрудник, должность оргструктуры) владеет какими
процессами. Владелец процесса — ключ должности (processes.owner_key, ADR-15) или текст
(processes.owner, из Excel). Должность — слитая (ключи-братья, process_roles.merged_positions).

Не больше 5 запросов на любое число процессов: процессы, должности (2), порядок блоков,
последняя загрузка. ФИО и тексты владельцев в логи не пишутся — только счётчики."""

from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.db.models import OrgImport, OrgRow, Process
from app.domain.process_roles import is_vacant
from app.domain.reference import block_key
from app.services.process_roles import (
    MergedPosition,
    key_label,
    latest_import_subquery,
    merged_positions,
)

log = get_logger(__name__)

NOT_FOUND = "Должность не найдена"


def _owned(p: Process) -> dict[str, str]:
    return {"number": p.number, "name": p.name}


async def _block_ranks(
    session: AsyncSession, contour: str
) -> tuple[dict[str, int], dict[tuple[str, str], int]]:
    """Ранг департамента и блока — наименьший row_no строки последней загрузки."""
    found = await session.execute(
        select(OrgRow.department, OrgRow.block, func.min(OrgRow.row_no))
        .where(OrgRow.import_id == latest_import_subquery(contour))
        .group_by(OrgRow.department, OrgRow.block)
    )
    departments: dict[str, int] = {}
    blocks: dict[tuple[str, str], int] = {}
    for department, block, first in found.all():
        key = (department, block_key(block))
        blocks[key] = min(first, blocks.get(key, first))
        departments[department] = min(first, departments.get(department, first))
    return departments, blocks


def _people(pos: MergedPosition) -> list[str | None]:
    """ФИО сотрудников должности по строкам загрузки без повторов; нет сотрудников — [None]."""
    names: list[str | None] = []
    for _, _, fio in pos.rows:
        if fio is not None and not is_vacant(fio) and fio not in names:
            names.append(fio)
    return names or [None]


async def process_owners(
    session: AsyncSession, contour: str, user_id: UUID | None = None
) -> dict[str, Any]:
    processes = (
        (
            await session.execute(
                select(Process)
                .where(
                    Process.contour == contour,
                    (Process.owner_key != "") | (func.btrim(Process.owner) != ""),
                )
                .order_by(Process.sort)
            )
        )
        .scalars()
        .all()
    )
    keys = {p.owner_key for p in processes if p.owner_key}
    positions = await merged_positions(session, contour, keys)
    departments, blocks = await _block_ranks(session, contour)

    # должность — по идентичности объекта: несколько ключей ведут к одной группе
    unique = {id(pos): pos for pos in positions.values()}
    ordered = sorted(
        unique.values(),
        key=lambda pos: (
            departments.get(pos.department, 0),
            blocks.get((pos.department, block_key(pos.block)), 0),
            pos.first_row_no,
        ),
    )
    rows: list[dict[str, Any]] = []
    for pos in ordered:
        owned = [_owned(p) for p in processes if p.owner_key in pos.keys]
        for fio in _people(pos):
            rows.append(
                {
                    "department": pos.department,
                    "block": pos.block,
                    "position": pos.name,
                    "owner_key": pos.keys[0],
                    "keys": list(pos.keys),
                    "fio": fio,
                    "processes": owned,
                }
            )

    groups: dict[tuple[str | None, str], dict[str, Any]] = {}
    for p in processes:
        if p.owner_key in positions:
            continue
        owner = (p.owner or "").strip() or (key_label(p.owner_key, {}) if p.owner_key else None)
        group = groups.setdefault(
            (p.owner_key or None, owner or NOT_FOUND),
            {"owner": owner or NOT_FOUND, "owner_key": p.owner_key or None, "processes": []},
        )
        group["processes"].append(_owned(p))
    unmatched = list(groups.values())

    latest = (
        await session.execute(
            select(OrgImport).where(OrgImport.id == latest_import_subquery(contour))
        )
    ).scalar_one_or_none()
    log.info(
        "process_owners",
        extra={
            "contour": contour,
            "user_id": str(user_id) if user_id else None,
            "rows": len(rows),
            "positions": len(ordered),
            "unmatched": len(unmatched),
            "processes": len(processes),
        },
    )
    return {
        "import": (
            {
                "id": latest.id,
                "file_name": latest.file_name,
                "structure_date": latest.structure_date,
            }
            if latest
            else None
        ),
        "rows": rows,
        "unmatched": unmatched,
    }
