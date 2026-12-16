"""Демо-заявки Застройщика: три объекта и по одному расчёту на каждый."""

import json
from datetime import date
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.db.models import User
from app.services import calc, requests

REQUESTS_FILE = Path(__file__).parent / "data" / "requests.json"


async def fill_requests(session: AsyncSession, user: User) -> list[int]:
    """Создаёт заявки из `data/requests.json` и считает каждую по загруженной оргструктуре."""
    ids: list[int] = []
    for item in json.loads(REQUESTS_FILE.read_text(encoding="utf-8")):
        data = {**item, "request_date": date.fromisoformat(item["request_date"])}
        req = await requests.create_request(session, user, DEVELOPER, data)
        await calc.calculate_request(session, user, DEVELOPER, req.id)
        ids.append(req.id)
    return ids
