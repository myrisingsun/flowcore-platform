import os
import shutil
from collections.abc import AsyncIterator

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.rbac import Role
from app.db.session import get_session
from app.main import create_app
from app.services.auth import create_user

PASSWORD = "correct-horse-battery"
# LibreOffice — только в CI (job excel-formulas, ADR-09/ADR-18) и в образе worker
SOFFICE = shutil.which("soffice") or shutil.which("libreoffice")


@pytest.fixture
def soffice() -> str:
    """Путь к soffice; без LibreOffice тест пропускается, а с REQUIRE_SOFFICE=1 — падает,
    чтобы job excel-formulas не стал зелёным без проверки."""
    if SOFFICE is None:
        if os.environ.get("REQUIRE_SOFFICE"):
            pytest.fail("LibreOffice (soffice) не найден, а REQUIRE_SOFFICE задан")
        pytest.skip("LibreOffice (soffice) не установлен: проверка — в CI (excel-formulas)")
    return SOFFICE


@pytest_asyncio.fixture
async def client(engine: AsyncEngine, db: AsyncSession) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app()
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    app.dependency_overrides[get_session] = _session
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://test") as c:
        yield c


@pytest_asyncio.fixture
async def users(db: AsyncSession) -> dict[str, str]:
    for role in Role:
        await create_user(db, role.value, PASSWORD, role)
    return {r.value: r.value for r in Role}


@pytest_asyncio.fixture
async def contour_users(db: AsyncSession) -> dict[str, dict[str, str]]:
    """Пользователи контуров (ADR-08): только mc и оба контура. Логин -> {контур: роль}.
    mc_admin — правка только в mc (роль calc_user, ADR-22: admin — на весь сервис);
    both_admin — администратор сервиса (is_admin, все контуры)."""
    await create_user(db, "mc_admin", PASSWORD, Role.CALC_USER, contour="mc")
    await create_user(db, "mc_viewer", PASSWORD, Role.VIEWER, contour="mc")
    await create_user(db, "both_admin", PASSWORD, Role.ADMIN)
    return {
        "mc_admin": {"mc": "calc_user"},
        "mc_viewer": {"mc": "viewer"},
        "both_admin": {"developer": "admin", "mc": "admin"},
    }
