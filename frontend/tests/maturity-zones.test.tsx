import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CHIP_CSS from '../src/components/Chip.module.css?raw'
import { MaturityChip, MaturityZoneChip } from '../src/features/maturity/MaturityChip'
import { MATURITY_ZONE_LABELS, maturityZoneOf } from '../src/features/maturity/zones'
import { developerSummary } from './fixtures/home'
import { processTreeFixture, withDetails } from './fixtures/processes'
import { json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderChip(node: React.ReactNode) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => problem(404, 'Не найдено')),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

/** Чип зоны — тон общего чипа `maturity_*`: заливка и рамка — токены `--maturity-*`. */
const chipOf = (text: string) => screen.getByText(text)

describe('зоны зрелости процессов', () => {
  it('CMMI 0–1 — «Низкая», 2–3 — «Развивающаяся», 4–5 — «Высокая»', () => {
    expect([0, 1, 2, 3, 4, 5].map(maturityZoneOf)).toEqual([
      'low',
      'low',
      'mid',
      'mid',
      'high',
      'high',
    ])
    expect(MATURITY_ZONE_LABELS).toEqual({
      low: 'Низкая',
      mid: 'Развивающаяся',
      high: 'Высокая',
    })
  })

  it('среднее — по ближайшему уровню (границы 1,5 и 3,5)', () => {
    expect(maturityZoneOf(1.49)).toBe('low')
    expect(maturityZoneOf(1.5)).toBe('mid')
    expect(maturityZoneOf(2.7)).toBe('mid')
    expect(maturityZoneOf(3.49)).toBe('mid')
    expect(maturityZoneOf(3.5)).toBe('high')
  })

  it.each([
    [1, 'low'],
    [3, 'mid'],
    [5, 'high'],
  ])('чип уровня %i — цвет зоны %s', (level, zone) => {
    renderChip(<MaturityChip level={level} name="Уровень" />)
    const chip = chipOf(`${level} · Уровень`)
    expect(chip).toHaveAttribute('data-maturity-zone', zone)
    // Цвет зоны — тон общего чипа с правилом на токенах --maturity-*
    expect(chip.className).toMatch(new RegExp(`_maturity_${zone}_`))
    expect(CHIP_CSS).toMatch(
      new RegExp(
        `\\.maturity_${zone} \\{\\s*background: var\\(--maturity-${zone}-100\\);\\s*border-color: var\\(--maturity-${zone}\\);`,
      ),
    )
  })

  it('«не оценено» — нейтральный чип без зоны', () => {
    const { container } = renderChip(<MaturityChip level={null} />)
    expect(screen.getByText('не оценено')).toBeInTheDocument()
    expect(container.querySelector('[data-maturity-zone]')).toBeNull()
  })

  it('чип зоны среднего: подпись зоны', () => {
    renderChip(<MaturityZoneChip value={2.7} />)
    expect(chipOf('Развивающаяся')).toHaveAttribute('data-maturity-zone', 'mid')
  })

  it('главная: «Средняя зрелость» с зоной', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) return json(testUser('admin'))
        if (url.endsWith('/home/summary')) return json(developerSummary())
        return problem(404, 'Не найдено')
      }),
    )
    renderApp('/developer')
    const tile = await screen.findByRole(
      'link',
      { name: /Средняя зрелость процессов: 2,7/ },
      { timeout: 4000 },
    )
    expect(tile.querySelector('[data-maturity-zone="mid"]')).toHaveTextContent('Развивающаяся')
  })

  it('карта процессов: SVG-чип зрелости в цвете зоны', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /processes/tree': () => json(withDetails(processTreeFixture())),
    })
    renderApp('/developer/processes')
    await screen.findByRole('table', { name: 'Перечень бизнес-процессов' })
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    await screen.findAllByRole('region', { name: /^Полоса/ })
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    const rect = (process: string, text: string) =>
      screen.getByRole('button', { name: process }).querySelector(`[data-chip="${text}"] rect`)
    expect(rect('Процесс 2.2.1 «Технический надзор»', 'Зрелость 3')).toHaveAttribute(
      'fill',
      'var(--maturity-mid-100)',
    )
    expect(rect('Процесс 2.2.1 «Технический надзор»', 'Зрелость 3')).toHaveAttribute(
      'stroke',
      'var(--maturity-mid)',
    )
    expect(rect('Процесс 2.1.1.1 «Экспертиза участка»', 'Зрелость 1')).toHaveAttribute(
      'fill',
      'var(--maturity-low-100)',
    )
  })
})
