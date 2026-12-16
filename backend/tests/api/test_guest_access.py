"""Гость (viewer) всё видит в своих контурах (ADR-22): записи модуля рисков в журнале,
отметка прочитанным только своих уведомлений заданий (уведомления рисков — общие на
контур, гостю недоступны); формат логина в CLI. Данные синтетические."""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rbac import Role
from app.db import risk_models as rm
from app.db.models import ChangeLog, User, UserNotification
from app.services.auth import create_user, grant_role
from tests.api.conftest import PASSWORD

API = "/api/v1"
MC = {"X-Contour": "mc"}


async def login(c: httpx.AsyncClient, who: str) -> None:
    c.cookies.clear()
    r = await c.post(f"{API}/auth/login", json={"login": who, "password": PASSWORD})
    assert r.status_code == 200, r.text


async def user_id(db: AsyncSession, login_: str) -> uuid.UUID:
    uid = await db.scalar(select(User.id).where(User.login == login_))
    assert uid is not None
    return uid


async def test_guest_sees_risk_entries_in_audit(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
) -> None:
    entities = ("risk", "risk_action", "risk_methodology", "legal_position", "jd_template")
    for entity in (*entities, "user"):
        db.add(ChangeLog(contour="mc", entity=entity, entity_key="Синт", field="x"))
    await db.commit()
    await login(client, "mc_viewer")
    log = (await client.get(f"{API}/audit", headers=MC)).json()
    assert log["total"] == len(entities)
    assert {i["entity"] for i in log["items"]} == set(entities)
    home = (await client.get(f"{API}/home/summary", headers=MC)).json()
    assert home["audit"]["total"] == len(entities)


async def _risk_note(db: AsyncSession, key: str, position_key: str | None) -> int:
    note = rm.Notification(
        contour="mc", kind="reminder", dedup_key=key, position_key=position_key,
        title="Синт-напоминание", body="Синт-текст",
    )  # fmt: skip
    db.add(note)
    await db.flush()
    return note.id


async def test_guest_cannot_mark_risk_notifications(
    client: httpx.AsyncClient, db: AsyncSession, contour_users: dict[str, Any]
) -> None:
    """Состояние прочтения уведомлений рисков общее на контур (read_at/read_by) — гость
    его не меняет: отметка прочитанным — только admin и пользователь (ADR-22)."""
    guest = await user_id(db, "mc_viewer")
    db.add(rm.PositionAssignment(contour="mc", position_key="synt-pos-a", user_id=guest))
    mine = await _risk_note(db, "synt-1", "synt-pos-a")
    common = await _risk_note(db, "synt-2", None)
    await db.commit()

    await login(client, "mc_viewer")
    feed = (await client.get(f"{API}/risk/notifications", headers=MC)).json()
    assert {n["id"] for n in feed["items"]} == {mine, common}
    assert feed["unread"] == 2
    r = await client.post(f"{API}/risk/notifications/{mine}/read", headers=MC)
    assert r.status_code == 403
    r = await client.post(f"{API}/risk/notifications/read-all", headers=MC)
    assert r.status_code == 403
    r = await client.post(f"{API}/risk/notifications/run", json={"digest": False}, headers=MC)
    assert r.status_code == 403
    read = dict((await db.execute(select(rm.Notification.id, rm.Notification.read_at))).all())
    await db.commit()
    assert read[mine] is None and read[common] is None


async def test_guest_marks_own_job_notifications(
    client: httpx.AsyncClient, db: AsyncSession, users: dict[str, str]
) -> None:
    ids = {who: await user_id(db, who) for who in ("viewer", "calc_user")}
    notes = {}
    for who, uid in ids.items():
        n = UserNotification(
            contour="developer", user_id=uid, kind="job_done", title="Синт", body="Синт"
        )
        db.add(n)
        await db.flush()
        notes[who] = n.id
    await db.commit()

    await login(client, "viewer")
    r = await client.post(f"{API}/notifications/{notes['viewer']}/read")
    assert r.status_code == 200 and r.json()["read"] is True
    r = await client.post(f"{API}/notifications/{notes['calc_user']}/read")
    assert r.status_code == 404  # чужое уведомление
    r = await client.post(f"{API}/notifications/read-all")
    assert r.status_code == 200 and r.json() == {"marked": 0}
    other = await db.scalar(
        select(UserNotification.read_at).where(UserNotification.id == notes["calc_user"])
    )
    await db.commit()
    assert other is None


@pytest.mark.parametrize("bad", ["Синт-логин", "synt user", "synt/user", "", "a" * 101])
async def test_cli_login_format(db: AsyncSession, bad: str) -> None:
    with pytest.raises(ValueError, match="Логин — латиница") as exc:
        await create_user(db, bad, PASSWORD, Role.VIEWER)
    if bad:
        assert bad not in str(exc.value)  # значение логина в ошибку не пишется
    with pytest.raises(ValueError, match="Логин — латиница"):
        await grant_role(db, bad, "developer", Role.VIEWER)
    assert await db.scalar(select(User.id)) is None


async def test_cli_login_format_ok(db: AsyncSession) -> None:
    user = await create_user(db, "Synt.User_1@corp-x", PASSWORD, Role.VIEWER)
    assert user.login == "Synt.User_1@corp-x"
    await create_user(db, "a" * 100, PASSWORD, Role.VIEWER)
