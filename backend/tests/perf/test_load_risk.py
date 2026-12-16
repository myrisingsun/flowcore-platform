"""Нагрузка модуля рисков (НФТ §10, спринт 22): 1 000 рисков и 20 000 мероприятий.

Пороги: реестр рисков (полный список) и реестр исполнения — страница экрана (limit 500,
первая страница и с фильтром) ≤ 1 с; полная выдача реестра исполнения API (limit 5000, не
экран) ≤ 2 с; карта, сводная, дашборд, главная УК (GET /home/summary, спринт 23) ≤ 1 с,
книга «v3+» ≤ 5 с, пакет к комитету ≤ 10 с.

Данные вымышленные: книга risk_set(1000) (распределение оценок книги v3) загружается
сервисом импорта (как одна загрузка администратора, без HTTP), недостающие до 20 000
мероприятия — одним INSERT … SELECT generate_series (статусы, сроки, ответственные, связи с
рисками n:m), затем пересчёт флага «Нет плана». Время — perf_counter вокруг HTTP-вызова
(ASGI-транспорт, без сети), по каждому эндпоинту — 3 прогона, порог — по медиане; время
каждого запроса печатается сразу после замера, таблица (медиана и доля порога) — до
проверок. Запас: на рабочей машине медиана — не больше половины порога (раннер CI в 2–2,5
раза медленнее).

По умолчанию пропускается: RISK_LOAD=1 pytest -m load (CI job `load`, информационный).
"""

import os
import statistics
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import today_local
from app.db import risk_models as rm
from app.db.models import User
from app.services import risk_actions, risk_import
from tests.api.test_risk_import import MC, login, seed_mc
from tests.fixtures.risk_v3_book import BookOptions, build_book, risk_set

pytestmark = [
    pytest.mark.load,
    pytest.mark.skipif(
        os.environ.get("RISK_LOAD") != "1", reason="нагрузка модуля рисков: RISK_LOAD=1"
    ),
]

API = "/api/v1/risk"
RISKS = 1000
ACTIONS = 20000
RUNS = 3
LIST_S, FULL_S, BOOK_S, PACKAGE_S = 1.0, 2.0, 5.0, 10.0
PAGE = 500  # страница списка мероприятий на экране

# мероприятия сверх импортированных: статус по g % 10 (сроки — относительно сегодня)
BULK_ACTIONS = text(
    """
    INSERT INTO risk.actions (
        contour, code, name, status, origin, origin_ref, norm_hash,
        responsible_position_key, due_plan, due_fact, budget, escalation,
        result_comment, cancel_reason, sort
    )
    SELECT
        'mc',
        'M-' || CASE WHEN g < 10000 THEN lpad(g::text, 4, '0') ELSE g::text END,
        'Синтетическое мероприятие ' || g,
        (ARRAY['unassigned', 'unassigned', 'planned', 'planned', 'planned',
               'in_progress', 'in_progress', 'done', 'confirmed', 'cancelled'])[g % 10 + 1],
        'manual', '', md5('load-' || g),
        CASE WHEN g % 10 < 2 THEN NULL
             WHEN g % 2 = 0 THEN 'mc-chief' ELSE 'mc-safety' END,
        CASE WHEN g % 10 < 2 THEN NULL
             ELSE CAST(:today AS date) + ((g % 120) - 60) END,
        CASE WHEN g % 10 IN (7, 8) THEN CAST(:today AS date) - (g % 30) END,
        CASE WHEN g % 3 = 0 THEN 10000 + g END,
        g % 50 = 0,
        CASE WHEN g % 10 IN (7, 8) THEN 'Акт выполненных работ' END,
        CASE WHEN g % 10 = 9 THEN 'Мера не нужна' END,
        g
    FROM generate_series(CAST(:first AS int), CAST(:last AS int)) AS g
    """
)
# связь с риском по кругу; каждая пятая мера — ещё и со следующим риском (n:m)
BULK_LINKS = text(
    """
    WITH r AS (
        SELECT id, row_number() OVER (ORDER BY id) - 1 AS rn, count(*) OVER () AS n
        FROM risk.risks WHERE contour = 'mc' AND deleted_at IS NULL
    )
    INSERT INTO risk.action_risks (action_id, risk_id, contour, origin)
    SELECT a.id, r.id, 'mc', 'manual'
    FROM risk.actions a JOIN r ON r.rn = a.id % r.n
    WHERE a.contour = 'mc' AND a.id > :after
    UNION ALL
    SELECT a.id, r.id, 'mc', 'manual'
    FROM risk.actions a JOIN r ON r.rn = (a.id + 1) % r.n
    WHERE a.contour = 'mc' AND a.id > :after AND a.id % 5 = 0
    """
)


@dataclass
class Timing:
    name: str
    limit: float
    times: list[float]

    @property
    def median(self) -> float:
        return statistics.median(self.times)


async def _populate(db: AsyncSession) -> None:
    await seed_mc(db)
    admin = (await db.execute(select(User).where(User.login == "mc_admin"))).scalar_one()
    book = build_book(BookOptions(items=risk_set(RISKS)))
    t0 = time.perf_counter()
    await risk_import.import_v3(db, "mc", "matrix_v3_load.xlsx", book, admin.id)
    imported_s = time.perf_counter() - t0
    codes = (await db.execute(select(rm.Action.code).where(rm.Action.contour == "mc"))).scalars()
    first = max(int(c.split("-")[1]) for c in codes) + 1
    have = await _count(db, rm.Action)
    after = (await db.execute(select(func.max(rm.Action.id)))).scalar_one()
    t0 = time.perf_counter()
    await db.execute(
        BULK_ACTIONS, {"today": today_local(), "first": first, "last": first + ACTIONS - have - 1}
    )
    await db.execute(BULK_LINKS, {"after": after})
    await risk_actions.refresh_plan_flags(db, "mc")
    await db.commit()
    # статистика ANALYZE видна сессиям API только после commit: без неё (как сразу после
    # массовой вставки, до autovacuum) срезы на 20 000 мер шли 3,5 с вместо 0,2 с
    await db.execute(text("ANALYZE"))
    await db.commit()
    bulk_s = time.perf_counter() - t0
    print(f"\n[load] импорт книги {RISKS} рисков: {imported_s:.2f} с; "
          f"bulk insert мероприятий: {bulk_s:.2f} с")  # fmt: skip


async def _count(db: AsyncSession, model: Any) -> int:
    stmt = select(func.count()).select_from(model).where(model.contour == "mc")
    return int((await db.execute(stmt)).scalar_one())


async def _timed(
    name: str, limit: float, call: Callable[[], Awaitable[httpx.Response]]
) -> tuple[Timing, httpx.Response]:
    times = []
    for _ in range(RUNS):
        t0 = time.perf_counter()
        r = await call()
        times.append(time.perf_counter() - t0)
        assert r.status_code == 200, f"{name}: {r.status_code} {r.text[:300]}"
    return Timing(name, limit, times), r


async def test_risk_module_load(
    client: httpx.AsyncClient,
    db: AsyncSession,
    contour_users: dict[str, Any],
    capsys: pytest.CaptureFixture[str],
) -> None:
    with capsys.disabled():
        await _populate(db)
    assert await _count(db, rm.Risk) == RISKS
    assert await _count(db, rm.Action) == ACTIONS
    await db.commit()  # без открытой транзакции тестовой сессии
    await login(client, "mc_admin")

    def get(path: str, **params: Any) -> Callable[[], Awaitable[httpx.Response]]:
        url = path if path.startswith("/") else f"{API}/{path}"  # «/…» — вне /risk
        return lambda: client.get(url, params=params, headers=MC)

    results: list[Timing] = []

    async def measure(name: str, max_s: float, path: str, **params: Any) -> httpx.Response:
        timing, r = await _timed(name, max_s, get(path, **params))
        results.append(timing)
        with capsys.disabled():  # время каждого запроса — сразу, до остальных замеров
            runs = " / ".join(f"{x:.3f}" for x in timing.times)
            print(f"[load] {name}: {runs} с (медиана {timing.median:.3f}, порог {max_s:g})")
        return r

    r = await measure("GET /risks (полный список)", LIST_S, "risks")
    assert r.json()["total"] == RISKS and len(r.json()["items"]) == RISKS
    r = await measure("GET /actions?limit=500 (первая страница)", LIST_S, "actions", limit=PAGE)
    assert r.json()["total"] == ACTIONS and len(r.json()["items"]) == PAGE
    r = await measure(
        "GET /actions (status=planned, overdue, limit=500)",
        LIST_S,
        "actions",
        status="planned",
        overdue="true",
        limit=PAGE,
    )
    assert 0 < r.json()["total"] < ACTIONS
    assert len(r.json()["items"]) == min(PAGE, r.json()["total"])
    r = await measure(
        "GET /actions?limit=5000 — полная выдача 5000 строк (API, не экран)",
        FULL_S,
        "actions",
        limit=5000,
    )
    assert r.json()["total"] == ACTIONS and len(r.json()["items"]) == 5000
    await measure("GET /risks/R-01 (карточка)", LIST_S, "risks/R-01")
    await measure("GET /analytics/heatmap", LIST_S, "analytics/heatmap")
    await measure(
        "GET /analytics/pivot (category × zone)", LIST_S, "analytics/pivot",
        rows="category", cols="zone",
    )  # fmt: skip
    await measure(
        "GET /analytics/pivot (owner × legal_entity)", LIST_S, "analytics/pivot",
        rows="owner", cols="legal_entity",
    )  # fmt: skip
    await measure("GET /analytics/dashboard", LIST_S, "analytics/dashboard")
    r = await measure("GET /home/summary (главная УК, admin)", LIST_S, "/api/v1/home/summary")
    risks = r.json()["risks"]
    assert risks["registry"]["total"] == RISKS and risks["execution"]["total"] == ACTIONS
    blocks = ("registry", "execution", "my_tasks", "notifications", "committee", "linking")
    assert all(risks[b]["error"] is None for b in blocks)
    r = await measure("GET /exports/v3.xlsx (книга v3+)", BOOK_S, "exports/v3.xlsx")
    assert r.content[:2] == b"PK"

    m = await client.post(
        f"{API}/committee/meetings",
        json={"meeting_date": today_local().isoformat(), "protocol_ref": "Протокол №1"},
        headers=MC,
    )
    assert m.status_code == 201, m.text
    r = await measure(
        "GET /committee/meetings/{id}/package.zip", PACKAGE_S,
        f"committee/meetings/{m.json()['id']}/package.zip",
    )  # fmt: skip
    assert r.content[:2] == b"PK"

    with capsys.disabled():
        print(f"\n[load] {RISKS} рисков, {ACTIONS} мероприятий; медиана из {RUNS}, с")
        for t in results:
            mark = "ok" if t.median <= t.limit else "ПРЕВЫШЕН"
            runs = " / ".join(f"{x:.3f}" for x in t.times)
            share = f"{t.median / t.limit:.0%} порога"
            print(f"[load] {t.name:<66} {t.median:7.3f}  (≤ {t.limit:g}, {share}; {runs}) {mark}")
    slow = [f"{t.name}: {t.median:.3f} с > {t.limit:g} с" for t in results if t.median > t.limit]
    assert not slow, "; ".join(slow)
