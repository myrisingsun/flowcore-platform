"""Необработанная ошибка (500) — с `Cache-Control: no-store` (ADR-16: и для ответов с ПДн,
обработчик Exception работает вне middleware access_log)."""

import httpx

from app.main import create_app


async def test_unhandled_error_is_not_cached() -> None:
    app = create_app()

    @app.get("/api/v1/orgchart-boom")
    async def boom() -> None:
        raise RuntimeError("сбой")

    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="https://test") as client:
        r = await client.get("/api/v1/orgchart-boom", params={"with_names": "true"})
    assert r.status_code == 500
    assert r.headers["cache-control"] == "no-store"
    assert "сбой" not in r.text
