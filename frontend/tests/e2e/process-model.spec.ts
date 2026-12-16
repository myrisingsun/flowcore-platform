import { copyFileSync, readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { Flow, Output } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { buildModelGraph } from '../../src/features/process-model/graph'
import { highlightOf, type Highlight } from '../../src/features/process-model/highlight'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  KEY_MATRIX,
  KEY_SALES,
  modelFlowsFixture,
  modelTreeFixture,
  POSITION_PROCESSES,
  positionFixture,
  syntheticModel,
} from '../fixtures/processModel'
import { orgchartFixture } from '../fixtures/orgchart'
import { flow, mcProcessTreeFixture, output } from '../fixtures/processes'
import { positionDetail } from '../fixtures/reference'
import { mockApi as mockAll } from './support/mockApi'
import { pdfText } from './support/pdfText'
import { pickProcess } from './support/pickProcess'
import { modelWrites, type ModelStore } from './support/processModelMock'

/**
 * Раздел «Процессная модель» (спринт 36, ADR-26): сквозная схема со стрелками по связям.
 * API мокается целиком; данные синтетические.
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

const flatten = (nodes: ProcessNode[]): ProcessNode[] =>
  nodes.flatMap((p) => [p, ...flatten(p.children)])

interface Model {
  tree: ProcessNode[]
  flows: Flow[]
  /** выходы процессов (спринт 43); по умолчанию — нет */
  outputs?: Output[]
}

/** Гость: только чтение в обоих контурах. */
const GUEST = {
  ...USER,
  login: 'guest',
  role: 'viewer',
  is_admin: false,
  contours: USER.contours.map((c) => ({ ...c, role: 'viewer' })),
}

/**
 * Дерево и связи контура Застройщика — в памяти: новая связь видна следующему GET, настройка
 * «Показывать на схеме» — следующей загрузке страницы.
 */
async function mockApi(page: Page, model: Model, onServed?: () => void, user: unknown = USER) {
  // связи и выходы (спринт 43) — в памяти, запись как на сервере
  const store: ModelStore = { flows: model.flows, outputs: model.outputs ?? [] }
  const writeModel = modelWrites(store)
  const calls: string[] = []
  const prefs = new Map<string, unknown>()
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = decodeURIComponent(url.pathname.replace('/api/v1', ''))
    const mc = request.headers()['x-contour'] === 'mc'
    const tree = mc ? mcProcessTreeFixture() : model.tree
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (method !== 'GET') calls.push(`${method} ${path}`)
    if (path === '/auth/me') return json(user)
    if (path === '/maturity/levels') return json([])
    // «Показывать на схеме» (спринт 37): выбор хранится в учётной записи
    if (path === '/me/ui-preferences')
      return json([...prefs].map(([key, value]) => ({ key, value, updated_at: '2026-12-06' })))
    if (path.startsWith('/me/ui-preferences/') && method === 'PUT') {
      const key = path.slice('/me/ui-preferences/'.length)
      prefs.set(key, request.postDataJSON())
      return json({ key, value: prefs.get(key), updated_at: '2026-12-06' })
    }
    // карточка должности: процессы владельца (спринт 37); неизвестный ключ — 404
    const position = /^\/positions\/(.+)$/.exec(path)
    if (position)
      return position[1] in POSITION_PROCESSES
        ? json(positionFixture(position[1]))
        : json({ detail: 'Не найдено' }, 404)
    if (path === '/processes/tree') {
      await json(tree)
      return onServed?.()
    }
    if (path === '/process-model') {
      await json(mc ? { flows: [], outputs: [] } : { flows: store.flows, outputs: store.outputs })
      return onServed?.()
    }
    if (path.startsWith('/process-model/')) {
      const reply = writeModel(method, path, request.postDataJSON())
      if (reply)
        return reply.status === 204
          ? route.fulfill({ status: 204 })
          : json(reply.body, reply.status)
    }
    if (/^\/processes\/[^/]+\/(positions|history|links|maturity\/history)$/.test(path))
      return json([])
    const one = /^\/processes\/([^/]+)$/.exec(path)
    const found = one ? flatten(tree).find((p) => p.number === one[1]) : undefined
    return found ? json(found) : json({ detail: 'Не найдено' }, 404)
  })
  return calls
}

const developer = (): Model => ({ tree: modelTreeFixture(), flows: modelFlowsFixture() })
/** Модель с владельцами, «Направлением», подразделениями и уровнем 4 — для анализа (спринт 37). */
const analysis = (): Model => ({ tree: analysisTreeFixture(), flows: analysisFlowsFixture() })

/** Тексты, которым на схеме не место: названия связей, внешние стороны, роли процессов. */
const PRIVATE = ['Синт-выход', 'Синт-Подрядчик', 'Синт-Владелец', 'Синт-Менеджер', 'Синт-Методолог']

const node = (page: Page, number: string) => page.locator(`g[data-process="${number}"]`)
/** Сдвиг и масштаб холста. */
const view = (page: Page) =>
  page
    .getByRole('group', { name: 'Схема процессной модели' })
    .locator('> g')
    .evaluate((g) => {
      const m = /translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+)\)/.exec(
        g.getAttribute('transform') ?? '',
      )
      return { x: Number(m?.[1]), y: Number(m?.[2]), k: Number(m?.[3]) }
    })
const edge = (page: Page, id: string) => page.locator(`g[data-edge="${id}"]`)
/** Узел целиком внутри видимой области холста. */
const inside = (page: Page, number: string) =>
  page.evaluate((n) => {
    const el = document.querySelector(`g[data-process="${n}"]`) as SVGGElement
    const box = el.getBoundingClientRect()
    const area = (el.ownerSVGElement as SVGSVGElement).getBoundingClientRect()
    return (
      box.left >= area.left &&
      box.right <= area.right &&
      box.top >= area.top &&
      box.bottom <= area.bottom
    )
  }, number)
/** Неприглушённые узлы схемы, по номеру. */
const lit = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('g[data-process]:not([data-dim])')]
      .map((el) => el.getAttribute('data-process') as string)
      .sort(),
  )
/** Ожидаемые неприглушённые узлы — тем же ядром, что и страница (ядро проверено отдельно). */
function expectedLit(model: Model, highlight: Highlight): string[] {
  const active = highlightOf(buildModelGraph(model.tree, model.flows), highlight)
  return [...(active?.nodes ?? [])].sort()
}

/** Левый край и ширина рамки узлов схемы, по номеру. */
const frames = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('g[data-process]')].map((g) => {
        const rect = g.querySelector('rect') as SVGRectElement
        const x = Number(rect.getAttribute('x'))
        return [
          g.getAttribute('data-process') as string,
          { x, right: x + Number(rect.width.baseVal.value) },
        ]
      }),
    ),
  )

/**
 * Предшественник левее последователя: для каждого не обратного ребра правый край источника левее
 * левого края получателя (ADR-31). Обратные рёбра — по тому же ядру, что и страница.
 */
async function expectLeftToRight(page: Page, model: Model) {
  const graph = buildModelGraph(model.tree, model.flows)
  const box = await frames(page)
  for (const e of graph.edges)
    if (!e.back) expect(box[e.source].right, e.id).toBeLessThan(box[e.target].x)
  return graph
}

/** Пустое место холста (не узел и не стрелка) — для перетаскивания схемы. */
const blankPoint = (page: Page) =>
  page.evaluate(() => {
    const area = (
      document.querySelector('[aria-label="Схема процессной модели"]') as Element
    ).getBoundingClientRect()
    for (let y = area.top + 40; y < area.bottom - 60; y += 20)
      for (let x = area.left + 120; x < area.left + area.width / 2; x += 20) {
        const hit = document.elementFromPoint(x, y)
        if (hit && !hit.closest('[data-process], [data-edge-hit], [data-edge], button'))
          return { x, y }
      }
    throw new Error('нет пустого места на холсте')
  })

const unlinkedList = (page: Page) => page.getByRole('region', { name: 'Не связаны' })

test('раздел открывается из меню в обоих контурах; на схеме — связанные процессы любого уровня, предшественник левее', async ({
  page,
}) => {
  await mockApi(page, developer())
  await page.goto('/developer/processes')
  const menu = page.getByRole('navigation', { name: 'Основное меню' })
  await menu.getByRole('link', { name: 'Процессная модель' }).click()
  await expect(page).toHaveURL(/\/developer\/process-model$/)
  await expect(page.getByRole('heading', { name: 'Процессная модель', level: 2 })).toBeVisible()
  await expect(menu.getByRole('link', { name: 'Процессная модель' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  // заголовок верхней панели — название раздела
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Процессная модель')
  const model = developer()
  const graph = buildModelGraph(model.tree, model.flows)
  await expect(page.locator('g[data-process]')).toHaveCount(graph.nodes.length)
  // полос, цепочки и декомпозиции нет (ADR-31)
  await expect(page.locator('g[data-band]')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Уровень схемы' })).toHaveCount(0)

  // первый вид: масштаб 1, схема от левого края
  const canvas = page.getByRole('group', { name: 'Схема процессной модели' })
  await expect(canvas.locator('> g')).toHaveAttribute('transform', /scale\(1\)$/)
  await expect(
    page.getByRole('button', { name: 'Процесс 1.1 «Стратегическое управление»' }),
  ).toBeInViewport()
  // кнопки масштаба слева внизу не закрывают узлы: первая колонка — правее них
  const covered = await page.evaluate(() => {
    const bar = document.querySelector('[role="group"][aria-label="Масштаб схемы"]')
    if (!bar) return ['нет кнопок масштаба']
    const zoom = bar.getBoundingClientRect()
    return [...document.querySelectorAll('g[data-process]')]
      .filter((g) => {
        const b = g.getBoundingClientRect()
        return (
          b.right > zoom.left && b.left < zoom.right && b.bottom > zoom.top && b.top < zoom.bottom
        )
      })
      .map((g) => g.getAttribute('data-process'))
  })
  expect(covered).toEqual([])

  await page.getByRole('radio', { name: 'Расширенный' }).check()
  // связи не поднимаются к предкам: подпроцесс — свой узел со строкой «в составе …» — код
  // родителя по карте, перенос на вторую строку
  await expect(node(page, '2.3.2')).toContainText(/в составе Д\.3 —\s?Проектирование/)
  await expect(node(page, '2.3')).not.toContainText('в составе')
  await expect(edge(page, '2.3.2>2.4')).toHaveCount(1)
  await expect(edge(page, '2.9.1>2.9.2')).toHaveCount(1)
  // процессы без связей — не на схеме, а в списке «Не связаны»
  await expect(node(page, '2.10')).toHaveCount(0)
  const list = unlinkedList(page)
  await expect(
    list.getByRole('button', { name: `Не связаны · ${graph.unlinked.length}` }),
  ).toHaveAttribute('aria-expanded', 'true')
  await expect(list.locator('[data-unlinked="2.10"]')).toContainText('Инженерные сети')
  // предшественник левее последователя, кроме обратных рёбер (они есть: 2.9 → 2.8)
  await expectLeftToRight(page, model)
  expect(graph.edges.filter((e) => e.back).map((e) => e.id)).toContain('2.9>2.8')

  // рамка узла — цветом типа процесса; легенда — типы
  const stroke = (number: string) =>
    node(page, number).locator('rect').first().getAttribute('stroke')
  expect(new Set([await stroke('1.1'), await stroke('2.1'), await stroke('3.3')]).size).toBe(3)
  expect(await stroke('2.3.2')).toBe(await stroke('2.1'))
  const legend = page.getByRole('list', { name: 'Легенда схемы' })
  for (const title of [
    'Процессы управления и развития',
    'Основные бизнес-процессы',
    'Обеспечивающие бизнес-процессы',
  ])
    await expect(legend).toContainText(title)

  // контур УК: тот же раздел, связей нет — подсказка и открытый список «Не связаны»
  await page.getByRole('tablist', { name: 'Контур' }).getByRole('tab', { name: 'УК' }).click()
  await expect(page).toHaveURL(/\/mc\/process-model$/)
  await expect(
    page.getByText(
      'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя',
    ),
  ).toBeVisible()
  await expect(page.locator('g[data-process]')).toHaveCount(0)
  await expect(list.locator('[data-unlinked="2.1"]')).toContainText('Эксплуатация жилого фонда')
  await menu.getByRole('link', { name: 'Карта процессов' }).click()
  await expect(page).toHaveURL(/\/mc\/processes$/)
  await menu.getByRole('link', { name: 'Процессная модель' }).click()
  await expect(page).toHaveURL(/\/mc\/process-model$/)
  await expect(list.locator('[data-unlinked="2.1"]')).toBeVisible()
})

test('связи одной пары — одна стрелка со счётчиком; поиск подсвечивает узел подпроцесса', async ({
  page,
}) => {
  const model = developer()
  // вторая связь пары 2.3 → 2.4 — с другим названием
  model.flows.push(flow(32, 'Синт-выход 32', { source_number: '2.3', target_number: '2.4' }))
  const graph = buildModelGraph(model.tree, model.flows)
  await mockApi(page, model)
  await page.goto('/developer/process-model')
  await expect(page.getByRole('button', { name: 'Связи Д.3 → Д.4: 2' })).toHaveCount(1)
  await expect(edge(page, '2.3>2.4')).toHaveAttribute('data-count', '2')
  const badge = page.locator('g[data-badge="2.3>2.4"]')
  await expect(badge).toHaveText('2')
  const badgeBox = (await badge.boundingBox())!
  const target = (await node(page, '2.4').boundingBox())!
  expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(target.x)
  expect(target.x - badgeBox.x).toBeLessThan(60)
  // одна связь — без счётчика; связи подпроцессов — свои стрелки
  await expect(page.locator('g[data-badge="2.1>2.2"]')).toHaveCount(0)
  await expect(edge(page, '2.3.1>2.4')).toHaveAttribute('data-count', '1')
  // стрелка на каждую пару; внешняя сторона и «разрыв» не рисуются
  await expect(page.locator('g[data-edge]')).toHaveCount(graph.edges.length)
  // ветвление сети отмечено точкой; наконечники — без <marker>
  expect(await page.locator('circle[data-junction]').count()).toBeGreaterThan(0)
  await expect(page.locator('marker')).toHaveCount(0)
  // названия связей, внешние стороны и роли процессов на страницу не попадают — ни текстом,
  // ни в атрибутах (карточка процесса ещё не открывалась)
  const html = await page.content()
  // сжатый вид: владелец в узле всегда
  for (const text of PRIVATE.filter((t) => t !== 'Синт-Владелец')) expect(html).not.toContain(text)

  // поиск по названию подпроцесса: подсвечен его собственный узел и показан на экране
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('Проектирование: этап 2')
  await expect(page.getByText('Найдено на схеме: 1')).toBeVisible()
  await expect(node(page, '2.3.2')).toHaveAttribute('opacity', '1')
  await expect(node(page, '2.3')).toHaveAttribute('opacity', '0.35')
  await expect(
    page.getByRole('button', { name: 'Процесс 2.3.2 «Проектирование: этап 2»' }),
  ).toBeInViewport()
  // строка поиска — не в адресе страницы
  expect(page.url()).toMatch(/\/developer\/process-model$/)
})

test('из списка «Не связаны»: «+ Последователь» связывает 2.1.1 → 2.3.2; трассировка от него — вся цепочка; PDF', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const model = developer()
  const before = buildModelGraph(model.tree, model.flows)
  const calls = await mockApi(page, model)
  const posted: unknown[] = []
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/process-model/links/'))
      posted.push(request.postDataJSON())
  })
  await page.goto('/developer/process-model')
  const list = unlinkedList(page)
  const head = (count: number) => list.getByRole('button', { name: `Не связаны · ${count}` })
  await expect(head(before.unlinked.length)).toBeVisible()
  await expect(node(page, '2.1.1')).toHaveCount(0)

  // поиск в списке: строки и их предки как контекст
  await list
    .getByRole('searchbox', { name: 'Поиск в списке' })
    .fill('Поиск земельных участков: этап 1')
  await expect(list.locator('[data-unlinked]')).toHaveCount(1)
  await list.locator('[data-unlinked="2.1.1"]').click()
  await expect(page).toHaveURL(/\/developer\/process-model\?sel=2\.1\.1$/)
  const side = sidePanel(page, 'Процесс 2.1.1')
  await expect(side).toBeVisible()
  // у процесса без связей трассировки нет
  await expect(side.getByRole('group', { name: 'Трассировка' })).toHaveCount(0)
  await side.getByRole('button', { name: '+ Последователь' }).click()
  const form = page.getByRole('dialog', { name: 'Новый последователь · 2.1.1' })
  await pickProcess(form, 'Процесс-получатель', '2.3.2')
  // выходов у 2.1.1 нет — связь без названия (спринт 43: набор связи, ADR-33)
  await expect(form.getByRole('status')).toContainText('Добавьте выходы')
  await form.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByText('Последователь добавлен')).toBeVisible()
  await expect(form).toHaveCount(0)
  expect(calls).toEqual(['PUT /process-model/links/2.1.1/2.3.2'])
  expect(posted).toEqual([{ output_ids: [] }])

  // схема перестроена: два узла и стрелка; новый процесс выбран и виден целиком
  await expect(edge(page, '2.1.1>2.3.2')).toHaveCount(1)
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await expect(node(page, '2.1.1')).toContainText(/в составе Д\.1 —\s?Поиск/)
  await expect(node(page, '2.3.2')).toContainText(/в составе Д\.3 —\s?Проект/)
  await expect(node(page, '2.1.1')).toHaveAttribute('data-selected', '')
  await expect(page).toHaveURL(/\?sel=2\.1\.1$/)
  await expect.poll(() => inside(page, '2.1.1')).toBe(true)
  const linked: Model = {
    tree: model.tree,
    flows: [...model.flows, flow(32, '', { source_number: '2.1.1', target_number: '2.3.2' })],
  }
  await expectLeftToRight(page, linked)
  // список «Не связаны» стал короче на один процесс
  await expect(head(before.unlinked.length - 1)).toBeVisible()
  await expect(list.locator('[data-unlinked="2.1.1"]')).toHaveCount(0)

  // трассировка «от процесса, вся цепочка»: у связанного процесса она есть
  const group = side.getByRole('group', { name: 'Трассировка' })
  await group.getByRole('combobox', { name: 'Трассировка' }).selectOption('from')
  await group.getByRole('combobox', { name: 'Глубина' }).selectOption('all')
  await group.getByRole('button', { name: 'Проследить' }).click()
  await expect(page).toHaveURL(/\?sel=2\.1\.1&trace=from&depth=all$/)
  const chain = expectedLit(linked, {
    kind: 'trace',
    start: '2.1.1',
    direction: 'from',
    depth: 'all',
  })
  expect(chain).toEqual(expect.arrayContaining(['2.1.1', '2.3.2', '2.4', '3.3']))
  expect(chain).not.toContain('2.1')
  await expect.poll(() => lit(page)).toEqual(chain)
  await expect(edge(page, '2.1.1>2.3.2')).not.toHaveAttribute('data-dim')

  // PDF: шрифт с ToUnicode, колонтитул без уровня декомпозиции
  const { download, bytes } = await downloadPdf(page)
  expect(download.suggestedFilename()).toMatch(PDF_NAME)
  expect(bytes.toString('latin1')).toContain('/ToUnicode')
  const text = pdfText(bytes)
  for (const word of ['Процессная модель', 'Застройщик', 'Лист 1 из', 'Д.1.1'])
    expect(text, word).toContain(word)
  for (const word of ['Декомпозиция', 'декомпозиц', 'Вся модель', 'Уровень'])
    expect(text, word).not.toContain(word)
  // в адресе — только номера и коды
  expect([...new URL(page.url()).searchParams.keys()].sort()).toEqual(['depth', 'sel', 'trace'])
})

test('гость: в панели узла и процесса из списка «Не связаны» нет кнопок ввода связей', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const calls = await mockApi(page, developer(), undefined, GUEST)
  await page.goto('/developer/process-model')
  await pick(page, '2.3')
  const side = sidePanel(page, 'Процесс 2.3')
  await expect(side.getByRole('button', { name: 'Открыть карточку' })).toBeVisible()
  await expect(side.getByRole('button', { name: /^\+ / })).toHaveCount(0)
  await side.getByRole('button', { name: 'Закрыть панель' }).click()
  await unlinkedList(page).locator('[data-unlinked="2.10"]').click()
  const free = sidePanel(page, 'Процесс 2.10')
  await expect(free.getByRole('button', { name: 'Открыть карточку' })).toBeVisible()
  await expect(free.getByRole('button', { name: /^\+ / })).toHaveCount(0)
  expect(calls.filter((c) => !c.startsWith('PUT /me/ui-preferences/'))).toEqual([])
})

test('связь, добавленная в карточке процесса, появляется стрелкой без перезагрузки', async ({
  page,
}) => {
  const calls = await mockApi(page, developer())
  await page.goto('/developer/process-model')
  const graph = buildModelGraph(modelTreeFixture(), modelFlowsFixture())
  const count = graph.edges.length
  await expect(page.locator('g[data-edge]')).toHaveCount(count)
  await expect(edge(page, '2.10>2.11')).toHaveCount(0)
  const list = unlinkedList(page)
  const unlinked = graph.unlinked.length
  await expect(list.locator('[data-unlinked]')).toHaveCount(unlinked)

  // процесс без связей — из списка «Не связаны»; карточка — из боковой панели
  await list.locator('[data-unlinked="2.10"]').click()
  const side = page.getByRole('complementary', { name: 'Процесс 2.10' })
  await expect(side).toBeVisible()
  await expect(page).toHaveURL(/sel=2\.10$/)
  const card = page.getByRole('dialog', { name: 'Инженерные сети' })
  await expect(card).toHaveCount(0)
  await side.getByRole('button', { name: 'Открыть карточку' }).click()
  await expect(card).toBeVisible()
  await expect(page).toHaveURL(/process=2\.10$/)
  // кнопки вкладки — в режиме правки карточки (ADR-40)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  await card.getByRole('button', { name: '+ Последователь' }).click()
  const form = page.getByRole('dialog', { name: 'Новый последователь · 2.10' })
  await pickProcess(form, 'Процесс-получатель', '2.11')
  // новый выход прямо в окне связи — сразу отмечен в наборе
  await form.getByLabel('Новый выход').fill('Синт-акт готовности сетей')
  await form.getByRole('button', { name: 'Создать выход' }).click()
  await expect(form.getByRole('checkbox', { name: 'Синт-акт готовности сетей' })).toBeChecked()
  await form.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByText('Последователь добавлен')).toBeVisible()
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()

  // оба процесса — на схеме, в списке их больше нет; стрелка прямая
  await expect(page.getByRole('button', { name: 'Связи Д.10 → Д.11: 1' })).toHaveCount(1)
  await expect(list.locator('[data-unlinked]')).toHaveCount(unlinked - 2)
  // новая связь — и в выходах панели узла
  await expect(side.getByRole('region', { name: 'Выходы' })).toContainText(
    'Синт-акт готовности сетей',
  )
  await side.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(page.locator('g[data-edge]')).toHaveCount(count + 1)
  expect(await edge(page, '2.10>2.11').locator('path').first().getAttribute('d')).toMatch(
    /^M[\d.]+ ([\d.]+) L[\d.]+ \1$/,
  )
  expect(calls).toEqual(['POST /process-model/outputs', 'PUT /process-model/links/2.10/2.11'])
  // название связи — не в адресе и не на схеме (панель узла закрыта)
  expect(decodeURIComponent(page.url())).not.toContain('Синт-акт')
  await expect(page.getByText('Синт-акт готовности сетей')).toHaveCount(0)
})

test('последователь без названия: у получателя он предшественник, на схеме — стрелка', async ({
  page,
}) => {
  const calls = await mockApi(page, developer())
  await page.goto('/developer/process-model?process=2.10')
  await expect(edge(page, '2.10>2.11')).toHaveCount(0)
  const card = page.getByRole('dialog', { name: 'Инженерные сети' })
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  await card.getByRole('button', { name: '+ Последователь' }).click()
  const form = page.getByRole('dialog', { name: 'Новый последователь · 2.10' })
  await pickProcess(form, 'Процесс-получатель', '2.11')
  await form.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByText('Последователь добавлен')).toBeVisible()
  // выходов нет — передача строкой «Без названия»
  await expect(
    card.getByRole('list', { name: 'Выходы', exact: true }).locator(':scope > li'),
  ).toContainText('Без названия→ Д.11 — Благоустройство территории')
  await card.getByRole('button', { name: 'Готово' }).click()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()
  await expect(edge(page, '2.10>2.11')).toHaveCount(1)

  // у получателя во вкладке «Входы и выходы» — вход «код — название» отправителя
  await pick(page, '2.11')
  await sidePanel(page, 'Процесс 2.11').getByRole('button', { name: 'Открыть карточку' }).click()
  const target = page.getByRole('dialog').last()
  await target.getByRole('tab', { name: 'Входы и выходы' }).click()
  const predecessor = target
    .getByRole('list', { name: 'Входы', exact: true })
    .locator(':scope > li')
  await expect(predecessor).toContainText('Д.10 — Инженерные сети')
  await expect(predecessor).toHaveCount(1)
  expect(calls).toEqual(['PUT /process-model/links/2.10/2.11'])
})

test('«Во весь экран»: схема занимает окно, панель узла открывается, «Выйти» возвращает настройки', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  await page.getByRole('button', { name: 'Во весь экран' }).click()
  const layer = page.getByRole('group', { name: 'Схема во весь экран' })
  await expect(layer).toBeVisible()
  expect(await layer.boundingBox()).toEqual({ x: 0, y: 0, width: 1440, height: 900 })
  await expect(page.getByRole('searchbox', { name: 'Поиск процесса' })).toHaveCount(0)
  await expect(unlinkedList(page)).toHaveCount(0)
  // холст заполняет слой: ниже малой панели до нижнего края с отступом
  const canvas = (await page.getByRole('group', { name: 'Схема процессной модели' }).boundingBox())!
  expect(canvas.y + canvas.height).toBeGreaterThan(900 - 24)

  await node(page, '2.3').click()
  await expect(page.getByRole('complementary', { name: 'Процесс 2.3' })).toBeVisible()
  // Esc при открытой панели закрывает панель, режим не снимает
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: 'Процесс 2.3' })).toBeHidden()
  await expect(layer).toBeVisible()

  // Tab с узла схемы идёт к следующему узлу, а не к «Вид»
  await node(page, '2.3').focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Вид' })).not.toBeFocused()
  await expect(layer.locator('g[data-process]:focus')).toHaveCount(1)
  await expect(node(page, '2.3')).not.toBeFocused()

  await layer.getByRole('button', { name: 'Выйти' }).click()
  await expect(layer).toHaveCount(0)
  await expect(page.getByText('Показывать на схеме')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Во весь экран' })).toBeFocused()
})

test('«Вписать» → смена размера окна: схема остаётся вписанной, первый вид не возвращается', async ({
  page,
}) => {
  // ширины — от 1280 px: уже список «Не связаны» встаёт над холстом и холст становится шире
  await page.setViewportSize({ width: 1600, height: 1100 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  const first = await view(page)
  expect(first.k).toBe(1)

  // первый вид повторяется при смене размера, пока схему не трогали
  await page.setViewportSize({ width: 1440, height: 1100 })
  await expect.poll(() => view(page)).toEqual(first)

  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  const fitted = await view(page)
  expect(fitted.k).toBeLessThan(0.6)

  // окно стало ниже (высота холста — max(520px, 100vh − 380px)): схема вписана заново под новый размер, а не сброшена к масштабу 1
  await page.setViewportSize({ width: 1300, height: 900 })
  await expect.poll(async () => (await view(page)).k).toBeLessThan(fitted.k)
  const narrow = await view(page)
  expect(narrow.k).toBeGreaterThan(fitted.k / 2)
  // вся схема — на холсте: крайние узлы колонок и рядов
  for (const number of ['1.1', '3.4', '2.15', '2.16'])
    await expect(node(page, number)).toBeInViewport()

  // вид, сдвинутый вручную, смена размера не трогает
  await page.getByRole('button', { name: 'Приблизить' }).click()
  const zoomed = await view(page)
  expect(zoomed.k).toBeCloseTo(narrow.k * 1.5, 5)
  await page.setViewportSize({ width: 1600, height: 1100 })
  await page.waitForTimeout(300)
  expect(await view(page)).toEqual(zoomed)
})

test('«Вписать» → окно уже по ширине: схема вписана заново, масштаб меньше', async ({ page }) => {
  // высота 1100 px — холст 720 px; по ширине схема упирается в холст только в узком окне
  // (при 1000–1440 px по ширине вписывание ограничено высотой холста)
  await page.setViewportSize({ width: 1440, height: 1100 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  const wide = await view(page)

  await page.setViewportSize({ width: 800, height: 1100 })
  await expect.poll(async () => (await view(page)).k).toBeLessThan(wide.k)
  const narrow = await view(page)
  expect(narrow.k).toBeGreaterThan(wide.k / 2)
})

test('фокус с клавиатуры на узле за краем холста показывает его; выбранный узел у края холста — тоже', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  const first = await view(page)

  // узлы на экране: Tab схему не двигает — два соседних по порядку обхода узла целиком на холсте
  // (первый вид оставляет место кнопкам масштаба, поэтому пара — по раскладке, а не по номерам)
  const order = await page
    .locator('g[data-process]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-process') as string))
  const whole = await Promise.all(order.map((number) => inside(page, number)))
  const at = whole.findIndex((ok, i) => ok && whole[i + 1])
  expect(at).toBeGreaterThanOrEqual(0)
  await node(page, order[at]).focus()
  await page.keyboard.press('Tab')
  await expect(node(page, order[at + 1])).toBeFocused()
  expect(await view(page)).toEqual(first)

  // узел, видимый только частью: нажатие мышью (фокус) схему не двигает — иначе узел ушёл бы
  // из-под курсора и нажатие пропало; нажатие выбирает узел — открывается боковая панель, холст
  // становится уже, и выбранный узел показывается целиком, масштаб прежний
  const canvas = (await page.getByRole('group', { name: 'Схема процессной модели' }).boundingBox())!
  const right = canvas.x + canvas.width
  const third = (await node(page, '2.3').boundingBox())!
  // перетаскивание за пустое место холста: у правого края остаётся 40 px узла Д.3
  const from = await blankPoint(page)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + (right - 40 - third.x), from.y, { steps: 5 })
  await page.mouse.up()
  const dragged = await view(page)
  expect(Math.abs(dragged.x - (first.x + right - 40 - third.x))).toBeLessThanOrEqual(2)
  // d3-zoom гасит щелчок сразу после перетаскивания — небольшая пауза, как у человека
  await page.waitForTimeout(150)
  await page.mouse.click(right - 20, third.y + third.height / 2)
  await expect(page).toHaveURL(/sel=2\.3$/)
  const side = page.getByRole('complementary', { name: 'Процесс 2.3' })
  await expect(side).toBeVisible()
  // панель — справа от холста
  const narrowed = (await page
    .getByRole('group', { name: 'Схема процессной модели' })
    .boundingBox())!
  expect(narrowed.width).toBeLessThan(canvas.width)
  expect((await side.boundingBox())!.x).toBeGreaterThanOrEqual(narrowed.x + narrowed.width)
  await expect.poll(() => inside(page, '2.3')).toBe(true)
  const selected = await view(page)
  expect(selected.k).toBe(1)
  expect(selected.x).toBeLessThan(dragged.x)
  // нажатие мышью фокус в панель не переносит
  await expect(side.getByRole('heading', { level: 3 })).not.toBeFocused()
  await side.getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: 'Проектирование' })
  await expect(card).toBeVisible()
  await expect(page).toHaveURL(/process=2\.3$/)
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()
  // узел целиком на холсте: повторный выбор и закрытие панели вид не меняют
  await node(page, '2.3').click()
  await side.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(side).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await view(page)).toEqual(selected)

  // Tab с Д.5 (нижний ряд) на Д.6 (верхний ряд, правее края холста): схема сдвигается, узел
  // целиком на экране
  const far = page.getByRole('button', { name: 'Процесс 2.6 «Закупки и выбор подрядчиков»' })
  await node(page, '2.5').focus()
  await expect(far).not.toBeInViewport()
  const before = await view(page)
  await page.keyboard.press('Tab')
  await expect(far).toBeFocused()
  await expect(far).toBeInViewport({ ratio: 1 })
  const shown = await view(page)
  expect(shown.k).toBe(1)
  expect(shown).not.toEqual(before)
  // Enter выбирает узел: панель узла, фокус — на её заголовке; узел остаётся целиком на холсте
  await page.keyboard.press('Enter')
  const farSide = page.getByRole('complementary', { name: 'Процесс 2.6' })
  await expect(farSide).toBeVisible()
  await expect(farSide.getByRole('heading', { level: 3 })).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => inside(page, '2.6')).toBe(true)
  expect((await view(page)).k).toBe(1)
  // закрытие панели с клавиатуры возвращает фокус на узел (кнопки ввода связей — по пути)
  await farSide.getByRole('button', { name: 'Закрыть панель' }).focus()
  await page.keyboard.press('Enter')
  await expect(farSide).toHaveCount(0)
  await expect(far).toBeFocused()

  // стрелка с клавиатуры: фокус — на заголовке панели, после закрытия — снова на стрелке
  const arrow = page.locator('[data-edge-hit="2.15>2.16"]')
  await arrow.focus()
  await page.keyboard.press('Enter')
  const arrows = page.getByRole('complementary', { name: 'Связи Д.15 → Д.16' })
  await expect(arrows.getByRole('heading', { level: 3 })).toBeFocused()
  await arrows.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(arrows).toHaveCount(0)
  await expect(arrow).toBeFocused()
})

test('ссылка с выбранным узлом за краем холста: узел показан целиком', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  const first = await view(page)
  await page.goto('/developer/process-model?sel=3.4')
  await expect(page.getByRole('complementary', { name: 'Процесс 3.4' })).toBeVisible()
  await expect.poll(() => inside(page, '3.4')).toBe(true)
  expect((await view(page)).k).toBe(1)
  expect(await view(page)).not.toEqual(first)
  // ссылка фокус в панель не переносит
  await expect(
    page.getByRole('complementary', { name: 'Процесс 3.4' }).getByRole('heading', { level: 3 }),
  ).not.toBeFocused()
  // узел первого вида на месте (и при открытой панели): ссылка на видимый узел вид не меняет
  await page.goto('/developer/process-model?sel=1.1')
  await expect(page.getByRole('complementary', { name: 'Процесс 1.1' })).toBeVisible()
  await page.waitForTimeout(300)
  expect(await view(page)).toEqual(first)
})

test('выбор, подсветка и переключатели вид схемы не меняют; старая ссылка с уровнем — вся схема', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page, developer())
  await page.goto('/developer/process-model')
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  // первый вид, схему ещё не двигали: панель справа сужает холст, узлы становятся выше
  const first = await view(page)
  expect(first.k).toBe(1)
  // узел у левого края остаётся целиком на холсте и при открытой панели
  await node(page, '1.1').click()
  await expect(page.getByRole('complementary', { name: 'Процесс 1.1' })).toBeVisible()
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
    await page.getByRole('checkbox', { name }).check()
  await expect(node(page, '1.1')).toContainText(/ВХОДЫ|Входы: —/)
  await page.getByRole('combobox', { name: 'Подсветка' }).selectOption('unit')
  await page.getByRole('combobox', { name: 'Подразделение' }).selectOption({ index: 1 })
  await expect(page.getByRole('combobox', { name: 'Подразделение' })).toHaveValue('застройщик')
  await page
    .getByRole('complementary', { name: 'Процесс 1.1' })
    .getByRole('button', { name: 'Проследить' })
    .click()
  await expect(page).toHaveURL(/trace=both/)
  await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
  await page.waitForTimeout(300)
  expect(await view(page)).toEqual(first)

  // вписанная схема: переключатель меняет размер схемы, масштаб и сдвиг остаются
  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  const fitted = await view(page)
  expect(fitted.k).toBeLessThan(1)
  await page.getByRole('checkbox', { name: 'Входы и выходы' }).uncheck()
  await expect(node(page, '1.1')).not.toContainText('ВХОДЫ')
  await page.getByRole('button', { name: 'Сбросить' }).click()
  await page.getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await view(page)).toEqual(fitted)

  // уровней декомпозиции больше нет: «Раскрыть» в панели нет, старая ссылка с `focus` открывает
  // всю схему, параметр убирается из адреса
  await node(page, '2.3').click()
  await expect(
    page
      .getByRole('complementary', { name: 'Процесс 2.3' })
      .getByRole('button', { name: 'Раскрыть' }),
  ).toHaveCount(0)
  await page.goto('/developer/process-model?focus=2.3&sel=2.3.1')
  await expect(page).toHaveURL(/\/developer\/process-model\?sel=2\.3\.1$/)
  await expect(page.locator('g[data-process]')).toHaveCount(26)
  await expect(page.getByRole('complementary', { name: 'Процесс 2.3.1' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Уровень схемы' })).toHaveCount(0)
})

test('без связей: схемы нет, подсказка и открытый список «Не связаны»', async ({ page }) => {
  await mockApi(page, { tree: modelTreeFixture(), flows: [] })
  await page.goto('/developer/process-model')
  await expect(
    page.getByText(
      'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя',
    ),
  ).toBeVisible()
  await expect(page.locator('g[data-process]')).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Легенда схемы' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeDisabled()
  // все процессы уровня ≥ 2 — в списке
  const all = flatten(modelTreeFixture()).filter((p) => p.depth >= 2).length
  const list = unlinkedList(page)
  await expect(list.getByRole('button', { name: `Не связаны · ${all}` })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(list.locator('[data-unlinked]')).toHaveCount(all)
})

test('замер: 300 процессов и 1000 связей — схема ≤ 2 с', async ({ page }) => {
  const model = syntheticModel(300, 1000)
  expect(flatten(model.tree)).toHaveLength(300)
  // связи между процессами разных уровней: узлы — сами процессы, без подъёма к уровню 2
  const graph = buildModelGraph(model.tree, model.flows)
  expect(new Set(graph.nodes.map((n) => n.process.depth)).size).toBeGreaterThan(1)
  // отсчёт — от последнего ответа API (дерево и связи)
  let served = 0
  await mockApi(page, model, () => (served = Date.now()))
  await page.goto('/developer/process-model')
  await page.waitForFunction(
    ([nodes, arrows]) =>
      document.querySelectorAll('g[data-process]').length >= nodes &&
      document.querySelectorAll('g[data-edge]').length >= arrows,
    [graph.nodes.length, graph.edges.length],
    { polling: 'raf' },
  )
  const buildMs = Date.now() - served
  console.log(
    `[замер] процессная модель: ${buildMs} мс от ответа API, узлов ${graph.nodes.length}, стрелок ${graph.edges.length} (300 процессов, 1000 связей)`,
  )
  expect(buildMs).toBeLessThan(2000)
  await expect(page.locator('g[data-edge]')).toHaveCount(graph.edges.length)
})

// ---------- спринт 37: анализ схемы ----------

/** Свободные тексты и ФИО синтетики: в адрес страницы и localStorage не попадают. */
const FREE_TEXTS = [
  'Синт-выход',
  'Синт-Подрядчик',
  'Синт-Заказчик',
  'Синт-Руководитель',
  'Синт-Главный',
  'Синт-Директор',
  'Синт-Иванов',
  'Синт-Петров',
  'Синт-Девелопмент',
  'Синт-Продажи',
  'Синт-Проектный',
  'Синт-Дирекция',
]

/** Адрес (раскодированный) и всё содержимое localStorage и sessionStorage. */
const stores = (page: Page) =>
  page.evaluate(() => {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i) as string)
        .map((key) => `${key}=${storage.getItem(key)}`)
        .join('\n')
    return [decodeURIComponent(location.href), dump(localStorage), dump(sessionStorage)].join('\n')
  })

/** Узлов на схеме модели анализа: связанные процессы любого уровня. */
const ANALYSIS_NODES = 29

async function openAnalysis(page: Page, search = '', user: unknown = USER) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const calls = await mockApi(page, analysis(), undefined, user)
  await page.goto(`/developer/process-model${search}`)
  await expect(page.locator('g[data-process]')).toHaveCount(ANALYSIS_NODES)
  return calls
}

/** Выбор узла с клавиатуры: узел может быть за краем холста — мышью до него не дотянуться. */
async function pick(page: Page, number: string) {
  await node(page, number).focus()
  await page.keyboard.press('Enter')
}

const combo = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const sidePanel = (page: Page, name: string | RegExp) => page.getByRole('complementary', { name })

test('трассировка: к процессу, от процесса, в обе стороны; соседи и вся цепочка', async ({
  page,
}) => {
  await openAnalysis(page)
  await pick(page, '2.3')
  const side = sidePanel(page, 'Процесс 2.3')
  const group = side.getByRole('group', { name: 'Трассировка' })
  const direction = group.getByRole('combobox', { name: 'Трассировка' })
  const depth = group.getByRole('combobox', { name: 'Глубина' })
  // выбор до «Проследить» схему не меняет
  await direction.selectOption('from')
  await depth.selectOption('neighbours')
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await group.getByRole('button', { name: 'Проследить' }).click()
  await expect(page).toHaveURL(/\?sel=2\.3&trace=from&depth=1$/)
  // от Д.3, соседи: получатели его собственных выходов (подпроцессы — свои узлы)
  await expect.poll(() => lit(page)).toEqual(['2.3', '2.4', '2.8'])
  await expect(node(page, '2.3.2')).toHaveAttribute('data-dim')
  await expect(edge(page, '2.3>2.4')).not.toHaveAttribute('data-dim')
  await expect(edge(page, '2.3>2.8')).not.toHaveAttribute('data-dim')
  await expect(edge(page, '2.2>2.3')).toHaveAttribute('data-dim')
  await expect(combo(page, 'Подсветка')).toHaveValue('trace')

  // при действующей трассировке списки меняют её сразу
  const sets: Record<string, string[]> = {}
  for (const d of ['to', 'from', 'both'] as const)
    for (const n of ['neighbours', 'all'] as const) {
      await direction.selectOption(d)
      await depth.selectOption(n)
      const expected = expectedLit(analysis(), {
        kind: 'trace',
        start: '2.3',
        direction: d,
        depth: n,
      })
      await expect.poll(() => lit(page), `${d} / ${n}`).toEqual(expected)
      await expect(page).toHaveURL(
        new RegExp(`sel=2\\.3&trace=${d}&depth=${n === 'all' ? 'all' : '1'}$`),
      )
      sets[`${d}/${n}`] = expected
    }
  // к Д.3, соседи: источники его входов; связь 2.1.2 → 2.3.1 к Д.3 не поднимается
  expect(sets['to/neighbours']).toEqual(['2.17', '2.2', '2.3'])
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])].sort()
  expect(sets['both/neighbours']).toEqual(union(sets['to/neighbours'], sets['from/neighbours']))
  expect(sets['both/all']).toEqual(union(sets['to/all'], sets['from/all']))
  // вся цепочка — соседи и дальше
  for (const d of ['to', 'from', 'both']) {
    expect(sets[`${d}/all`]).toEqual(expect.arrayContaining(sets[`${d}/neighbours`]))
    expect(sets[`${d}/all`].length).toBeGreaterThan(sets[`${d}/neighbours`].length)
  }
  expect(sets['both/all'].length).toBeLessThan(ANALYSIS_NODES)

  await group.getByRole('button', { name: 'Убрать трассировку' }).click()
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await expect(page).toHaveURL(/\?sel=2\.3$/)
  await expect(combo(page, 'Подсветка')).toHaveValue('none')
})

test('подсветка: направление, подразделение, владелец текстом и должностью; «Сбросить»', async ({
  page,
}) => {
  await openAnalysis(page)
  const reset = page.getByRole('button', { name: 'Сбросить' })
  await expect(reset).toBeDisabled()

  await combo(page, 'Подсветка').selectOption('direction')
  await combo(page, 'Направление').selectOption({ label: 'Синт-Девелопмент (3)' })
  await expect.poll(() => lit(page)).toEqual(['2.1', '2.2', '2.3'])
  // стрелка между подсвеченными узлами не приглушена, остальные — приглушены
  await expect(edge(page, '2.1>2.2')).not.toHaveAttribute('data-dim')
  await expect(edge(page, '2.7>2.8')).toHaveAttribute('data-dim')
  // приглушение — светлые цвета темы, координаты узла прежние
  const fill = (number: string) =>
    node(page, number)
      .locator('rect')
      .first()
      .evaluate((el) => getComputedStyle(el).stroke)
  expect(await fill('2.8')).not.toBe(await fill('2.1'))
  await expect(page).toHaveURL(/\/developer\/process-model$/)

  await combo(page, 'Подсветка').selectOption('unit')
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await combo(page, 'Подразделение').selectOption({ label: 'Синт-Проектный офис (2)' })
  // подпроцесс Д.3.1 — свой узел: подсвечен он, а не Д.3
  await expect.poll(() => lit(page)).toEqual(['2.3.1', '2.4'])
  await expect(page).toHaveURL(/\/developer\/process-model$/)

  // владелец текстом: в адрес не идёт, процессы — в панели
  await combo(page, 'Подсветка').selectOption('owner')
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Руководитель проекта (2)' })
  await expect.poll(() => lit(page)).toEqual(['2.1', '2.2'])
  const owner = sidePanel(page, 'Процессы владельца')
  await expect(owner.getByText('Владелец указан текстом')).toBeVisible()
  await expect(owner.getByRole('region', { name: 'Отвечает за результат' })).toContainText(
    'Отвечает за результат · 2',
  )
  await expect(page).toHaveURL(/\/developer\/process-model$/)
  // «Все процессы» — и те, где он менеджер (Д.14)
  await owner.getByRole('tab', { name: 'Все процессы' }).click()
  await expect.poll(() => lit(page)).toEqual(['2.1', '2.14', '2.2'])
  await owner.getByRole('tab', { name: 'Отвечает за результат' }).click()

  // владелец-должность: в адресе — ключ должности
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Директор по продажам (2)' })
  await expect.poll(() => lit(page)).toEqual(['2.12', '2.13'])
  await expect(owner.getByText('Владелец — должность')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('owner')).toBe(KEY_SALES)
  // строка панели выбирает узел процесса
  await owner
    .getByRole('region', { name: 'Отвечает за результат' })
    .getByRole('button', { name: /Продажи/ })
    .click()
  await expect(sidePanel(page, 'Процесс 2.13')).toBeVisible()
  await expect(node(page, '2.13')).toHaveAttribute('data-selected')

  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await expect(combo(page, 'Подсветка')).toHaveValue('none')
  await expect(page).toHaveURL(/\?sel=2\.13$/)
  await expect(reset).toBeDisabled()
})

test('«Показывать на схеме»: три переключателя меняют узлы и сохраняются после перезагрузки', async ({
  page,
}) => {
  await openAnalysis(page)
  /** Поля из тел выполненных запросов сохранения настройки, по порядку. */
  const saved: string[] = []
  page.on('requestfinished', (request) => {
    if (request.method() !== 'PUT' || !request.url().includes('/me/ui-preferences/')) return
    const { hidden = [] } = request.postDataJSON() as { hidden?: string[] }
    saved.push([...hidden].sort().join())
  })
  const box = async (number: string) => (await node(page, number).boundingBox())!
  const plain = await box('2.2')
  // по умолчанию — сжатый вид: галочек нет
  await expect(page.getByRole('radio', { name: 'Сжатый' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Внешние стороны' })).toHaveCount(0)

  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await expect(node(page, '2.2')).not.toContainText('Владелец')
  await expect(page.getByRole('checkbox', { name: 'Внешние стороны' })).toBeDisabled()
  await page.getByRole('checkbox', { name: 'Владелец' }).check()
  await expect(node(page, '2.2')).toContainText('Владелец: Синт-')
  await page.getByRole('checkbox', { name: 'Входы и выходы' }).check()
  await expect(node(page, '2.2')).toContainText('ВХОДЫ')
  await expect(node(page, '2.2')).toContainText('Синт-выход 1')
  // связь с внешней стороной — только с третьим переключателем
  await expect(node(page, '2.2')).not.toContainText('Синт-выход 44')
  await page.getByRole('checkbox', { name: 'Внешние стороны' }).check()
  await expect(node(page, '2.2')).toContainText('Синт-выход 44')
  const full = await box('2.2')
  expect(full.height).toBeGreaterThan(plain.height)

  // выбор сохранён в учётной записи — после перезагрузки схема та же
  // (сохранение — с задержкой: ждём выполненный запрос, в теле которого все три поля)
  await expect.poll(() => saved.at(-1)).toBe('expanded,external,io,owner')
  await page.reload()
  await expect(page.locator('g[data-process]')).toHaveCount(ANALYSIS_NODES)
  for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
    await expect(page.getByRole('checkbox', { name })).toBeChecked()
  await expect(node(page, '2.2')).toContainText('Владелец: Синт-')
  await expect(node(page, '2.2')).toContainText('Синт-выход 44')
  expect((await box('2.2')).height).toBe(full.height)
  // в localStorage выбор не хранится
  expect(await stores(page)).not.toContain('process-model.view')

  await page.getByRole('checkbox', { name: 'Входы и выходы' }).uncheck()
  await expect(node(page, '2.2')).not.toContainText('Синт-выход 1')
  await expect(page.getByRole('checkbox', { name: 'Внешние стороны' })).toBeDisabled()
})

test('ссылка восстанавливает узел подпроцесса, трассировку, карточку и владельца; уровень из старой ссылки убирается', async ({
  page,
}) => {
  await openAnalysis(page)
  // уровней декомпозиции нет: подпроцессы уровней 3 и 4 — свои узлы общей схемы
  await expect(page.getByRole('navigation', { name: 'Уровень схемы' })).toHaveCount(0)
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await expect(node(page, '2.3.1.1')).toContainText(/в составе Д\.3 —\s?Проект/)
  await pick(page, '2.3')
  await expect(
    sidePanel(page, 'Процесс 2.3').getByRole('button', { name: 'Раскрыть' }),
  ).toHaveCount(0)

  // ссылка: выбранный узел, трассировка и открытая карточка; `focus` прежних ссылок убирается
  await page.goto('/developer/process-model?focus=2.3&process=2.3.1&sel=2.3.1&trace=from&depth=1')
  const card = page.getByRole('dialog', { name: 'Проектирование: этап 1' })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(page).toHaveURL(/\?sel=2\.3\.1&trace=from&depth=1$/)
  await expect(page.locator('g[data-process]')).toHaveCount(ANALYSIS_NODES)
  const side = sidePanel(page, 'Процесс 2.3.1')
  await expect(side).toBeVisible()
  await expect(node(page, '2.3.1')).toHaveAttribute('data-selected')
  const group = side.getByRole('group', { name: 'Трассировка' })
  await expect(group.getByRole('combobox', { name: 'Трассировка' })).toHaveValue('from')
  await expect(group.getByRole('combobox', { name: 'Глубина' })).toHaveValue('neighbours')
  const from = expectedLit(analysis(), {
    kind: 'trace',
    start: '2.3.1',
    direction: 'from',
    depth: 'neighbours',
  })
  expect(from).toEqual(['2.3.1', '2.3.2', '2.4'])
  await expect.poll(() => lit(page)).toEqual(from)

  // ссылка: владелец-должность и выбранный узел
  await page.goto(`/developer/process-model?sel=2.12&owner=${encodeURIComponent(KEY_SALES)}`)
  await expect(sidePanel(page, 'Процесс 2.12')).toBeVisible()
  await expect(combo(page, 'Подсветка')).toHaveValue('owner')
  await expect(combo(page, 'Владелец').locator('option:checked')).toHaveText(
    'Синт-Директор по продажам (2)',
  )
  await expect.poll(() => lit(page)).toEqual(['2.12', '2.13'])
  await sidePanel(page, 'Процесс 2.12').getByRole('button', { name: 'Закрыть панель' }).click()
  await expect(sidePanel(page, 'Процессы владельца')).toBeVisible()
  // должности нет — параметр молча убирается
  await page.goto(`/developer/process-model?owner=${encodeURIComponent('Синт-отдел||синт-стажёр')}`)
  await expect(page).toHaveURL(/\/developer\/process-model$/)
  await expect(page.locator('g[data-process]')).toHaveCount(ANALYSIS_NODES)
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('окно должности в органиграмме → «Показать на модели»: подсвечены процессы должности, в том числе только по матрице', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockAll(page)
  // руководитель блока «Проектирование» — слитая строка органиграммы: два ключа оргструктуры
  // «департамент|блок|должность»; процессы должности — у второго ключа
  const HEAD_KEYS = [
    'Департамент проектирования|Проектирование|главный инженер проекта',
    'Департамент проектирования||главный инженер проекта',
  ]
  await page.route(/\/api\/v1\/orgchart(\?|$)/, (route) => {
    const chart = orgchartFixture()
    for (const department of chart.root.departments)
      for (const block of department.blocks) {
        if (block.name !== 'Проектирование' || !block.head) continue
        const old = block.head.key
        block.head = { ...block.head, key: HEAD_KEYS[0], keys: HEAD_KEYS }
        block.positions = block.positions.map((p) =>
          p.key === old ? { ...p, key: HEAD_KEYS[0], keys: HEAD_KEYS } : p,
        )
      }
    return route.fulfill({ json: chart })
  })
  // схема — модель анализа; процессы должности меняются по ходу сценария
  let processes = POSITION_PROCESSES[KEY_MATRIX]
  const requested: string[] = []
  await page.route('**/api/v1/processes/tree', (route) =>
    route.fulfill({ json: analysisTreeFixture() }),
  )
  await page.route('**/api/v1/process-model', (route) =>
    route.fulfill({ json: { flows: analysisFlowsFixture() } }),
  )
  await page.route('**/api/v1/positions/*', (route) => {
    const raw = new URL(route.request().url()).pathname.split('/positions/')[1]
    requested.push(raw)
    const key = decodeURIComponent(raw)
    return route.fulfill({
      json: {
        ...positionDetail(key),
        name: 'Синт-аналитик',
        processes: key === HEAD_KEYS[1] ? processes : [],
      },
    })
  })
  const show = async () => {
    await page.goto('/developer/orgchart')
    await page
      .getByRole('group', { name: 'Блок «Проектирование»' })
      .getByRole('button', {
        name: 'Руководитель блока, должность Главный инженер проекта: процессы и риски',
      })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Главный инженер проекта' })
    await dialog.getByRole('link', { name: 'Показать на модели' }).click()
    await expect(page).toHaveURL(/\/developer\/process-model\?owner=/)
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('g[data-process]')).toHaveCount(ANALYSIS_NODES)
  }

  // владение и участие только по функциональной матрице: в полях «Владелец» перечня должности нет
  await show()
  // в адресе — все ключи слитой должности; каждый — в пути запроса карточки, закодирован
  expect(new URL(page.url()).searchParams.getAll('owner')).toEqual(HEAD_KEYS)
  expect([...new Set(requested)].sort()).toEqual(HEAD_KEYS.map(encodeURIComponent).sort())
  const owner = sidePanel(page, 'Процессы владельца')
  await expect(owner.getByRole('heading', { name: 'Синт-аналитик' })).toBeVisible()
  await expect(combo(page, 'Подсветка')).toHaveValue('owner')
  await expect(combo(page, 'Владелец').locator('option:checked')).toHaveText('Синт-аналитик')
  await expect(owner.getByRole('region', { name: 'Отвечает за результат' })).toContainText(
    'Владеет по матрице',
  )
  await expect.poll(() => lit(page)).toEqual(['2.12'])
  await owner.getByRole('tab', { name: 'Все процессы' }).click()
  await expect.poll(() => lit(page)).toEqual(['2.12', '2.13'])
  // ключ должности — без ФИО
  expect(decodeURIComponent(page.url())).not.toContain('Синт-')

  // только участие по матрице: подсвечены все процессы должности
  processes = [{ ...POSITION_PROCESSES[KEY_MATRIX][1] }]
  await show()
  await expect(
    sidePanel(page, 'Процессы владельца').getByRole('tab', { selected: true }),
  ).toHaveText('Все процессы')
  await expect.poll(() => lit(page)).toEqual(['2.13'])

  // у должности нет процессов — кнопки нет
  processes = []
  await page.goto('/developer/orgchart')
  await page
    .getByRole('group', { name: 'Блок «Проектирование»' })
    .getByRole('button', {
      name: 'Руководитель блока, должность Главный инженер проекта: процессы и риски',
    })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Главный инженер проекта' })
  await expect(dialog.getByRole('link', { name: 'Открыть карточку должности' })).toBeVisible()
  await expect(dialog.getByText('Загрузка…')).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: 'Показать на модели' })).toHaveCount(0)
})

/**
 * Выгрузка через окно «Выгрузить PDF» (спринт 40): формат и состав; `overview` — только обзорный
 * лист (вид спринта 37). Отсчёт — от нажатия «Выгрузить» в окне.
 */
async function downloadPdf(page: Page, { paper = 'a3', overview = false } = {}) {
  await page.getByRole('button', { name: 'Выгрузить PDF' }).click()
  const dialog = page.getByRole('dialog', { name: 'Выгрузить PDF' })
  await dialog.getByRole('combobox', { name: 'Формат' }).selectOption(paper)
  for (const name of ['Листы по участкам', 'Приложения'])
    await dialog.getByRole('checkbox', { name }).setChecked(!overview)
  const started = Date.now()
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Выгрузить' }).click()
  const download = await downloadPromise
  const ms = Date.now() - started
  const path = await download.path()
  return { download, path, ms, bytes: readFileSync(path) }
}

const PDF_NAME = /^Процессная_модель-Застройщик-\d{8}\.pdf$/

test('PDF схемы с подсветкой по владельцу и всеми переключателями: файл, шрифт, имя', async ({
  page,
}) => {
  await openAnalysis(page)
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
    await page.getByRole('checkbox', { name }).check()
  await combo(page, 'Подсветка').selectOption('owner')
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Главный инженер (5)' })
  // подпроцессы с тем же владельцем — свои узлы
  await expect.poll(() => lit(page)).toEqual(['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.4'])
  if (process.env.PROCESS_MODEL_PNG_OUT) {
    // снимок страницы в этом состоянии: подсвеченные узлы — в поле зрения
    const area = (await page.getByRole('group', { name: 'Схема процессной модели' }).boundingBox())!
    await page.mouse.move(area.x + 500, area.y + 40)
    await page.mouse.down()
    await page.mouse.move(area.x + 100, area.y + 40, { steps: 5 })
    await page.mouse.up()
    await page.getByRole('button', { name: 'Отдалить' }).click()
    await page.screenshot({ path: process.env.PROCESS_MODEL_PNG_OUT, fullPage: true })
  }

  const { download, path, bytes } = await downloadPdf(page, { overview: true })
  await expect(page.getByRole('button', { name: 'Выгрузить PDF' })).toBeEnabled()
  // в имени файла — контур и дата, без владельца
  expect(download.suggestedFilename()).toMatch(PDF_NAME)
  expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
  const raw = bytes.toString('latin1')
  // Open Sans встроен с таблицей ToUnicode — кириллица остаётся текстом
  expect(raw).toContain('/BaseFont /Open#20Sans')
  expect(raw).toContain('/ToUnicode')
  // один лист A3, альбомный
  expect(raw.match(/\/Type \/Page\b/g)).toHaveLength(1)
  expect(raw).toMatch(/\/MediaBox \[0 0 1190\.\d+ 841\.\d+\]/)
  if (process.env.PROCESS_MODEL_PDF_OUT) copyFileSync(path, process.env.PROCESS_MODEL_PDF_OUT)

  // A2 — тот же лист большего формата
  const second = await downloadPdf(page, { paper: 'a2', overview: true })
  expect(second.download.suggestedFilename()).toMatch(PDF_NAME)
  expect(second.bytes.toString('latin1')).toMatch(/\/MediaBox \[0 0 1683\.\d+ 1190\.\d+\]/)
  // выгрузка адрес и хранилища не меняет
  const state = await stores(page)
  for (const text of FREE_TEXTS) expect(state, text).not.toContain(text)
})

test('замер: PDF схемы 300 процессов и 1000 связей с трассировкой', async ({ page }) => {
  const model = syntheticModel(300, 1000)
  await mockApi(page, model)
  const graph = buildModelGraph(model.tree, model.flows)
  await page.goto('/developer/process-model?sel=2.1&trace=both&depth=1')
  await expect(page.locator('g[data-process]')).toHaveCount(graph.nodes.length)
  await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
  const edges = await page.locator('g[data-edge]').count()
  for (const paper of ['a3', 'a2']) {
    const { download, ms, bytes } = await downloadPdf(page, { paper, overview: true })
    console.log(
      `[замер] PDF процессной модели ${paper.toUpperCase()}: ${ms} мс, узлов ${graph.nodes.length}, стрелок ${edges} (300 процессов, 1000 связей), ${Math.round(bytes.length / 1024)} КБ`,
    )
    expect(download.suggestedFilename()).toMatch(PDF_NAME)
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF')
    expect(bytes.toString('latin1')).toContain('/ToUnicode')
    expect(ms).toBeLessThan(15_000)
  }
})

test('после всех действий в адресе и хранилищах браузера нет названий связей, текстов владельцев и ФИО', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  await openAnalysis(page)
  const clean = async (step: string) => {
    const state = await stores(page)
    for (const text of FREE_TEXTS) expect(state, `${step}: ${text}`).not.toContain(text)
  }
  // поиск, переключатели вида
  await page.getByRole('searchbox', { name: 'Поиск процесса' }).fill('Строительство')
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
    await page.getByRole('checkbox', { name }).check()
  await clean('переключатели')
  // стрелка, её связи, строка связи → узел
  await page.locator('[data-edge-hit="2.3>2.4"]').focus()
  await page.keyboard.press('Enter')
  const arrows = sidePanel(page, 'Связи Д.3 → Д.4')
  await expect(arrows).toContainText('Синт-выход 3')
  await clean('стрелка')
  await arrows.getByRole('button', { name: /^Синт-выход 3/ }).click()
  const side = sidePanel(page, 'Процесс 2.4')
  await expect(side).toBeVisible()
  // трассировка
  await side.getByRole('button', { name: 'Проследить' }).click()
  await side.getByRole('combobox', { name: 'Трассировка' }).selectOption('to')
  await side.getByRole('combobox', { name: 'Глубина' }).selectOption('neighbours')
  await clean('трассировка')
  // подсветки
  await combo(page, 'Подсветка').selectOption('direction')
  await combo(page, 'Направление').selectOption({ label: 'Синт-Продажи (3)' })
  await clean('направление')
  await combo(page, 'Подсветка').selectOption('unit')
  await combo(page, 'Подразделение').selectOption({ label: 'Синт-Дирекция строительства (2)' })
  await clean('подразделение')
  await combo(page, 'Подсветка').selectOption('owner')
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Главный инженер (5)' })
  await clean('владелец текстом')
  await side.getByRole('button', { name: 'Закрыть панель' }).click()
  const owner = sidePanel(page, 'Процессы владельца')
  await owner.getByRole('tab', { name: 'Все процессы' }).click()
  await clean('панель владельца')
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Директор по строительству (2)' })
  await expect(page).toHaveURL(/owner=/)
  // в адресе — ключ должности (подразделение и название должности), ФИО владельца нет
  await clean('владелец-должность')
  await owner.getByRole('button', { name: /Строительство/ }).click()
  const build = sidePanel(page, 'Процесс 2.8')
  await expect(build).toContainText('Синт-Иванов И.И.')
  await expect(build).toContainText('Синт-Подрядчик · внешняя сторона')
  await clean('узел')
  // карточка и уровень декомпозиции
  await build.getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: 'Строительство' })
  await expect(card).toBeVisible()
  await clean('карточка')
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()
  // список «Не связаны»: строка поиска — только в состоянии списка
  const list = page.getByRole('region', { name: 'Не связаны' })
  await list.getByRole('searchbox', { name: 'Поиск в списке' }).fill('Синт-Главный')
  await clean('поиск в списке')
  await list.getByRole('searchbox', { name: 'Поиск в списке' }).fill('Инженерные')
  await list.locator('[data-unlinked="2.10"]').click()
  await expect(sidePanel(page, 'Процесс 2.10')).toBeVisible()
  await clean('процесс без связей')
  await page.getByRole('button', { name: 'Сбросить' }).click()
  await page.waitForTimeout(700)
  await clean('сброс')
  // остались только номера и коды полей
  const url = new URL(page.url())
  expect([...url.searchParams.keys()].sort()).toEqual(['sel'])
  // консоль браузера — без свободных текстов
  for (const line of logged) for (const text of FREE_TEXTS) expect(line).not.toContain(text)
})

test('гость: схема, панели, подсветка и PDF доступны; действий правки нет', async ({ page }) => {
  const calls = await openAnalysis(page, '', GUEST)
  await expect(page.locator('g[data-edge]').first()).toBeAttached()
  await expect(page.getByRole('list', { name: 'Легенда схемы' })).toBeVisible()
  // подсветка и переключатели
  await combo(page, 'Подсветка').selectOption('owner')
  await combo(page, 'Владелец').selectOption({ label: 'Синт-Директор по продажам (2)' })
  await expect.poll(() => lit(page)).toEqual(['2.12', '2.13'])
  await expect(sidePanel(page, 'Процессы владельца')).toBeVisible()
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await page.getByRole('checkbox', { name: 'Владелец' }).check()
  await expect(node(page, '2.12')).toContainText('Владелец: ')
  // узел: панель, трассировка, карточка без правки
  await pick(page, '2.3')
  const side = sidePanel(page, 'Процесс 2.3')
  await expect(side.getByRole('region', { name: 'Выходы' })).toContainText('Синт-выход 3')
  await side.getByRole('button', { name: 'Проследить' }).click()
  await expect(page.locator('g[data-process][data-dim]').first()).toBeAttached()
  await side.getByRole('button', { name: 'Открыть карточку' }).click()
  const card = page.getByRole('dialog', { name: 'Проектирование' })
  await expect(card).toBeVisible()
  await expect(card.getByRole('button', { name: 'Редактировать' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Добавить подпроцесс' })).toHaveCount(0)
  await card.getByRole('tab', { name: 'Входы и выходы' }).click()
  await expect(card.getByText('Синт-выход 3').first()).toBeVisible()
  await expect(card.getByRole('button', { name: /^\+ / })).toHaveCount(0)
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  // ввода связей на схеме у гостя нет
  await expect(side.getByRole('button', { name: /^\+ / })).toHaveCount(0)
  // PDF — любой роли
  const { download } = await downloadPdf(page)
  expect(download.suggestedFilename()).toMatch(PDF_NAME)
  // запросы на изменение — только собственная настройка вида
  expect(calls.filter((c) => !c.startsWith('PUT /me/ui-preferences/'))).toEqual([])
})

// ---------- спринт 43: выходы процесса на схеме ----------

/**
 * Модель Застройщика с выходами (ADR-33): у 2.2 выход «Синт-выход 2» передан 2.3, «Синт-акт
 * концепции» не используется; у хаба 3.3 — два неиспользуемых, у 2.10 из «Не связаны» — один.
 */
const withOutputs = (): Model => {
  const model = developer()
  return {
    ...model,
    flows: model.flows.map((f) => (f.id === 2 ? { ...f, output_id: 900 } : f)),
    outputs: [
      output(900, '2.2', 'Синт-выход 2'),
      output(901, '2.2', 'Синт-акт концепции'),
      output(902, '3.3', 'Синт-сводка 1'),
      output(903, '3.3', 'Синт-сводка 2'),
      output(904, '2.10', 'Синт-отчёт сетей'),
    ],
  }
}

/** Названия выходов: в адрес, хранилища и консоль не попадают. */
const OUTPUT_TEXTS = ['Синт-акт', 'Синт-сводка', 'Синт-отчёт', 'Синт-выход']

test('выходы на схеме: маркер «⚠ N», «Проверка модели» → карточка на «Входы и выходы», «Передать…» снимает маркер', async ({
  page,
}) => {
  const logged: string[] = []
  page.on('console', (message) => logged.push(message.text()))
  await page.setViewportSize({ width: 1440, height: 900 })
  const calls = await mockApi(page, withOutputs())
  await page.goto('/developer/process-model')
  const schema = page.getByRole('group', { name: 'Схема процессной модели' })

  // 1. маркер — всегда, без переключателя; только число, названий выходов на схеме нет
  const marker = node(page, '2.2').locator('[data-unused]')
  await expect(marker).toHaveAttribute('data-unused', '1')
  await expect(marker).toHaveText('1')
  await expect(marker).toHaveAccessibleName('Неиспользуемых выходов: 1')
  await expect(node(page, '3.3').locator('[data-unused]')).toHaveAttribute('data-unused', '2')
  await expect(node(page, '2.3').locator('[data-unused]')).toHaveCount(0)
  for (const text of OUTPUT_TEXTS) await expect(schema).not.toContainText(text)
  // процесс без связей — тот же счётчик в строке списка «Не связаны»
  await expect(unlinkedList(page).locator('[data-unlinked="2.10"] [data-unused]')).toHaveText('1')
  // «Входы и выходы» в узле: неиспользуемые выходы — отдельной строкой
  await page.getByRole('radio', { name: 'Расширенный' }).check()
  await page.getByRole('checkbox', { name: 'Входы и выходы' }).check()
  await expect(node(page, '2.2')).toContainText('Не используется')
  await expect(node(page, '2.2')).toContainText('Синт-акт концепции')
  await page.getByRole('checkbox', { name: 'Входы и выходы' }).uncheck()

  // 2. нажатие на маркер: узел выбран, подсветка «Неиспользуемые выходы» (схема вписана — узел
  // целиком на холсте)
  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  await expect.poll(() => inside(page, '2.2')).toBe(true)
  await marker.click()
  await expect(page).toHaveURL(/\/developer\/process-model\?sel=2\.2$/)
  await expect(combo(page, 'Подсветка')).toHaveValue('unused')
  await expect.poll(() => lit(page)).toEqual(['2.2', '3.3'])
  const side = sidePanel(page, 'Процесс 2.2')
  const outputs = side.getByRole('region', { name: 'Выходы' })
  await expect(outputs).toContainText('Синт-акт концепции')
  await expect(outputs).toContainText('Не используется')
  await expect(outputs).toContainText(/кому: .*Проектирование/)

  // 3. «Проверка модели» → строка выхода → узел выбран, карточка на вкладке «Входы и выходы»
  await page.getByRole('button', { name: 'Проверка модели' }).click()
  const checks = sidePanel(page, 'Проверка модели')
  const unused = checks
    .getByRole('region', { name: 'Замечания' })
    .getByRole('region', { name: 'Неиспользуемые выходы' })
  await expect(unused.getByRole('heading')).toHaveText('Неиспользуемые выходы · 4')
  await expect(unused.getByRole('button', { name: 'Снять подсветку' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await unused.getByRole('button', { name: /Синт-акт концепции/ }).click()
  const card = page.getByRole('dialog', { name: 'Разработка концепции проекта' })
  await expect(card).toBeVisible()
  await expect(card.getByRole('tab', { name: 'Входы и выходы' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(card.getByRole('tabpanel', { name: 'Входы и выходы' })).toContainText(
    'Не используется',
  )
  const url = new URL(page.url())
  expect(url.searchParams.get('sel')).toBe('2.2')
  expect(url.searchParams.get('process')).toBe('2.2')
  await card.getByRole('button', { name: 'Закрыть карточку процесса' }).click()
  await expect(card).toBeHidden()
  await expect(side).toBeVisible()

  // 4. «Передать…» из панели: выход передан 2.3 — маркер исчезает, выбор остаётся
  await outputs.getByRole('button', { name: 'Передать выход «Синт-акт концепции»' }).click()
  const transfer = page.getByRole('dialog', { name: 'Передать выход · 2.2' })
  await transfer.getByRole('checkbox', { name: 'Д.3 — Проектирование' }).check()
  await transfer.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Передачи выхода сохранены')).toBeVisible()
  await expect(transfer).toHaveCount(0)
  await expect(marker).toHaveCount(0)
  await expect(outputs).not.toContainText('Не используется')
  await expect(side).toBeVisible()
  await expect(page).toHaveURL(/\/developer\/process-model\?sel=2\.2$/)
  await expect(node(page, '3.3').locator('[data-unused]')).toHaveAttribute('data-unused', '2')
  // неиспользуемые выходы остались (3.3, 2.10) — подсветка остаётся на них
  await expect(combo(page, 'Подсветка')).toHaveValue('unused')
  await expect.poll(() => lit(page)).toEqual(['3.3'])
  // запись — распределение выходов (и собственная настройка вида от переключателя)
  expect(calls.filter((c) => !c.startsWith('PUT /me/ui-preferences/'))).toEqual([
    'PUT /process-model/processes/2.2/distribution',
  ])

  // 5. адрес, хранилища и консоль — без названий выходов
  const state = await stores(page)
  for (const text of OUTPUT_TEXTS) expect(state, text).not.toContain(text)
  for (const line of logged) for (const text of OUTPUT_TEXTS) expect(line, text).not.toContain(text)
})

test('«Передать…» последнего неиспользуемого выхода: маркер исчезает, подсветка снимается, схема не приглушена', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // неиспользуемый выход один — «Синт-акт концепции» у 2.2
  const model = withOutputs()
  await mockApi(page, {
    ...model,
    outputs: (model.outputs ?? []).filter((o) => o.process_number === '2.2'),
  })
  await page.goto('/developer/process-model')
  const marker = node(page, '2.2').locator('[data-unused]')
  await page.getByRole('button', { name: 'Вписать в экран' }).click()
  await expect.poll(() => inside(page, '2.2')).toBe(true)
  await marker.click()
  await expect(combo(page, 'Подсветка')).toHaveValue('unused')
  await expect.poll(() => lit(page)).toEqual(['2.2'])

  const side = sidePanel(page, 'Процесс 2.2')
  const outputs = side.getByRole('region', { name: 'Выходы' })
  await outputs.getByRole('button', { name: 'Передать выход «Синт-акт концепции»' }).click()
  const transfer = page.getByRole('dialog', { name: 'Передать выход · 2.2' })
  await transfer.getByRole('checkbox', { name: 'Д.3 — Проектирование' }).check()
  await transfer.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Передачи выхода сохранены')).toBeVisible()
  await expect(marker).toHaveCount(0)
  // неиспользуемых выходов не осталось: подсветка снята сама, схема не приглушена, выбор остаётся
  await expect(combo(page, 'Подсветка')).toHaveValue('none')
  await expect(page.locator('g[data-process][data-dim]')).toHaveCount(0)
  await expect(side).toBeVisible()
  await expect(page).toHaveURL(/\/developer\/process-model\?sel=2\.2$/)
})
