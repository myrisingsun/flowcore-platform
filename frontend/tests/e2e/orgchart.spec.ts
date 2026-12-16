import { copyFileSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { OrgChart } from '../../src/api/orgchart'
import { matrixOverBoxFixture, orgchartFixture, syntheticOrgchart } from '../fixtures/orgchart'
import { mockApi as mockAll } from './support/mockApi'

const developer = (role: string) => [
  { code: 'developer', name: 'Застройщик', short_name: 'Застройщик', org_name: null, role },
]
const ADMIN = {
  login: 'admin',
  full_name: 'Тестовый администратор',
  role: 'admin',
  contours: developer('admin'),
}
const VIEWER = {
  login: 'viewer',
  full_name: 'Тестовый наблюдатель',
  role: 'viewer',
  contours: developer('viewer'),
}

/** API мокается целиком: реальный backend для e2e не нужен. */
async function mockApi(
  page: Page,
  chart: (withNames: boolean, withContacts: boolean) => OrgChart,
  onChart?: () => void,
  user = ADMIN,
) {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const json = (body: unknown) => route.fulfill({ json: body })
    switch (url.pathname.replace('/api/v1', '')) {
      case '/auth/me':
        return json(user)
      case '/orgchart':
        onChart?.()
        return json(
          chart(
            url.searchParams.get('with_names') === 'true',
            url.searchParams.get('with_contacts') === 'true',
          ),
        )
      default:
        return route.fulfill({ status: 404, json: { detail: 'Не найдено' } })
    }
  })
}

test('схема → департамент → выгрузка PDF', async ({ page }) => {
  await mockApi(page, (names) => orgchartFixture({ names }))
  await page.goto('/developer/orgchart')

  await expect(
    page.getByRole('group', { name: 'Департамент «Департамент проектирования»' }),
  ).toBeVisible()

  // свёртка узла мышью (d3-zoom не должен перехватывать нажатие на кнопку)
  await page.getByRole('button', { name: 'Свернуть: Департамент закупок' }).click()
  await expect(page.getByRole('group', { name: 'Блок «Закупки»' })).toHaveCount(0)

  await page.getByRole('tab', { name: 'Департамент', exact: true }).click()
  await page.getByLabel('Департамент', { exact: true }).selectOption('Департамент проектирования')
  await expect(page.getByRole('group', { name: 'Блок «Проектирование»' })).toBeVisible()
  await expect(page.getByRole('group', { name: /Департамент «Департамент закупок»/ })).toHaveCount(
    0,
  )

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise

  expect(download.suggestedFilename()).toBe('Оргструктура_17.09.2026_Факт.pdf')
  const path = await download.path()
  const bytes = readFileSync(path)
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  if (process.env.ORGCHART_PDF_OUT) copyFileSync(path, process.env.ORGCHART_PDF_OUT)
})

test('«Вся компания» → «Департамент»: блоки в ряд, чужих карточек не остаётся', async ({
  page,
}) => {
  await mockApi(page, (names) => orgchartFixture({ names }))
  await page.goto('/developer/orgchart')
  const service = page.getByRole('group', { name: 'Блок «Клиентский сервис»' })
  const lead = page.getByRole('group', { name: 'Блок «Руководство департамента»' })
  await expect(service).toBeVisible()
  const nodes = page.locator('g[data-node]')
  await expect(nodes).toHaveCount(1 + 3 + 5)
  // прямоугольники должностей — внутри карточек блоков, узлами схемы не считаются
  const boxes = page.locator('g[data-position]')
  await expect(boxes).toHaveCount(7)
  await expect(
    service.getByRole('group', { name: 'Должность «Менеджер по работе с клиентами»' }),
  ).toBeVisible()

  await page.getByRole('tab', { name: 'Департамент', exact: true }).click()
  await expect(page.getByRole('group', { name: /^Корень/ })).toHaveCount(0)
  // департамент клиентского сервиса: карточка департамента и два блока
  await expect(nodes).toHaveCount(3)
  await expect(boxes).toHaveCount(3)
  const a = (await service.locator('rect').first().boundingBox())!
  const b = (await lead.locator('rect').first().boundingBox())!
  expect(Math.abs(a.y - b.y)).toBeLessThan(1)
  expect(b.x).toBeGreaterThan(a.x + a.width)
})

test('замеры: 368 сотрудников — схема ≤ 2 с, PDF ≤ 15 с', async ({ page }) => {
  const chart = syntheticOrgchart()
  const nodes =
    1 +
    chart.root.departments.length +
    chart.root.departments.reduce((s, d) => s + d.blocks.length, 0)
  let served = 0
  await mockApi(
    page,
    () => chart,
    () => (served = Date.now()),
  )
  await page.goto('/developer/orgchart')
  await page.waitForFunction((n) => document.querySelectorAll('g[data-node]').length >= n, nodes, {
    polling: 'raf',
  })
  const buildMs = Date.now() - served
  console.log(`[замер] схема: ${buildMs} мс, узлов ${nodes}`)
  expect(buildMs).toBeLessThan(2000)
  expect(await page.locator('g[data-position]').count()).toBeGreaterThan(0)

  const started = Date.now()
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  const pdfMs = Date.now() - started
  console.log(`[замер] PDF A3 (${chart.root.total_fact} чел.): ${pdfMs} мс`)
  expect(pdfMs).toBeLessThan(15_000)
  if (process.env.ORGCHART_PERF_PDF_OUT)
    copyFileSync(await download.path(), process.env.ORGCHART_PERF_PDF_OUT)
})

test('«В ряд»: перенос департаментов, значение в адресе (?cols=), без ФИО в URL', async ({
  page,
}) => {
  const chart = syntheticOrgchart()
  await mockApi(page, () => chart)
  await page.goto('/developer/orgchart')
  const depts = page.getByRole('group', { name: /^Департамент «/ })
  await expect(depts).toHaveCount(chart.root.departments.length)
  const rows = async () =>
    new Set(
      await depts.evaluateAll((els) =>
        els.map((el) => el.querySelector('rect')?.getAttribute('y')),
      ),
    ).size
  // «Авто» под холст: не лента в один ряд и не столбик
  const autoRows = await rows()
  expect(autoRows).toBeGreaterThan(1)
  expect(autoRows).toBeLessThan(chart.root.departments.length)

  await page.getByLabel('В ряд').selectOption('2')
  await expect(page).toHaveURL(/[?&]cols=2(&|$)/)
  await expect.poll(rows).toBe(Math.ceil(chart.root.departments.length / 2))

  await page.reload()
  await expect(page.getByLabel('В ряд')).toHaveValue('2')
  await expect.poll(rows).toBe(Math.ceil(chart.root.departments.length / 2))

  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  await page.getByLabel('В ряд').selectOption('auto')
  await expect(page).not.toHaveURL(/cols=/)
  expect(page.url()).not.toContain('with_names')
})

test('viewer: схема → включить ФИО сотрудников → «ещё N» → PDF скачан', async ({ page }) => {
  await mockApi(page, (names, contacts) => orgchartFixture({ names, contacts }), undefined, VIEWER)
  await page.goto('/developer/orgchart')
  const card = page.getByRole('group', { name: 'Блок «Клиентский сервис»' })
  await expect(card).toBeVisible()
  await expect(card.getByText('Синт-Сотрудник Кли-1-1')).toHaveCount(0)

  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  await expect(card.getByText('Синт-Сотрудник Кли-1-1')).toBeVisible()
  await expect(card.getByText('ещё 5')).toBeVisible()
  await card.getByRole('button', { name: 'Показать всех: Менеджер по работе с клиентами' }).click()
  await expect(card.getByText('Синт-Сотрудник Кли-1-8')).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Оргструктура_17.09.2026_Факт.pdf')
  const bytes = readFileSync(await download.path())
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  // ФИО не попадают в URL и localStorage
  expect(page.url()).not.toContain('with_names')
  expect(await page.evaluate(() => localStorage.length)).toBe(0)
  if (process.env.ORGCHART_NAMES_PDF_OUT)
    copyFileSync(await download.path(), process.env.ORGCHART_NAMES_PDF_OUT)
})

test('viewer: «Контакты» только с ФИО — mailto: и tel:, не в URL и localStorage', async ({
  page,
}) => {
  await mockApi(page, (names, contacts) => orgchartFixture({ names, contacts }), undefined, VIEWER)
  await page.goto('/developer/orgchart')
  const contacts = page.getByRole('switch', { name: 'Контакты' })
  await expect(contacts).toBeDisabled()

  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  await contacts.check()
  const card = page.getByRole('group', { name: 'Блок «Клиентский сервис»' })
  const mail = card.getByRole('link', { name: 'Написать: synt-002@example.invalid' })
  await expect(mail).toHaveAttribute('href', 'mailto:synt-002@example.invalid')
  await expect(card.getByRole('link', { name: 'Позвонить: +7 000 000-00-02' })).toHaveAttribute(
    'href',
    'tel:+70000000002',
  )

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const bytes = readFileSync(await (await downloadPromise).path())
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  expect(page.url()).not.toContain('with_contacts')
  expect(await page.evaluate(() => localStorage.length)).toBe(0)

  // без ФИО контакты выключаются и пропадают со схемы
  await page.getByRole('switch', { name: 'ФИО сотрудников' }).uncheck()
  await expect(contacts).not.toBeChecked()
  await expect(contacts).toBeDisabled()
  await expect(page.getByText('synt-002@example.invalid')).toHaveCount(0)
})

test('замеры с ФИО и контактами: 368 сотрудников — схема ≤ 2 с, PDF A3 ≤ 15 с', async ({
  page,
}) => {
  const plain = syntheticOrgchart()
  const named = syntheticOrgchart({ names: true })
  const full = syntheticOrgchart({ names: true, contacts: true })
  let served = 0
  await mockApi(
    page,
    (names, contacts) => (names ? (contacts ? full : named) : plain),
    () => (served = Date.now()),
    VIEWER,
  )
  await page.goto('/developer/orgchart')
  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  await expect(page.locator('g[data-staff]').first()).toBeVisible()

  await page.getByRole('switch', { name: 'Контакты' }).check()
  // контакты у всех сотрудников и руководителей блоков
  const people = full.root.departments
    .flatMap((d) => d.blocks)
    .flatMap((b) => b.positions)
    .flatMap((p) => p.employees ?? [])
    .filter((e) => e.email).length
  await page.waitForFunction(
    (n) => document.querySelectorAll('a[href^="mailto:"]').length >= n,
    people,
    { polling: 'raf' },
  )
  const buildMs = Date.now() - served
  console.log(`[замер] схема с контактами: ${buildMs} мс`)
  expect(buildMs).toBeLessThan(2000)

  const started = Date.now()
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  const pdfMs = Date.now() - started
  console.log(`[замер] PDF A3 с контактами (${full.root.total_fact} чел.): ${pdfMs} мс`)
  expect(pdfMs).toBeLessThan(15_000)
  if (process.env.ORGCHART_CONTACTS_PDF_OUT)
    copyFileSync(await download.path(), process.env.ORGCHART_CONTACTS_PDF_OUT)
})

test('замеры с ФИО: 368 сотрудников — схема ≤ 2 с, PDF A3 ≤ 15 с', async ({ page }) => {
  const plain = syntheticOrgchart()
  const named = syntheticOrgchart({ names: true })
  let served = 0
  await mockApi(
    page,
    (names) => (names ? named : plain),
    () => (served = Date.now()),
    VIEWER,
  )
  await page.goto('/developer/orgchart')
  await expect(page.getByRole('group', { name: /^Корень/ })).toBeVisible()

  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  // у каждого блока появился список сотрудников
  const blocks = named.root.departments.reduce((sum, d) => sum + d.blocks.length, 0)
  await page.waitForFunction(
    (n) => document.querySelectorAll('g[data-staff]').length >= n,
    blocks,
    { polling: 'raf' },
  )
  const buildMs = Date.now() - served
  console.log(`[замер] схема с ФИО: ${buildMs} мс, блоков ${blocks}`)
  expect(buildMs).toBeLessThan(2000)

  const started = Date.now()
  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  const pdfMs = Date.now() - started
  console.log(`[замер] PDF A3 с ФИО (${named.root.total_fact} чел.): ${pdfMs} мс`)
  expect(pdfMs).toBeLessThan(15_000)
  if (process.env.ORGCHART_NAMES_PERF_PDF_OUT)
    copyFileSync(await download.path(), process.env.ORGCHART_NAMES_PERF_PDF_OUT)
})

test('клик по должности → окно должности → процесс открыт на карте процессов', async ({ page }) => {
  const api = await mockAll(page)
  await page.goto('/developer/orgchart')
  const card = page.getByRole('group', { name: 'Блок «Проектирование»' })
  await expect(card).toBeVisible()

  // должность руководителя в шапке блока — кнопка (мышь не начинает перетаскивание холста);
  // у прямоугольника его должности, где ещё двое, кнопка названия — с другим именем
  await card
    .getByRole('button', {
      name: 'Руководитель блока, должность Главный инженер проекта: процессы и риски',
    })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Главный инженер проекта' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Департамент проектирования · Проектирование')).toBeVisible()
  // раздел «Подчинение» над вкладками: должности текстом, без ФИО
  const subordination = dialog.getByRole('region', { name: 'Подчинение' })
  await expect(subordination).toContainText(
    'Начальник сметного отдела (Департамент проектирования · Сметы)',
  )
  await expect(subordination).toContainText(
    'Специалист по закупкам (Департамент закупок · Закупки)',
  )
  const owner = dialog.getByRole('region', { name: 'Отвечает за результат' })
  await owner.getByRole('link', { name: 'Технический надзор' }).click()

  await expect(page).toHaveURL(/\/developer\/processes\?process=2\.2\.1$/)
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Технический надзор' })).toBeVisible()
  // ключ должности и ФИО — не в адресе
  expect(page.url()).not.toContain('position')
  expect
    .soft(
      api.missed.filter((m) => !m.includes('/processes/')),
      'адреса API без мока',
    )
    .toEqual([])

  // клавиатура: Enter на должности в списке сотрудников открывает окно
  await page.goto('/developer/orgchart')
  await page.getByRole('switch', { name: 'ФИО сотрудников' }).check()
  const engineer = page
    .getByRole('group', { name: 'Блок «Проектирование»' })
    .getByRole('button', { name: 'Должность Инженер-проектировщик: процессы и риски' })
  await engineer.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Инженер-проектировщик' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // мышь: клик по прямоугольнику должности вне названия (численность) тоже открывает окно
  await page
    .getByRole('group', { name: 'Блок «Проектирование»' })
    .getByRole('group', { name: 'Должность «Инженер-проектировщик»' })
    .getByText('Штат 9')
    .click()
  await expect(page.getByRole('dialog', { name: 'Инженер-проектировщик' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('матричное подчинение: клик под пунктиром открывает окно должности, PDF скачан', async ({
  page,
}) => {
  await mockApi(page, () => matrixOverBoxFixture())
  await page.goto('/developer/orgchart')
  const middle = page.getByRole('group', { name: 'Блок «Синт-блок 2»' })
  await expect(middle).toBeVisible()
  await page.getByRole('switch', { name: 'Матричное подчинение' }).check()
  await expect(page.getByText('сплошная — административное · пунктир — матричное')).toBeVisible()
  await expect(page.locator('[data-matrix] path[stroke-dasharray="6 4"]')).toHaveCount(1)

  // точка пунктира над названием «Главный инженер проекта» среднего блока: сверху — кнопка
  await middle
    .getByRole('group', { name: 'Должность «Главный инженер проекта»' })
    .getByRole('button')
    .scrollIntoViewIfNeeded()
  const hit = await page.evaluate(() => {
    const line = document.querySelector<SVGPathElement>('[data-matrix] path[stroke-dasharray]')!
    const button = document.querySelector(
      '[data-position="p:Синт-блок 2/Проектирование#1"] [role="button"]',
    )!
    const box = button.getBoundingClientRect()
    const ctm = line.getScreenCTM()!
    const length = line.getTotalLength()
    for (let i = 0; i <= 400; i++) {
      const p = line.getPointAtLength((length * i) / 400)
      const { x, y } = new DOMPoint(p.x, p.y).matrixTransform(ctm)
      if (x > box.left + 2 && x < box.right - 2 && y > box.top + 1 && y < box.bottom - 1) {
        const top = document.elementFromPoint(x, y)
        return {
          x,
          y,
          onButton: !!top && button.contains(top),
          lineEvents: getComputedStyle(line).pointerEvents,
        }
      }
    }
    return null
  })
  expect(hit).not.toBeNull()
  expect(hit!.lineEvents).toBe('none')
  expect(hit!.onButton).toBe(true)
  await page.mouse.click(hit!.x, hit!.y)
  await expect(page.getByRole('dialog', { name: 'Главный инженер проекта' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const download = await downloadPromise
  expect(
    readFileSync(await download.path())
      .subarray(0, 4)
      .toString('latin1'),
  ).toBe('%PDF')
  if (process.env.ORGCHART_MATRIX_PDF_OUT)
    copyFileSync(await download.path(), process.env.ORGCHART_MATRIX_PDF_OUT)
})
