# CLAUDE.md — сервис расчёта численности Застройщика

## Контекст
Внутренний инструмент HR-функции заказчика: ввод параметров нового объекта → расчёт целевой численности по должностям → история запросов, срезы, органиграмма, пакет документов. Согласований в сервисе нет. Требования — `docs/` (начать с `docs/README.md`).

## Жёсткие правила
- Архитектура — `docs/ARCHITECTURE.md`. Отклонение — только с новой записью ADR в §12 и объяснением в PR.
- Расчётное ядро `backend/app/domain/calc` — чистые функции без I/O, `Decimal`, mypy strict.
- Golden-тесты (`docs/tests/golden`) должны быть зелёными. Расхождение с эталоном — дефект кода, эталон не править.
- Округление: `ceil(round(max(0, fte − G09), 3))` — как `ROUNDUP(ROUND(…;3);0)` в Excel.
- Схема БД — только через Alembic.
- UI — только токены и компоненты дизайн-кода (`docs/design`, `frontend/src/styles/tokens.css`); русский язык; без «Lorem ipsum».
- ФИО из оргструктуры — доступны всем аутентифицированным ролям в органиграмме (ADR-07, сервис работает только в контуре компании); поля процесса «владелец / менеджер / методолог» могут содержать ФИО и показываются в перечне, карточке и на карте процессов, включая PDF (ADR-12); триггер и свободные тексты карточки процесса и выгрузка карты в Excel (ADR-23) — так же, `no-store`, значения не в логах и `change_log`; связи процессов (`process_flow`, ADR-25) — название, примечание и внешняя сторона могут содержать ФИО: `/process-model*` — `no-store`, в логах, `change_log`, ошибках и отчёте загрузки — только id, номера и счётчики; схема процессной модели, её боковая панель и PDF (ADR-27) показывают владельца («должность — ФИО» или текст), названия связей и внешние стороны всем аутентифицированным ролям, как карта, в адресе страницы — только номера процессов и ключи должностей (`owner` — ключ, не текст), переключатели «Показывать на схеме» — в учётной записи, только коды; контрольные точки (ADR-28) — название, описание и примечание могут содержать ФИО: `no-store`, в логах, `change_log`, ошибках и отчёте загрузки — только id, номера и счётчики, ответственный — ключом должности; условия и сценарии (ADR-29) — названия и описания: `no-store`, в логах, `change_log`, ошибках и отчёте загрузки — только id, номера и счётчики, в адресе — только id; роли процесса «исполняет / участвует / информируется» (`process_role`, ADR-46) — ключи должностей, ФИО подставляется при чтении и видно всем аутентифицированным ролям контура в карточке, на схеме и в `/process-model*`, `no-store`; в версиях правок и на листе Excel «Роли» — подписи должностей без ФИО; в логах, `change_log`, ошибках и отчёте загрузки — только номера процессов, коды ролей и счётчики; справочники процессов (ADR-35) — названия и описания записей: `no-store`, в логах, `change_log`, ошибках и отчёте загрузки — только id, номера и счётчики, в адресе — только `tab` и `id`; этапы и гейты (ADR-45) — названия, описания, коды гейтов и «кто принимает решение» могут содержать ФИО: `no-store`, в логах, `change_log`, ошибках и отчёте загрузки — только id, номера, коды ошибок и счётчики, в адресе — id гейта (`gate`); разрез сетки по структуре (ADR-48): `/process-model/structure` — должности с ФИО всем аутентифицированным ролям контура, без почты и телефона, `no-store`; разрез и уровень — в учётной записи, только коды; в адресе — коды вида, разреза и уровня и ключ должности (`pos`); раскрытые узлы не сохраняются; матрица RACI (ADR-48, ADR-49), раздел `/raci`: экран, PDF и `/process-model/raci.xlsx` — на уровне «Должность» и у отмеченной должности на любом уровне с ФИО, всем аутентифицированным ролям контура, `no-store`; в адресе раздела и запросе выгрузки — коды, id и участники `who` (названия блоков и направлений, ключи должностей — без ФИО); в имени файла — контур и дата, в логах — контур, id пользователя, коды, id этапа и счётчики; положение «Скрыть панель» (ADR-50) — в браузере, только `0` / `1`; журнал Caddy — без параметров запроса и `Referer`; PDF сетки и матрицы — с ФИО, как на экране, в имени файла — вид, контур и дата; раздел «Владельцы процессов» (ADR-37) — ФИО сотрудников-владельцев полностью всем аутентифицированным ролям контура, `/processes/owners` — `no-store`; в адресе, хранилищах браузера, логах и ошибках — нет; значения ручных правок процесса (`process_edit`, ADR-14) могут содержать ФИО — видны в карточке процесса, ответы `no-store`, в `change_log` не пишутся (только поле и версия); поиск сотрудников `/orgchart/people` — только admin и пользователь (ADR-22), `no-store`, строка поиска `q` не логируется; с ADR-15 роли процесса — ссылки на должности (`*_key`), ФИО подставляется при чтении из текущей оргструктуры и не хранится в `processes` и `new_value` правок ролей с ключом (`old_value` и тексты из Excel без ключа могут содержать ФИО), кроме `process_edit.via_person` («выбрано через сотрудника Фамилия И.О.», только в карточке процесса, `no-store`); почта и телефон сотрудников (`org_rows.email` / `phone`, ADR-16) — в органиграмме всем аутентифицированным ролям только по флагу `with_contacts` вместе с ФИО, `no-store`, в тестах — только `synt-NNN@example.invalid` / `+7 000 000-00-NN`; шаблон оргструктуры `/imports/org/template.xlsx` (ADR-20) выгружает ФИО, руководителя, почту и телефон — только admin и пользователь (ADR-22), `no-store`, значения не в логах; демо-набор (ADR-38) — вымышленные ФИО, почта `demo-NNN@example.invalid` и телефоны `+7 000 000-NN-NN`; схема процесса (ADR-41) — файл BPMN или PDF может содержать ФИО: всем ролям контура в карточке процесса, `/processes/{number}/diagram*` — `no-store`, имя файла и содержимое — не в логах, `change_log`, ошибках и адресе, в логах — только id, номер, тип и размер; шаблоны и примеры загрузок (ADR-43): примеры — только вымышленные данные, всем ролям контура; шаблоны функциональной матрицы и книги рисков — только admin и пользователь, тексты загруженной матрицы в шаблоне могут содержать ФИО; состояние заполнения `/home/readiness` — только счётчики, даты и коды параметров; всё `no-store`, в логах — контур, id пользователя, вид файла, счётчики или размер; очистка данных — только администратор сервиса при флаге `ALLOW_DATA_RESET`, в логи — режим и счётчики; в логи, `change_log`, ошибки и тестовые фикстуры не писать.
- Роли (ADR-22): «Администратор» (`users.is_admin`) — все контуры и управление пользователями; «Пользователь» (`calc_user`) — полные права в своих контурах без управления пользователями; «Гость» (`viewer`) — только чтение; ФИО пользователей сервиса — только администратору.
- Контуры (ADR-08): все доменные данные принадлежат контуру (`developer` / `mc`); каждый запрос к БД фильтруется по текущему контуру, роль проверяется в текущем контуре; данные одного контура не видны в другом.
- Модуль рисков (ADR-09, ADR-39, `docs/risk/REQUIREMENTS.md`): схема БД `risk`, оба контура — данные и методика по контуру; код/балл/зона считаются чистыми функциями по карте зон; golden-тест — книга v3 (51 риск: код, балл, зона и сводка листа 4 = Excel); эталон не править.
- Секреты — только `.env` / GitHub Secrets.

## Команды
- Локально: `docker compose -f infra/docker-compose.yml up`
- Тесты backend: `cd backend && pytest`; только эталон: `pytest tests/golden`
- Seed: `python -m app.cli load-seed ../docs/seed`
- Frontend: `cd frontend && npm run dev | npm test | npm run gen:api`

## Работа по спринтам
Спринт = файл в `docs/sprints/` (создать каталог при необходимости). В конце спринта проверить все пункты «Критерии готовности» и прогнать демо-сценарий на staging.

# CLAUDE.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
