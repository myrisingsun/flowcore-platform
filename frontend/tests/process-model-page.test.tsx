import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  BrowserRouter,
  MemoryRouter,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import type { ChartTheme } from '../src/features/orgchart/theme'
import { focusableIn } from '../src/components/ModalLayer'
import { buildModelGraph } from '../src/features/process-model/graph'
import { highlightOf, type Highlight } from '../src/features/process-model/highlight'
import { buildModelLayout } from '../src/features/process-model/layout'
import { ModelContent } from '../src/features/process-model/ModelSvg'
import { NodePanel } from '../src/features/process-model/ModelPanel'
import type { ModelActive, TraceOptions } from '../src/features/process-model/trace'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  KEY_BUILD,
  KEY_BUILD_2,
  KEY_MANAGER,
  KEY_MATRIX,
  KEY_MATRIX_2,
  KEY_SALES,
  POSITION_PROCESSES,
  pointsFixture,
  positionFixture,
  processPointsFixture,
} from './fixtures/processModel'
import { flow } from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import {
  json,
  mockApi,
  processCard,
  testUser,
  type TestRole,
  modelChips,
  modelCombo,
  modelField,
  modelRadio,
  openModelPanel,
  closeModelWindow,
} from './helpers'

/**
 * Раздел «Процессная модель», анализ схемы (спринт 37, ADR-27): выбор узла и стрелки, боковая
 * панель, подсветка, трассировка, «Показывать на схеме», уровни декомпозиции и адрес страницы.
 * Данные синтетические: владельцы, названия связей и внешние стороны — «Синт-…».
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

const enc = encodeURIComponent
const PATH = '/developer/process-model'
const PREFS_ID = 'table:process-model.view'

type Handler = (init?: RequestInit) => Response | Promise<Response>

interface ApiOptions {
  role?: TestRole
  /** сохранённые поля «Показывать на схеме» */
  shown?: string[]
  /** тела PUT настройки по порядку */
  puts?: unknown[]
  /** замена обработчиков */
  extra?: Record<string, Handler>
}

function api({ role = 'admin', shown, puts = [], extra = {} }: ApiOptions = {}) {
  const tree = analysisTreeFixture()
  const flat = (nodes: typeof tree): typeof tree => nodes.flatMap((p) => [p, ...flat(p.children)])
  return mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree),
    'GET /process-model': () => json({ flows: analysisFlowsFixture() }),
    'GET /me/ui-preferences?prefix=table:': () =>
      json(
        shown
          ? [{ key: PREFS_ID, value: { hidden: shown, widths: {} }, updated_at: '2026-12-06' }]
          : [],
      ),
    [`PUT /me/ui-preferences/${PREFS_ID}`]: (init) => {
      const body = JSON.parse(String(init?.body)) as unknown
      puts.push(body)
      return json({ key: PREFS_ID, value: body, updated_at: '2026-12-06T10:00:00Z' })
    },
    ...Object.fromEntries(
      Object.keys(POSITION_PROCESSES).map((key) => [
        `GET /positions/${enc(key)}`,
        () => json(positionFixture(key)),
      ]),
    ),
    // карточка процесса 2.8
    'GET /processes/2.8': () => json(flat(tree).find((p) => p.number === '2.8')),
    'GET /processes/2.8/positions': () => json([]),
    ...extra,
  })
}

/** Связи модели и ещё две связи пары 2.3 → 2.4: стрелка со счётчиком 3 (спринт 42 — без подъёма). */
const pairFlows = () => [
  ...analysisFlowsFixture(),
  flow(90, 'Синт-выход 90', { source_number: '2.3', target_number: '2.4' }),
  flow(91, 'Синт-выход 91', { source_number: '2.3', target_number: '2.4' }),
]

/** Адрес приложения (MemoryRouter) и переход по истории — «назад» и «вперёд» браузера. */
const router: { location: string; navigate: NavigateFunction | null } = {
  location: '',
  navigate: null,
}
function RouterProbe() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    router.location = pathname + search
    router.navigate = navigate
  }, [pathname, search, navigate])
  return null
}

const FIRST = 'Процесс 2.1 «Поиск земельных участков»'
/** Сообщение о `focus`, который нельзя раскрыть. */
const NOTICE = /показана вся модель/

/** `wait` — подпись кнопки (узла) или текст, появления которых ждать. */
async function open(path = PATH, wait: string | { text: string } = FIRST) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <RouterProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  if (typeof wait === 'string') await screen.findByRole('button', { name: wait })
  else await screen.findByText(wait.text)
}

const KEYS = ['focus', 'process', 'sel', 'trace', 'depth', 'owner', 'position']
/** Параметры адреса в постоянном порядке, значения раскодированы; пусто — параметров нет. */
function canonical(search: string): string {
  const params = [...new URLSearchParams(search)]
  params.sort((a, b) => KEYS.indexOf(a[0]) - KEYS.indexOf(b[0]))
  return params.length > 0 ? `?${params.map(([key, value]) => `${key}=${value}`).join('&')}` : ''
}
const query = () => {
  expect(router.location.startsWith(PATH)).toBe(true)
  return canonical(router.location.slice(PATH.length))
}
const go = (delta: number) => act(() => void router.navigate?.(delta))

/** Узел схемы (<g>); тип HTMLElement — для `within`. */
const node = (number: string) =>
  document.querySelector(`g[data-process="${number}"]`) as unknown as HTMLElement
const box = (number: string) => node(number).querySelector('rect') as SVGRectElement
const hit = (id: string) => document.querySelector(`[data-edge-hit="${id}"]`) as Element
const edge = (id: string) => document.querySelector(`g[data-edge="${id}"]`) as Element
const attrs = (selector: string, attr: string) =>
  [...document.querySelectorAll(selector)].map((el) => el.getAttribute(attr) as string).sort()
const allNodes = () => attrs('g[data-process]', 'data-process')
/** Неприглушённые узлы и стрелки схемы. */
const lit = () => ({
  nodes: attrs('g[data-process]:not([data-dim])', 'data-process'),
  edges: attrs('g[data-edge]:not([data-dim])', 'data-edge'),
})
const dimmed = () => document.querySelectorAll('g[data-process][data-dim]').length

/** Ожидаемая подсветка — тем же ядром, что и страница (ядро проверено отдельно). */
function expected(highlight: Highlight) {
  const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
  const active = highlightOf(graph, highlight) as ModelActive
  return { nodes: [...active.nodes].sort(), edges: [...active.edges].sort() }
}

// d3-zoom в jsdom не обрабатывает mousedown от user-event (нет event.view) — щелчок без него
const clickNode = (number: string) => fireEvent.click(node(number))
const panel = (name: string | RegExp) => screen.findByRole('complementary', { name })
const combo = modelCombo
const choose = (name: string, option: string | RegExp) =>
  userEvent.selectOptions(combo(name), screen.getByRole('option', { name: option }))
const field = modelField
/** Метка владельца в строке состояния: текст — кнопка, открывает панель владельца. */
const ownerChip = () => screen.getByRole('button', { name: /^Владелец: / })

it('панель процесса: вакансия владельца — одной меткой, без повтора в тексте', async () => {
  const tree = analysisTreeFixture()
  const vacant = (nodes: typeof tree): typeof tree =>
    nodes.map((p) => ({
      ...p,
      children: vacant(p.children),
      ...(p.number === '2.8'
        ? {
            owner: 'Синт-Директор по продажам — вакансия',
            roles_meta: p.roles_meta.map((m) => ({ ...m, vacant: true })),
          }
        : {}),
    }))
  api({ extra: { 'GET /processes/tree': () => json(vacant(tree)) } })
  await open(`${PATH}?sel=2.8`)
  const panel = await screen.findByRole('complementary', { name: 'Процесс 2.8' })
  expect(within(panel).getAllByText(/вакансия/i)).toHaveLength(1)
  expect(within(panel).getByText('Вакансия')).toBeVisible()
})

describe('«Процессная модель» · выбор и боковая панель', () => {
  it('нажатие на узел выбирает его и открывает панель; карточка — кнопкой панели', async () => {
    api()
    await open()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    clickNode('2.8')
    const side = await panel('Процесс 2.8')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(query()).toBe('?sel=2.8')
    expect(node('2.8')).toHaveAttribute('aria-pressed', 'true')
    expect(box('2.8')).toHaveAttribute('stroke-width', '2.5')
    expect(box('2.7')).toHaveAttribute('stroke-width', '1.5')

    expect(within(side).getByText('Д.8')).toBeInTheDocument()
    expect(within(side).getByRole('heading', { name: 'Строительство' })).toBeInTheDocument()
    // владелец-должность — ссылка на окно должности, как в карточке процесса
    expect(
      within(side).getByRole('button', {
        name: 'Синт-Директор по строительству — Синт-Иванов И.И.',
      }),
    ).toHaveAttribute('aria-haspopup', 'dialog')

    const inputs = within(side).getByRole('region', { name: 'Входы' })
    expect(inputs).toHaveTextContent('Входы · 6')
    const rows = within(inputs).getAllByRole('listitem')
    expect(rows.map((li) => li.textContent)).toEqual([
      'Синт-выход 6от: Д.7 Подготовка площадкиПередача другому владельцу: Синт-Владелец',
      'Синт-выход 11от: Д.3 ПроектированиеПередача другому владельцу: Синт-Главный инженер',
      'Синт-выход 12от: Д.9 Технический надзорТот же владелец',
      'Синт-выход 18от: А.3 Управление рискамиПередача другому владельцу: Синт-Владелец',
      'Синт-выход 26от: Ш.1.1 Управление персоналом: этап 1Передача другому владельцу: Синт-Владелец',
      'Синт-выход 30от: Синт-Подрядчик · внешняя сторона',
    ])
    const outputs = within(side).getByRole('region', { name: 'Выходы' })
    expect(
      within(outputs)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Синт-выход 7кому: Д.9 Технический надзорТот же владелецзапускает'])
    // ввод связей на схеме (спринт 42) — рядом с «Открыть карточку»
    expect(within(side).getByRole('button', { name: '+ Предшественник' })).toBeInTheDocument()
    expect(within(side).getByRole('button', { name: '+ Последователь' })).toBeInTheDocument()

    await userEvent.click(within(side).getByRole('button', { name: 'Открыть карточку' }))
    const card = await processCard('Строительство')
    expect(query()).toBe('?process=2.8&sel=2.8')
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(query()).toBe('?sel=2.8')

    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(query()).toBe('')
    expect(box('2.8')).toHaveAttribute('stroke-width', '1.5')
  })

  it('Enter на узле выбирает его; «разрыв» помечен; нажатие на пустой холст снимает выбор', async () => {
    api()
    await open()
    fireEvent.keyDown(node('2.9'), { key: 'Enter' })
    const side = await panel('Процесс 2.9')
    expect(query()).toBe('?sel=2.9')
    const inputs = within(side).getByRole('region', { name: 'Входы' })
    expect(
      within(inputs)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Синт-выход 7от: Д.8 СтроительствоТот же владелецзапускает',
      'Синт-выход 31от: 4.7нет в перечне',
    ])
    // декомпозиции нет (спринт 42): подпроцессы — свои узлы, «Раскрыть» не нужно
    expect(within(side).queryByRole('button', { name: 'Раскрыть' })).not.toBeInTheDocument()

    // другой узел — панель другого узла
    clickNode('2.1')
    expect(await panel('Процесс 2.1')).toBeInTheDocument()
    expect(node('2.9')).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('group', { name: 'Схема процессной модели' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(query()).toBe('')
    // кнопки масштаба — не «пустой холст»
    clickNode('2.1')
    await panel('Процесс 2.1')
    fireEvent.click(screen.getByRole('button', { name: 'Приблизить' }))
    expect(query()).toBe('?sel=2.1')
  })

  it('стрелка: нажатие и Enter выбирают её, панель — связи стрелки; строка выбирает получателя', async () => {
    api({ extra: { 'GET /process-model': () => json({ flows: pairFlows() }) } })
    await open()
    const arrow = screen.getByRole('button', { name: 'Связи Д.3 → Д.4: 3' })
    expect(arrow).toBe(hit('2.3>2.4'))
    fireEvent.click(arrow)
    const side = await panel('Связи Д.3 → Д.4')
    expect(arrow).toHaveAttribute('aria-pressed', 'true')
    expect(edge('2.3>2.4')).toHaveAttribute('data-selected')
    expect(edge('2.3>2.4').querySelector('path')).toHaveAttribute('stroke-width', '3')
    expect(edge('2.1>2.2')).not.toHaveAttribute('data-selected')
    // выбранная стрелка рисуется последней — поверх остальных
    expect([...document.querySelectorAll('g[data-edge]')].pop()).toBe(edge('2.3>2.4'))
    // названия связей — только в панели, не в адресе
    expect(query()).toBe('')
    const rows = within(side).getAllByRole('button', { name: /^Синт-выход/ })
    expect(rows.map((row) => row.textContent)).toEqual([
      'Синт-выход 3Д.3 → Д.4',
      'Синт-выход 90Д.3 → Д.4',
      'Синт-выход 91Д.3 → Д.4',
    ])

    await userEvent.click(rows[1])
    expect(await panel('Процесс 2.4')).toBeInTheDocument()
    expect(query()).toBe('?sel=2.4')
    expect(edge('2.3>2.4')).not.toHaveAttribute('data-selected')

    // Enter на стрелке; панель стрелки — поверх панели узла, закрытие возвращает узел
    fireEvent.keyDown(hit('2.8>2.9'), { key: 'Enter' })
    const next = await panel('Связи Д.8 → Д.9')
    expect(within(next).getByRole('button', { name: /^Синт-выход 7/ })).toHaveTextContent(
      'запускает',
    )
    expect(query()).toBe('?sel=2.4')
    await userEvent.click(within(next).getByRole('button', { name: 'Закрыть панель' }))
    expect(await panel('Процесс 2.4')).toBeInTheDocument()
  })

  it('связь без названия (ADR-31): в панели узла и панели стрелки — «Без названия» приглушённо', async () => {
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: [...pairFlows(), flow(100, '', { source_number: '2.3', target_number: '2.4' })],
          }),
      },
    })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Связи Д.3 → Д.4: 4' }))
    const arrow = await panel('Связи Д.3 → Д.4')
    const emptyName = within(arrow).getByText('Без названия')
    expect(emptyName.className).toMatch(/ioNameEmpty/)
    expect(within(arrow).getAllByRole('button', { name: /^Без названия/ })).toHaveLength(1)

    fireEvent.click(within(arrow).getByRole('button', { name: /^Без названия/ }))
    const node = await panel('Процесс 2.4')
    // предшественники процесса 2.4: у связи без названия главная строка — другая сторона, как в
    // карточке; «Без названия» в панели узла не показывается
    const inputs = within(node).getByRole('region', { name: 'Входы' })
    expect(within(inputs).queryByText('Без названия')).not.toBeInTheDocument()
    const unnamed = within(inputs).getAllByRole('listitem').pop() as HTMLElement
    expect(unnamed).toHaveTextContent(/^Д\.3 — ПроектированиеТот же владелец$/)
    expect(within(unnamed).getByText('Д.3 — Проектирование').className).toMatch(/ioName/)
  })
})

describe('«Процессная модель» · фокус и прокрутка к боковой панели', () => {
  const heading = (side: HTMLElement) => within(side).getByRole('heading', { level: 3 })

  it('панель узла с клавиатуры: фокус — на заголовке; закрытие возвращает фокус на узел', async () => {
    api()
    await open()
    // нажатие мышью фокус не переносит
    clickNode('2.7')
    expect(heading(await panel('Процесс 2.7'))).not.toHaveFocus()

    node('2.8').focus()
    fireEvent.keyDown(node('2.8'), { key: 'Enter' })
    const side = await panel('Процесс 2.8')
    expect(heading(side)).toHaveFocus()
    expect(heading(side)).toHaveAttribute('tabindex', '-1')
    // Enter на уже выбранном узле — снова в панель
    node('2.8').focus()
    fireEvent.keyDown(node('2.8'), { key: 'Enter' })
    expect(heading(side)).toHaveFocus()

    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(node('2.8')).toHaveFocus()
  })

  it('панель стрелки с клавиатуры: фокус — на заголовке; строка связи — на заголовке панели узла; закрытие — на стрелку', async () => {
    api({ extra: { 'GET /process-model': () => json({ flows: pairFlows() }) } })
    await open()
    const arrow = hit('2.3>2.4') as HTMLElement
    arrow.focus()
    fireEvent.keyDown(arrow, { key: 'Enter' })
    const arrows = await panel('Связи Д.3 → Д.4')
    expect(heading(arrows)).toHaveFocus()
    await userEvent.click(within(arrows).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(arrow).toHaveFocus()

    // строка панели заменяет панель: фокус не теряется — переходит на новый заголовок
    fireEvent.keyDown(arrow, { key: 'Enter' })
    const again = await panel('Связи Д.3 → Д.4')
    await userEvent.click(within(again).getByRole('button', { name: /^Синт-выход 90/ }))
    expect(heading(await panel('Процесс 2.4'))).toHaveFocus()
  })

  it('панель владельца: после закрытия фокус — на метке «Процессы владельца», она возвращает панель с фокусом на заголовке', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    const side = await panel('Процессы владельца')
    // выбор в списке фокус из списка не уводит
    expect(combo('Владелец')).toHaveFocus()
    closeModelWindow()
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    const reopen = ownerChip()
    expect(reopen).toHaveFocus()
    await userEvent.click(reopen)
    expect(heading(await panel('Процессы владельца'))).toHaveFocus()
  })

  it('«Процессы владельца» при выбранном узле или стрелке: выбор снимается, панель владельца — с фокусом на заголовке', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    await panel('Процессы владельца')
    closeModelWindow()
    expect(modelChips()).toEqual(['Владелец: Синт-Директор по продажам'])

    clickNode('2.8')
    await panel('Процесс 2.8')
    expect(query()).toBe(`?sel=2.8&owner=${KEY_SALES}`)
    await userEvent.click(ownerChip())
    const side = await panel('Процессы владельца')
    await waitFor(() => expect(heading(side)).toHaveFocus())
    expect(query()).toBe(`?owner=${KEY_SALES}`)
    expect(node('2.8')).toHaveAttribute('aria-pressed', 'false')
    expect(lit().nodes).toEqual(['2.12', '2.13'])

    // стрелка поверх выбранного узла: кнопка снимает и то, и другое
    clickNode('2.7')
    await panel('Процесс 2.7')
    fireEvent.click(hit('2.3>2.4'))
    await panel('Связи Д.3 → Д.4')
    await userEvent.click(ownerChip())
    const again = await panel('Процессы владельца')
    await waitFor(() => expect(heading(again)).toHaveFocus())
    expect(edge('2.3>2.4')).not.toHaveAttribute('data-selected')
    expect(query()).toBe(`?owner=${KEY_SALES}`)
    expect(lit().nodes).toEqual(['2.12', '2.13'])
  })

  it('узкий экран: панель, открытая действием, прокручивается в видимую область; открытая адресом — нет', async () => {
    const scrolled: string[] = []
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: media === '(max-width: 1023px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('aria-label') ?? this.tagName)
    }
    try {
      api()
      await open(`${PATH}?sel=2.7`)
      await panel('Процесс 2.7')
      expect(scrolled).toEqual([])
      clickNode('2.8')
      await panel('Процесс 2.8')
      expect(scrolled).toEqual(['Процесс 2.8'])
      fireEvent.click(hit('2.3>2.4'))
      await panel('Связи Д.3 → Д.4')
      expect(scrolled).toEqual(['Процесс 2.8', 'Связи Д.3 → Д.4'])
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })
})

describe('«Процессная модель» · подсветка', () => {
  it('«Направление» и «Подразделение»: приглушены остальные узлы и стрелки; в адрес значения не идут', async () => {
    api()
    await open()
    expect(dimmed()).toBe(0)
    // ничего не включено — строки состояния нет
    expect(screen.queryByRole('group', { name: 'Сейчас включено' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Направление' })).not.toBeInTheDocument()

    await choose('Подсветить по', 'Направление')
    // значение ещё не выбрано — ничего не приглушено
    expect(dimmed()).toBe(0)
    expect(
      within(combo('Направление'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Не выбрано', 'Синт-Девелопмент (3)', 'Синт-Продажи (3)'])
    await choose('Направление', 'Синт-Девелопмент (3)')
    expect(lit()).toEqual({
      nodes: ['2.1', '2.2', '2.3'],
      edges: ['2.1>2.2', '2.2>2.3'],
    })
    expect(lit()).toEqual(expected({ kind: 'direction', value: 'синт-девелопмент' }))
    // приглушение — светлыми цветами темы, не прозрачностью
    expect(box('2.8')).toHaveAttribute('fill', 'var(--grey-100)')
    expect(box('2.8')).toHaveAttribute('stroke', 'var(--grey-300)')
    expect(node('2.8')).toHaveAttribute('opacity', '1')
    expect(box('2.1')).toHaveAttribute('fill', 'var(--white)')
    expect(edge('2.7>2.8').querySelector('path')).toHaveAttribute('stroke', 'var(--grey-400)')
    expect(edge('2.1>2.2').querySelector('path')).toHaveAttribute('stroke', 'var(--graphite-700)')
    expect(query()).toBe('')

    // подразделение: ответственное у подпроцесса 2.3.1 и бизнес-подразделение 2.4
    await choose('Подсветить по', 'Подразделение')
    expect(dimmed()).toBe(0)
    await choose('Подразделение', 'Синт-Проектный офис (2)')
    // правило узла — ядро подсветки (`highlightOf`); узлы 2.3.1 и 2.4 — свои (спринт 42)
    expect(lit()).toEqual(expected({ kind: 'unit', value: 'синт-проектный офис' }))
    expect(lit().nodes).toEqual(expect.arrayContaining(['2.3.1', '2.4']))
    expect(lit().edges).toContain('2.3.1>2.4')
    expect(query()).toBe('')

    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(dimmed()).toBe(0)
    expect(combo('Подсветить по')).toHaveValue('none')
    expect(screen.queryByRole('combobox', { name: 'Подразделение' })).not.toBeInTheDocument()
  })

  it('владелец текстом: список по группам, панель владельца, в адресе владельца нет', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    const owners = combo('Владелец')
    const groups = [...owners.querySelectorAll('optgroup')]
    expect(groups.map((g) => g.label)).toEqual(['Должности', 'Указаны текстом'])
    expect([...groups[0].querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Синт-Директор по продажам (2)',
      'Синт-Директор по строительству (2)',
    ])
    expect([...groups[1].querySelectorAll('option')].map((o) => o.textContent)).toContain(
      'Синт-Главный инженер (5)',
    )

    await choose('Владелец', 'Синт-Главный инженер (5)')
    expect(lit()).toEqual({
      nodes: ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.4'],
      edges: ['2.3.1.1>2.3.1.2', '2.3.1>2.4', '2.3>2.4'],
    })
    expect(query()).toBe('')
    const side = await panel('Процессы владельца')
    expect(within(side).getByRole('heading', { name: 'Синт-Главный инженер' })).toBeInTheDocument()
    expect(within(side).getByText('Владелец указан текстом')).toBeInTheDocument()
    const result = within(side).getByRole('region', { name: 'Отвечает за результат' })
    expect(
      within(result)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Д.3ПроектированиеВладелец',
      'Д.3.1Проектирование: этап 1Владелец',
      '2.3.1.1Синт-раздел проекта 1Владелец',
      '2.3.1.2Синт-раздел проекта 2Владелец',
      'Д.4Получение разрешительной документацииВладелец',
    ])
    // у владельца-текста участия не бывает: пустого блока нет
    expect(within(side).queryByRole('region', { name: 'Участвует' })).toBeNull()

    // «Синт-Руководитель проекта»: владелец 2.1 и 2.2 (пометка и пробелы не в счёт), менеджер 2.14
    await choose('Владелец', 'Синт-Руководитель проекта (2)')
    expect(lit().nodes).toEqual(['2.1', '2.2'])
    await userEvent.click(within(side).getByRole('tab', { name: 'Все процессы' }))
    expect(lit().nodes).toEqual(['2.1', '2.14', '2.2'])
    expect(
      within(within(side).getByRole('region', { name: 'Менеджер и методолог' })).getByRole(
        'button',
      ),
    ).toHaveTextContent('Д.14Сопровождение сделокМенеджер')
    expect(query()).toBe('')
  })

  it('«Не выбрано» в списке «Владелец» снимает подсветку — у должности и у владельца текстом', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    // «Не выбрано» — пустое значение: первого владельца списка оно не выбирает
    for (const [option, nodes, address] of [
      ['Синт-Директор по строительству (2)', ['2.8', '2.9'], `?owner=${KEY_BUILD_2}`],
      ['Синт-Главный инженер (5)', ['2.3', '2.3.1', '2.3.1.1', '2.3.1.2', '2.4'], ''],
    ] as const) {
      await choose('Владелец', option)
      await waitFor(() => expect(lit().nodes).toEqual(nodes))
      expect(query()).toBe(address)
      await panel('Процессы владельца')

      await choose('Владелец', 'Не выбрано')
      await waitFor(() => expect(dimmed()).toBe(0))
      expect(combo('Владелец')).toHaveValue('')
      expect(combo('Подсветить по')).toHaveValue('owner')
      expect(query()).toBe('')
      expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
      expect(modelChips()).toEqual([])
    }
  })

  it('владелец-должность: процессы — из карточки должности, пока она грузится — по полю «Владелец»', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const calls = api({
      extra: {
        [`GET /positions/${enc(KEY_BUILD)}`]: async () => {
          await gate
          return json(positionFixture(KEY_BUILD))
        },
      },
    })
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по строительству (2)')
    // в адресе — ключ должности (наименьший из слитых), без ФИО
    expect(query()).toBe(`?owner=${KEY_BUILD_2}`)
    const side = await panel('Процессы владельца')
    expect(within(side).getByText('Владелец — должность')).toBeInTheDocument()
    expect(within(side).getByRole('status')).toHaveTextContent('Загрузка…')
    expect(lit()).toEqual({ nodes: ['2.8', '2.9'], edges: ['2.8>2.9', '2.9>2.8'] })

    await act(async () => release())
    // слитая должность — оба ключа; «владеет по матрице» 2.10 — тоже результат: у него нет
    // связей — подсвечена его строка списка «Не связаны» (спринт 42)
    const unlinkedRow = (number: string) =>
      document.querySelector(`[data-unlinked="${number}"]`) as HTMLElement
    await waitFor(() => expect(unlinkedRow('2.10').className).not.toMatch(/unlinkedDim/))
    expect(lit().nodes).toEqual(['2.8', '2.9'])
    expect(unlinkedRow('2.11').className).toMatch(/unlinkedDim/)
    for (const key of [KEY_BUILD, KEY_BUILD_2])
      expect(calls).toHaveBeenCalledWith(`/api/v1/positions/${enc(key)}`, expect.anything())
    const result = within(side).getByRole('region', { name: 'Отвечает за результат' })
    expect(
      within(result)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Д.8СтроительствоВладелец',
      'Д.9Технический надзорВладелец',
      'Д.10Инженерные сетиВладеет по матрице',
    ])
    const part = within(side).getByRole('region', { name: 'Участвует' })
    expect(
      within(part)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Д.3ПроектированиеУчастник по матрице',
      '4.1нет в перечне процессовУчастник по матрице',
    ])
    // процесса 4.1 нет в перечне — строка не кнопка
    expect(within(part).getAllByRole('button')).toHaveLength(1)
    const managed = within(side).getByRole('region', { name: 'Менеджер и методолог' })
    expect(within(managed).getByRole('button')).toHaveTextContent('Д.7Подготовка площадкиМенеджер')

    await userEvent.click(within(side).getByRole('tab', { name: 'Все процессы' }))
    expect(lit()).toEqual({
      nodes: ['2.3', '2.7', '2.8', '2.9'],
      edges: ['2.3>2.8', '2.7>2.8', '2.8>2.9', '2.9>2.8'],
    })
    await userEvent.click(within(side).getByRole('tab', { name: 'Отвечает за результат' }))
    expect(lit().nodes).toEqual(['2.8', '2.9'])

    // строка выбирает узел процесса; подсветка владельца остаётся, панель узла — поверх
    await userEvent.click(within(managed).getByRole('button', { name: /Подготовка площадки/ }))
    const nodePanel = await panel('Процесс 2.7')
    expect(query()).toBe(`?sel=2.7&owner=${KEY_BUILD_2}`)
    expect(lit().nodes).toEqual(['2.8', '2.9'])
    await userEvent.click(within(nodePanel).getByRole('button', { name: 'Закрыть панель' }))
    const again = await panel('Процессы владельца')

    // панель владельца закрывается, подсветка остаётся; кнопка возвращает панель
    await userEvent.click(within(again).getByRole('button', { name: 'Закрыть панель' }))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(lit().nodes).toEqual(['2.8', '2.9'])
    await userEvent.click(ownerChip())
    expect(await panel('Процессы владельца')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(query()).toBe('')
    expect(dimmed()).toBe(0)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('карточка должности не загрузилась — подсветка по полю «Владелец», в панели — ошибка', async () => {
    api({
      extra: {
        [`GET /positions/${enc(KEY_SALES)}`]: () => json({ status: 500, detail: 'Сбой' }, 500),
      },
    })
    await open(`${PATH}?owner=${enc(KEY_SALES)}`)
    const side = await panel('Процессы владельца')
    expect(await within(side).findByRole('alert')).toBeInTheDocument()
    expect(lit().nodes).toEqual(['2.12', '2.13'])
  })

  it('трассировка: направление и глубина, замена подсветки списком и обратно', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Направление')
    await choose('Направление', 'Синт-Продажи (3)')
    expect(lit().nodes).toEqual(['2.12', '2.13', '2.14'])

    clickNode('2.3')
    const side = await panel('Процесс 2.3')
    // выбор узла подсветку не меняет
    expect(lit().nodes).toEqual(['2.12', '2.13', '2.14'])
    const group = within(side).getByRole('group', { name: 'Трассировка' })
    const direction = within(group).getByRole('combobox', { name: 'Трассировка' })
    const depth = within(group).getByRole('combobox', { name: 'Глубина' })
    expect(direction).toHaveValue('both')
    expect(depth).toHaveValue('all')
    expect(
      within(direction)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['К процессу', 'От процесса', 'В обе стороны'])
    expect(
      within(depth)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Соседи', 'Вся цепочка'])

    // списки до «Проследить» ничего не меняют
    await userEvent.selectOptions(direction, 'От процесса')
    expect(query()).toBe('?sel=2.3')
    expect(lit().nodes).toEqual(['2.12', '2.13', '2.14'])

    await userEvent.click(within(group).getByRole('button', { name: 'Включить трассировку' }))
    expect(query()).toBe('?sel=2.3&trace=from&depth=all')
    const chain = expected({ kind: 'trace', start: '2.3', direction: 'from', depth: 'all' })
    expect(lit()).toEqual(chain)
    expect(chain.nodes).toEqual(expect.arrayContaining(['2.3', '2.4', '2.8', '2.9', '3.3']))
    expect(chain.nodes).not.toContain('2.2')
    // трассировка заменила подсветку по «Направлению»
    expect(combo('Подсветить по')).toHaveValue('trace')
    expect(screen.queryByRole('combobox', { name: 'Направление' })).not.toBeInTheDocument()

    // при действующей трассировке списки меняют её сразу
    await userEvent.selectOptions(depth, 'Соседи')
    expect(query()).toBe('?sel=2.3&trace=from&depth=1')
    expect(lit()).toEqual({ nodes: ['2.3', '2.4', '2.8'], edges: ['2.3>2.4', '2.3>2.8'] })
    await userEvent.selectOptions(direction, 'К процессу')
    expect(query()).toBe('?sel=2.3&trace=to&depth=1')
    // связь 2.1.2 → 2.3.1 к 2.3 не поднимается (спринт 42)
    expect(lit()).toEqual({
      nodes: ['2.17', '2.2', '2.3'],
      edges: ['2.17>2.3', '2.2>2.3'],
    })
    await userEvent.selectOptions(direction, 'В обе стороны')
    expect(lit().nodes).toEqual(['2.17', '2.2', '2.3', '2.4', '2.8'])

    // другой узел — трассировка от него
    clickNode('2.13')
    await panel('Процесс 2.13')
    expect(query()).toBe('?sel=2.13&trace=both&depth=1')
    expect(lit()).toEqual(
      expected({ kind: 'trace', start: '2.13', direction: 'both', depth: 'neighbours' }),
    )

    // подсветка списком заменяет трассировку
    await choose('Подсветить по', 'Владелец')
    expect(query()).toBe('?sel=2.13')
    expect(dimmed()).toBe(0)
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    expect(query()).toBe(`?sel=2.13&owner=${KEY_SALES}`)
    await waitFor(() => expect(lit().nodes).toEqual(['2.12', '2.13']))

    // и обратно: трассировка убирает владельца из адреса
    const current = await panel('Процесс 2.13')
    // списки панели помнят последний выбор — «Соседи»
    await userEvent.click(within(current).getByRole('button', { name: 'Включить трассировку' }))
    expect(query()).toBe('?sel=2.13&trace=both&depth=1')
    expect(combo('Подсветить по')).toHaveValue('trace')

    await userEvent.click(within(current).getByRole('button', { name: 'Убрать трассировку' }))
    expect(query()).toBe('?sel=2.13')
    expect(dimmed()).toBe(0)
    expect(combo('Подсветить по')).toHaveValue('none')

    // «Сбросить» убирает и трассировку; выбор узла остаётся
    await userEvent.click(within(current).getByRole('button', { name: 'Включить трассировку' }))
    expect(dimmed()).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(query()).toBe('?sel=2.13')
    expect(dimmed()).toBe(0)
  })

  it('трассировка: быстрая смена обоих списков до обновления адреса — первый выбор не теряется', async () => {
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
    const node = graph.nodes.find((n) => n.number === '2.3')
    if (!node) throw new Error('нет узла 2.3')
    const onTrace = vi.fn()
    const panelWith = (trace: TraceOptions) => (
      <NodePanel
        node={node}
        index={new Map()}
        points={{ points: new Map(), links: new Map() }}
        trace={trace}
        onOpenCard={vi.fn()}
        onTrace={onTrace}
        onClose={vi.fn()}
      />
    )
    // адрес отстаёт: `trace` прежний, пока меняются оба списка
    const { rerender } = render(panelWith({ direction: 'from', depth: 'all' }))
    const direction = screen.getByRole('combobox', { name: 'Трассировка' })
    const depth = screen.getByRole('combobox', { name: 'Глубина' })
    await userEvent.selectOptions(direction, 'К процессу')
    expect(direction).toHaveValue('to')
    await userEvent.selectOptions(depth, 'Соседи')
    expect(onTrace).toHaveBeenLastCalledWith({ direction: 'to', depth: 'neighbours' })
    // адрес изменился не из панели («Назад») — списки идут за ним
    rerender(panelWith({ direction: 'both', depth: 'all' }))
    expect(direction).toHaveValue('both')
    expect(depth).toHaveValue('all')
  })
})

describe('«Процессная модель» · «Показывать на схеме»', () => {
  const texts = (number: string) =>
    [...node(number).querySelectorAll('text')].map((t) => t.textContent)

  it('переключатели меняют содержимое узла и сохраняются в учётной записи', async () => {
    const puts: unknown[] = []
    // расширенный вид включён сохранённой настройкой (переключатель вида — в спринте 44)
    api({ puts, shown: ['expanded'] })
    await open()
    expect(texts('2.8')).toEqual(['Д.8', 'Строительство'])
    for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
      expect(field(name)).not.toBeChecked()
    // «Внешние стороны» — строки разделов «Входы» и «Выходы»: без них не действует
    expect(field('Внешние стороны')).toBeDisabled()

    await userEvent.click(field('Владелец'))
    expect(texts('2.8').join('|')).toContain('Владелец: Синт-Директор по')
    expect(texts('2.8').join('|')).not.toContain('ВХОДЫ')

    await userEvent.click(field('Входы и выходы'))
    expect(texts('2.8')).toEqual(
      expect.arrayContaining([expect.stringMatching(/^ВХОДЫ · \d+$/), '← Синт-выход 6']),
    )
    expect(texts('2.8').some((t) => /^ВЫХОДЫ · \d+$/.test(t ?? ''))).toBe(true)
    // связь с внешней стороной — только с третьим переключателем
    expect(texts('2.2')).toContain('← Синт-выход 15')
    expect(texts('2.2')).not.toContain('← Синт-выход 44')
    expect(field('Внешние стороны')).toBeEnabled()
    await userEvent.click(field('Внешние стороны'))
    expect(texts('2.2')).toContain('← Синт-выход 44')

    // сохраняются только коды полей
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), { timeout: 3000 })
    await waitFor(
      () =>
        expect(puts[puts.length - 1]).toEqual({
          hidden: ['expanded', 'owner', 'io', 'external'],
          widths: {},
        }),
      { timeout: 3000 },
    )
    expect(JSON.stringify(puts)).not.toContain('Синт')
    // выбор узла и подсветка содержимое узлов не меняют
    const before = texts('2.8')
    clickNode('2.8')
    await panel('Процесс 2.8')
    expect(texts('2.8')).toEqual(before)

    await userEvent.click(field('Владелец'))
    expect(texts('2.8').join('|')).not.toContain('Владелец:')
    await waitFor(
      () =>
        expect(puts[puts.length - 1]).toEqual({
          hidden: ['expanded', 'io', 'external'],
          widths: {},
        }),
      { timeout: 3000 },
    )
  })

  it('сохранённый выбор применяется при открытии', async () => {
    api({ shown: ['expanded', 'owner', 'io'] })
    await open()
    await waitFor(() => expect(field('Владелец')).toBeChecked())
    expect(field('Входы и выходы')).toBeChecked()
    expect(field('Внешние стороны')).not.toBeChecked()
    expect(texts('2.1').join('|')).toContain('Владелец: Синт-|Руководитель проекта')
    expect(texts('2.1').some((t) => /^ВХОДЫ · \d+$/.test(t ?? '') || t === 'Входы: —')).toBe(true)
    expect(texts('2.1').some((t) => /^ВЫХОДЫ · \d+$/.test(t ?? '') || t === 'Выходы: —')).toBe(true)
  })
})

describe('«Процессная модель» · вид узла (спринт 44)', () => {
  const texts = (number: string) =>
    [...node(number).querySelectorAll('text')].map((t) => t.textContent ?? '')
  const radio = modelRadio
  /** Пять входов процесса 2.8 — «ещё 2» после трёх строк. */
  const fiveInputs = () =>
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: ['2.1', '2.2', '2.3', '2.4', '2.5'].map((source, i) =>
              flow(200 + i, `Синт-вход ${i + 1}`, { source_number: source, target_number: '2.8' }),
            ),
          }),
      },
    })

  it('по умолчанию — сжатый вид: галочек нет, в узле нет разделов', async () => {
    api()
    await open()
    expect(radio('Сжатый')).toBeChecked()
    expect(radio('Расширенный')).not.toBeChecked()
    expect(screen.queryByRole('checkbox', { name: 'Входы и выходы' })).not.toBeInTheDocument()
    expect(texts('2.8').join('|')).not.toContain('ВХОДЫ')
  })

  it('расширенный вид возвращает ранее выбранные галочки (настройка до спринта 44)', async () => {
    const puts: unknown[] = []
    // до спринта 44 «Входы и выходы» были включены, `expanded` в настройке нет
    api({ puts, shown: ['io'] })
    await open()
    expect(radio('Сжатый')).toBeChecked()
    expect(texts('2.8').join('|')).not.toContain('ВХОДЫ')

    await userEvent.click(radio('Расширенный'))
    expect(field('Входы и выходы')).toBeChecked()
    expect(texts('2.8').some((t) => /^ВХОДЫ · \d+$/.test(t))).toBe(true)
    await waitFor(
      () => expect(puts[puts.length - 1]).toEqual({ hidden: expect.any(Array), widths: {} }),
      { timeout: 3000 },
    )
    const saved = (puts[puts.length - 1] as { hidden: string[] }).hidden
    expect(saved).toEqual(expect.arrayContaining(['io', 'expanded']))
    expect(JSON.stringify(puts)).not.toContain('Синт')
  })

  it('кнопка «Все» включает все переключатели', async () => {
    api()
    await open()
    await userEvent.click(radio('Расширенный'))
    for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
      expect(field(name)).not.toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Все' }))
    for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны', 'Контрольные точки'])
      expect(field(name)).toBeChecked()
  })

  it('«ещё N» открывает панель узла на разделе «Входы»', async () => {
    fiveInputs()
    await open()
    await userEvent.click(radio('Расширенный'))
    await userEvent.click(field('Входы и выходы'))
    const more = node('2.8').querySelector('[role="button"][aria-label^="Все входы"]')
    expect(more).toHaveAttribute('aria-label', 'Все входы: Д.8')
    expect(more).toHaveTextContent('ещё 2')
    fireEvent.keyDown(more as Element, { key: 'Enter' })
    const side = await panel('Процесс 2.8')
    await waitFor(() =>
      expect(side.querySelector('section[aria-label="Входы"] [data-section-title]')).toHaveFocus(),
    )
    expect(query()).toBe('?sel=2.8')

    // повторное нажатие на тот же раздел: фокус снова на заголовке раздела
    ;(side.querySelector('h3') as HTMLElement).focus()
    expect(side.querySelector('[data-section-title]')).not.toHaveFocus()
    fireEvent.keyDown(more as Element, { key: 'Enter' })
    await waitFor(() =>
      expect(side.querySelector('section[aria-label="Входы"] [data-section-title]')).toHaveFocus(),
    )
  })

  it('щелчок мыши по «ещё N» открывает панель на разделе и не выбирает узел второй раз', async () => {
    fiveInputs()
    await open()
    await userEvent.click(radio('Расширенный'))
    await userEvent.click(field('Входы и выходы'))
    const more = node('2.8').querySelector('[role="button"][aria-label^="Все входы"]') as Element
    fireEvent.click(more)
    const side = await panel('Процесс 2.8')
    await waitFor(() =>
      expect(side.querySelector('section[aria-label="Входы"] [data-section-title]')).toHaveFocus(),
    )
    // событие не дошло до обработчика узла и холста: второй выбор узла сбросил бы раздел и фокус
    expect(query()).toBe('?sel=2.8')
    expect(side.querySelector('h3')).not.toHaveFocus()
  })

  it('панель узла, открытая адресом (кнопка «Назад»), на раздел «ещё N» не переходит', async () => {
    fiveInputs()
    await open()
    await userEvent.click(radio('Расширенный'))
    await userEvent.click(field('Входы и выходы'))
    const more = node('2.8').querySelector('[role="button"][aria-label^="Все входы"]') as Element
    fireEvent.keyDown(more, { key: 'Enter' })
    const side = await panel('Процесс 2.8')
    await waitFor(() =>
      expect(side.querySelector('section[aria-label="Входы"] [data-section-title]')).toHaveFocus(),
    )
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(query()).toBe(''))
    // переход по истории возвращает `sel=2.8`: панель открыта адресом, фокус и раздел не меняются
    act(() => void router.navigate?.(`${PATH}?sel=2.8`))
    const again = await panel('Процесс 2.8')
    await waitFor(() => expect(query()).toBe('?sel=2.8'))
    expect(again.querySelector('[data-section-title]')).not.toHaveFocus()
  })

  it('название узла жирное, у кода есть плашка', async () => {
    api()
    await open()
    const lines = [...node('2.8').querySelectorAll('text')]
    const name = lines.find((t) => t.textContent === 'Строительство')
    const plain = lines.find((t) => t.textContent === 'Д.8')
    expect(name?.getAttribute('font-weight')).not.toBe('400')
    expect(name?.getAttribute('font-weight')).toBe(plain?.getAttribute('font-weight'))
    expect(node('2.8').querySelector('rect[data-code-plate]')).not.toBeNull()
  })
})

describe('«Процессная модель» · «Во весь экран» (спринт 44)', () => {
  const enter = () => userEvent.click(screen.getByRole('button', { name: 'Во весь экран' }))
  const esc = () => fireEvent.keyDown(document, { key: 'Escape' })
  const layer = () => screen.getByRole('group', { name: 'Схема во весь экран' })

  it('fullscreen keeps the toolbar, hides page actions, list and legend', async () => {
    api()
    await open()
    expect(screen.getByRole('searchbox', { name: 'Поиск процесса' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Не связаны' })).toBeInTheDocument()
    await enter()
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    // тот же набор: поиск, «Подсветка», «Сценарий», «Вид»; вместо «Ещё» — «Выйти» (ADR-44)
    const bar = within(layer()).getByRole('group', { name: 'Настройки схемы' })
    expect(within(bar).getByRole('searchbox', { name: 'Поиск процесса' })).toBeInTheDocument()
    expect(
      within(bar)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Подсветка', 'Сценарий', 'Вид', 'Скрыть панель', 'Выйти'])
    expect(screen.getAllByRole('searchbox', { name: 'Поиск процесса' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Выгрузить PDF' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Не связаны' })).not.toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Легенда схемы' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Вид' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Приблизить' })).toBeInTheDocument()

    // «Вид» — всплывающие настройки, одни на странице
    await userEvent.click(screen.getByRole('button', { name: 'Вид' }))
    expect(screen.getByRole('button', { name: 'Вид' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('radio', { name: 'Расширенный' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Вид' }))
    expect(screen.queryByRole('radio', { name: 'Расширенный' })).not.toBeInTheDocument()

    await userEvent.click(within(layer()).getByRole('button', { name: 'Выйти' }))
    expect(screen.getByRole('searchbox', { name: 'Поиск процесса' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Не связаны' })).toBeInTheDocument()
    const back = screen.getByRole('button', { name: 'Во весь экран' })
    expect(back).not.toHaveAttribute('aria-pressed')
    expect(back).toHaveFocus()
  })

  it('escape exits fullscreen only without panel or dialog', async () => {
    api()
    await open()
    await enter()
    clickNode('2.8')
    await panel('Процесс 2.8')
    // Esc закрывает боковую панель первой (у неё свой Esc), режим остаётся
    esc()
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    // открытая «Вид» закрывается первой
    await userEvent.click(screen.getByRole('button', { name: 'Вид' }))
    esc()
    expect(screen.queryByRole('radio', { name: 'Расширенный' })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    esc()
    expect(screen.queryByRole('group', { name: 'Схема во весь экран' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Во весь экран' })).toHaveFocus()

    await enter()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    esc()
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    dialog.remove()
    esc()
    expect(screen.queryByRole('group', { name: 'Схема во весь экран' })).not.toBeInTheDocument()
  })

  it('Esc закрывает боковую панель узла и в обычном режиме', async () => {
    api()
    await open()
    clickNode('2.8')
    await panel('Процесс 2.8')
    esc()
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(query()).toBe('')
    // как кнопка «Закрыть панель»: фокус — на узле
    expect(node('2.8')).toHaveFocus()
  })

  it('Esc закрывает окно «Подсветка», затем панель владельца: фокус — на метке «Процессы владельца»', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    await panel('Процессы владельца')
    // первым Esc закрывает окно «Подсветка», фокус — на его кнопку
    esc()
    expect(screen.queryByRole('dialog', { name: 'Подсветка' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Подсветка' })).toHaveFocus()
    expect(screen.getByRole('complementary', { name: 'Процессы владельца' })).toBeInTheDocument()
    esc()
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(ownerChip()).toHaveFocus()
  })

  it('Esc с открытым окном панель не закрывает', async () => {
    api()
    await open()
    clickNode('2.8')
    await panel('Процесс 2.8')
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    esc()
    expect(screen.getByRole('complementary', { name: 'Процесс 2.8' })).toBeInTheDocument()
    dialog.remove()
  })

  it('во весь экран: «Вид» и панель открыты — Esc закрывает по одному, третий выходит', async () => {
    api()
    await open()
    await enter()
    clickNode('2.8')
    await panel('Процесс 2.8')
    await userEvent.click(screen.getByRole('button', { name: 'Вид' }))
    expect(screen.getByRole('radio', { name: 'Расширенный' })).toBeInTheDocument()
    esc()
    expect(screen.queryByRole('radio', { name: 'Расширенный' })).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Процесс 2.8' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Вид' })).toHaveFocus()
    esc()
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(layer()).toBeInTheDocument()
    esc()
    expect(screen.queryByRole('group', { name: 'Схема во весь экран' })).not.toBeInTheDocument()
  })

  it('вход во весь экран: фокус на «Вид», Tab ходит по кругу внутри слоя, прокрутка фона заблокирована', async () => {
    api()
    await open()
    expect(screen.getByRole('button', { name: 'Во весь экран' })).not.toHaveAttribute(
      'aria-pressed',
    )
    expect(document.body.style.position).not.toBe('fixed')
    await enter()
    expect(screen.getByRole('button', { name: 'Вид' })).toHaveFocus()
    expect(document.body.style.position).toBe('fixed')
    const items = focusableIn(layer())
    items[items.length - 1].focus()
    await userEvent.tab()
    expect(items[0]).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(items[items.length - 1]).toHaveFocus()
    await userEvent.click(within(layer()).getByRole('button', { name: 'Выйти' }))
    expect(document.body.style.position).not.toBe('fixed')
    expect(screen.getByRole('button', { name: 'Во весь экран' })).toHaveFocus()
  })

  it('во весь экран: Tab с узла схемы не перехватывается ловушкой, фокус остаётся в слое', async () => {
    api()
    await open()
    await enter()
    const target = node('2.8')
    target.focus()
    expect(target).toHaveFocus()
    // keydown с узла SVG: ловушка не вмешивается (браузер сам идёт к следующему узлу)
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.getByRole('button', { name: 'Вид' })).not.toHaveFocus()
    expect(layer().contains(document.activeElement)).toBe(true)
  })

  it('во весь экран: закрытие панели владельца — фокус на её метке, не на body', async () => {
    api()
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    await panel('Процессы владельца')
    closeModelWindow()
    await enter()
    const side = await panel('Процессы владельца')
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(ownerChip()).toHaveFocus()
    expect(layer()).toContainElement(ownerChip())
  })

  it('fullscreen state is not persisted', async () => {
    const puts: unknown[] = []
    api({ puts })
    await open()
    const before = window.location.href
    await enter()
    expect(screen.getByRole('group', { name: 'Схема во весь экран' })).toBeInTheDocument()
    expect(window.location.href).toBe(before)
    expect(query()).toBe('')
    expect(window.localStorage).toHaveLength(0)
    expect(window.sessionStorage).toHaveLength(0)
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(puts).toEqual([])
  })
})

describe('«Процессная модель» · схема по связям, список «Не связаны» (спринт 42)', () => {
  const UNLINKED = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture()).unlinked
  const list = () => screen.getByRole('region', { name: 'Не связаны' })
  const toggle = () => within(list()).getByRole('button', { name: /^Не связаны · \d+$/ })
  /** Строки-кнопки списка: «код название». */
  const rows = () =>
    within(list())
      .queryAllByRole('button', { pressed: undefined })
      .filter((b) => b.hasAttribute('data-unlinked'))
      .map((b) => b.textContent)
  const row = (number: string) =>
    list().querySelector(`[data-unlinked="${number}"]`) as HTMLButtonElement
  const canvasTransform = () =>
    document
      .querySelector('svg[aria-label="Схема процессной модели"] > g')
      ?.getAttribute('transform')
  const narrow = (query: string) =>
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: media === query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))

  it('старая ссылка с `focus`: параметр убран из адреса, выбор остаётся; цепочки уровней и «Раскрыть» нет', async () => {
    api()
    await open(`${PATH}?focus=2.3&sel=2.3.1`)
    await waitFor(() => expect(query()).toBe('?sel=2.3.1'))
    expect(node('2.3.1')).toHaveAttribute('aria-pressed', 'true')
    const side = await panel('Процесс 2.3.1')
    expect(within(side).queryByRole('button', { name: 'Раскрыть' })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Уровень схемы' })).not.toBeInTheDocument()
    // подпроцесс и родитель — независимые узлы
    expect(allNodes()).toEqual(expect.arrayContaining(['2.3', '2.3.1', '2.3.2', '2.3.1.1']))
  })

  it('старая ссылка только с `focus` — схема без него и без сообщения', async () => {
    api()
    await open(`${PATH}?focus=2.11`)
    await waitFor(() => expect(query()).toBe(''))
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
    expect(allNodes()).toContain('2.1')
  })

  it('«Не связаны · N»: процессы без связей деревом, связанные предки и типы — контекстом; поиск — не в адресе', async () => {
    api()
    await open()
    expect(toggle()).toHaveTextContent(`Не связаны · ${UNLINKED.length}`)
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    // 2.1 на схеме — строка контекста; его подпроцесс 2.1.1 без связей — кнопка
    expect(row('2.1.1')).toBeInTheDocument()
    expect(row('2.1')).toBeNull()
    expect(
      within(list()).getByText('Поиск земельных участков', { selector: 'li' }),
    ).toBeInTheDocument()
    expect(row('2.10')).toHaveTextContent('Д.10Инженерные сети')
    // связанные процессы в списке не показаны
    expect(row('2.8')).toBeNull()
    expect(rows()).toHaveLength(UNLINKED.length)

    await userEvent.type(within(list()).getByRole('searchbox', { name: 'Поиск в списке' }), 'д.11')
    // иерархия — отступом, для чтения с экрана — «в составе …» в названии кнопки подпроцесса
    expect(rows()).toEqual([
      'Д.11Благоустройство территории',
      'Д.11.1Благоустройство территории: этап 1, в составе Д.11',
      'Д.11.2Благоустройство территории: этап 2, в составе Д.11',
    ])
    expect(
      within(list()).getByRole('button', {
        name: /^Д\.11\.1\s*Благоустройство территории: этап 1, в составе Д\.11$/,
      }),
    ).toBe(row('2.11.1'))
    // тип — контекст дерева
    expect(within(list()).getByText('Основные бизнес-процессы')).toBeInTheDocument()
    expect(toggle()).toHaveTextContent(`Не связаны · ${UNLINKED.length}`)
    expect(router.location).not.toMatch(/11|%D0/i)
    await userEvent.clear(within(list()).getByRole('searchbox', { name: 'Поиск в списке' }))
    await userEvent.type(
      within(list()).getByRole('searchbox', { name: 'Поиск в списке' }),
      'нет такого',
    )
    expect(within(list()).getByText('Ничего не найдено')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(rows()).toHaveLength(UNLINKED.length)
  })

  it('строка списка выбирает процесс: панель с «+ Предшественник», «+ Последователь», «Открыть карточку», без трассировки', async () => {
    api()
    await open()
    await userEvent.click(row('2.10'))
    const side = await panel('Процесс 2.10')
    expect(query()).toBe('?sel=2.10')
    expect(row('2.10')).toHaveAttribute('aria-pressed', 'true')
    for (const name of ['+ Предшественник', '+ Последователь', 'Открыть карточку'])
      expect(within(side).getByRole('button', { name })).toBeInTheDocument()
    expect(within(side).queryByRole('group', { name: 'Трассировка' })).not.toBeInTheDocument()
    expect(within(side).getByRole('region', { name: 'Входы' })).toHaveTextContent('Входы · 0')
    // у узла схемы — те же кнопки и трассировка
    clickNode('2.8')
    const nodeSide = await panel('Процесс 2.8')
    expect(within(nodeSide).getByRole('button', { name: '+ Предшественник' })).toBeInTheDocument()
    expect(within(nodeSide).getByRole('group', { name: 'Трассировка' })).toBeInTheDocument()

    // ссылка на процесс списка открывает его панель; закрытие возвращает фокус на строку
    await userEvent.click(row('2.10'))
    await userEvent.click(
      within(await panel('Процесс 2.10')).getByRole('button', { name: 'Закрыть панель' }),
    )
    expect(row('2.10')).toHaveFocus()
    expect(query()).toBe('')
  })

  it('«+ Последователь»: окно набора связи с выбором процесса; после сохранения процесс — узел, выбран и в центре холста', async () => {
    let flows = analysisFlowsFixture()
    const posted: unknown[] = []
    api({
      extra: {
        'GET /process-model': () => json({ flows, outputs: [] }),
        // набор связи (спринт 43): у 2.10 выходов нет — связь без названия
        'PUT /process-model/links/2.10/2.11.1': (init) => {
          posted.push(JSON.parse(String(init?.body)))
          const created = flow(200, '', { source_number: '2.10', target_number: '2.11.1' })
          flows = [...flows, created]
          return json([created])
        },
      },
    })
    await open()
    await userEvent.click(row('2.10'))
    const side = await panel('Процесс 2.10')
    await userEvent.click(within(side).getByRole('button', { name: '+ Последователь' }))
    const modal = await screen.findByRole('dialog', { name: 'Новый последователь · 2.10' })
    const picker = within(modal).getByLabelText('Процесс-получатель')
    await userEvent.type(picker, '2.11.1')
    const option = within(within(modal).getByRole('listbox', { name: 'Процессы' }))
      .getAllByRole('option')
      .find((o) => o.getAttribute('aria-label')?.startsWith('2.11.1 '))
    await userEvent.click(option as HTMLElement)
    expect(within(modal).getByRole('status')).toHaveTextContent(/^Добавьте выходы/)
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posted).toEqual([{ output_ids: [] }])
    // оба процесса — узлы схемы, из списка они ушли
    await waitFor(() => expect(node('2.10')).toBeInTheDocument())
    expect(node('2.11.1')).toBeInTheDocument()
    expect(row('2.10')).toBeNull()
    expect(row('2.11.1')).toBeNull()
    expect(toggle()).toHaveTextContent(`Не связаны · ${UNLINKED.length - 2}`)
    expect(hit('2.10>2.11.1')).toBeInTheDocument()
    // выбран 2.10: панель узла — с трассировкой, в центре холста
    expect(query()).toBe('?sel=2.10')
    expect(node('2.10')).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(await panel('Процесс 2.10')).getByRole('group', { name: 'Трассировка' }),
    ).toBeInTheDocument()
    const rect = box('2.10')
    const at = (attr: string) => Number(rect.getAttribute(attr))
    // jsdom: размер холста 0 × 0 — центр экрана в точке (0, 0)
    await waitFor(() =>
      expect(canvasTransform()).toBe(
        `translate(${-(at('x') + at('width') / 2)},${-(at('y') + at('height') / 2)}) scale(1)`,
      ),
    )
  })

  it('гость: строки списка выбирают процесс, кнопок «+ …» нет — ни у процесса списка, ни у узла', async () => {
    api({ role: 'viewer' })
    await open()
    await userEvent.click(row('2.10'))
    const side = await panel('Процесс 2.10')
    expect(within(side).getByRole('button', { name: 'Открыть карточку' })).toBeInTheDocument()
    expect(within(side).queryByRole('button', { name: /^\+ / })).not.toBeInTheDocument()
    clickNode('2.8')
    const nodeSide = await panel('Процесс 2.8')
    expect(within(nodeSide).queryByRole('button', { name: /^\+ / })).not.toBeInTheDocument()
  })

  it('связей нет: подсказка на холсте, список открыт; «Выгрузить PDF» недоступна', async () => {
    narrow('(max-width: 480px)')
    api({ extra: { 'GET /process-model': () => json({ flows: [] }) } })
    await open(PATH, {
      text: 'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя',
    })
    expect(allNodes()).toEqual([])
    // и на узком экране список раскрыт
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(row('2.1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить PDF' })).toBeDisabled()
    expect(screen.queryByText(/вкладке «Связи»/)).not.toBeInTheDocument()
  })

  it('«Скрыть неактивные», когда в сценарии нет активных связей: пустое состояние со своей подсказкой', async () => {
    narrow('(max-width: 480px)')
    // все типы — «генподряд собственный», выбран «внешний»: неактивно всё
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: analysisFlowsFixture(),
            control_points: [],
            process_points: [],
            conditions: conditionsFixture(),
            process_conditions: ['1', '2', '3'].map((n) => processConditionsRow(n, [11])),
            scenarios: scenariosFixture(),
          }),
      },
    })
    await open(`${PATH}?cond=12`, `${FIRST} — неактивен`)
    // без «Скрыть неактивные» — узлы на месте, неактивны
    expect(document.querySelectorAll('g[data-process]:not([data-inactive])')).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    const side = await panel('Сценарий')
    await userEvent.click(within(side).getByRole('checkbox', { name: 'Скрыть неактивные' }))
    expect(await screen.findByText('В выбранном сценарии нет активных связей')).toBeVisible()
    expect(allNodes()).toEqual([])
    expect(
      screen.queryByText(
        'Выберите процесс в списке «Не связаны» и укажите предшественника или последователя',
      ),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Стрелок пока нет/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выгрузить PDF' })).toBeDisabled()
    // связи есть — список на узком экране не раскрывается сам
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(router.location).toContain('hide=1')
    // флажок снят — схема снова на месте
    await userEvent.click(within(side).getByRole('checkbox', { name: 'Скрыть неактивные' }))
    await waitFor(() => expect(allNodes()).toContain('2.1'))
    expect(screen.queryByText('В выбранном сценарии нет активных связей')).not.toBeInTheDocument()
  })

  it('ширина 375: список — свёрнутый блок над схемой, раскрывается кнопкой', async () => {
    narrow('(max-width: 480px)')
    api()
    await open()
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    // свёрнутый список не отрисован — ссылки `aria-controls` на него нет
    expect(toggle()).not.toHaveAttribute('aria-controls')
    expect(rows()).toEqual([])
    // блок — перед холстом
    const canvas = screen.getByRole('group', { name: 'Схема процессной модели' })
    expect(list().compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await userEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    const controls = toggle().getAttribute('aria-controls') ?? ''
    expect(document.getElementById(controls)).toContainElement(row('2.10'))
    expect(rows()).toHaveLength(UNLINKED.length)
  })

  it('ширина 375: панель процесса из свёрнутого списка закрыта — фокус на заголовке списка', async () => {
    narrow('(max-width: 480px)')
    api()
    await open(`${PATH}?sel=2.10`)
    const side = await panel('Процесс 2.10')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
    expect(toggle()).toHaveFocus()
    expect(query()).toBe('')
  })

  it('ссылка на узел, пока схема загружается: процесс не считается «Не связаны», панель не мигает', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const calls = api({
      extra: {
        'GET /process-model': async () => {
          await gate
          return json({ flows: analysisFlowsFixture() })
        },
      },
    })
    await open(`${PATH}?sel=2.8`, { text: 'Загрузка схемы…' })
    // перечень пришёл, модель — ещё нет: без связей все процессы были бы «Не связаны»
    await waitFor(() =>
      expect(calls).toHaveBeenCalledWith('/api/v1/processes/tree', expect.anything()),
    )
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^\+ / })).not.toBeInTheDocument()
    expect(query()).toBe('?sel=2.8')
    await act(async () => release())
    const side = await panel('Процесс 2.8')
    // узел схемы — панель со входами и выходами
    expect(node('2.8')).toHaveAttribute('aria-pressed', 'true')
    expect(within(side).getByRole('button', { name: 'Включить трассировку' })).toBeInTheDocument()
  })

  it('поиск на схеме находит только процессы списка — число в списке «Не связаны»', async () => {
    api()
    await open()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'Д.11')
    expect(
      await screen.findByText('Ничего не найдено на схеме · в списке «Не связаны»: 3'),
    ).toHaveAttribute('role', 'status')
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Поиск процесса' }))
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'нет такого')
    expect(screen.getByText('Ничего не найдено')).toHaveAttribute('role', 'status')
    expect(screen.queryByText(/в списке «Не связаны»/)).not.toBeInTheDocument()
    // строка поиска — не в адресе
    expect(router.location).not.toMatch(/%D0|11/i)
  })

  it('«Скрыть неактивные»: активные узлы без активных связей остаются; подсказки «Стрелок пока нет» нет', async () => {
    // у всех связей условие «паркинг есть», выбран «нет»: связи неактивны, процессы активны
    api({
      extra: {
        'GET /process-model': () =>
          json({
            flows: analysisFlowsFixture().map((f) => ({ ...f, condition_value_ids: [21] })),
            control_points: [],
            process_points: [],
            conditions: conditionsFixture(),
            process_conditions: [],
            scenarios: scenariosFixture(),
          }),
      },
    })
    await open(`${PATH}?cond=22&hide=1`)
    const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
    await waitFor(() => expect(allNodes()).toHaveLength(graph.nodes.length))
    expect(document.querySelectorAll('g[data-edge]')).toHaveLength(0)
    expect(screen.queryByText(/Стрелок пока нет/)).not.toBeInTheDocument()
    expect(screen.queryByText('В выбранном сценарии нет активных связей')).not.toBeInTheDocument()
  })

  it('«назад» закрывает карточку, открытую из панели', async () => {
    api()
    await open()
    clickNode('2.8')
    const side = await panel('Процесс 2.8')
    await userEvent.click(within(side).getByRole('button', { name: 'Открыть карточку' }))
    await processCard('Строительство')
    await go(-1)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(query()).toBe('?sel=2.8')
    await go(1)
    expect(await processCard('Строительство')).toBeInTheDocument()
  })
})

describe('«Процессная модель» · адрес страницы', () => {
  it('ссылка восстанавливает выбор и трассировку', async () => {
    api()
    await open(`${PATH}?sel=2.3.1&trace=from&depth=1`)
    const side = await panel('Процесс 2.3.1')
    expect(node('2.3.1')).toHaveAttribute('aria-pressed', 'true')
    expect(within(side).getByRole('combobox', { name: 'Трассировка' })).toHaveValue('from')
    expect(within(side).getByRole('combobox', { name: 'Глубина' })).toHaveValue('neighbours')
    expect(within(side).getByRole('button', { name: 'Убрать трассировку' })).toBeInTheDocument()
    expect(lit()).toEqual({
      nodes: ['2.3.1', '2.3.2', '2.4'],
      edges: ['2.3.1>2.3.2', '2.3.1>2.4'],
    })
    expect(combo('Подсветить по')).toHaveValue('trace')
    expect(query()).toBe('?sel=2.3.1&trace=from&depth=1')
  })

  it('`process` и `sel` не из перечня убираются; процесс списка «Не связаны» — без трассировки', async () => {
    api()
    await open(`${PATH}?process=9.9&sel=9.9.1`)
    await waitFor(() => expect(query()).toBe(''))
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // тип — не процесс схемы и не строка списка
    act(() => void router.navigate?.(`${PATH}?sel=2`))
    await waitFor(() => expect(query()).toBe(''))

    // у процесса без связей трассировки нет — убирается из адреса, выбор остаётся
    act(() => void router.navigate?.(`${PATH}?sel=2.10&trace=to`))
    await waitFor(() => expect(query()).toBe('?sel=2.10'))
    expect(await panel('Процесс 2.10')).toBeInTheDocument()
    expect(dimmed()).toBe(0)
  })

  it('ссылка с владельцем-должностью: подсветка и панель; подходит любой ключ слитой должности', async () => {
    api()
    await open(`${PATH}?owner=${enc(KEY_BUILD)}&sel=2.8`)
    expect(combo('Подсветить по')).toHaveValue('owner')
    expect(
      within(combo('Владелец')).getByRole('option', {
        name: 'Синт-Директор по строительству (2)',
        selected: true,
      }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(document.querySelector('[data-unlinked="2.10"]')?.className).not.toMatch(
        /unlinkedDim/,
      ),
    )
    expect(lit().nodes).toEqual(['2.8', '2.9'])
    // выбран узел — панель узла; после закрытия — панель владельца
    const side = await panel('Процесс 2.8')
    expect(query()).toBe(`?sel=2.8&owner=${KEY_BUILD}`)
    await userEvent.click(within(side).getByRole('button', { name: 'Закрыть панель' }))
    expect(await panel('Процессы владельца')).toBeInTheDocument()
    expect(query()).toBe(`?owner=${KEY_BUILD}`)
  })

  it('`owner` — должность только из функциональной матрицы: проверяется карточкой должности, в списке — текущим значением', async () => {
    const calls = api()
    await open(`${PATH}?owner=${enc(KEY_MATRIX)}`)
    const side = await panel('Процессы владельца')
    expect(within(side).getByRole('heading', { name: 'синт-аналитик' })).toBeInTheDocument()
    expect(within(side).getByText('Владелец — должность')).toBeInTheDocument()
    expect(query()).toBe(`?owner=${KEY_MATRIX}`)
    // ключ — в пути запроса, закодирован, как в окне должности
    expect(
      calls.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/positions/')),
    ).toEqual([`/api/v1/positions/${enc(KEY_MATRIX)}`])
    expect(combo('Подсветить по')).toHaveValue('owner')
    expect(
      within(combo('Владелец')).getByRole('option', { name: 'синт-аналитик', selected: true }),
    ).toBeInTheDocument()
    // «владеет по матрице» — блок «Отвечает за результат»
    expect(within(side).getByRole('region', { name: 'Отвечает за результат' })).toHaveTextContent(
      'Д.12Маркетинг проектаВладеет по матрице',
    )
    expect(lit().nodes).toEqual(['2.12'])
    await userEvent.click(within(side).getByRole('tab', { name: 'Все процессы' }))
    expect(lit().nodes).toEqual(['2.12', '2.13'])

    // другой владелец из списка — должность из ссылки в списке больше не показана
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    expect(query()).toBe(`?owner=${KEY_SALES}`)
    expect(
      within(combo('Владелец')).queryByRole('option', { name: 'синт-аналитик' }),
    ).not.toBeInTheDocument()
  })

  it('`owner` — должность без процессов «Отвечает за результат»: подсвечены все её процессы', async () => {
    api()
    // только менеджер процесса 2.14
    await open(`${PATH}?owner=${enc(KEY_MANAGER)}`)
    const side = await panel('Процессы владельца')
    expect(within(side).getByRole('heading', { name: 'синт-менеджер' })).toBeInTheDocument()
    expect(query()).toBe(`?owner=${KEY_MANAGER}`)
    expect(within(side).getByRole('tab', { name: 'Все процессы' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    // выбирать нечего: первая вкладка недоступна
    expect(within(side).getByRole('tab', { name: 'Отвечает за результат' })).toBeDisabled()
    expect(within(side).getByRole('tab', { name: 'Все процессы' })).toBeEnabled()
    expect(within(side).getByRole('region', { name: 'Отвечает за результат' })).toHaveTextContent(
      'Отвечает за результат · 0',
    )
    expect(lit().nodes).toEqual(['2.14'])

    // у владельца с процессами «Отвечает за результат» обе вкладки доступны
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    const sales = await panel('Процессы владельца')
    await waitFor(() =>
      expect(within(sales).getByRole('tab', { name: 'Отвечает за результат' })).toBeEnabled(),
    )
  })

  it('`owner` — слитая должность, процессы у второго ключа: загружаются все ключи адреса', async () => {
    const calls = api()
    // первый ключ — строка оргструктуры без процессов, процессы должности — у второго
    await open(`${PATH}?owner=${enc(KEY_MATRIX_2)}&owner=${enc(KEY_MATRIX)}`)
    const side = await panel('Процессы владельца')
    expect(within(side).getByRole('heading', { name: 'синт-аналитик' })).toBeInTheDocument()
    expect(within(side).getByRole('region', { name: 'Отвечает за результат' })).toHaveTextContent(
      'Д.12Маркетинг проектаВладеет по матрице',
    )
    expect(within(side).getByRole('region', { name: 'Участвует' })).toHaveTextContent(
      'Д.13ПродажиУчастник по матрице',
    )
    expect(lit().nodes).toEqual(['2.12'])
    expect(dimmed()).toBe(allNodes().length - 1)
    expect(query()).toBe(`?owner=${KEY_MATRIX_2}&owner=${KEY_MATRIX}`)
    expect(
      calls.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/positions/')),
    ).toEqual([KEY_MATRIX_2, KEY_MATRIX].map((key) => `/api/v1/positions/${enc(key)}`))
    expect(
      within(combo('Владелец')).getByRole('option', { name: 'синт-аналитик', selected: true }),
    ).toBeInTheDocument()
  })

  it('`owner` — слитая должность из списка: к её ключам добавляются ключи адреса', async () => {
    const calls = api()
    // KEY_SALES — владелец перечня; второй ключ есть только в адресе
    await open(`${PATH}?owner=${enc(KEY_SALES)}&owner=${enc(KEY_MANAGER)}`)
    const side = await panel('Процессы владельца')
    expect(
      within(side).getByRole('heading', { name: 'Синт-Директор по продажам' }),
    ).toBeInTheDocument()
    // роль менеджера 2.14 — только у второго ключа
    await waitFor(() =>
      expect(within(side).getByRole('region', { name: 'Менеджер и методолог' })).toHaveTextContent(
        'Д.14Сопровождение сделокМенеджер',
      ),
    )
    expect(
      calls.mock.calls
        .map(([input]) => String(input))
        .filter((url) => url.includes('/positions/'))
        .sort(),
    ).toEqual([KEY_SALES, KEY_MANAGER].map((key) => `/api/v1/positions/${enc(key)}`).sort())
    expect(query()).toBe(`?owner=${KEY_SALES}&owner=${KEY_MANAGER}`)
    await userEvent.click(within(side).getByRole('tab', { name: 'Все процессы' }))
    expect(lit().nodes).toEqual(['2.12', '2.13', '2.14'])
  })

  it('`owner` — должности нет (404): молча убирается из адреса', async () => {
    const unknown = 'Синт-департамент продаж||синт-стажёр'
    const calls = api({
      extra: {
        [`GET /positions/${enc(unknown)}`]: () => json({ detail: 'Должность не найдена' }, 404),
      },
    })
    await open(`${PATH}?owner=${enc(unknown)}`)
    await waitFor(() => expect(query()).toBe(''))
    expect(calls.mock.calls.some(([input]) => String(input).includes('/positions/'))).toBe(true)
    expect(combo('Подсветить по')).toHaveValue('none')
    expect(dimmed()).toBe(0)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    // без сообщений
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('`owner` — одного из ключей нет (404): убирается только он, должность остаётся', async () => {
    const unknown = 'Синт-департамент продаж||синт-стажёр'
    api({
      extra: {
        [`GET /positions/${enc(unknown)}`]: () => json({ detail: 'Должность не найдена' }, 404),
      },
    })
    await open(`${PATH}?owner=${enc(unknown)}&owner=${enc(KEY_MATRIX)}`)
    await waitFor(() => expect(query()).toBe(`?owner=${KEY_MATRIX}`))
    const side = await panel('Процессы владельца')
    expect(within(side).getByRole('heading', { name: 'синт-аналитик' })).toBeInTheDocument()
    expect(lit().nodes).toEqual(['2.12'])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('`owner` — карточка должности из ссылки не загрузилась (не 404): параметр остаётся, ошибка — в панели', async () => {
    const calls = api({
      extra: {
        [`GET /positions/${enc(KEY_MATRIX)}`]: () => json({ status: 500, detail: 'Сбой' }, 500),
      },
    })
    await open(`${PATH}?owner=${enc(KEY_MATRIX)}`)
    const side = await panel('Процессы владельца')
    // подпись — название должности из ключа
    expect(within(side).getByRole('heading', { name: 'синт-аналитик' })).toBeInTheDocument()
    expect(within(side).getByRole('alert')).toBeInTheDocument()
    expect(within(side).queryByRole('region')).not.toBeInTheDocument()
    expect(query()).toBe(`?owner=${KEY_MATRIX}`)
    expect(combo('Подсветить по')).toHaveValue('owner')
    expect(
      within(combo('Владелец')).getByRole('option', { name: 'синт-аналитик', selected: true }),
    ).toBeInTheDocument()
    // подсвечивать нечего — схема не приглушена
    expect(dimmed()).toBe(0)
    // запрос один: ошибка не вызывает повторных запросов и не убирает параметр
    expect(
      calls.mock.calls.filter(([input]) => String(input).includes('/positions/')),
    ).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    expect(query()).toBe('')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })

  it('`owner` с текстом владельца и испорченные значения отбрасываются', async () => {
    const calls = api()
    await open(`${PATH}?owner=${enc('Синт-Главный инженер')}&sel=7.7&trace=up&focus=x`)
    await waitFor(() => expect(query()).toBe(''))
    expect(dimmed()).toBe(0)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(calls.mock.calls.some(([input]) => String(input).includes('/positions/'))).toBe(false)
  })

  it('`owner` не в виде ключа должности: ни одного запроса карточки должности', async () => {
    const calls = api()
    const texts = [
      'Синт-Главный инженер',
      '..',
      '.',
      '../admin/users',
      'Синт-департамент продаж|синт-аналитик',
      'Синт-департамент продаж||',
      '%2e%2e',
    ]
    await open(`${PATH}?${texts.map((text) => `owner=${enc(text)}`).join('&')}`)
    expect(combo('Подсветить по')).toHaveValue('none')
    expect(dimmed()).toBe(0)
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    // выбор узла переписывает адрес: остаётся только он
    clickNode('2.8')
    await panel('Процесс 2.8')
    expect(query()).toBe('?sel=2.8')
    expect(
      calls.mock.calls.map(([input]) => String(input)).filter((url) => /positions/.test(url)),
    ).toEqual([])
  })

  it('гость: выбор, панель, подсветка и уровни доступны; правки в карточке нет', async () => {
    api({ role: 'viewer' })
    await open()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Директор по продажам (2)')
    await waitFor(() => expect(lit().nodes).toEqual(['2.12', '2.13']))
    expect(await panel('Процессы владельца')).toBeInTheDocument()
    await userEvent.click(modelRadio('Расширенный'))
    await userEvent.click(field('Владелец'))
    expect(field('Владелец')).toBeChecked()

    clickNode('2.8')
    const side = await panel('Процесс 2.8')
    expect(within(side).getByRole('region', { name: 'Входы' })).toHaveTextContent('Синт-выход 6')
    await userEvent.click(within(side).getByRole('button', { name: 'Включить трассировку' }))
    expect(dimmed()).toBeGreaterThan(0)
    await userEvent.click(within(side).getByRole('button', { name: 'Открыть карточку' }))
    const card = await processCard('Строительство')
    for (const name of ['Редактировать', 'Удалить', 'Добавить подпроцесс'])
      expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument()
  })
})

describe('«Процессная модель» · свободные тексты не покидают страницу', () => {
  /** Названия связей, внешние стороны, тексты владельцев и срезов — целыми строками. */
  const PRIVATE = [
    ...analysisFlowsFixture().map((f) => f.name),
    'Синт-Подрядчик',
    'Синт-Заказчик',
    'Синт-Владелец',
    'Синт-Менеджер',
    'Синт-Методолог',
    'Синт-Главный инженер',
    'Синт-Руководитель проекта',
    'Синт-Директор по строительству — Синт-Иванов И.И.',
    'Синт-Директор по продажам — Синт-Петров П.П.',
    'Синт-Иванов',
    'Синт-Петров',
    'Синт-Девелопмент',
    'Синт-Продажи',
    'Синт-Проектный офис',
    'Синт-Дирекция строительства',
    // контрольные точки (спринт 38): названия, описание, примечание
    ...pointsFixture().map((p) => p.name),
    'Синт-описание решения',
    'Синт-примечание к точке',
    // ответственный за точку — «должность — ФИО»
    'Синт-Сидоров',
    // условия и сценарии (спринт 39): названия условий, значений, сценариев и описания
    ...conditionsFixture().flatMap((c) => [c.name, ...c.values.map((v) => v.name)]),
    ...scenariosFixture().map((s) => s.name),
    'Синт-описание условия',
    'Синт-описание сценария',
  ]

  function stores(): string {
    const dump = (storage: Storage) =>
      Array.from({ length: storage.length }, (_, i) => {
        const key = storage.key(i) as string
        return `${key}=${storage.getItem(key)}`
      }).join('\n')
    // параметры — через URLSearchParams: пробел в адресе записан как «+», и
    // decodeURIComponent оставил бы текст из нескольких слов неузнанным
    const url = new URL(window.location.href)
    return [
      decodeURIComponent(url.pathname),
      ...[...url.searchParams].map(([key, value]) => `${key}=${value}`),
      decodeURIComponent(url.hash),
      JSON.stringify(window.history.state),
      dump(window.localStorage),
      dump(window.sessionStorage),
      document.cookie,
    ].join('\n')
  }

  const clean = () => {
    const all = stores().toLowerCase()
    for (const text of PRIVATE) expect(all).not.toContain(text.toLowerCase())
  }

  /** Запросы к API: адрес (раскодирован, «+» — пробел) и тело. */
  const requests = (calls: ReturnType<typeof api>): string =>
    calls.mock.calls
      .map(([input, init]) =>
        [
          init?.method ?? 'GET',
          decodeURIComponent(String(input).replace(/\+/g, ' ')),
          typeof init?.body === 'string' ? init.body : '',
        ].join(' '),
      )
      .join('\n')

  it('проверка различает текст из нескольких слов в параметре адреса', () => {
    window.history.replaceState(null, '', `${PATH}?owner=${enc(KEY_BUILD_2)}`)
    expect(stores()).toContain(`owner=${KEY_BUILD_2}`)
    const params = new URLSearchParams({ q: 'Синт-Руководитель проекта' })
    expect(params.toString()).toContain('+')
    window.history.replaceState(null, '', `${PATH}?${params.toString()}`)
    expect(() => clean()).toThrow()
  })

  it('после всех действий в адресе, истории и хранилищах браузера — только номера и ключ должности', async () => {
    const log = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
    ]
    // расширенный вид включён сохранённой настройкой: тексты связей — только в нём
    const calls = api({
      shown: ['expanded'],
      extra: {
        'GET /process-model': () =>
          json({
            flows: analysisFlowsFixture(),
            control_points: pointsFixture(),
            process_points: processPointsFixture(),
            conditions: conditionsFixture(),
            process_conditions: [processConditionsRow('2.3', [11])],
            scenarios: scenariosFixture(),
          }),
      },
    })
    window.history.replaceState(null, '', PATH)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: FIRST })
    const search = () => canonical(window.location.search)

    // поиск
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), 'строит')
    clean()
    // переключатели: тексты владельцев и названия связей — на схеме
    for (const name of ['Владелец', 'Входы и выходы', 'Внешние стороны'])
      await userEvent.click(field(name))
    expect(document.body.textContent).toContain('Синт-выход 44')
    clean()
    // подсветка: «Направление», подразделение, владелец текстом и должностью
    await choose('Подсветить по', 'Направление')
    await choose('Направление', 'Синт-Продажи (3)')
    clean()
    await choose('Подсветить по', 'Подразделение')
    await choose('Подразделение', 'Синт-Дирекция строительства (2)')
    clean()
    await choose('Подсветить по', 'Владелец')
    await choose('Владелец', 'Синт-Главный инженер (5)')
    const owner = await panel('Процессы владельца')
    await userEvent.click(within(owner).getByRole('tab', { name: 'Все процессы' }))
    expect(search()).toBe('')
    clean()
    // «Все процессы» — выбор сохраняется при смене владельца
    await choose('Владелец', 'Синт-Директор по строительству (2)')
    await waitFor(() => expect(lit().nodes).toEqual(['2.3', '2.7', '2.8', '2.9']))
    expect(search()).toBe(`?owner=${KEY_BUILD_2}`)
    // ключ должности из нескольких слов в адресе виден проверке целиком
    expect(stores()).toContain(`owner=${KEY_BUILD_2}`)
    clean()
    // стрелка и её связи
    fireEvent.click(hit('2.3>2.4'))
    const arrows = await panel('Связи Д.3 → Д.4')
    await userEvent.click(within(arrows).getByRole('button', { name: /^Синт-выход 3/ }))
    clean()
    // узел, трассировка
    const side = await panel('Процесс 2.4')
    await userEvent.click(within(side).getByRole('button', { name: 'Включить трассировку' }))
    expect(search()).toBe('?sel=2.4&trace=both&depth=all')
    clean()
    clickNode('2.3.2')
    const leaf = await panel('Процесс 2.3.2')
    expect(leaf).toHaveTextContent('Синт-выход 43кому: Синт-Заказчик · внешняя сторона')
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить всё' }))
    clean()
    // список «Не связаны» (спринт 42): строка поиска — только в состоянии страницы
    const listSearch = screen.getByRole('searchbox', { name: 'Поиск в списке' })
    await userEvent.type(listSearch, 'Синт-Продажи')
    clean()
    await userEvent.clear(listSearch)
    await userEvent.click(document.querySelector('[data-unlinked="2.10"]') as HTMLButtonElement)
    const unlinkedPanel = await panel('Процесс 2.10')
    expect(search()).toBe('?sel=2.10')
    // окно набора связи на схеме: название нового выхода — только в форме
    await userEvent.click(within(unlinkedPanel).getByRole('button', { name: '+ Последователь' }))
    const form = await screen.findByRole('dialog', { name: 'Новый последователь · 2.10' })
    await userEvent.type(within(form).getByLabelText('Новый выход'), 'Синт-выход 43')
    clean()
    await userEvent.click(within(form).getByRole('button', { name: 'Отмена' }))
    await userEvent.click(within(unlinkedPanel).getByRole('button', { name: 'Закрыть панель' }))
    clean()
    // контрольные точки: панель, подсветка по точке (в адресе — id), справочник
    const points = await openModelPanel('Контрольные точки')
    expect(points).toHaveTextContent('Синт-примечание к точке')
    await userEvent.click(within(points).getAllByRole('button', { name: 'Подсветить' })[0])
    await waitFor(() => expect(search()).toBe('?cp=1'))
    clean()
    await userEvent.click(within(points).getByRole('button', { name: 'Справочник точек' }))
    const dictionary = await screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
    expect(dictionary).toHaveTextContent('Синт-описание решения')
    await userEvent.click(within(dictionary).getByRole('button', { name: 'Закрыть' }))
    clean()
    await userEvent.click(within(points).getByRole('button', { name: 'Закрыть панель' }))
    // сценарий (спринт 39): в адресе — id сценария и значений, «Скрыть неактивные» — `hide`
    await userEvent.click(screen.getByRole('button', { name: 'Сценарий' }))
    const scenario = await panel('Сценарий')
    await userEvent.click(within(scenario).getByRole('button', { name: /^Синт-Сценарий внешний/ }))
    await waitFor(() => expect(search()).toBe('?cp=1&sc=2'))
    clean()
    await userEvent.selectOptions(
      within(scenario).getByRole('combobox', { name: 'Синт-Регион' }),
      'Синт-область',
    )
    await userEvent.click(within(scenario).getByRole('checkbox', { name: 'Скрыть неактивные' }))
    await waitFor(() => expect(search()).toBe('?cp=1&cond=12,21,32&hide=1'))
    clean()
    await userEvent.click(within(scenario).getByRole('button', { name: 'Условия' }))
    const conditions = await screen.findByRole('dialog', { name: 'Условия' })
    expect(conditions).toHaveTextContent('Синт-описание условия')
    await userEvent.click(within(conditions).getByRole('button', { name: 'Закрыть' }))
    clean()
    clickNode('2.4')
    expect(
      within(await panel('Процесс 2.4')).getByRole('region', { name: 'Условия применимости' }),
    ).toHaveTextContent('Действует всегда')
    clean()

    // запросы к API: в адресах и телах — номера, ключи должности и коды полей, без текстов
    // настройка «Показывать на схеме» сохраняется с задержкой
    await waitFor(
      () => expect(requests(calls)).toContain(`PUT /api/v1/me/ui-preferences/${PREFS_ID}`),
      { timeout: 3000 },
    )
    const sent = requests(calls)
    expect(sent).toContain(`GET /api/v1/positions/${KEY_BUILD_2}`)
    expect(sent).toContain('"hidden":["expanded","owner","io","external"]')
    for (const text of PRIVATE) expect(sent.toLowerCase()).not.toContain(text.toLowerCase())

    const printed = log
      .flatMap((spy) => spy.mock.calls)
      .map((args) => args.map(String).join(' '))
      .join('\n')
      .toLowerCase()
    for (const text of PRIVATE) expect(printed).not.toContain(text.toLowerCase())
  })
})

describe('ModelContent — подсветка и выбор', () => {
  const theme: ChartTheme = {
    color: (token) => `#${token.length}a2b3c`.slice(0, 7),
    font: 'Open Sans',
    bold: 'bold',
  }
  const graph = buildModelGraph(analysisTreeFixture(), analysisFlowsFixture())
  const layout = buildModelLayout(graph, { fields: new Set(['owner', 'io', 'external'] as const) })
  const active = highlightOf(graph, {
    kind: 'trace',
    start: '2.3',
    direction: 'from',
    depth: 'all',
  })

  const markup = (props: Partial<Parameters<typeof ModelContent>[0]> = {}) =>
    renderToStaticMarkup(
      <svg xmlns="http://www.w3.org/2000/svg">
        <ModelContent layout={layout} theme={theme} {...props} />
      </svg>,
    )

  /** Геометрия разметки: тег, координаты, размеры, путь и текст каждого элемента. */
  function geometry(svg: string): string[] {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const GEOMETRY = ['x', 'y', 'width', 'height', 'rx', 'd', 'cx', 'cy', 'r', 'text-anchor']
    return [...doc.querySelectorAll('rect, path, circle, text')]
      .map((el) =>
        [
          el.tagName,
          ...GEOMETRY.map((name) => `${name}=${el.getAttribute(name) ?? ''}`),
          el.tagName === 'text' ? el.textContent : '',
        ].join(' '),
      )
      .sort()
  }

  it('координаты с подсветкой и выбором — те же: меняются только цвета, толщина и порядок стрелок', () => {
    const plain = markup()
    const lit = markup({ active, selectedNode: '2.3', selectedEdge: '2.3>2.4' })
    expect(lit).not.toBe(plain)
    expect(lit).toContain('data-dim')
    expect(plain).not.toContain('data-dim')
    expect(geometry(lit)).toEqual(geometry(plain))
    // всё приглушено — координаты те же
    const none = markup({ active: { nodes: new Set(), edges: new Set() } })
    expect(geometry(none)).toEqual(geometry(plain))
    // размеры узлов и текстов — те же числа, что в раскладке
    expect(geometry(plain).length).toBeGreaterThan(layout.nodes.length * 3)
  })

  it('приглушённые стрелки нарисованы первыми, активные — поверх, выбранная — последней; без прозрачности', () => {
    const svg = markup({ active, selectedEdge: '2.1>2.2' })
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const edges = [...doc.querySelectorAll('g[data-edge]')]
    const kinds = edges.map((g) =>
      g.hasAttribute('data-selected') ? 2 : g.hasAttribute('data-dim') ? 0 : 1,
    )
    expect(kinds).toEqual([...kinds].sort())
    expect(kinds.filter((k) => k === 2)).toHaveLength(1)
    expect(edges[edges.length - 1].getAttribute('data-edge')).toBe('2.1>2.2')
    expect(kinds.filter((k) => k === 1)).toHaveLength((active as ModelActive).edges.size)
    expect(svg).not.toContain('opacity="0.')
    // три вида линии: приглушённая, обычная, выбранная
    const strokes = new Set(
      edges.map((g) => {
        const path = g.querySelector('path') as Element
        return `${path.getAttribute('stroke')} ${path.getAttribute('stroke-width')}`
      }),
    )
    expect(strokes.size).toBe(3)
    // приглушённые узлы и их тексты — светлыми цветами темы
    const dim = doc.querySelector('g[data-process="2.1"]') as Element
    expect(dim.hasAttribute('data-dim')).toBe(true)
    expect(dim.querySelector('rect')?.getAttribute('fill')).toBe(theme.color('grey-100'))
    expect(dim.querySelector('text')?.getAttribute('fill')).toBe(theme.color('grey-400'))
    const on = doc.querySelector('g[data-process="2.4"]') as Element
    expect(on.hasAttribute('data-dim')).toBe(false)
    expect(on.querySelector('rect')?.getAttribute('fill')).toBe(theme.color('white'))
  })

  it('области нажатия стрелок — только на экране: в статичной схеме их нет, как и кнопок', () => {
    const still = markup({ active, selectedNode: '2.3', selectedEdge: '2.3>2.4' })
    expect(still).not.toContain('data-edge-hit')
    expect(still).not.toContain('tabindex')
    expect(still).not.toContain('button')
    expect(still).not.toContain('transparent')
    expect(still).not.toContain('var(')
    expect(still.match(/role="img"/g)).toHaveLength(layout.edges.length)

    const screenSvg = markup({ onSelect: () => undefined, onSelectEdge: () => undefined })
    const doc = new DOMParser().parseFromString(screenSvg, 'image/svg+xml')
    const hits = [...doc.querySelectorAll('[data-edge-hit]')]
    expect(hits).toHaveLength(layout.edges.length)
    for (const el of hits) {
      const id = el.getAttribute('data-edge-hit') as string
      const drawn = doc.querySelector(`g[data-edge="${id}"] path`) as Element
      // область нажатия — та же ломаная, шире и невидимая
      expect(el.getAttribute('d')).toBe(drawn.getAttribute('d'))
      expect(el.getAttribute('stroke')).toBe('transparent')
      expect(Number(el.getAttribute('stroke-width'))).toBeGreaterThanOrEqual(8)
      expect(el.getAttribute('role')).toBe('button')
      // стрелки — не остановки Tab: их связи — в строках «Входы» и «Выходы» панели узла
      expect(el.getAttribute('tabindex')).toBe('-1')
    }
    // остановки Tab — только узлы
    const stops = [...doc.querySelectorAll('[tabindex="0"]')]
    expect(stops).toHaveLength(layout.nodes.length)
    expect(stops.every((el) => el.hasAttribute('data-process'))).toBe(true)
    // подпись стрелки — у области нажатия, видимая линия скрыта от чтения с экрана
    expect(screenSvg).not.toContain('role="img"')
    // области нажатия — после узлов: нажатие у края узла попадает в стрелку
    const order = [...doc.querySelectorAll('g[data-process], [data-edge-hit]')].map((el) =>
      el.hasAttribute('data-process') ? 'node' : 'hit',
    )
    expect(order.lastIndexOf('node')).toBeLessThan(order.indexOf('hit'))
  })
})
