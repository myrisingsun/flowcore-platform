"""Поиск сотрудников текущей оргструктуры контура по ФИО или должности (спринт 26): выбор
роли процесса через сотрудника (ADR-14, ADR-15) — в роль пишется должность (key), id строки —
для примечания «выбрано через сотрудника». Только admin, ответ no-store;
строка поиска и ФИО в логи не пишутся."""

from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import OrgRow
from app.services.org_import import latest_import_id

MAX_LIMIT = 50


def _like(text: str) -> str:
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


async def search_people(
    session: AsyncSession, contour: str, q: str, limit: int
) -> list[dict[str, Any]]:
    """Сотрудники последней загрузки оргструктуры контура (как органиграмма по умолчанию)."""
    text = " ".join(q.split())
    import_id = await latest_import_id(session, contour)
    if not text or import_id is None:
        return []
    like = _like(text)
    # одна строка на сотрудника в должности (дубли строк файла — первая по порядку)
    rows = await session.execute(
        select(
            OrgRow.id, OrgRow.key, OrgRow.fio, OrgRow.position_norm, OrgRow.department, OrgRow.block
        )
        .where(
            OrgRow.import_id == import_id,
            OrgRow.fio.is_not(None),
            OrgRow.fio != "",
            or_(OrgRow.fio.ilike(like), OrgRow.position_norm.ilike(like)),
        )
        .ext(distinct_on(OrgRow.fio, OrgRow.position_norm, OrgRow.department, OrgRow.block))
        .order_by(OrgRow.fio, OrgRow.position_norm, OrgRow.department, OrgRow.block, OrgRow.row_no)
        .limit(min(limit, MAX_LIMIT))
    )
    return [
        {
            "id": row_id,
            "key": key,
            "fio": fio,
            "position": position,
            "department": department,
            "block": block or None,
        }
        for row_id, key, fio, position, department, block in rows.all()
    ]
