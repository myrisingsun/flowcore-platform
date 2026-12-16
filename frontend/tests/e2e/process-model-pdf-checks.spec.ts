import { copyFileSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { Flow } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  pointsFixture,
  processPointsFixture,
  syntheticModel,
} from '../fixtures/processModel'
import { buildModelGraph } from '../../src/features/process-model/graph'
import { flow, output } from '../fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from '../fixtures/scenario'
import { pdfText } from './support/pdfText'

/**
 * Процессная модель, спринт 40 (ADR-30): полный PDF (обзор, листы по участкам, приложения) и
 * «Проверка модели». API мокается целиком; данные синтетические — «Синт-…».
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
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'admin' },
  ],
}

interface Model {
  tree: ProcessNode[]
  flows: Flow[]
  extra?: Record<string, unknown>
}

async function mockApi(page: Page, model: Model) {
  const sent: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    sent.push(`${request.method()} ${url.pathname}${url.search}`)
    if (path === '/auth/me') return json(USER)
    if (path === '/maturity/levels') return json([])
    if (path === '/me/ui-preferences') return json([])
    if (path === '/processes/tree') return json(model.tree)
    if (path === '/process-model') return json({ flows: model.flows, ...model.extra })
    return json({ detail: 'Не найдено' }, 404)
  })
  return sent
}

/**
 * Модель анализа спринта 37 с точками и условиями спринтов 38–39 и пробелами для проверки:
 * неиспользуемые выходы 2.10 и 2.3.2 (спринт 43; связи 50 и 51 без получателя — замечанием больше
 * не считаются), у 2.11 нет владельца, связь у удалённого 4.7, обратные связи цепочки и цикл
 * 2.8 ⇄ 2.9.
 */
function demoModel(): Model {
  const tree = analysisTreeFixture()
  const walk = (nodes: ProcessNode[]) => {
    for (const p of nodes) {
      if (p.number === '2.11') p.owner = null
      walk(p.children)
    }
  }
  walk(tree)
  return {
    tree,
    flows: [
      ...analysisFlowsFixture(),
      flow(50, 'Синт-выход 50', { source_number: '2.10', note: 'Синт-примечание связи' }),
      flow(51, 'Синт-выход 51', { source_number: '2.3.2' }),
    ],
    extra: {
      outputs: [output(60, '2.10', 'Синт-выход 60'), output(61, '2.3.2', 'Синт-выход 61')],
      control_points: pointsFixture(),
      process_points: processPointsFixture(),
      conditions: conditionsFixture(),
      process_conditions: [processConditionsRow('2.8', [12])],
      scenarios: scenariosFixture(),
    },
  }
}

/** Тексты процессов, связей, точек и сценариев: в адрес, хранилища и консоль не попадают. */
const FREE_TEXTS = [
  'Синт-выход',
  'Синт-примечание',
  'Синт-Подрядчик',
  'Синт-Заказчик',
  'Синт-Решение',
  'Синт-Веха',
  'Синт-Сценарий',
  'Синт-Генподряд',
  'Синт-Иванов',
  'Синт-Сидоров',
  'Синт-Главный',
]

const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i) as string)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join('\n')
    return [decodeURIComponent(location.href), dump(localStorage), dump(sessionStorage)].join('\n')
  })

/** Выгрузка через окно «Выгрузить PDF»; отсчёт — от нажатия «Выгрузить». */
async function downloadPdf(page: Page, paper = 'a3') {
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Выгрузить PDF' })
  await dialog.getByRole('combobox', { name: 'Формат' }).selectOption(paper)
  // по умолчанию — весь состав; обзорный лист не снимается
  await expect(dialog.getByRole('checkbox', { name: 'Обзорный лист' })).toBeDisabled()
  await expect(dialog.getByRole('checkbox', { name: 'Обзорный лист' })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Листы по участкам' })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: 'Приложения' })).toBeChecked()
  const started = Date.now()
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Выгрузить' }).click()
  const download = await downloadPromise
  const ms = Date.now() - started
  const path = await download.path()
  const bytes = readFileSync(path)
  // файл для просмотра глазами: PROCESS_MODEL_FULL_PDF_OUT=<каталог>
  const out = process.env.PROCESS_MODEL_FULL_PDF_OUT
  if (out) copyFileSync(path, `${out}/${test.info().title.slice(0, 5)}-${paper}.pdf`)
  await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeEnabled()
  return { download, ms, bytes }
}

const PDF_NAME = /^Процессная_модель-Застройщик-\d{8}\.pdf$/
const pages = (raw: string) => raw.match(/\/Type \/Page\b/g)?.length ?? 0

test('демо спринта 40: PDF со сценарием, участками и приложениями; проверка модели ведёт к процессу', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  await page.setViewportSize({ width: 1440, height: 900 })
  const sent = await mockApi(page, demoModel())
  await page.goto('/developer/process-model?sc=1')
  await expect(page.locator('g[data-process]')).toHaveCount(30)
  await expect(page.locator('g[data-process="2.8"][data-inactive]')).toBeAttached()

  // 1. PDF A3 и A2: несколько листов (обзор, участки, приложения), шрифт со ToUnicode
  for (const [paper, box] of [
    ['a3', /\/MediaBox \[0 0 1190\.\d+ 841\.\d+\]/],
    ['a2', /\/MediaBox \[0 0 1683\.\d+ 1190\.\d+\]/],
  ] as const) {
    const { download, bytes } = await downloadPdf(page, paper)
    expect(download.suggestedFilename()).toMatch(PDF_NAME)
    const raw = bytes.toString('latin1')
    expect(raw.startsWith('%PDF')).toBe(true)
    expect(raw).toContain('/BaseFont /Open#20Sans')
    expect(raw).toContain('/ToUnicode')
    expect(raw).toMatch(box)
    // обзор + приложения «Входы и выходы» и «Контрольные точки» (+ участки, если нужны)
    expect(pages(raw)).toBeGreaterThanOrEqual(3)
    // колонтитул — контур, сценарий и «Лист N из M», без уровня декомпозиции (ADR-31)
    const text = pdfText(bytes)
    // приложение «Входы и выходы»: неиспользуемый выход — строкой с получателем «не используется»
    for (const word of [
      'Процессная модель',
      'Застройщик',
      'Лист 1 из',
      'Входы и выходы',
      'не используется',
    ])
      expect(text, word).toContain(word)
    for (const word of ['Декомпозиция', 'декомпозиц', 'Вся модель', 'Уровень'])
      expect(text, word).not.toContain(word)
  }
  // только обзорный лист — один лист
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Выгрузить PDF' })
  // последний выбор формата сохраняется в окне
  await expect(dialog.getByRole('combobox', { name: 'Формат' })).toHaveValue('a2')
  await dialog.getByRole('checkbox', { name: 'Листы по участкам' }).uncheck()
  await dialog.getByRole('checkbox', { name: 'Приложения' }).uncheck()
  const one = page.waitForEvent('download', { timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Выгрузить' }).click()
  expect(pages(readFileSync(await (await one).path()).toString('latin1'))).toBe(1)

  // 2. «Проверка модели»: группы с числами, без сценария (2.8 неактивен, но проверяется)
  await page.getByRole('button', { name: 'Проверка модели' }).click()
  const side = page.getByRole('complementary', { name: 'Проверка модели' })
  await expect(side.getByRole('heading', { name: 'Проверка модели' })).toBeFocused()
  const warnings = side.getByRole('region', { name: 'Замечания' })
  const info = side.getByRole('region', { name: 'Сведения' })
  for (const name of ['Неиспользуемые выходы', 'Процесс без владельца', 'Разрыв'])
    await expect(warnings.getByRole('region', { name })).toBeVisible()
  for (const name of ['Обратная связь', 'Цикл'])
    await expect(info.getByRole('region', { name })).toBeVisible()
  // «Обратная связь» — обратные стрелки схемы по связям (ADR-31), одной строкой на стрелку
  const model = demoModel()
  const back = buildModelGraph(model.tree, model.flows).edges.filter((e) => e.back)
  expect(back.map((e) => e.id)).toEqual(expect.arrayContaining(['2.9>2.8', '2.9.2>2.9.1']))
  await expect(
    info.getByRole('region', { name: 'Обратная связь' }).getByRole('heading'),
  ).toHaveText(`Обратная связь · ${back.length}`)
  await expect(info.getByRole('region', { name: 'Обратная связь' })).toContainText(
    'Обратная связь Д.9 → Д.8',
  )
  await expect(
    warnings.getByRole('region', { name: 'Неиспользуемые выходы' }).getByRole('heading'),
  ).toHaveText('Неиспользуемые выходы · 2')
  const broken = warnings.getByRole('region', { name: 'Разрыв' })
  await expect(broken).toContainText('4.7')
  await expect(broken.getByRole('button')).toHaveCount(0)

  // 3. строка → процесс выбран: 2.11 без связей — строка списка «Не связаны», панель процесса
  await warnings
    .getByRole('region', { name: 'Процесс без владельца' })
    .getByRole('button', { name: /Благоустройство территории/ })
    .click()
  const nodePanel = page.getByRole('complementary', { name: 'Процесс 2.11' })
  await expect(nodePanel).toBeVisible()
  await expect(page.locator('g[data-process="2.11"]')).toHaveCount(0)
  await expect(page.locator('[data-unlinked="2.11"]')).toHaveAttribute('aria-pressed', 'true')
  expect(new URL(page.url()).searchParams.get('sel')).toBe('2.11')

  // подпроцесс со связью — свой узел схемы, без раскрытия уровня; неиспользуемый выход открывает
  // и карточку процесса на вкладке «Входы и выходы» (спринт 43)
  await nodePanel.getByRole('button', { name: 'Закрыть панель' }).click()
  await side
    .getByRole('region', { name: 'Неиспользуемые выходы' })
    .getByRole('button', { name: /Синт-выход 61/ })
    .click()
  const card = page.getByRole('dialog', { name: 'Проектирование: этап 2' })
  await expect(card.getByRole('tab', { name: 'Входы и выходы' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()
  await expect(page.getByRole('complementary', { name: 'Процесс 2.3.2' })).toBeVisible()
  await expect(page.locator('g[data-process="2.3.2"][data-selected]')).toBeAttached()
  await expect(page.getByRole('navigation', { name: 'Уровень схемы' })).toHaveCount(0)

  // 4. адрес, хранилища, консоль и пути запросов — без текстов процессов, связей, точек, сценария
  const state = await stores(page)
  for (const text of FREE_TEXTS) expect(state, text).not.toContain(text)
  for (const line of logged) for (const text of FREE_TEXTS) expect(line, text).not.toContain(text)
  for (const line of sent)
    for (const text of FREE_TEXTS) expect(decodeURIComponent(line), text).not.toContain(text)
  const keys = [...new URL(page.url()).searchParams.keys()].sort()
  expect(keys).toEqual(['sc', 'sel'])
})

test('замер: полный PDF модели 300 процессов и 1000 связей со сценарием ≤ 15 с', async ({
  page,
}) => {
  const model = syntheticModel(300, 1000)
  await mockApi(page, {
    ...model,
    extra: {
      control_points: [],
      process_points: [],
      conditions: conditionsFixture(),
      process_conditions: [processConditionsRow('2.1', [12])],
      scenarios: scenariosFixture(),
    },
  })
  const graph = buildModelGraph(model.tree, model.flows)
  await page.goto('/developer/process-model?sc=1&sel=2.3&trace=both&depth=1')
  await expect(page.locator('g[data-process]')).toHaveCount(graph.nodes.length)
  await expect(page.locator('g[data-process][data-inactive]').first()).toBeAttached()
  for (const paper of ['a3', 'a2']) {
    const { download, ms, bytes } = await downloadPdf(page, paper)
    const raw = bytes.toString('latin1')
    console.log(
      `[замер] полный PDF процессной модели ${paper.toUpperCase()}: ${ms} мс, листов ${pages(raw)} (300 процессов, 1000 связей), ${Math.round(bytes.length / 1024)} КБ`,
    )
    expect(download.suggestedFilename()).toMatch(PDF_NAME)
    expect(raw).toContain('/ToUnicode')
    // обзор, участки и приложение на 1000 связей — много листов
    expect(pages(raw)).toBeGreaterThan(10)
    expect(ms).toBeLessThan(15_000)
  }
})
