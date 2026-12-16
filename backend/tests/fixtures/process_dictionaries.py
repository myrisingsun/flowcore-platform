"""Записи справочников процессов для строк, которые тесты вставляют в БД напрямую (спринт 45,
ADR-35): выход и передача с названием ссылаются на запись «Документы и информация» (artifact_id),
внешний конец передачи — на запись «Внешние стороны» (source_party_id / target_party_id).
Запись ищется по (контур, name_key) или создаётся. Названия — только синтетика «Синт-…»."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.process_flows import name_key

_UPSERT = (
    "INSERT INTO {table} (contour, name, name_key) VALUES (:contour, :name, :key) "
    "ON CONFLICT (contour, name_key) DO UPDATE SET name_key = EXCLUDED.name_key RETURNING id"
)


async def entry(db: AsyncSession, table: str, contour: str, name: str, key: str) -> int:
    """id записи справочника table по (контур, key): нет — создаётся с названием name."""
    found = await db.execute(
        text(_UPSERT.format(table=table)), {"contour": contour, "name": name, "key": key}
    )
    return int(found.scalar_one())


async def artifact(db: AsyncSession, contour: str, key: str) -> int | None:
    """Запись «Документы и информация» для name_key названия (пусто — None); название новой
    записи — сам ключ."""
    return await entry(db, "process_artifact", contour, key, key) if key else None


async def party(db: AsyncSession, contour: str, value: str | None) -> int | None:
    """Запись «Внешние стороны» для текста конца (пусто — None)."""
    if not value:
        return None
    return await entry(db, "external_party", contour, value, name_key(value))


async def flow_refs(
    db: AsyncSession,
    contour: str,
    key: str = "",
    source_text: str | None = None,
    target_text: str | None = None,
) -> dict[str, int | None]:
    """Ссылки строки process_flow: artifact_id, source_party_id, target_party_id."""
    return {
        "artifact_id": await artifact(db, contour, key),
        "source_party_id": await party(db, contour, source_text),
        "target_party_id": await party(db, contour, target_text),
    }
