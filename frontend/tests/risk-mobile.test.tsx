import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import type { RiskList } from '../src/api/riskMatrix'
import { ToastProvider } from '../src/components'
import { cardParts, type CardParts } from '../src/components/cardLayout'
import { activeFilters, sortOptions } from '../src/features/risk/shared/model'
import { SNAPSHOTS } from './fixtures/riskAnalytics'
import {
  CATEGORIES,
  hintsFixture,
  LEGAL_ENTITIES,
  meetingFixture,
  ORIGINS,
  riskListFixture,
  SOURCES,
  STATUSES,
} from './fixtures/riskMatrix'
import { json, testUser } from './helpers'

/** Реестры модуля рисков на телефоне (спринт 24): карточки, панель фильтров, нижняя панель. */

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.removeAttribute('style')
})

/** Ширина окна для matchMedia: (min-width: Npx) совпадает, если width ≥ N. */
function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

type Handler = (url: URL) => Response

function server() {
  const routes: Record<string, Handler> = {
    'GET /auth/me': () => json(testUser('admin', ['developer', 'mc'])),
    'GET /requests': () => json({ items: [], total: 0 }),
    'GET /risk/notifications': () => json({ items: [], unread: 0 }),
    'GET /risk/dictionaries/sources': () => json(SOURCES),
    'GET /risk/dictionaries/categories': () => json(CATEGORIES),
    'GET /risk/dictionaries/origins': () => json(ORIGINS),
    'GET /risk/dictionaries/risk_statuses': () => json(STATUSES),
    'GET /risk/legal-entities': () => json(LEGAL_ENTITIES),
    'GET /risk/assessment-hints': () => json(hintsFixture(null)),
    'GET /risk/committee/meetings': () => json([meetingFixture()]),
    'GET /risk/snapshots': () => json(SNAPSHOTS),
    'GET /risk/risks': (url) => json(listFor(url)),
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const key = `${init?.method ?? 'GET'} ${url.pathname.replace('/api/v1', '')}`
    const handler = routes[key]
    if (!handler) throw new Error(`Нет обработчика для ${key}`)
    return handler(url)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function listFor(url: URL): RiskList {
  const zones = url.searchParams.getAll('zone')
  return riskListFixture(6, (row) => !zones.length || zones.includes(row.current?.zone_code ?? ''))
}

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

const cards = () => screen.findByRole('list', { name: 'Реестр рисков' })
const cardOf = (list: HTMLElement, code: string) =>
  within(list).getByRole('link', { name: code }).closest('li') as HTMLElement

describe('реестр рисков: таблица или карточки по брейкпоинту', () => {
  it('≥ 768 — таблица с сортировкой по заголовку, без кнопки «Фильтры»', async () => {
    viewport(1280)
    server()
    renderAt('/mc/risks')
    expect(await screen.findByRole('table', { name: 'Реестр рисков' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Реестр рисков' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Фильтры/ })).not.toBeInTheDocument()
    expect(screen.getByRole('search', { name: 'Фильтры реестра' })).toBeInTheDocument()
  })

  it('< 768 — карточки: код, название, зона, статус, должность владельца, срок', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    const list = await cards()
    expect(screen.queryByRole('table', { name: 'Реестр рисков' })).not.toBeInTheDocument()
    expect(within(list).getAllByRole('listitem')).toHaveLength(6)
    const r01 = cardOf(list, 'R-01')
    expect(within(r01).getByRole('link', { name: 'R-01' })).toHaveAttribute(
      'href',
      '/mc/risks/R-01',
    )
    expect(within(r01).getByText('Оранжевая')).toBeInTheDocument()
    for (const label of ['Зона', 'Статус', 'Должность владельца', 'Срок'])
      expect(within(r01).getByText(label)).toBeInTheDocument()
    // остальные поля — только по «Подробнее»
    expect(within(r01).queryByText('Источник')).not.toBeInTheDocument()
    expect(screen.queryByRole('search', { name: 'Фильтры реестра' })).not.toBeInTheDocument()
  })

  it('«Подробнее» раскрывает остальные поля, «Свернуть» скрывает', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    const r01 = cardOf(await cards(), 'R-01')
    const more = within(r01).getByRole('button', { name: 'Подробнее' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(more).toHaveTextContent('Свернуть')
    expect(within(r01).getByText('Источник')).toBeInTheDocument()
    expect(within(r01).getByText('Балл')).toBeInTheDocument()
    expect(within(r01).getByText('Генеральный директор')).toBeInTheDocument()
    await userEvent.click(more)
    expect(within(r01).queryByText('Источник')).not.toBeInTheDocument()
  })

  it('сортировка — выпадающим списком; значение в адресе', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    await cards()
    await userEvent.selectOptions(screen.getByLabelText('Сортировка'), '-score')
    await waitFor(() => expect(location.current).toBe('/mc/risks?sort=-score'))
  })
})

describe('выдвижная панель фильтров', () => {
  it('изменения — в черновике; «Применить» пишет фильтр в адрес и в запрос', async () => {
    viewport(375)
    const fetchMock = server()
    renderAt('/mc/risks')
    await cards()
    await userEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    const sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    expect(document.body.style.overflow).toBe('hidden')
    const zones = within(sheet).getByRole('group', { name: 'Зона' })
    await userEvent.click(within(zones).getByRole('button', { name: 'Оранжевая' }))
    // до применения адрес и список не меняются
    expect(location.current).toBe('/mc/risks')
    expect(within(await cards()).getAllByRole('listitem')).toHaveLength(6)

    await userEvent.click(within(sheet).getByRole('button', { name: 'Применить' }))
    expect(screen.queryByRole('dialog', { name: 'Фильтры' })).not.toBeInTheDocument()
    await waitFor(() => expect(location.current).toBe('/mc/risks?zone=orange'))
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Реестр рисков' })).getAllByRole('listitem'),
      ).toHaveLength(2),
    )
    const last = fetchMock.mock.calls
      .map(([input]) => new URL(String(input), 'http://localhost'))
      .filter((url) => url.pathname === '/api/v1/risk/risks')
      .at(-1)
    expect(last?.searchParams.getAll('zone')).toEqual(['orange'])
    expect(screen.getByRole('button', { name: 'Фильтры (1)' })).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
  })

  it('«Сбросить» очищает фильтры, сортировка остаётся; закрытие без применения ничего не меняет', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks?zone=orange&sort=-score')
    await cards()
    await userEvent.click(screen.getByRole('button', { name: 'Фильтры (1)' }))
    let sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    await userEvent.click(
      within(within(sheet).getByRole('group', { name: 'Зона' })).getByRole('button', {
        name: 'Красная',
      }),
    )
    await userEvent.click(within(sheet).getByRole('button', { name: 'Закрыть фильтры' }))
    expect(location.current).toBe('/mc/risks?zone=orange&sort=-score')

    await userEvent.click(screen.getByRole('button', { name: 'Фильтры (1)' }))
    sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    // черновик открывается с применённым состоянием (без «Красной»)
    expect(
      within(within(sheet).getByRole('group', { name: 'Зона' })).getByRole('button', {
        name: 'Красная',
      }),
    ).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Сбросить' }))
    await userEvent.click(within(sheet).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(location.current).toBe('/mc/risks?sort=-score'))
    expect(screen.getByRole('button', { name: 'Фильтры' })).toBeInTheDocument()
  })

  it('Esc при раскрытом мультивыборе закрывает его, второй Esc — панель; фокус — на кнопку', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    await cards()
    const open = screen.getByRole('button', { name: 'Фильтры' })
    await userEvent.click(open)
    const sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    const source = within(sheet).getByRole('button', { name: /Источник/ })
    await userEvent.click(source)
    expect(source).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{Escape}')
    expect(source).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('dialog', { name: 'Фильтры' })).toBeInTheDocument()
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Фильтры' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Фильтры' })).toHaveFocus()
  })

  it('фокус в панели — по кругу (Tab / Shift+Tab); фон зафиксирован', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    await cards()
    await userEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    const sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    expect(sheet).toHaveFocus()
    expect(document.body.style.position).toBe('fixed')
    const close = within(sheet).getByRole('button', { name: 'Закрыть фильтры' })
    const apply = within(sheet).getByRole('button', { name: 'Применить' })
    await userEvent.tab()
    expect(close).toHaveFocus()
    await userEvent.tab({ shift: true })
    expect(apply).toHaveFocus()
    await userEvent.tab()
    expect(close).toHaveFocus()
    await userEvent.click(close)
    expect(document.body.getAttribute('style')).toBeNull()
  })

  it('«Применить» сразу после ввода текста — без ожидания паузы; текст не в адресе', async () => {
    viewport(375)
    const fetchMock = server()
    renderAt('/mc/risks')
    await cards()
    await userEvent.click(screen.getByRole('button', { name: 'Фильтры' }))
    const sheet = screen.getByRole('dialog', { name: 'Фильтры' })
    await userEvent.type(within(sheet).getByLabelText('Поиск по тексту'), 'сбой')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Применить' }))
    expect(screen.queryByRole('dialog', { name: 'Фильтры' })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        fetchMock.mock.calls
          .map(([input]) => new URL(String(input), 'http://localhost'))
          .filter((url) => url.pathname === '/api/v1/risk/risks')
          .at(-1)
          ?.searchParams.get('q'),
      ).toBe('сбой'),
    )
    expect(location.current).toBe('/mc/risks')
    expect(screen.getByRole('button', { name: 'Фильтры (1)' })).toBeInTheDocument()
  })
})

describe('выбор карточек и массовые действия', () => {
  it('чекбокс на карточке; при выборе — нижняя панель с действиями; «Снять выбор»', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    const list = await cards()
    expect(screen.queryByRole('region', { name: 'Массовые операции' })).not.toBeInTheDocument()
    await userEvent.click(
      within(cardOf(list, 'R-01')).getByRole('checkbox', { name: 'Выбрать R-01' }),
    )
    await userEvent.click(
      within(cardOf(list, 'R-02')).getByRole('checkbox', { name: 'Выбрать R-02' }),
    )
    const bar = screen.getByRole('region', { name: 'Массовые операции' })
    expect(bar).toHaveTextContent('Выбрано: 2')
    for (const name of ['Сменить владельца', 'Сменить статус', 'Применимость к юрлицам'])
      expect(within(bar).getByRole('button', { name })).toBeEnabled()
    await userEvent.click(within(bar).getByRole('button', { name: 'Сменить статус' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Массовые операции' })).getByRole('button', {
        name: 'Снять выбор',
      }),
    )
    expect(screen.queryByRole('region', { name: 'Массовые операции' })).not.toBeInTheDocument()
  })

  it('«Выбрать все» отмечает все карточки', async () => {
    viewport(375)
    server()
    renderAt('/mc/risks')
    await cards()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все' }))
    expect(screen.getByRole('region', { name: 'Массовые операции' })).toHaveTextContent(
      'Выбрано: 6',
    )
  })
})

describe('комитет на телефоне', () => {
  it('снимки — карточками, «Пакет к комитету (ZIP)» в карточке', async () => {
    viewport(375)
    server()
    renderAt('/mc/committee')
    const list = await screen.findByRole('list', { name: 'Снимки матрицы' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(SNAPSHOTS.length)
    expect(
      within(list).getAllByRole('button', { name: /^Пакет к комитету \(ZIP\) по снимку/ }),
    ).toHaveLength(SNAPSHOTS.length)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

describe('модель карточки', () => {
  const col = (key: string, header = key) => ({ key, header, render: () => key })
  const keys = (title: CardParts<unknown>['title']) =>
    typeof title === 'function' ? 'функция' : title.map((c) => c.key)
  it('по умолчанию: заголовок — первая колонка, три поля видны, остальное — «Подробнее»', () => {
    const parts = cardParts([col('a'), col('b'), col('c'), col('d'), col('e'), col('x', '')])
    expect(keys(parts.title)).toEqual(['a'])
    expect(parts.summary.map((c) => c.key)).toEqual(['b', 'c', 'd'])
    expect(parts.details.map((c) => c.key)).toEqual(['e'])
    expect(parts.actions.map((c) => c.key)).toEqual(['x'])
  })

  it('явная раскладка и колонка слева (чекбокс)', () => {
    const parts = cardParts([col('check', ''), col('a'), col('b'), col('c')], {
      lead: 'check',
      title: ['b'],
      summary: ['c'],
    })
    expect(parts.lead?.key).toBe('check')
    expect(keys(parts.title)).toEqual(['b'])
    expect(parts.details.map((c) => c.key)).toEqual(['a'])
    expect(parts.actions).toEqual([])
  })

  it("полная карточка (summary: 'all'): заголовок-функция, omit, все поля без «Подробнее»", () => {
    const parts = cardParts([col('a'), col('b'), col('c'), col('d'), col('e'), col('x', '')], {
      title: () => 'A · B',
      omit: ['a', 'b'],
      summary: 'all',
    })
    expect(parts.full).toBe(true)
    expect(keys(parts.title)).toBe('функция')
    expect(parts.summary.map((c) => c.key)).toEqual(['c', 'd', 'e'])
    expect(parts.details).toEqual([])
    expect(parts.actions.map((c) => c.key)).toEqual(['x'])
  })

  it('счётчик фильтров — без сортировки и страницы; варианты сортировки в обе стороны', () => {
    expect(activeFilters(new URLSearchParams('zone=red&zone=orange&sort=-score&page=2'))).toBe(1)
    expect(activeFilters(new URLSearchParams('status=done'), 1)).toBe(2)
    expect(sortOptions([['score', 'Балл']]).map((o) => o.value)).toEqual(['score', '-score'])
  })
})
