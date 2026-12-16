import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import {
  compareFixture,
  dashboardFixture,
  entityProfileFixture,
  heatmapFixture,
  pivotFixture,
  sliceItem,
  sliceListFixture,
  SNAPSHOTS,
} from './fixtures/riskAnalytics'
import { MC_TREE, PROCESS_PROFILES } from './fixtures/riskLinking'
import {
  CATEGORIES,
  LEGAL_ENTITIES,
  meetingDetailFixture,
  meetingFixture,
  ORIGINS,
  recordFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import { file, json, problem, stubDownloads, testUser } from './helpers'
import { HeatmapSvg } from '../src/features/risk/analytics/HeatmapSvg'
import {
  currentFieldsNote,
  registrySearch,
  sliceSearch,
} from '../src/features/risk/analytics/model'
import { screenTheme } from '../src/features/orgchart/theme'

const exportPdf = vi.hoisted(() => vi.fn().mockResolvedValue('x.pdf'))
const exportPng = vi.hoisted(() => vi.fn().mockResolvedValue('x.png'))
vi.mock('../src/features/risk/analytics/heatmapExport', () => ({
  exportHeatmapPdf: exportPdf,
  exportHeatmapPng: exportPng,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  exportPdf.mockClear()
  exportPng.mockClear()
})

const ADMIN_MC = testUser('admin', ['developer', 'mc'])

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>

/** Сервер API в памяти: ключ — «МЕТОД /путь» без /api/v1 и без строки запроса. */
function server(extra: Record<string, Handler> = {}, user = ADMIN_MC) {
  const routes: Record<string, Handler> = {
    'GET /auth/me': () => json(user),
    'GET /requests': () => json({ items: [], total: 0 }),
    'GET /risk/dictionaries/sources': () => json(SOURCES),
    'GET /risk/dictionaries/categories': () => json(CATEGORIES),
    'GET /risk/dictionaries/origins': () => json(ORIGINS),
    'GET /risk/dictionaries/risk_statuses': () => json(STATUSES),
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/assessment-hints': () => json({ types: [] }),
    'GET /structure/tree': () => json(MC_TREE),
    'GET /risk/processes': () => json(PROCESS_PROFILES),
    'GET /risk/risks': () => json(riskListFixture(3)),
    'GET /risk/snapshots': () => json(SNAPSHOTS),
    'GET /risk/analytics/heatmap': (url) =>
      json(
        heatmapFixture(
          (url.searchParams.get('mode') ?? 'current') as 'current',
          undefined,
          url.searchParams.getAll('snapshot_id').map(Number),
        ),
      ),
    'GET /risk/analytics/pivot': () => json(pivotFixture()),
    'GET /risk/analytics/dashboard': () => json(dashboardFixture()),
    'GET /risk/analytics/risks': (url) =>
      json(
        sliceListFixture(
          [sliceItem(1), sliceItem(2)],
          (url.searchParams.get('mode') ?? 'current') as 'current',
        ),
      ),
    'GET /risk/analytics/snapshots/compare': (url) =>
      json(compareFixture(Number(url.searchParams.get('a')), Number(url.searchParams.get('b')))),
    'GET /risk/analytics/legal-entities/5': () => json(entityProfileFixture()),
    'GET /risk/analytics/heatmap.xlsx': () => file('тепловая_карта.xlsx'),
    'GET /risk/analytics/pivot.xlsx': () => file('сводная.xlsx'),
    'GET /risk/analytics/dashboard.xlsx': () => file('дашборд.xlsx'),
    'GET /risk/analytics/risks.xlsx': () => file('риски_среза.xlsx'),
    'GET /risk/analytics/processes.json': () => file('риски_по_процессам.json'),
    'GET /risk/exports/snapshots-compare.xlsx': () => file('сравнение_снимков.xlsx'),
    ...extra,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const key = `${init?.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`
    const handler = routes[key]
    if (!handler) throw new Error(`Нет обработчика для ${key}`)
    return handler(url, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Строки запросов GET к пути (без /api/v1). */
const searches = (fetchMock: ReturnType<typeof server>, path: string) =>
  fetchMock.mock.calls
    .map(([input]) => new URL(String(input), 'http://localhost'))
    .filter((url) => url.pathname === `/api/v1${path}`)
    .map((url) => url.searchParams)

const location = { current: '' }
function LocationProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location.current = pathname + search
  }, [pathname, search])
  return null
}

function renderAt(path: string) {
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

const params = () => new URL(location.current, 'http://localhost').searchParams
const heatGrid = () => screen.findByRole('group', { name: 'Тепловая карта 5×5' })

describe('меню аналитики', () => {
  it('admin в контуре УК видит пункт «Аналитика»', async () => {
    server()
    renderAt('/mc/requests')
    const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Аналитика' })).toHaveAttribute(
      'href',
      '/mc/risk-analytics',
    )
  })

  it('гость в контуре УК: пункт и аналитика для чтения (ADR-22)', async () => {
    const fetchMock = server({}, testUser({ developer: 'admin', mc: 'viewer' }))
    renderAt('/mc/risk-analytics')
    const grid = await heatGrid()
    expect(
      await within(grid).findByRole('button', { name: 'A4: рисков 14, зона: Оранжевая' }),
    ).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Аналитика' })).toHaveAttribute(
      'href',
      '/mc/risk-analytics',
    )
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })
})

describe('тепловая карта', () => {
  it('числа v3 и цвета зон; ориентация как карта зон: A1 — первая, E5 — последняя', async () => {
    server()
    renderAt('/mc/risk-analytics')
    const grid = await heatGrid()
    const a4 = await within(grid).findByRole('button', { name: 'A4: рисков 14, зона: Оранжевая' })
    expect(a4).toHaveAttribute('data-zone', 'orange')
    expect(
      within(grid).getByRole('button', { name: 'B3: рисков 9, зона: Жёлтая' }),
    ).toHaveAttribute('data-zone', 'yellow')
    expect(within(grid).getByRole('button', { name: /^A5: рисков 7,/ })).toBeInTheDocument()
    expect(within(grid).getByRole('button', { name: /^C3: рисков 7,/ })).toBeInTheDocument()
    // Пустая ячейка — без перехода.
    expect(within(grid).getByRole('button', { name: /^E5: рисков 0,/ })).toBeDisabled()
    const cells = within(grid).getAllByRole('button')
    expect(cells).toHaveLength(25)
    expect(cells[0]).toHaveAccessibleName(/^A1:/)
    expect(cells[4]).toHaveAccessibleName(/^E1:/)
    expect(cells[24]).toHaveAccessibleName(/^E5:/)
    expect(screen.getByText('Всего рисков: 51. Вне карты (без оценки): 0.')).toBeInTheDocument()
  })

  it('клик по ячейке с registry → реестр с фильтрами среза и приоритетом', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=heatmap&mode=current&category_id=11')
    const grid = await heatGrid()
    await userEvent.click(await within(grid).findByRole('button', { name: /^A4: рисков 14/ }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?category_id=11&priority=A4'))
    expect(await screen.findByRole('search', { name: 'Фильтры реестра' })).toBeInTheDocument()
    await waitFor(() => {
      const query = searches(fetchMock, '/risk/risks').at(-1)
      expect(query?.getAll('priority')).toEqual(['A4'])
      expect(query?.getAll('category_id')).toEqual(['11'])
    })
  })

  it('целевая карта: переход в реестр по target_priority', async () => {
    server()
    renderAt('/mc/risk-analytics?mode=target')
    const grid = await heatGrid()
    await userEvent.click(await within(grid).findByRole('button', { name: /^B3: рисков 9/ }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?target_priority=B3'))
  })

  it('режим «снимок» из адреса: запрос со снимком, клик без registry → список ячейки', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?mode=snapshot&snapshot_id=2')
    const grid = await heatGrid()
    expect(await screen.findByText(/Снимок на 01\.10\.2026/)).toBeInTheDocument()
    const heat = searches(fetchMock, '/risk/analytics/heatmap')[0]
    expect(heat.get('mode')).toBe('snapshot')
    expect(heat.getAll('snapshot_id')).toEqual(['2'])

    await userEvent.click(within(grid).getByRole('button', { name: /^A4: рисков 14/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Риски A4' })
    expect(location.current).toBe('/mc/risk-analytics?mode=snapshot&snapshot_id=2')
    expect(await within(dialog).findByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )
    // Режим «снимок»: что взято на сегодня — пометкой.
    expect(
      within(dialog).getByText('На сегодня, не из снимка: просроченные мероприятия'),
    ).toBeInTheDocument()
    const list = searches(fetchMock, '/risk/analytics/risks')[0]
    expect(list.getAll('cell')).toEqual(['priority:A4'])
    expect(list.get('mode')).toBe('snapshot')
    expect(list.getAll('snapshot_id')).toEqual(['2'])
    expect(list.get('limit')).toBe('50')
    expect(list.get('offset')).toBe('0')

    // Выгрузка списка — те же параметры, что экран.
    const names = stubDownloads()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Выгрузить весь список в Excel' }),
    )
    await waitFor(() => expect(names).toEqual(['риски_среза.xlsx']))
    const xlsx = searches(fetchMock, '/risk/analytics/risks.xlsx')[0]
    // Выгрузка — весь список ячейки: те же параметры среза и cell, без страницы.
    const page = new URLSearchParams(list)
    page.delete('limit')
    page.delete('offset')
    expect(xlsx.toString()).toBe(page.toString())
  })

  it('режим и снимок — в адресе: «Целевая», затем «Снимок» выбирает последний снимок', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics')
    await heatGrid()
    const modes = screen.getByRole('tablist', { name: 'Оценка' })
    await userEvent.click(within(modes).getByRole('tab', { name: 'Целевая' }))
    await waitFor(() => expect(params().get('mode')).toBe('target'))
    await waitFor(() =>
      expect(searches(fetchMock, '/risk/analytics/heatmap').at(-1)?.get('mode')).toBe('target'),
    )
    await userEvent.click(within(modes).getByRole('tab', { name: 'Снимок' }))
    await waitFor(() => expect(params().getAll('snapshot_id')).toEqual(['2']))
    expect(params().get('mode')).toBe('snapshot')
    await userEvent.click(within(modes).getByRole('tab', { name: 'Текущая' }))
    await waitFor(() => expect(params().get('mode')).toBe('current'))
    expect(params().has('snapshot_id')).toBe(false)
  })

  it('свободный текст — только в запросе к API, не в адресе', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics')
    await heatGrid()
    await userEvent.type(screen.getByLabelText('Поиск по тексту'), 'пломбы')
    await waitFor(() =>
      expect(searches(fetchMock, '/risk/analytics/heatmap').at(-1)?.get('q')).toBe('пломбы'),
    )
    expect(location.current).not.toContain('q=')
    // С текстом переход идёт в список ячейки (реестр не получит текст из адреса).
    await userEvent.click(within(await heatGrid()).getByRole('button', { name: /^A4: рисков 14/ }))
    expect(await screen.findByRole('dialog', { name: 'Риски A4' })).toBeInTheDocument()
    expect(searches(fetchMock, '/risk/analytics/risks')[0].get('q')).toBe('пломбы')
  })

  it('фильтр среза — в адресе; «Сбросить фильтры» не трогает вкладку и режим', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=heatmap&mode=target')
    await heatGrid()
    const zones = screen.getByRole('group', { name: 'Целевая зона' })
    await userEvent.click(within(zones).getByRole('button', { name: 'Красная' }))
    await waitFor(() => expect(params().getAll('target_zone')).toEqual(['red']))
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    await waitFor(() => expect(params().has('target_zone')).toBe(false))
    expect(params().get('tab')).toBe('heatmap')
    expect(params().get('mode')).toBe('target')
  })

  it('выгрузки: Excel с параметрами среза, PDF и PNG — в браузере', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-analytics?category_id=11')
    await heatGrid()
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(names).toEqual(['тепловая_карта.xlsx']))
    expect(searches(fetchMock, '/risk/analytics/heatmap.xlsx')[0].toString()).toBe(
      'mode=current&category_id=11',
    )

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [data, info] = exportPdf.mock.calls[0]
    expect(data.total).toBe(51)
    expect(info).toEqual({
      caption: 'Текущая оценка · методология 1.0',
      notes: ['Фильтры: категория: Операционный'],
    })
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PNG' }))
    await waitFor(() => expect(exportPng).toHaveBeenCalledTimes(1))
    expect(exportPng.mock.calls[0][0].cells).toHaveLength(25)
  })

  it('«Риски по процессам (JSON)» — скачивание', async () => {
    server()
    const names = stubDownloads()
    renderAt('/mc/risk-analytics')
    await heatGrid()
    await userEvent.click(screen.getByRole('button', { name: 'Риски по процессам (JSON)' }))
    await waitFor(() => expect(names).toEqual(['риски_по_процессам.json']))
  })
})

describe('список ячейки: ошибки', () => {
  it('422 по неверной ячейке — текст ошибки сервера в окне', async () => {
    server({
      'GET /risk/analytics/risks': () =>
        problem(422, 'Неверное значение ячейки «owner»: ожидается ключ p:… или t:…'),
    })
    renderAt('/mc/risk-analytics?mode=snapshot&snapshot_id=2')
    await userEvent.click(within(await heatGrid()).getByRole('button', { name: /^A4: рисков 14/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Риски A4' })
    expect(
      await within(dialog).findByText(
        'Неверное значение ячейки «owner»: ожидается ключ p:… или t:…',
      ),
    ).toBeInTheDocument()
  })

  it('пометка «на сегодня» — только при непустом current_fields', () => {
    expect(currentFieldsNote([])).toBeNull()
    expect(currentFieldsNote(['flag', 'has_flags', 'execution'])).toBe(
      'На сегодня, не из снимка: флаги качества, наличие флагов, исполнение по месяцам',
    )
  })
})

describe('сводная', () => {
  it('измерения по умолчанию, итоги, выбор значения и измерений — в адресе', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=pivot')
    const table = await screen.findByRole('table', { name: 'Сводная таблица' })
    const first = searches(fetchMock, '/risk/analytics/pivot')[0]
    expect(first.get('rows')).toBe('category')
    expect(first.get('cols')).toBe('zone')
    expect(within(table).getByText('Категория × Зона')).toBeInTheDocument()
    expect(
      within(table).getByRole('button', { name: 'Операционный · итого: рисков 30' }),
    ).toBeInTheDocument()
    expect(
      within(table).getByRole('button', { name: 'Итого · Оранжевая: рисков 35' }),
    ).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'Итого: рисков 51' })).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Значение'), 'avg_score')
    expect(params().get('value')).toBe('avg_score')
    expect(
      within(table).getByRole('button', {
        name: 'Операционный × Оранжевая: рисков 14, средний балл: 9,3',
      }),
    ).toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Строки'), 'source')
    await waitFor(() => expect(params().get('rows')).toBe('source'))
    await waitFor(() =>
      expect(searches(fetchMock, '/risk/analytics/pivot').at(-1)?.get('rows')).toBe('source'),
    )
    await userEvent.selectOptions(screen.getByLabelText('Колонки'), '')
    await waitFor(() =>
      expect(searches(fetchMock, '/risk/analytics/pivot').at(-1)?.has('cols')).toBe(false),
    )
  })

  it('клик по ячейке: registry → реестр, без registry → список ячейки', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=pivot')
    const table = await screen.findByRole('table', { name: 'Сводная таблица' })
    await userEvent.click(
      within(table).getByRole('button', { name: /^Финансовый × Оранжевая: рисков 21/ }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Финансовый × Оранжевая' }),
    ).toBeInTheDocument()
    expect(searches(fetchMock, '/risk/analytics/risks')[0].getAll('cell')).toEqual([
      'category:12',
      'zone:orange',
    ])
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))

    await userEvent.click(
      within(table).getByRole('button', { name: /^Операционный × Оранжевая: рисков 14/ }),
    )
    await waitFor(() => expect(location.current).toBe('/mc/risks?category_id=11&zone=orange'))
  })

  it('Excel — с измерениями и параметрами среза', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-analytics?tab=pivot&rows=owner&cols=zone&zone=orange')
    await screen.findByRole('table', { name: 'Сводная таблица' })
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(names).toEqual(['сводная.xlsx']))
    expect(searches(fetchMock, '/risk/analytics/pivot.xlsx')[0].toString()).toBe(
      'mode=current&zone=orange&rows=owner&cols=zone',
    )
  })
})

describe('дашборд', () => {
  it('показатели, концентрация владельцев, топ-10 и динамика исполнения', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=dashboard')
    const owners = await screen.findByRole('region', { name: 'Концентрация владельцев' })
    const gd = within(owners).getByText('Генеральный директор').closest('tr') as HTMLElement
    expect(within(gd).getByText('19 из 51')).toBeInTheDocument()
    expect(within(gd).getByText('37,3 %')).toBeInTheDocument()
    const td = within(owners).getByText('Технический директор').closest('tr') as HTMLElement
    expect(within(td).getByText('12 из 51')).toBeInTheDocument()

    const indicators = screen.getByRole('region', { name: 'Показатели' })
    expect(within(indicators).getByText('Всего рисков').nextSibling).toHaveTextContent('51')
    expect(within(indicators).getByText('открытых флагов: 7')).toBeInTheDocument()
    expect(within(indicators).getByText('Оранжевая: 35')).toBeInTheDocument()

    const top = screen.getByRole('region', { name: 'Топ-10 по баллу' })
    expect(within(top).getAllByRole('row')).toHaveLength(11)
    expect(within(top).getByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )

    const chart = screen.getByRole('img', { name: 'Исполнение мероприятий за 12 месяцев' })
    expect(within(chart).getByText('окт. 2026 · Выполнено: 6')).toBeInTheDocument()
    expect(within(chart).getByText('сент. 2026 · Просрочено: 3')).toBeInTheDocument()
    expect(chart.querySelectorAll('rect')).toHaveLength(36)
  })

  it('владелец-должность → реестр; владелец-текст → список ячейки; «Без плана» → реестр', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=dashboard')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Риски владельца «Технический директор»: 12' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Риски владельца «Технический директор»' }),
    ).toBeInTheDocument()
    expect(searches(fetchMock, '/risk/analytics/risks')[0].getAll('cell')).toEqual([
      'owner:t:9f2c4a1b7d3e5f60',
    ])
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Риски владельца «Генеральный директор»: 19' }),
    )
    await waitFor(() => expect(location.current).toBe('/mc/risks?owner_position_key=gd'))
  })

  it('«Без плана» → реестр с no_plan; Excel дашборда', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-analytics?tab=dashboard')
    await screen.findByRole('region', { name: 'Концентрация владельцев' })
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(names).toEqual(['дашборд.xlsx']))
    expect(searches(fetchMock, '/risk/analytics/dashboard.xlsx')[0].toString()).toBe('mode=current')
    await userEvent.click(screen.getByRole('button', { name: 'Риски без плана: 3. Показать' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?no_plan=true'))
  })
})

describe('сравнение снимков', () => {
  it('снимок сам с собой — пустой дифф', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=compare&a=2&b=2')
    expect(await screen.findByText('Изменений нет: рисков без изменений — 51.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Новые риски' })).not.toBeInTheDocument()
    const matrix = screen.getByRole('table', { name: 'Матрица переходов' })
    expect(within(matrix).getByLabelText('Жёлтая → Жёлтая: 16')).toBeInTheDocument()
    expect(within(matrix).getByLabelText('Жёлтая → Оранжевая: 0')).toBeInTheDocument()
  })

  it('матрица 4×4, новые и изменения баллов; выбор снимков — в адресе; Excel', async () => {
    const fetchMock = server()
    const names = stubDownloads()
    renderAt('/mc/risk-analytics?tab=compare')
    await screen.findAllByRole('option', { name: 'на 03.09.2026 · вручную' })
    await userEvent.selectOptions(screen.getByLabelText('Было'), '1')
    await userEvent.selectOptions(screen.getByLabelText('Стало'), '2')
    await waitFor(() => expect(params().get('a')).toBe('1'))
    expect(params().get('b')).toBe('2')
    const matrix = await screen.findByRole('table', { name: 'Матрица переходов' })
    expect(within(matrix).getAllByRole('row')).toHaveLength(5)
    const up = within(matrix).getByLabelText('Жёлтая → Оранжевая: 1')
    expect(up.className).not.toMatch(/diagonal/)
    expect(within(matrix).getByLabelText('Оранжевая → Оранжевая: 33').className).toMatch(/diagonal/)
    const fresh = screen.getByRole('region', { name: 'Новые риски' })
    expect(within(fresh).getByRole('link', { name: 'R-51' })).toBeInTheDocument()
    const changes = screen.getByRole('region', { name: 'Изменения оценки' })
    const row = within(changes).getByRole('link', { name: 'R-07' }).closest('tr') as HTMLElement
    expect(within(row).getByText('+2')).toBeInTheDocument()
    expect(within(row).getByText('6 → 8')).toBeInTheDocument()
    expect(within(row).getByText('зона выше')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить в Excel' }))
    await waitFor(() => expect(names).toEqual(['сравнение_снимков.xlsx']))
    expect(searches(fetchMock, '/risk/exports/snapshots-compare.xlsx')[0].toString()).toBe(
      'a=1&b=2',
    )
  })
})

describe('профиль', () => {
  it('юрлицо: применимые риски (для всех / отмечен), зоны, исполнение, ссылка в реестр', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=profile')
    await screen.findByRole('option', { name: 'ООО «Синт-Объект-1»' })
    await userEvent.selectOptions(screen.getByLabelText('Юрлицо'), '5')
    await waitFor(() => expect(params().get('entity')).toBe('5'))
    const risks = await screen.findByRole('region', { name: 'Применимые риски' })
    const r1 = within(risks).getByRole('link', { name: 'R-01' }).closest('tr') as HTMLElement
    expect(within(r1).getByText('Для всех')).toBeInTheDocument()
    const r2 = within(risks).getByRole('link', { name: 'R-02' }).closest('tr') as HTMLElement
    expect(within(r2).getByText('Отмечен юрлицом')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ООО «Синт-Объект-1»' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть в реестре' })).toHaveAttribute(
      'href',
      '/mc/risks?legal_entity_id=5',
    )
    const actions = screen.getByRole('region', { name: 'Исполнение мероприятий' })
    expect(within(actions).getByText('Запланировано: 1')).toBeInTheDocument()
    expect(within(actions).getByText('Доля в срок').nextSibling).toHaveTextContent('50 %')
  })
})

describe('пакет к комитету', () => {
  it('список снимков: «Пакет к комитету (ZIP)» по снимку', async () => {
    const fetchMock = server({
      'GET /risk/committee/meetings': () => json([meetingFixture()]),
      'GET /risk/snapshots/2/package.zip': () => file('пакет_к_комитету.zip'),
    })
    const names = stubDownloads()
    renderAt('/mc/committee')
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Пакет к комитету (ZIP) по снимку на 01.10.2026',
      }),
    )
    await waitFor(() => expect(names).toEqual(['пакет_к_комитету.zip']))
    expect(searches(fetchMock, '/risk/snapshots/2/package.zip')).toHaveLength(1)
  })

  it('карточка заседания: «Пакет к комитету (ZIP)»', async () => {
    const fetchMock = server({
      'GET /risk/committee/meetings/1': () => json(meetingDetailFixture()),
      'GET /risk/committee/records': () => json([recordFixture()]),
      'GET /risk/snapshots/1': () => json({ ...SNAPSHOTS[1], kind: 'committee', items: [] }),
      'GET /risk/committee/meetings/1/package.zip': () => file('пакет_к_комитету.zip'),
    })
    const names = stubDownloads()
    renderAt('/mc/committee/1')
    await userEvent.click(await screen.findByRole('button', { name: 'Пакет к комитету (ZIP)' }))
    await waitFor(() => expect(names).toEqual(['пакет_к_комитету.zip']))
    expect(searches(fetchMock, '/risk/committee/meetings/1/package.zip')).toHaveLength(1)
  })
})

describe('модель среза и SVG карты', () => {
  it('sliceSearch: режим, снимки только в режиме «снимок», фильтры по порядку, текст — из состояния', () => {
    const url = new URLSearchParams(
      'tab=pivot&zone=red&mode=target&snapshot_id=2&category_id=12&category_id=11&q=фио',
    )
    expect(sliceSearch(url, { q: 'пломбы', owner: '' })).toBe(
      'mode=target&q=%D0%BF%D0%BB%D0%BE%D0%BC%D0%B1%D1%8B&category_id=11&category_id=12&zone=red',
    )
    expect(sliceSearch(new URLSearchParams('mode=snapshot'))).toBeNull()
    expect(sliceSearch(new URLSearchParams('mode=snapshot&snapshot_id=2&snapshot_id=1'))).toBe(
      'mode=snapshot&snapshot_id=1&snapshot_id=2',
    )
  })

  it('registrySearch: registry заменяет одноимённые параметры среза', () => {
    const url = new URLSearchParams('tab=heatmap&mode=current&priority=B3&zone=orange')
    expect(registrySearch(url, { priority: ['A4'] })).toBe('zone=orange&priority=A4')
  })

  it('SVG для PNG/PDF: строки 1→5, колонки A→E, заливка зоны — токены --risk-*', () => {
    const { container } = render(
      <HeatmapSvg data={heatmapFixture()} theme={screenTheme} caption="Текущая оценка" />,
    )
    const codes = [...container.querySelectorAll('text')]
      .map((t) => t.textContent ?? '')
      .filter((t) => /^[A-E][1-5]$/.test(t))
    expect(codes[0]).toBe('A1')
    expect(codes[4]).toBe('E1')
    expect(codes[24]).toBe('E5')
    const rects = [...container.querySelectorAll('rect')]
    expect(rects.some((r) => r.getAttribute('fill') === 'var(--risk-orange-100)')).toBe(true)
    expect(
      [...container.querySelectorAll('rect')].every((r) => {
        const fill = r.getAttribute('fill') ?? ''
        return fill.startsWith('var(--')
      }),
    ).toBe(true)
  })
})

describe('доработки по ревью', () => {
  it('сводная: строки = колонки в ссылке → колонки по умолчанию; выбор строк = колонкам меняет их местами', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=pivot&rows=zone&cols=zone')
    await screen.findByRole('table', { name: 'Сводная таблица' })
    await waitFor(() => expect(params().get('cols')).toBe('category'))
    const last = searches(fetchMock, '/risk/analytics/pivot').at(-1)
    expect(last?.get('rows')).toBe('zone')
    expect(last?.get('cols')).toBe('category')
    // В колонках нет измерения строк.
    const cols = screen.getByLabelText('Колонки')
    expect(within(cols).queryByRole('option', { name: 'Зона' })).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Строки'), 'category')
    await waitFor(() => expect(params().get('rows')).toBe('category'))
    expect(params().get('cols')).toBe('zone')
  })

  it('сводная: «Снимок» — только в режиме снимка; при смене режима сбрасывается', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=pivot&mode=current&rows=snapshot')
    await screen.findByRole('table', { name: 'Сводная таблица' })
    await waitFor(() => expect(params().get('rows')).toBe('category'))
    expect(
      within(screen.getByLabelText('Строки')).queryByRole('option', { name: 'Снимок' }),
    ).not.toBeInTheDocument()

    const modes = screen.getByRole('tablist', { name: 'Оценка' })
    await userEvent.click(within(modes).getByRole('tab', { name: 'Снимок' }))
    await waitFor(() => expect(params().get('mode')).toBe('snapshot'))
    await userEvent.selectOptions(await screen.findByLabelText('Строки'), 'snapshot')
    await waitFor(() => expect(params().get('rows')).toBe('snapshot'))
    await userEvent.click(within(modes).getByRole('tab', { name: 'Текущая' }))
    await waitFor(() => expect(params().get('rows')).toBe('category'))
  })

  it.each(['heatmap', 'dashboard'])(
    '%s: несколько снимков в ссылке → один, последний по дате; сводная — все',
    async (tab) => {
      const fetchMock = server()
      renderAt(`/mc/risk-analytics?tab=${tab}&mode=snapshot&snapshot_id=2&snapshot_id=1`)
      await waitFor(() => expect(params().getAll('snapshot_id')).toEqual(['2']))
      expect(await screen.findByLabelText('Снимок')).toHaveValue('2')
      await waitFor(() => {
        const sent = searches(fetchMock, `/risk/analytics/${tab}`)
        expect(sent.at(-1)?.getAll('snapshot_id')).toEqual(['2'])
      })
      expect(
        searches(fetchMock, `/risk/analytics/${tab}`).every(
          (q) => q.getAll('snapshot_id').length === 1,
        ),
      ).toBe(true)
      await userEvent.click(screen.getByRole('tab', { name: 'Сводная' }))
      expect(await screen.findByText('Снимки (до 12)')).toBeInTheDocument()
    },
  )

  it('старая ссылка с q/owner: текст вырезается из адреса и в запрос не идёт', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?q=%D0%B8%D0%B2%D0%B0%D0%BD%D0%BE%D0%B2&owner=x&zone=red')
    await heatGrid()
    await waitFor(() => expect(params().has('q')).toBe(false))
    expect(params().has('owner')).toBe(false)
    expect(params().get('zone')).toBe('red')
    for (const q of searches(fetchMock, '/risk/analytics/heatmap')) {
      expect(q.has('q')).toBe(false)
      expect(q.has('owner')).toBe(false)
    }
    expect(screen.getByText(/Текстовые фильтры не сохраняются в ссылке/)).toBeInTheDocument()
  })

  it('дашборд: флаги → реестр с has_flags и фильтрами среза; просрочки — по всему контуру', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=dashboard&category_id=11')
    const indicators = await screen.findByRole('region', { name: 'Показатели' })
    expect(
      await within(indicators).findByRole('link', { name: /^Риски с флагами: 5$/ }),
    ).toHaveAttribute('href', '/mc/risks?category_id=11&has_flags=true')
    expect(
      within(indicators).getByRole('link', {
        name: 'Просроченные мероприятия: 4, переход — по всему контуру',
      }),
    ).toHaveAttribute('href', '/mc/risk-actions?overdue=true')
    expect(within(indicators).getByText('по всему контуру')).toBeInTheDocument()
  })

  it('дашборд: просрочки по юрлицу среза → реестр исполнения с юрлицом; зона → реестр', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=dashboard&legal_entity_id=5')
    const indicators = await screen.findByRole('region', { name: 'Показатели' })
    expect(
      await within(indicators).findByRole('link', { name: 'Просроченные мероприятия: 4' }),
    ).toHaveAttribute('href', '/mc/risk-actions?overdue=true&legal_entity_id=5')
    await userEvent.click(
      within(indicators).getByRole('button', { name: 'Оранжевая: 35. Показать' }),
    )
    await waitFor(() => expect(location.current).toBe('/mc/risks?legal_entity_id=5&zone=orange'))
  })

  it('дашборд в режиме снимка: зона → список ячейки, флаги — по всему контуру', async () => {
    const fetchMock = server()
    renderAt('/mc/risk-analytics?tab=dashboard&mode=snapshot&snapshot_id=2')
    const indicators = await screen.findByRole('region', { name: 'Показатели' })
    expect(
      await within(indicators).findByRole('link', {
        name: 'Риски с флагами: 5, переход — по всему контуру',
      }),
    ).toHaveAttribute('href', '/mc/flags')
    await userEvent.click(within(indicators).getByRole('button', { name: 'Жёлтая: 16. Показать' }))
    expect(await screen.findByRole('dialog', { name: 'Зона: Жёлтая' })).toBeInTheDocument()
    expect(searches(fetchMock, '/risk/analytics/risks')[0].getAll('cell')).toEqual(['zone:yellow'])
  })

  it('график исполнения: скрытая таблица-альтернатива', async () => {
    server()
    renderAt('/mc/risk-analytics?tab=dashboard')
    const table = await screen.findByRole('table', { name: 'Исполнение мероприятий по месяцам' })
    const oct = within(table).getByRole('rowheader', { name: 'окт. 2026' }).closest('tr')
    expect(oct).toHaveTextContent('окт. 2026640')
  })

  it('реестр: фильтры без контролов — чипами со сбросом', async () => {
    server()
    renderAt('/mc/risks?priority=A4&zone=orange')
    const chip = await screen.findByText('Фильтр: приоритет — A4')
    expect(chip).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Сбросить: Фильтр: приоритет — A4' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?zone=orange'))
    expect(screen.queryByText('Фильтр: приоритет — A4')).not.toBeInTheDocument()
  })

  it('заседание без снимка: пакет недоступен — видимая подсказка', async () => {
    server({
      'GET /risk/committee/meetings/1': () =>
        json(meetingDetailFixture({ snapshot_id: null, snapshot_date: null })),
      'GET /risk/committee/records': () => json([recordFixture()]),
    })
    renderAt('/mc/committee/1')
    expect(await screen.findByText('Пакет недоступен: у заседания нет снимка')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Пакет к комитету (ZIP)' })).toBeDisabled()
  })
})
