"""Нагрузка: 20 одновременных POST /requests/{id}/calculate (реальный PostgreSQL).

Два сценария:
 - shared: все 20 расчётов по ОДНОМУ запросу — проверяет гонку нумерации версий
   (блокировка строки запроса сериализует расчёты, номера 1..20 без дублей);
 - separate: 20 разных запросов — проверяет пропускную способность без общей блокировки.
Время берётся по каждому ответу (perf_counter вокруг самого вызова в задаче), не по обёртке.
"""

import asyncio
import os
import statistics
import time

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import CalcVersion
from app.services.seed import load_seed
from tests.api.test_requests import (
    API,
    add_org_import,
    body,
    case_01,
    case_facts,
    login,
)
from tests.conftest import SEED_DIR

N = 20


@pytest.fixture
async def seeded(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, SEED_DIR)


P95_LIMIT_S = 3.0


def percentile(values: list[float], q: float) -> float:
    s = sorted(values)
    return s[min(len(s) - 1, max(0, -(-int(q * len(s) * 100) // 100) - 1))]


async def _timed_calc(client: httpx.AsyncClient, rid: int) -> tuple[httpx.Response, float]:
    t0 = time.perf_counter()
    r = await client.post(f"{API}/requests/{rid}/calculate")
    return r, time.perf_counter() - t0


async def _run(
    client: httpx.AsyncClient,
    db: AsyncSession,
    rids: list[int],
    capsys: pytest.CaptureFixture[str],
    check_p95: bool = True,
) -> list[tuple[httpx.Response, float]]:
    results = await asyncio.gather(*(_timed_calc(client, rid) for rid in rids))
    times = [t for _, t in results]
    p50 = statistics.median(times)
    p95 = percentile(times, 0.95)
    with capsys.disabled():
        print(f"\n[load] n={len(times)} p50={p50:.3f}s p95={p95:.3f}s max={max(times):.3f}s")
    assert all(r.status_code in (200, 201) for r, _ in results), [
        (r.status_code, r.text[:200]) for r, _ in results if r.status_code not in (200, 201)
    ]
    if check_p95:
        assert p95 < P95_LIMIT_S, f"p95={p95:.3f}s >= {P95_LIMIT_S}s"
    return results


async def _prepare(client: httpx.AsyncClient, db: AsyncSession, count: int) -> list[int]:
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():  # G03 в seed не задан
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text
    await client.post(f"{API}/auth/logout")
    await login(client, "calc_user")
    rids = []
    for _ in range(count):
        r = await client.post(f"{API}/requests", json=body(case["object_params"]))
        assert r.status_code in (200, 201), r.text
        rids.append(r.json()["id"])
    return rids


async def test_parallel_calculate_same_request(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession, capsys: pytest.CaptureFixture[str]
):
    # Расчёты одного запроса сериализуются блокировкой строки запроса (FOR UPDATE) ради
    # сквозной нумерации версий, поэтому время N-го ответа ~ N x время расчёта. Здесь
    # проверяется корректность очереди; НФТ p95 < 3 с — на N одновременных запросах ниже.
    (rid,) = await _prepare(client, db, 1)
    await _run(client, db, [rid] * N, capsys, check_p95=False)
    numbers = (
        (await db.execute(select(CalcVersion.version_no).where(CalcVersion.request_id == rid)))
        .scalars()
        .all()
    )
    assert sorted(numbers) == list(range(1, N + 1))


async def test_parallel_calculate_separate_requests(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession, capsys: pytest.CaptureFixture[str]
):
    # корректность — в обязательных тестах; НФТ p95 < 3 с зависит от машины и проверяется
    # в информационном job `load` (общий раннер CI замедлялся с 1,8 до 3,2 с без изменений кода)
    rids = await _prepare(client, db, N)
    await _run(client, db, rids, capsys, check_p95=os.environ.get("RISK_LOAD") == "1")
    total = (await db.execute(select(func.count()).select_from(CalcVersion))).scalar_one()
    assert total == N
    per_request = (
        await db.execute(
            select(CalcVersion.request_id, func.count(), func.max(CalcVersion.version_no)).group_by(
                CalcVersion.request_id
            )
        )
    ).all()
    assert len(per_request) == N and all(c == 1 and m == 1 for _, c, m in per_request)


@pytest.mark.load
@pytest.mark.skipif(os.environ.get("RISK_LOAD") != "1", reason="нагрузка: RISK_LOAD=1")
async def test_parallel_calculate_p95(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession, capsys: pytest.CaptureFixture[str]
):
    """НФТ: 20 одновременных расчётов разных запросов — p95 < 3 с (CI job `load`)."""
    rids = await _prepare(client, db, N)
    await _run(client, db, rids, capsys, check_p95=True)
