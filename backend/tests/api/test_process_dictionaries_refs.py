"""Ссылки выходов и связей на справочники процессов (спринт 45, ADR-35): текст из карточки
и листа «Входы и выходы» находит запись по name_key (дубля нет, в копии — написание записи)
или создаёт её (вид не указан, журнал — только id); смена названия выхода перенаправляет его
на другую запись, сама запись не меняется; отчёт листа — счётчики новых записей. Записи
проверяются через БД (поля API — задача 2). Названия — только синтетика «Синт-…»."""

from typing import Any

import httpx
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, ExternalParty, ProcessArtifact, ProcessFlow, ProcessOutput
from app.services.process_flows import name_key
from tests.api.test_process_edit import DEV
from tests.api.test_process_editor import wb_bytes
from tests.api.test_process_flows import (
    add_ok,
    book,
    edit,
    export,
    flows,
    flows_report,
    frow,
    send,
    setup,
)
from tests.api.test_process_outputs import OUTPUTS, add_output, output_ok

CONTRACT = "Синт-договор поставки"
BANK = "Синт-Банк"


async def entries(
    db: AsyncSession, model: type[ProcessArtifact] | type[ExternalParty]
) -> list[tuple[int, str]]:
    """Записи справочника контура developer: (id, название) по порядку id."""
    rows = await db.execute(
        select(model.id, model.name).where(model.contour == "developer").order_by(model.id)
    )
    found = [(int(i), str(n)) for i, n in rows.all()]
    await db.commit()
    return found


async def add_entry(
    db: AsyncSession, model: type[ProcessArtifact] | type[ExternalParty], name: str
) -> int:
    entry = model(contour="developer", name=name, name_key=name_key(name), sort=1)
    db.add(entry)
    await db.commit()
    return int(entry.id)


async def flow_refs(db: AsyncSession) -> list[tuple[Any, ...]]:
    """(id, artifact_id, source_party_id, target_party_id) связей контура по id."""
    rows = await db.execute(
        select(
            ProcessFlow.id,
            ProcessFlow.artifact_id,
            ProcessFlow.source_party_id,
            ProcessFlow.target_party_id,
        )
        .where(ProcessFlow.contour == "developer")
        .order_by(ProcessFlow.id)
    )
    found = [tuple(r) for r in rows.all()]
    await db.commit()
    return found


async def test_card_text_resolves_existing_entry(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Review Focus 1: «  синт-договор   поставки » при записи «Синт-договор поставки» —
    выход ссылается на неё, дубля нет, у выхода — написание записи."""
    await setup(client)
    existing = await add_entry(db, ProcessArtifact, CONTRACT)
    r = await add_output(client, "2.1", "  синт-договор   поставки ")
    assert r.status_code == 201, r.text
    assert r.json()["name"] == CONTRACT
    assert await entries(db, ProcessArtifact) == [(existing, CONTRACT)]
    artifact = await db.scalar(
        select(ProcessOutput.artifact_id).where(ProcessOutput.id == r.json()["id"])
    )
    await db.commit()
    assert artifact == existing


async def test_new_text_creates_entry(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Новое название — новая запись без вида; в журнале — id записи, без названия."""
    await setup(client)
    await output_ok(client, "2.1", "Синт-Акт")
    [(artifact_id, name)] = await entries(db, ProcessArtifact)
    assert name == "Синт-Акт"
    kind = await db.scalar(select(ProcessArtifact.kind).where(ProcessArtifact.id == artifact_id))
    journal = (
        await db.execute(
            select(ChangeLog.entity_key, ChangeLog.comment).where(
                ChangeLog.entity == "process_artifact"
            )
        )
    ).all()
    leaked = await db.scalar(
        select(func.count()).where(
            or_(
                ChangeLog.comment.contains("Синт-Акт"),
                ChangeLog.old_value.contains("Синт-Акт"),
                ChangeLog.new_value.contains("Синт-Акт"),
            )
        )
    )
    await db.commit()
    assert kind is None
    assert [key for key, _ in journal] == [str(artifact_id)]
    assert all("Синт-Акт" not in (comment or "") for _, comment in journal)
    assert leaked == 0


async def test_flow_external_resolves_party(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Вход от «синт-покупатель» при записи «Синт-Покупатель»: текст конца — написание записи,
    ссылка на неё; «Что передаётся» — запись «Синт-Заявка»."""
    await setup(client)
    party = await add_entry(db, ExternalParty, "Синт-Покупатель")
    flow = await add_ok(
        client, source_text="синт-покупатель", target_number="2.1", name="Синт-Заявка"
    )
    assert flow["source_text"] == "Синт-Покупатель"
    [(artifact_id, artifact)] = await entries(db, ProcessArtifact)
    assert artifact == "Синт-Заявка"
    assert await entries(db, ExternalParty) == [(party, "Синт-Покупатель")]
    assert await flow_refs(db) == [(flow["id"], artifact_id, party, None)]


async def test_rename_output_repoints(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Другое название выхода в карточке — выход и его передачи ссылаются на другую запись;
    прежняя запись осталась с прежним названием и без использований."""
    await setup(client)
    out = await output_ok(client, "2.1", "Синт-Договор", targets=["3.1"], external=[BANK])
    [(old, _)] = await entries(db, ProcessArtifact)
    r = await client.patch(f"{OUTPUTS}/{out['id']}", json={"name": "Синт-Акт"}, headers=DEV)
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Синт-Акт"
    (first, first_name), (new, new_name) = await entries(db, ProcessArtifact)
    assert (first, first_name, new_name) == (old, "Синт-Договор", "Синт-Акт")
    output = await db.scalar(select(ProcessOutput.artifact_id).where(ProcessOutput.id == out["id"]))
    await db.commit()
    assert output == new
    got = [f for f in await flows(client) if f["output_id"] == out["id"]]
    assert len(got) == 2 and {f["name"] for f in got} == {"Синт-Акт"}
    refs = {f[0]: f[1] for f in await flow_refs(db)}
    assert {refs[f["id"]] for f in got} == {new}
    flow_uses = await db.scalar(select(func.count()).where(ProcessFlow.artifact_id == old))
    output_uses = await db.scalar(select(func.count()).where(ProcessOutput.artifact_id == old))
    await db.commit()
    assert (flow_uses, output_uses) == (0, 0)


async def test_sheet_reuses_entries_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Review Focus 2: лист с «синт-банк» при записи «Синт-Банк» — новой стороны нет, у связи
    написание записи; выгрузка и загрузка обратно ничего не меняют."""
    await setup(client)
    party = await add_entry(db, ExternalParty, BANK)
    data = book(
        [
            frow("2.1", "Синт-Договор", None, target_text="синт-банк"),
            frow(None, "Синт-Справка", "2.1", source_text=" СИНТ-БАНК "),
        ]
    )
    report = flows_report(await send(client, data))
    assert (report["added"], report["artifacts_added"], report["parties_added"]) == (2, 2, 0)
    before = await flows(client)
    assert [(f["source_text"], f["target_text"]) for f in before] == [
        (None, BANK),
        (BANK, None),
    ]
    assert await entries(db, ExternalParty) == [(party, BANK)]
    refs = await flow_refs(db)
    assert [(r[2], r[3]) for r in refs] == [(None, party), (party, None)]

    again = flows_report(await send(client, wb_bytes(await export(client))))
    assert (again["unchanged"], again["artifacts_added"], again["parties_added"]) == (2, 0, 0)
    assert await flows(client) == before
    assert await flow_refs(db) == refs
    assert len(await entries(db, ProcessArtifact)) == 2


async def test_sheet_counts_added(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Новые название и сторона в листе — по одной новой записи; предпросмотр считает их,
    но не создаёт."""
    await setup(client)
    data = book([frow("2.1", "Синт-Новый", None, target_text="Синт-Сторона")])
    preview = flows_report(await send(client, data, dry_run=True))
    assert (preview["artifacts_added"], preview["parties_added"]) == (1, 1)
    assert await entries(db, ProcessArtifact) == []
    assert await entries(db, ExternalParty) == []
    report = flows_report(await send(client, data))
    assert (report["artifacts_added"], report["parties_added"]) == (1, 1)
    assert [n for _, n in await entries(db, ProcessArtifact)] == ["Синт-Новый"]
    assert [n for _, n in await entries(db, ExternalParty)] == ["Синт-Сторона"]


async def test_sheet_party_spelling_is_duplicate(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Две строки листа, которые различаются только написанием внешней стороны, — одна
    передача: вторая строка — ошибка duplicate, ничего не записано."""
    await setup(client)
    data = book(
        [
            frow("2.1", CONTRACT, None, target_text=BANK),
            frow("2.1", CONTRACT, None, target_text=" синт-банк "),
        ]
    )
    report = flows_report(await send(client, data))
    assert (report["applied"], report["errors"]) == (False, [{"row": 3, "code": "duplicate"}])
    assert await flows(client) == []
    assert await entries(db, ExternalParty) == []


async def test_card_external_resolves_existing_party(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """PATCH связи с другим написанием внешнего источника или получателя и POST /outputs
    с таким внешним получателем находят существующую запись: новой нет, у конца —
    написание записи и ссылка на неё."""
    await setup(client)
    bank = await add_entry(db, ExternalParty, BANK)
    outbound = await add_ok(client, source_number="2.1", target_text="Синт-Другая", name=CONTRACT)
    inbound = await add_ok(
        client, source_text="Синт-Другая", target_number="3.1", name="Синт-Заявка"
    )
    [(other, _)] = [e for e in await entries(db, ExternalParty) if e[0] != bank]

    r = await edit(client, outbound["id"], {"target_text": " синт-банк "})
    assert r.status_code == 200, r.text
    assert (r.json()["target_text"], r.json()["target_party_id"]) == (BANK, bank)
    r = await edit(client, inbound["id"], {"source_text": "СИНТ-БАНК"})
    assert r.status_code == 200, r.text
    assert (r.json()["source_text"], r.json()["source_party_id"]) == (BANK, bank)
    out = await output_ok(client, "1.1", "Синт-Справка", external=["синт-банк  "])
    [to_bank] = [f for f in await flows(client) if f["output_id"] == out["id"]]
    assert (to_bank["target_text"], to_bank["target_party_id"]) == (BANK, bank)
    assert [i for i, _ in await entries(db, ExternalParty)] == sorted([bank, other])
