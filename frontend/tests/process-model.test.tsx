import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Flow } from '../src/api/processModel'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import type { ChartTheme } from '../src/features/orgchart/theme'
import { buildModelGraph } from '../src/features/process-model/graph'
import { buildModelLayout } from '../src/features/process-model/layout'
import { VIEW_FIELDS_ID, type ViewFieldKey } from '../src/features/process-model/viewFields'
import { ModelContent } from '../src/features/process-model/ModelSvg'
import { modelFlowsFixture, modelTreeFixture } from './fixtures/processModel'
import { flow } from './fixtures/processes'
import {
  json,
  mockApi,
  processCard,
  processTab,
  renderApp,
  testUser,
  type TestRole,
} from './helpers'

/**
 * Раздел «Процессная модель» (спринт 36, ADR-26): схема по дереву процессов и связям, поиск,
 * карточка процесса, подсказка без связей. Со спринта 37 нажатие на узел выбирает его, карточка
 * открывается из боковой панели (`process-model-page.test.tsx`). Данные синтетические.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Пустая схема (спринт 42): связей нет — ввод из списка «Не связаны». */
const HINT = 'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя'

/**
 * Тексты, которым на схеме не место: названия связей, внешние стороны и роли процессов
 * (в данных они могут быть ФИО). Проверяется вся разметка — и текст, и атрибуты.
 */
const PRIVATE = ['Синт-выход', 'Синт-Подрядчик', 'Синт-Владелец', 'Синт-Менеджер', 'Синт-Методолог']
/** Сжатый вид: без названий связей и внешних сторон; владелец — в узле всегда */
const PRIVATE_COMPACT = PRIVATE.filter((text) => text !== 'Синт-Владелец')

function api(
  flows: Flow[] = modelFlowsFixture(),
  role: TestRole = 'admin',
  user = testUser(role),
  // ключи в `hidden` настройки «Показывать на схеме» — включённые поля
  shown: string[] = [],
) {
  const tree = modelTreeFixture()
  const flat = (nodes: typeof tree): typeof tree => nodes.flatMap((p) => [p, ...flat(p.children)])
  return mockApi({
    'GET /auth/me': () => json(user),
    'GET /processes/tree': () => json(tree),
    'GET /process-model': () => json({ flows }),
    'GET /me/ui-preferences?prefix=table:': () =>
      json(
        shown.length > 0
          ? [
              {
                key: `table:${VIEW_FIELDS_ID}`,
                value: { hidden: shown, widths: {} },
                updated_at: '2026-12-10',
              },
            ]
          : [],
      ),
    // карточка процесса 2.8
    'GET /processes/2.8': () => json(flat(tree).find((p) => p.number === '2.8')),
    'GET /processes/2.8/positions': () => json([]),
  })
}

/** Узел схемы (<g>); тип HTMLElement — для `within`. */
const node = (number: string) =>
  document.querySelector(`g[data-process="${number}"]`) as unknown as HTMLElement
const box = (number: string) => node(number).querySelector('rect') as SVGRectElement
const num = (el: Element, attr: string) => Number(el.getAttribute(attr))
const canvasTransform = () =>
  document.querySelector('svg[aria-label="Схема процессной модели"] > g')?.getAttribute('transform')

/** Текущий адрес приложения (MemoryRouter) — для проверки, что попадает в URL. */
const location = { current: '' }
function LocationProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location.current = decodeURIComponent(pathname + search)
  }, [pathname, search])
  return null
}

function renderWithLocation(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function open(path = '/developer/process-model') {
  renderApp(path)
  await screen.findByRole('button', { name: 'Процесс 2.1 «Поиск земельных участков»' })
}

describe('«Процессная модель» · схема', () => {
  it('сжатый вид по умолчанию: у узла код, название и владелец, без «в составе …»', async () => {
    api()
    await open()
    const texts = [...node('2.3.1').querySelectorAll('text')].map((t) => t.textContent)
    expect(texts[0]).toBe('Д.3.1')
    expect(texts.some((t) => t?.startsWith('Владелец: '))).toBe(true)
    expect(texts.some((t) => t?.startsWith('в составе'))).toBe(false)
  })

  it('узлы — связанные процессы любого уровня; предшественник левее последователя; полос нет', async () => {
    // расширенный вид — сохранённой настройкой: «в составе …» только в нём
    api(modelFlowsFixture(), 'admin', testUser('admin'), ['expanded'])
    await open()
    expect(screen.getByRole('heading', { name: 'Процессная модель', level: 2 })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Процессная модель' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    // заголовок верхней панели — название раздела
    expect(screen.getByRole('heading', { name: 'Процессная модель', level: 1 })).toBeVisible()
    // полос и уровней декомпозиции нет (спринт 42, ADR-31)
    expect(document.querySelectorAll('g[data-band]')).toHaveLength(0)
    const graph = buildModelGraph(modelTreeFixture(), modelFlowsFixture())
    expect(document.querySelectorAll('g[data-process]')).toHaveLength(graph.nodes.length)
    // подпроцессы со связями — свои узлы со строкой «в составе …»; без связей — не на схеме
    expect(node('2.3.1')).not.toBeNull()
    // строка «в составе …» — код родителя по карте, до двух строк
    expect(within(node('2.3.1')).getByText('в составе Д.3 —')).toBeInTheDocument()
    expect(within(node('2.3.1')).getByText('Проектирование')).toBeInTheDocument()
    // тип процесса — полоса слева и рамка цвета типа
    const stripe = node('2.3.1')?.querySelector('[data-type-stripe]')
    expect(stripe).toHaveAttribute('data-type-stripe', 'core')
    expect(stripe).toHaveAttribute('fill', 'var(--sand-400)')
    expect(box('2.3.1')).toHaveAttribute('stroke', 'var(--sand-400)')
    expect(node('1.1')?.querySelector('[data-type-stripe]')).toHaveAttribute(
      'fill',
      'var(--graphite-700)',
    )
    expect(node('2.10')).toBeNull()
    expect(within(node('2.8')).getByText('Д.8')).toBeInTheDocument()
    expect(within(node('2.8')).getByText('Строительство')).toBeInTheDocument()
    // цепочка 2.1 → 2.2 → 2.3 → 2.4 — слева направо
    const xs = ['2.1', '2.2', '2.3', '2.4'].map((n) => num(box(n), 'x'))
    expect(new Set(xs).size).toBe(4)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    // узел с пятью входами выше обычного узла
    expect(num(box('3.3'), 'height')).toBeGreaterThan(num(box('2.1'), 'height'))
    // легенда — цвета типов, у которых есть узлы
    expect(screen.getByRole('list', { name: 'Легенда схемы' })).toHaveTextContent(
      'Основные бизнес-процессы',
    )
    // расширенный вид без «Владелец»: тексты владельца, связей и сторон на схеме нет совсем
    for (const text of PRIVATE) expect(document.body.innerHTML).not.toContain(text)
  })

  it('связи одной пары — одно ребро со счётчиком; связи к предкам не поднимаются; внешние и разрыв не рисуются', async () => {
    api([
      ...modelFlowsFixture(),
      flow(90, 'Синт-выход 90', { source_number: '2.3', target_number: '2.4' }),
      flow(91, 'Синт-выход 91', { source_number: '2.3', target_number: '2.4' }),
    ])
    await open()
    // 2.3 → 2.4 трижды — одна стрелка, счётчик 3; 2.3.1 → 2.4 — своя стрелка
    // на экране подпись стрелки несёт область нажатия (спринт 37), линия и наконечник — в группе
    expect(screen.getByRole('button', { name: 'Связи Д.3 → Д.4: 3' })).toHaveAttribute(
      'data-edge-hit',
      '2.3>2.4',
    )
    const edge = document.querySelector('g[data-edge="2.3>2.4"]') as Element
    expect(edge).toHaveAttribute('data-count', '3')
    expect(edge.querySelectorAll('path')).toHaveLength(2)
    const badge = document.querySelector('[data-badge="2.3>2.4"]') as Element
    expect(within(badge as HTMLElement).getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Связи Д.3.1 → Д.4: 1' })).toBeInTheDocument()
    // одна связь — без счётчика
    expect(screen.getByRole('button', { name: 'Связи Д.1 → Д.2: 1' })).toBeInTheDocument()
    expect(document.querySelector('[data-badge="2.1>2.2"]')).toBeNull()
    // связи подпроцессов 2.9 между собой — стрелки между их узлами
    expect(document.querySelector('g[data-edge="2.9.1>2.9.2"]')).not.toBeNull()
    const edges = buildModelGraph(modelTreeFixture(), modelFlowsFixture()).edges.length
    expect(document.querySelectorAll('[data-edge]')).toHaveLength(edges)
    expect(document.querySelectorAll('[data-edge-hit]')).toHaveLength(edges)
    // ветвления сетей отмечены точками
    expect(document.querySelectorAll('[data-junction]').length).toBeGreaterThan(0)
    // названия связей, внешние стороны и роли процессов на схему не выводятся — ни текстом,
    // ни в атрибутах
    for (const text of PRIVATE_COMPACT) expect(document.body.innerHTML).not.toContain(text)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('без связей — пустая схема с подсказкой и открытым списком «Не связаны»', async () => {
    api([])
    renderApp('/developer/process-model')
    expect(await screen.findByText(HINT)).toBeVisible()
    expect(document.querySelectorAll('g[data-process]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-edge]')).toHaveLength(0)
    const list = screen.getByRole('region', { name: 'Не связаны' })
    const all = buildModelGraph(modelTreeFixture(), []).unlinked.length
    expect(within(list).getByRole('button', { name: `Не связаны · ${all}` })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    // прежней подсказки о вкладке «Связи» нет
    expect(screen.queryByText(/вкладке «Связи»/)).not.toBeInTheDocument()
  })

  it('связи есть, но стрелок нет — подсказка о том, какие связи на схеме не показаны', async () => {
    api([
      flow(2, 'Синт-выход 2', { source_text: 'Синт-Подрядчик', target_number: '2.8' }),
      flow(3, 'Синт-выход 3', { source_number: '2.3' }),
      flow(4, 'Синт-выход 4', { source_number: '4.7', source_missing: true, target_number: '2.9' }),
    ])
    renderApp('/developer/process-model')
    await screen.findByRole('button', { name: 'Процесс 2.8 «Строительство»' })
    expect(
      await screen.findByText(
        'Стрелок пока нет: связи есть только с внешней стороной, без второй стороны или с процессом, которого нет в перечне',
      ),
    ).toHaveAttribute('role', 'note')
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(document.querySelectorAll('[data-edge]')).toHaveLength(0)
    for (const text of PRIVATE_COMPACT) expect(document.body.innerHTML).not.toContain(text)
  })

  it('перечень пуст — пояснение вместо схемы, без подсказки о связях', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /processes/tree': () => json([]),
      'GET /process-model': () => json({ flows: [] }),
    })
    renderApp('/developer/process-model')
    expect(await screen.findByText(/^Нет данных: загрузите карту бизнес-процессов/)).toBeVisible()
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Легенда схемы' })).not.toBeInTheDocument()
  })
})

describe('«Процессная модель» · поиск и карточка', () => {
  const dimmed = () =>
    [...document.querySelectorAll('g[data-process]')].filter(
      (g) => g.getAttribute('opacity') === '0.35',
    ).length

  it('поиск по названию, коду и номеру подсвечивает узлы процессов на схеме', async () => {
    api()
    await open()
    const search = screen.getByRole('searchbox', { name: 'Поиск процесса' })
    const total = document.querySelectorAll('g[data-process]').length
    expect(dimmed()).toBe(0)

    // подпроцесс 2.3.2 «Проектирование: этап 2» — свой узел (спринт 42), не узел 2.3
    await userEvent.type(search, 'проектирование: этап 2')
    expect(await screen.findByText('Найдено на схеме: 1')).toBeInTheDocument()
    expect(box('2.3.2')).toHaveAttribute('fill', 'var(--sky-300)')
    expect(node('2.3.2')).toHaveAttribute('opacity', '1')
    expect(box('2.3')).toHaveAttribute('fill', 'var(--white)')
    expect(dimmed()).toBe(total - 1)

    // код карты
    await userEvent.clear(search)
    await userEvent.type(search, 'ш.3')
    expect(await screen.findByText('Найдено на схеме: 1')).toBeInTheDocument()
    expect(box('3.3')).toHaveAttribute('fill', 'var(--sky-300)')
    expect(box('2.3')).toHaveAttribute('fill', 'var(--white)')

    // номер: 2.1 и 2.12–2.17 (2.10 и 2.11 без связей — не на схеме)
    await userEvent.clear(search)
    await userEvent.type(search, '2.1')
    expect(await screen.findByText('Найдено на схеме: 7')).toBeInTheDocument()

    await userEvent.clear(search)
    await userEvent.type(search, 'такого процесса нет')
    expect(await screen.findByText('Ничего не найдено')).toBeInTheDocument()
    expect(dimmed()).toBe(total)

    await userEvent.clear(search)
    expect(dimmed()).toBe(0)
    expect(screen.queryByText(/^(Найдено на схеме|Ничего не найдено)/)).not.toBeInTheDocument()
  })

  it('нажатие на узел карточку не открывает: узел выбран, карточка — кнопкой боковой панели', async () => {
    api()
    await open()
    // d3-zoom в jsdom не обрабатывает mousedown от user-event (нет event.view) — щелчок без него
    fireEvent.click(screen.getByRole('button', { name: 'Процесс 2.8 «Строительство»' }))
    const side = await screen.findByRole('complementary', { name: 'Процесс 2.8' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(box('2.8')).toHaveAttribute('stroke', 'var(--ink-900)')
    expect(box('2.8')).toHaveAttribute('stroke-width', '2.5')
    await userEvent.click(within(side).getByRole('button', { name: 'Открыть карточку' }))
    const card = await processCard('Строительство')
    expect(within(card).getByRole('tab', { name: 'Входы и выходы' })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Редактировать' })).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // узел остаётся выбранным, пока открыта панель
    expect(box('2.8')).toHaveAttribute('stroke-width', '2.5')
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    expect(box('2.8')).toHaveAttribute('stroke-width', '1.5')

    fireEvent.keyDown(screen.getByRole('button', { name: 'Процесс 2.8 «Строительство»' }), {
      key: 'Enter',
    })
    expect(await screen.findByRole('complementary', { name: 'Процесс 2.8' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('?process=<номер подпроцесса> — карточка подпроцесса; узел не выбран (выбор — `sel`)', async () => {
    api()
    await open('/developer/process-model?process=2.3.1')
    expect(await processCard('Проектирование: этап 1')).toBeInTheDocument()
    expect(box('2.3')).toHaveAttribute('stroke-width', '1.5')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('гость: раздел в меню, схема видна, в карточке нет правки', async () => {
    api(modelFlowsFixture(), 'viewer')
    await open()
    expect(screen.getByRole('link', { name: 'Процессная модель' })).toHaveAttribute(
      'href',
      '/developer/process-model',
    )
    expect(document.querySelectorAll('[data-edge]')).toHaveLength(
      buildModelGraph(modelTreeFixture(), modelFlowsFixture()).edges.length,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Процесс 2.8 «Строительство»' }))
    const side = await screen.findByRole('complementary', { name: 'Процесс 2.8' })
    // ввода связей на схеме у гостя нет (спринт 42)
    expect(within(side).queryByRole('button', { name: /^\+ / })).not.toBeInTheDocument()
    await userEvent.click(within(side).getByRole('button', { name: 'Открыть карточку' }))
    const card = await processCard('Строительство')
    expect(within(card).queryByRole('button', { name: 'Редактировать' })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Удалить' })).not.toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: 'Добавить подпроцесс' }),
    ).not.toBeInTheDocument()
    // вкладка «Входы и выходы»: списки видны, кнопок добавления и правки нет
    const flows = await processTab(card, 'Входы и выходы')
    expect(await within(flows).findByText('Синт-выход 7')).toBeInTheDocument()
    for (const name of [
      /^\+ /,
      /^Изменить/,
      /^Удалить/,
      /^Передать/,
      /^Переименовать/,
      'Сохранить',
      'Отменить',
    ])
      expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it('смена контура при открытой карточке: номер процесса из адреса убирается', async () => {
    api(modelFlowsFixture(), 'admin', testUser('admin', ['developer', 'mc']))
    renderWithLocation('/developer/process-model?process=2.8')
    expect(await processCard('Строительство')).toBeInTheDocument()
    expect(location.current).toBe('/developer/process-model?process=2.8')

    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    await waitFor(() => expect(location.current).toBe('/mc/process-model'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Процессная модель', level: 2 })).toBeVisible()
  })

  it('узел за краем холста получил фокус с клавиатуры — схема сдвигается к нему', async () => {
    api()
    await open()
    // холст 800 × 600; узел 2.17 — за правым краем, остальные — на экране
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (!this.hasAttribute('data-process')) return new DOMRect(0, 0, 800, 600)
      return new DOMRect(this.getAttribute('data-process') === '2.17' ? 2000 : 100, 0, 200, 60)
    })
    // чем вызван фокус, jsdom не различает: признак «с клавиатуры» задаёт тест
    // (в браузере — e2e «фокус с клавиатуры»)
    let keyboard = true
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ':focus-visible' ? keyboard : matches.call(this, selector)
    })

    // узел на экране — схема стоит на месте
    const before = canvasTransform()
    act(() => node('2.2').focus())
    expect(canvasTransform()).toBe(before)
    // узел за краем, но фокус — от нажатия мышью: схема не уходит из-под курсора
    keyboard = false
    act(() => node('2.17').focus())
    expect(canvasTransform()).toBe(before)

    keyboard = true
    act(() => node('2.16').focus())
    act(() => node('2.17').focus())
    const layout = buildModelLayout(buildModelGraph(modelTreeFixture(), modelFlowsFixture()))
    const far = layout.nodes.find((n) => n.number === '2.17')
    // jsdom: размер холста 0 × 0 — центр экрана в точке (0, 0)
    expect(canvasTransform()).toBe(
      `translate(${-((far?.x ?? 0) + (far?.w ?? 0) / 2)},${-((far?.y ?? 0) + (far?.h ?? 0) / 2)}) scale(1)`,
    )
    // фокус на кнопке масштаба схему не двигает
    const moved = canvasTransform()
    act(() => screen.getByRole('button', { name: 'Приблизить' }).focus())
    expect(canvasTransform()).toBe(moved)
  })
})

describe('ModelContent — один SVG для экрана и PDF', () => {
  /** Тема PDF: значения токенов разрешены, без var(). */
  const theme: ChartTheme = {
    color: (token) => `#${token.length}a2b3c`.slice(0, 7),
    font: 'Open Sans',
    bold: 'bold',
  }

  it('без обработчика — статичная разметка: нет <marker>, var(), кнопок и foreignObject; кириллица — текстом', () => {
    const layout = buildModelLayout(buildModelGraph(modelTreeFixture(), modelFlowsFixture()), {
      fields: new Set<ViewFieldKey>(['expanded']),
    })
    const svg = renderToStaticMarkup(
      <svg xmlns="http://www.w3.org/2000/svg" width={layout.width} height={layout.height}>
        <ModelContent layout={layout} theme={theme} />
      </svg>,
    )
    expect(svg).not.toContain('<marker')
    expect(svg).not.toContain('marker-end')
    expect(svg).not.toContain('var(')
    expect(svg).not.toContain('button')
    expect(svg).not.toContain('foreignObject')
    expect(svg).not.toContain('class=')
    expect(svg).not.toContain('opacity="0.35"')
    expect(svg).not.toContain('role="region"')
    for (const text of PRIVATE) expect(svg).not.toContain(text)
    expect(svg).toContain('font-family="Open Sans"')
    // кириллица — настоящие текстовые узлы, а не кривые
    expect(svg).toMatch(/<text[^>]*>Строительство<\/text>/)
    expect(svg).toMatch(/<text[^>]*>Д\.8<\/text>/)
    expect(svg).toMatch(/<text[^>]*>в составе Д\.3 —<\/text>/)
    // полоса типа — путём с цветом темы у каждого узла
    expect(svg.match(/data-type-stripe=/g)).toHaveLength(layout.nodes.length)
    expect(svg).toMatch(
      new RegExp(`data-type-stripe="core" d="[^"]+" fill="${theme.color('sand-400')}"`),
    )
    // наконечник — закрашенный треугольник путём: у каждого ребра линия и наконечник
    expect(svg.match(/data-edge=/g)).toHaveLength(layout.edges.length)
    expect(svg.match(/ Z"/g)?.length).toBeGreaterThanOrEqual(layout.edges.length)
    expect(svg.match(/<circle/g)).toHaveLength(layout.junctions.length)
  })

  it('с обработчиком узлы — кнопки с подписью, доступные с клавиатуры', () => {
    const layout = buildModelLayout(buildModelGraph(modelTreeFixture(), modelFlowsFixture()))
    const svg = renderToStaticMarkup(
      <svg>
        <ModelContent layout={layout} theme={theme} onSelect={() => undefined} />
      </svg>,
    )
    expect(svg.match(/role="button"/g)).toHaveLength(layout.nodes.length)
    expect(svg).toContain('aria-label="Процесс 2.8 «Строительство»"')
    expect(svg).toContain('tabindex="0"')
  })
})
