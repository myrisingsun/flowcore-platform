"""Тепловая карта PDF: автор документа — название организации контура (спринт 47)."""

import re
from datetime import datetime

from app.services.risk_package import heatmap_pdf
from tests.support.public_scan import deny_or_skip

DATA = {
    "version_number": 1,
    "total": 1,
    "outside": 0,
    "probabilities": [{"code": "A"}],
    "levels": [{"level": 1, "name": "Синт-уровень"}],
    "cells": [{"code": "A1", "zone_code": None, "count": 1}],
    "zones": [{"code": "z", "name": "Синт-зона"}],
}


def author_of(pdf: bytes) -> str:
    raw = re.search(rb"/Author\s*(\((?:[^()\\]|\\.)*\)|<[0-9A-Fa-f]+>)", pdf)
    assert raw, "в PDF нет автора"
    value = raw[1]
    if value.startswith(b"<"):
        return bytes.fromhex(value[1:-1].decode()).decode("utf-16")
    return value[1:-1].decode("latin-1")


def test_heatmap_pdf_author() -> None:
    pdf = heatmap_pdf(DATA, "Синт-заголовок", datetime(2026, 1, 1), "ООО Синт-Пример")
    assert author_of(pdf) == "ООО Синт-Пример"
    assert not deny_or_skip().search(pdf.decode("cp1251", errors="ignore"))
