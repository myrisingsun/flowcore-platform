"""Сборка xlsx для демо-загрузок."""

import io
from typing import Any

from openpyxl import Workbook


def book_bytes(sheets: dict[str, list[list[Any]]]) -> bytes:
    """Книга: лист -> строки (первая — шапка)."""
    wb = Workbook(write_only=True)
    for title, rows in sheets.items():
        ws = wb.create_sheet(title)
        for row in rows:
            ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
