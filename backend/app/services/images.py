"""Проверка и перекодирование загружаемых изображений (спринты 31 и 47).

Только PNG и JPEG: логотипы — не больше 4000×4000 px, фото — до 8192 px по стороне и 50 млн
пикселей (большие JPEG декодируются уменьшенными); файл декодируется Pillow и перекодируется без
метаданных (EXIF, ICC, текстовые блоки) — полиглоты и SVG не проходят. Функции синхронные
(CPU), вызываются через asyncio.to_thread.
"""

import io

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.errors import AppError

MAX_SIDE = 4000
PHOTO_MAX_SIDE = 8192
PHOTO_MAX_PIXELS = 50_000_000
OPEN_FORMATS = ["PNG", "JPEG"]  # другие декодеры Pillow не вызываются
FORMATS = {"PNG", "JPEG", "MPO"}  # MPO — JPEG с камеры (несколько кадров)
BAD_FILE = "Нужен файл PNG или JPEG"


def _decode(
    data: bytes,
    max_bytes: int,
    limit_text: str,
    max_side: int = MAX_SIDE,
    max_pixels: int | None = None,
    draft_size: tuple[int, int] | None = None,
) -> Image.Image:
    """Проверки и декодирование: размеры смотрятся по заголовку до пикселей (защита от «бомб»).
    draft_size — для JPEG декодировать сразу в уменьшенном масштабе (не меньше этого размера).
    Возвращает изображение с учтённым EXIF-поворотом."""
    if len(data) > max_bytes:
        raise AppError(422, f"Размер файла превышает {limit_text}")
    if not data:
        raise AppError(422, BAD_FILE)
    try:
        with Image.open(io.BytesIO(data), formats=OPEN_FORMATS) as src:
            if src.format not in FORMATS:
                raise AppError(422, BAD_FILE)
            width, height = src.size
            if width > max_side or height > max_side:
                raise AppError(422, f"Изображение больше {max_side}×{max_side} px")
            if max_pixels is not None and width * height > max_pixels:
                raise AppError(422, f"Изображение больше {max_pixels // 1_000_000} млн пикселей")
            if draft_size is not None:
                src.draft("RGB", draft_size)
            src.load()
            return ImageOps.exif_transpose(src)  # поворот до удаления EXIF
    except AppError:
        raise
    except (
        UnidentifiedImageError,
        Image.DecompressionBombError,
        OSError,
        SyntaxError,
        ValueError,
    ):
        raise AppError(422, "Файл не является корректным изображением PNG или JPEG") from None


def _encode(img: Image.Image, **options: object) -> tuple[bytes, int, int]:
    img.info.clear()  # без EXIF, ICC и текстовых блоков
    buf = io.BytesIO()
    img.save(buf, **options)  # type: ignore[arg-type]
    return buf.getvalue(), img.width, img.height


def reencode_png(data: bytes, max_bytes: int) -> tuple[bytes, int, int]:
    """Логотип: PNG (с альфой, если она была)."""
    img = _decode(data, max_bytes, f"{max_bytes // (1024 * 1024)} МБ")
    alpha = img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info
    return _encode(img.convert("RGBA" if alpha else "RGB"), format="PNG", optimize=True)


def reencode_jpeg(
    data: bytes,
    max_bytes: int,
    max_w: int = 1280,
    max_h: int = 2400,
    max_out_bytes: int | None = None,
) -> tuple[bytes, int, int]:
    """Фото: вход до 8192 px по стороне и 50 млн пикселей, уменьшение до max_w×max_h (только
    вниз), прозрачность — на белый фон, RGB, JPEG качества 85; результат не больше max_out_bytes."""
    side = min(max_w, max_h)  # JPEG декодируется не мельче, чем нужно и после поворота
    img = _decode(
        data,
        max_bytes,
        f"{max_bytes // (1024 * 1024)} МБ",
        max_side=PHOTO_MAX_SIDE,
        max_pixels=PHOTO_MAX_PIXELS,
        draft_size=(side, side),
    )
    img.thumbnail((max_w, max_h))
    if img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info:
        rgba = img.convert("RGBA")
        base = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        img = Image.alpha_composite(base, rgba)
    blob, width, height = _encode(img.convert("RGB"), format="JPEG", quality=85, optimize=True)
    if max_out_bytes is not None and len(blob) > max_out_bytes:
        raise AppError(422, f"Фото после сжатия больше {max_out_bytes // (1024 * 1024)} МБ")
    return blob, width, height
