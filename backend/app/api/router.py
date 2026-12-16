from fastapi import APIRouter

from app.api import (
    admin_data,
    audit,
    auth,
    branding,
    contours,
    dictionaries,
    documents,
    health,
    home,
    imports,
    it_systems,
    jobs,
    legal,
    maturity,
    orgchart,
    process_model,
    processes,
    requests,
    risk,
    settings,
    structure,
    ui_preferences,
    users,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(contours.router)
api_router.include_router(home.router)
api_router.include_router(imports.router)
api_router.include_router(structure.router)
api_router.include_router(dictionaries.router)
api_router.include_router(audit.router)
api_router.include_router(requests.router)
api_router.include_router(orgchart.router)
api_router.include_router(documents.router)
api_router.include_router(processes.router)
api_router.include_router(process_model.router)
api_router.include_router(maturity.router)
api_router.include_router(it_systems.router)
api_router.include_router(legal.router)
api_router.include_router(jobs.router)
api_router.include_router(risk.router)
api_router.include_router(ui_preferences.router)
api_router.include_router(branding.router)
api_router.include_router(users.router)
api_router.include_router(settings.admin_router)
api_router.include_router(admin_data.router)  # очистка данных — только при флаге сервера
api_router.include_router(settings.public_router)  # без авторизации: страница входа
api_router.include_router(settings.image_router)  # без авторизации: страница входа
