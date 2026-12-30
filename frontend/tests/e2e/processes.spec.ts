import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { Flow, Output } from '../../src/api/processModel'
import type { ProcessImportResult, ProcessNode, ProcessReport } from '../../src/api/processes'
import type { Assessment } from '../../src/api/maturity'
import type { ItHistoryItem } from '../../src/api/it'
import { listRowAlignment } from './support/collisions'
import {
  fulfillDiagram,
  mockApi as mockSharedApi,
  SYNTH_BPMN_SUBPROCESS,
  type DiagramStore,
} from './support/mockApi'
import { pickProcess } from './support/pickProcess'
import { modelWrites, type ModelStore } from './support/processModelMock'
import { EDMS, ERP, IT_METHODOLOGY, systemsFixture } from '../fixtures/it'
import { LEVELS } from '../fixtures/maturity'
import {
  conditionsReport,
  rolesReport,
  stagesReport,
  flowsReport,
  pointsReport,
  PEOPLE,
  positionsTreeFixture,
  processEditsFixture,
  processFlowsFixture,
  processLinksFixture,
  processOutputsFixture,
  processTreeFixture,
  syntheticProcessTree,
  toTree,
  withDetails,
} from '../fixtures/processes'

const VIEWER = {
  login: 'viewer',
  full_name: 'Тестовый наблюдатель',
  role: 'viewer',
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

const ADMIN = {
  login: 'hr',
  full_name: 'Тестовый специалист',
  role: 'admin',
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

/** API мокается целиком: реальный backend для e2e не нужен. */
async function mockApi(
  page: Page,
  tree: ProcessNode[],
  onTree?: () => void,
  { user = VIEWER, patches = [] as unknown[] } = {},
) {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    // карточка процесса (спринты 26–27): правка, история, выбор должности — вымышленные ФИО
    if (path === '/orgchart/people')
      return route.fulfill({ json: url.searchParams.get('q') === 'Синт' ? PEOPLE : [] })
    if (path === '/orgchart/positions-tree') return route.fulfill({ json: positionsTreeFixture() })
    if (/^\/processes\/[^/]+\/links$/.test(path) && request.method() === 'GET')
      return route.fulfill({ json: processLinksFixture() })
    if (/^\/processes\/[^/]+\/history$/.test(path))
      return route.fulfill({ json: patches.length > 0 ? processEditsFixture() : [] })
    if (/^\/processes\/[^/]+\/maturity\/history$/.test(path)) return route.fulfill({ json: [] })
    if (path === '/maturity/levels') return route.fulfill({ json: [] })
    // форма правки: входы процесса для выбора «Запуск процесса» (спринт 35)
    if (path === '/process-model') return route.fulfill({ json: { flows: [] } })
    if (/^\/processes\/[^/]+$/.test(path) && request.method() === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      patches.push(body)
      return route.fulfill({ json: { ...tree[0], ...body } })
    }
    if (/^\/processes\/[^/]+\/positions$/.test(path))
      return route.fulfill({
        json: [
          { key: 'inspector', name: 'Инспектор', department: 'ТН', block: null, role: 'owner' },
        ],
      })
    switch (path) {
      case '/auth/me':
        return route.fulfill({ json: user })
      case '/processes/tree':
        onTree?.()
        return route.fulfill({ json: tree })
      default:
        return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
    }
  })
}

/** Настройки интерфейса пользователя (спринт 25) в памяти: переживают перезагрузку страницы. */
async function mockPrefs(page: Page) {
  const prefs = new Map<string, unknown>()
  const puts: Array<{ key: string; body: unknown }> = []
  await page.route('**/api/v1/me/ui-preferences**', async (route) => {
    const request = route.request()
    const path = decodeURIComponent(new URL(request.url()).pathname.replace('/api/v1', ''))
    const updated_at = '2026-12-05T10:00:00Z'
    if (path === '/me/ui-preferences')
      return route.fulfill({
        json: [...prefs].map(([key, value]) => ({ key, value, updated_at })),
      })
    const key = path.split('/').at(-1) ?? ''
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as unknown
      prefs.set(key, body)
      puts.push({ key, body })
      return route.fulfill({ json: { key, value: body, updated_at } })
    }
    if (request.method() === 'DELETE') {
      prefs.delete(key)
      return route.fulfill({ status: 204 })
    }
    const value = prefs.get(key)
    return value
      ? route.fulfill({ json: { key, value, updated_at } })
      : route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
  })
  return { puts }
}

async function downloadPdf(page: Page) {
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  const path = await download.path()
  return { download, path, bytes: readFileSync(path) }
}

test('/developer/processes → «Карта» → карточка → PDF скачан', async ({ page }) => {
  await mockApi(page, processTreeFixture())
  await page.goto('/developer/processes')
  await expect(page.getByRole('link', { name: 'Карта процессов' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()

  await page.getByRole('tab', { name: 'Карта' }).click()
  await expect(page.getByRole('region', { name: /^Полоса/ })).toHaveCount(3)

  // щелчок мышью по карточке не должен съедаться d3-zoom
  await page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }).click()
  const panel = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Д.9*', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(panel).toBeHidden()

  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  const { download, path, bytes } = await downloadPdf(page)
  expect(download.suggestedFilename()).toBe('Карта_ключевых_бизнес-процессов_A3.pdf')
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  const raw = bytes.toString('latin1')
  // Open Sans встроен с таблицей ToUnicode — кириллица ищется в файле
  expect(raw).toContain('/BaseFont /Open#20Sans')
  expect(raw).toContain('/ToUnicode')
  if (process.env.PROCESS_MAP_PDF_OUT) copyFileSync(path, process.env.PROCESS_MAP_PDF_OUT)
})

test('/developer/processes?process=<№ БП> открывает карту с карточкой и должностями', async ({
  page,
}) => {
  await mockApi(page, processTreeFixture())
  await page.goto('/developer/processes?process=2.2.1')
  const panel = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(panel.getByRole('heading', { name: 'Технический надзор' })).toBeVisible()
  await expect(panel.getByRole('link', { name: 'Инспектор' })).toHaveAttribute(
    'href',
    '/developer/structure?position=inspector',
  )
})

test('название в перечне открывает карточку процесса', async ({ page }) => {
  await mockApi(page, processTreeFixture())
  await page.goto('/developer/processes')
  const name = page.getByRole('button', { name: 'Открыть карточку процесса 2.1 «Девелопмент»' })
  await name.click()
  const card = page.getByRole('dialog', { name: 'Девелопмент' })
  await expect(card).toBeVisible()
  await expect(page).toHaveURL(/process=2\.1$/)
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
  // с клавиатуры: фокус вернулся на название, Enter открывает снова
  await expect(name).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card).toBeVisible()
})

test('«Поля на карте»: выбор скрывает строки карточек и сохраняется у пользователя', async ({
  page,
}) => {
  await mockApi(page, withDetails(processTreeFixture()))
  const { puts } = await mockPrefs(page)
  await page.goto('/developer/processes')
  await page.getByRole('tab', { name: 'Карта' }).click()
  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  const tn = page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' })
  await expect(tn.locator('[data-field="Менеджер"]')).toHaveCount(1)
  await expect(tn.locator('[data-chip="Зрелость 3"]')).toHaveCount(1)

  await page.getByRole('button', { name: /^Поля на карте/ }).click()
  const panel = page.getByRole('dialog', { name: 'Поля на карте' })
  await panel.getByRole('checkbox', { name: 'Менеджер', exact: true }).uncheck()
  await panel.getByRole('checkbox', { name: 'Зрелость', exact: true }).uncheck()
  await expect(tn.locator('[data-field="Менеджер"]')).toHaveCount(0)
  await expect(tn.locator('[data-chip="Зрелость 3"]')).toHaveCount(0)
  await expect(tn.locator('[data-chip="ИТ 5"]')).toHaveCount(1)
  await expect
    .poll(() => puts.at(-1))
    .toEqual({ key: 'table:processes.map', body: { hidden: ['manager', 'maturity'], widths: {} } })
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  // после перезагрузки (режим карты — в адресе) выбор применяется из учётной записи
  await page.reload()
  await expect(tn.locator('[data-field="Владелец"]')).toHaveCount(1)
  await expect(tn.locator('[data-field="Менеджер"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Поля на карте/ })).toContainText('Скрыто: 2')
})

async function editOwner(page: Page, patches: unknown[]) {
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Редактировать' }).click()
  // свободного текста ролей нет: владелец — из дерева оргструктуры
  for (const role of ['Владелец', 'Менеджер', 'Методолог']) {
    const group = card.getByRole('group', { name: role })
    await expect(group.getByRole('textbox')).toHaveCount(0)
    await expect(group.getByRole('combobox')).toHaveCount(0)
  }
  await card.getByRole('button', { name: 'Выбрать из структуры: Владелец' }).click()
  let picker = page.getByRole('dialog', { name: 'Владелец: выбор должности' })
  await picker.getByLabel('Поиск по должности или ФИО').fill('инспектор')
  await picker.getByRole('treeitem', { name: 'Инспектор — вакансия' }).click()
  await picker.getByRole('button', { name: 'Выбрать' }).click()
  await expect(picker).toBeHidden()
  await expect(card.getByRole('group', { name: 'Владелец' })).toContainText('Инспектор — вакансия')
  // методолог — поиском по сотруднику: в роль пишется его должность
  await card.getByRole('button', { name: 'Выбрать из структуры: Методолог' }).click()
  picker = page.getByRole('dialog', { name: 'Методолог: выбор должности' })
  await picker.getByRole('tab', { name: 'Поиск по сотруднику' }).click()
  await picker.getByRole('combobox', { name: 'Сотрудник' }).fill('Синт')
  await picker
    .getByRole('option', { name: 'Синт-Петрова А.С., Главный инженер — Технический надзор' })
    .click()
  await picker.getByRole('button', { name: 'Выбрать' }).click()
  await expect(picker).toBeHidden()
  await expect(card.getByRole('group', { name: 'Методолог' })).toContainText(
    'через сотрудника Синт-Петрова А.С.',
  )
  await card.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Процесс сохранён')).toBeVisible()
  expect(patches).toEqual([
    {
      owner_key: 'tn-inspector',
      methodologist_key: 'tn-chief',
      via_person: { methodologist: 101 },
    },
  ])
  // в адресе страницы — только номер процесса, ФИО нет ни в адресе, ни в localStorage
  expect(page.url()).toMatch(/process=2\.2\.1$/)
  expect(decodeURIComponent(page.url())).not.toContain('Синт')
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Синт')
  await card.getByRole('tab', { name: 'История правок' }).click()
  await expect(card.getByText('Владелец · версия 1')).toBeVisible()
  await expect(card.getByText('выбрано через сотрудника Синт-Петрова А.С.')).toBeVisible()
  return card
}

test('admin: карточка процесса — выбор ролей из структуры и через сотрудника, история', async ({
  page,
}) => {
  const patches: unknown[] = []
  await mockApi(page, processTreeFixture(), undefined, { user: ADMIN, patches })
  await page.goto('/developer/processes')
  await page.getByRole('tab', { name: 'Карта' }).click()
  await page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }).click()
  const card = await editOwner(page, patches)
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
  await expect(page).not.toHaveURL(/process=/)
})

test('viewer: карточка процесса без «Редактировать»; документы — только просмотр', async ({
  page,
}) => {
  await mockApi(page, processTreeFixture())
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(card.getByRole('tab', { name: 'История правок' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Редактировать' })).toHaveCount(0)
  await card.getByRole('tab', { name: 'Документы' }).click()
  const link = card.getByRole('link', { name: 'Регламент технического надзора' })
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(card.getByRole('form', { name: 'Добавить ссылку' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^Удалить ссылку/ })).toHaveCount(0)
})

/** Схема процесса 2.2.1 в памяти: запросы `/diagram` и `/diagram/file` отвечает мок. */
async function mockDiagram(
  page: Page,
  kind: DiagramStore['kind'],
  xml?: string,
): Promise<DiagramStore> {
  const store: DiagramStore = { kind, uploads: [], xml }
  await page.route('**/api/v1/processes/2.2.1/diagram**', (route) =>
    fulfillDiagram(route, new URL(route.request().url()).pathname.replace('/api/v1', ''), store),
  )
  return store
}

test('viewer: вкладка «Схема» — схема отрисована, «Вписать» работает, кнопок правки нет', async ({
  page,
}) => {
  await mockApi(page, processTreeFixture())
  await mockDiagram(page, 'bpmn')
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('tab', { name: 'Схема' }).click()
  const panel = card.getByRole('tabpanel', { name: 'Схема' })
  await expect(panel.locator('.djs-element').first()).toBeVisible()
  await expect(panel.getByText('Синт-задача')).toBeVisible()
  await panel.getByRole('button', { name: 'Вписать' }).click()
  await expect(panel.locator('.djs-element').first()).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Скачать' })).toBeVisible()
  for (const name of ['Заменить схему', 'Удалить схему', 'Загрузить схему'])
    await expect(panel.getByRole('button', { name })).toHaveCount(0)
})

test('вкладка «Схема»: свёрнутый подпроцесс — «хлебные крошки» видны и не закрыты кнопками масштаба', async ({
  page,
}) => {
  await mockApi(page, processTreeFixture())
  await mockDiagram(page, 'bpmn', SYNTH_BPMN_SUBPROCESS)
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('tab', { name: 'Схема' }).click()
  const panel = card.getByRole('tabpanel', { name: 'Схема' })
  await expect(panel.getByText('Синт-подпроцесс')).toBeVisible()
  const crumbs = panel.locator('.bjs-breadcrumbs')
  await expect(crumbs).toBeHidden()
  await panel.locator('.bjs-drilldown').click()
  await expect(crumbs).toBeVisible()
  await expect(panel.getByText('Синт-шаг')).toBeVisible()
  const bar = await panel.getByRole('group', { name: 'Масштаб схемы' }).boundingBox()
  const crumbsBox = await crumbs.boundingBox()
  expect(bar).not.toBeNull()
  expect(crumbsBox).not.toBeNull()
  if (bar && crumbsBox) {
    const overlapX =
      Math.min(bar.x + bar.width, crumbsBox.x + crumbsBox.width) - Math.max(bar.x, crumbsBox.x)
    const overlapY =
      Math.min(bar.y + bar.height, crumbsBox.y + crumbsBox.height) - Math.max(bar.y, crumbsBox.y)
    expect(overlapX <= 0 || overlapY <= 0, 'кнопки масштаба закрывают «хлебные крошки»').toBe(true)
  }
  // корневая «крошка» — назад к схеме процесса
  await crumbs.getByRole('link', { name: 'Синт-процесс' }).click()
  await expect(crumbs).toBeHidden()
  await expect(panel.getByText('Синт-подпроцесс')).toBeVisible()
})

test('admin: вкладка «Схема» — загрузка .bpmn в правке обновляет вкладку', async ({ page }) => {
  await mockApi(page, processTreeFixture(), undefined, { user: ADMIN })
  const store = await mockDiagram(page, null)
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('tab', { name: 'Схема' }).click()
  await expect(card.getByText('Схема процесса не загружена')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Загрузить схему' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await expect(card.getByRole('button', { name: 'Загрузить схему' })).toBeVisible()
  await card.getByLabel('Файл схемы процесса').setInputFiles({
    name: 'Синт-схема.bpmn',
    mimeType: 'application/xml',
    buffer: Buffer.from('<x/>'),
  })
  const panel = card.getByRole('tabpanel', { name: 'Схема' })
  await expect(panel.locator('.djs-element').first()).toBeVisible()
  expect(store.uploads).toEqual(['Синт-схема.bpmn'])
  await expect(panel.getByRole('button', { name: 'Удалить схему' })).toBeVisible()
})

test('admin: документы процесса — добавление с проверкой адреса и удаление', async ({ page }) => {
  const added: unknown[] = []
  const deleted: string[] = []
  await mockApi(page, processTreeFixture(), undefined, { user: ADMIN })
  await page.route('**/api/v1/processes/2.2.1/links**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      added.push(request.postDataJSON())
      return route.fulfill({
        status: 201,
        json: { id: 3, created_at: '2026-10-23T11:00:00+03:00', ...request.postDataJSON() },
      })
    }
    if (request.method() === 'DELETE') {
      deleted.push(new URL(request.url()).pathname.split('/').at(-1) ?? '')
      return route.fulfill({ status: 204 })
    }
    return route.fallback()
  })
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  // форма ссылки и «Удалить» — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Документы' }).click()
  const form = card.getByRole('form', { name: 'Добавить ссылку' })
  await form.getByLabel('Название').fill('Схема согласования')
  await form.getByLabel('Адрес ссылки').fill('javascript:alert(1)')
  await form.getByRole('button', { name: 'Добавить ссылку' }).click()
  await expect(form.getByText('Адрес должен начинаться с http:// или https://')).toBeVisible()
  expect(added).toEqual([])
  await form.getByLabel('Вид').selectOption('scheme')
  await form.getByLabel('Адрес ссылки').fill('https://docs.example.ru/approval')
  await form.getByRole('button', { name: 'Добавить ссылку' }).click()
  await expect(page.getByText('Ссылка добавлена')).toBeVisible()
  expect(added).toEqual([
    { kind: 'scheme', title: 'Схема согласования', url: 'https://docs.example.ru/approval' },
  ])

  await card
    .getByRole('button', { name: 'Удалить ссылку «Регламент технического надзора»' })
    .click()
  const confirm = page.getByRole('dialog', { name: 'Удалить ссылку?' })
  await confirm.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Ссылка удалена')).toBeVisible()
  await expect(confirm).toBeHidden()
  await expect(card).toBeVisible()
  expect(deleted).toEqual(['1'])
})

test.describe('телефон 375', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('карточка процесса — окно во весь экран, правка и сохранение', async ({ page }) => {
    const patches: unknown[] = []
    await mockApi(page, processTreeFixture(), undefined, { user: ADMIN, patches })
    await page.goto('/developer/processes?process=2.2.1')
    const card = page.getByRole('dialog', { name: 'Технический надзор' })
    // размер — после анимации появления листа (translateY), с точностью до пикселя
    await expect
      .poll(async () => {
        const box = await card.boundingBox()
        return box && [Math.round(box.x), Math.round(box.y), box.width, Math.round(box.height)]
      })
      .toEqual([0, 0, 375, 667])
    await editOwner(page, patches)
    const scroll = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(scroll).toBe(0)
  })
})

test('замеры: 300 процессов — карта ≤ 2 с, PDF A3 ≤ 15 с', async ({ page }) => {
  const tree = syntheticProcessTree(300)
  let served = 0
  await mockApi(page, tree, () => (served = Date.now()))
  await page.goto('/developer/processes')
  await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()
  const listMs = Date.now() - served
  console.log(`[замер] перечень: ${listMs} мс от ответа API`)
  expect(listMs).toBeLessThan(2000)

  // карта строится из уже загруженного дерева: отсчёт — от переключения вкладки
  const clicked = Date.now()
  await page.getByRole('tab', { name: 'Карта' }).click()
  // 297 карточек и колонок + 3 заголовка полос (типы)
  await page.waitForFunction(
    () => document.querySelectorAll('g[data-process]').length >= 300,
    null,
    {
      polling: 'raf',
    },
  )
  const buildMs = Date.now() - clicked
  console.log(`[замер] карта: ${buildMs} мс, карточек 297 (+3 полосы)`)
  expect(buildMs).toBeLessThan(2000)

  for (const paper of ['a3', 'a2'] as const) {
    await page.getByLabel('Формат').selectOption(paper)
    const started = Date.now()
    const { path, bytes } = await downloadPdf(page)
    const pdfMs = Date.now() - started
    console.log(
      `[замер] PDF ${paper.toUpperCase()} (300 процессов): ${pdfMs} мс, ${bytes.length} байт`,
    )
    expect(pdfMs).toBeLessThan(15_000)
    if (process.env.PROCESS_MAP_PERF_PDF_OUT && paper === 'a3')
      copyFileSync(path, process.env.PROCESS_MAP_PERF_PDF_OUT)
  }
})

test('подробный режим: 300 процессов со всеми подробностями — «Развернуть всё» ≤ 2 с, разворот одного, PDF A3 ≤ 15 с', async ({
  page,
}) => {
  await mockApi(page, withDetails(syntheticProcessTree(300)))
  await page.goto('/developer/processes')
  await page.getByRole('tab', { name: 'Карта' }).click()
  await page.waitForFunction(() => document.querySelectorAll('g[data-process]').length >= 300)

  // один процесс — шевроном мышью (d3-zoom не перехватывает щелчок)
  const toggle = page.getByRole('button', { name: 'Показать подробности 2.3.1', exact: true })
  await toggle.click()
  await expect(
    page.getByRole('button', { name: 'Скрыть подробности 2.3.1', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('[data-details]')).toHaveCount(1)
  await expect(page).toHaveURL(/open=2\.3\.1/)

  const started = Date.now()
  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  await page.waitForFunction(
    () => document.querySelectorAll('[data-details]').length >= 297,
    null,
    { polling: 'raf' },
  )
  const expandMs = Date.now() - started
  console.log(`[замер] подробный режим (300 процессов): ${expandMs} мс`)
  expect(expandMs).toBeLessThan(2000)
  // все подробности, включая срок и триггер (спринт 33)
  await expect(page.locator('[data-field="Срок"]')).toHaveCount(297)
  await expect(page.locator('[data-field="Триггер"]')).toHaveCount(297)
  await expect(page).toHaveURL(/details=all/)

  // выбор процесса режим не сбрасывает
  await page
    .getByRole('button', {
      name: 'Процесс 2.3.1 «Подпроцесс 2.3.1: планирование, организация и контроль работ»',
    })
    .click()
  await expect(
    page.getByRole('dialog', {
      name: 'Подпроцесс 2.3.1: планирование, организация и контроль работ',
    }),
  ).toBeVisible()
  await expect(page).toHaveURL(/details=all/)
  await expect(page).toHaveURL(/process=2\.3\.1/)
  await page.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  const pdfStarted = Date.now()
  const { path, bytes } = await downloadPdf(page)
  const pdfMs = Date.now() - pdfStarted
  console.log(`[замер] PDF A3 подробного режима (300 процессов): ${pdfMs} мс, ${bytes.length} байт`)
  expect(pdfMs).toBeLessThan(15_000)
  expect(bytes.toString('latin1')).toContain('/ToUnicode')
  if (process.env.PROCESS_MAP_DETAILS_PDF_OUT)
    copyFileSync(path, process.env.PROCESS_MAP_DETAILS_PDF_OUT)
})

// ── Редактор карты (спринт 33, ADR-23) ──────────────────────────────────────────────────────

const flattenTree = (nodes: ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((n) => [n, ...flattenTree(n.children)])
const parentOf = (number: string) =>
  number.includes('.') ? number.slice(0, number.lastIndexOf('.')) : null
const TEXT_FIELDS = [
  'name',
  'map_code',
  'business_unit',
  'responsible_unit',
  'it_level',
  'direction',
  'note',
  'trigger',
  'duration_unit',
]
/** Поля карточки из тела POST / PATCH: срок — числом (как в ответе сервера). */
const fieldsOf = (body: Record<string, unknown>): Partial<ProcessNode> => ({
  ...Object.fromEntries(TEXT_FIELDS.filter((f) => f in body).map((f) => [f, body[f]])),
  ...('duration_value' in body
    ? { duration_value: body.duration_value === null ? null : Number(body.duration_value) }
    : {}),
})

/** Отпечаток состава ветки, как на сервере: короткий sha256 отсортированных номеров. */
const fingerprint = (numbers: string[]) =>
  createHash('sha256')
    .update([...numbers].sort().join('\n'))
    .digest('hex')
    .slice(0, 16)

/** Алфавит кодов процессов в типе (ADR-24): без Ё, Й, Ъ, Ы, Ь. */
const LETTERS = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ'
/** Код по схеме: буква (с цифрой) и сегменты «.N». */
const SCHEME = /^[А-ЯЁ]\d*(?:\.\d+)*$/
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Подсказка кода, как на сервере (упрощённо, ADR-24): процесс в типе — первая свободная буква
 * (занята любая отдельная заглавная буква кода), подпроцесс — «код родителя.N» после наибольшего
 * занятого; код родителя не по схеме — подсказки нет.
 */
function suggestCode(flat: ProcessNode[], parentNumber: string | null): string | null {
  const parent = flat.find((p) => p.number === parentNumber)
  if (!parent) return null
  const codes = flat.map((p) => p.map_code?.trim() ?? '').filter(Boolean)
  if (parent.depth === 1) {
    const taken = new Set(codes.flatMap((c) => c.match(/[А-ЯЁ](?![а-яё])/g) ?? []))
    return [...LETTERS].find((l) => !taken.has(l)) ?? null
  }
  const prefix = parent.map_code?.trim() ?? ''
  if (!SCHEME.test(prefix)) return null
  const re = new RegExp(`^${escapeRe(prefix)}\\.(\\d+)`)
  const last = Math.max(0, ...codes.map((c) => Number(re.exec(c)?.[1] ?? 0)))
  return `${prefix}.${last + 1}`
}

/**
 * Перечень в памяти, как на сервере: создание (следующий номер под родителем, место — после
 * ветки родителя, тип родителя; без ключа `map_code` — код по подсказке, дубль кода по схеме —
 * 409), правка, impact и удаление ветки (N и все «N.…») с проверкой отпечатка expected,
 * выгрузка. Тела POST — в `posts`. Связи процессов (спринт 35) и выходы (спринт 43) — тоже
 * в памяти (`modelWrites`): передачи, выходы, наборы связей, распределение; один запускающий
 * вход на процесс (отметка переносится), `trigger_input` в ответах процессов,
 * `trigger_flow_id` в правке процесса, удалённый процесс оставляет связи «разрывом».
 */
async function mockEditor(
  page: Page,
  user = ADMIN,
  posts: Array<Record<string, unknown>> = [],
  initialFlows: Flow[] = [],
  initialOutputs: Output[] = [],
) {
  let flat: ProcessNode[] = flattenTree(withDetails(processTreeFixture())).map((p) => ({
    ...p,
    children: [],
  }))
  const model: ModelStore = { flows: initialFlows, outputs: initialOutputs }
  const writeModel = modelWrites(model)
  const calls: string[] = []
  const branch = (number: string) =>
    flat.filter((p) => p.number === number || p.number.startsWith(`${number}.`))
  const known = (number: string | null) => flat.some((p) => p.number === number)
  const flowOut = (f: Flow): Flow => ({
    ...f,
    source_missing: f.source_number !== null && !known(f.source_number),
    target_missing: f.target_number !== null && !known(f.target_number),
  })
  /** Процесс, как в ответе сервера: с запускающим входом. */
  const out = (p: ProcessNode): ProcessNode => {
    const input = model.flows.find((f) => f.is_trigger && f.target_number === p.number)
    return {
      ...p,
      trigger_input: input
        ? {
            flow_id: input.id,
            name: input.name,
            source_number: input.source_number,
            source_name: flat.find((x) => x.number === input.source_number)?.name ?? null,
            source_map_code: flat.find((x) => x.number === input.source_number)?.map_code ?? null,
            source_text: input.source_text,
          }
        : null,
    }
  }
  /** Запускающий вход у процесса один: отметка переносится. */
  const setTrigger = (target: string | null, id: number | null) => {
    model.flows = model.flows.map((f) =>
      f.target_number === target ? { ...f, is_trigger: f.id === id } : f,
    )
  }
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (method !== 'GET') calls.push(`${method} ${path}${url.search}`)
    if (path === '/auth/me') return json(user)
    if (path === '/me/ui-preferences') return json([])
    if (path === '/maturity/levels') return json([])
    if (path === '/orgchart/positions-tree') return json(positionsTreeFixture())
    if (path === '/processes/tree') return json(toTree(flat.map(out)))
    if (path === '/process-model')
      return json({ flows: model.flows.map(flowOut), outputs: model.outputs })
    if (path.startsWith('/process-model/')) {
      const reply = writeModel(method, path, request.postDataJSON())
      if (reply)
        return reply.status === 204
          ? route.fulfill({ status: 204 })
          : json(reply.body, reply.status)
    }
    if (path === '/processes/export/xlsx')
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Карта_процессов-05122026.xlsx')}`,
        },
        body: Buffer.from('PK'),
      })
    if (path === '/processes/next-number') {
      const parent = url.searchParams.get('parent')
      const kids = flat.filter((p) => p.parent_number === parent).map((p) => p.number)
      const last = Math.max(0, ...kids.map((n) => Number(n.split('.').at(-1))))
      return json({
        parent_number: parent,
        number: parent ? `${parent}.${last + 1}` : `${last + 1}`,
        map_code: suggestCode(flat, parent),
      })
    }
    if (path === '/processes' && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      posts.push(body)
      const number = String(body.number)
      if (flat.some((p) => p.number === number))
        return json({ detail: 'Процесс с таким номером уже есть в перечне' }, 409)
      const code = 'map_code' in body ? body.map_code : suggestCode(flat, parentOf(number))
      const twin = flat.find(
        (p) => typeof code === 'string' && SCHEME.test(code) && p.map_code === code,
      )
      if (twin) return json({ detail: `Код ${String(code)} уже у процесса ${twin.number}` }, 409)
      const parent = flat.find((p) => p.number === parentOf(number))
      const created: ProcessNode = {
        ...flat[0],
        maturity_level: null,
        it_automation: null,
        it_systems: [],
        owner: null,
        manager: null,
        methodologist: null,
        responsible_unit: null,
        business_unit: null,
        ...fieldsOf(body),
        map_code: (code as string | null) ?? null,
        number,
        parent_number: parent?.number ?? null,
        depth: number.split('.').length,
        kind: parent ? parent.kind : String(body.kind ?? body.name),
        children: [],
      }
      const at = parent
        ? flat.indexOf(branch(parent.number).at(-1) as ProcessNode) + 1
        : flat.length
      flat = [...flat.slice(0, at), created, ...flat.slice(at)]
      return json(created, 201)
    }
    const impact = /^\/processes\/([^/]+)\/impact$/.exec(path)
    if (impact) {
      const size = branch(impact[1]).length
      return json({
        number: impact[1],
        fingerprint: fingerprint(branch(impact[1]).map((p) => p.number)),
        processes: size,
        subprocesses: size - 1,
        maturity_assessments: 1,
        it_assessments: 0,
        it_systems: 0,
        documents: 0,
        edits: 2,
        fm_rows: 0,
        risks: 0,
        flows: model.flows.filter((f) =>
          branch(impact[1]).some(
            (p) => p.number === f.source_number || p.number === f.target_number,
          ),
        ).length,
      })
    }
    if (/^\/processes\/[^/]+\/(positions|history|links|maturity\/history)$/.test(path))
      return json([])
    const one = /^\/processes\/([^/]+)$/.exec(path)
    if (one) {
      const found = flat.find((p) => p.number === one[1])
      if (!found) return json({ detail: 'Бизнес-процесс не найден' }, 404)
      if (method === 'PATCH') {
        const body = request.postDataJSON() as Record<string, unknown>
        Object.assign(found, fieldsOf(body))
        if ('trigger_flow_id' in body)
          setTrigger(found.number, body.trigger_flow_id as number | null)
        return json(out(found))
      }
      if (method === 'DELETE') {
        const numbers = branch(found.number).map((p) => p.number)
        if (url.searchParams.get('expected') !== fingerprint(numbers))
          return json({ detail: 'Состав ветки изменился' }, 409)
        const gone = new Set(branch(found.number).map((p) => p.number))
        flat = flat.filter((p) => !gone.has(p.number))
        return route.fulfill({ status: 204 })
      }
      return json(out(found))
    }
    return json({ detail: 'Не найдено' }, 404)
  })
  return calls
}

test('admin: перечень — добавить подпроцесс, править срок и триггер, удалить ветку', async ({
  page,
}) => {
  const calls = await mockEditor(page)
  await page.goto('/developer/processes')
  await page.getByRole('button', { name: 'Добавить процесс', exact: true }).click()
  const pick = page.getByRole('dialog', { name: 'Новый процесс' })
  await pick.getByLabel('Где создать').selectOption('2.2')
  await pick.getByRole('button', { name: 'Далее' }).click()

  const modal = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.2' })
  const form = modal.getByRole('form', { name: 'Новый процесс' })
  await expect(form.getByLabel('Номер')).toHaveValue('2.2.2')
  await expect(form.getByLabel('Бизнес-юнит')).toHaveValue('Застройщик')
  await form.getByLabel('Название').fill('Приёмка работ')
  await form.getByLabel('Нормативный срок').fill('3')
  await form.getByRole('button', { name: 'Создать процесс' }).click()

  // новый процесс сразу открыт и виден в перечне
  const card = page.getByRole('dialog', { name: 'Приёмка работ' })
  await expect(card).toBeVisible()
  await expect(page).toHaveURL(/process=2\.2\.2$/)
  await expect(card.getByRole('tabpanel', { name: 'Основное' })).toContainText('3 дн.')

  await card.getByRole('button', { name: 'Редактировать' }).click()
  const edit = card.getByRole('form', { name: 'Правка процесса' })
  await edit.getByLabel('Нормативный срок').fill('8')
  await edit.getByLabel('Единица срока').selectOption('hours')
  await edit.getByLabel('Триггер').fill('Поступление акта выполненных работ')
  // «Сохранить» — в подвале карточки; правка остаётся открытой, «Готово» — в просмотр (ADR-40)
  await card.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Процесс сохранён')).toBeVisible()
  await card.getByRole('button', { name: 'Готово' }).click()
  await expect(card.getByRole('tabpanel', { name: 'Основное' })).toContainText('8 ч')
  await expect(card.getByRole('tabpanel', { name: 'Основное' })).toContainText(
    'Поступление акта выполненных работ',
  )
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  const list = page.getByRole('table', { name: 'Перечень бизнес-процессов' })
  await page.getByRole('button', { name: 'Развернуть 2.2', exact: true }).click()
  await expect(
    list.getByRole('button', { name: /^Открыть карточку процесса 2\.2\.2/ }),
  ).toBeVisible()

  // ветка 2.2: процесс и два подпроцесса
  await list.getByRole('button', { name: 'Открыть карточку процесса 2.2 «Строительство»' }).click()
  const parentCard = page.getByRole('dialog', { name: 'Строительство' })
  await parentCard.getByRole('button', { name: 'Удалить' }).click()
  const confirm = page.getByRole('dialog', { name: 'Удалить процесс?' })
  await expect(confirm).toContainText('Будут удалены: процесс и 2 подпроцесса.')
  await expect(confirm).toContainText('оценки зрелости — 1')
  await confirm.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Удалено процессов: 3')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).not.toHaveURL(/process=/)
  await expect(list.getByText('Строительство')).toHaveCount(0)
  expect(calls).toEqual([
    'POST /processes',
    'PATCH /processes/2.2.2',
    `DELETE /processes/2.2?expected=${fingerprint(['2.2', '2.2.1', '2.2.2'])}`,
  ])
})

test('admin: карта — подпроцесс из карточки появляется на карте, удаление убирает его', async ({
  page,
}) => {
  await mockEditor(page)
  await page.goto('/developer/processes')
  await page.getByRole('tab', { name: 'Карта' }).click()
  await page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }).click()
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('button', { name: 'Добавить подпроцесс' }).click()
  const modal = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.2.1' })
  await expect(modal.getByLabel('Номер')).toHaveValue('2.2.1.1')
  await modal.getByLabel('Название').fill('Проверка исполнительной документации')
  await modal.getByRole('button', { name: 'Создать процесс' }).click()
  const created = page.getByRole('dialog', { name: 'Проверка исполнительной документации' })
  await expect(created).toBeVisible()
  await created.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  const node = page.getByRole('button', {
    name: 'Процесс 2.2.1.1 «Проверка исполнительной документации»',
  })
  await expect(node).toHaveCount(1)

  await node.click()
  await created.getByRole('button', { name: 'Удалить' }).click()
  const confirm = page.getByRole('dialog', { name: 'Удалить процесс?' })
  await expect(confirm).toContainText('Будет удалён процесс (подпроцессов нет).')
  await confirm.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Процесс 2.2.1.1 удалён')).toBeVisible()
  await expect(node).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }),
  ).toBeVisible()
})

test('admin: тип (корень) — карточка из перечня и с карты, удаление типа целиком', async ({
  page,
}) => {
  const calls = await mockEditor(page)
  await page.goto('/developer/processes')
  const list = page.getByRole('table', { name: 'Перечень бизнес-процессов' })

  // карта: заголовок полосы открывает карточку типа
  await page.getByRole('tab', { name: 'Карта' }).click()
  await page
    .getByRole('button', { name: 'Открыть карточку типа 2 «Основные бизнес-процессы»' })
    .click()
  const main = page.getByRole('dialog', { name: 'Основные бизнес-процессы' })
  await expect(main).toBeVisible()
  await expect(page).toHaveURL(/process=2$/)
  await main.getByRole('button', { name: 'Редактировать' }).click()
  await expect(main.getByRole('form', { name: 'Правка процесса' })).toContainText(
    'Переименование не меняет тип у процессов ветки; тип меняется через Excel',
  )
  await main.getByRole('button', { name: 'Готово' }).click()
  await main.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(main).toBeHidden()

  // перечень: название типа открывает карточку; удаление — тип и вся ветка
  await page.getByRole('tab', { name: 'Перечень' }).click()
  await list
    .getByRole('button', { name: 'Открыть карточку процесса 3 «Обеспечивающие бизнес-процессы»' })
    .click()
  const card = page.getByRole('dialog', { name: 'Обеспечивающие бизнес-процессы' })
  await expect(card.getByRole('button', { name: 'Добавить подпроцесс' })).toBeVisible()
  await card.getByRole('button', { name: 'Удалить' }).click()
  const confirm = page.getByRole('dialog', { name: 'Удалить процесс?' })
  await expect(confirm).toContainText('3 «Обеспечивающие бизнес-процессы»')
  await expect(confirm).toContainText('Будут удалены: процесс и 2 подпроцесса.')
  await confirm.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Удалено процессов: 3')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(list.getByText('Обеспечивающие бизнес-процессы')).toHaveCount(0)
  await expect(
    list.getByRole('button', { name: 'Открыть карточку процесса 2 «Основные бизнес-процессы»' }),
  ).toBeVisible()
  expect(calls).toEqual([`DELETE /processes/3?expected=${fingerprint(['3', '3.1', '3.1.1'])}`])
})

test('гость: без «Добавить процесс», правки и удаления; «Выгрузить Excel» скачивает карту', async ({
  page,
}) => {
  const calls = await mockEditor(page, VIEWER)
  await page.goto('/developer/processes')
  await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить процесс' })).toHaveCount(0)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить Excel' }).click()
  expect((await downloadPromise).suggestedFilename()).toBe('Карта_процессов-05122026.xlsx')

  await page.getByRole('tab', { name: 'Карта' }).click()
  await expect(page.getByRole('button', { name: 'Добавить процесс' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Выгрузить Excel' })).toBeVisible()
  await page.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }).click()
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(card).toBeVisible()
  for (const name of ['Редактировать', 'Добавить подпроцесс', 'Удалить'])
    await expect(card.getByRole('button', { name })).toHaveCount(0)
  expect(calls).toEqual([])
})

// ── Спринт 35: входы и выходы процессов (ADR-25) ────────────────────────────────────────────

const RECEIPT = 'Получение «Градостроительный план участка» от Д.1.1 · Поиск земельных участков'

test('admin: связи — выход в карточке источника виден входом у получателя; вход — триггер в карточке, перечне и на карте', async ({
  page,
}) => {
  const calls = await mockEditor(page)
  await mockPrefs(page)
  await page.goto('/developer/processes?process=2.1.1')
  const source = page.getByRole('dialog', { name: 'Поиск земельных участков' })
  // кнопки вкладки — в режиме правки карточки (ADR-40)
  await source.getByRole('button', { name: 'Редактировать' }).click()
  await source.getByRole('tab', { name: 'Входы и выходы' }).click()
  const outputs = source.getByRole('tabpanel', { name: 'Входы и выходы' })
  await expect(outputs.getByText('Выходов нет')).toBeVisible()
  // новый выход сразу передаётся процессу 2.2.1 (не последователь — «Другой процесс»)
  await outputs.getByRole('button', { name: '+ Выход' }).click()
  const modal = page.getByRole('dialog', { name: 'Новый выход · 2.1.1' })
  await expect(modal.getByText('Последователей нет')).toBeVisible()
  await modal.getByLabel('Название').fill('Градостроительный план участка')
  await pickProcess(modal, 'Другой процесс (необязательно)', '2.2.1')
  await modal.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.getByText('Выход добавлен')).toBeVisible()
  await expect(modal).toBeHidden()
  const output = outputs.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li')
  await expect(output).toContainText('Градостроительный план участка→ Д.9* — Технический надзор')
  // примечание передачи — в окне передачи
  await output
    .getByRole('button', {
      name: 'Изменить передачу «Градостроительный план участка» → Д.9* — Технический надзор',
    })
    .click()
  const transfer = page.getByRole('dialog', { name: 'Последователь процесса · 2.1.1' })
  await transfer.getByLabel('Примечание').fill('Передаётся после экспертизы участка')
  await transfer.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Связь сохранена')).toBeVisible()
  await expect(output).toContainText('Передаётся после экспертизы участка')

  // такой же выход ещё раз — 409 под «Название», окно остаётся
  await outputs.getByRole('button', { name: '+ Выход' }).click()
  await modal.getByLabel('Название').fill('градостроительный план участка')
  await modal.getByRole('button', { name: 'Добавить' }).click()
  await expect(modal.getByLabel('Название')).toHaveAccessibleDescription('Такой выход уже есть')
  await modal.getByRole('button', { name: 'Отмена' }).click()
  await expect(output).toHaveCount(1)

  // получатель открывается из чипа выхода: там это вход от предшественника
  await output.getByRole('button', { name: 'Д.9* — Технический надзор', exact: true }).click()
  const target = page.getByRole('dialog', { name: 'Технический надзор' })
  await expect(page).toHaveURL(/process=2\.2\.1$/)
  await target.getByRole('tab', { name: 'Входы и выходы' }).click()
  const input = target
    .getByRole('tabpanel', { name: 'Входы и выходы' })
    .getByRole('list', { name: 'Входы', exact: true })
    .locator(':scope > li')
  await expect(input).toContainText('Градостроительный план участка')
  await expect(
    input.getByRole('button', { name: 'Д.1.1 — Поиск земельных участков', exact: true }),
  ).toBeVisible()
  await expect(input.getByText('Запускает процесс')).toHaveCount(0)

  // вход — запуск процесса: выбор в форме правки, текст триггера остаётся уточнением
  await target.getByRole('button', { name: 'Редактировать' }).click()
  await target.getByRole('tab', { name: 'Основное' }).click()
  const edit = target.getByRole('form', { name: 'Правка процесса' })
  await expect(edit.getByLabel('Триггер')).toBeVisible()
  await edit.getByLabel('Запуск процесса').selectOption({ label: RECEIPT })
  await expect(edit.getByLabel('Уточнение триггера')).toHaveValue(/^Поступление заявки/)
  await target.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Процесс сохранён')).toBeVisible()
  await target.getByRole('button', { name: 'Готово' }).click()
  await expect(target.getByRole('tabpanel', { name: 'Основное' })).toContainText(
    `${RECEIPT} — Поступление заявки`,
  )
  await target.getByRole('tab', { name: 'Входы и выходы' }).click()
  await expect(input.getByText('Запускает процесс')).toBeVisible()
  await target.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  // карта: поле «Триггер» в подробностях карточки
  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  await expect(
    page
      .getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' })
      .locator('[data-field="Триггер"]'),
  ).toContainText('Получение')

  // перечень: столбец «Триггер» (скрыт по умолчанию)
  await page.getByRole('tab', { name: 'Перечень' }).click()
  await page.getByRole('button', { name: /^Столбцы/ }).click()
  await page
    .getByRole('dialog', { name: 'Столбцы' })
    .getByRole('checkbox', { name: 'Триггер' })
    .check()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Развернуть 2.2', exact: true }).click()
  await expect(
    page.getByRole('table', { name: 'Перечень бизнес-процессов' }).getByText(RECEIPT),
  ).toBeVisible()
  expect(calls).toEqual([
    'POST /process-model/outputs',
    expect.stringMatching(/^PATCH \/process-model\/flows\/\d+$/),
    'POST /process-model/outputs',
    'PATCH /processes/2.2.1',
  ])
  // названия выходов и связей не попадают в адрес страницы
  expect(decodeURIComponent(page.url())).not.toContain('Градостроительный')
})

test('admin: связи — правка, перенос запуска на другой вход, удаление; удаление процесса оставляет разрыв', async ({
  page,
}) => {
  const calls = await mockEditor(page, ADMIN, [], processFlowsFixture(), processOutputsFixture())
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  // правка связей — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const panel = card.getByRole('tabpanel', { name: 'Входы и выходы' })
  // входы по источникам: предшественник 2.1.1, разрыв 4.7, внешняя сторона, без источника
  const inputs = panel.getByRole('list', { name: 'Входы', exact: true }).locator(':scope > li')
  await expect(inputs).toHaveCount(4)
  await expect(inputs.nth(0).getByText('Запускает процесс')).toBeVisible()
  await expect(inputs.nth(1)).toContainText('нет в перечне')

  // запуск переносится на другой вход одним действием
  await panel
    .getByRole('button', { name: 'Изменить вход «Акт скрытых работ» от Синт-Подрядчик' })
    .click()
  const modal = page.getByRole('dialog', { name: 'Предшественник процесса · 2.2.1' })
  await expect(modal.getByLabel('Внешняя сторона')).toHaveValue('Синт-Подрядчик')
  await modal.getByRole('button', { name: 'Ещё' }).click()
  await modal.getByRole('checkbox', { name: 'Запускает процесс' }).check()
  await modal.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Связь сохранена')).toBeVisible()
  await expect(inputs.nth(2).getByText('Запускает процесс')).toBeVisible()
  await expect(inputs.nth(0).getByText('Запускает процесс')).toHaveCount(0)
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('tab', { name: 'Основное' }).click()
  await expect(card.getByRole('tabpanel', { name: 'Основное' })).toContainText(
    'Получение «Акт скрытых работ» от Синт-Подрядчик',
  )

  // связь с разрывом удаляется целиком
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  await panel.getByRole('button', { name: 'Удалить связь с 4.7' }).click()
  const confirm = page.getByRole('dialog', { name: 'Удалить связь?' })
  await expect(confirm).toContainText('«4.7»')
  await confirm.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Связь удалена')).toBeVisible()
  await expect(inputs).toHaveCount(3)

  // удаление процесса (в просмотре): связи остаются, конец помечается «нет в перечне»
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Удалить', exact: true }).click()
  const remove = page.getByRole('dialog', { name: 'Удалить процесс?' })
  await expect(remove).toContainText('Связи: 5 — останутся, конец будет помечен «нет в перечне».')
  await remove.getByRole('button', { name: 'Удалить' }).click()
  await expect(page.getByText('Процесс 2.2.1 удалён')).toBeVisible()
  await page.goto('/developer/processes?process=2.1.1')
  const source = page.getByRole('dialog', { name: 'Поиск земельных участков' })
  await source.getByRole('tab', { name: 'Входы и выходы' }).click()
  const output = source.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li')
  await expect(output).toContainText('Градостроительный план участка→ 2.2.1 · нет в перечне')
  expect(calls).toEqual([
    'PATCH /process-model/flows/2',
    'DELETE /process-model/links/4.7/2.2.1',
    `DELETE /processes/2.2.1?expected=${fingerprint(['2.2.1'])}`,
  ])
})

test('гость: входы и выходы видны, кнопок добавления, правки и удаления нет', async ({ page }) => {
  await mockEditor(page, VIEWER, [], processFlowsFixture(), processOutputsFixture())
  await page.goto('/developer/processes?process=2.2.1')
  const card = page.getByRole('dialog', { name: 'Технический надзор' })
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  const panel = card.getByRole('tabpanel', { name: 'Входы и выходы' })
  await expect(
    panel.getByRole('list', { name: 'Входы', exact: true }).locator(':scope > li'),
  ).toHaveCount(4)
  await expect(
    panel.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li'),
  ).toHaveCount(2)
  await expect(
    panel.getByRole('list', { name: 'Выходы', exact: true }).getByText('Синт-Заказчик'),
  ).toBeVisible()
  await expect(
    card.getByRole('button', { name: /^(\+|Добавить|Изменить|Удалить|Передать|Переименовать)/ }),
  ).toHaveCount(0)
  // распределение — только чтение
  const matrix = card.getByRole('region', { name: 'Распределение выходов' })
  await expect(matrix.getByRole('checkbox').first()).toBeDisabled()
  await expect(matrix.getByRole('button')).toHaveCount(0)
  // процесс на другой стороне открывается и у гостя
  await panel.getByRole('button', { name: 'Ш.1 — Подбор персонала', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Подбор персонала' })).toBeVisible()
})

/** Отчёт загрузки: все поля (ADR-23), по умолчанию пусто. */
const report = (extra: Partial<ProcessReport> = {}): ProcessReport => ({
  new: [],
  removed: [],
  changed: [],
  unchanged: 0,
  errors: [],
  edits_kept: [],
  kept_columns: [],
  roles_text_only: [],
  warnings: [],
  orphans: [],
  flows: flowsReport(),
  control_points: pointsReport(),
  conditions: conditionsReport(),
  stages: stagesReport(),
  roles: rolesReport(),
  ...extra,
})

test('admin: «Загрузки» — скачать карту, предпросмотр с удалениями, подтверждение и применение', async ({
  page,
}) => {
  const uploads: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(ADMIN)
    if (path === '/me/ui-preferences') return json([])
    if (path === '/imports/org' || path === '/imports/processes')
      return request.method() === 'GET' ? json([]) : route.fallback()
    return json({ detail: 'Не найдено' }, 404)
  })
  await page.route('**/api/v1/imports/processes?**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const dryRun = params.get('dry_run') === 'true'
    uploads.push(dryRun ? 'dry_run=true' : `dry_run=false confirm=${params.get('confirm_removed')}`)
    const result: ProcessImportResult = {
      id: dryRun ? null : 7,
      file_name: 'карта.xlsx',
      rows_count: 30,
      created_at: '2026-12-05T10:00:00Z',
      dry_run: dryRun,
      // отпечаток удаляемых процессов и связей (спринт 35)
      removed_fingerprint: dryRun ? 'cccc666677778888' : null,
      report: dryRun
        ? report({
            removed: [
              { number: '3.1', name: 'Управление персоналом' },
              { number: '3.1.1', name: 'Подбор персонала' },
            ],
            changed: [{ number: '2.2.1', name: 'Технический надзор', fields: ['trigger'] }],
            unchanged: 9,
            kept_columns: ['duration_value', 'duration_unit'],
            flows: flowsReport({
              sheet: true,
              applied: true,
              added: 2,
              unchanged: 4,
              removed: 1,
              breaks: 1,
              removed_items: [{ id: 5, source_number: '2.2.1', target_number: '3.1.1' }],
              warnings: [{ row: 6, code: 'flow_break', number: '3.1.1' }],
            }),
          })
        : report({ unchanged: 11 }),
    }
    return route.fulfill({ status: dryRun ? 200 : 201, json: result })
  })
  await page.route('**/api/v1/processes/export/xlsx', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Карта_процессов-05122026.xlsx')}`,
      },
      body: Buffer.from('PK'),
    }),
  )
  await page.goto('/developer/imports')
  const downloadPromise = page.waitForEvent('download')
  await page
    .getByRole('region', { name: 'Карта бизнес-процессов' })
    .getByRole('button', { name: 'Скачать шаблон' })
    .click()
  expect((await downloadPromise).suggestedFilename()).toBe('Карта_процессов-05122026.xlsx')

  await page.getByLabel('Файл: Карта бизнес-процессов').setInputFiles({
    name: 'карта.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const preview = page.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' })
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('Изменения ещё не применены')
  await expect(preview.getByText('изменено: Триггер')).toBeVisible()
  await expect(preview).toContainText(
    'Нет в файле — значения сохранены: Нормативный срок, Единица срока.',
  )
  // лист «Входы и выходы»: числа, удаляемые связи и предупреждение о разрыве — без названий
  const flows = preview.getByRole('region', { name: 'Входы и выходы' })
  await expect(flows).toContainText('Добавлено: 2 · обновлено: 0 · удалено: 1 · разрывов: 1')
  await expect(flows.getByRole('list', { name: 'Удаляемые связи' })).toContainText('2.2.1 → 3.1.1')
  await expect(flows).toContainText('Процесса 3.1.1 нет в перечне')
  await expect(preview).toContainText('Будут удалены 2 процесса')
  await expect(preview).toContainText('Будут удалены связи процессов: 1')
  const apply = preview.getByRole('button', { name: 'Применить' })
  await expect(apply).toBeDisabled()
  await preview.getByRole('checkbox', { name: 'Подтверждаю удаление' }).check()
  await apply.click()
  await expect(page.getByText('Отчёт сверки процессов: карта.xlsx')).toBeVisible()
  await expect(preview).toBeHidden()
  expect(uploads).toEqual(['dry_run=true', 'dry_run=false confirm=cccc666677778888'])
})

test('admin: «Загрузки» — удаляются только выходы: строка подтверждения и применение', async ({
  page,
}) => {
  const uploads: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(ADMIN)
    if (path === '/me/ui-preferences') return json([])
    if (path === '/imports/org' || path === '/imports/processes')
      return request.method() === 'GET' ? json([]) : route.fallback()
    return json({ detail: 'Не найдено' }, 404)
  })
  await page.route('**/api/v1/imports/processes?**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const dryRun = params.get('dry_run') === 'true'
    uploads.push(dryRun ? 'dry_run=true' : `dry_run=false confirm=${params.get('confirm_removed')}`)
    const result: ProcessImportResult = {
      id: dryRun ? null : 9,
      file_name: 'карта.xlsx',
      rows_count: 30,
      created_at: '2026-12-05T10:00:00Z',
      dry_run: dryRun,
      removed_fingerprint: dryRun ? 'dddd999900001111' : null,
      report: report({
        unchanged: 11,
        flows: flowsReport({
          sheet: true,
          applied: true,
          outputs_removed: 2,
          outputs_unused: 1,
          removed_outputs: [
            { id: 21, process_number: '2.2.1' },
            { id: 22, process_number: '3.1.1' },
          ],
        }),
      }),
    }
    return route.fulfill({ status: dryRun ? 200 : 201, json: result })
  })
  await page.goto('/developer/imports')
  await page.getByLabel('Файл: Карта бизнес-процессов').setInputFiles({
    name: 'карта.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const preview = page.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' })
  await expect(preview).toContainText('Будут удалены выходы: 2')
  await expect(preview.getByRole('list', { name: 'Процессы с удаляемыми выходами' })).toContainText(
    '3.1.1',
  )
  const apply = preview.getByRole('button', { name: 'Применить' })
  await expect(apply).toBeDisabled()
  await preview.getByRole('checkbox', { name: 'Подтверждаю удаление' }).check()
  await apply.click()
  await expect(page.getByText('Отчёт сверки процессов: карта.xlsx')).toBeVisible()
  expect(uploads).toEqual(['dry_run=true', 'dry_run=false confirm=dddd999900001111'])
})

test('admin: «Загрузки» — карта изменилась после предпросмотра (409): предпросмотр заново, подтверждение снова', async ({
  page,
}) => {
  const uploads: string[] = []
  const removed = [
    { number: '3.1', name: 'Управление персоналом' },
    { number: '3.1.1', name: 'Подбор персонала' },
  ]
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(ADMIN)
    if (path === '/me/ui-preferences') return json([])
    if (path === '/imports/org' || path === '/imports/processes')
      return request.method() === 'GET' ? json([]) : route.fallback()
    return json({ detail: 'Не найдено' }, 404)
  })
  await page.route('**/api/v1/imports/processes?**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const dryRun = params.get('dry_run') === 'true'
    uploads.push(dryRun ? 'dry_run' : `confirm_removed=${params.get('confirm_removed')}`)
    const previews = uploads.filter((u) => u === 'dry_run').length
    // первое применение: пока смотрели предпросмотр, в карте появился 3.1.2
    if (!dryRun && uploads.length === 2)
      return route.fulfill({
        status: 409,
        json: {
          detail:
            'Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — повторите предпросмотр',
        },
      })
    const result: ProcessImportResult = {
      id: dryRun ? null : 8,
      file_name: 'карта.xlsx',
      rows_count: 28,
      created_at: '2026-12-05T10:00:00Z',
      dry_run: dryRun,
      removed_fingerprint: dryRun
        ? previews === 1
          ? 'aaaa000011112222'
          : 'bbbb333344445555'
        : null,
      report: dryRun
        ? report({
            removed:
              previews === 1
                ? removed
                : [...removed, { number: '3.1.2', name: 'Адаптация персонала' }],
            unchanged: 26,
          })
        : report({ unchanged: 26 }),
    }
    return route.fulfill({ status: dryRun ? 200 : 201, json: result })
  })
  await page.goto('/developer/imports')
  await page.getByLabel('Файл: Карта бизнес-процессов').setInputFiles({
    name: 'карта.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('PK'),
  })
  const preview = page.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' })
  await expect(preview).toContainText('Будут удалены 2 процесса')
  const confirm = preview.getByRole('checkbox', { name: 'Подтверждаю удаление' })
  await confirm.check()
  await preview.getByRole('button', { name: 'Применить' }).click()

  await expect(preview.getByRole('alert')).toHaveText(
    'Карта изменилась после предпросмотра — проверьте изменения и подтвердите снова',
  )
  await expect(preview).toContainText('Будут удалены 3 процесса')
  await expect(preview.getByText('3.1.2 Адаптация персонала')).toBeVisible()
  await expect(confirm).not.toBeChecked()
  await expect(preview.getByRole('button', { name: 'Применить' })).toBeDisabled()
  await expect(
    page.getByText(
      'Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — повторите предпросмотр',
    ),
  ).toHaveCount(0)

  await confirm.check()
  await preview.getByRole('button', { name: 'Применить' }).click()
  await expect(page.getByText('Отчёт сверки процессов: карта.xlsx')).toBeVisible()
  await expect(preview).toBeHidden()
  expect(uploads).toEqual([
    'dry_run',
    'confirm_removed=aaaa000011112222',
    'dry_run',
    'confirm_removed=bbbb333344445555',
  ])
})

// ── Спринт 34: «+» на карте и в перечне, индекс процесса (ADR-24) ─────────────────────────

test('admin: «+» на карте (тип, колонка, карточка) и в перечне — форма с родителем, номер и код', async ({
  page,
}) => {
  const posts: Array<Record<string, unknown>> = []
  await mockEditor(page, ADMIN, posts)
  await page.goto('/developer/processes')
  await page.getByRole('tab', { name: 'Карта' }).click()

  // шапка типа: процесс в типе — следующая цифра и свободная буква
  await page
    .getByRole('button', { name: 'Добавить процесс в тип «Основные бизнес-процессы»' })
    .click()
  const inType = page.getByRole('dialog', {
    name: 'Новый процесс в типе «Основные бизнес-процессы»',
  })
  await expect(inType.getByLabel('Номер')).toHaveValue('2.3')
  await expect(inType.getByLabel('Код по карте')).toHaveValue('Б')
  await expect(inType.getByText('Свободная буква')).toBeVisible()
  await inType.getByLabel('Название').fill('Сервис для жителей')
  await inType.getByRole('button', { name: 'Создать процесс' }).click()
  const service = page.getByRole('dialog', { name: 'Сервис для жителей' })
  // шапка — индекс по карте и название, номер — служебной строкой (спринт 51)
  await expect(service.getByRole('heading', { level: 2 })).toHaveText('Б Сервис для жителей')
  await expect(service).toContainText('Номер процесса 2.3')
  await expect(page).toHaveURL(/process=2\.3$/)
  await service.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  // заголовок новой колонки: подпроцесс по коду родителя
  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  await page.getByRole('button', { name: 'Добавить подпроцесс к Б «Сервис для жителей»' }).click()
  const sub = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.3' })
  await expect(sub.getByLabel('Номер')).toHaveValue('2.3.1')
  await expect(sub.getByLabel('Код по карте')).toHaveValue('Б.1')
  await expect(sub.getByText('По родителю Б', { exact: true })).toBeVisible()
  await sub.getByLabel('Название').fill('Приём обращений')
  await sub.getByRole('button', { name: 'Создать процесс' }).click()
  const intake = page.getByRole('dialog', { name: 'Приём обращений' })
  // шапка — индекс по карте и название, номер — служебной строкой (спринт 51)
  await expect(intake.getByRole('heading', { level: 2 })).toHaveText('Б.1 Приём обращений')
  await expect(intake).toContainText('Номер процесса 2.3.1')
  await expect(page).toHaveURL(/process=2\.3\.1$/)
  await intake.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  // карточка подпроцесса: «+» не открывает саму карточку
  await page
    .getByRole('button', { name: 'Добавить подпроцесс к Д.1.1 «Поиск земельных участков»' })
    .click()
  const deep = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.1.1' })
  await expect(page.getByRole('dialog', { name: 'Поиск земельных участков' })).toHaveCount(0)
  await expect(deep.getByLabel('Номер')).toHaveValue('2.1.1.2')
  await expect(deep.getByLabel('Код по карте')).toHaveValue('Д.1.1.2')
  await deep.getByLabel('Название').fill('Анализ градостроительной документации')
  await deep.getByRole('button', { name: 'Создать процесс' }).click()
  const analysis = page.getByRole('dialog', { name: 'Анализ градостроительной документации' })
  // шапка — индекс по карте и название, номер — служебной строкой (спринт 51)
  await expect(analysis.getByRole('heading', { level: 2 })).toHaveText(
    'Д.1.1.2 Анализ градостроительной документации',
  )
  await expect(analysis).toContainText('Номер процесса 2.1.1.2')
  await analysis.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

  // перечень: код родителя не по схеме — ввести вручную; дубль — 409 под полем
  await page.getByRole('tab', { name: 'Перечень' }).click()
  await page.getByRole('button', { name: 'Добавить подпроцесс к 2.2', exact: true }).click()
  const manual = page.getByRole('dialog', { name: 'Новый подпроцесс · 2.2' })
  await expect(manual.getByLabel('Номер')).toHaveValue('2.2.2')
  await expect(manual.getByText('Код родителя не по схеме — укажите вручную')).toBeVisible()
  const code = manual.getByLabel('Код по карте')
  await expect(code).toHaveValue('')
  await manual.getByLabel('Название').fill('Приёмка работ')
  await code.fill('Д.1')
  await manual.getByRole('button', { name: 'Создать процесс' }).click()
  await expect(code).toHaveAccessibleDescription(/Код Д\.1 уже у процесса 2\.1/)
  await expect(code).toBeFocused()
  await code.fill('Д.7')
  await manual.getByRole('button', { name: 'Создать процесс' }).click()
  const accepted = page.getByRole('dialog', { name: 'Приёмка работ' })
  await expect(accepted.getByRole('heading', { level: 2 })).toHaveText('Д.7 Приёмка работ')
  await expect(accepted).toContainText('Номер процесса 2.2.2')

  // код не трогали — ключа нет (подставил сервер); введённый — уходит как есть
  expect(posts.map((b) => [b.number, 'map_code' in b ? b.map_code : 'сервер'])).toEqual([
    ['2.3', 'сервер'],
    ['2.3.1', 'сервер'],
    ['2.1.1.2', 'сервер'],
    ['2.2.2', 'Д.1'],
    ['2.2.2', 'Д.7'],
  ])
})

test('гость: на карте и в перечне нет «+»; PDF карты администратора — без кнопок «+»', async ({
  page,
  browser,
}) => {
  await mockEditor(page, VIEWER)
  await page.goto('/developer/processes')
  await expect(page.getByRole('table', { name: 'Перечень бизнес-процессов' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: /^Добавить (процесс в тип|подпроцесс к)/ }),
  ).toHaveCount(0)
  await page.getByRole('tab', { name: 'Карта' }).click()
  await expect(page.getByRole('region', { name: /^Полоса/ })).toHaveCount(3)
  await expect(page.locator('[data-add]')).toHaveCount(0)

  // admin: «+» на экране есть, в SVG листов PDF (скрытый узел на время выгрузки) — нет
  const admin = await browser.newPage()
  await mockEditor(admin)
  await admin.goto('/developer/processes')
  await admin.getByRole('tab', { name: 'Карта' }).click()
  // на каждом процессе: шапка типа, заголовок колонки, карточка
  await expect(admin.locator('[data-add]')).toHaveCount(flattenTree(processTreeFixture()).length)
  await admin.evaluate(() => {
    const seen: Array<{ processes: number; adds: number; toggles: number }> = []
    ;(window as unknown as { pdfSheets: typeof seen }).pdfSheets = seen
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          // лист PDF: SVG в скрытом узле за левым краем окна (withOffscreenHost)
          if (node instanceof SVGSVGElement && node.parentElement?.style.left === '-100000px')
            seen.push({
              processes: node.querySelectorAll('[data-process]').length,
              adds: node.querySelectorAll('[data-add], [role="button"]').length,
              toggles: node.querySelectorAll('[data-toggle]').length,
            })
    }).observe(document.body, { childList: true, subtree: true })
  })
  const { bytes } = await downloadPdf(admin)
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  const sheets = await admin.evaluate(
    () => (window as unknown as { pdfSheets: unknown[] }).pdfSheets,
  )
  expect(sheets.length).toBeGreaterThan(0)
  for (const sheet of sheets as Array<{ processes: number; adds: number; toggles: number }>) {
    expect(sheet.processes).toBeGreaterThan(0)
    expect(sheet.adds).toBe(0)
    expect(sheet.toggles).toBe(0)
  }
  await admin.close()
})

// ── Спринт 34: компактная карточка и форма (ADR-24) ─────────────────────────────────────────

const FULL = '2.2.1'

/** Процесс со всеми полями (синтетика: должности и «Синт-…»), три оценки, три документа. */
function fullTree(): ProcessNode[] {
  const tree = processTreeFixture()
  const p = flattenTree(tree).find((n) => n.number === FULL) as ProcessNode
  Object.assign(p, {
    map_code: 'Д.9',
    responsible_unit: 'Департамент технического надзора',
    direction: 'Строительство жилых комплексов',
    owner: 'Главный инженер — Синт-Петрова А.С.',
    owner_key: 'tn-chief',
    manager: 'Руководитель направления — Синт-Орлов Б.В.',
    manager_key: 'tn-lead',
    methodologist: 'Инспектор — вакансия',
    methodologist_key: 'tn-inspector',
    it_level: 'Высокий',
    duration_value: 5,
    duration_unit: 'workdays',
    trigger: 'Поступление заявки на технический надзор от проектного офиса',
    // запускающий вход (спринт 35): триггер — «Получение «…» от …» с уточнением
    trigger_input: {
      flow_id: 1,
      name: 'Градостроительный план участка',
      source_number: '2.1.1',
      source_name: 'Поиск земельных участков',
      source_map_code: 'Д.1.1',
      source_text: null,
    },
    note: 'Процесс выполняется по регламенту технического надзора, версия 2.0',
    maturity_level: 3,
    it_automation: 3,
    it_systems: [ERP, EDMS],
    roles_meta: [
      {
        role: 'owner',
        key: 'tn-chief',
        keys: ['tn-chief'],
        position: 'Главный инженер',
        in_orgchart: true,
        vacant: false,
        via_person: 'Синт-Петрова А.С.',
        via_at: '2026-10-23T10:15:00+03:00',
      },
      {
        role: 'manager',
        key: 'tn-lead',
        keys: ['tn-lead'],
        position: 'Руководитель направления',
        in_orgchart: true,
        vacant: false,
      },
      {
        role: 'methodologist',
        key: 'tn-inspector',
        keys: ['tn-inspector'],
        position: 'Инспектор',
        in_orgchart: true,
        vacant: true,
      },
    ],
  })
  return tree
}

const assessedAt = (day: number) => `2026-0${day}-15T10:00:00+03:00`

const MATURITY_3: Assessment[] = [1, 2, 3].map((level, i) => ({
  number: FULL,
  level,
  level_name: LEVELS[level].name,
  comment: `Оценка по итогам аудита процесса, этап ${i + 1}`,
  assessed_by: 'hr.lead',
  assessed_at: assessedAt(i + 7),
}))

const IT_3: ItHistoryItem[] = [2, 3, 3].map((automation, i) => ({
  number: FULL,
  automation,
  automation_name: IT_METHODOLOGY.levels[automation - 1].name,
  zone: IT_METHODOLOGY.levels[automation - 1].zone,
  comment: `Реестры и предписания в учётных системах, этап ${i + 1}`,
  assessed_by: 'hr.lead',
  assessed_at: assessedAt(i + 7),
}))

const LINKS_3 = [
  ...processLinksFixture(),
  {
    id: 3,
    kind: 'normative' as const,
    title: 'Положение о строительном контроле',
    url: 'https://docs.example.ru/polozhenie-sk',
    created_at: '2026-10-22T09:10:00+03:00',
  },
]

const FULL_POSITIONS = [
  {
    key: 'tn-chief',
    name: 'Главный инженер',
    department: 'Технический надзор',
    block: null,
    role: 'owner',
  },
  {
    key: 'tn-lead',
    name: 'Руководитель направления',
    department: 'Технический надзор',
    block: 'Блок А',
    role: 'participant',
  },
  {
    key: 'tn-inspector',
    name: 'Инспектор',
    department: 'Технический надзор',
    block: 'Блок А',
    role: 'participant',
  },
]

/** Карточка процесса со всеми полями: admin видит формы оценок и документов. */
async function mockFullCard(page: Page) {
  const tree = fullTree()
  const flat = flattenTree(tree)
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(ADMIN)
    if (path === '/me/ui-preferences') return json([])
    if (path === '/maturity/levels') return json(LEVELS)
    if (path === '/maturity/it/levels') return json(IT_METHODOLOGY)
    if (path === '/it-systems') return json(systemsFixture())
    if (path === '/orgchart/positions-tree') return json(positionsTreeFixture())
    if (path === '/processes/tree') return json(tree)
    // четыре входа и два выхода процесса (спринт 35)
    if (path === '/process-model')
      return json({ flows: processFlowsFixture(), outputs: processOutputsFixture() })
    if (path === '/processes/next-number') {
      const parent = url.searchParams.get('parent')
      return json(
        parent
          ? { parent_number: parent, number: `${parent}.1`, map_code: 'Д.9.1' }
          : { parent_number: null, number: '4', map_code: null },
      )
    }
    if (path === `/processes/${FULL}/positions`) return json(FULL_POSITIONS)
    if (path === `/processes/${FULL}/maturity/history`) return json(MATURITY_3)
    if (path === `/processes/${FULL}/it/history`) return json(IT_3)
    if (path === `/processes/${FULL}/links`) return json(LINKS_3)
    if (path === `/processes/${FULL}/history`) return json(processEditsFixture())
    const one = /^\/processes\/([^/]+)$/.exec(path)
    const found = one && flat.find((p) => p.number === one[1])
    if (found) return json(found)
    return json({ detail: 'Не найдено' }, 404)
  })
}

test.describe('1440×900: карточка и форма процесса без прокрутки окна', () => {
  test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } })

  test('вкладки «Основное», «Зрелость», «ИТ», «Документы», форма связи, правки и создания', async ({
    page,
  }) => {
    await mockFullCard(page)
    await page.goto(`/developer/processes?process=${FULL}`)
    const card = page.getByRole('dialog', { name: 'Технический надзор' })
    // Замер — по установившейся раскладке: сразу после открытия окна под нагрузкой
    // бывает кадр с переносом подписей, поэтому проверка повторяется.
    const fits = async (dialog: typeof card, what: string) => {
      let size = { scroll: 0, client: 0 }
      await expect(async () => {
        size = await dialog.evaluate((el) => ({
          scroll: el.scrollHeight,
          client: el.clientHeight,
        }))
        expect(size.scroll, what).toBeLessThanOrEqual(size.client + 1)
      }).toPass({ timeout: 2000 })
      console.log(`[замер] ${what}: высота содержимого ${size.scroll}, окна ${size.client}`)
    }

    const main = card.getByRole('tabpanel', { name: 'Основное' })
    await expect(main.getByRole('list', { name: 'Участники' }).getByRole('listitem')).toHaveCount(2)
    await expect(main).toContainText('выбрано через Синт-Петрова А.С.')
    await expect(main).toContainText(`${RECEIPT} — Поступление заявки на технический надзор`)
    await fits(card, 'Основное')

    // вкладки с кнопками и формами — в режиме правки карточки (ADR-40)
    await card.getByRole('button', { name: 'Редактировать' }).click()
    await card.getByRole('tab', { name: 'Входы и выходы' }).click()
    const flows = card.getByRole('tabpanel', { name: 'Входы и выходы' })
    await expect(
      flows.getByRole('list', { name: 'Входы', exact: true }).locator(':scope > li'),
    ).toHaveCount(4)
    await expect(
      flows.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li'),
    ).toHaveCount(2)
    await expect(card.getByRole('region', { name: 'Распределение выходов' })).toBeVisible()
    // спринт 43: с группами входов, выходами и распределением вкладка выше окна —
    // прокручивается внутри карточки, как «История правок»; форма связи — без прокрутки
    await flows.getByRole('button', { name: '+ Предшественник' }).click()
    const flowForm = page.getByRole('dialog', { name: 'Новый предшественник · 2.2.1' })
    await expect(flowForm.getByLabel('Процесс-источник')).toBeVisible()
    await fits(flowForm, 'форма связи')
    await flowForm.getByRole('button', { name: 'Отмена' }).click()

    await card.getByRole('tab', { name: 'Зрелость' }).click()
    const maturity = card.getByRole('tabpanel', { name: 'Зрелость' })
    await expect(
      maturity.getByRole('region', { name: 'История оценок' }).getByRole('listitem'),
    ).toHaveCount(3)
    await fits(card, 'Зрелость')

    await card.getByRole('tab', { name: 'ИТ' }).click()
    const it = card.getByRole('tabpanel', { name: 'ИТ' })
    await expect(
      it.getByRole('region', { name: 'История ИТ-оценок' }).getByRole('listitem'),
    ).toHaveCount(3)
    await expect(it.getByRole('radio', { name: '3 Средний' })).toBeChecked()
    await fits(card, 'ИТ')

    await card.getByRole('tab', { name: 'Документы' }).click()
    const docs = card.getByRole('tabpanel', { name: 'Документы' })
    await expect(docs.getByRole('link')).toHaveCount(3)
    await fits(card, 'Документы')

    await card.getByRole('tab', { name: 'Основное' }).click()
    await expect(card.getByRole('form', { name: 'Правка процесса' })).toBeVisible()
    // запускающий вход выбран, текст триггера — уточнение
    await expect(card.getByLabel('Запуск процесса')).toHaveValue('1')
    await expect(card.getByLabel('Уточнение триггера')).toBeVisible()
    await fits(card, 'форма правки')
    await card.getByRole('button', { name: 'Готово' }).click()

    await card.getByRole('button', { name: 'Добавить подпроцесс' }).click()
    const sub = page.getByRole('dialog', { name: `Новый подпроцесс · ${FULL}` })
    await expect(sub.getByLabel('Код по карте')).toHaveValue('Д.9.1')
    await expect(sub.getByText('По родителю Д.9')).toBeVisible()
    await fits(sub, 'форма создания подпроцесса')
    await sub.getByRole('button', { name: 'Отмена' }).click()
    await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()

    await page.getByRole('button', { name: 'Добавить процесс', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Новый процесс' })
      .getByRole('button', { name: 'Далее' })
      .click()
    const type = page.getByRole('dialog', { name: 'Новый тип' })
    await expect(type.getByLabel('Номер')).toHaveValue('4')
    await expect(type.getByLabel('Тип бизнес-процесса')).toBeVisible()
    await fits(type, 'форма нового типа')
  })
})

test('перечень 1280: разворот и «+» на линии названия; столбцы «Входы» и «Выходы»', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await mockSharedApi(page)
  await page.goto('/developer/processes')
  const table = page.getByRole('table', { name: 'Перечень бизнес-процессов' })
  await expect(table).toBeVisible()
  await page.getByRole('button', { name: 'Развернуть всё' }).click()
  await expect(table.getByText('Технический надзор')).toBeVisible()
  for (const row of await listRowAlignment(page))
    for (const offset of row.offsets) expect(offset, row.number).toBeLessThanOrEqual(1)

  const headers = await table.getByRole('columnheader').allTextContents()
  const at = headers.indexOf('Методолог')
  expect(headers.slice(at + 1, at + 3)).toEqual(['Входы', 'Выходы'])
  const cell = (name: string, header: string) =>
    table
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: new RegExp(`«${name}»$`) }) })
      .getByRole('cell')
      .nth(headers.indexOf(header))
  await expect(cell('Технический надзор', 'Входы')).toContainText('Градостроительный план участка')
  await expect(cell('Поиск земельных участков', 'Выходы')).toContainText(
    'Градостроительный план участка',
  )
  // тексты связей — не в адресе страницы
  expect(page.url()).not.toContain(encodeURIComponent('Градостроительный'))
})
