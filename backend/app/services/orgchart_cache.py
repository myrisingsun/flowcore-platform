"""Кэш ответа органиграммы: в памяти процесса, LRU. Отдельным модулем, чтобы импорт
оргструктуры мог его сбрасывать без циклических зависимостей.

Ключ включает контур (ADR-08), with_names и with_contacts: контуры и варианты с ФИО,
с контактами и без не смешиваются."""

from collections import OrderedDict
from typing import Any

CACHE_SIZE = 32

# (contour, import_id, department, overlay_version_id, with_names, with_contacts) -> ответ
CacheKey = tuple[str, int, str | None, int | None, bool, bool]
_cache: OrderedDict[CacheKey, dict[str, Any]] = OrderedDict()


def invalidate_cache(contour: str | None = None) -> None:
    """Сброс записей контура (импорт в контур); без контура — весь кэш."""
    if contour is None:
        _cache.clear()
        return
    for key in [k for k in _cache if k[0] == contour]:
        del _cache[key]


def cache_get(key: CacheKey) -> dict[str, Any] | None:
    value = _cache.get(key)
    if value is not None:
        _cache.move_to_end(key)
    return value


def cache_put(key: CacheKey, value: dict[str, Any]) -> None:
    _cache[key] = value
    _cache.move_to_end(key)
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)
