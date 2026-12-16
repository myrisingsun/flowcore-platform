"""Миграция 0034 (спринт 45, ADR-35): справочники «Документы и информация» и «Внешние
стороны». Перенос: записи из выходов и названий передач, стороны из внешних концов (по
name_key, первое написание — выходы, потом передачи, по id), ссылки и копии текстов, склейка
передач, совпавших после приведения текстов (меньший id, его условия, триггер — если был
у любой). Откат и повторный подъём. Ограничения БД: ссылки только на записи своего контура,
используемая запись не удаляется. Названия — только синтетика «Синт-…»."""

from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.base import Base
from app.services.process_flows import name_key
from tests.api.test_risk_migration import alembic
from tests.fixtures.process_dictionaries import artifact, party

DOC, REF, BANK = "Синт-Договор", "Синт-Справка", "Синт-Банк"
TABLES = ("process_artifact", "external_party", "process_output", "process_flow", "change_log")


async def rows(db: AsyncSession, sql: str, **params: Any) -> list[tuple[Any, ...]]:
    found = [tuple(r) for r in (await db.execute(text(sql), params)).all()]
    await db.commit()
    return found


async def add_output(db: AsyncSession, number: str, name: str, contour: str = "developer") -> int:
    return int(
        (
            await db.execute(
                text(
                    "INSERT INTO process_output (contour, process_number, name, name_key) "
                    "VALUES (:c, :n, :name, :key) RETURNING id"
                ),
                {"c": contour, "n": number, "name": name, "key": name_key(name)},
            )
        ).scalar_one()
    )


async def add_flow(db: AsyncSession, **over: Any) -> int:
    row = {
        "c": "developer",
        "o": None,
        "sn": None,
        "st": None,
        "tn": None,
        "tt": None,
        "name": "",
        "note": None,
        "trigger": False,
        **over,
    }
    row["key"] = name_key(row["name"])
    return int(
        (
            await db.execute(
                text(
                    "INSERT INTO process_flow (contour, output_id, source_number, source_text, "
                    "target_number, target_text, name, name_key, note, is_trigger) "
                    "VALUES (:c, :o, :sn, :st, :tn, :tt, :name, :key, :note, :trigger) "
                    "RETURNING id"
                ),
                row,
            )
        ).scalar_one()
    )


async def add_condition(db: AsyncSession, flow_id: int) -> None:
    await db.execute(
        text(
            "INSERT INTO process_condition (contour, name, name_key) "
            "VALUES ('developer', 'Синт-у', 'синт-у')"
        )
    )
    await db.execute(
        text(
            "INSERT INTO process_condition_value (contour, condition_id, name, name_key) "
            "SELECT 'developer', id, 'Синт-да', 'синт-да' FROM process_condition"
        )
    )
    await db.execute(
        text(
            "INSERT INTO process_flow_condition (contour, flow_id, value_id) "
            "SELECT 'developer', :f, id FROM process_condition_value"
        ),
        {"f": flow_id},
    )


async def clean(db: AsyncSession) -> None:
    await db.rollback()  # упавшая проверка не мешает уборке
    for table in (
        "change_log",
        "process_flow",
        "process_output",
        "process_condition",
        "process_artifact",
        "external_party",
    ):
        await db.execute(text(f"DELETE FROM {table}"))  # noqa: S608 — имена из констант
    await db.commit()


async def test_migration_0034_transfer(db: AsyncSession) -> None:
    """Варианты одного названия (регистр, пробелы) — одна запись; сторона с двух концов —
    одна запись; передачи 1.1 → «синт-банк» и 1.1 → «Синт-Банк» одного выхода склеены
    в первую (её условия на месте); у каждого выхода, передачи с названием и внешнего конца
    есть запись; копии текстов — написание записи."""
    try:
        alembic("downgrade", "0033")
        doc = await add_output(db, "1.1", DOC)
        doc_variant = await add_output(db, "1.2", "синт-договор ")
        inbound = await add_flow(db, st=BANK, tn="1.1", name=REF)
        first = await add_flow(db, o=doc, sn="1.1", tt="синт-банк", name=DOC)
        second = await add_flow(db, o=doc, sn="1.1", tt=BANK, name=DOC)
        await add_condition(db, first)
        await db.commit()

        alembic("upgrade", "head")
        artifacts = await rows(db, "SELECT id, name, kind FROM process_artifact ORDER BY id")
        assert [(name, kind) for _, name, kind in artifacts] == [(DOC, None), (REF, None)]
        [(party_id, party)] = await rows(db, "SELECT id, name FROM external_party")
        assert party == BANK
        ids = {name: i for i, name, _ in artifacts}
        outputs = await rows(db, "SELECT id, name, artifact_id FROM process_output ORDER BY id")
        assert outputs == [(doc, DOC, ids[DOC]), (doc_variant, DOC, ids[DOC])]
        flows = await rows(
            db,
            "SELECT id, source_text, source_party_id, target_text, target_party_id, name, "
            "artifact_id FROM process_flow ORDER BY id",
        )
        assert flows == [
            (inbound, BANK, party_id, None, None, REF, ids[REF]),
            (first, None, None, BANK, party_id, DOC, ids[DOC]),
        ]
        assert second not in {f[0] for f in flows}
        assert await rows(db, "SELECT flow_id FROM process_flow_condition") == [(first,)]
        # счётчики «ничего не потеряно»
        assert await rows(
            db,
            "SELECT "
            "(SELECT count(*) FROM process_output WHERE artifact_id IS NULL), "
            "(SELECT count(*) FROM process_flow WHERE name_key <> '' AND artifact_id IS NULL), "
            "(SELECT count(*) FROM process_flow WHERE (source_text IS NOT NULL "
            "AND source_party_id IS NULL) OR (target_text IS NOT NULL "
            "AND target_party_id IS NULL))",
        ) == [(0, 0, 0)]
    finally:
        alembic("upgrade", "head")
        await clean(db)


async def test_migration_0034_trigger_survives_collapse(db: AsyncSession) -> None:
    """Из двух совпавших передач триггер был у удаляемой — после склейки он у оставшейся."""
    try:
        alembic("downgrade", "0033")
        kept = await add_flow(db, st=BANK, tn="1.1", name=REF)
        gone = await add_flow(db, st="  синт-банк", tn="1.1", name=REF, trigger=True)
        await db.commit()

        alembic("upgrade", "head")
        flows = await rows(db, "SELECT id, source_text, is_trigger FROM process_flow")
        assert flows == [(kept, BANK, True)]
        assert gone != kept
    finally:
        alembic("upgrade", "head")
        await clean(db)


async def test_migration_0034_contours_and_kept_note(db: AsyncSession) -> None:
    """Одно название в контурах developer и mc — по записи в каждом контуре, ссылки — на запись
    своего контура. Склейка совпавших передач: остаётся примечание передачи с меньшим id,
    примечание удалённой не переносится."""
    try:
        alembic("downgrade", "0033")
        dev = await add_output(db, "1.1", DOC)
        mc = await add_output(db, "1.1", DOC.upper(), "mc")
        dev_flow = await add_flow(db, o=dev, sn="1.1", tt=BANK, name=DOC)
        mc_flow = await add_flow(db, c="mc", o=mc, sn="1.1", tt="синт-банк", name=DOC)
        kept = await add_flow(db, st=BANK, tn="1.1", name=REF, note="Синт-примечание 1")
        await add_flow(db, st=" синт-банк", tn="1.1", name=REF, note="Синт-примечание 2")
        await db.commit()

        alembic("upgrade", "head")
        artifacts = await rows(
            db, "SELECT contour, id, name FROM process_artifact ORDER BY contour, id"
        )
        assert [(c, n) for c, _, n in artifacts] == [
            ("developer", DOC),
            ("developer", REF),
            ("mc", DOC.upper()),
        ]
        parties = await rows(db, "SELECT contour, id, name FROM external_party ORDER BY contour")
        assert [(c, n) for c, _, n in parties] == [("developer", BANK), ("mc", "синт-банк")]
        entry = {(c, n): i for c, i, n in artifacts}
        side = {c: i for c, i, _ in parties}
        assert await rows(
            db, "SELECT id, contour, artifact_id FROM process_output ORDER BY id"
        ) == [(dev, "developer", entry[("developer", DOC)]), (mc, "mc", entry[("mc", DOC.upper())])]
        flows = await rows(
            db,
            "SELECT id, contour, artifact_id, coalesce(source_party_id, target_party_id), note "
            "FROM process_flow ORDER BY id",
        )
        assert flows == [
            (dev_flow, "developer", entry[("developer", DOC)], side["developer"], None),
            (mc_flow, "mc", entry[("mc", DOC.upper())], side["mc"], None),
            (kept, "developer", entry[("developer", REF)], side["developer"], "Синт-примечание 1"),
        ]
    finally:
        alembic("upgrade", "head")
        await clean(db)


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [d for d in compare_metadata(ctx, Base.metadata) if any(t in repr(d) for t in TABLES)]


async def test_migration_0034_up_down_up(engine: AsyncEngine, db: AsyncSession) -> None:
    """Откат: записи журнала о записях справочников удаляются, столбцов и таблиц нет, тексты
    копий на месте. Повторный подъём: схема совпадает с моделями."""
    try:
        alembic("downgrade", "0033")
        doc = await add_output(db, "1.1", DOC)
        await add_output(db, "1.2", DOC.upper())
        await add_flow(db, o=doc, sn="1.1", tt=BANK.lower(), name=DOC)
        await db.commit()
        alembic("upgrade", "head")
        for entity in ("process_artifact", "external_party", "process"):
            await db.execute(
                text(
                    "INSERT INTO change_log (contour, entity, entity_key, field) "
                    "VALUES ('developer', :e, '1', 'created')"
                ),
                {"e": entity},
            )
        await db.commit()

        alembic("downgrade", "0033")
        assert await rows(db, "SELECT entity FROM change_log") == [("process",)]
        assert (
            await rows(
                db,
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_name IN ('process_artifact', 'external_party')",
            )
            == []
        )
        assert (
            await rows(
                db,
                "SELECT table_name, column_name FROM information_schema.columns "
                "WHERE column_name IN ('artifact_id', 'source_party_id', 'target_party_id')",
            )
            == []
        )
        assert await rows(db, "SELECT name FROM process_output ORDER BY id") == [(DOC,), (DOC,)]
        assert await rows(db, "SELECT target_text, name FROM process_flow") == [(BANK.lower(), DOC)]
    finally:
        alembic("upgrade", "head")
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []
    assert await rows(db, "SELECT count(*) FROM process_artifact") == [(1,)]
    await clean(db)


async def test_db_references(db: AsyncSession) -> None:
    """Выход и передача ссылаются только на записи своего контура; передача с названием —
    с записью, без названия — без неё; внешний конец — с записью стороны; используемая
    запись не удаляется (RESTRICT)."""
    key = name_key(DOC)
    own, foreign = await artifact(db, "developer", key), await artifact(db, "mc", key)
    bank, mc_bank = await party(db, "developer", BANK), await party(db, "mc", BANK)
    await db.commit()
    output = text(
        "INSERT INTO process_output (contour, process_number, name, name_key, artifact_id) "
        "VALUES ('developer', '1.1', :n, :k, :a)"
    )
    with pytest.raises(IntegrityError, match="fk_process_output_artifact_id_process_artifact"):
        await db.execute(output, {"n": DOC, "k": key, "a": foreign})
    await db.rollback()
    flow = text(
        "INSERT INTO process_flow (contour, source_number, source_text, source_party_id, "
        "target_number, target_text, target_party_id, name, name_key, artifact_id) "
        "VALUES ('developer', :sn, :st, :sp, :tn, :tt, :tp, :n, :k, :a)"
    )
    ok = {"sn": "1.1", "st": None, "sp": None, "tn": None, "tt": BANK, "tp": bank}
    ok |= {"n": DOC, "k": key, "a": own}
    inbound = {"sn": None, "st": BANK, "sp": bank, "tn": "1.1", "tt": None, "tp": None}
    for over, constraint in (
        ({"a": None}, "ck_process_flow_artifact_name"),
        ({"n": "", "k": ""}, "ck_process_flow_artifact_name"),  # без названия — без записи
        ({"tp": None}, "ck_process_flow_target_party"),
        ({**inbound, "sp": None}, "ck_process_flow_source_party"),
        ({"a": foreign}, "fk_process_flow_artifact_id_process_artifact"),
        ({"tp": mc_bank}, "fk_process_flow_target_party_id_external_party"),
        ({**inbound, "sp": mc_bank}, "fk_process_flow_source_party_id_external_party"),
    ):
        with pytest.raises(IntegrityError, match=constraint):
            await db.execute(flow, {**ok, **over})
        await db.rollback()
    await db.execute(output, {"n": DOC, "k": key, "a": own})
    await db.execute(flow, ok)
    await db.commit()
    for table, entry_id in (("process_artifact", own), ("external_party", bank)):
        with pytest.raises(IntegrityError, match=f"fk_process_.*_{table}"):
            await db.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": entry_id})  # noqa: S608
        await db.rollback()
    await clean(db)
