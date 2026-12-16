"""Логотип контура (спринт 31, ADR-21): режимы, загрузка с перекодированием в PNG, доступ по
контуру. Запись — администратором сервиса через /admin/settings. Изображения синтетические."""

import asyncio
import io
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest
import pytest_asyncio
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from PIL import Image
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db.base import Base
from app.db.models import Branding, ChangeLog, User
from app.db.session import get_session
from app.main import create_app
from app.services import branding as service
from tests.api.conftest import PASSWORD
from tests.api.test_risk_migration import alembic

URL = "/api/v1/branding"
ADMIN = "/api/v1/admin/settings"
MC = {"X-Contour": "mc"}

Factory = Callable[[str], Awaitable[httpx.AsyncClient]]


def png(size: tuple[int, int] = (40, 20), mode: str = "RGBA") -> bytes:
    color: Any = (10, 120, 200, 128) if mode == "RGBA" else 0
    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, format="PNG")
    return buf.getvalue()


def jpeg_with_exif() -> bytes:
    img = Image.new("RGB", (30, 10), (200, 30, 30))
    exif = Image.Exif()
    exif[0x010E] = "synt-desc"  # ImageDescription
    exif[0x0131] = "synt-editor"  # Software
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    data = buf.getvalue()
    assert b"Exif" in data
    return data


def gif() -> bytes:
    buf = io.BytesIO()
    Image.new("P", (10, 10)).save(buf, format="GIF")
    return buf.getvalue()


SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">'
    b"<script>alert(1)</script></svg>"
)


@pytest_asyncio.fixture
async def login_as(
    engine: AsyncEngine,
    db: AsyncSession,
    users: dict[str, str],
    contour_users: dict[str, dict[str, str]],
) -> AsyncIterator[Factory]:
    maker = async_sessionmaker(engine, expire_on_commit=False)
    opened: list[httpx.AsyncClient] = []

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    async def factory(login: str) -> httpx.AsyncClient:
        app = create_app()
        app.dependency_overrides[get_session] = _session
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test")
        opened.append(c)
        if login != "anonymous":
            r = await c.post("/api/v1/auth/login", json={"login": login, "password": PASSWORD})
            assert r.status_code == 200
        return c

    yield factory
    for c in opened:
        await c.aclose()


async def upload(c: httpx.AsyncClient, data: bytes, contour: str = "developer") -> httpx.Response:
    return await c.post(
        f"{ADMIN}/contours/{contour}/logo", files={"file": ("logo.png", data, "image/png")}
    )


async def set_mode(c: httpx.AsyncClient, mode: str, contour: str = "developer") -> httpx.Response:
    return await c.put(f"{ADMIN}/contours/{contour}/logo-mode", json={"mode": mode})


async def test_default_and_roles(login_as: Factory) -> None:
    viewer = await login_as("viewer")
    r = await viewer.get(URL)
    assert r.status_code == 200
    assert r.json() == {"mode": "default", "version": 0}
    assert (await viewer.get(f"{URL}/developer/logo.png")).status_code == 404

    assert (await set_mode(viewer, "hidden")).status_code == 403
    assert (await upload(viewer, png())).status_code == 403
    assert (await viewer.get(URL)).json()["mode"] == "default"
    # правит логотип только администратор сервиса; прежних маршрутов записи нет
    calc = await login_as("calc_user")
    assert (await set_mode(calc, "default")).status_code == 403
    assert (await upload(calc, png())).status_code == 403
    assert (await calc.put(URL, json={"mode": "default"})).status_code in (404, 405)
    assert (await calc.post(f"{URL}/logo")).status_code in (404, 405)

    admin = await login_as("admin")
    r = await set_mode(admin, "hidden")
    assert r.status_code == 200
    got = (await viewer.get(URL)).json()  # viewer читает
    assert got["mode"] == "hidden" and got["version"] > 0
    assert r.json()["contours"][0]["logo"] == got
    # custom ставится только загрузкой, лишние поля не принимаются
    assert (await set_mode(admin, "custom")).status_code == 422
    bad = await admin.put(f"{ADMIN}/contours/developer/logo-mode", json={"mode": "default", "x": 1})
    assert bad.status_code == 422
    assert (await set_mode(admin, "default", "nope")).status_code == 404


async def test_upload_png_keeps_alpha(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    r = await upload(admin, png((40, 20)))
    assert r.status_code == 200
    body = (await admin.get(URL)).json()
    assert body["mode"] == "custom" and body["version"] > 0

    viewer = await login_as("viewer")
    img = await viewer.get(f"{URL}/developer/logo.png")
    assert img.status_code == 200
    assert img.headers["content-type"] == "image/png"
    assert img.headers["cache-control"] == "private, no-cache"  # нужна авторизация
    assert img.headers["x-content-type-options"] == "nosniff"
    assert img.headers["etag"] == f'"{body["version"]}"'
    with Image.open(io.BytesIO(img.content)) as out:
        assert out.format == "PNG" and out.size == (40, 20) and out.mode == "RGBA"
        assert out.getpixel((0, 0)) == (10, 120, 200, 128)

    again = await viewer.get(
        f"{URL}/developer/logo.png", headers={"If-None-Match": img.headers["etag"]}
    )
    assert again.status_code == 304 and again.content == b""

    row = await db.scalar(select(Branding).where(Branding.contour == "developer"))
    await db.commit()
    assert row is not None and (row.width, row.height) == (40, 20)


async def test_upload_jpeg_reencoded_without_exif(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    assert (await upload(admin, jpeg_with_exif())).status_code == 200
    data = (await admin.get(f"{URL}/developer/logo.png")).content
    assert data.startswith(b"\x89PNG\r\n\x1a\n")
    for chunk in (b"eXIf", b"Exif", b"tEXt", b"iTXt", b"zTXt", b"iCCP", b"synt-"):
        assert chunk not in data
    with Image.open(io.BytesIO(data)) as out:
        assert out.format == "PNG" and out.mode == "RGB" and out.size == (30, 10)
        assert not out.getexif()
        assert "exif" not in out.info


def _corrupt_png() -> bytes:
    data = png((200, 200), mode="RGB")
    return data[: len(data) // 2]


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(SVG, id="svg"),
        pytest.param(gif(), id="gif"),
        pytest.param(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64 + b"not a png", id="fake-png"),
        pytest.param(png() + b"\x00" * (1024 * 1024), id="over-1mb"),
        pytest.param(png((5000, 5000), mode="L"), id="5000x5000"),
        pytest.param(png((4001, 1), mode="L"), id="4001-wide"),
        pytest.param(_corrupt_png(), id="corrupt"),
        pytest.param(b"", id="empty"),
    ],
)
async def test_upload_rejected(login_as: Factory, db: AsyncSession, payload: bytes) -> None:
    admin = await login_as("admin")
    r = await upload(admin, payload)
    assert r.status_code == 422
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["status"] == 422
    assert (await admin.get(URL)).json() == {"mode": "default", "version": 0}
    assert await db.scalar(select(Branding)) is None
    await db.commit()


async def test_upload_max_size_accepted(login_as: Factory) -> None:
    admin = await login_as("admin")
    assert (await upload(admin, png((4000, 4000), mode="L"))).status_code == 200


async def test_modes_and_change_log_without_bytes(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    assert (await upload(admin, png())).status_code == 200
    first = (await admin.get(URL)).json()
    assert (await set_mode(admin, "hidden")).status_code == 200
    now = (await admin.get(URL)).json()
    assert now["mode"] == "hidden" and now["version"] >= first["version"]
    assert (await admin.get(f"{URL}/developer/logo.png")).status_code == 404
    row = await db.scalar(select(Branding))
    await db.commit()
    assert row is not None and row.image is None and row.width is None  # изображение удалено
    assert (await set_mode(admin, "hidden")).status_code == 200  # без изменений
    assert (await set_mode(admin, "default")).status_code == 200
    assert (await admin.get(URL)).json()["mode"] == "default"

    logs = (
        await db.execute(
            select(ChangeLog.entity, ChangeLog.field, ChangeLog.old_value, ChangeLog.new_value)
            .where(ChangeLog.entity == "branding")
            .order_by(ChangeLog.id)
        )
    ).all()
    await db.commit()
    assert [tuple(x) for x in logs] == [
        ("branding", "logo", "default", "custom"),
        ("branding", "logo", "custom", "hidden"),
        ("branding", "logo", "hidden", "default"),
    ]


async def test_same_mode_is_noop(login_as: Factory, db: AsyncSession) -> None:
    """Тот же режим (нет строки = default) — без строки, записи в change_log и смены версии."""
    admin = await login_as("admin")
    r = await set_mode(admin, "default")
    assert r.status_code == 200
    assert (await admin.get(URL)).json() == {"mode": "default", "version": 0}
    assert await db.scalar(select(Branding)) is None
    assert await db.scalar(select(ChangeLog).where(ChangeLog.entity == "branding")) is None
    await db.commit()

    assert (await set_mode(admin, "hidden")).status_code == 200
    hidden = (await admin.get(URL)).json()
    assert (await set_mode(admin, "hidden")).status_code == 200
    assert (await admin.get(URL)).json() == hidden
    logs = await db.scalars(select(ChangeLog.id).where(ChangeLog.entity == "branding"))
    assert len(logs.all()) == 1
    await db.commit()


async def _admin_id(db: AsyncSession) -> uuid.UUID:
    user_id = await db.scalar(select(User.id).where(User.login == "admin"))
    await db.commit()
    assert user_id is not None
    return user_id


async def test_concurrent_first_save(engine: AsyncEngine, db: AsyncSession, users: Any) -> None:
    """Параллельные первые сохранения сериализуются блокировкой контура (без ошибки PK), а
    блокировка не мешает вставкам строк со ссылкой на contours (FOR NO KEY UPDATE)."""
    user_id = await _admin_id(db)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as first, maker() as second, maker() as other:
        # первая транзакция: блокировка контура и новая строка, без фиксации
        await service.lock_contour(first, "developer")
        first.add(Branding(contour="developer", mode="hidden", updated_by=user_id))
        await first.flush()

        # вставка со ссылкой на contours не ждёт блокировку (FOR KEY SHARE совместима)
        await other.execute(text("SET LOCAL lock_timeout = '2s'"))
        other.add(
            ChangeLog(contour="developer", entity="branding", entity_key="developer", field="x")
        )
        await other.commit()

        task = asyncio.create_task(service.set_mode(second, "developer", user_id, "default"))
        await asyncio.sleep(0.3)
        assert not task.done()  # второе сохранение ждёт блокировку контура
        await first.commit()
        saved = await asyncio.wait_for(task, timeout=5)
        assert saved is not None and saved.mode == "default"  # строка первой — обновлена

    row = await db.scalar(select(Branding))
    await db.commit()
    assert row is not None and row.mode == "default"


async def test_contour_isolation(login_as: Factory) -> None:
    admin = await login_as("admin")
    assert (await upload(admin, png(), "mc")).status_code == 200
    mc_admin = await login_as("mc_admin")
    assert (await mc_admin.get(URL, headers=MC)).json()["mode"] == "custom"
    # администратор контура не правит логотип: только администратор сервиса
    assert (await upload(mc_admin, png(), "mc")).status_code == 403

    mc_viewer = await login_as("mc_viewer")
    assert (await mc_viewer.get(f"{URL}/mc/logo.png")).status_code == 200
    assert (await mc_viewer.get(f"{URL}/developer/logo.png")).status_code == 403

    calc = await login_as("calc_user")  # только developer
    assert (await calc.get(URL)).json()["mode"] == "default"  # настройка mc не видна
    assert (await calc.get(URL, headers=MC)).status_code == 403
    assert (await calc.get(f"{URL}/mc/logo.png")).status_code == 403
    assert (await calc.get(f"{URL}/unknown/logo.png")).status_code == 403
    assert (await upload(admin, png(), "nope")).status_code == 404


async def test_anonymous(login_as: Factory) -> None:
    anon = await login_as("anonymous")
    assert (await anon.get(URL)).status_code == 401
    assert (await upload(anon, png())).status_code == 401
    assert (await set_mode(anon, "hidden")).status_code == 401
    for contour in ("developer", "mc"):
        assert (await anon.get(f"{URL}/{contour}/logo.png")).status_code == 401


# --- миграция 0026 ---


async def _branding_exists(db: AsyncSession) -> bool:
    exists = await db.scalar(text("SELECT to_regclass('public.branding') IS NOT NULL"))
    await db.commit()
    return bool(exists)


async def _entity_check(db: AsyncSession) -> str:
    definition = await db.scalar(
        text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = :n"),
        {"n": "ck_change_log_entity"},
    )
    await db.commit()
    assert definition
    return str(definition)


async def test_migration_upgrade_downgrade(db: AsyncSession) -> None:
    insert_log = (
        "INSERT INTO change_log (contour, entity, entity_key, field) "
        "VALUES ('developer', 'branding', 'developer', 'logo')"
    )
    try:
        assert await _branding_exists(db)
        assert "'branding'" in await _entity_check(db)
        await db.execute(text(insert_log))
        await db.commit()

        alembic("downgrade", "0025")
        assert not await _branding_exists(db)
        old = await _entity_check(db)
        assert "'branding'" not in old and "'jd_template'" in old
        with pytest.raises(IntegrityError):
            await db.execute(text(insert_log))
        await db.rollback()
    finally:
        alembic("upgrade", "head")
    assert await _branding_exists(db)
    assert "'branding'" in await _entity_check(db)


async def test_checks(db: AsyncSession) -> None:
    for bad in (
        "INSERT INTO branding (contour, mode) VALUES ('developer', 'custom')",
        "INSERT INTO branding (contour, mode) VALUES ('developer', 'other')",
        "INSERT INTO branding (contour, mode) VALUES ('nope', 'hidden')",
    ):
        with pytest.raises(IntegrityError):
            await db.execute(text(bad))
        await db.rollback()
    user_id = await db.scalar(
        text("INSERT INTO users (login, password_hash) VALUES ('synt-admin', 'x') RETURNING id")
    )
    await db.execute(
        text("INSERT INTO branding (contour, mode, updated_by) VALUES ('mc', 'hidden', :u)"),
        {"u": user_id},
    )
    await db.execute(text("DELETE FROM users WHERE id = :u"), {"u": user_id})
    await db.commit()
    assert await db.scalar(text("SELECT updated_by FROM branding")) is None  # SET NULL
    await db.commit()


def _diff(conn: Any) -> list[Any]:
    ctx = MigrationContext.configure(conn)
    return [
        d
        for d in compare_metadata(ctx, Base.metadata)
        if "branding" in repr(d) or "ck_change_log_entity" in repr(d)
    ]


async def test_model_matches_migration(engine: AsyncEngine, db: AsyncSession) -> None:
    async with engine.connect() as conn:
        assert await conn.run_sync(_diff) == []
