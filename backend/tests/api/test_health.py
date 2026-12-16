import httpx
import pytest


@pytest.mark.parametrize("path", ["/health", "/api/v1/health"])
async def test_health_without_db(path: str) -> None:
    # БД не подключена: /health не должен её трогать
    from app.main import create_app

    transport = httpx.ASGITransport(app=create_app())
    async with httpx.AsyncClient(transport=transport, base_url="https://test") as c:
        r = await c.get(path)
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


@pytest.mark.parametrize("path", ["/ready", "/api/v1/ready"])
async def test_ready_checks_db(client: httpx.AsyncClient, path: str) -> None:
    r = await client.get(path)
    assert r.status_code == 200
    assert r.json() == {"status": "ready"}
