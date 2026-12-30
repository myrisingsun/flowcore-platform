"""Матрица «роль × эндпоинт × контур» по ARCHITECTURE §7 и ADR-08.

Каждый маршрут app.openapi() обязан быть описан в EXPECT — иначе тест падает
со списком неописанных маршрутов. Записи для маршрутов, которых в приложении
ещё нет, пропускаются.

Роли (ADR-22): admin — администратор сервиса (users.is_admin, все контуры, управление
пользователями), calc_user — «Пользователь» (правка в контуре), viewer — «Гость» (чтение).
Пользователи: viewer/calc_user — роль только в контуре developer, mc_viewer/mc_calc_user —
только в mc, admin — во всех контурах. Контур запроса — заголовок X-Contour (developer, mc)
или его отсутствие (первый доступный контур пользователя). Маршруты вне контура (GLOBAL)
проверяются на аутентификацию, а управление пользователями — на флаг администратора сервиса.
"""

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.config import get_settings
from app.core.security import COOKIE_NAME, create_access_token, hash_password
from app.db.models import User, UserContourRole
from app.db.session import get_session
from app.main import create_app
from tests.api.conftest import PASSWORD

API = "/api/v1"
# пользователь -> {контур: роль}
PRINCIPALS: dict[str, dict[str, str]] = {
    "anonymous": {},
    "viewer": {"developer": "viewer"},
    "calc_user": {"developer": "calc_user"},
    "admin": {"developer": "admin", "mc": "admin"},  # администратор сервиса (is_admin)
    "mc_viewer": {"mc": "viewer"},
    "mc_calc_user": {"mc": "calc_user"},
}
HEADERS: list[str | None] = [None, "developer", "mc"]
# роли в обоих контурах, разные: роль проверяется в контуре запроса (без заголовка —
# developer, первый по порядку); проверяются маршруты модуля рисков (спринт 22)
MIXED: dict[str, dict[str, str]] = {
    "dev_calc_mc_viewer": {"developer": "calc_user", "mc": "viewer"},
    "dev_viewer_mc_calc": {"developer": "viewer", "mc": "calc_user"},
}

# Уровни доступа: кто допущен.
PUBLIC = {"anonymous", "viewer", "calc_user", "admin"}
READ = {"viewer", "calc_user", "admin"}
WRITE = {"calc_user", "admin"}  # правка данных контура (ADR-22)
EDIT = WRITE
SERVICE_ADMIN = {"admin"}  # управление пользователями: только администратор сервиса

# (метод, путь по openapi) -> допущенные роли. Для PUBLIC-логина см. LOGIN.
EXPECT: dict[tuple[str, str], set[str]] = {
    ("GET", "/health"): PUBLIC,
    ("GET", "/ready"): PUBLIC,
    (
        "GET",
        f"{API}/health",
    ): PUBLIC,
    ("GET", f"{API}/ready"): PUBLIC,
    ("POST", f"{API}/auth/login"): PUBLIC,
    ("POST", f"{API}/auth/logout"): PUBLIC,
    ("GET", f"{API}/auth/me"): READ,
    ("POST", f"{API}/auth/password"): READ,  # смена своего пароля (спринт 32)
    # управление пользователями (спринт 32, ADR-22): только администратор сервиса
    ("GET", f"{API}/admin/users"): SERVICE_ADMIN,
    ("POST", f"{API}/admin/users"): SERVICE_ADMIN,
    ("PATCH", f"{API}/admin/users/{{user_id}}"): SERVICE_ADMIN,
    ("DELETE", f"{API}/admin/users/{{user_id}}"): SERVICE_ADMIN,
    ("POST", f"{API}/admin/users/{{user_id}}/password"): SERVICE_ADMIN,
    ("GET", f"{API}/contours"): READ,
    ("GET", f"{API}/home/summary"): READ,
    ("GET", f"{API}/home/readiness"): READ,  # счётчики и даты шагов (спринт 54)
    # настройки интерфейса текущего пользователя (спринт 25): вне контура, любая роль
    ("GET", f"{API}/me/ui-preferences"): READ,
    ("GET", f"{API}/me/ui-preferences/{{key}}"): READ,
    ("PUT", f"{API}/me/ui-preferences/{{key}}"): READ,
    ("DELETE", f"{API}/me/ui-preferences/{{key}}"): READ,
    # логотип контура (спринт 31, ADR-21); экран входа — без авторизации, только developer
    ("GET", f"{API}/admin/settings"): SERVICE_ADMIN,
    ("PUT", f"{API}/admin/settings"): SERVICE_ADMIN,
    ("PUT", f"{API}/admin/settings/contours/{{code}}"): SERVICE_ADMIN,
    ("GET", f"{API}/public/settings"): PUBLIC,
    ("GET", f"{API}/branding"): READ,
    ("GET", f"{API}/branding/{{contour}}/logo.png"): READ,
    ("POST", f"{API}/admin/settings/images/{{slot}}"): SERVICE_ADMIN,
    ("DELETE", f"{API}/admin/settings/images/{{slot}}"): SERVICE_ADMIN,
    ("POST", f"{API}/admin/settings/contours/{{code}}/logo"): SERVICE_ADMIN,
    ("PUT", f"{API}/admin/settings/contours/{{code}}/logo-mode"): SERVICE_ADMIN,
    ("GET", f"{API}/public/images/{{slot}}"): PUBLIC,
    # данные сервиса (спринт 49, ADR-38): очистка — ещё и флаг сервера (SERVER_FLAG)
    ("GET", f"{API}/admin/data"): SERVICE_ADMIN,
    ("POST", f"{API}/admin/data/reset"): SERVICE_ADMIN,
    ("POST", f"{API}/imports/org"): EDIT,
    ("GET", f"{API}/imports/org/template.xlsx"): EDIT,  # шаблон с ПДн (ADR-20)
    ("GET", f"{API}/imports/org"): READ,
    ("GET", f"{API}/imports/org/{{import_id}}/report"): READ,
    ("POST", f"{API}/imports/fm"): EDIT,
    ("GET", f"{API}/imports/fm/template.xlsx"): EDIT,  # спринт 54
    ("POST", f"{API}/imports/processes"): EDIT,
    ("GET", f"{API}/imports/processes"): READ,
    ("GET", f"{API}/processes"): READ,
    ("GET", f"{API}/processes/tree"): READ,
    ("GET", f"{API}/processes/owners"): READ,  # владельцы процессов (спринт 48)
    ("GET", f"{API}/processes/{{number}}"): READ,
    ("GET", f"{API}/processes/{{number}}/positions"): READ,
    # ручные правки процесса (спринт 26, ADR-14): правка — admin и calc_user, история — любая роль
    ("PATCH", f"{API}/processes/{{number}}"): EDIT,
    ("GET", f"{API}/processes/{{number}}/history"): READ,
    # редактор карты процессов (спринт 33, ADR-23): создание и удаление ветки — EDIT;
    # следующий номер, состав ветки и выгрузка Excel (как PDF карты, ADR-12) — любая роль
    ("POST", f"{API}/processes"): EDIT,
    ("GET", f"{API}/processes/next-number"): READ,
    ("GET", f"{API}/processes/export/xlsx"): READ,
    ("GET", f"{API}/processes/{{number}}/impact"): READ,
    ("DELETE", f"{API}/processes/{{number}}"): EDIT,
    # ссылки на документы и схемы процесса (спринт 27): чтение — любая роль, правка — EDIT
    ("GET", f"{API}/processes/{{number}}/links"): READ,
    ("POST", f"{API}/processes/{{number}}/links"): EDIT,
    ("DELETE", f"{API}/processes/{{number}}/links/{{link_id}}"): EDIT,
    # схема процесса — файл BPMN или PDF (спринт 53): чтение — любая роль, правка — EDIT
    ("GET", f"{API}/processes/{{number}}/diagram"): READ,
    ("GET", f"{API}/processes/{{number}}/diagram/file"): READ,
    ("POST", f"{API}/processes/{{number}}/diagram"): EDIT,
    ("DELETE", f"{API}/processes/{{number}}/diagram"): EDIT,
    # связи процессов — входы и выходы (спринт 35, ADR-25): чтение — любая роль, правка — EDIT
    ("GET", f"{API}/process-model"): READ,
    ("GET", f"{API}/process-model/structure"): READ,  # дерево структуры с ФИО (спринт 60)
    ("GET", f"{API}/process-model/raci.xlsx"): READ,  # матрица RACI с ФИО (спринт 61)
    ("POST", f"{API}/process-model/flows"): EDIT,
    ("PATCH", f"{API}/process-model/flows/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/flows/{{id}}"): EDIT,
    ("POST", f"{API}/process-model/outputs"): EDIT,
    ("PATCH", f"{API}/process-model/outputs/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/outputs/{{id}}"): EDIT,
    ("PUT", f"{API}/process-model/links/{{source}}/{{target}}"): EDIT,
    ("DELETE", f"{API}/process-model/links/{{source}}/{{target}}"): EDIT,
    ("PUT", f"{API}/process-model/processes/{{number}}/distribution"): EDIT,
    # справочники «Документы и информация» и «Внешние стороны» (спринт 45, ADR-35): чтение —
    # в GET /process-model, правка, удаление и объединение — EDIT
    ("POST", f"{API}/process-model/artifacts"): EDIT,
    ("PATCH", f"{API}/process-model/artifacts/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/artifacts/{{id}}"): EDIT,
    ("POST", f"{API}/process-model/artifacts/{{id}}/merge"): EDIT,
    ("POST", f"{API}/process-model/parties"): EDIT,
    ("PATCH", f"{API}/process-model/parties/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/parties/{{id}}"): EDIT,
    ("POST", f"{API}/process-model/parties/{{id}}/merge"): EDIT,
    # шаблон и загрузка справочника из Excel (спринт 46): шаблон — любая роль, загрузка — EDIT
    ("GET", f"{API}/process-model/dictionaries/{{kind}}/template.xlsx"): READ,
    ("POST", f"{API}/process-model/dictionaries/{{kind}}/import"): EDIT,
    # контрольные точки (спринт 38, ADR-28): справочник и точки процесса
    # этапы и гейты (спринт 56, ADR-45): чтение — в GET /process-model
    ("POST", f"{API}/process-model/dictionaries/stages"): EDIT,
    ("PUT", f"{API}/process-model/dictionaries/stages/order"): EDIT,
    ("PATCH", f"{API}/process-model/dictionaries/stages/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/dictionaries/stages/{{id}}"): EDIT,
    ("GET", f"{API}/process-model/dictionaries/stages/{{id}}/impact"): READ,
    ("POST", f"{API}/process-model/dictionaries/gates"): EDIT,
    ("PATCH", f"{API}/process-model/dictionaries/gates/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/dictionaries/gates/{{id}}"): EDIT,
    ("PUT", f"{API}/process-model/dictionaries/gates/{{id}}/artifacts"): EDIT,
    # роли процесса из функциональной матрицы (спринт 57, ADR-46); сами роли — PATCH процесса
    ("POST", f"{API}/process-model/roles/fill-from-matrix"): EDIT,
    ("POST", f"{API}/process-model/control-points"): EDIT,
    ("PATCH", f"{API}/process-model/control-points/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/control-points/{{id}}"): EDIT,
    ("PUT", f"{API}/process-model/processes/{{number}}/control-points"): EDIT,
    # условия и сценарии (спринт 39, ADR-29): сводка перед удалением условия — любая роль
    ("POST", f"{API}/process-model/conditions"): EDIT,
    ("PATCH", f"{API}/process-model/conditions/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/conditions/{{id}}"): EDIT,
    ("GET", f"{API}/process-model/conditions/{{id}}/impact"): READ,
    ("POST", f"{API}/process-model/conditions/{{id}}/values"): EDIT,
    ("PATCH", f"{API}/process-model/condition-values/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/condition-values/{{id}}"): EDIT,
    ("PUT", f"{API}/process-model/processes/{{number}}/conditions"): EDIT,
    ("POST", f"{API}/process-model/scenarios"): EDIT,
    ("PATCH", f"{API}/process-model/scenarios/{{id}}"): EDIT,
    ("DELETE", f"{API}/process-model/scenarios/{{id}}"): EDIT,
    ("PUT", f"{API}/processes/{{number}}/maturity"): WRITE,
    ("GET", f"{API}/processes/{{number}}/maturity/history"): READ,
    ("GET", f"{API}/maturity/levels"): READ,
    ("GET", f"{API}/maturity/processes"): READ,
    ("GET", f"{API}/maturity/processes/export/xlsx"): READ,
    ("PUT", f"{API}/processes/{{number}}/it"): WRITE,
    ("GET", f"{API}/processes/{{number}}/it/history"): READ,
    ("GET", f"{API}/maturity/it/levels"): READ,
    ("GET", f"{API}/maturity/it"): READ,
    ("GET", f"{API}/maturity/it/export/xlsx"): READ,
    ("GET", f"{API}/it-systems"): READ,
    ("POST", f"{API}/it-systems"): EDIT,
    ("GET", f"{API}/it-systems/{{system_id}}"): READ,
    ("PATCH", f"{API}/it-systems/{{system_id}}"): EDIT,
    ("DELETE", f"{API}/it-systems/{{system_id}}"): EDIT,
    ("PUT", f"{API}/it-systems/{{system_id}}/functions"): EDIT,
    ("POST", f"{API}/imports/it-systems"): EDIT,
    ("GET", f"{API}/imports/it-systems/template"): READ,
    ("GET", f"{API}/imports/examples/{{kind}}"): READ,  # вымышленные данные (спринт 54)
    ("GET", f"{API}/structure/tree"): READ,
    ("GET", f"{API}/positions"): READ,
    ("PATCH", f"{API}/positions/bulk"): EDIT,
    ("GET", f"{API}/positions/{{key}}"): READ,
    ("PATCH", f"{API}/positions/{{key}}"): EDIT,
    ("GET", f"{API}/drivers"): READ,
    ("GET", f"{API}/drivers/{{code}}"): READ,
    ("PATCH", f"{API}/drivers/{{code}}"): EDIT,
    ("GET", f"{API}/settings"): READ,
    ("GET", f"{API}/settings/{{code}}"): READ,
    ("PATCH", f"{API}/settings/{{code}}"): EDIT,
    ("GET", f"{API}/audit"): READ,
    ("GET", f"{API}/params/schema"): READ,
    ("POST", f"{API}/requests"): WRITE,
    ("POST", f"{API}/requests/parse"): WRITE,
    ("GET", f"{API}/requests/template.docx"): READ,  # форма запроса (спринт 54)
    ("GET", f"{API}/requests"): READ,
    ("GET", f"{API}/requests/stats"): READ,
    ("GET", f"{API}/requests/export/xlsx"): READ,
    ("GET", f"{API}/requests/{{request_id}}"): READ,
    ("PUT", f"{API}/requests/{{request_id}}"): WRITE,
    ("POST", f"{API}/requests/{{request_id}}/copy"): WRITE,
    ("POST", f"{API}/requests/{{request_id}}/calculate"): WRITE,
    ("GET", f"{API}/requests/{{request_id}}/versions"): READ,
    ("GET", f"{API}/versions/{{version_id}}"): READ,
    ("GET", f"{API}/versions/{{version_id}}/results"): READ,
    ("GET", f"{API}/versions/{{version_id}}/export/xlsx"): READ,
    ("GET", f"{API}/compare"): READ,
    ("GET", f"{API}/compare/export/xlsx"): READ,
    ("GET", f"{API}/orgchart"): READ,
    ("GET", f"{API}/orgchart/people"): EDIT,  # поиск сотрудников для полей процесса
    ("GET", f"{API}/orgchart/positions-tree"): EDIT,  # выбор должности роли процесса (S27)
    ("GET", f"{API}/orgchart/subordination"): READ,  # подчинение должности, без ФИО (S30)
    # документы (добавляются параллельно; пока нет в приложении — пропускаются)
    ("GET", f"{API}/versions/{{version_id}}/documents/catalog"): READ,
    ("GET", f"{API}/versions/{{version_id}}/documents.zip"): READ,
    ("GET", f"{API}/versions/{{version_id}}/documents/{{key}}"): READ,
    ("GET", f"{API}/versions/{{version_id}}/documents/order/preview"): READ,
    # файл связки управленческих и юридических должностей (спринт 29): правка — admin
    # и calc_user, чтение — любая роль (ADR-22: «Гость — всё видит», ФИО в ответах нет)
    ("POST", f"{API}/legal/imports"): EDIT,
    ("GET", f"{API}/legal/imports/template.xlsx"): READ,
    ("GET", f"{API}/legal/positions"): READ,
    ("POST", f"{API}/legal/positions"): EDIT,
    ("GET", f"{API}/legal/positions/{{id}}"): READ,
    ("PATCH", f"{API}/legal/positions/{{id}}"): EDIT,
    ("DELETE", f"{API}/legal/positions/{{id}}"): EDIT,
    ("GET", f"{API}/legal/unlinked"): READ,
    ("GET", f"{API}/legal/jd-template"): READ,
    ("GET", f"{API}/legal/jd-template.docx"): READ,
    ("POST", f"{API}/legal/jd-template"): EDIT,
    ("PUT", f"{API}/legal/jd-template/sections"): EDIT,
    ("GET", f"{API}/legal/jd-template/versions"): READ,
    # очередь заданий и уведомления пользователя (спринт 29): создание и отмена — admin
    # и calc_user, чтение и отметка своих уведомлений прочитанными — любая роль (ADR-22)
    ("POST", f"{API}/jobs"): EDIT,
    ("GET", f"{API}/jobs"): READ,
    ("GET", f"{API}/jobs/{{id}}"): READ,
    ("POST", f"{API}/jobs/{{id}}/cancel"): EDIT,
    ("GET", f"{API}/jobs/{{id}}/result"): READ,
    ("GET", f"{API}/notifications"): READ,
    ("POST", f"{API}/notifications/{{notification_id}}/read"): READ,
    ("POST", f"{API}/notifications/read-all"): READ,
    # модуль рисков (ADR-09): только контур mc; чтение (GET) — любая роль контура, изменения —
    # admin и calc_user (ADR-22); ФИО сотрудников модуль не отдаёт (маскирование, логины)
    ("POST", f"{API}/risk/imports/v3"): EDIT,
    ("GET", f"{API}/risk/imports"): READ,
    ("GET", f"{API}/risk/imports/template.xlsx"): EDIT,  # спринт 54
    # методология и справочники модуля рисков (спринт 16): admin и calc_user
    ("GET", f"{API}/risk/methodology/versions"): READ,
    ("GET", f"{API}/risk/methodology/versions/{{version_id}}"): READ,
    ("GET", f"{API}/risk/methodology/versions/{{version_id}}/export.xlsx"): READ,
    ("POST", f"{API}/risk/methodology/drafts"): EDIT,
    ("DELETE", f"{API}/risk/methodology/drafts/{{version_id}}"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/consequence-types"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/consequence-levels"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/criteria"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/fin-thresholds"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/probability"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/zone-map/{{code}}"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/zones"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/grades"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/rules"): EDIT,
    ("PUT", f"{API}/risk/methodology/drafts/{{version_id}}/rating"): EDIT,
    ("GET", f"{API}/risk/methodology/drafts/{{version_id}}/impact"): READ,
    ("POST", f"{API}/risk/methodology/drafts/{{version_id}}/publish"): EDIT,
    ("GET", f"{API}/risk/methodology/diff"): READ,
    ("GET", f"{API}/risk/dictionaries/{{kind}}"): READ,
    ("POST", f"{API}/risk/dictionaries/{{kind}}"): EDIT,
    ("PUT", f"{API}/risk/dictionaries/{{kind}}/{{item_id}}"): EDIT,
    ("DELETE", f"{API}/risk/dictionaries/{{kind}}/{{item_id}}"): EDIT,
    # матрица рисков (спринт 17): admin и calc_user
    ("GET", f"{API}/risk/risks"): READ,
    ("POST", f"{API}/risk/risks"): EDIT,
    ("POST", f"{API}/risk/risks/bulk"): EDIT,
    ("GET", f"{API}/risk/risks/{{code}}"): READ,
    ("PATCH", f"{API}/risk/risks/{{code}}"): EDIT,
    ("DELETE", f"{API}/risk/risks/{{code}}"): EDIT,
    ("POST", f"{API}/risk/risks/{{code}}/assessments"): EDIT,
    ("GET", f"{API}/risk/risks/{{code}}/journal"): READ,
    ("GET", f"{API}/risk/assessment-hints"): READ,
    ("GET", f"{API}/risk/flags"): READ,
    ("GET", f"{API}/risk/legal-entities"): READ,
    ("POST", f"{API}/risk/snapshots"): EDIT,
    ("GET", f"{API}/risk/snapshots"): READ,
    ("GET", f"{API}/risk/snapshots/{{snapshot_id}}"): READ,
    ("GET", f"{API}/risk/committee/meetings"): READ,
    ("POST", f"{API}/risk/committee/meetings"): EDIT,
    ("GET", f"{API}/risk/committee/meetings/{{meeting_id}}"): READ,
    ("PATCH", f"{API}/risk/committee/meetings/{{meeting_id}}"): EDIT,
    ("DELETE", f"{API}/risk/committee/meetings/{{meeting_id}}"): EDIT,
    ("GET", f"{API}/risk/committee/records"): READ,
    ("POST", f"{API}/risk/committee/records"): EDIT,
    ("GET", f"{API}/risk/committee/records/{{code}}"): READ,
    ("PATCH", f"{API}/risk/committee/records/{{code}}"): EDIT,
    ("DELETE", f"{API}/risk/committee/records/{{code}}"): EDIT,
    ("GET", f"{API}/risk/questions"): READ,
    ("PATCH", f"{API}/risk/questions/{{number}}"): EDIT,
    ("GET", f"{API}/risk/checklist"): READ,
    ("PATCH", f"{API}/risk/checklist/{{number}}"): EDIT,
    ("PUT", f"{API}/risk/checklist/{{number}}/risks"): EDIT,
    ("GET", f"{API}/risk/grade-rules"): READ,
    ("PUT", f"{API}/risk/grade-rules/{{rule_no}}/risks"): EDIT,
    # выгрузка «v3+», обратная загрузка, плоские выгрузки, паспорт (спринт 18): admin и calc_user
    ("GET", f"{API}/risk/exports/v3.xlsx"): READ,
    ("POST", f"{API}/risk/exports/reimport"): EDIT,
    ("POST", f"{API}/risk/exports/reimport/{{reimport_id}}/apply"): EDIT,
    ("GET", f"{API}/risk/exports/registry.xlsx"): READ,
    ("GET", f"{API}/risk/exports/actions.xlsx"): READ,
    ("GET", f"{API}/risk/exports/snapshots-compare.xlsx"): READ,
    ("GET", f"{API}/risk/risks/{{code}}/passport.docx"): READ,
    # увязка с процессами, оргструктурой и юрлицами (спринт 19): admin и calc_user
    ("GET", f"{API}/risk/positions"): READ,
    ("GET", f"{API}/risk/positions/{{key}}/risks"): READ,  # риски должности (спринт 27)
    ("GET", f"{API}/risk/assignments"): READ,
    ("POST", f"{API}/risk/assignments"): EDIT,
    ("PATCH", f"{API}/risk/assignments/{{assignment_id}}"): EDIT,
    ("DELETE", f"{API}/risk/assignments/{{assignment_id}}"): EDIT,
    ("GET", f"{API}/risk/linking/report"): READ,
    ("POST", f"{API}/risk/linking/match"): EDIT,
    ("POST", f"{API}/risk/linking/match-legal-entity"): EDIT,
    ("POST", f"{API}/risk/linking/relink"): EDIT,
    ("GET", f"{API}/risk/linking/aliases"): READ,
    ("DELETE", f"{API}/risk/linking/aliases/{{alias_id}}"): EDIT,
    ("PUT", f"{API}/risk/risks/{{code}}/processes"): EDIT,
    ("PUT", f"{API}/risk/risks/{{code}}/vnd"): EDIT,
    ("PUT", f"{API}/risk/risks/{{code}}/legal-entities"): EDIT,
    ("PUT", f"{API}/risk/grade-rules/{{rule_no}}/positions"): EDIT,
    ("GET", f"{API}/risk/processes"): READ,
    ("GET", f"{API}/risk/processes/{{number}}/risks"): READ,
    ("GET", f"{API}/risk/slices/subdivisions"): READ,
    ("GET", f"{API}/risk/vnd"): READ,
    ("POST", f"{API}/risk/vnd"): EDIT,
    ("PATCH", f"{API}/risk/vnd/{{vnd_id}}"): EDIT,
    ("DELETE", f"{API}/risk/vnd/{{vnd_id}}"): EDIT,
    ("POST", f"{API}/risk/legal-entities"): EDIT,
    ("PATCH", f"{API}/risk/legal-entities/{{entity_id}}"): EDIT,
    ("DELETE", f"{API}/risk/legal-entities/{{entity_id}}"): EDIT,
    ("GET", f"{API}/risk/objects"): READ,
    ("POST", f"{API}/risk/objects"): EDIT,
    ("PATCH", f"{API}/risk/objects/{{object_id}}"): EDIT,
    ("DELETE", f"{API}/risk/objects/{{object_id}}"): EDIT,
    # мероприятия и контроль исполнения (спринт 20): admin и calc_user
    ("GET", f"{API}/risk/actions"): READ,
    ("POST", f"{API}/risk/actions"): EDIT,
    ("GET", f"{API}/risk/actions/unassigned"): READ,
    ("POST", f"{API}/risk/actions/bulk-assign"): EDIT,
    ("POST", f"{API}/risk/actions/merge"): EDIT,
    ("GET", f"{API}/risk/actions/{{code}}"): READ,
    ("PATCH", f"{API}/risk/actions/{{code}}"): EDIT,
    ("DELETE", f"{API}/risk/actions/{{code}}"): EDIT,
    ("POST", f"{API}/risk/actions/{{code}}/status"): EDIT,
    ("POST", f"{API}/risk/actions/{{code}}/reschedule"): EDIT,
    ("GET", f"{API}/risk/actions/{{code}}/journal"): READ,
    ("POST", f"{API}/risk/actions/{{code}}/evidence"): EDIT,
    ("POST", f"{API}/risk/actions/{{code}}/evidence/link"): EDIT,
    ("GET", f"{API}/risk/actions/{{code}}/evidence/{{evidence_id}}"): READ,
    ("DELETE", f"{API}/risk/actions/{{code}}/evidence/{{evidence_id}}"): EDIT,
    ("GET", f"{API}/risk/tasks"): READ,
    ("PATCH", f"{API}/risk/tasks/{{task_id}}"): EDIT,
    ("GET", f"{API}/risk/my-tasks"): READ,
    ("GET", f"{API}/risk/notifications"): READ,
    # отметка прочитанным в рисках — состояние общее на контур, поэтому правка (ADR-22)
    ("POST", f"{API}/risk/notifications/{{notification_id}}/read"): EDIT,
    ("POST", f"{API}/risk/notifications/read-all"): EDIT,
    ("POST", f"{API}/risk/notifications/run"): EDIT,
    ("GET", f"{API}/risk/notifications/settings"): READ,
    ("PUT", f"{API}/risk/notifications/settings"): EDIT,
    ("GET", f"{API}/risk/committee/records/{{code}}/monthly-result-draft"): READ,
    # срезы и аналитика (спринт 21): admin и calc_user
    ("GET", f"{API}/risk/analytics/heatmap"): READ,
    ("GET", f"{API}/risk/analytics/pivot"): READ,
    ("GET", f"{API}/risk/analytics/dashboard"): READ,
    ("GET", f"{API}/risk/analytics/risks"): READ,
    ("GET", f"{API}/risk/analytics/heatmap.xlsx"): READ,
    ("GET", f"{API}/risk/analytics/pivot.xlsx"): READ,
    ("GET", f"{API}/risk/analytics/dashboard.xlsx"): READ,
    ("GET", f"{API}/risk/analytics/risks.xlsx"): READ,
    ("GET", f"{API}/risk/analytics/snapshots/compare"): READ,
    ("GET", f"{API}/risk/analytics/legal-entities/{{entity_id}}"): READ,
    ("GET", f"{API}/risk/analytics/objects/{{object_id}}"): READ,
    ("GET", f"{API}/risk/analytics/processes.json"): READ,
    ("GET", f"{API}/risk/committee/meetings/{{meeting_id}}/package.zip"): READ,
    ("GET", f"{API}/risk/snapshots/{{snapshot_id}}/package.zip"): READ,
}

# Маршруты модуля рисков: есть в обоих контурах (ADR-39), роль — в контуре запроса.
RISK_ROUTES = {(m, p) for m, p in EXPECT if p.startswith(f"{API}/risk/")}

# Маршруты вне контура: заголовок X-Contour на них не влияет.
GLOBAL = {
    ("GET", "/health"),
    ("GET", "/ready"),
    ("GET", f"{API}/health"),
    ("GET", f"{API}/ready"),
    ("POST", f"{API}/auth/login"),
    ("POST", f"{API}/auth/logout"),
    ("GET", f"{API}/auth/me"),
    ("POST", f"{API}/auth/password"),
    ("GET", f"{API}/contours"),
    ("GET", f"{API}/admin/users"),
    ("POST", f"{API}/admin/users"),
    ("PATCH", f"{API}/admin/users/{{user_id}}"),
    ("DELETE", f"{API}/admin/users/{{user_id}}"),
    ("POST", f"{API}/admin/users/{{user_id}}/password"),
    ("GET", f"{API}/admin/settings"),
    ("PUT", f"{API}/admin/settings"),
    ("PUT", f"{API}/admin/settings/contours/{{code}}"),
    ("GET", f"{API}/public/settings"),
    ("GET", f"{API}/me/ui-preferences"),
    ("GET", f"{API}/me/ui-preferences/{{key}}"),
    ("PUT", f"{API}/me/ui-preferences/{{key}}"),
    ("DELETE", f"{API}/me/ui-preferences/{{key}}"),
    ("POST", f"{API}/admin/settings/images/{{slot}}"),
    ("DELETE", f"{API}/admin/settings/images/{{slot}}"),
    ("POST", f"{API}/admin/settings/contours/{{code}}/logo"),
    ("PUT", f"{API}/admin/settings/contours/{{code}}/logo-mode"),
    ("GET", f"{API}/public/images/{{slot}}"),
    ("GET", f"{API}/admin/data"),
    ("POST", f"{API}/admin/data/reset"),
}
# Контур — в пути (PATH_VALUES["contour"]), а не в X-Contour: роль — в контуре пути.
PATH_CONTOUR = {("GET", f"{API}/branding/{{contour}}/logo.png")}
# Нужен ещё флаг сервера, в матрице он выключен: допущенная роль получает 403 флага
# (раньше разбора тела), остальные — отказ по роли.
SERVER_FLAG = {("POST", f"{API}/admin/data/reset"): "Очистка данных на этом сервере выключена"}

# Значения path-параметров: заведомо несуществующие, опасных побочных эффектов нет.
PATH_VALUES = {
    "import_id": "999999",
    "key": "no-such-key",
    "code": "NO_SUCH_CODE",
    "request_id": "999999",
    "version_id": "999999",
    "id": "999999",
    "number": "9.9.9",
    "source": "9.9.9",
    "target": "9.9.8",
    "system_id": "999999",
    "kind": "categories",
    "item_id": "999999",
    "snapshot_id": "999999",
    "meeting_id": "999999",
    "rule_no": "999999",
    "reimport_id": "999999",
    "assignment_id": "999999",
    "alias_id": "999999",
    "vnd_id": "999999",
    "entity_id": "999999",
    "object_id": "999999",
    "evidence_id": "999999",
    "task_id": "999999",
    "notification_id": "999999",
    "link_id": "999999",
    "contour": "developer",
    "slot": "login_photo_1",
    "user_id": "00000000-0000-0000-0000-000000000000",
}
METHODS = {"get", "post", "put", "patch", "delete"}


def app_routes() -> set[tuple[str, str]]:
    schema = create_app().openapi()
    return {(m.upper(), p) for p, item in schema["paths"].items() for m in item if m in METHODS}


def concrete(path: str) -> str:
    out = path
    for name, value in PATH_VALUES.items():
        out = out.replace("{" + name + "}", value)
    return out


def test_every_route_is_described() -> None:
    missing = sorted(app_routes() - set(EXPECT))
    assert not missing, "Неописанные маршруты (добавьте в EXPECT): " + ", ".join(
        f"{m} {p}" for m, p in missing
    )


def test_every_risk_entry_is_live() -> None:
    """Записи модуля рисков в EXPECT — только существующие маршруты (иначе матрица молча
    пропустила бы переименованный маршрут)."""
    stale = sorted(RISK_ROUTES - app_routes())
    assert not stale, "Нет в приложении: " + ", ".join(f"{m} {p}" for m, p in stale)
    assert len(RISK_ROUTES) >= 130  # S15–S21: 130 маршрутов


def _cases() -> list[Any]:
    live = app_routes()
    cases = []
    for (method, path), allowed in sorted(EXPECT.items()):
        if (method, path) not in live:
            continue  # маршрута ещё нет — запись пропускается
        for who in PRINCIPALS:
            for header in HEADERS if who != "anonymous" else [None]:
                cases.append(
                    pytest.param(
                        method,
                        path,
                        allowed,
                        who,
                        header,
                        id=f"{who}@{header or 'default'}:{method} {path}",
                    )
                )
    return cases


_HASH: list[str] = []


def _password_hash() -> str:
    """argon2 — дорогой: один хеш на сессию тестов."""
    if not _HASH:
        _HASH.append(hash_password(PASSWORD))
    return _HASH[0]


async def add_principal(db: AsyncSession, who: str) -> User:
    roles = PRINCIPALS[who] if who in PRINCIPALS else MIXED[who]
    is_admin = "admin" in roles.values()  # администратор сервиса: строк ролей нет (ADR-22)
    user = User(login=who, password_hash=_password_hash(), is_admin=is_admin)
    db.add(user)
    await db.flush()
    if not is_admin:
        db.add_all(UserContourRole(user_id=user.id, contour=c, role=r) for c, r in roles.items())
    await db.commit()
    return user


@pytest_asyncio.fixture
async def make_client(
    engine: AsyncEngine, db: AsyncSession, users: dict[str, str]
) -> AsyncIterator[Callable[[str], Awaitable[httpx.AsyncClient]]]:
    opened: list[httpx.AsyncClient] = []
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    async def factory(role: str) -> httpx.AsyncClient:
        app = create_app()
        app.dependency_overrides[get_session] = _session
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test")
        opened.append(c)
        if role != "anonymous":
            r = await c.post(f"{API}/auth/login", json={"login": role, "password": PASSWORD})
            assert r.status_code == 200, role
        return c

    yield factory
    for c in opened:
        await c.aclose()


@pytest_asyncio.fixture
async def principal_client(
    engine: AsyncEngine, db: AsyncSession
) -> AsyncIterator[Callable[[str], Awaitable[httpx.AsyncClient]]]:
    """Клиент пользователя из PRINCIPALS: сессия — выпущенный JWT в cookie (без входа)."""
    opened: list[httpx.AsyncClient] = []
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def _session() -> AsyncIterator[AsyncSession]:
        async with maker() as s:
            yield s

    async def factory(who: str) -> httpx.AsyncClient:
        app = create_app()
        app.dependency_overrides[get_session] = _session
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test")
        opened.append(c)
        if who != "anonymous":
            user = await add_principal(db, who)
            token = create_access_token(str(user.id), "", get_settings().SECRET_KEY)
            c.cookies.set(COOKIE_NAME, token)
        return c

    yield factory
    for c in opened:
        await c.aclose()


def expected_role(who: str, header: str | None) -> str | None:
    """Роль пользователя в контуре запроса: заголовок или первый доступный контур."""
    roles = PRINCIPALS[who]
    contour = header or next(iter(roles), None)
    return roles.get(contour) if contour else None


@pytest.mark.parametrize(("method", "path", "allowed", "who", "header"), _cases())
async def test_role_matrix(
    principal_client: Callable[[str], Awaitable[httpx.AsyncClient]],
    db: AsyncSession,
    method: str,
    path: str,
    allowed: set[str],
    who: str,
    header: str | None,
) -> None:
    c = await principal_client(who)
    kwargs: dict[str, Any] = {"headers": {"X-Contour": header} if header else {}}
    if path == f"{API}/auth/login":
        # публичный вход: валидные данные (у anonymous — данные отдельного viewer)
        login = who
        if who == "anonymous":
            login = "viewer"
            await add_principal(db, login)
        kwargs["json"] = {"login": login, "password": PASSWORD}
    r = await c.request(method, concrete(path), **kwargs)
    label = f"{who}@{header} {method} {path} -> {r.status_code}"
    if (method, path) in GLOBAL:
        # важна аутентификация; управление пользователями — флаг администратора сервиса
        role = None if who == "anonymous" else "admin" if who == "admin" else "viewer"
    elif (method, path) in PATH_CONTOUR:
        role = PRINCIPALS[who].get(PATH_VALUES["contour"])
    else:
        role = expected_role(who, header)
    if (method, path) in SERVER_FLAG and role in allowed:
        assert r.status_code == 403, label
        assert r.json()["detail"] == SERVER_FLAG[(method, path)], label
    elif "anonymous" in allowed or role in allowed:
        assert r.status_code not in (401, 403), label
    elif who == "anonymous":
        assert r.status_code == 401, label
    else:
        assert r.status_code == 403, label
        if (method, path) not in GLOBAL and expected_role(who, header) is None:
            assert r.json()["detail"] == "Нет доступа к контуру", label


@pytest.mark.parametrize(
    ("role", "expected"),
    [("anonymous", 401), ("viewer", None), ("calc_user", None), ("admin", None)],
)
async def test_orgchart_with_names_all_roles(
    make_client: Callable[[str], Awaitable[httpx.AsyncClient]], role: str, expected: int | None
) -> None:
    c = await make_client(role)
    r = await c.get(f"{API}/orgchart", params={"with_names": "true"})
    if expected is None:  # роль допущена (ADR-07): нет загрузки -> 404 допустим, не отказ
        assert r.status_code not in (401, 403), f"{role}: {r.status_code}"
    else:
        assert r.status_code == expected, f"{role}: {r.status_code}"


@pytest.mark.parametrize("who", sorted(MIXED))
async def test_risk_routes_mixed_contour_roles(
    principal_client: Callable[[str], Awaitable[httpx.AsyncClient]], who: str
) -> None:
    """Пользователь с ролями в обоих контурах: модуль рисков — в обоих (ADR-39), в каждом
    действует роль этого контура. Все маршруты /risk/* одним клиентом."""
    c = await principal_client(who)
    roles = MIXED[who]
    failures = []
    for method, path in sorted(RISK_ROUTES):
        allowed = EXPECT[(method, path)]
        for header in HEADERS:
            contour = header or "developer"  # без заголовка — первый контур по порядку
            kwargs: dict[str, Any] = {"headers": {"X-Contour": header} if header else {}}
            r = await c.request(method, concrete(path), **kwargs)
            label = f"{who}@{header} {method} {path} -> {r.status_code}"
            if roles[contour] in allowed:
                good = r.status_code not in (401, 403)
            else:
                good = r.status_code == 403
            if not good:
                failures.append(label)
    assert not failures, "; ".join(failures[:20])


@pytest.mark.parametrize("who", ["mc_viewer", "mc_calc_user"])
async def test_risk_cross_contour_roles(
    principal_client: Callable[[str], Awaitable[httpx.AsyncClient]], who: str
) -> None:
    """Роль только в mc: модуль рисков контура developer закрыт (403 до проверки роли),
    в mc — доступен по роли (ADR-08, ADR-22)."""
    c = await principal_client(who)
    for path in (f"{API}/risk/risks", f"{API}/risk/methodology/versions", f"{API}/risk/actions"):
        r = await c.get(path, headers={"X-Contour": "developer"})
        assert r.status_code == 403, path
        assert r.json()["detail"] == "Нет доступа к контуру", path
        assert (await c.get(path, headers={"X-Contour": "mc"})).status_code == 200, path
