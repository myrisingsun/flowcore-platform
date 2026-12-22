"""Безопасное чтение загружаемых .xlsx: лимит размера, без макросов, только read_only;
защита от zip-бомб (сумма распакованных размеров и коэффициент сжатия записей), лимит
строк и ширины листа при разборе."""

import io
import zipfile
from collections.abc import Callable, Iterator
from typing import Any

from defusedxml import ElementTree
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from app.core.errors import AppError

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
_EMPTY_STREAK_LIMIT = 100  # read_only отдаёт «пустой хвост» листа до 1 048 576 строк
# zip-бомба: zipfile не отдаёт больше объявленного file_size, поэтому лимиты по ZipInfo
# ограничивают и фактическую распаковку
MAX_UNPACKED_BYTES = 200 * 1024 * 1024
MAX_COMPRESSION_RATIO = 100
_RATIO_FLOOR = 1024 * 1024  # коэффициент проверяется у записей больше 1 МБ (мелкие безопасны)
MAX_SHEET_ROWS = 25_000  # строк листа при разборе (до 20 000 мероприятий + шапка, NFR)
# столбцов листа при разборе: ячейка в XFD (или такой <dimension>) иначе дала бы строки
# по 16 384 значения на каждую строку листа
MAX_SHEET_COLS = 128
HELP_SHEET = "Как заполнять"  # описание столбцов в шаблонах (template_help): данных в нём нет
BOMB = "Файл повреждён или слишком велик"
_CUSTOM_PROPS = "docProps/custom.xml"
_CUSTOM_PROPS_MAX = 64 * 1024
_NS_CUSTOM = "{http://schemas.openxmlformats.org/officeDocument/2006/custom-properties}"


class XlsxError(AppError):
    def __init__(self, detail: str, status: int = 422) -> None:
        super().__init__(status, detail)


def check_upload(file_name: str, data: bytes) -> None:
    if not file_name.lower().endswith(".xlsx"):
        raise XlsxError("Допускаются только файлы .xlsx", 400)
    if len(data) > MAX_UPLOAD_BYTES:
        raise XlsxError("Размер файла превышает 10 МБ", 413)
    _check_archive(data)


def _check_archive(data: bytes) -> None:
    """Архив .xlsx: без макросов, не zip-бомба. Вызывается и перед каждым load_workbook."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
    except zipfile.BadZipFile:
        raise XlsxError("Файл повреждён или не является .xlsx", 400) from None
    if any("vbaproject" in i.filename.lower() for i in infos):
        raise XlsxError("Файлы с макросами не принимаются", 400)
    if sum(i.file_size for i in infos) > MAX_UNPACKED_BYTES or any(
        i.file_size > _RATIO_FLOOR and i.file_size > MAX_COMPRESSION_RATIO * i.compress_size
        for i in infos
    ):
        raise XlsxError(BOMB)


def custom_properties(data: bytes) -> dict[str, str]:
    """Пользовательские свойства книги (docProps/custom.xml) без загрузки книги: только
    zipfile с лимитом размера записи и defusedxml. Нет свойств — пустой словарь."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            try:
                info = z.getinfo(_CUSTOM_PROPS)
            except KeyError:
                return {}
            if info.file_size > _CUSTOM_PROPS_MAX:
                raise XlsxError(BOMB)
            raw = z.read(info)
        root = ElementTree.fromstring(raw)
    except XlsxError:
        raise
    except Exception:  # повреждённый архив или XML; текст исключения не пишем
        raise XlsxError("Не удалось прочитать файл .xlsx", 400) from None
    out: dict[str, str] = {}
    for prop in root.findall(f"{_NS_CUSTOM}property"):
        name = prop.get("name")
        if name and len(prop):
            out[name] = (prop[0].text or "").strip()
    return out


def _load(data: bytes) -> Any:
    _check_archive(data)
    try:
        return load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except (InvalidFileException, zipfile.BadZipFile, KeyError, ValueError, OSError):
        raise XlsxError("Не удалось прочитать файл .xlsx", 400) from None


def _rows(ws: Any) -> Iterator[tuple[int, tuple[Any, ...]]]:
    """(номер строки листа, значения первых MAX_SHEET_COLS столбцов) непустых строк. Больше
    MAX_SHEET_ROWS строк — 422."""
    streak = 0
    rows = ws.iter_rows(max_col=MAX_SHEET_COLS, values_only=True)
    for row_no, row in enumerate(rows, start=1):
        if row_no > MAX_SHEET_ROWS:
            raise XlsxError(f"На листе больше {MAX_SHEET_ROWS} строк — файл слишком велик")
        if all(c is None or str(c).strip() == "" for c in row):
            streak += 1
            if streak >= _EMPTY_STREAK_LIMIT:
                break
            continue
        streak = 0
        yield row_no, row


def open_sheet_rows_numbered(data: bytes, sheet: str) -> Iterator[tuple[int, tuple[Any, ...]]]:
    """(номер строки листа Excel, значения) непустых строк листа. Ошибки чтения — без текста
    исходных исключений."""
    wb = _load(data)
    try:
        if sheet not in wb.sheetnames:
            raise XlsxError(f"В файле нет листа «{sheet}»")
        yield from _rows(wb[sheet])
    finally:
        wb.close()


def open_sheet_rows(data: bytes, sheet: str) -> Iterator[tuple[Any, ...]]:
    """Строки листа (значения). Ошибки чтения — без текста исходных исключений."""
    for _, row in open_sheet_rows_numbered(data, sheet):
        yield row


def find_sheet_rows(
    data: bytes,
    prefer: str,
    is_header: Callable[[tuple[Any, ...]], bool],
    probe: int = 10,
    only: bool = False,
) -> list[tuple[int, tuple[Any, ...]]] | None:
    """(номер строки, значения) непустых строк листа, начиная с шапки. Шапка ищется
    в первых `probe` строках: сначала на листе `prefer`, затем на остальных по порядку
    (only — только на листе `prefer`), кроме HELP_SHEET. Нет такого листа — None."""
    wb = _load(data)
    try:
        names = sorted((n for n in wb.sheetnames if n != HELP_SHEET), key=lambda n: n != prefer)
        for name in [n for n in names if n == prefer] if only else names:
            ws = wb[name]
            ws.reset_dimensions()  # сохранённый <dimension> бывает меньше реальных данных
            rows = _rows(ws)
            for row_no, row in rows:
                if row_no > probe:
                    break
                if is_header(row):
                    return [(row_no, row), *rows]
        return None
    finally:
        wb.close()


def first_row_number(data: bytes, sheet: str) -> int | None:
    """Номер первой непустой строки листа с таким названием (пустой лист — 1); листа нет —
    None."""
    wb = _load(data)
    try:
        if sheet not in wb.sheetnames:
            return None
        ws = wb[sheet]
        ws.reset_dimensions()
        return next((row_no for row_no, _ in _rows(ws)), 1)
    finally:
        wb.close()


def open_sheets(data: bytes) -> list[tuple[str, list[tuple[int, tuple[Any, ...]]]]]:
    """Все листы книги, кроме HELP_SHEET, по порядку: (название, непустые строки с номерами).
    Для книг с фиксированной структурой листов (матрица рисков v3: листы 0–10)."""
    wb = _load(data)
    try:
        out = []
        for ws in wb.worksheets:
            if ws.title == HELP_SHEET:
                continue
            ws.reset_dimensions()  # сохранённый <dimension> бывает меньше реальных данных
            out.append((ws.title, list(_rows(ws))))
        return out
    finally:
        wb.close()
