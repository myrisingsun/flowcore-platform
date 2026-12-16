"""Доработка увязки (спринт 19, ревью и аудит): ФИО на вводе и в выдаче модуля рисков,
группы отчёта досопоставления по хэшу, ручной выбор должностей не перезаписывается,
сопоставление только по последней оргструктуре, назначения при загрузке оргструктуры
(закрытые будущей датой, структура с прежней датой), справочники, сводка увязки
в загрузках — только admin, изоляция контура, границы id. Данные синтетические."""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rbac import Role
from app.db import risk_models as rm
from app.db.models import ChangeLog, OrgImport, OrgRow, User
from app.services.auth import create_user
from tests.api.test_risk_import import DEV, MC, login, upload
from tests.api.test_risk_linking import (
    API,
    RISK,
    TODAY,
    V1_DATE,
    V2_DATE,
    card,
    linking_report,
    org,
    rules,
    setup,
)
from tests.fixtures.risk_linking_org import (
    DEV_KEYS,
    DISPATCHER_KEY,
    GI_KEY,
    ORG_V1,
    ORG_V2,
    SAFETY_KEY,
    SURNAMES,
    make_org,
)
from tests.fixtures.risk_v3_book import build_book

PERSON = "Тестов Т.Т."
PERSON_FULL = "Тестов Тест Тестович"


async def patch_risk(client: httpx.AsyncClient, code: str, body: dict[str, Any]) -> None:
    r = await client.patch(f"{RISK}/risks/{code}", json=body, headers=MC)
    assert r.status_code == 200, r.text


async def gi_assignments(client: httpx.AsyncClient, **params: Any) -> list[dict[str, Any]]:
    r = await client.get(
        f"{RISK}/assignments", params={"position_key": GI_KEY, **params}, headers=MC
    )
    assert r.status_code == 200, r.text
    return list(r.json())


# ---------- ПДн на вводе ----------


async def test_assignment_input_rejects_names_and_foreign_refs(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    await create_user(db, "dev_only", "Пароль-для-теста-1", Role.CALC_USER, contour="developer")
    ids = dict((await db.execute(select(User.login, User.id))).all())
    a_id = (await gi_assignments(client))[0]["id"]
    for comment in (PERSON, PERSON_FULL, "передано: тестов т.т."):
        body = {"position_key": GI_KEY, "comment": comment}
        assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422
        r = await client.patch(f"{RISK}/assignments/{a_id}", json={"comment": comment}, headers=MC)
        assert r.status_code == 422
    # табельный код — только ASCII
    for code in ("Иванов", "EMP 1", "EMP-1Ж"):
        body = {"position_key": GI_KEY, "employee_code": code}
        assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422
    # учётная запись — с ролью в контуре mc
    bad = {"position_key": GI_KEY, "user_id": str(ids["dev_only"])}
    assert (await client.post(f"{RISK}/assignments", json=bad, headers=MC)).status_code == 422
    ok = {"position_key": GI_KEY, "user_id": str(ids["mc_viewer"]), "comment": "и.о. на период"}
    r = await client.post(f"{RISK}/assignments", json=ok, headers=MC)
    assert r.status_code == 201 and r.json()["user_login"] == "mc_viewer"
    # изоляция: строка оргструктуры контура developer, должность другого контура
    await login(client, "both_admin")
    await org(client, make_org(), V1_DATE, headers=DEV)
    dev_row = await db.scalar(
        select(OrgRow.id)
        .join(OrgImport, OrgImport.id == OrgRow.import_id)
        .where(OrgImport.contour == "developer")
        .limit(1)
    )
    body = {"position_key": GI_KEY, "org_row_id": dev_row}
    assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422
    body = {"position_key": "Только|в|застройщике"}
    assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422
    # границы id
    for url in (f"{RISK}/assignments/0", f"{RISK}/assignments/{2**31}"):
        assert (await client.patch(url, json={"comment": "x"}, headers=MC)).status_code == 422
    for ids_ in ([0], [2**31]):
        r = await client.put(f"{RISK}/risks/R-02/vnd", json={"vnd_ids": ids_}, headers=MC)
        assert r.status_code == 422
    r = await client.get(f"{RISK}/objects", params={"legal_entity_id": 0}, headers=MC)
    assert r.status_code == 422


async def test_assignment_rejects_inactive_accounts(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    """Отключённая учётная запись (ADR-22) не назначается — ни с ролью в контуре, ни
    администратор сервиса."""
    await setup(client)
    await db.execute(
        update(User).where(User.login.in_(("mc_viewer", "both_admin"))).values(is_active=False)
    )
    await db.commit()
    ids = dict((await db.execute(select(User.login, User.id))).all())
    for who in ("mc_viewer", "both_admin"):
        body = {"position_key": GI_KEY, "user_id": str(ids[who])}
        r = await client.post(f"{RISK}/assignments", json=body, headers=MC)
        assert r.status_code == 422, who
    await db.execute(update(User).where(User.login == "both_admin").values(is_active=True))
    await db.commit()
    body = {"position_key": GI_KEY, "user_id": str(ids["both_admin"])}
    assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 201


async def test_reference_names(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await setup(client)
    for url, body in (
        (f"{RISK}/legal-entities", {"name": "   "}),
        (f"{RISK}/legal-entities", {"name": f"ИП {PERSON}"}),
        (f"{RISK}/objects", {"name": " \t "}),
        (f"{RISK}/objects", {"name": f"Дом {PERSON_FULL}"}),
        (f"{RISK}/vnd", {"name": "Регламент", "responsible_text": PERSON_FULL}),
        (f"{RISK}/linking/match", {"text": "тестов т.т.", "external": True}),
    ):
        r = await client.post(url, json=body, headers=MC)
        assert r.status_code == 422, (url, body, r.text)
    r = await client.post(f"{RISK}/legal-entities", json={"name": "ООО «Синт-Новое»"}, headers=MC)
    assert r.status_code == 201
    r = await client.patch(f"{RISK}/legal-entities/{r.json()['id']}", json={"name": "  "},
                           headers=MC)  # fmt: skip
    assert r.status_code == 422


# ---------- отчёт досопоставления: группы по хэшу, маскирование ----------


async def test_report_groups_hash_and_masked_texts(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    # текст владельца с ФИО (как бывает в книге без скобок)
    await patch_risk(client, "R-03", {"owner_text": f"Директор по развитию; {PERSON}"})
    rep = await linking_report(client)
    groups = {g["text"]: g for g in rep["owners"]}
    assert "key" not in rep["owners"][0]
    person = groups["[ФИО скрыто]"]
    assert person["has_person_name"] and person["risks"] == ["R-03"]
    assert not groups["Директор по развитию"]["has_person_name"]
    assert all(len(g["id"]) == 16 for g in rep["owners"])
    # реестр, карточка, панель процесса — тексты без ФИО
    r03 = await card(client, "R-03")
    assert r03["owner_text"] == "Директор по развитию; [ФИО скрыто]"
    items = (await client.get(f"{RISK}/risks", headers=MC)).text
    assert not any(s in items for s in ("Тестов", *SURNAMES))
    # сопоставление по группе — к исходному тексту (в отчёте он маскирован)
    for body in (
        {"text": PERSON, "position_key": GI_KEY},
        {"group_id": person["id"], "text": "x", "position_key": GI_KEY},
        {"position_key": GI_KEY},
    ):
        r = await client.post(f"{RISK}/linking/match", json=body, headers=MC)
        assert r.status_code == 422, body
    r = await client.post(
        f"{RISK}/linking/match", json={"group_id": "0" * 16, "external": True}, headers=MC
    )
    assert r.status_code == 404
    r = await client.post(
        f"{RISK}/linking/match", json={"group_id": person["id"], "external": True}, headers=MC
    )
    assert r.status_code == 200, r.text
    assert r.json()["alias"]["text"] == "[ФИО скрыто]"
    assert r.json()["alias"]["group_id"] == person["id"]
    rep = await linking_report(client)
    assert "[ФИО скрыто]" not in {g["text"] for g in rep["owners"]}
    assert "[ФИО скрыто]" in {g["text"] for g in rep["external"]}
    # в словаре — хэш, не текст; в журнале — id группы
    norms = (await db.execute(select(rm.MatchAlias.text_norm))).scalars().all()
    assert norms and all(n.startswith("sha256:") for n in norms)
    keys = (
        await db.execute(select(ChangeLog.entity_key).where(ChangeLog.entity == "risk_linking"))
    ).scalars()
    assert {k for k in keys} == {f"position:{person['id']}"}
    # группа юрлица записи комитета — по id
    le = (await linking_report(client))["legal_entities"][0]
    assert set(le) >= {"id", "has_person_name"} and "key" not in le
    entity = (await client.get(f"{RISK}/legal-entities", headers=MC)).json()[0]
    r = await client.post(
        f"{RISK}/linking/match-legal-entity",
        json={"group_id": le["id"], "legal_entity_id": entity["id"]},
        headers=MC,
    )
    assert r.status_code == 200 and r.json()["legal_entities"] == 1


async def test_import_report_masks_names(client: httpx.AsyncClient, contour_users: dict[str, Any]):
    await setup(client)
    await patch_risk(client, "R-03", {"owner_text": PERSON})
    r = await client.get(f"{RISK}/processes/2.2/risks", params={"descendants": True}, headers=MC)
    assert r.status_code == 200 and "Тестов" not in r.text
    r = await client.get(f"{RISK}/imports", headers=MC)
    assert r.status_code == 200 and "Тестов" not in r.text


# ---------- ручной выбор не перезаписывается ----------


async def test_manual_choice_survives_relink_and_imports(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await setup(client)
    r01 = await card(client, "R-01")
    assert r01["control_position_keys"] == [SAFETY_KEY]
    assert r01["owner_position_origin"] == "auto" and r01["control_positions_manual"] == []
    # снять должность контроля и «кто реагирует», снять владельца R-02
    await patch_risk(client, "R-01", {"control_position_keys": []})
    await patch_risk(client, "R-02", {"owner_position_key": None})
    r = await client.put(f"{RISK}/grade-rules/1/positions", json={"position_keys": []}, headers=MC)
    assert r.status_code == 200 and r.json()["responder_positions"] == []
    r01 = await card(client, "R-01")
    assert r01["control_positions_excluded"] == [SAFETY_KEY]

    async def check() -> None:
        assert (await card(client, "R-01"))["control_position_keys"] == []
        r02 = await card(client, "R-02")
        assert r02["owner_position_key"] is None and r02["owner_position_origin"] == "manual"
        assert (await rules(client))[1]["responder_positions"] == []

    assert (await client.post(f"{RISK}/linking/relink", headers=MC)).status_code == 200
    await check()
    assert (await upload(client, build_book())).status_code == 201
    await check()
    await org(client, make_org(), V2_DATE)
    await check()
    # вернуть вручную — снова связь (ручная), исключение снято
    r = await client.put(
        f"{RISK}/grade-rules/1/positions", json={"position_keys": [DISPATCHER_KEY]}, headers=MC
    )
    assert r.json()["responder_positions"][0]["origin"] == "manual"
    await patch_risk(client, "R-01", {"control_position_keys": [SAFETY_KEY]})
    r01 = await card(client, "R-01")
    assert r01["control_positions_excluded"] == [] and r01["control_positions_manual"] == [
        SAFETY_KEY
    ]

    # ручной владелец не меняется при переводе сопоставления (match_position)
    text = "Директор по развитию"
    r = await client.post(
        f"{RISK}/linking/match", json={"text": text, "position_key": DEV_KEYS[0]}, headers=MC
    )
    assert (
        r.status_code == 200 and (await card(client, "R-03"))["owner_position_key"] == DEV_KEYS[0]
    )
    await patch_risk(client, "R-03", {"owner_position_key": DEV_KEYS[0]})  # подтверждено вручную
    r = await client.post(
        f"{RISK}/linking/match", json={"text": text, "position_key": DEV_KEYS[1]}, headers=MC
    )
    assert r.status_code == 200 and r.json()["moved"] == 0
    r03 = await card(client, "R-03")
    assert r03["owner_position_key"] == DEV_KEYS[0] and r03["owner_position_origin"] == "manual"
    assert (await upload(client, build_book())).status_code == 201
    assert (await card(client, "R-03"))["owner_position_key"] == DEV_KEYS[0]


# ---------- последняя оргструктура ----------


async def test_only_current_structure_positions(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await setup(client)
    assert (await rules(client))[3]["responder_positions"][0]["key"] == GI_KEY
    # реорганизация: должности главного инженера в новой структуре нет
    await org(client, make_org([r for r in ORG_V1 if r[2] != "Главный инженер"]), V2_DATE)
    positions = (await client.get(f"{RISK}/positions", headers=MC)).json()
    assert GI_KEY not in {p["key"] for p in positions}
    owner = (await card(client, "R-01"))["owner_position"]
    assert owner["key"] == GI_KEY and owner["in_structure"] is False  # выбор сохранён
    # автосвязь правила снята, текст — в отчёте без кандидата-исчезнувшей должности
    rule3 = (await rules(client))[3]
    assert rule3["responder_positions"] == [] and rule3["responders_unmatched"] == [
        "Главный инженер"
    ]
    grp = next(g for g in (await linking_report(client))["responders"] if 3 in g["rules"])
    assert GI_KEY not in {c["key"] for c in grp["candidates"]}
    body = {"text": "Главный инженер", "position_key": GI_KEY}
    assert (await client.post(f"{RISK}/linking/match", json=body, headers=MC)).status_code == 422
    body = {"position_key": GI_KEY, "started_on": str(TODAY)}
    assert (await client.post(f"{RISK}/assignments", json=body, headers=MC)).status_code == 422


# ---------- назначения: закрытые будущей датой, структура с прежней датой ----------


async def test_sync_future_close_and_older_structure(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    gi = (await gi_assignments(client))[0]
    r = await client.patch(
        f"{RISK}/assignments/{gi['id']}",
        json={"ended_on": str(TODAY + timedelta(days=10))},
        headers=MC,
    )
    assert r.status_code == 200
    # та же структура новой датой: сотрудник на месте — второе назначение не создаётся
    imp = await org(client, make_org(), V2_DATE)
    assert imp.report.risk_linking.assignments.opened == 0  # type: ignore[union-attr]
    active = await gi_assignments(client, active=True)
    assert [a["id"] for a in active] == [gi["id"]]
    # новый сотрудник: прежнее назначение закрыто днём до структуры, открыто новое
    await org(client, make_org(ORG_V2), V2_DATE + timedelta(days=1))
    hist = await gi_assignments(client)
    assert [(a["started_on"], a["ended_on"]) for a in hist] == [
        (str(V1_DATE), str(V2_DATE)),
        (str(V2_DATE + timedelta(days=1)), None),
    ]
    total = len((await db.execute(select(rm.PositionAssignment.id))).all())
    # структура с прежней датой: история не удаляется, действующее назначение — то же
    imp = await org(client, make_org(), V1_DATE - timedelta(days=10))
    sync = imp.report.risk_linking.assignments  # type: ignore[union-attr]
    assert (sync.opened, sync.closed) == (0, 0)
    assert len((await db.execute(select(rm.PositionAssignment.id))).all()) == total
    active = await gi_assignments(client, active=True)
    assert [a["started_on"] for a in active] == [str(V2_DATE + timedelta(days=1))]
    assert not (await card(client, "R-01"))["owner_vacant"]


# ---------- юрлица, комитет, процессы, загрузки ----------


async def test_entity_create_links_committee_records(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
):
    await setup(client)
    assert (await linking_report(client))["legal_entities"][0]["records"] == ["K-002"]
    # удалённая запись не досопоставляется (K-002 связана с мероприятием — удаляем в БД)
    rec = await db.scalar(select(rm.CommitteeRecord).where(rm.CommitteeRecord.code == "K-002"))
    assert rec is not None
    rec.deleted_at = datetime.now(UTC)
    await db.commit()
    r = await client.post(f"{RISK}/legal-entities", json={"name": "Объект Альфа"}, headers=MC)
    assert r.status_code == 201
    await db.refresh(rec)
    assert rec.legal_entity_id is None
    d = await client.delete(f"{RISK}/legal-entities/{r.json()['id']}", headers=MC)
    assert d.status_code == 204, d.text
    # неудалённая запись: переименование юрлица досопоставляет её по тексту
    rec.deleted_at = None
    await db.commit()
    other = (await client.post(f"{RISK}/legal-entities", json={"name": "ООО «Бета»"},
                               headers=MC)).json()  # fmt: skip
    assert (await client.get(f"{RISK}/committee/records/K-002", headers=MC)).json()[
        "legal_entity_id"
    ] is None
    r = await client.patch(
        f"{RISK}/legal-entities/{other['id']}", json={"name": "Объект Альфа"}, headers=MC
    )
    assert r.status_code == 200
    rec_out = (await client.get(f"{RISK}/committee/records/K-002", headers=MC)).json()
    assert rec_out["legal_entity_id"] == other["id"]


async def test_process_profiles_dangling_parent(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await setup(client)
    r = await client.put(f"{RISK}/risks/R-05/processes", json={"numbers": ["7.7.7"]}, headers=MC)
    assert r.status_code == 200
    profiles = {p["number"]: p for p in (await client.get(f"{RISK}/processes", headers=MC)).json()}
    assert profiles["7.7.7"]["status"] == "gap" and profiles["7.7.7"]["parent_number"] is None
    numbers = set(profiles)
    assert all(p["parent_number"] in numbers | {None} for p in profiles.values())


async def test_import_risk_linking_every_role(
    client: httpx.AsyncClient, contour_users: dict[str, Any]
):
    await setup(client)
    imp_id = (await client.get(f"{API}/imports/org", headers=MC)).json()[0]["id"]
    urls = (f"{API}/imports/org", f"{API}/imports/org/{imp_id}/report", f"{API}/imports/processes")

    def linking(body: Any) -> list[Any]:
        items = body if isinstance(body, list) else [body]
        return [i["report"].get("risk_linking") for i in items]

    for url in urls:
        r = await client.get(url, headers=MC)
        assert r.status_code == 200 and all(x is not None for x in linking(r.json())), url
    expected = {url: (await client.get(url, headers=MC)).json() for url in urls}
    await login(client, "mc_viewer")  # гость видит сводку увязки (счётчики, ADR-22)
    for url in urls:
        r = await client.get(url, headers=MC)
        assert r.status_code == 200 and all(x is not None for x in linking(r.json())), url
        assert linking(r.json()) == linking(expected[url]), url
