import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type {
  Condition,
  ConditionIn,
  Flow,
  FlowPatch,
  ProcessConditions,
  Scenario,
  ScenarioIn,
} from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { analysisFlowsFixture, analysisTreeFixture } from '../fixtures/processModel'

/**
 * Условия и сценарии (спринт 39, ADR-29) — демо спринта целиком: условие «Синт-Генподряд» с двумя
 * значениями → условия у двух процессов и связи → два сохранённых сценария → переключение на
 * схеме → «Скрыть неактивные» → PDF; гость применяет выбор, но не сохраняет; ссылка
 * восстанавливает сценарий. API мокается, справочник и сценарии — в памяти; данные
 * синтетические («Синт-…»).
 */

const USER = {
  login: 'hr',
  full_name: 'Синт-Пользователь Один',
  role: 'admin',
  is_admin: true,
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
  ],
}
const GUEST = {
  ...USER,
  login: 'guest',
  role: 'viewer',
  is_admin: false,
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'viewer',
    },
  ],
}

const CONDITION = 'Синт-Генподряд'
const OWN = 'Синт-собственный'
const OUTER = 'Синт-внешний'
const SCENARIO_OWN = 'Синт-Сценарий собственный'
const SCENARIO_OUTER = 'Синт-Сценарий внешний'
const DESCRIPTION = 'Синт-описание: генподряд по договору'
/** Свободные тексты: только на экране — не в адресе, хранилищах, путях запросов и консоли. */
const PRIVATE = [CONDITION, OWN, OUTER, SCENARIO_OWN, SCENARIO_OUTER, DESCRIPTION]

const flatten = (nodes: ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((p) => [p, ...flatten(p.children)])

interface State {
  conditions: Condition[]
  processConditions: ProcessConditions[]
  scenarios: Scenario[]
  flows: Flow[]
  /** запросы на изменение: метод и путь (с query) */
  calls: string[]
  /** все запросы: метод, путь с query и тело */
  sent: string[]
}

async function mockApi(page: Page, user: unknown = USER, preset?: Partial<State>): Promise<State> {
  const tree = analysisTreeFixture()
  const all = flatten(tree)
  const state: State = {
    conditions: [],
    processConditions: [],
    scenarios: [],
    flows: analysisFlowsFixture(),
    calls: [],
    sent: [],
    ...preset,
  }
  const prefs = new Map<string, unknown>()
  const uses = (valueId: number) => ({
    processes: state.processConditions.filter((r) => r.value_ids.includes(valueId)).length,
    flows: state.flows.filter((f) => f.condition_value_ids.includes(valueId)).length,
    scenarios: state.scenarios.filter((s) => s.values.some((v) => v.value_id === valueId)).length,
  })
  const conditionsOut = () =>
    state.conditions.map((c) => ({
      ...c,
      values: c.values.map((v) => ({ ...v, uses: uses(v.id) })),
    }))
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    state.sent.push(`${method} ${url.pathname}${url.search} ${request.postData() ?? ''}`)
    if (method !== 'GET') state.calls.push(`${method} ${path}${url.search}`)
    if (path === '/auth/me') return json(user)
    if (path === '/maturity/levels') return json([])
    if (path === '/me/ui-preferences')
      return json([...prefs].map(([key, value]) => ({ key, value, updated_at: '2026-12-07' })))
    if (path.startsWith('/me/ui-preferences/') && method === 'PUT') {
      const key = path.slice('/me/ui-preferences/'.length)
      prefs.set(key, request.postDataJSON())
      return json({ key, value: prefs.get(key), updated_at: '2026-12-07' })
    }
    if (path === '/processes/tree') return json(tree)
    if (path === '/process-model')
      return json({
        flows: state.flows,
        control_points: [],
        process_points: [],
        conditions: conditionsOut(),
        process_conditions: state.processConditions,
        scenarios: state.scenarios,
      })
    if (path === '/process-model/conditions' && method === 'POST') {
      const body = request.postDataJSON() as ConditionIn
      const id = state.conditions.length + 1
      const condition: Condition = {
        id,
        name: body.name,
        description: body.description ?? null,
        sort: id,
        values: body.values.map((name, i) => ({
          id: id * 10 + i + 1,
          condition_id: id,
          name,
          sort: i + 1,
          uses: { processes: 0, flows: 0, scenarios: 0, gate_artifacts: 0 },
        })),
      }
      state.conditions.push(condition)
      return json(condition, 201)
    }
    const own = /^\/process-model\/processes\/([^/]+)\/conditions$/.exec(path)
    if (own && method === 'PUT') {
      const ids = (request.postDataJSON() as { value_ids: number[] }).value_ids
      const row = { process_number: own[1], value_ids: ids, process_missing: false }
      state.processConditions = [
        ...state.processConditions.filter((r) => r.process_number !== own[1]),
        ...(ids.length > 0 ? [row] : []),
      ]
      return json(row)
    }
    const flow = /^\/process-model\/flows\/(\d+)$/.exec(path)
    if (flow && method === 'PATCH') {
      const patch = request.postDataJSON() as FlowPatch
      const id = Number(flow[1])
      state.flows = state.flows.map((f) =>
        f.id === id
          ? {
              ...f,
              ...(patch.note !== undefined ? { note: patch.note } : {}),
              condition_value_ids: patch.condition_value_ids ?? f.condition_value_ids,
            }
          : f,
      )
      return json(state.flows.find((f) => f.id === id))
    }
    if (path === '/process-model/scenarios' && method === 'POST') {
      const body = request.postDataJSON() as ScenarioIn
      const id = state.scenarios.length + 1
      const scenario: Scenario = {
        id,
        name: body.name,
        description: body.description ?? null,
        sort: id,
        values: body.values,
      }
      state.scenarios.push(scenario)
      return json(scenario, 201)
    }
    if (/^\/processes\/[^/]+\/(positions|history|links|maturity\/history)$/.test(path))
      return json([])
    const one = /^\/processes\/([^/]+)$/.exec(path)
    const found = one ? all.find((p) => p.number === one[1]) : undefined
    return found ? json(found) : json({ detail: 'Не найдено' }, 404)
  })
  return state
}

const node = (page: Page, number: string) => page.locator(`g[data-process="${number}"]`)
const inactive = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('g[data-process][data-inactive]')]
      .map((el) => el.getAttribute('data-process') as string)
      .sort(),
  )
const side = (page: Page, name: string) => page.getByRole('complementary', { name })
/** Адрес (параметры раскодированы) и содержимое localStorage и sessionStorage. */
const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i) as string)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join('\n')
    const url = new URL(location.href)
    return [
      url.pathname,
      ...[...url.searchParams].map(([k, v]) => `${k}=${v}`),
      JSON.stringify(history.state),
      dump(localStorage),
      dump(sessionStorage),
    ].join('\n')
  })

async function pick(page: Page, number: string) {
  await node(page, number).focus()
  await page.keyboard.press('Enter')
}

/** Условия процесса в карточке: вкладка «Входы и выходы», раздел «Условия применимости». */
async function setProcessCondition(page: Page, number: string, title: string, value: string) {
  await pick(page, number)
  await side(page, `Процесс ${number}`).getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: title })
  // правка условий — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const section = card.getByRole('region', { name: 'Условия применимости' })
  await expect(section).toContainText('Действует всегда')
  await section.getByRole('button', { name: 'Изменить условия' }).click()
  await section
    .getByRole('group', { name: CONDITION })
    .getByRole('checkbox', { name: value })
    .check()
  await section.getByRole('button', { name: 'Сохранить' }).click()
  await expect(section).toContainText(`${CONDITION}: ${value}`)
  return card
}

test('демо спринта 39: условие → условия процессов и связи → два сценария → переключение → «Скрыть неактивные» → PDF', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  await page.setViewportSize({ width: 1440, height: 900 })
  const state = await mockApi(page)
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(29)
  const clean = async (step: string) => {
    const text = await stores(page)
    for (const value of PRIVATE) expect(text, `${step}: ${value}`).not.toContain(value)
  }

  // 1. справочник «Условия»: условие с двумя значениями
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  await side(page, 'Сценарий').getByRole('button', { name: 'Условия' }).click()
  const dictionary = page.getByRole('dialog', { name: 'Условия' })
  await expect(dictionary).toContainText('Условий пока нет')
  await dictionary.getByRole('button', { name: 'Новое условие' }).click()
  const form = page.getByRole('dialog', { name: 'Новое условие' })
  await form.getByLabel('Название').fill(CONDITION)
  await form.getByLabel('Описание').fill(DESCRIPTION)
  await form.getByLabel('Значения — по одному в строке').fill(`${OWN}\n${OUTER}`)
  await form.getByRole('button', { name: 'Добавить' }).click()
  await expect(form).toHaveCount(0)
  await expect(dictionary.getByRole('region', { name: CONDITION })).toContainText(
    `${OWN}процессов 0, связей 0, сценариев 0`,
  )
  await dictionary.getByRole('button', { name: 'Закрыть' }).click()
  await clean('справочник')

  // 2. условия у двух процессов: 2.8 — собственный, 2.9 — внешний
  let card = await setProcessCondition(page, '2.8', 'Строительство', OWN)
  // и у связи 2.8 → 2.9 («Синт-выход 7») — внешний
  await card.getByRole('button', { name: /^Изменить передачу «Синт-выход 7» → / }).click()
  const flowForm = page.getByRole('dialog', { name: 'Последователь процесса · 2.8' })
  await flowForm
    .getByRole('group', { name: CONDITION })
    .getByRole('checkbox', { name: OUTER })
    .check()
  await flowForm.getByRole('button', { name: 'Сохранить' }).click()
  await expect(flowForm).toHaveCount(0)
  await expect(card.getByRole('list', { name: 'Выходы', exact: true })).toContainText(
    `Условия: ${CONDITION}: ${OUTER}`,
  )
  expect(state.calls).toContain('PATCH /process-model/flows/7')
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toHaveCount(0)
  card = await setProcessCondition(page, '2.9', 'Технический надзор', OUTER)
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  expect(state.calls).toEqual(
    expect.arrayContaining([
      'PUT /process-model/processes/2.8/conditions',
      'PUT /process-model/processes/2.9/conditions',
    ]),
  )
  await clean('карточка')

  // 3. два сценария из панели «Сценарий»
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  const panel = side(page, 'Сценарий')
  await expect(panel).toContainText('Условие не выбрано — показаны все ветви')
  const choice = panel.getByRole('region', { name: 'Выбор условий' })
  for (const [value, name] of [
    [OWN, SCENARIO_OWN],
    [OUTER, SCENARIO_OUTER],
  ]) {
    await choice.getByRole('combobox', { name: CONDITION }).selectOption({ label: value })
    await panel.getByRole('button', { name: 'Сохранить как сценарий' }).click()
    const save = page.getByRole('dialog', { name: 'Новый сценарий' })
    await save.getByLabel('Название').fill(name)
    await save.getByRole('button', { name: 'Добавить' }).click()
    await expect(save).toHaveCount(0)
  }
  expect(state.scenarios.map((s) => s.values)).toEqual([
    [{ condition_id: 1, value_id: 11 }],
    [{ condition_id: 1, value_id: 12 }],
  ])
  // сохранённый сценарий применён — в адресе его id
  await expect.poll(() => new URL(page.url()).searchParams.get('sc')).toBe('2')
  await clean('сценарии')

  // 4. переключение сценариев: разные неактивные ветви
  const saved = panel.getByRole('region', { name: 'Сохранённые сценарии' })
  await saved.getByRole('button', { name: SCENARIO_OWN, exact: true }).click()
  // подпроцессы 2.9 — свои узлы и наследуют его неактивность
  await expect.poll(() => inactive(page)).toEqual(['2.9', '2.9.1', '2.9.2'])
  // стрелка 2.8 → 2.9: обе её связи неактивны (вторая — к неактивному 2.9)
  await expect(page.locator('g[data-edge="2.8>2.9"]')).toHaveAttribute('data-inactive', '')
  await expect(page.locator('g[data-edge="2.9.1>2.9.2"]')).toHaveAttribute('data-inactive', '')
  expect(new URL(page.url()).searchParams.get('sc')).toBe('1')
  await saved.getByRole('button', { name: SCENARIO_OUTER, exact: true }).click()
  await expect.poll(() => inactive(page)).toEqual(['2.8'])
  await expect(page.getByRole('list', { name: 'Легенда схемы' })).toContainText(
    'Неактивно при выбранных условиях',
  )
  await clean('переключение')

  // 5. «Скрыть неактивные»: узел 2.8 и его стрелки убраны
  // флажок управляется адресом: состояние меняется после перехода роутера — click, не check
  const hideBox = panel.getByRole('checkbox', { name: 'Скрыть неактивные' })
  await hideBox.click()
  await expect(hideBox).toBeChecked()
  await expect(node(page, '2.8')).toHaveCount(0)
  // активные процессы, у которых остались только неактивные связи (1.3, 2.7, 3.1.1 — только с
  // 2.8), остаются узлами без стрелок: скрываются только неактивные узлы и стрелки (ADR-29)
  for (const number of ['1.3', '2.7', '3.1.1']) await expect(node(page, number)).toHaveCount(1)
  await expect(page.locator('g[data-edge="2.7>2.8"], g[data-edge="2.8>2.7"]')).toHaveCount(0)
  await expect(page.locator('g[data-process]')).toHaveCount(28)
  await expect(page.locator('[data-inactive]')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('hide')).toBe('1')

  // 6. PDF: имя файла — контур и дата (сценарий — в колонтитуле, проверен в vitest)
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  // окно «Выгрузить PDF» (спринт 40): A3, весь состав
  await page
    .getByRole('dialog', { name: 'Выгрузить PDF' })
    .getByRole('button', { name: 'Выгрузить' })
    .click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^Процессная_модель-Застройщик-\d{8}\.pdf$/)
  const bytes = readFileSync(await download.path())
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')

  // 7. ссылка восстанавливает сценарий и «Скрыть неактивные»
  await page.reload()
  await expect(page.locator('g[data-process]')).toHaveCount(28)
  await expect(node(page, '2.8')).toHaveCount(0)
  await clean('ссылка')

  // пути запросов и консоль — без названий (тела POST — к API)
  const paths = state.sent.map((line) => decodeURIComponent(line.split(' ')[1]))
  for (const value of PRIVATE) for (const p of paths) expect(p).not.toContain(value)
  for (const line of logged) for (const value of PRIVATE) expect(line).not.toContain(value)
})

test('гость применяет свой выбор и сохранённый сценарий, но не сохраняет; ссылка восстанавливает выбор', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const condition: Condition = {
    id: 1,
    name: CONDITION,
    description: null,
    sort: 1,
    values: [OWN, OUTER].map((name, i) => ({
      id: 11 + i,
      condition_id: 1,
      name,
      sort: i + 1,
      uses: { processes: 0, flows: 0, scenarios: 0, gate_artifacts: 0 },
    })),
  }
  const state = await mockApi(page, GUEST, {
    conditions: [condition],
    processConditions: [{ process_number: '2.3', value_ids: [11], process_missing: false }],
    scenarios: [
      {
        id: 5,
        name: SCENARIO_OUTER,
        description: null,
        sort: 1,
        values: [{ condition_id: 1, value_id: 12 }],
      },
    ],
  })
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(29)
  // неактивен 2.3 и узлы его подпроцессов (наследуют неактивность)
  const BRANCH = ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.3.2']
  await page.getByRole('button', { name: 'Сценарий', exact: true }).click()
  const panel = side(page, 'Сценарий')
  await expect(panel.getByRole('button', { name: 'Сохранить как сценарий' })).toHaveCount(0)
  await panel.getByRole('combobox', { name: CONDITION }).selectOption({ label: OUTER })
  await expect.poll(() => inactive(page)).toEqual(BRANCH)
  await expect.poll(() => new URL(page.url()).searchParams.get('cond')).toBe('12')
  await expect(panel.getByRole('button', { name: /^(Изменить|Удалить) сценарий/ })).toHaveCount(0)
  // ссылка с `cond` — тот же выбор
  await page.reload()
  await expect.poll(() => inactive(page)).toEqual(BRANCH)
  // сохранённый сценарий из ссылки
  await page.goto('/developer/process-model?sc=5')
  await expect.poll(() => inactive(page)).toEqual(BRANCH)
  await expect(page.getByText(`Сценарий: ${SCENARIO_OUTER}`)).toBeVisible()
  // изменений нет — только своя настройка вида (если была)
  expect(state.calls.filter((c) => !c.startsWith('PUT /me/ui-preferences/'))).toEqual([])
})
