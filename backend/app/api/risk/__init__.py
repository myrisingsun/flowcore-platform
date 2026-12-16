"""Модуль «Управление рисками» (ADR-09): маршруты /api/v1/risk/*, оба контура
(ADR-39), данные — по контуру."""

from fastapi import APIRouter, Depends

from app.api.risk import (
    actions,
    analytics,
    committee,
    dictionaries,
    exports,
    imports,
    linking,
    methodology,
    notifications,
    references,
    registers,
    risks,
)
from app.api.risk.deps import risk_module

router = APIRouter(prefix="/risk", tags=["risk"], dependencies=[Depends(risk_module)])
router.include_router(imports.router)
router.include_router(methodology.router)
router.include_router(dictionaries.router)
router.include_router(risks.router)
router.include_router(committee.router)
router.include_router(registers.router)
router.include_router(exports.router)
router.include_router(linking.router)
router.include_router(references.router)
router.include_router(actions.router)
router.include_router(notifications.router)
router.include_router(analytics.router)
