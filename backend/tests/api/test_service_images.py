"""Изображения настроек (спринт 47): фото и логотип страницы входа, логотипы контуров у
администратора сервиса. Изображения синтетические, генерируются в памяти."""

import io
import re
from collections.abc import AsyncIterator, Awaitable, Callable

import httpx
import pytest_asyncio
from PIL import Image
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.db.models import ChangeLog, ServiceImage
from app.db.session import get_session
from app.main import create_app
from tests.api.conftest import PASSWORD
from tests.api.test_branding import gif, png

API = "/api/v1"
ADMIN = f"{API}/admin/settings"
PUBLIC_IMG = f"{API}/public/images"
MB = 1024 * 1024

Factory = Callable[[str], Awaitable[httpx.AsyncClient]]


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
            r = await c.post(f"{API}/auth/login", json={"login": login, "password": PASSWORD})
            assert r.status_code == 200
        return c

    yield factory
    for c in opened:
        await c.aclose()


def jpeg(size: tuple[int, int], orientation: int | None = None, pad: int = 0) -> bytes:
    img = Image.new("RGB", size, (30, 120, 200))
    exif = Image.Exif()
    exif[0x010E] = "synt-desc"
    if orientation:
        exif[0x0112] = orientation
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif.tobytes())
    return buf.getvalue() + b"\x00" * pad


def noise_png(size: tuple[int, int]) -> bytes:
    img = Image.effect_noise(size, 80).convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


async def put_image(c: httpx.AsyncClient, slot: str, data: bytes) -> httpx.Response:
    return await c.post(
        f"{ADMIN}/images/{slot}", files={"file": ("f.bin", data, "application/octet-stream")}
    )


async def test_photo_reencoded(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    r = await put_image(admin, "login_photo_1", jpeg((4000, 3000), orientation=6))
    assert r.status_code == 200
    row = await db.get(ServiceImage, "login_photo_1")
    await db.commit()
    assert row is not None and row.media_type == "image/jpeg"
    assert row.width == 1280 and row.height in (1706, 1707)  # повёрнут: портрет, не шире 1280
    assert b"Exif" not in row.image and b"synt-" not in row.image
    with Image.open(io.BytesIO(row.image)) as out:
        assert out.format == "JPEG" and out.mode == "RGB" and not out.getexif()

    anon = await login_as("anonymous")
    img = await anon.get(f"{PUBLIC_IMG}/login_photo_1")
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg"
    etag = img.headers["etag"]
    versions = (await anon.get(f"{API}/public/settings")).json()["images"]
    assert etag == f'"{versions["login_photo_1"]}"'
    again = await anon.get(f"{PUBLIC_IMG}/login_photo_1", headers={"If-None-Match": etag})
    assert again.status_code == 304 and again.content == b""


async def test_phone_photo_12mp(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    r = await put_image(admin, "login_photo_3", jpeg((4032, 3024), orientation=6))
    assert r.status_code == 200
    row = await db.get(ServiceImage, "login_photo_3")
    await db.commit()
    assert row is not None and row.width <= 1280 and row.height <= 2400
    assert (row.width, row.height) == (1280, 1707) or (row.width, row.height) == (1280, 1706)
    assert len(row.image) <= 3 * MB and b"Exif" not in row.image
    with Image.open(io.BytesIO(row.image)) as out:
        assert out.height > out.width and not out.getexif()  # повёрнут в портрет


async def test_photo_transparency_on_white(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    img = Image.new("RGBA", (40, 40), (0, 0, 0, 0))  # полностью прозрачное
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    assert (await put_image(admin, "login_photo_2", buf.getvalue())).status_code == 200
    row = await db.get(ServiceImage, "login_photo_2")
    await db.commit()
    assert row is not None
    with Image.open(io.BytesIO(row.image)) as out:
        assert min(out.getpixel((20, 20))) >= 250  # белый, не чёрный


async def test_304_does_not_read_image_bytes(login_as: Factory, engine: AsyncEngine) -> None:
    admin = await login_as("admin")
    assert (await put_image(admin, "login_photo_1", jpeg((300, 200)))).status_code == 200
    anon = await login_as("anonymous")
    etag = (await anon.get(f"{PUBLIC_IMG}/login_photo_1")).headers["etag"]

    statements: list[str] = []

    def record(conn: object, cursor: object, statement: str, *args: object) -> None:
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record)
    try:
        r = await anon.get(f"{PUBLIC_IMG}/login_photo_1", headers={"If-None-Match": etag})
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", record)
    assert r.status_code == 304 and r.headers["etag"] == etag
    assert r.headers["cache-control"] == "no-cache"
    selects = [q for q in statements if "service_images" in q]
    assert selects and not any(re.search(r"service_images\.image\b", q) for q in selects)


async def test_small_photo_not_enlarged(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    assert (await put_image(admin, "login_photo_2", jpeg((300, 200)))).status_code == 200
    row = await db.get(ServiceImage, "login_photo_2")
    await db.commit()
    assert row is not None and (row.width, row.height) == (300, 200)


async def test_logo_slot_png(login_as: Factory) -> None:
    admin = await login_as("admin")
    assert (await put_image(admin, "login_logo", png((40, 20)))).status_code == 200
    anon = await login_as("anonymous")
    img = await anon.get(f"{PUBLIC_IMG}/login_logo")
    assert img.status_code == 200 and img.headers["content-type"] == "image/png"
    with Image.open(io.BytesIO(img.content)) as out:
        assert out.mode == "RGBA" and out.getpixel((0, 0)) == (10, 120, 200, 128)


async def test_limits(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    cases = [
        ("login_photo_1", noise_png((1400, 1400)) + b"\x00" * (10 * MB)),  # > 10 МБ
        ("login_logo", png() + b"\x00" * MB),  # > 1 МБ
        ("login_logo", gif()),
        ("login_logo", png((4001, 10), mode="L")),  # логотип: не больше 4000 px
        ("login_photo_1", png((8193, 10), mode="L")),  # фото: не больше 8192 px
        ("login_photo_1", png((8000, 6300), mode="L")),  # > 50 млн пикселей
        ("login_photo_1", b"\x89PNG\r\n\x1a\n" + b"\x00" * 64 + b"x"),  # битый
        ("login_photo_1", b""),
    ]
    for slot, data in cases:
        r = await put_image(admin, slot, data)
        assert r.status_code == 422, (slot, len(data))
        assert r.json()["status"] == 422
    big = await put_image(admin, "login_photo_1", b"\x00" * (10 * MB + 5))
    assert big.json()["detail"] == "Размер файла превышает 10 МБ"
    side = await put_image(admin, "login_photo_1", png((8193, 10), mode="L"))
    assert "8192" in side.json()["detail"]
    pixels = await put_image(admin, "login_photo_1", png((8000, 6300), mode="L"))
    assert "50 млн" in pixels.json()["detail"]
    logo = await put_image(admin, "login_logo", png() + b"\x00" * MB)
    assert logo.json()["detail"] == "Размер файла превышает 1 МБ"
    assert await db.scalar(select(ServiceImage)) is None
    await db.commit()


async def test_unknown_slot(login_as: Factory) -> None:
    admin = await login_as("admin")
    assert (await put_image(admin, "other", png())).status_code == 404
    assert (await admin.delete(f"{ADMIN}/images/other")).status_code == 404
    anon = await login_as("anonymous")
    assert (await anon.get(f"{PUBLIC_IMG}/other")).status_code == 404
    assert (await anon.get(f"{PUBLIC_IMG}/login_photo_3")).status_code == 404  # пустой слот


async def test_delete_image(login_as: Factory, db: AsyncSession) -> None:
    admin = await login_as("admin")
    r = await put_image(admin, "login_photo_1", jpeg((100, 100)))
    assert r.json()["images"]["login_photo_1"] > 0
    r = await admin.delete(f"{ADMIN}/images/login_photo_1")
    assert r.status_code == 200 and r.json()["images"]["login_photo_1"] == 0
    anon = await login_as("anonymous")
    assert (await anon.get(f"{PUBLIC_IMG}/login_photo_1")).status_code == 404
    assert (await admin.delete(f"{ADMIN}/images/login_photo_1")).status_code == 200  # повтор

    rows = (
        await db.execute(
            select(
                ChangeLog.entity,
                ChangeLog.entity_key,
                ChangeLog.field,
                ChangeLog.old_value,
                ChangeLog.new_value,
            )
            .where(ChangeLog.entity == "service", ChangeLog.field == "image")
            .order_by(ChangeLog.id)
        )
    ).all()
    await db.commit()
    assert [tuple(x) for x in rows] == [("service", "image:login_photo_1", "image", None, None)] * 2


async def test_contour_logo_admin_only(login_as: Factory) -> None:
    admin = await login_as("admin")
    r = await admin.post(f"{ADMIN}/contours/mc/logo", files={"file": ("l.png", png(), "image/png")})
    assert r.status_code == 200
    logos = {c["code"]: c["logo"] for c in r.json()["contours"]}
    assert logos["mc"]["mode"] == "custom" and logos["developer"]["mode"] == "default"
    mc_viewer = await login_as("mc_viewer")
    assert (await mc_viewer.get(f"{API}/branding/mc/logo.png")).status_code == 200

    calc = await login_as("calc_user")
    assert (await calc.post(f"{API}/branding/logo")).status_code in (404, 405)
    assert (await calc.put(f"{API}/branding", json={"mode": "hidden"})).status_code in (404, 405)
    r = await calc.post(f"{ADMIN}/contours/mc/logo", files={"file": ("l.png", png(), "image/png")})
    assert r.status_code == 403

    r = await admin.put(f"{ADMIN}/contours/mc/logo-mode", json={"mode": "hidden"})
    assert r.status_code == 200
    assert {c["code"]: c["logo"]["mode"] for c in r.json()["contours"]}["mc"] == "hidden"


async def test_public_old_routes_removed(login_as: Factory) -> None:
    anon = await login_as("anonymous")
    assert (await anon.get(f"{API}/public/login-branding")).status_code == 404
    assert (await anon.get(f"{API}/public/login-logo.png")).status_code == 404


async def test_public_no_auth_data(login_as: Factory) -> None:
    admin = await login_as("admin")
    assert (await put_image(admin, "login_logo", png())).status_code == 200
    anon = await login_as("anonymous")
    r = await anon.get(f"{PUBLIC_IMG}/login_logo")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "set-cookie" not in r.headers
