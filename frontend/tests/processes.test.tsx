import { processPanelFixture } from './fixtures/riskLinking'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FlowsReport } from '../src/api/processModel'
import type {
  ProcessImport,
  ProcessImportResult,
  ProcessNode,
  ProcessReport,
} from '../src/api/processes'
import {
  buildMapLayout,
  countCards,
  MAP,
  type MapLayout,
  type RiskMark,
} from '../src/features/processes/layout'
import {
  codeHint,
  durationText,
  EMPTY_FILTERS,
  findMatches,
  flatten,
  levelOf,
  readDetails,
  toggleDetail,
  writeDetails,
  type MapDetails,
} from '../src/features/processes/model'
import type { MapFieldKey } from '../src/features/processes/mapFields'
import { planMapPages } from '../src/features/processes/pdf/pages'
import {
  conditionsReport,
  rolesReport,
  stagesReport,
  flowsReport,
  pointsReport,
  PEOPLE,
  positionsTreeFixture,
  processLinksFixture,
  processTreeFixture,
  syntheticProcessTree,
  withDetails,
} from './fixtures/processes'
import {
  contourOf,
  file,
  json,
  mockApi,
  problem,
  processCard,
  processCardName,
  processTab,
  renderApp,
  stubDownloads,
  testUser,
} from './helpers'

const exportPdf = vi.hoisted(() => vi.fn().mockResolvedValue({ filename: 'x.pdf', pages: 4 }))
vi.mock('../src/features/processes/pdf/exportMapPdf', () => ({ exportProcessMapPdf: exportPdf }))

afterEach(() => {
  vi.unstubAllGlobals()
  exportPdf.mockClear()
})

function handlers(role: 'admin' | 'viewer' = 'admin') {
  return {
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(processTreeFixture()),
  }
}

const row = (number: string) =>
  screen.getByRole('button', { name: new RegExp(`^(Развернуть|Свернуть) ${number}$`) })
const table = () => screen.findByRole('table', { name: 'Перечень бизнес-процессов' })
const rowOf = (text: string) =>
  within(screen.getByRole('table', { name: 'Перечень бизнес-процессов' }))
    .getAllByText(text)[0]
    .closest('tr') as HTMLElement
const found = () => screen.getByText(/^(Найдено процессов|Ничего не найдено)/)

const LIST_PREFS = 'GET /me/ui-preferences?prefix=table:'

/** Срок и триггер (спринт 33) — синтетика: у 2.2.1 — рабочие дни и триггер, у 2.2 — часы. */
function withTerms(tree: ProcessNode[]): ProcessNode[] {
  for (const p of flatten(tree)) {
    if (p.number === '2.2.1')
      Object.assign(p, {
        duration_value: 5,
        duration_unit: 'workdays',
        trigger: 'Поступление заявки на технический надзор',
      })
    if (p.number === '2.2') Object.assign(p, { duration_value: 2.5, duration_unit: 'hours' })
  }
  return tree
}

/** PUT настройки `table:<id>`: тела по порядку. */
function prefsPut(id: string, puts: unknown[]): Handlers {
  return {
    [`PUT /me/ui-preferences/table:${id}`]: (init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as unknown
      puts.push(body)
      return json({ key: `table:${id}`, value: body, updated_at: '2026-12-05T10:00:00Z' })
    },
  }
}

describe('«Карта процессов» · перечень', () => {
  it('дерево: типы — заголовки, уровень 1 — жирные; разворот показывает подпроцессы', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()

    expect(rowOf('Основные бизнес-процессы')).toHaveAttribute('data-level', '0')
    expect(rowOf('Девелопмент')).toHaveAttribute('data-level', '1')
    expect(screen.queryByText('Поиск земельных участков')).not.toBeInTheDocument()

    await userEvent.click(row('2.1'))
    expect(rowOf('Поиск земельных участков')).toHaveAttribute('data-level', '2')
    await userEvent.click(row('2.1.1'))
    expect(screen.getByText('Экспертиза участка')).toBeInTheDocument()

    await userEvent.click(row('2'))
    expect(screen.queryByText('Девелопмент')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(screen.getByText('Подбор персонала')).toBeInTheDocument()
  })

  it('фильтр «Требует уточнения» — по владельцу/менеджеру, оставляет процесс и путь к нему', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Требует уточнения (владелец / менеджер)' }),
    )
    // 3.1.1 с пометками у методолога и подразделения в фильтр не попадает
    expect(found()).toHaveTextContent('Найдено процессов: 1')
    expect(screen.queryByText('Подбор персонала')).not.toBeInTheDocument()
    expect(screen.getByText('Бюджетирование')).toBeInTheDocument()
    expect(screen.getByText('Стратегическое управление')).toBeInTheDocument()
    expect(screen.queryByText('Разработка стратегии')).not.toBeInTheDocument()
    expect(screen.queryByText('Девелопмент')).not.toBeInTheDocument()
  })

  it('фильтры по типу и бизнес-юниту', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()

    await userEvent.selectOptions(screen.getByLabelText('Бизнес-юнит'), 'Корпоративный центр')
    expect(screen.getByText('Подбор персонала')).toBeInTheDocument()
    expect(screen.queryByText('Девелопмент')).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Бизнес-юнит'), '')
    await userEvent.selectOptions(
      screen.getByLabelText('Тип', { selector: 'select' }),
      'Основные бизнес-процессы',
    )
    expect(screen.getByText('Технический надзор')).toBeInTheDocument()
    expect(screen.queryByText('Управление персоналом')).not.toBeInTheDocument()
  })

  it('поиск по коду карты, номеру и владельцу подсвечивает совпадения', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    const t = await table()
    const search = screen.getByLabelText('Поиск процесса')

    await userEvent.type(search, 'д.1.1')
    expect(found()).toHaveTextContent('Найдено процессов: 2')
    const marks = t.querySelectorAll('mark')
    expect([...marks].map((m) => m.textContent)).toEqual(['Д.1.1', 'Д.1.1'])

    await userEvent.clear(search)
    await userEvent.type(search, '2.2.1')
    expect(within(rowOf('Технический надзор')).getByText('2.2.1').tagName).toBe('MARK')

    await userEvent.clear(search)
    await userEvent.type(search, 'директор по персоналу')
    expect(screen.getByText('Директор по персоналу').tagName).toBe('MARK')
  })

  it('пометки [уточнить], [разрыв…], [расхождение…] выделены', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))

    for (const flag of [
      '[уточнить]',
      '[разрыв: процесс без владельца]',
      '[расхождение с картой вер. 1.0]',
    ]) {
      expect(screen.getByText(flag)).toHaveAttribute('data-flag')
    }
    expect(screen.getByText('Финансовый директор', { exact: false })).toBeInTheDocument()
    expect(within(rowOf('Бюджетирование')).getByText('требует уточнения')).toBeInTheDocument()
    // маркер — только по needs_clarification, пометки у методолога его не ставят
    expect(
      within(rowOf('Подбор персонала')).queryByText('требует уточнения'),
    ).not.toBeInTheDocument()
  })
})

describe('«Карта процессов» · срок и триггер в перечне', () => {
  it('срок: число и единица, по умолчанию — дни; не задан — null', () => {
    expect(durationText({ duration_value: 5, duration_unit: 'workdays' })).toBe('5 раб. дн.')
    expect(durationText({ duration_value: 2.5, duration_unit: 'hours' })).toBe('2,5 ч')
    expect(durationText({ duration_value: 10 })).toBe('10 дн.')
    expect(durationText({ duration_value: 0, duration_unit: 'days' })).toBe('0 дн.')
    expect(durationText({ duration_value: null, duration_unit: 'days' })).toBeNull()
    expect(durationText({})).toBeNull()
  })

  it('«Срок» и «Триггер» скрыты по умолчанию; включаются в «Столбцах» и сохраняются', async () => {
    const puts: unknown[] = []
    mockApi({
      ...handlers(),
      'GET /processes/tree': () => json(withTerms(processTreeFixture())),
      [LIST_PREFS]: () => json([]),
      ...prefsPut('processes.list', puts),
    })
    renderApp('/developer/processes')
    const t = await table()
    const headers = () =>
      within(t)
        .getAllByRole('columnheader')
        .map((th) => th.textContent)
    // 13 столбцов и «Входы» / «Выходы» (спринт 50)
    expect(headers()).toHaveLength(15)
    expect(headers()).not.toContain('Срок')
    expect(headers()).not.toContain('Триггер')

    await userEvent.click(screen.getByRole('button', { name: /^Столбцы/ }))
    const panel = screen.getByRole('dialog', { name: 'Столбцы' })
    expect(within(panel).getByRole('status')).toHaveTextContent('Скрыто: 2')
    expect(within(panel).getByRole('checkbox', { name: 'Срок' })).not.toBeChecked()
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Срок' }))
    expect(headers()).toContain('Срок')
    // у скрытого по умолчанию столбца ключ в hidden — «показан»
    await waitFor(() => expect(puts).toEqual([{ hidden: ['duration'], widths: {} }]))

    await userEvent.click(within(panel).getByRole('button', { name: 'Показать все' }))
    expect(headers().slice(-2)).toEqual(['Срок', 'Триггер'])
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({ hidden: ['duration', 'trigger'], widths: {} }),
    )
    await userEvent.keyboard('{Escape}')

    await userEvent.click(row('2.2'))
    const tn = rowOf('Технический надзор')
    expect(within(tn).getByText('5 раб. дн.')).toBeInTheDocument()
    expect(within(tn).getByText('Поступление заявки на технический надзор')).toBeInTheDocument()
    expect(within(rowOf('Строительство')).getByText('2,5 ч')).toBeInTheDocument()
  })

  it('сохранённая настройка: скрытый владелец и показанный триггер', async () => {
    mockApi({
      ...handlers(),
      [LIST_PREFS]: () =>
        json([
          {
            key: 'table:processes.list',
            value: { hidden: ['owner', 'trigger'], widths: {} },
            updated_at: '2026-12-05T10:00:00Z',
          },
        ]),
    })
    renderApp('/developer/processes')
    const t = await table()
    await waitFor(() =>
      expect(within(t).queryByRole('columnheader', { name: 'Владелец' })).toBeNull(),
    )
    expect(within(t).getByRole('columnheader', { name: 'Триггер' })).toBeInTheDocument()
    expect(within(t).queryByRole('columnheader', { name: 'Срок' })).toBeNull()
  })
})

describe('уровни процессов по контракту сервера (depth — число сегментов номера)', () => {
  it('корни — типы (уровень 0); «Не оценено» без типов; отступы карты — по уровню', () => {
    const tree = processTreeFixture()
    const byNumber = new Map(flatten(tree).map((p) => [p.number, p]))
    const chain = ['2', '2.1', '2.1.1', '2.1.1.1'].map((n) => byNumber.get(n) as ProcessNode)
    // как отдаёт сервер (process_import: depth = count('.') + 1): корень «2» — 1
    expect(chain.map((p) => p.depth)).toEqual([1, 2, 3, 4])
    expect(chain.map(levelOf)).toEqual([0, 1, 2, 3])

    // типы — заголовки, а не процессы: в «Не оценено» и «ИТ не оценено» не попадают
    for (const key of ['onlyUnassessed', 'onlyItUnassessed'] as const) {
      const found = findMatches(tree, { ...EMPTY_FILTERS, [key]: true })
      expect(found.size).toBe(flatten(tree).length - 3)
      expect(['1', '2', '3'].some((n) => found.has(n))).toBe(false)
    }

    // карта: подпроцессы уровня 2 — без отступа, уровня 3 — на один шаг
    const dev = buildMapLayout(tree).bands[1].columns[0]
    expect(dev.process.number).toBe('2.1')
    expect(dev.cards.map((c) => [c.process.number, c.x - dev.x])).toEqual([
      ['2.1.1', 0],
      ['2.1.1.1', MAP.indent],
    ])
  })
})

describe('«Карта процессов» · карта', () => {
  it('три полосы по типам, колонки уровня 1, клик по карточке открывает карточку процесса', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))

    const bands = screen.getAllByRole('region', { name: /^Полоса/ })
    expect(bands.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Полоса «Процессы управления и развития»',
      'Полоса «Основные бизнес-процессы»',
      'Полоса «Обеспечивающие бизнес-процессы»',
    ])
    const core = bands[1]
    expect(
      within(core).getByRole('button', { name: 'Процесс 2.1 «Девелопмент»' }),
    ).toBeInTheDocument()
    expect(
      within(core).getByRole('button', { name: 'Процесс 2.2 «Строительство»' }),
    ).toBeInTheDocument()
    expect(within(core).getByText('Д.2–Д.6')).toBeInTheDocument()
    const dev = within(core).getByRole('button', { name: 'Процесс 2.1 «Девелопмент»' })
    expect(within(dev).getByText(/^Владелец: Директор по/)).toBeInTheDocument()
    // маркер «требует уточнения»
    const budget = screen.getByRole('button', { name: 'Процесс 1.1.2 «Бюджетирование»' })
    expect(budget.querySelector('[data-flag]')).not.toBeNull()

    // d3-zoom в jsdom не обрабатывает mousedown от user-event (нет event.view) — щелчок без него
    fireEvent.click(screen.getByRole('button', { name: 'Процесс 2.1.1.1 «Экспертиза участка»' }))
    const panel = screen.getByRole('dialog', { name: processCardName('Экспертиза участка') })
    expect(within(panel).getByText('Д.1.1.1')).toBeInTheDocument()
    expect(within(panel).getByText('[разрыв: процесс без владельца]')).toHaveAttribute('data-flag')
    expect(within(panel).getByText('Пометки «уточнить»: Примечание')).toBeInTheDocument()
    expect(within(panel).queryByText('Требует уточнения')).not.toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть карточку процесса' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // пометки только у методолога и подразделения: строка есть, флага и маркера нет
    const hiring = screen.getByRole('button', { name: 'Процесс 3.1.1 «Подбор персонала»' })
    expect(hiring.querySelector('[data-flag]')).toBeNull()
    fireEvent.click(hiring)
    const hiringPanel = screen.getByRole('dialog', { name: processCardName('Подбор персонала') })
    expect(
      within(hiringPanel).getByText('Пометки «уточнить»: Методолог, Подразделение'),
    ).toBeInTheDocument()
    expect(within(hiringPanel).queryByText('Требует уточнения')).not.toBeInTheDocument()
    await userEvent.click(
      within(hiringPanel).getByRole('button', { name: 'Закрыть карточку процесса' }),
    )

    // с клавиатуры: Enter на карточке
    screen.getByRole('button', { name: 'Процесс 3.1 «Управление персоналом»' }).focus()
    await userEvent.keyboard('{Enter}')
    expect(
      within(await processCard('Управление персоналом')).getByText('Корпоративный центр'),
    ).toBeInTheDocument()
  })

  it('поиск подсвечивает карточки, остальные приглушены', async () => {
    mockApi(handlers())
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    await userEvent.type(screen.getByLabelText('Поиск процесса'), 'Д.9*')

    expect(
      screen.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' }),
    ).toHaveAttribute('opacity', '1')
    expect(screen.getByRole('button', { name: 'Процесс 2.1 «Девелопмент»' })).toHaveAttribute(
      'opacity',
      '0.35',
    )
  })

  it('«Выгрузить PDF» передаёт дерево и формат', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    await userEvent.selectOptions(screen.getByLabelText('Формат'), 'a2')
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))

    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [tree, paper] = exportPdf.mock.calls[0]
    expect(tree).toHaveLength(3)
    expect(paper).toBe('a2')
  })
})

/** Карточки и заголовки колонок не пересекаются и не вылезают за полосу; полосы — друг за друга. */
function expectNoOverlap(layout: MapLayout) {
  for (const [k, band] of layout.bands.entries()) {
    const boxes = band.columns.flatMap((c) => [c, ...c.cards])
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false)
    for (const box of boxes) {
      expect(box.y + box.h).toBeLessThanOrEqual(band.y + band.h)
      expect(box.x + box.w).toBeLessThanOrEqual(band.x + band.w)
    }
    const next = layout.bands[k + 1]
    if (next) expect(band.y + band.h).toBeLessThanOrEqual(next.y)
  }
  // строки подробностей помещаются в свою карточку
  for (const band of layout.bands)
    for (const col of band.columns)
      for (const box of [col, ...col.cards])
        for (const row of box.details ?? []) expect(row.y).toBeLessThan(box.h)
}

const RISKS: ReadonlyMap<string, RiskMark> = new Map(
  ['1.1', '2.3', '2.3.1', '3.2.4'].map((n) => [
    n,
    { total: 4, zones: { green: 1, yellow: 1, orange: 1, red: 1 } },
  ]),
)

describe('раскладка и PDF карты', () => {
  it('полоса на тип, колонка на процесс уровня 1, карточки не пересекаются', () => {
    const tree = syntheticProcessTree()
    expect(flatten(tree)).toHaveLength(270)
    const started = performance.now()
    const layout = buildMapLayout(tree)
    expect(performance.now() - started).toBeLessThan(500)
    expect(layout.bands).toHaveLength(3)
    expect(layout.bands.map((b) => b.columns.length)).toEqual([5, 12, 7])
    expect(countCards(layout)).toBe(270 - 3)
    expectNoOverlap(layout)
  })

  it('подробный режим: всё раскрыто и частично — высоты пересчитаны, без перекрытий', () => {
    const tree = withDetails(syntheticProcessTree())
    const compact = buildMapLayout(tree)
    const started = performance.now()
    const all = buildMapLayout(tree, { details: { all: true, except: new Set() }, risks: RISKS })
    expect(performance.now() - started).toBeLessThan(500)
    expect(countCards(all)).toBe(270 - 3)
    expect(all.height).toBeGreaterThan(compact.height * 1.5)
    expectNoOverlap(all)
    const cards = all.bands.flatMap((b) => b.columns.flatMap((c) => [c, ...c.cards]))
    expect(cards.every((c) => c.details !== null)).toBe(true)
    // ИТ-систем до 3 + «ещё K»
    const systems = cards
      .flatMap((c) => c.details ?? [])
      .filter((r) => r.kind === 'field' && r.label === 'ИТ-системы')
    expect(systems.some((r) => r.kind === 'field' && r.lines.at(-1) === 'ещё 2')).toBe(true)

    // частично: каждый третий процесс раскрыт вручную, часть — свёрнута в общем режиме
    const numbers = flatten(tree).map((p) => p.number)
    const some = new Set(numbers.filter((_, i) => i % 3 === 0))
    for (const details of [
      { all: false, except: some },
      { all: true, except: some },
    ]) {
      const layout = buildMapLayout(tree, { details, risks: RISKS })
      expectNoOverlap(layout)
      const open = layout.bands
        .flatMap((b) => b.columns.flatMap((c) => [c, ...c.cards]))
        .filter((c) => c.details !== null)
        .map((c) => c.process.number)
      expect(open.every((n) => some.has(n) !== details.all)).toBe(true)
    }
  })

  it('подробности: пустые поля не выводятся, риски — только при наличии', () => {
    const tree = processTreeFixture()
    const layout = buildMapLayout(tree, {
      details: { all: true, except: new Set() },
      risks: RISKS,
    })
    const col = layout.bands[0].columns[0]
    // 1.1: только владелец и менеджер (+ БЮ), без зрелости и ИТ; риски есть
    expect(col.details?.map((r) => (r.kind === 'field' ? r.label : r.kind))).toEqual([
      'Владелец',
      'Менеджер',
      'Бизнес-юнит',
      'risks',
    ])
    expect(col.cards[0].details?.some((r) => r.kind === 'risks')).toBe(false)
  })

  it('адрес: details=all / open — только номера процессов, общий режим сбрасывает ручные', () => {
    const read = (q: string) => readDetails(new URLSearchParams(q))
    expect(read('open=1.1,2.3,abc,<x>')).toEqual({ all: false, except: new Set(['1.1', '2.3']) })
    expect(read('details=all&closed=2.1')).toEqual({ all: true, except: new Set(['2.1']) })
    const d: MapDetails = toggleDetail({ all: false, except: new Set(['1.1']) }, '2.3')
    const url = writeDetails(new URLSearchParams('process=2.3'), d)
    expect(url.get('process')).toBe('2.3')
    expect(url.get('open')).toBe('1.1,2.3')
    expect(url.has('details')).toBe(false)
    const all = writeDetails(url, { all: true, except: new Set() })
    expect(all.toString()).toBe('process=2.3&details=all')
  })

  it('PDF: обзорная страница + страница на полосу, масштаб не больше 100 %', () => {
    const pages = planMapPages(syntheticProcessTree(), 'a3')
    expect(pages.map((p) => p.caption)).toEqual([
      'Обзор: все типы процессов',
      'Процессы управления и развития',
      'Основные бизнес-процессы',
      'Обеспечивающие бизнес-процессы',
    ])
    expect(pages.every((p) => p.scale > 0 && p.scale <= 1)).toBe(true)
  })

  it('«Поля на карте»: скрытые поля не выводятся — на экране и в PDF, владелец и в компакте', () => {
    const tree = withTerms(withDetails(processTreeFixture()))
    const all: MapDetails = { all: true, except: new Set() }
    const rowsOf = (layout: MapLayout, number: string) =>
      layout.bands
        .flatMap((b) => b.columns.flatMap((c) => [c, ...c.cards]))
        .find((c) => c.process.number === number)
        ?.details?.map((r) => (r.kind === 'field' ? r.label : r.kind))

    // по умолчанию — все поля; срок и триггер — когда заданы
    const full = buildMapLayout(tree, { details: all, risks: RISKS })
    expect(rowsOf(full, '2.2.1')).toEqual([
      'chips',
      'Владелец',
      'Менеджер',
      'Методолог',
      'Подразделение',
      'Бизнес-юнит',
      'ИТ-системы',
      'Срок',
      'Триггер',
    ])
    expect(rowsOf(full, '1.1')?.at(-1)).toBe('risks')

    const fields = new Set<MapFieldKey>(['it', 'owner', 'trigger'])
    const some = buildMapLayout(tree, { details: all, risks: RISKS, fields })
    expect(rowsOf(some, '2.2.1')).toEqual(['chips', 'Владелец', 'Триггер'])
    const chipRow = some.bands[1].columns[1].cards[0].details?.[0]
    expect(chipRow).toMatchObject({ kind: 'chips', maturity: null, it: 5 })
    // риски скрыты — полосы нет
    expect(rowsOf(some, '1.1')).toEqual(['chips', 'Владелец', 'Триггер'])
    expect(some.height).toBeLessThan(full.height)
    expectNoOverlap(some)

    // компактный вид: без «Владельца» заголовок колонки без строки владельца и ниже
    const compact = buildMapLayout(tree).bands[0].columns[0]
    const noOwner = buildMapLayout(tree, { fields: new Set(['manager']) }).bands[0].columns[0]
    expect(compact.ownerLines.length).toBeGreaterThan(0)
    expect(noOwner.ownerLines).toEqual([])
    expect(noOwner.h).toBeLessThan(compact.h)

    // PDF — те же поля: обзор и страница полосы
    const pages = planMapPages(tree, 'a3', { details: all, risks: RISKS, fields })
    expect(rowsOf(pages[0].layout, '2.2.1')).toEqual(['chips', 'Владелец', 'Триггер'])
    expect(rowsOf(pages[2].layout, '2.2.1')).toEqual(['chips', 'Владелец', 'Триггер'])
  })
})

const tn = () => screen.getByRole('button', { name: 'Процесс 2.2.1 «Технический надзор»' })
const expertise = () => screen.getByRole('button', { name: 'Процесс 2.1.1.1 «Экспертиза участка»' })
const hr = () => screen.getByRole('button', { name: 'Процесс 3.1 «Управление персоналом»' })
const chips = (el: Element) => [...el.querySelectorAll('[data-chip]')].map((c) => c.textContent)
/** Текст поля карточки (строки переноса через пробел); null — поля нет. */
const fieldOf = (el: Element, label: string) => {
  const g = el.querySelector(`[data-field="${label}"]`)
  return g ? [...g.querySelectorAll('text')].map((t) => t.textContent).join(' ') : null
}
const toggleOf = (number: string) =>
  screen.getByRole('button', { name: new RegExp(`^(Показать|Скрыть) подробности ${number}$`) })
const riskCalls = (fetchMock: ReturnType<typeof mockApi>, part = '/risk/') =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes(part))

function detailHandlers(user = testUser('admin')) {
  return {
    'GET /auth/me': () => json(user),
    'GET /processes/tree': () => json(withDetails(processTreeFixture())),
    'GET /processes/2.2.1/positions': () => json([]),
    'GET /processes/2.1.1.1/positions': () => json([]),
    'GET /processes/3.1.1/positions': () => json([]),
    // форма правки: входы процесса для выбора «Запуск процесса» (спринт 35)
    'GET /process-model': () => json({ flows: [] }),
    // риски процессов (модуль рисков в обоих контурах, ADR-39): книга не загружена
    'GET /risk/processes': () => json([]),
  }
}

async function openMap(path = '/developer/processes') {
  renderApp(path)
  if (!path.includes('?')) {
    await table()
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
  }
  await screen.findAllByRole('region', { name: /^Полоса/ })
}

describe('«Карта процессов» · подробный режим', () => {
  it('«Развернуть всё» показывает зрелость, ИТ, владельца, менеджера, методолога, ИТ-системы', async () => {
    const fetchMock = mockApi(detailHandlers())
    await openMap()
    expect(chips(tn())).toEqual([])
    expect(fieldOf(tn(), 'Менеджер')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(chips(tn())).toEqual(['Зрелость 3', 'ИТ 5'])
    expect(fieldOf(tn(), 'Владелец')).toBe('Владелец: Директор по направлению')
    expect(fieldOf(tn(), 'Менеджер')).toMatch(/^Менеджер: Руководитель\s+направления$/)
    expect(fieldOf(tn(), 'Методолог')).toMatch(/^Методолог: /)
    expect(fieldOf(tn(), 'Подразделение')).toMatch(/^Подразделение: Департамент/)
    expect(fieldOf(tn(), 'ИТ-системы')).toMatch(/^ИТ-системы: Учётная система 1,/)
    // заголовок колонки: 5 систем — первые 3 и «ещё 2»
    expect(fieldOf(hr(), 'ИТ-системы')).toMatch(/ещё 2$/)
    // ИТ — в цвете зоны методологии
    expect(tn().querySelector('[data-chip="ИТ 5"] rect')).toHaveAttribute(
      'fill',
      'var(--zone-high-100)',
    )
    // контур Застройщика: модуль рисков есть (ADR-39), книга не загружена — полосы нет;
    // риски процессов — одним запросом своего контура
    expect(tn().querySelector('[data-risks]')).toBeNull()
    const calls = riskCalls(fetchMock, '/risk/processes')
    expect(calls).toHaveLength(1)
    expect(contourOf(calls[0][1])).toBe('developer')
    expect(toggleOf('2.2.1')).toHaveAttribute('aria-expanded', 'true')
  })

  it('разворот одного процесса — мышью и с клавиатуры (карточка и колонка)', async () => {
    mockApi(detailHandlers())
    await openMap()
    fireEvent.click(toggleOf('2.2.1'))
    expect(chips(tn())).toEqual(['Зрелость 3', 'ИТ 5'])
    // высота — и атрибутом (запасной вариант WebKit), и CSS-свойством (переход)
    const rect = tn().querySelector('rect') as SVGRectElement
    expect(Number(rect.getAttribute('height'))).toBeGreaterThan(60)
    expect(rect.style.height).toBe(`${rect.getAttribute('height')}px`)
    expect(toggleOf('2.2.1')).toHaveAccessibleName('Скрыть подробности 2.2.1')
    expect(chips(expertise())).toEqual([])
    // карточка процесса не открывается от переключателя
    expect(screen.queryByRole('dialog')).toBeNull()

    toggleOf('3.1').focus()
    await userEvent.keyboard('{Enter}')
    expect(fieldOf(hr(), 'Менеджер')).not.toBeNull()
    expect(toggleOf('3.1')).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard(' ')
    expect(fieldOf(hr(), 'Менеджер')).toBeNull()
  })

  it('индивидуальное состояние приоритетнее общего; общий сбрасывает индивидуальные', async () => {
    mockApi(detailHandlers())
    await openMap()
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    fireEvent.click(toggleOf('2.2.1'))
    expect(chips(tn())).toEqual([])
    expect(chips(expertise())).toEqual(['Зрелость 1', 'ИТ 3'])

    await userEvent.click(screen.getByRole('button', { name: 'Свернуть всё' }))
    expect(chips(expertise())).toEqual([])
    fireEvent.click(toggleOf('2.1.1.1'))
    expect(chips(expertise())).toEqual(['Зрелость 1', 'ИТ 3'])

    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(chips(tn())).toEqual(['Зрелость 3', 'ИТ 5'])
    expect(chips(expertise())).toEqual(['Зрелость 1', 'ИТ 3'])
  })

  it('адрес ?open= и ?details=all&closed= открывает карту в режиме; выбор процесса его сохраняет', async () => {
    mockApi(detailHandlers())
    await openMap('/developer/processes?open=2.2.1')
    expect(chips(tn())).toEqual(['Зрелость 3', 'ИТ 5'])
    expect(chips(expertise())).toEqual([])
  })

  it('?details=all&closed=2.2.1&process=… — карточка и режим; щелчок по карточке режим не сбрасывает', async () => {
    mockApi(detailHandlers())
    await openMap('/developer/processes?details=all&closed=2.2.1&process=2.1.1.1')
    expect(
      screen.getByRole('dialog', { name: processCardName('Экспертиза участка') }),
    ).toBeInTheDocument()
    expect(chips(tn())).toEqual([])
    expect(chips(expertise())).toEqual(['Зрелость 1', 'ИТ 3'])

    fireEvent.click(screen.getByRole('button', { name: 'Процесс 3.1.1 «Подбор персонала»' }))
    const panel = await processCard('Подбор персонала')
    expect(
      within(panel).getByRole('heading', { name: processCardName('Подбор персонала') }),
    ).toBeInTheDocument()
    expect(chips(tn())).toEqual([])
    expect(chips(expertise())).toEqual(['Зрелость 1', 'ИТ 3'])
  })

  const profile = (number: string, zones: RiskMark['zones'], total: number) => ({
    number,
    name: null,
    parent_number: null,
    depth: number.split('.').length,
    in_list: true,
    status: 'linked',
    direct_risks: total,
    total,
    zones: { ...zones, none: 0 },
    avg_score: null,
    max_score: null,
    vacant_owners: 0,
  })

  it('риски процесса на карте: полоса по зонам и число', async () => {
    const fetchMock = mockApi({
      ...detailHandlers(testUser('admin', ['developer', 'mc'])),
      'GET /risk/processes': () =>
        json([profile('2.2.1', { green: 1, yellow: 0, orange: 1, red: 2 }, 4)]),
    })
    await openMap('/mc/processes')
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    await waitFor(() => expect(tn().querySelector('[data-risks="4"]')).not.toBeNull())
    // один запрос на всю карту (уведомления шапки — не в счёт)
    expect(riskCalls(fetchMock, '/risk/processes').map(([url]) => String(url))).toEqual([
      '/api/v1/risk/processes',
    ])
    const bar = [...tn().querySelectorAll('[data-zone]')]
    expect(bar.map((r) => r.getAttribute('data-zone'))).toEqual(['green', 'orange', 'red'])
    expect(bar.map((r) => Number(r.getAttribute('width')))).toEqual([51, 51, 102])
    expect(bar[2]).toHaveAttribute('fill', 'var(--risk-red)')
    expect(within(tn()).getByText('Риски:')).toBeInTheDocument()
    // нет рисков — ничего не рисуется
    expect(expertise().querySelector('[data-risks]')).toBeNull()
  })

  it('гость в УК видит риски процессов на карте (ADR-22)', async () => {
    const fetchMock = mockApi({
      ...detailHandlers(testUser({ mc: 'viewer' })),
      'GET /risk/processes': () =>
        json([profile('2.2.1', { green: 1, yellow: 0, orange: 1, red: 2 }, 4)]),
    })
    await openMap('/mc/processes')
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    await waitFor(() => expect(tn().querySelector('[data-risks="4"]')).not.toBeNull())
    expect(riskCalls(fetchMock, '/risk/processes')).toHaveLength(1)
  })

  it('«Выгрузить PDF» — в текущем режиме: общий режим и ручные исключения', async () => {
    mockApi(detailHandlers())
    await openMap()
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    fireEvent.click(toggleOf('2.2.1'))
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [, paper, mode] = exportPdf.mock.calls[0]
    expect(paper).toBe('a3')
    expect(mode.details).toEqual({ all: true, except: new Set(['2.2.1']) })
    expect(mode.risks).toBeInstanceOf(Map)
  })

  it('«Поля на карте»: выбор скрывает строки карточек, сохраняется у пользователя и уходит в PDF', async () => {
    const puts: unknown[] = []
    mockApi({
      ...detailHandlers(),
      'GET /processes/tree': () => json(withTerms(withDetails(processTreeFixture()))),
      [LIST_PREFS]: () => json([]),
      ...prefsPut('processes.map', puts),
    })
    await openMap()
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(chips(tn())).toEqual(['Зрелость 3', 'ИТ 5'])
    expect(fieldOf(tn(), 'Срок')).toBe('Срок: 5 раб. дн.')
    expect(fieldOf(tn(), 'Триггер')).toMatch(/^Триггер: Поступление заявки на/)

    await userEvent.click(screen.getByRole('button', { name: /^Поля на карте/ }))
    const panel = screen.getByRole('dialog', { name: 'Поля на карте' })
    // модуль рисков и в контуре Застройщика (ADR-39); по умолчанию видны все, обязательных нет
    expect(
      within(panel)
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual([
      'Зрелость',
      'ИТ-зрелость',
      'Владелец',
      'Менеджер',
      'Методолог',
      'Подразделение',
      'Бизнес-юнит',
      'ИТ-системы',
      'Срок',
      'Триггер',
      'Риски',
    ])
    expect(within(panel).getByRole('status')).toHaveTextContent('Все видны')
    expect(within(panel).getByRole('list', { name: 'Поля на карте' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Закрыть «Поля на карте»' })).toBeVisible()
    for (const name of ['Зрелость', 'Менеджер', 'Триггер'])
      await userEvent.click(within(panel).getByRole('checkbox', { name }))
    expect(chips(tn())).toEqual(['ИТ 5'])
    expect(fieldOf(tn(), 'Менеджер')).toBeNull()
    expect(fieldOf(tn(), 'Триггер')).toBeNull()
    expect(fieldOf(tn(), 'Владелец')).toBe('Владелец: Директор по направлению')
    expect(fieldOf(tn(), 'Срок')).toBe('Срок: 5 раб. дн.')
    expect(screen.getByRole('button', { name: /^Поля на карте/ })).toHaveTextContent('Скрыто: 3')
    // в настройке — только ключи полей
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({ hidden: ['maturity', 'manager', 'trigger'], widths: {} }),
    )
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const [, , mode] = exportPdf.mock.calls[0]
    expect([...mode.fields]).toEqual([
      'it',
      'owner',
      'methodologist',
      'responsible_unit',
      'business_unit',
      'it_systems',
      'duration',
      'risks',
    ])
  })

  it('«Поля на карте» из учётной записи: без владельца — и в компакте; «Риски» скрыты', async () => {
    mockApi({
      ...detailHandlers(testUser('admin', ['developer', 'mc'])),
      'GET /risk/processes': () =>
        json([profile('2.2.1', { green: 1, yellow: 0, orange: 1, red: 2 }, 4)]),
      [LIST_PREFS]: () =>
        json([
          {
            key: 'table:processes.map',
            value: { hidden: ['owner', 'risks'], widths: {} },
            updated_at: '2026-12-05T10:00:00Z',
          },
        ]),
      ...prefsPut('processes.map', []),
    })
    await openMap('/mc/processes')
    await waitFor(() => expect(within(hr()).queryByText(/^Владелец:/)).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(fieldOf(tn(), 'Владелец')).toBeNull()
    expect(fieldOf(tn(), 'Менеджер')).not.toBeNull()
    expect(tn().querySelector('[data-risks]')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /^Поля на карте/ }))
    const panel = screen.getByRole('dialog', { name: 'Поля на карте' })
    expect(within(panel).getByRole('checkbox', { name: 'Риски' })).not.toBeChecked()
    expect(within(panel).getByRole('checkbox', { name: 'Владелец' })).not.toBeChecked()
    await userEvent.click(within(panel).getByRole('button', { name: 'Показать все' }))
    await waitFor(() => expect(tn().querySelector('[data-risks="4"]')).not.toBeNull())
    expect(fieldOf(tn(), 'Владелец')).toBe('Владелец: Директор по направлению')
  })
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

describe('карточка процесса: окно на телефоне и на широком экране', () => {
  it('< 480 — полноэкранное окно: фокус в окне, Tab по кругу, Esc закрывает', async () => {
    viewport(375)
    mockApi(detailHandlers())
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    expect(card).toHaveAttribute('aria-modal', 'true')
    // нижнего листа больше нет — одно модальное окно (на телефоне — во весь экран, CSS)
    expect(document.querySelector('[data-sheet]')).toBeNull()
    await waitFor(() => expect(card).toHaveFocus())
    // прокрутка страницы под окном заблокирована
    expect(document.body.style.overflow).toBe('hidden')
    await userEvent.tab({ shift: true })
    const inside = () => card.contains(document.activeElement)
    expect(inside()).toBe(true)
    expect(document.activeElement).toBe(
      within(card).getByRole('button', { name: 'Закрыть карточку процесса' }),
    )
    await userEvent.tab()
    expect(inside()).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it('фокус возвращается на карточку карты после закрытия окна', async () => {
    viewport(375)
    mockApi(detailHandlers())
    await openMap('/developer/processes?open=2.2.1')
    tn().focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(
        screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
      ).toHaveFocus(),
    )
    await userEvent.keyboard('{Escape}')
    expect(tn()).toHaveFocus()
  })

  it('≥ 768 — то же модальное окно', async () => {
    viewport(1024)
    mockApi(detailHandlers())
    renderApp('/developer/processes?process=2.2.1')
    expect(await processCard('Технический надзор')).toHaveAttribute('aria-modal', 'true')
  })
})

const EDITS = [
  {
    field: 'owner',
    version: 2,
    old_value: 'Главный инженер',
    new_value: 'Инспектор',
    old_key: 'tn-chief',
    new_key: 'tn-inspector',
    via_person: null,
    author: 'hr',
    created_at: '2026-10-23T10:15:00+03:00',
  },
  {
    field: 'owner',
    version: 1,
    old_value: null,
    new_value: 'Главный инженер',
    old_key: null,
    new_key: 'tn-chief',
    via_person: 'Синт-Петрова А.С.',
    author: 'hr',
    created_at: '2026-10-22T09:00:00+03:00',
  },
]
const peopleKey = (q: string) => `GET /orgchart/people?q=${encodeURIComponent(q)}&limit=20`
const LINKS = '/processes/2.2.1/links'

type Handlers = Parameters<typeof mockApi>[0]

function cardHandlers(
  role: 'admin' | 'viewer' = 'admin',
  onPatch?: (body: unknown) => void,
  extra: Handlers = {},
): Handlers {
  return {
    ...detailHandlers(testUser(role)),
    'GET /processes/2.2.1/history': () => json(EDITS),
    'GET /processes/2.2.1/maturity/history': () => json([]),
    'GET /maturity/levels': () => json([]),
    'GET /orgchart/positions-tree': () => json(positionsTreeFixture()),
    [peopleKey('Синт')]: () => json([PEOPLE[0]]),
    [peopleKey('Синт-О')]: () => json([PEOPLE[1]]),
    [peopleKey('Внешний')]: () => json([]),
    [`GET ${LINKS}`]: () => json(processLinksFixture()),
    'PATCH /processes/2.2.1': (init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      onPatch?.(body)
      return json(flatten(withDetails(processTreeFixture())).find((p) => p.number === '2.2.1'))
    },
    ...extra,
  }
}

async function openEdit() {
  const card = await processCard('Технический надзор')
  await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
  return { card, form: within(card).getByRole('form', { name: 'Правка процесса' }) }
}

async function openPicker(form: HTMLElement, role: string) {
  await userEvent.click(within(form).getByRole('button', { name: `Выбрать из структуры: ${role}` }))
  return screen.findByRole('dialog', { name: `${role}: выбор должности` })
}

/** «Сохранить» основных полей — в подвале карточки в режиме правки (ADR-40). */
const saveButton = () => screen.getByRole('button', { name: 'Сохранить' })

const treeItems = (picker: HTMLElement) =>
  within(picker)
    .getAllByRole('treeitem')
    .map((i) => i.getAttribute('aria-label') ?? i.textContent)

describe('карточка процесса: вкладки и правка', () => {
  it('клик в перечне открывает окно; вкладки и история правок с «выбрано через»', async () => {
    mockApi(cardHandlers('admin'))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(row('2.2'))
    await userEvent.click(
      screen.getByRole('button', { name: 'Зрелость 2.2.1: открыть карточку процесса' }),
    )
    const card = await processCard('Технический надзор')
    expect(
      within(card)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual([
      'Основное',
      'Этапы и роли',
      'Входы и выходы',
      'Зрелость',
      'ИТ',
      'Документы',
      'Схема',
      'Риски',
      'История правок',
    ])
    // вкладка «Риски» — и в контуре Застройщика (ADR-39)
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    // индекс по карте — в шапке перед названием (спринт 51), номер — служебной строкой
    expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Д.9* Технический надзор',
    )
    expect(within(main).getByText('Номер процесса 2.2.1')).toBeInTheDocument()
    expect(
      within(main).getByRole('region', { name: 'По функциональной матрице' }),
    ).toBeInTheDocument()

    const maturity = await processTab(card, 'Зрелость')
    expect(within(maturity).getByRole('region', { name: 'Зрелость' })).toBeInTheDocument()
    expect(within(card).queryByRole('tabpanel', { name: 'Основное' })).toBeNull()

    const history = await processTab(card, 'История правок')
    const items = await within(history).findAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Владелец · версия 2')
    expect(items[0]).toHaveTextContent('hr · 23.10.2026 10:15')
    expect(items[0]).toHaveTextContent('было: Главный инженер')
    expect(items[0]).toHaveTextContent('стало: Инспектор')
    expect(items[0]).not.toHaveTextContent('выбрано через')
    expect(items[1]).toHaveTextContent('было: —')
    expect(items[1]).toHaveTextContent('выбрано через сотрудника Синт-Петрова А.С.')
  })

  it('название в перечне открывает карточку — мышью и с клавиатуры; поиск и пометка сохраняются', async () => {
    mockApi(cardHandlers('viewer'))
    renderApp('/developer/processes')
    await table()
    await userEvent.type(screen.getByLabelText('Поиск процесса'), 'надзор')
    const name = screen.getByRole('button', {
      name: 'Открыть карточку процесса 2.2.1 «Технический надзор»',
    })
    // подсветка поиска — внутри кнопки
    expect(within(name).getByText('надзор').tagName).toBe('MARK')
    await userEvent.click(name)
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    name.focus()
    await userEvent.keyboard('{Enter}')
    expect(await processCard('Технический надзор')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(name).toHaveFocus()

    // «требует уточнения» — рядом с названием, не внутри кнопки
    await userEvent.clear(screen.getByLabelText('Поиск процесса'))
    await userEvent.click(row('1.1'))
    const budget = screen.getByRole('button', {
      name: 'Открыть карточку процесса 1.1.2 «Бюджетирование»',
    })
    expect(within(budget).queryByText('требует уточнения')).toBeNull()
    expect(within(rowOf('Бюджетирование')).getByText('требует уточнения')).toBeInTheDocument()
  })

  it('просмотр: роль со ссылкой на должность — «выбрано через», вакансия, нет в оргструктуре', async () => {
    const tree = withDetails(processTreeFixture())
    const tn = flatten(tree).find((p) => p.number === '2.2.1')
    Object.assign(tn ?? {}, {
      owner: 'Главный инженер — Синт-Петрова А.С.',
      owner_key: 'tn-chief',
      manager: 'Инспектор — вакансия',
      manager_key: 'tn-inspector',
      methodologist: 'Методолог',
      methodologist_key: 'gone',
      roles_meta: [
        {
          role: 'owner',
          key: 'tn-chief',
          position: 'Главный инженер',
          in_orgchart: true,
          vacant: false,
          via_person: 'Синт-Петрова А.С.',
          via_at: '2026-10-23T10:15:00+03:00',
        },
        {
          role: 'manager',
          key: 'tn-inspector',
          position: 'Инспектор',
          in_orgchart: true,
          vacant: true,
        },
        { role: 'methodologist', key: 'gone', position: null, in_orgchart: false, vacant: false },
      ],
    })
    // «выбрано через» (ФИО) — только в ответе карточки GET /processes/{number}, в дереве пусто
    const detail = structuredClone(tn)
    Object.assign(tn?.roles_meta[0] ?? {}, { via_person: null, via_at: null })
    mockApi({
      ...cardHandlers('viewer'),
      'GET /processes/tree': () => json(tree),
      'GET /processes/2.2.1': () => json(detail),
    })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    const dd = (label: string) =>
      within(main).getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement
    await waitFor(() =>
      expect(dd('Владелец')).toHaveTextContent(
        'Главный инженер — Синт-Петрова А.С.выбрано через Синт-Петрова А.С., 23.10.2026',
      ),
    )
    expect(dd('Менеджер')).toHaveTextContent('Инспектор — вакансияВакансия')
    expect(dd('Методолог')).toHaveTextContent('МетодологНет в оргструктуре')
    expect(dd('Методолог')).not.toHaveTextContent('выбрано через')
    // роль со ссылкой на должность открывает окно должности (процессы и риски)
    await userEvent.click(
      within(dd('Владелец')).getByRole('button', { name: 'Главный инженер — Синт-Петрова А.С.' }),
    )
    expect(await screen.findByRole('dialog', { name: 'Главный инженер' })).toBeInTheDocument()
  })

  it('admin: выбор владельца из дерева — раскрытие, фильтр, PATCH с ключом должности', async () => {
    const sent: unknown[] = []
    const fetchMock = mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { card, form } = await openEdit()
    // правка — всей карточки (ADR-40): вкладки остаются, форма — на «Основном»
    expect(within(card).getByRole('tabpanel', { name: 'Основное' })).toContainElement(form)
    // свободного текста ролей нет: в группе роли — только выбор из структуры
    for (const label of ['Владелец', 'Менеджер', 'Методолог']) {
      const group = within(form).getByRole('group', { name: label })
      expect(within(group).queryByRole('textbox')).toBeNull()
      expect(within(group).queryByRole('combobox')).toBeNull()
    }
    const owner = within(form).getByRole('group', { name: 'Владелец' })
    expect(owner).toHaveTextContent('Директор по направлению')
    expect(owner).toHaveTextContent('Текст из файла — выберите должность из структуры')

    const picker = await openPicker(form, 'Владелец')
    const tree = await within(picker).findByRole('tree', { name: 'Оргструктура' })
    expect(treeItems(picker)).toEqual(['Технический надзор', 'Финансы'])
    expect(within(picker).getByRole('button', { name: 'Выбрать' })).toBeDisabled()
    await userEvent.click(within(tree).getByText('Технический надзор'))
    await userEvent.click(within(tree).getByText('Блок А'))
    expect(treeItems(picker)).toEqual([
      'Технический надзор',
      'Руководство департамента',
      'Блок А',
      'Руководитель направления — Синт-Орлов Б.В.',
      'Инспектор — вакансия',
      'Финансы',
    ])
    expect(within(picker).getByRole('treeitem', { name: 'Технический надзор' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    // фильтр по ФИО — на клиенте, найденное раскрыто
    const search = within(picker).getByLabelText('Поиск по должности или ФИО')
    await userEvent.type(search, 'лебедев')
    expect(treeItems(picker)).toEqual([
      'Финансы',
      'Руководство департамента',
      'Финансовый директор — Синт-Лебедев И.П.',
    ])
    await userEvent.clear(search)
    await userEvent.type(search, 'нет такой')
    expect(within(picker).getByText('Ничего не найдено')).toBeInTheDocument()
    await userEvent.clear(search)
    await userEvent.type(search, 'инспектор')
    const inspector = within(picker).getByRole('treeitem', { name: 'Инспектор — вакансия' })
    await userEvent.click(inspector)
    expect(inspector).toHaveAttribute('aria-selected', 'true')
    expect(
      within(picker)
        .getByText(/^Выбрано:/)
        .closest('[role=status]'),
    ).toHaveTextContent('Выбрано: Инспектор — вакансия')
    await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))
    expect(screen.queryByRole('dialog', { name: 'Владелец: выбор должности' })).toBeNull()
    expect(owner).toHaveTextContent('Инспектор — вакансия')
    expect(owner).not.toHaveTextContent('Текст из файла')

    const name = within(form).getByLabelText('Название')
    await userEvent.clear(name)
    await userEvent.type(name, 'Технический надзор и контроль')
    const calls = (part: string) =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith(part)).length
    const treeCalls = calls('/processes/tree')
    await userEvent.click(saveButton())
    await waitFor(() =>
      expect(sent).toEqual([{ name: 'Технический надзор и контроль', owner_key: 'tn-inspector' }]),
    )
    expect(await screen.findByText('Процесс сохранён')).toBeInTheDocument()
    await waitFor(() => expect(calls('/processes/tree')).toBeGreaterThan(treeCalls))
    // режим правки остаётся: новая исходная точка — ответ сервера, сохранять нечего
    await waitFor(() => expect(saveButton()).toBeDisabled())
    expect(within(card).getByRole('button', { name: 'Готово' })).toBeInTheDocument()
  })

  it('дерево с клавиатуры: стрелки раскрывают и ведут по строкам, Enter выбирает', async () => {
    const sent: unknown[] = []
    mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    const picker = await openPicker(form, 'Менеджер')
    await within(picker).findByRole('tree')
    const item = (name: string) => within(picker).getByRole('treeitem', { name })
    // из поиска стрелкой вниз — в дерево; в дереве одна строка в порядке Tab
    await userEvent.click(within(picker).getByLabelText('Поиск по должности или ФИО'))
    await userEvent.keyboard('{ArrowDown}')
    expect(item('Технический надзор')).toHaveFocus()
    expect(
      within(picker)
        .getAllByRole('treeitem')
        .filter((i) => i.tabIndex === 0),
    ).toHaveLength(1)
    await userEvent.keyboard('{ArrowDown}')
    expect(item('Финансы')).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}{ArrowRight}')
    expect(item('Технический надзор')).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{ArrowRight}')
    expect(item('Руководство департамента')).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(item('Блок А')).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{ArrowLeft}')
    expect(item('Блок А')).toHaveAttribute('aria-expanded', 'false')
    await userEvent.keyboard('{ArrowLeft}')
    expect(item('Технический надзор')).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}{ArrowRight}{ArrowDown}')
    expect(item('Главный инженер — Синт-Петрова А.С.')).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('dialog', { name: 'Менеджер: выбор должности' })).toBeNull()
    expect(within(form).getByRole('group', { name: 'Менеджер' })).toHaveTextContent(
      'Главный инженер — Синт-Петрова А.С.',
    )
    expect(sent).toEqual([]) // Enter в дереве форму не отправил
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toEqual([{ manager_key: 'tn-chief' }]))
  })

  it('дерево открывается на текущей должности роли: фокус и отметка', async () => {
    const tree = withDetails(processTreeFixture())
    const tn = flatten(tree).find((p) => p.number === '2.2.1')
    Object.assign(tn ?? {}, {
      manager: 'Инспектор — вакансия',
      manager_key: 'tn-inspector',
      roles_meta: [
        {
          role: 'manager',
          key: 'tn-inspector',
          keys: ['tn-inspector'],
          position: 'Инспектор',
          in_orgchart: true,
          vacant: true,
        },
      ],
    })
    mockApi(cardHandlers('admin', undefined, { 'GET /processes/tree': () => json(tree) }))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    const picker = await openPicker(form, 'Менеджер')
    await within(picker).findByRole('tree')
    const current = within(picker).getByRole('treeitem', { name: 'Инспектор — вакансия' })
    expect(current).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(within(picker).getByLabelText('Поиск по должности или ФИО'))
    await userEvent.keyboard('{ArrowDown}')
    expect(current).toHaveFocus()
  })

  it('поиск по сотруднику: в роль — его должность, в PATCH — via_person; ФИО не в адресе', async () => {
    const sent: unknown[] = []
    const fetchMock = mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    const picker = await openPicker(form, 'Методолог')
    await userEvent.click(within(picker).getByRole('tab', { name: 'Поиск по сотруднику' }))
    const panel = within(picker).getByRole('tabpanel', { name: 'Поиск по сотруднику' })
    const person = within(panel).getByRole('combobox', { name: 'Сотрудник' })
    expect(person).toHaveAttribute('aria-expanded', 'false')

    await userEvent.type(person, 'Внешний')
    const status = await within(panel).findByText('В оргструктуре не найдено')
    expect(person).toHaveAttribute('aria-describedby', status.id)

    await userEvent.clear(person)
    await userEvent.type(person, 'Синт')
    const list = await within(panel).findByRole('listbox', { name: 'Сотрудники' })
    expect(person).toHaveAttribute('aria-controls', list.id)
    await userEvent.keyboard('{ArrowDown}')
    const option = within(list).getByRole('option', {
      name: 'Синт-Петрова А.С., Главный инженер — Технический надзор',
    })
    expect(person).toHaveAttribute('aria-activedescendant', option.id)
    await userEvent.keyboard('{Enter}')
    expect(within(panel).queryByRole('listbox')).toBeNull()
    // окно выбора не закрылось: выбор подтверждается кнопкой
    expect(
      within(picker)
        .getByText(/^Выбрано:/)
        .closest('[role=status]'),
    ).toHaveTextContent(
      'Выбрано: Главный инженер — Синт-Петрова А.С. · через сотрудника Синт-Петрова А.С.',
    )
    // Esc закрывает подсказки, а не окно
    await userEvent.clear(person)
    await userEvent.type(person, 'Синт-О')
    await within(panel).findByRole('listbox')
    await userEvent.keyboard('{Escape}')
    expect(within(panel).queryByRole('listbox')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Методолог: выбор должности' })).toBeInTheDocument()

    await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))
    const methodologist = within(form).getByRole('group', { name: 'Методолог' })
    expect(methodologist).toHaveTextContent('Главный инженер — Синт-Петрова А.С.')
    expect(methodologist).toHaveTextContent('через сотрудника Синт-Петрова А.С.')
    await userEvent.click(saveButton())
    await waitFor(() =>
      expect(sent).toEqual([{ methodologist_key: 'tn-chief', via_person: { methodologist: 101 } }]),
    )
    // ФИО не попадают в адрес запроса правки и в localStorage
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(String(patch?.[0])).toBe('/api/v1/processes/2.2.1')
    expect(JSON.stringify({ ...localStorage })).not.toContain('Синт')
  })

  it('«Очистить роль» — роль пуста, в PATCH null; «Отмена» окна выбора ничего не меняет', async () => {
    const sent: unknown[] = []
    mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    let picker = await openPicker(form, 'Владелец')
    await within(picker).findByRole('tree')
    await userEvent.click(within(picker).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog', { name: 'Владелец: выбор должности' })).toBeNull()
    expect(saveButton()).toBeDisabled()

    picker = await openPicker(form, 'Владелец')
    await userEvent.click(within(picker).getByRole('button', { name: 'Очистить роль' }))
    const owner = within(form).getByRole('group', { name: 'Владелец' })
    expect(owner).toHaveTextContent('Не указан')
    // пустую роль очищать нечего
    picker = await openPicker(form, 'Владелец')
    expect(within(picker).queryByRole('button', { name: 'Очистить роль' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    // Esc закрыл только окно выбора
    expect(screen.queryByRole('dialog', { name: 'Владелец: выбор должности' })).toBeNull()
    expect(
      screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toEqual([{ owner_key: null }]))
  })

  it('несохранённые изменения: закрытие спрашивает подтверждение', async () => {
    const sent: unknown[] = []
    mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { card, form } = await openEdit()
    const name = within(form).getByLabelText('Название')
    await userEvent.type(name, ' и контроль')

    // Esc — подтверждение; «Продолжить правку» возвращает к форме с введённым
    await userEvent.keyboard('{Escape}')
    const confirm = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Продолжить правку' }))
    expect(screen.queryByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeNull()
    expect(name).toHaveValue('Технический надзор и контроль')

    // клик по фону — тоже подтверждение; Esc закрывает только его
    fireEvent.click(card.parentElement as HTMLElement)
    expect(await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeNull()
    expect(
      screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })).getByRole(
        'button',
        { name: 'Закрыть без сохранения' },
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([])
  })

  it('без изменений (в том числе после «Отмены») окно закрывается сразу', async () => {
    mockApi(cardHandlers('admin'))
    renderApp('/developer/processes?process=2.2.1')
    const { card, form } = await openEdit()
    await userEvent.type(within(form).getByLabelText('Название'), ' и контроль')
    // «Отмена» подвала возвращает поля к сохранённым, правка остаётся открытой
    await userEvent.click(within(card).getByRole('button', { name: 'Отмена' }))
    expect(within(mainForm(card)).getByLabelText('Название')).toHaveValue('Технический надзор')
    // ничего не изменено — Esc закрывает окно без вопроса
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('«Готово» без изменений возвращает просмотр без запроса', async () => {
    const sent: unknown[] = []
    mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { card } = await openEdit()
    expect(saveButton()).toBeDisabled()
    await userEvent.click(within(card).getByRole('button', { name: 'Готово' }))
    expect(within(card).queryByRole('form', { name: 'Правка процесса' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Редактировать' })).toBeInTheDocument()
    expect(sent).toEqual([])
  })

  it('не admin — без «Редактировать», история правок видна', async () => {
    mockApi(cardHandlers('viewer'))
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    expect(within(card).queryByRole('button', { name: 'Редактировать' })).toBeNull()
    const history = await processTab(card, 'История правок')
    expect(await within(history).findAllByRole('listitem')).toHaveLength(2)
  })

  it('телефон: правка в полноэкранном окне, выбор должности — вложенное окно', async () => {
    viewport(375)
    mockApi(cardHandlers('admin'))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    for (const label of ['Владелец', 'Менеджер', 'Методолог'])
      expect(within(form).getByRole('group', { name: label })).toBeInTheDocument()
    expect(within(form).getByLabelText('Название')).toBeInTheDocument()
    expect(saveButton()).toBeInTheDocument()
    const picker = await openPicker(form, 'Владелец')
    expect(picker).toHaveAttribute('aria-modal', 'true')
    await waitFor(() => expect(picker).toHaveFocus())
    await userEvent.tab({ shift: true })
    expect(picker).toContainElement(document.activeElement as HTMLElement)
  })
})

/** Новый процесс в дереве — как его вернёт сервер после POST (поля фикстуры 2.2.1, без ролей). */
function createdNode(number: string, body: Record<string, unknown>): ProcessNode {
  const base = flatten(processTreeFixture()).find((p) => p.number === '2.2.1') as ProcessNode
  const parent = number.includes('.') ? number.slice(0, number.lastIndexOf('.')) : null
  return {
    ...base,
    number,
    parent_number: parent,
    depth: number.split('.').length,
    sort: 99,
    map_code: null,
    note: null,
    ...(body as Partial<ProcessNode>),
    name: String(body.name),
    kind: parent ? base.kind : String(body.kind ?? body.name),
    children: [],
  }
}

/** Дерево с добавленным процессом: под родителем или новым корнем. */
function treeWith(created: ProcessNode): ProcessNode[] {
  const tree = processTreeFixture()
  const parent = flatten(tree).find((p) => p.number === created.parent_number)
  if (parent) parent.children.push(created)
  else tree.push(created)
  return tree
}

/** Редактор карты (ADR-23): дерево меняется после POST; тела POST — по порядку. */
function editorHandlers(
  posts: unknown[],
  respond?: (body: Record<string, unknown>) => Response | undefined,
) {
  let tree = processTreeFixture()
  const h: Handlers = {
    ...handlers('admin'),
    'GET /processes/tree': () => json(tree),
    'GET /processes/next-number?parent=2.2': () => json({ parent_number: '2.2', number: '2.2.2' }),
    'GET /processes/next-number?parent=2.2.1': () =>
      json({ parent_number: '2.2.1', number: '2.2.1.1' }),
    'GET /processes/next-number': () => json({ parent_number: null, number: '4' }),
    'GET /processes/2.2.1/positions': () => json([]),
    'POST /processes': (init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      posts.push(body)
      const failed = respond?.(body)
      if (failed) return failed
      const created = createdNode(String(body.number), body)
      tree = treeWith(created)
      h[`GET /processes/${created.number}/positions`] = () => json([])
      h[`GET /processes/${created.number}`] = () => json(created)
      return json(created, 201)
    },
  }
  return h
}

const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name })

describe('редактор карты: добавление, правка, удаление (спринт 33)', () => {
  it('«Добавить процесс» в перечне: родитель → номер и поля от родителя, POST только заполненных, новый процесс открыт', async () => {
    const posts: unknown[] = []
    mockApi(editorHandlers(posts))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    const pick = await dialog('Новый процесс')
    const where = within(pick).getByLabelText('Где создать')
    // в списке — верхний уровень и процессы дерева с отступом по уровню
    expect(within(where).getAllByRole('option')[0]).toHaveTextContent('Новый тип (полоса карты)')
    expect(within(where).getByRole('option', { name: /2\.2 Строительство$/ })).toBeInTheDocument()
    await userEvent.selectOptions(where, '2.2')
    await userEvent.click(within(pick).getByRole('button', { name: 'Далее' }))

    const modal = await dialog('Новый подпроцесс · 2.2')
    const form = within(modal).getByRole('form', { name: 'Новый процесс' })
    await waitFor(() => expect(within(form).getByLabelText('Номер')).toHaveValue('2.2.2'))
    // тип — от родителя, поля подразделений — от родителя
    expect(within(form).queryByLabelText('Тип бизнес-процесса')).toBeNull()
    expect(within(form).getByLabelText('Бизнес-юнит')).toHaveValue('Застройщик')
    expect(within(form).getByLabelText('Единица срока')).toHaveValue('days')

    // проверка формы: пустое название и неверный срок
    await userEvent.type(within(form).getByLabelText('Нормативный срок'), '1,234')
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    expect(await within(form).findByText('Укажите название процесса')).toBeInTheDocument()
    expect(
      within(form).getByText('Число от 0 до 999 999,99, не больше двух знаков после запятой'),
    ).toBeInTheDocument()
    expect(posts).toEqual([])

    await userEvent.type(within(form).getByLabelText('Название'), 'Приёмка работ')
    await userEvent.clear(within(form).getByLabelText('Нормативный срок'))
    await userEvent.type(within(form).getByLabelText('Нормативный срок'), '2,5')
    await userEvent.selectOptions(within(form).getByLabelText('Единица срока'), 'hours')
    await userEvent.type(within(form).getByLabelText('Триггер'), 'Поступление акта')
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))

    await waitFor(() =>
      expect(posts).toEqual([
        {
          name: 'Приёмка работ',
          parent_number: '2.2',
          number: '2.2.2',
          business_unit: 'Застройщик',
          trigger: 'Поступление акта',
          duration_value: '2.5',
          duration_unit: 'hours',
        },
      ]),
    )
    expect(await screen.findByText('Процесс 2.2.2 создан')).toBeInTheDocument()
    // дерево перечитано — открыта карточка нового процесса
    const card = await processCard('Приёмка работ')
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    const dd = (label: string) =>
      within(main).getByText(label, { selector: 'dt' }).nextElementSibling
    expect(dd('Нормативный срок')).toHaveTextContent('2,5 ч')
    expect(dd('Триггер')).toHaveTextContent('Поступление акта')
    expect(screen.queryByRole('dialog', { name: 'Новый подпроцесс · 2.2' })).toBeNull()
  })

  it('верхний уровень — новый тип: номер без родителя, поле «Тип»; на карте — «Добавить процесс»', async () => {
    const posts: unknown[] = []
    mockApi(editorHandlers(posts))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    const pick = await dialog('Новый процесс')
    await userEvent.click(within(pick).getByRole('button', { name: 'Далее' }))
    const modal = await dialog('Новый тип')
    const form = within(modal).getByRole('form', { name: 'Новый процесс' })
    await waitFor(() => expect(within(form).getByLabelText('Номер')).toHaveValue('4'))
    // подразделения не подставляются — родителя нет
    expect(within(form).getByLabelText('Бизнес-юнит')).toHaveValue('')
    await userEvent.type(within(form).getByLabelText('Название'), 'Цифровые сервисы')
    await userEvent.type(within(form).getByLabelText('Тип бизнес-процесса'), 'Цифровые процессы')
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    await waitFor(() =>
      expect(posts).toEqual([{ name: 'Цифровые сервисы', number: '4', kind: 'Цифровые процессы' }]),
    )
    // новая полоса на карте
    expect(
      await screen.findByRole('region', { name: 'Полоса «Цифровые сервисы»' }),
    ).toBeInTheDocument()
  })

  it('«Добавить подпроцесс» в карточке: родитель задан; 409 — текст сервера, номер можно изменить', async () => {
    const posts: unknown[] = []
    mockApi(
      editorHandlers(posts, (body) =>
        body.number === '2.2.1.1'
          ? problem(409, 'Процесс с таким номером уже есть в перечне')
          : undefined,
      ),
    )
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Добавить подпроцесс' }))
    const modal = await dialog('Новый подпроцесс · 2.2.1')
    const form = within(modal).getByRole('form', { name: 'Новый процесс' })
    const number = within(form).getByLabelText('Номер')
    await waitFor(() => expect(number).toHaveValue('2.2.1.1'))
    await userEvent.type(
      within(form).getByLabelText('Название'),
      'Проверка исполнительной документации',
    )
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Процесс с таким номером уже есть в перечне',
    )
    await userEvent.clear(number)
    await userEvent.type(number, '2.2.1.7')
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toMatchObject({ parent_number: '2.2.1', number: '2.2.1.7' })
    expect(await processCard('Проверка исполнительной документации')).toBeInTheDocument()
  })

  it('несохранённый новый процесс: закрытие спрашивает подтверждение', async () => {
    const posts: unknown[] = []
    mockApi(editorHandlers(posts))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    const pick = await dialog('Новый процесс')
    await userEvent.selectOptions(within(pick).getByLabelText('Где создать'), '2.2')
    await userEvent.click(within(pick).getByRole('button', { name: 'Далее' }))
    const modal = await dialog('Новый подпроцесс · 2.2')
    await waitFor(() => expect(within(modal).getByLabelText('Номер')).toHaveValue('2.2.2'))
    // номер, предложенный сервером, — не изменение
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    await userEvent.click(
      within(await dialog('Новый процесс')).getByRole('button', { name: 'Далее' }),
    )
    const top = await dialog('Новый тип')
    await userEvent.type(within(top).getByLabelText('Название'), 'Черновик')
    await userEvent.click(within(top).getByRole('button', { name: 'Отмена' }))
    const confirm = await dialog('Закрыть без сохранения?')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Закрыть без сохранения' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(posts).toEqual([])
  })

  it('правка: PATCH только изменённых полей — очистка текста, срок с единицей, триггер', async () => {
    const sent: unknown[] = []
    mockApi(cardHandlers('admin', (body) => sent.push(body)))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    expect(within(form).getByLabelText('Ответственное подразделение')).toHaveValue(
      'Департамент операционной деятельности',
    )
    // номер и тип не меняются
    expect(within(form).queryByLabelText('Номер')).toBeNull()
    expect(within(form).queryByLabelText('Тип бизнес-процесса')).toBeNull()
    // ADR-23: правки больше не перекрывают файл
    expect(form).not.toHaveTextContent('остаются в силе')
    // подсказка о типе — только у корня
    expect(form).not.toHaveTextContent('Переименование не меняет тип')
    await userEvent.clear(within(form).getByLabelText('Ответственное подразделение'))
    // у 2.2.1 в фикстуре — 10 календарных дней и триггер
    expect(within(form).getByLabelText('Нормативный срок')).toHaveValue('10')
    await userEvent.clear(within(form).getByLabelText('Нормативный срок'))
    await userEvent.type(within(form).getByLabelText('Нормативный срок'), '5')
    await userEvent.selectOptions(within(form).getByLabelText('Единица срока'), 'workdays')
    await userEvent.clear(within(form).getByLabelText('Триггер'))
    await userEvent.type(within(form).getByLabelText('Триггер'), 'Заявка заказчика')
    await userEvent.type(within(form).getByLabelText('Код по карте'), '-1')
    await userEvent.click(saveButton())
    await waitFor(() =>
      expect(sent).toEqual([
        {
          map_code: 'Д.9*-1',
          responsible_unit: '',
          trigger: 'Заявка заказчика',
          duration_value: '5',
          duration_unit: 'workdays',
        },
      ]),
    )
  })

  it('правка срока: только значение — без единицы; очистка — null', async () => {
    const sent: unknown[] = []
    const tree = withDetails(processTreeFixture())
    Object.assign(flatten(tree).find((p) => p.number === '2.2.1') ?? {}, {
      duration_value: 2.5,
      duration_unit: 'hours',
    })
    mockApi(
      cardHandlers('admin', (body) => sent.push(body), {
        'GET /processes/tree': () => json(tree),
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    let { form } = await openEdit()
    const value = () => within(form).getByLabelText('Нормативный срок')
    expect(value()).toHaveValue('2,5')
    expect(within(form).getByLabelText('Единица срока')).toHaveValue('hours')
    // то же число с точкой — не изменение
    await userEvent.clear(value())
    await userEvent.type(value(), '2.5')
    expect(saveButton()).toBeDisabled()
    await userEvent.clear(value())
    await userEvent.type(value(), '3')
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toEqual([{ duration_value: '3' }]))

    // правка остаётся открытой (ADR-40): форма — от ответа сервера, сохранять нечего
    await waitFor(() => expect(saveButton()).toBeDisabled())
    form = mainForm(await processCard('Технический надзор'))
    await userEvent.clear(value())
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toEqual([{ duration_value: '3' }, { duration_value: null }]))
  })

  it('удаление ветки: числа связанных записей, 409 — числа перечитаны, повторное подтверждение', async () => {
    let impactCalls = 0
    let tree = withDetails(processTreeFixture())
    const deleted: string[] = []
    // отпечаток состава ветки — короткий sha256 номеров (у ветки из 2 и из 3 процессов разный)
    const FP: Record<number, string> = { 2: '5d41402abc4b2a76', 3: '7d793037a0760186' }
    const impact = (processes: number) => ({
      number: '2.2',
      fingerprint: FP[processes],
      processes,
      subprocesses: processes - 1,
      maturity_assessments: 3,
      it_assessments: 0,
      it_systems: 1,
      documents: 2,
      edits: 4,
      fm_rows: 0,
      risks: 2,
      diagrams: 1,
    })
    mockApi({
      ...detailHandlers(),
      'GET /processes/tree': () => json(tree),
      'GET /processes/2.2/positions': () => json([]),
      'GET /processes/2.2/impact': () => json(impact(++impactCalls === 1 ? 2 : 3)),
      'DELETE /processes/2.2?expected=5d41402abc4b2a76': () => {
        deleted.push('2')
        return problem(409, 'Состав ветки изменился: обновите данные и подтвердите удаление')
      },
      'DELETE /processes/2.2?expected=7d793037a0760186': () => {
        deleted.push('3')
        tree = tree.map((t) => ({ ...t, children: t.children.filter((p) => p.number !== '2.2') }))
        return new Response(null, { status: 204 })
      },
    })
    renderApp('/developer/processes?process=2.2')
    const card = await processCard('Строительство')
    await userEvent.click(within(card).getByRole('button', { name: 'Удалить' }))
    const confirm = await dialog('Удалить процесс?')
    expect(confirm).toHaveTextContent('2.2 «Строительство»')
    expect(await within(confirm).findByText('Будут удалены: процесс и 1 подпроцесс.')).toBeVisible()
    const kept = within(confirm).getByRole('list', { name: 'Останутся по номеру' })
    expect(
      within(kept)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'оценки зрелости — 3',
      'связи с ИТ-системами — 1',
      'ссылки на документы — 2',
      'версии правок — 4',
      'схемы процессов — 1',
    ])
    expect(confirm).toHaveTextContent('Риски получат флаг «разрыв» — 2.')

    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'Ветка изменилась, числа обновлены — проверьте и повторите удаление.',
    )
    expect(
      await within(confirm).findByText('Будут удалены: процесс и 2 подпроцесса.'),
    ).toBeVisible()
    await waitFor(() =>
      expect(within(confirm).getByRole('button', { name: 'Удалить' })).toBeEnabled(),
    )
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Удалено процессов: 3')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deleted).toEqual(['2', '3'])
    // ветки нет в перечне
    await waitFor(() => expect(screen.queryByText('Строительство')).toBeNull())
  })

  it('удаление ветки: связи остаются — их число и пометка «нет в перечне»', async () => {
    const impact = {
      number: '2.2.1',
      fingerprint: '5d41402abc4b2a76',
      processes: 1,
      subprocesses: 0,
      maturity_assessments: 0,
      it_assessments: 0,
      it_systems: 0,
      documents: 0,
      edits: 0,
      fm_rows: 0,
      risks: 0,
      flows: 6,
    }
    mockApi({ ...detailHandlers(), 'GET /processes/2.2.1/impact': () => json(impact) })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Удалить' }))
    const confirm = await dialog('Удалить процесс?')
    expect(
      await within(confirm).findByText(
        'Связи: 6 — останутся, конец будет помечен «нет в перечне».',
      ),
    ).toBeVisible()
    // других записей нет, но «Связанных записей нет» при связях не выводится
    expect(confirm).not.toHaveTextContent('Связанных записей нет')
    expect(within(confirm).queryByRole('list', { name: 'Останутся по номеру' })).toBeNull()
  })

  it('удаление ветки: привязки контрольных точек остаются «разрывом» — их число', async () => {
    const impact = {
      number: '2.2.1',
      fingerprint: '5d41402abc4b2a76',
      processes: 1,
      subprocesses: 0,
      maturity_assessments: 0,
      it_assessments: 0,
      it_systems: 0,
      documents: 0,
      edits: 0,
      fm_rows: 0,
      risks: 0,
      flows: 0,
      control_points: 2,
    }
    mockApi({ ...detailHandlers(), 'GET /processes/2.2.1/impact': () => json(impact) })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Удалить' }))
    const confirm = await dialog('Удалить процесс?')
    expect(
      await within(confirm).findByText('Контрольные точки: 2 — привязки останутся «разрывом».'),
    ).toBeVisible()
    // других записей нет, но «Связанных записей нет» при привязках точек не выводится
    expect(confirm).not.toHaveTextContent('Связанных записей нет')
    expect(confirm).not.toHaveTextContent('Связи:')
  })

  it('тип (корень): название в перечне и заголовок полосы открывают карточку; правка — подсказка о типе', async () => {
    mockApi({ ...detailHandlers(), 'GET /processes/2/positions': () => json([]) })
    renderApp('/developer/processes')
    await table()
    const name = screen.getByRole('button', {
      name: 'Открыть карточку процесса 2 «Основные бизнес-процессы»',
    })
    expect(name.closest('tr')).toHaveAttribute('data-level', '0')
    await userEvent.click(name)
    let card = await processCard('Основные бизнес-процессы')
    // шапка — индекс по карте и название, номер — служебной строкой «Основного» (спринт 51)
    expect(screen.getByRole('dialog', { name: 'вид бизнеса Основные бизнес-процессы' })).toBe(card)
    expect(within(card).getByText('Номер процесса 2')).toBeInTheDocument()
    for (const action of ['Редактировать', 'Добавить подпроцесс', 'Удалить'])
      expect(within(card).getByRole('button', { name: action })).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    const form = within(card).getByRole('form', { name: 'Правка процесса' })
    expect(form).toHaveTextContent(
      'Переименование не меняет тип у процессов ветки; тип меняется через Excel',
    )
    await userEvent.click(within(card).getByRole('button', { name: 'Готово' }))
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // карта: заголовок полосы — кнопка (мышь и Enter)
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    const head = await screen.findByRole('button', {
      name: 'Открыть карточку типа 2 «Основные бизнес-процессы»',
    })
    expect(head).toHaveAttribute('data-process', '2')
    fireEvent.click(head)
    card = await processCard('Основные бизнес-процессы')
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    head.focus()
    await userEvent.keyboard('{Enter}')
    expect(await processCard('Основные бизнес-процессы')).toBeInTheDocument()
  })

  it('новый тип: длинное название без типа — ошибка под «Тип»; 409 сервера — его текст', async () => {
    const posts: unknown[] = []
    const history = 'У номера 4 есть история удалённого процесса — выберите другой номер'
    mockApi(
      editorHandlers(posts, (body) => (body.number === '4' ? problem(409, history) : undefined)),
    )
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    await userEvent.click(
      within(await dialog('Новый процесс')).getByRole('button', { name: 'Далее' }),
    )
    const modal = await dialog('Новый тип')
    const form = within(modal).getByRole('form', { name: 'Новый процесс' })
    await waitFor(() => expect(within(form).getByLabelText('Номер')).toHaveValue('4'))
    // тип по умолчанию — название, а название длиннее 200 символов
    const long = `${'Управление цифровыми сервисами и платформами '.repeat(5)}компании`
    expect(long.length).toBeGreaterThan(200)
    await userEvent.click(within(form).getByLabelText('Название'))
    await userEvent.paste(long)
    const create = within(form).getByRole('button', { name: 'Создать процесс' })
    await userEvent.click(create)
    const kind = within(form).getByLabelText('Тип бизнес-процесса')
    expect(await within(form).findByText('Укажите тип (до 200 символов)')).toBeInTheDocument()
    expect(kind).toHaveAttribute('aria-invalid', 'true')
    expect(posts).toEqual([])

    await userEvent.type(kind, 'Цифровые процессы')
    await userEvent.click(create)
    expect(await within(form).findByText(history)).toBeInTheDocument()
    expect(within(form).queryByText('Укажите тип (до 200 символов)')).toBeNull()
    const number = within(form).getByLabelText('Номер')
    await userEvent.clear(number)
    await userEvent.type(number, '5')
    await userEvent.click(create)
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]).toEqual({ name: long, number: '5', kind: 'Цифровые процессы' })
  })

  it('гость: нет «Добавить процесс», «Добавить подпроцесс» и «Удалить»; «Выгрузить Excel» — есть', async () => {
    const names = stubDownloads()
    mockApi({
      ...detailHandlers(testUser('viewer')),
      'GET /processes/export/xlsx': () => file('Карта_процессов-05122026.xlsx'),
    })
    renderApp('/developer/processes')
    await table()
    expect(screen.queryByRole('button', { name: 'Добавить процесс' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить Excel' }))
    await waitFor(() => expect(names).toEqual(['Карта_процессов-05122026.xlsx']))

    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    expect(screen.queryByRole('button', { name: 'Добавить процесс' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Выгрузить Excel' })).toBeInTheDocument()
    fireEvent.click(tn())
    const card = await processCard('Технический надзор')
    for (const name of ['Редактировать', 'Добавить подпроцесс', 'Удалить'])
      expect(within(card).queryByRole('button', { name })).toBeNull()
  })

  it('пользователь (calc_user) — те же кнопки, что у администратора', async () => {
    mockApi({ ...detailHandlers(testUser('calc_user')) })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    for (const name of ['Редактировать', 'Добавить подпроцесс', 'Удалить'])
      expect(within(card).getByRole('button', { name })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Добавить процесс' }).length).toBeGreaterThan(0)
  })

  it('«Основное» — срок и триггер; история — подписи новых полей и срок по-русски', async () => {
    const tree = withDetails(withTerms(processTreeFixture()))
    mockApi({
      ...cardHandlers('viewer', undefined, { 'GET /processes/tree': () => json(tree) }),
      'GET /processes/2.2.1/history': () =>
        json([
          {
            ...EDITS[1],
            field: 'duration',
            version: 2,
            old_value: '5 days',
            new_value: '2.5 hours',
          },
          { ...EDITS[1], field: 'trigger', version: 1, old_value: null, new_value: 'Заявка' },
          { ...EDITS[1], field: 'map_code', version: 1, old_value: 'Д.9', new_value: 'Д.9*' },
          { ...EDITS[1], field: 'responsible_unit', version: 1, old_value: null, new_value: 'ТН' },
        ]),
    })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    const dd = (label: string) =>
      within(main).getByText(label, { selector: 'dt' }).nextElementSibling
    expect(dd('Нормативный срок')).toHaveTextContent('5 раб. дн.')
    expect(dd('Триггер')).toHaveTextContent('Поступление заявки на технический надзор')

    const history = await processTab(card, 'История правок')
    const items = await within(history).findAllByRole('listitem')
    expect(items.map((i) => i.querySelector('span')?.textContent)).toEqual([
      'Нормативный срок · версия 2',
      'Триггер · версия 1',
      'Код по карте · версия 1',
      'Ответственное подразделение · версия 1',
    ])
    expect(items[0]).toHaveTextContent('было: 5 дн.')
    expect(items[0]).toHaveTextContent('стало: 2,5 ч')
  })
})

describe('карточка процесса: документы и схемы', () => {
  /** «Документы» в режиме правки карточки: форма ссылки и «Удалить» — только в правке (ADR-40). */
  async function editDocs() {
    const card = await processCard('Технический надзор')
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    return processTab(card, 'Документы')
  }

  it('просмотр: группы, ссылки в новой вкладке; не admin — без добавления и удаления', async () => {
    mockApi(cardHandlers('viewer'))
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    const docs = await processTab(card, 'Документы')
    const section = await within(docs).findByRole('region', { name: 'Документы и схемы' })
    const normative = within(section).getByRole('list', { name: 'Нормативные документы' })
    const link = within(normative).getByRole('link', { name: 'Регламент технического надзора' })
    expect(link).toHaveAttribute('href', 'https://docs.example.ru/reglament-tn')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(normative).getByText('docs.example.ru')).toBeInTheDocument()
    const schemes = within(section).getByRole('list', { name: 'Схемы процесса' })
    expect(
      within(schemes).getByRole('link', { name: 'Схема процесса в нотации BPMN' }),
    ).toBeInTheDocument()
    expect(within(section).queryByRole('button', { name: /^Удалить ссылку/ })).toBeNull()
    expect(within(section).queryByRole('form', { name: 'Добавить ссылку' })).toBeNull()
  })

  it('пусто — «Ссылок нет» в обеих группах', async () => {
    mockApi(cardHandlers('viewer', undefined, { [`GET ${LINKS}`]: () => json([]) }))
    renderApp('/developer/processes?process=2.2.1')
    const docs = await processTab(await processCard('Технический надзор'), 'Документы')
    expect(await within(docs).findAllByText('Ссылок нет')).toHaveLength(2)
  })

  it('admin: добавление — проверка названия и адреса (только http/https), POST, сообщение', async () => {
    const posted: unknown[] = []
    const fetchMock = mockApi(
      cardHandlers('admin', undefined, {
        [`POST ${LINKS}`]: (init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as Record<string, string>
          posted.push(body)
          return json({ id: 3, created_at: '2026-10-23T11:00:00+03:00', ...body }, 201)
        },
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    const docs = await editDocs()
    const form = await within(docs).findByRole('form', { name: 'Добавить ссылку' })
    const submit = within(form).getByRole('button', { name: 'Добавить ссылку' })
    await userEvent.click(submit)
    expect(await within(form).findByText('Укажите название')).toBeInTheDocument()
    expect(within(form).getByText('Укажите адрес ссылки')).toBeInTheDocument()

    await userEvent.type(within(form).getByLabelText('Название'), 'Схема согласования')
    const url = within(form).getByLabelText('Адрес ссылки')
    for (const bad of ['javascript:alert(1)', 'ftp://files.example.ru/a', 'docs.example.ru']) {
      await userEvent.clear(url)
      await userEvent.type(url, bad)
      await userEvent.click(submit)
      expect(
        await within(form).findByText('Адрес должен начинаться с http:// или https://'),
      ).toBeInTheDocument()
    }
    expect(posted).toEqual([])

    await userEvent.selectOptions(within(form).getByLabelText('Вид'), 'scheme')
    await userEvent.clear(url)
    await userEvent.type(url, 'https://docs.example.ru/approval')
    const linkCalls = () =>
      fetchMock.mock.calls.filter(
        ([u, init]) => String(u).endsWith(LINKS) && (init?.method ?? 'GET') === 'GET',
      ).length
    const before = linkCalls()
    await userEvent.click(submit)
    await waitFor(() =>
      expect(posted).toEqual([
        { kind: 'scheme', title: 'Схема согласования', url: 'https://docs.example.ru/approval' },
      ]),
    )
    expect(await screen.findByText('Ссылка добавлена')).toBeInTheDocument()
    await waitFor(() => expect(linkCalls()).toBeGreaterThan(before))
    expect(within(form).getByLabelText('Название')).toHaveValue('')
  })

  it('admin: удаление — с подтверждением во вложенном окне, DELETE, сообщение', async () => {
    const deleted: string[] = []
    mockApi(
      cardHandlers('admin', undefined, {
        [`DELETE ${LINKS}/1`]: () => {
          deleted.push('1')
          return new Response(null, { status: 204 })
        },
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    const docs = await editDocs()
    const remove = await within(docs).findByRole('button', {
      name: 'Удалить ссылку «Регламент технического надзора»',
    })
    await userEvent.click(remove)
    let confirm = await screen.findByRole('dialog', { name: 'Удалить ссылку?' })
    expect(confirm).toHaveTextContent('«Регламент технического надзора»')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog', { name: 'Удалить ссылку?' })).toBeNull()
    expect(deleted).toEqual([])

    // Esc закрывает только подтверждение
    await userEvent.click(remove)
    await screen.findByRole('dialog', { name: 'Удалить ссылку?' })
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Удалить ссылку?' })).toBeNull()
    expect(
      screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()

    await userEvent.click(remove)
    confirm = await screen.findByRole('dialog', { name: 'Удалить ссылку?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(deleted).toEqual(['1']))
    expect(await screen.findByText('Ссылка удалена')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Удалить ссылку?' })).toBeNull()
  })
})

/** Отчёт загрузки перечня (ADR-23): все поля, по умолчанию пусто. */
function processReport(extra: Partial<ProcessReport> = {}): ProcessReport {
  return {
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
  }
}

/** Блок «Входы и выходы» отчёта (спринт 35): лист есть и применён. */
const sheetReport = (extra: Partial<FlowsReport> = {}) =>
  flowsReport({ sheet: true, applied: true, ...extra })

/** Отпечаток удаляемых номеров в предпросмотре (сервер — короткий sha256). */
const REMOVED_FP = '9f86d081884c7d65'

/** Ответ загрузки: предпросмотр (dry_run) — 200 без id, с отпечатком удалений; загрузка — 201. */
function importResult(
  dryRun: boolean,
  report: ProcessReport,
  fingerprint = REMOVED_FP,
): ProcessImportResult {
  return {
    id: dryRun ? null : 3,
    file_name: 'карта.xlsx',
    rows_count: 270,
    created_at: '2026-12-05T10:00:00Z',
    dry_run: dryRun,
    // отпечаток — при удалении процессов, связей, выходов или ролей (спринты 35, 43, 57)
    removed_fingerprint:
      dryRun &&
      report.removed.length +
        report.flows.removed +
        report.flows.removed_outputs.length +
        report.roles.removed >
        0
        ? fingerprint
        : null,
    report,
  }
}

/** Ошибка загрузки: статус и текст сервера. */
interface UploadProblem {
  status: number
  detail: string
}

/** Минимальный XHR: uploadMultipart шлёт файл через XMLHttpRequest; ответ — по адресу. */
function stubUpload(respond: (url: string) => ProcessImportResult | UploadProblem) {
  const sent: string[] = []
  class FakeXhr {
    status = 200
    responseText = ''
    upload = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    open(_method: string, url: string) {
      sent.push(url)
      const body = respond(url)
      if ('detail' in body) {
        this.status = body.status
        this.responseText = JSON.stringify({ detail: body.detail })
        return
      }
      this.status = body.dry_run ? 200 : 201
      this.responseText = JSON.stringify(body)
    }
    setRequestHeader() {}
    send() {
      setTimeout(() => this.onload?.(), 0)
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return sent
}

const PREVIEW = '/api/v1/imports/processes?dry_run=true'
const APPLY = '/api/v1/imports/processes?dry_run=false'

describe('загрузка карты бизнес-процессов', () => {
  const importsHandlers = (role: 'admin' | 'viewer'): Handlers => ({
    'GET /auth/me': () => json(testUser(role)),
    'GET /imports/org': () => json([]),
    'GET /imports/processes': () => json([]),
  })
  const upload = async () =>
    userEvent.upload(
      await screen.findByLabelText('Файл: Карта бизнес-процессов'),
      new File(['x'], 'карта.xlsx'),
    )

  it('гость: загрузить нельзя, шаблона с текущей картой нет', async () => {
    mockApi(importsHandlers('viewer'))
    renderApp('/developer/imports')
    const zone = within(await screen.findByRole('region', { name: 'Карта бизнес-процессов' }))
    expect(zone.getByRole('button', { name: 'Выбрать файл' })).toBeDisabled()
    expect(zone.queryByRole('button', { name: 'Скачать шаблон' })).toBeNull()
  })

  it('предпросмотр: номера, названия и подписи полей; удаление — только с подтверждением', async () => {
    mockApi(importsHandlers('admin'))
    const preview = processReport({
      new: [{ number: '2.7.6.1', name: 'Приёмка квартир' }],
      removed: [
        { number: '3.9', name: 'Архивный процесс' },
        { number: '3.9.1', name: 'Архивный подпроцесс' },
      ],
      changed: [{ number: '2.7', name: 'Продажи', fields: ['owner', 'duration_value', 'trigger'] }],
      unchanged: 266,
      errors: [{ row: 58, number: null, error: 'Нет № БП' }],
      kept_columns: ['duration_value', 'duration_unit', 'trigger'],
      roles_text_only: [
        { number: '2.7', fields: ['owner', 'methodologist'] },
        { number: '2.8', fields: ['owner'] },
      ],
      warnings: [
        {
          row: 12,
          number: '2.3',
          field: 'duration_value',
          error: 'Нормативный срок — число не меньше 0 и не больше 999 999,99',
        },
      ],
      orphans: [{ number: '7.1', name: 'Процесс без типа' }],
    })
    const sent = stubUpload((url) =>
      importResult(
        url.endsWith('dry_run=true'),
        url.endsWith('dry_run=true') ? preview : processReport({ unchanged: 270 }),
      ),
    )
    renderApp('/developer/imports')
    await upload()

    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    expect(sent).toEqual([PREVIEW])
    expect(within(section).getByRole('status')).toHaveTextContent('Изменения ещё не применены')
    const report = within(section).getByRole('region', { name: 'Отчёт сверки процессов' })
    expect(within(report).getByText('2.7.6.1 Приёмка квартир')).toBeInTheDocument()
    expect(within(report).getByText('3.9 Архивный процесс')).toBeInTheDocument()
    // коды полей — русскими подписями, значения ячеек не выводятся
    expect(
      within(report).getByText('изменено: Владелец, Нормативный срок, Триггер'),
    ).toBeInTheDocument()
    expect(
      within(report).getByText(
        'Нет в файле — значения сохранены: Нормативный срок, Единица срока, Триггер.',
      ),
    ).toBeInTheDocument()
    expect(within(report).getByText(/^Роли текстом без ссылки на должность/)).toHaveTextContent(
      'Владелец — 2, Методолог — 1',
    )
    expect(within(report).getByText('Строка 12 · № 2.3 · Нормативный срок')).toBeInTheDocument()
    expect(within(report).getByText('7.1 Процесс без типа')).toBeInTheDocument()
    expect(within(report).getByText('Строка 58')).toBeInTheDocument()

    expect(within(section).getByText(/^Будут удалены 2 процесса/)).toBeInTheDocument()
    const apply = within(section).getByRole('button', { name: 'Применить' })
    expect(apply).toBeDisabled()
    await userEvent.click(within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' }))
    expect(apply).toBeEnabled()
    await userEvent.click(apply)

    // с удалениями — отпечаток удаляемых номеров из предпросмотра
    await waitFor(() => expect(sent).toEqual([PREVIEW, `${APPLY}&confirm_removed=${REMOVED_FP}`]))
    expect(await screen.findByText('Отчёт сверки процессов: карта.xlsx')).toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Предпросмотр загрузки карты процессов' }),
    ).toBeNull()
    expect(
      screen.getByText('Без изменений: 270 процессов совпадают с текущей картой.'),
    ).toBeInTheDocument()
  })

  it('без удалений «Применить» доступна сразу; «Отмена» ничего не загружает', async () => {
    mockApi(importsHandlers('admin'))
    const sent = stubUpload((url) =>
      importResult(
        url.endsWith('dry_run=true'),
        processReport({ changed: [{ number: '2.7', name: 'Продажи', fields: ['name'] }] }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    expect(within(section).queryByRole('checkbox')).toBeNull()
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeEnabled()
    await userEvent.click(within(section).getByRole('button', { name: 'Отмена' }))
    expect(
      screen.queryByRole('region', { name: 'Предпросмотр загрузки карты процессов' }),
    ).toBeNull()
    expect(sent).toEqual([PREVIEW])

    // без удалений отпечаток не нужен
    await upload()
    const again = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    await userEvent.click(within(again).getByRole('button', { name: 'Применить' }))
    await waitFor(() => expect(sent).toEqual([PREVIEW, PREVIEW, APPLY]))
  })

  it('409 при применении: карта изменилась — предпросмотр повторён, подтверждение заново', async () => {
    mockApi(importsHandlers('admin'))
    const removed = [
      { number: '3.9', name: 'Архивный процесс' },
      { number: '3.9.1', name: 'Архивный подпроцесс' },
    ]
    let previews = 0
    let applies = 0
    const sent = stubUpload((url) => {
      if (url.endsWith('dry_run=true')) {
        previews += 1
        // после первого предпросмотра в карте появился 3.9.2 — его тоже нет в файле
        return previews === 1
          ? importResult(true, processReport({ removed }))
          : importResult(
              true,
              processReport({
                removed: [...removed, { number: '3.9.2', name: 'Новый подпроцесс' }],
              }),
              'e3b0c44298fc1c14',
            )
      }
      applies += 1
      return applies === 1
        ? {
            status: 409,
            detail:
              'Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — повторите предпросмотр',
          }
        : importResult(false, processReport({ unchanged: 267 }))
    })
    renderApp('/developer/imports')
    await upload()
    let section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    await userEvent.click(within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' }))
    await userEvent.click(within(section).getByRole('button', { name: 'Применить' }))

    // предпросмотр повторён автоматически: новые удаления, подтверждение сброшено
    section = await screen.findByRole('region', { name: 'Предпросмотр загрузки карты процессов' })
    expect(await within(section).findByText(/^Будут удалены 3 процесса/)).toBeInTheDocument()
    expect(sent).toEqual([PREVIEW, `${APPLY}&confirm_removed=${REMOVED_FP}`, PREVIEW])
    expect(within(section).getByRole('alert')).toHaveTextContent(
      'Карта изменилась после предпросмотра — проверьте изменения и подтвердите снова',
    )
    expect(within(section).getByText('3.9.2 Новый подпроцесс')).toBeInTheDocument()
    // текст 409 сервера не дублируется под зоной загрузки
    expect(
      screen.queryByText(
        'Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — повторите предпросмотр',
      ),
    ).toBeNull()
    const confirm = within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' })
    expect(confirm).not.toBeChecked()
    const apply = within(section).getByRole('button', { name: 'Применить' })
    expect(apply).toBeDisabled()

    await userEvent.click(confirm)
    await userEvent.click(apply)
    await waitFor(() =>
      expect(sent).toEqual([
        PREVIEW,
        `${APPLY}&confirm_removed=${REMOVED_FP}`,
        PREVIEW,
        `${APPLY}&confirm_removed=e3b0c44298fc1c14`,
      ]),
    )
    expect(await screen.findByText('Отчёт сверки процессов: карта.xlsx')).toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Предпросмотр загрузки карты процессов' }),
    ).toBeNull()
    expect(screen.queryByText(/^Карта изменилась после предпросмотра/)).toBeNull()
  })

  it('старый отчёт из истории: ручные правки, оставленные вопреки файлу (ADR-14)', async () => {
    mockApi({
      ...importsHandlers('admin'),
      'GET /imports/processes': () =>
        json([
          {
            id: 1,
            file_name: 'матрица.xlsx',
            rows_count: 270,
            created_at: '2026-09-25T10:00:00Z',
            report: processReport({
              unchanged: 270,
              edits_kept: [{ number: '1.1', name: 'Стратегия', fields: ['owner', 'name'] }],
            }),
          } satisfies ProcessImport,
        ]),
    })
    renderApp('/developer/imports')
    await userEvent.click(await screen.findByRole('button', { name: 'Показать отчёт' }))
    const report = await screen.findByRole('region', { name: 'Отчёт сверки процессов' })
    expect(within(report).getByText('Сохранены ручные правки')).toBeInTheDocument()
    expect(within(report).getByText('поля: Владелец, Наименование')).toBeInTheDocument()
  })

  it('«Входы и выходы»: листа нет — связи сохранены; ошибки строк — связи и выходы не изменены', async () => {
    mockApi(importsHandlers('admin'))
    const reports = [
      processReport({ unchanged: 270 }),
      processReport({
        unchanged: 270,
        flows: sheetReport({
          applied: false,
          errors: [
            { row: 7, code: 'ancestor_end' },
            { row: 9, code: 'new_code' },
            { row: 11, code: 'number_not_text' },
            { row: 5002, code: 'too_many_total' },
          ],
          warnings: [{ row: 5, code: 'flow_break', number: '4.7' }],
        }),
      }),
      // шапка листа не распознана: лист есть, но не применён — это ошибка листа, а не «листа нет»
      processReport({
        unchanged: 270,
        flows: sheetReport({ applied: false, errors: [{ row: 1, code: 'bad_header' }] }),
      }),
    ]
    stubUpload(() => importResult(true, reports.shift() as ProcessReport))
    renderApp('/developer/imports')
    await upload()
    let section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    let flows = within(section).getByRole('region', { name: 'Входы и выходы' })
    expect(flows).toHaveTextContent('Лист не найден — связи сохранены.')
    expect(within(flows).queryByRole('list')).toBeNull()
    // связи не удаляются — подтверждение не нужно
    expect(within(section).queryByRole('checkbox')).toBeNull()
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeEnabled()

    await upload()
    await waitFor(() =>
      expect(
        within(
          screen.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' }),
        ).getByRole('region', { name: 'Входы и выходы' }),
      ).toHaveTextContent('В листе ошибки — связи и выходы не изменены.'),
    )
    section = screen.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' })
    flows = within(section).getByRole('region', { name: 'Входы и выходы' })
    expect(
      within(within(flows).getByRole('list', { name: 'Ошибки листа «Входы и выходы»' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Строка 7Связь процесса с его подпроцессом не создаётся',
      // неизвестный код — как есть
      'Строка 9new_code',
      'Строка 11Номер процесса введён числом: Excel мог отбросить ноль (2.10 → 2.1). Задайте ячейке текстовый формат и введите номер заново',
      'Строка 5002В листе больше 5000 связей',
    ])
    expect(
      within(flows).getByRole('list', { name: 'Предупреждения листа «Входы и выходы»' }),
    ).toHaveTextContent('Строка 5Процесса 4.7 нет в перечне — строка сохранена')
    // числа не показываются: лист не применён
    expect(flows).not.toHaveTextContent('Добавлено')
    expect(within(section).queryByRole('checkbox')).toBeNull()

    await upload()
    const header = await screen.findByText(
      'Шапка листа не распознана — проверьте названия столбцов; связи не изменены',
    )
    flows = within(
      screen.getByRole('region', { name: 'Предпросмотр загрузки карты процессов' }),
    ).getByRole('region', { name: 'Входы и выходы' })
    expect(flows).toContainElement(header)
    expect(flows).toHaveTextContent('В листе ошибки — связи и выходы не изменены.')
    expect(flows).not.toHaveTextContent('Лист не найден')
    expect(header.closest('li')).toHaveTextContent(/^Строка 1Шапка листа не распознана/)
  })

  it('«Входы и выходы»: удаляются только связи — без подтверждения файл не применяется', async () => {
    mockApi(importsHandlers('admin'))
    const preview = processReport({
      unchanged: 270,
      flows: sheetReport({
        added: 3,
        updated: 1,
        unchanged: 12,
        removed: 2,
        breaks: 1,
        removed_items: [
          { id: 5, source_number: '2.2.1', target_number: '3.1.1' },
          { id: 6, source_number: null, target_number: '2.2.1' },
        ],
        warnings: [{ row: 8, code: 'unknown_id', number: null }],
      }),
    })
    const sent = stubUpload((url) =>
      importResult(
        url.endsWith('dry_run=true'),
        url.endsWith('dry_run=true')
          ? preview
          : processReport({ unchanged: 270, flows: sheetReport({ added: 3, removed: 2 }) }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    const flows = within(section).getByRole('region', { name: 'Входы и выходы' })
    expect(flows).toHaveTextContent(
      'Добавлено: 3 · обновлено: 1 · удалено: 2 · разрывов: 1 · без изменений: 12.',
    )
    expect(
      within(within(flows).getByRole('list', { name: 'Удаляемые связи' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2.2.1 → 3.1.1', 'внешний → 2.2.1'])
    expect(flows).toHaveTextContent(
      'Строка 8Код связи не найден или повторяется — строка сопоставлена по сторонам и названию',
    )

    // процессы не удаляются — в подтверждении названы только связи
    expect(within(section).queryByText(/^Будут удалены \d+ процесс/)).toBeNull()
    expect(
      within(section).getByText(
        'Будут удалены связи процессов: 2 — их нет в листе «Входы и выходы».',
      ),
    ).toBeInTheDocument()
    const apply = within(section).getByRole('button', { name: 'Применить' })
    expect(apply).toBeDisabled()
    await userEvent.click(within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' }))
    await userEvent.click(apply)
    await waitFor(() => expect(sent).toEqual([PREVIEW, `${APPLY}&confirm_removed=${REMOVED_FP}`]))
    // отчёт загрузки — тот же блок
    expect(await screen.findByText('Отчёт сверки процессов: карта.xlsx')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Входы и выходы' })).toHaveTextContent(
      'Добавлено: 3 · обновлено: 0 · удалено: 2',
    )
  })

  it('«Роли»: снимаются только роли — подтверждение удаления называет их', async () => {
    mockApi(importsHandlers('admin'))
    stubUpload(() =>
      importResult(
        true,
        processReport({
          roles: rolesReport({
            sheet: true,
            applied: true,
            removed: 4,
            processes_changed: 1,
            changed: [{ number: '2.2.1', added: 0, removed: 4 }],
          }),
        }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    expect(
      within(section).getByText(
        'Будут сняты роли должностей в процессах: 4 — их нет в листе «Роли».',
      ),
    ).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeDisabled()
    await userEvent.click(within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' }))
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeEnabled()
  })

  it('«Входы и выходы»: удаляются только выходы — карточка подтверждения и счётчики', async () => {
    mockApi(importsHandlers('admin'))
    stubUpload(() =>
      importResult(
        true,
        processReport({
          flows: sheetReport({
            outputs_added: 2,
            outputs_renamed: 1,
            outputs_removed: 3,
            outputs_unused: 4,
            removed_outputs: [
              { id: 11, process_number: '2.2.1' },
              { id: 12, process_number: '2.2.1' },
              { id: 13, process_number: '3.1.1' },
            ],
          }),
        }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    const flows = within(section).getByRole('region', { name: 'Входы и выходы' })
    expect(flows).toHaveTextContent(
      'Выходы: добавлено: 2 · переименовано: 1 · удаляется: 3 · не используется: 4.',
    )
    expect(
      within(within(flows).getByRole('list', { name: 'Процессы с удаляемыми выходами' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2.2.1', '3.1.1'])
    expect(within(section).getByText(/^Будут удалены выходы: 3 —/)).toBeVisible()
    expect(within(section).queryByText(/^Будут удалены связи процессов/)).toBeNull()
    expect(within(section).getByRole('checkbox', { name: 'Подтверждаю удаление' })).toBeVisible()
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeDisabled()
  })

  it('«Входы и выходы»: новые коды ошибок показываются русским текстом', async () => {
    mockApi(importsHandlers('admin'))
    stubUpload(() =>
      importResult(
        true,
        processReport({
          flows: sheetReport({
            applied: false,
            errors: [
              { row: 3, code: 'no_recipient' },
              { row: 4, code: 'pair_mixed' },
              { row: 5, code: 'too_many_outputs' },
              { row: 6, code: 'too_many_outputs_total' },
              { row: 7, code: 'duplicate' },
            ],
          }),
        }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const flows = await screen.findByRole('region', { name: 'Входы и выходы' })
    expect(flows).toHaveTextContent('Нет ни получателя, ни названия выхода')
    expect(flows).toHaveTextContent('У связи уже есть выходы — уберите строку без названия')
    expect(flows).toHaveTextContent('У процесса больше 100 выходов')
    expect(flows).toHaveTextContent('В контуре больше 5000 выходов')
    // повтор — общий код для строк передач и строк выходов
    expect(flows).toHaveTextContent('Такая строка уже есть в листе')
    expect(flows).not.toHaveTextContent('no_recipient')
    expect(flows).not.toHaveTextContent('pair_mixed')
    expect(flows).not.toHaveTextContent('too_many_outputs')
  })

  it('«Входы и выходы»: удаляются и процессы, и связи — в подтверждении названы оба', async () => {
    mockApi(importsHandlers('admin'))
    stubUpload(() =>
      importResult(
        true,
        processReport({
          removed: [{ number: '3.9', name: 'Архивный процесс' }],
          flows: sheetReport({
            removed: 1,
            removed_items: [{ id: 7, source_number: '3.9', target_number: null }],
          }),
        }),
      ),
    )
    renderApp('/developer/imports')
    await upload()
    const section = await screen.findByRole('region', {
      name: 'Предпросмотр загрузки карты процессов',
    })
    expect(within(section).getByText(/^Будут удалены 1 процесс — их нет в файле/)).toBeVisible()
    expect(within(section).getByText(/^Будут удалены связи процессов: 1 —/)).toBeVisible()
    expect(within(section).getByText('3.9 → внешний')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Применить' })).toBeDisabled()
  })

  it('«Скачать шаблон» — текущая карта в формате загрузки', async () => {
    const names = stubDownloads()
    mockApi({
      ...importsHandlers('admin'),
      'GET /processes/export/xlsx': () => file('Карта_процессов-05122026.xlsx'),
    })
    renderApp('/developer/imports')
    const zone = within(await screen.findByRole('region', { name: 'Карта бизнес-процессов' }))
    await userEvent.click(zone.getByRole('button', { name: 'Скачать шаблон' }))
    await waitFor(() => expect(names).toEqual(['Карта_процессов-05122026.xlsx']))
  })
})

describe('карточка процесса на телефоне: вложенный слой «Столбцы»', () => {
  it('в блоке рисков процесса Esc закрывает сначала панель «Столбцы», Tab — внутри неё', async () => {
    viewport(375)
    mockApi({
      ...detailHandlers(testUser('admin', ['developer', 'mc'])),
      'GET /risk/processes': () => json([]),
      'GET /risk/processes/2.2.1/risks?descendants=true': () => json(processPanelFixture(true)),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
    })
    renderApp('/mc/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    const tab = await processTab(card, 'Риски')
    const risks = await within(tab).findByRole('region', { name: 'Риски процесса 2.2.1' })
    const button = (await within(risks).findAllByRole('button', { name: /^Столбцы/ }))[0]
    await userEvent.click(button)
    const panel = screen.getByRole('dialog', { name: 'Столбцы' })
    for (let i = 0; i < 8; i++) {
      await userEvent.tab()
      expect(panel).toContainElement(document.activeElement as HTMLElement)
    }
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Столбцы' })).toBeNull()
    expect(
      screen.getByRole('dialog', { name: processCardName('Технический надзор') }),
    ).toBeInTheDocument()
    expect(button).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: processCardName('Технический надзор') })).toBeNull()
  })
})

// ── Спринт 34: «+» на карте и в перечне, код по карте, компактная карточка (ADR-24) ─────────

/** Подсказки сервера: процессу в типе — свободная буква, подпроцессу — по коду родителя. */
const NEXT: Record<string, { number: string; map_code: string | null }> = {
  '2': { number: '2.3', map_code: 'Б' },
  // тип без подсказки — как в контуре без буквенных кодов
  '3': { number: '3.2', map_code: null },
  '2.1': { number: '2.1.2', map_code: 'Д.1.2' },
  '2.1.1': { number: '2.1.1.2', map_code: 'Д.1.1.2' },
  '2.2': { number: '2.2.2', map_code: null },
}

function indexHandlers(
  posts: unknown[],
  respond?: (body: Record<string, unknown>) => Response | undefined,
  role: 'admin' | 'viewer' = 'admin',
): Handlers {
  const h = editorHandlers(posts, respond)
  for (const [parent, next] of Object.entries(NEXT))
    h[`GET /processes/next-number?parent=${parent}`] = () =>
      json({ parent_number: parent, ...next })
  h['GET /processes/next-number'] = () => json({ parent_number: null, number: '4', map_code: null })
  if (role === 'viewer') h['GET /auth/me'] = () => json(testUser('viewer'))
  return h
}

const node = (number: string) =>
  flatten(processTreeFixture()).find((p) => p.number === number) as ProcessNode
const ADD = /^Добавить (процесс в тип|подпроцесс к) /

describe('индекс процесса: подсказка кода по карте (ADR-24)', () => {
  it('процесс в типе — «Свободная буква», подпроцесс — «По родителю», иначе «укажите вручную»', () => {
    expect(codeHint(null, null)).toBeUndefined()
    // подсказка ещё не пришла
    expect(codeHint(node('2'), undefined)).toBeUndefined()
    expect(codeHint(node('2'), 'Б')).toBe('Свободная буква')
    expect(codeHint(node('2.1'), 'Д.1.2')).toBe('По родителю Д.1')
    // код родителя не по схеме или его нет — префикс по кодам подпроцессов
    expect(codeHint({ ...node('2.2'), map_code: 'Ш / Щ' }, 'Щ.6')).toBe('По кодам подпроцессов')
    expect(codeHint({ ...node('3.1.1'), map_code: null }, 'В.1.4')).toBe('По кодам подпроцессов')
    // подсказки нет, у родителя есть код (и «—») — вручную; нет кода (УК) — без пояснения
    expect(codeHint(node('2.2'), null)).toBe('Код родителя не по схеме — укажите вручную')
    expect(codeHint({ ...node('2.2'), map_code: '—' }, null)).toBe(
      'Код родителя не по схеме — укажите вручную',
    )
    expect(codeHint({ ...node('3.1.1'), map_code: null }, null)).toBeUndefined()
    // тип без подсказки (контур без кодов) — без пояснения
    expect(codeHint(node('1'), null)).toBeUndefined()
    expect(codeHint(node('3'), null)).toBeUndefined()
  })
})

describe('«+» на карте и в перечне (спринт 34)', () => {
  it('admin: «+» в строках перечня и на карте — в шапке типа, заголовке колонки и карточке', async () => {
    mockApi(indexHandlers([]))
    renderApp('/developer/processes')
    const list = await table()
    // по умолчанию раскрыты типы: 3 типа и 4 процесса уровня 1
    expect(within(list).getAllByRole('button', { name: ADD })).toHaveLength(7)
    expect(
      within(rowOf('Основные бизнес-процессы')).getByRole('button', {
        name: 'Добавить процесс в тип «Основные бизнес-процессы»',
      }),
    ).toBeInTheDocument()
    expect(
      within(rowOf('Строительство')).getByRole('button', { name: 'Добавить подпроцесс к 2.2' }),
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    const bands = await screen.findAllByRole('region', { name: /^Полоса/ })
    expect(document.querySelectorAll('[data-add]')).toHaveLength(
      flatten(processTreeFixture()).length,
    )
    expect(
      within(bands[1]).getByRole('button', {
        name: 'Добавить процесс в тип «Основные бизнес-процессы»',
      }),
    ).toBeInTheDocument()
    expect(
      within(bands[1]).getByRole('button', { name: 'Добавить подпроцесс к Д.1 «Девелопмент»' }),
    ).toBeInTheDocument()
    expect(
      within(bands[1]).getByRole('button', {
        name: 'Добавить подпроцесс к Д.9* «Технический надзор»',
      }),
    ).toBeInTheDocument()
    // «+» — отдельная кнопка, не внутри карточки процесса
    expect(tn().querySelector('[data-add]')).toBeNull()
    // «+» левее шеврона и раньше в порядке Tab (колонка и карточка)
    for (const [add, toggle] of [
      ['Добавить подпроцесс к Д.1 «Девелопмент»', 'Показать подробности 2.1'],
      ['Добавить подпроцесс к Д.1.1 «Поиск земельных участков»', 'Показать подробности 2.1.1'],
    ])
      expect(
        within(bands[1])
          .getByRole('button', { name: add })
          .compareDocumentPosition(within(bands[1]).getByRole('button', { name: toggle })) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
  })

  it('гость: «+» нет ни в перечне, ни на карте', async () => {
    mockApi(indexHandlers([], undefined, 'viewer'))
    renderApp('/developer/processes')
    const list = await table()
    expect(within(list).queryAllByRole('button', { name: ADD })).toEqual([])
    await userEvent.click(screen.getByRole('tab', { name: 'Карта' }))
    await screen.findAllByRole('region', { name: /^Полоса/ })
    expect(screen.queryAllByRole('button', { name: ADD })).toEqual([])
    expect(document.querySelector('[data-add]')).toBeNull()
  })

  it('«+» на карте сразу открывает форму с родителем: заголовок, номер, код и пояснение', async () => {
    mockApi(indexHandlers([]))
    await openMap()
    fireEvent.click(
      screen.getByRole('button', { name: 'Добавить процесс в тип «Основные бизнес-процессы»' }),
    )
    let modal = await dialog('Новый процесс в типе «Основные бизнес-процессы»')
    // без окна выбора «Где создать»
    expect(screen.queryByRole('dialog', { name: 'Новый процесс' })).toBeNull()
    let code = within(modal).getByLabelText('Код по карте')
    await waitFor(() => expect(code).toHaveValue('Б'))
    expect(within(modal).getByLabelText('Номер')).toHaveValue('2.3')
    expect(code).toHaveAccessibleDescription('Свободная буква')
    expect(within(modal).queryByLabelText('Тип бизнес-процесса')).toBeNull()
    // подставленные номер и код — не изменение: окно закрывается без вопроса
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // карточка подпроцесса: «+» не открывает саму карточку
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Добавить подпроцесс к Д.1.1 «Поиск земельных участков»',
      }),
    )
    modal = await dialog('Новый подпроцесс · 2.1.1')
    expect(screen.queryByRole('dialog', { name: 'Поиск земельных участков' })).toBeNull()
    code = within(modal).getByLabelText('Код по карте')
    await waitFor(() => expect(code).toHaveValue('Д.1.1.2'))
    expect(code).toHaveAccessibleDescription('По родителю Д.1.1')
    // свой код — без пояснения; вернули подсказку — пояснение снова
    await userEvent.clear(code)
    await userEvent.type(code, 'Х.1')
    expect(code).not.toHaveAccessibleDescription()
    await userEvent.clear(code)
    await userEvent.type(code, 'Д.1.1.2')
    expect(code).toHaveAccessibleDescription('По родителю Д.1.1')
    await userEvent.click(within(modal).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // заголовок колонки — с клавиатуры (Enter и пробел)
    screen.getByRole('button', { name: 'Добавить подпроцесс к Д.1 «Девелопмент»' }).focus()
    await userEvent.keyboard('{Enter}')
    modal = await dialog('Новый подпроцесс · 2.1')
    await waitFor(() => expect(within(modal).getByLabelText('Код по карте')).toHaveValue('Д.1.2'))
    expect(screen.queryByRole('dialog', { name: 'Девелопмент' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    screen
      .getByRole('button', { name: 'Добавить процесс в тип «Основные бизнес-процессы»' })
      .focus()
    await userEvent.keyboard(' ')
    expect(await dialog('Новый процесс в типе «Основные бизнес-процессы»')).toBeInTheDocument()
  })

  it('«+» в перечне: подпроцесс при коде родителя не по схеме — «укажите вручную»; тип без кода — без пояснения', async () => {
    mockApi(indexHandlers([]))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить подпроцесс к 2.2' }))
    let modal = await dialog('Новый подпроцесс · 2.2')
    await waitFor(() => expect(within(modal).getByLabelText('Номер')).toHaveValue('2.2.2'))
    let code = within(modal).getByLabelText('Код по карте')
    expect(code).toHaveValue('')
    expect(code).toHaveAccessibleDescription('Код родителя не по схеме — укажите вручную')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Добавить процесс в тип «Обеспечивающие бизнес-процессы»',
      }),
    )
    modal = await dialog('Новый процесс в типе «Обеспечивающие бизнес-процессы»')
    await waitFor(() => expect(within(modal).getByLabelText('Номер')).toHaveValue('3.2'))
    code = within(modal).getByLabelText('Код по карте')
    expect(code).toHaveValue('')
    expect(code).not.toHaveAccessibleDescription()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // панель: «Новый тип (полоса карты)» — заголовок «Новый тип», код не подсказывается
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    await userEvent.click(
      within(await dialog('Новый процесс')).getByRole('button', { name: 'Далее' }),
    )
    modal = await dialog('Новый тип')
    await waitFor(() => expect(within(modal).getByLabelText('Номер')).toHaveValue('4'))
    expect(within(modal).getByLabelText('Код по карте')).not.toHaveAccessibleDescription()
    expect(within(modal).getByLabelText('Тип бизнес-процесса')).toBeInTheDocument()
  })

  it('POST: код не трогали — ключа нет; изменён — значение; очищен — null', async () => {
    const posts: unknown[] = []
    mockApi(indexHandlers(posts))
    renderApp('/developer/processes')
    await table()
    const create = async (
      button: string,
      title: string,
      name: string,
      { code, number }: { code?: string; number?: string } = {},
    ) => {
      await userEvent.click(screen.getByRole('button', { name: button }))
      const modal = await dialog(title)
      const form = within(modal).getByRole('form', { name: 'Новый процесс' })
      await waitFor(() => expect(within(form).getByLabelText('Номер')).not.toHaveValue(''))
      await waitFor(() => expect(within(form).getByLabelText('Код по карте')).not.toHaveValue(''))
      await userEvent.type(within(form).getByLabelText('Название'), name)
      if (number) {
        await userEvent.clear(within(form).getByLabelText('Номер'))
        await userEvent.type(within(form).getByLabelText('Номер'), number)
      }
      if (code !== undefined) {
        await userEvent.clear(within(form).getByLabelText('Код по карте'))
        if (code) await userEvent.type(within(form).getByLabelText('Код по карте'), code)
      }
      await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
      const card = await processCard(name)
      await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку процесса' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    const typeButton = 'Добавить процесс в тип «Основные бизнес-процессы»'
    const inType = 'Новый процесс в типе «Основные бизнес-процессы»'
    await create(typeButton, inType, 'Сервис')
    await create('Добавить подпроцесс к 2.1', 'Новый подпроцесс · 2.1', 'Аренда', {
      code: '  Д.1.7 ',
    })
    await create(typeButton, inType, 'Ремонт', { code: '', number: '2.4' })
    expect(posts).toEqual([
      { name: 'Сервис', parent_number: '2', number: '2.3', business_unit: 'Застройщик' },
      {
        name: 'Аренда',
        parent_number: '2.1',
        number: '2.1.2',
        business_unit: 'Застройщик',
        map_code: 'Д.1.7',
      },
      {
        name: 'Ремонт',
        parent_number: '2',
        number: '2.4',
        business_unit: 'Застройщик',
        map_code: null,
      },
    ])
  })

  it('409 «Код … уже у процесса …» — ошибка под «Код по карте» при создании и правке', async () => {
    const posts: unknown[] = []
    const taken = 'Код Д.1 уже у процесса 2.1'
    mockApi(
      indexHandlers(posts, (body) => (body.map_code === 'Д.1' ? problem(409, taken) : undefined)),
    )
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить подпроцесс к 2.2' }))
    const modal = await dialog('Новый подпроцесс · 2.2')
    const form = within(modal).getByRole('form', { name: 'Новый процесс' })
    const code = within(form).getByLabelText('Код по карте')
    await userEvent.type(within(form).getByLabelText('Название'), 'Приёмка работ')
    await userEvent.type(code, 'Д.1')
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    await waitFor(() => expect(code).toHaveAttribute('aria-invalid', 'true'))
    // свой код — пояснение к подсказке скрыто, под полем только ошибка
    expect(code).toHaveAccessibleDescription(taken)
    expect(code).toHaveFocus()
    // текст — только под полем, общей ошибки формы нет
    expect(within(form).getAllByText(taken)).toHaveLength(1)
    expect(within(form).getByRole('alert')).toHaveTextContent(taken)
    // правка поля снимает ошибку; другой код — процесс создан
    await userEvent.type(code, '2')
    await waitFor(() => expect(code).not.toHaveAttribute('aria-invalid'))
    await userEvent.click(within(form).getByRole('button', { name: 'Создать процесс' }))
    expect(await processCard('Приёмка работ')).toBeInTheDocument()
    expect(posts.map((b) => (b as { map_code?: string }).map_code)).toEqual(['Д.1', 'Д.12'])
  })

  it('правка: 409 по коду — под полем, прочие ошибки — под формой', async () => {
    let status = 409
    mockApi(
      cardHandlers('admin', undefined, {
        'PATCH /processes/2.2.1': () =>
          status === 409 ? problem(409, 'Код Д.1 уже у процесса 2.1') : problem(403, 'Нет прав'),
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    const code = within(form).getByLabelText('Код по карте')
    await userEvent.clear(code)
    await userEvent.type(code, 'Д.1')
    await userEvent.click(saveButton())
    await waitFor(() => expect(code).toHaveAccessibleDescription('Код Д.1 уже у процесса 2.1'))
    expect(within(form).getAllByRole('alert')).toHaveLength(1)

    status = 403
    await userEvent.type(code, '0')
    await userEvent.click(saveButton())
    expect(
      await within(form).findByText(
        'Недостаточно прав: изменять данные могут администратор и пользователь.',
      ),
    ).toBeInTheDocument()
    expect(code).not.toHaveAttribute('aria-invalid')
  })
})

describe('компактная карточка и форма (спринт 34)', () => {
  it('«Основное» — блоки сеткой по порядку, тексты на всю ширину; должности ФМ — владельцы и участники рядом', async () => {
    mockApi({
      ...cardHandlers('viewer'),
      'GET /processes/2.2.1/positions': () =>
        json([
          {
            key: 'tn-chief',
            name: 'Главный инженер',
            department: 'ТН',
            block: null,
            role: 'owner',
          },
          {
            key: 'tn-lead',
            name: 'Руководитель',
            department: 'ТН',
            block: 'А',
            role: 'participant',
          },
        ]),
    })
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    // «Общие сведения» и «Роли» — свои сетки (спринт 51); номер, код и уровень ИТ — не здесь
    const grid = within(main).getByRole('region', { name: 'Общие сведения' }).querySelector('dl')
    expect(
      [...(grid as HTMLElement).querySelectorAll(':scope > div > dt')].map((dt) => dt.textContent),
    ).toEqual([
      'Тип бизнес-процесса',
      'Бизнес-юнит',
      'Ответственное подразделение',
      'Направление',
      'Нормативный срок',
      'Триггер',
      'Примечание',
    ])
    const wide = (label: string) =>
      (within(main).getByText(label, { selector: 'dt' }).parentElement as HTMLElement).className
    expect(wide('Триггер')).toMatch(/fieldWide/)
    expect(wide('Примечание')).toMatch(/fieldWide/)
    expect(wide('Методолог')).not.toMatch(/fieldWide/)
    const positions = within(main).getByRole('region', { name: 'По функциональной матрице' })
    const owners = await within(positions).findByRole('list', { name: 'Владельцы' })
    const members = within(positions).getByRole('list', { name: 'Участники' })
    // две группы — соседние ячейки одной сетки
    expect(owners.closest('dl')).toBe(members.closest('dl'))
    expect(owners.closest('dl')?.className).toMatch(/posGrid/)
  })

  it('форма: строки сетки — номер, код и тип; подразделения; роли с «Выбрать»; ИТ и срок с единицей', async () => {
    mockApi(indexHandlers([]))
    renderApp('/developer/processes')
    await table()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить процесс' }))
    await userEvent.click(
      within(await dialog('Новый процесс')).getByRole('button', { name: 'Далее' }),
    )
    const form = within(await dialog('Новый тип')).getByRole('form', { name: 'Новый процесс' })
    const row = (label: string) => {
      const field = within(form).queryByLabelText(label)
      return field
        ? field.closest('[class*="formGrid"]')
        : within(form).getByRole('group', { name: label }).parentElement
    }
    const sameRow = (labels: string[]) => {
      const rows = labels.map(row)
      expect(rows[0]).not.toBeNull()
      for (const r of rows) expect(r).toBe(rows[0])
    }
    sameRow(['Номер', 'Код по карте', 'Тип бизнес-процесса'])
    sameRow(['Бизнес-юнит', 'Ответственное подразделение', 'Направление'])
    sameRow(['Владелец', 'Менеджер', 'Методолог'])
    sameRow(['Уровень обеспечения ИТ (из файла)', 'Нормативный срок', 'Единица срока'])
    const owner = within(form).getByRole('group', { name: 'Владелец' })
    expect(
      within(owner).getByRole('button', { name: 'Выбрать из структуры: Владелец' }),
    ).toHaveTextContent('Выбрать')
    expect(within(form).getByLabelText('Триггер')).toHaveAttribute('rows', '2')
    expect(within(form).getByLabelText('Примечание')).toHaveAttribute('rows', '2')
  })

  it('правка: код — в строке названия; роли и срок — те же строки сетки', async () => {
    mockApi(cardHandlers('admin'))
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    const name = within(form).getByLabelText('Название')
    const code = within(form).getByLabelText('Код по карте')
    expect(name.closest('[class*="formGrid"]')).toBe(code.closest('[class*="formGrid"]'))
    expect(within(form).getByLabelText('Нормативный срок').closest('[class*="formGrid"]')).toBe(
      within(form).getByLabelText('Единица срока').closest('[class*="formGrid"]'),
    )
  })

  it('«Зрелость» и «ИТ»: оценка и форма рядом, история — последние 3 и «Показать все (N)»', async () => {
    const maturity = [1, 2, 3, 4].map((level, i) => ({
      number: '2.2.1',
      level,
      level_name: `Уровень ${level}`,
      comment: `Оценка ${i + 1}`,
      assessed_by: 'hr.lead',
      assessed_at: `2026-0${i + 6}-01T10:00:00+03:00`,
    }))
    const it = [1, 2, 3, 4].map((automation, i) => ({
      number: '2.2.1',
      automation,
      automation_name: `Уровень ${automation}`,
      zone: 'low',
      comment: `ИТ-оценка ${i + 1}`,
      assessed_by: 'hr.lead',
      assessed_at: `2026-0${i + 6}-01T10:00:00+03:00`,
    }))
    mockApi(
      cardHandlers('admin', undefined, {
        'GET /processes/2.2.1/maturity/history': () => json(maturity),
        'GET /processes/2.2.1/it/history': () => json(it),
        'GET /maturity/it/levels': () => json({ intro: '', levels: [], zones: [] }),
        'GET /it-systems': () => json([]),
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    const card = await processCard('Технический надзор')
    // формы оценок — в режиме правки карточки (ADR-40)
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    for (const [tab, region, formName, historyName] of [
      ['Зрелость', 'Зрелость', 'Оценка зрелости', 'История оценок'],
      ['ИТ', 'ИТ-обеспечение', 'ИТ-оценка', 'История ИТ-оценок'],
    ]) {
      const panel = await processTab(card, tab)
      const block = within(panel).getByRole('region', { name: region })
      const form = await within(block).findByRole('form', { name: formName })
      const history = within(block).getByRole('region', { name: historyName })
      // форма и история — соседние ячейки сетки блока (не вложены друг в друга)
      expect(form.parentElement?.parentElement).toBe(history.parentElement?.parentElement)
      expect(form.parentElement?.className).toMatch(/assessForm/)
      expect(within(history).getAllByRole('listitem')).toHaveLength(3)
      await userEvent.click(within(history).getByRole('button', { name: 'Показать все (4)' }))
      expect(within(history).getAllByRole('listitem')).toHaveLength(4)
    }
  })
})

/** Процесс режима правки (спринт 51, ADR-40): 1.1.1 → «Ф.1 Синт-процесс». */
const SYNT = '1.1.1'
const SYNT_NAME = 'Ф.1 Синт-процесс'
const EMPTY_MODEL = {
  flows: [],
  outputs: [],
  artifacts: [],
  parties: [],
  control_points: [],
  process_points: [],
  conditions: [],
  process_conditions: [],
  scenarios: [],
}
/** Кнопки правки во вкладках: «Входы и выходы», «Документы», «Зрелость», «ИТ». */
const TAB_EDITS: Array<[string, string[]]> = [
  ['Входы и выходы', ['+ Выход', 'Изменить точки', 'Изменить условия']],
  ['Документы', ['Добавить ссылку']],
  ['Зрелость', ['Сохранить оценку']],
  ['ИТ', ['Сохранить ИТ-оценку']],
]

function syntTree(extra: Partial<ProcessNode> = {}): ProcessNode[] {
  const tree = withDetails(processTreeFixture())
  Object.assign(flatten(tree).find((p) => p.number === SYNT) ?? {}, {
    name: 'Синт-процесс',
    map_code: 'Ф.1',
    note: 'Синт-примечание',
    ...extra,
  })
  return tree
}

/** Карточка 1.1.1: все вкладки; PATCH меняет процесс в дереве (как сервер). */
function modeHandlers(
  role: 'admin' | 'calc_user' | 'viewer' = 'admin',
  { tree = syntTree(), patches = [] as unknown[], extra = {} as Handlers } = {},
): Handlers {
  const node = () => flatten(tree).find((p) => p.number === SYNT) as ProcessNode
  return {
    'GET /auth/me': () => json(testUser(role)),
    'GET /processes/tree': () => json(tree),
    [`GET /processes/${SYNT}`]: () => json(node()),
    [`GET /processes/${SYNT}/positions`]: () => json([]),
    [`GET /processes/${SYNT}/history`]: () => json([]),
    [`GET /processes/${SYNT}/links`]: () => json([]),
    [`GET /processes/${SYNT}/maturity/history`]: () => json([]),
    [`GET /processes/${SYNT}/it/history`]: () => json([]),
    'GET /maturity/levels': () => json([]),
    'GET /maturity/it/levels': () => json({ intro: '', levels: [], zones: [] }),
    'GET /it-systems': () => json([]),
    'GET /process-model': () => json(EMPTY_MODEL),
    'GET /risk/processes': () => json([]),
    [`PATCH /processes/${SYNT}`]: (init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      patches.push(body)
      Object.assign(node(), body)
      return json(node())
    },
    ...extra,
  }
}

async function openSynt(edit = false) {
  renderApp(`/developer/processes?process=${SYNT}`)
  const card = await processCard(SYNT_NAME)
  if (edit) await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
  return card
}
const mainForm = (card: HTMLElement) => within(card).getByRole('form', { name: 'Правка процесса' })
const footer = (card: HTMLElement, name: string) => within(card).getByRole('button', { name })

describe('карточка процесса: режим правки (спринт 51, ADR-40)', () => {
  it('view mode has no edit controls', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt()
    for (const [tab, buttons] of TAB_EDITS) {
      const panel = await processTab(card, tab)
      // вкладка дочиталась: зрелость и ИТ — по региону, остальные — по разделу
      if (tab === 'Входы и выходы')
        await within(panel).findByRole('region', { name: 'Входы и выходы' })
      if (tab === 'Документы')
        await within(panel).findByRole('region', { name: 'Документы и схемы' })
      if (tab === 'Зрелость' || tab === 'ИТ') await within(panel).findAllByRole('region')
      for (const name of buttons) expect(within(panel).queryByRole('button', { name })).toBeNull()
      if (tab === 'Документы')
        expect(within(panel).queryByRole('form', { name: 'Добавить ссылку' })).toBeNull()
      if (tab === 'Входы и выходы') {
        // навигация остаётся
        expect(within(panel).getByRole('button', { name: 'Справочник точек' })).toBeVisible()
        expect(within(panel).getByRole('button', { name: 'Условия' })).toBeVisible()
      }
    }
    for (const name of [
      'Удалить',
      'Добавить подпроцесс',
      'Редактировать',
      'Закрыть карточку процесса',
    ])
      expect(footer(card, name)).toBeInTheDocument()
  })

  it('edit mode enables all tabs', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt(true)
    expect(footer(card, 'Готово')).toBeEnabled()
    // без изменений «Отмена» и «Сохранить» недоступны
    for (const name of ['Отмена', 'Сохранить']) expect(footer(card, name)).toBeDisabled()
    for (const name of ['Удалить', 'Добавить подпроцесс', 'Редактировать'])
      expect(within(card).queryByRole('button', { name })).toBeNull()
    // вкладки остаются, по ним можно переходить
    expect(within(card).getByRole('tablist')).toBeInTheDocument()
    for (const [tab, buttons] of TAB_EDITS) {
      const panel = await processTab(card, tab)
      for (const name of buttons)
        expect(await within(panel).findByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('keeps main draft across tabs', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt(true)
    const note = within(mainForm(card)).getByLabelText('Примечание')
    await userEvent.type(note, ' и черновик')
    await processTab(card, 'Документы')
    expect(within(card).queryByRole('form', { name: 'Правка процесса' })).toBeNull()
    await processTab(card, 'Основное')
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue(
      'Синт-примечание и черновик',
    )
    expect(footer(card, 'Сохранить')).toBeEnabled()
  })

  it('keeps main draft after flow change', async () => {
    const tree = syntTree()
    let posted = false
    const fetchMock = mockApi(
      modeHandlers('admin', {
        tree,
        extra: {
          // после записи выхода сервер отдаёт процесс с другим примечанием
          'GET /processes/tree': () => {
            if (posted)
              Object.assign(flatten(tree).find((p) => p.number === SYNT) ?? {}, {
                note: 'Синт-примечание с сервера',
              })
            return json(tree)
          },
          'POST /process-model/outputs': (init?: RequestInit) => {
            posted = true
            const body = JSON.parse(String(init?.body)) as { name: string }
            return json({ id: 50, process_number: SYNT, name: body.name, sort: 1 }, 201)
          },
        },
      }),
    )
    const card = await openSynt(true)
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    const flows = await processTab(card, 'Входы и выходы')
    await userEvent.click(await within(flows).findByRole('button', { name: '+ Выход' }))
    const modal = await screen.findByRole('dialog', { name: `Новый выход · ${SYNT}` })
    await userEvent.type(within(modal).getByLabelText('Название'), 'Синт-выход')
    const treeCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/processes/tree')).length
    const before = treeCalls()
    await userEvent.click(within(modal).getByRole('button', { name: 'Добавить' }))
    expect(await screen.findByText('Выход добавлен')).toBeInTheDocument()
    await waitFor(() => expect(treeCalls()).toBeGreaterThan(before))
    await processTab(card, 'Основное')
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue(
      'Синт-примечание и черновик',
    )
  })

  it('save stays in edit mode', async () => {
    const patches: unknown[] = []
    mockApi(modeHandlers('admin', { patches }))
    const card = await openSynt(true)
    const note = within(mainForm(card)).getByLabelText('Примечание')
    await userEvent.clear(note)
    await userEvent.type(note, 'Синт-новое примечание')
    await userEvent.click(footer(card, 'Сохранить'))
    await waitFor(() => expect(patches).toEqual([{ note: 'Синт-новое примечание' }]))
    expect(await screen.findByText('Процесс сохранён')).toBeInTheDocument()
    // режим правки остаётся, сохранённое — новая исходная точка
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue('Синт-новое примечание')
    await waitFor(() => expect(footer(card, 'Сохранить')).toBeDisabled())
    expect(footer(card, 'Готово')).toBeInTheDocument()
  })

  it('cancel resets main fields', async () => {
    const patches: unknown[] = []
    mockApi(modeHandlers('admin', { patches }))
    const card = await openSynt(true)
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    expect(footer(card, 'Сохранить')).toBeEnabled()
    await userEvent.click(footer(card, 'Отмена'))
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue('Синт-примечание')
    expect(footer(card, 'Сохранить')).toBeDisabled()
    expect(patches).toEqual([])
  })

  it('done with draft asks to confirm', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt(true)
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    await userEvent.click(footer(card, 'Готово'))
    // окно карточки не закрывается — заголовок о выходе из правки
    const confirm = await screen.findByRole('dialog', { name: 'Выйти из правки без сохранения?' })
    expect(screen.queryByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeNull()
    await userEvent.click(within(confirm).getByRole('button', { name: 'Продолжить правку' }))
    expect(screen.queryByRole('dialog', { name: 'Выйти из правки без сохранения?' })).toBeNull()
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue(
      'Синт-примечание и черновик',
    )
    // отказ от черновика — «Выйти без сохранения»: просмотр, карточка открыта
    await userEvent.click(footer(card, 'Готово'))
    const leave = await screen.findByRole('dialog', { name: 'Выйти из правки без сохранения?' })
    expect(within(leave).queryByRole('button', { name: 'Закрыть без сохранения' })).toBeNull()
    await userEvent.click(within(leave).getByRole('button', { name: 'Выйти без сохранения' }))
    expect(await processCard(SYNT_NAME)).toBeInTheDocument()
    expect(footer(card, 'Редактировать')).toBeInTheDocument()
    // фокус не теряется: подвал сменился, фокус — на «Редактировать»
    await waitFor(() => expect(footer(card, 'Редактировать')).toHaveFocus())
    expect(within(card).queryByRole('form', { name: 'Правка процесса' })).toBeNull()

    // без черновика «Готово» — сразу просмотр
    await userEvent.click(footer(card, 'Редактировать'))
    await userEvent.click(footer(card, 'Готово'))
    expect(screen.queryByRole('dialog', { name: 'Выйти из правки без сохранения?' })).toBeNull()
    expect(footer(card, 'Редактировать')).toBeInTheDocument()
  })

  it('focus follows mode switch', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt()
    // Enter на кнопке подвала: кнопка исчезает вместе с режимом — фокус на кнопку нового режима
    footer(card, 'Редактировать').focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(footer(card, 'Готово')).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(footer(card, 'Редактировать')).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
  })

  it('escape in edit with draft asks to confirm', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt(true)
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    // черновик живёт и на другой вкладке: Esc оттуда — тоже подтверждение
    await processTab(card, 'Документы')
    await userEvent.keyboard('{Escape}')
    const confirm = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Продолжить правку' }))
    // клик по фону — то же подтверждение, прежний заголовок закрытия окна
    fireEvent.click(card.parentElement as HTMLElement)
    expect(await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Выйти из правки без сохранения?' })).toBeNull()
    await userEvent.click(
      within(screen.getByRole('dialog', { name: 'Закрыть без сохранения?' })).getByRole('button', {
        name: 'Закрыть без сохранения',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('guest sees no edit', async () => {
    mockApi(modeHandlers('viewer'))
    const card = await openSynt()
    for (const name of ['Редактировать', 'Удалить', 'Добавить подпроцесс'])
      expect(within(card).queryByRole('button', { name })).toBeNull()
    for (const [tab, buttons] of TAB_EDITS) {
      const panel = await processTab(card, tab)
      if (tab === 'Входы и выходы')
        await within(panel).findByRole('region', { name: 'Входы и выходы' })
      if (tab === 'Документы')
        await within(panel).findByRole('region', { name: 'Документы и схемы' })
      for (const name of buttons) expect(within(panel).queryByRole('button', { name })).toBeNull()
    }
  })

  it('title has map index', async () => {
    mockApi(modeHandlers('viewer'))
    const card = await openSynt()
    expect(screen.getByRole('dialog', { name: SYNT_NAME })).toBe(card)
    const title = within(card).getByRole('heading', { level: 2 })
    expect(title).toHaveTextContent(SYNT_NAME)
    // индекс приглушён и стоит перед названием в том же заголовке
    expect(within(title).getByText('Ф.1').className).toMatch(/titlePrefix/)
    expect(card).not.toHaveTextContent('№')
  })

  it('title without map index is the name', async () => {
    mockApi(modeHandlers('viewer', { tree: syntTree({ map_code: null }) }))
    renderApp(`/developer/processes?process=${SYNT}`)
    expect(await screen.findByRole('dialog', { name: 'Синт-процесс' })).toBeInTheDocument()
  })

  it('main tab blocks', async () => {
    mockApi(
      modeHandlers('viewer', {
        extra: {
          [`GET /processes/${SYNT}/positions`]: () =>
            json([
              {
                key: 'synt-1',
                name: 'Синт-руководитель',
                department: 'ТН',
                block: null,
                role: 'owner',
              },
            ]),
        },
      }),
    )
    const card = await openSynt()
    const main = within(card).getByRole('tabpanel', { name: 'Основное' })
    expect(
      within(main)
        .getAllByRole('region')
        .map((r) => r.getAttribute('aria-label')),
    ).toEqual(['Общие сведения', 'Роли', 'По функциональной матрице'])
    const terms = (name: string) =>
      [...within(main).getByRole('region', { name }).querySelectorAll('dt')]
        .map((dt) => dt.textContent)
        .filter((t) => t !== 'Владельцы' && t !== 'Участники')
    expect(terms('Общие сведения')).toEqual([
      'Тип бизнес-процесса',
      'Бизнес-юнит',
      'Ответственное подразделение',
      'Направление',
      'Нормативный срок',
      'Триггер',
      'Примечание',
    ])
    expect(terms('Роли')).toEqual(['Владелец', 'Менеджер', 'Методолог'])
    const matrix = within(main).getByRole('region', { name: 'По функциональной матрице' })
    // подблок — внутри «Ролей»
    expect(within(main).getByRole('region', { name: 'Роли' })).toContainElement(matrix)
    expect(matrix).toHaveTextContent(
      'Должности, у которых процесс записан в функциональной матрице',
    )
    expect(await within(matrix).findByRole('link', { name: 'Синт-руководитель' })).toBeVisible()
    expect(within(main).getByText('Номер процесса 1.1.1')).toBeInTheDocument()
    expect(main).not.toHaveTextContent('Уровень обеспечения ИТ')
    expect(main).not.toHaveTextContent('№ БП')
    expect(main).not.toHaveTextContent('Ф.1')
  })
})

describe('карточка процесса: подвал правки (спринт 52)', () => {
  it('сохранение в пути: «Сохраняется…», кнопки подвала заблокированы', async () => {
    mockApi(
      modeHandlers('admin', {
        extra: { [`PATCH /processes/${SYNT}`]: () => new Promise<Response>(() => {}) },
      }),
    )
    const card = await openSynt(true)
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    await userEvent.click(footer(card, 'Сохранить'))
    const saving = await within(card).findByRole('button', { name: 'Сохраняется…' })
    expect(saving).toBeDisabled()
    expect(footer(card, 'Отмена')).toBeDisabled()
    expect(footer(card, 'Готово')).toBeDisabled()
    // введённое остаётся на месте
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue(
      'Синт-примечание и черновик',
    )
  })

  it('«Отмена» доступна только при изменениях', async () => {
    mockApi(modeHandlers('admin'))
    const card = await openSynt(true)
    expect(footer(card, 'Отмена')).toBeDisabled()
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    expect(footer(card, 'Отмена')).toBeEnabled()
    await userEvent.click(footer(card, 'Отмена'))
    expect(footer(card, 'Отмена')).toBeDisabled()
  })

  it('пометки «уточнить» — только поля, видимые в режиме: «Уровень ИТ» только в правке', async () => {
    mockApi(modeHandlers('admin', { tree: syntTree({ clarify_fields: ['it_level', 'note'] }) }))
    const card = await openSynt()
    expect(within(card).getByText('Пометки «уточнить»: Примечание')).toBeInTheDocument()
    await userEvent.click(footer(card, 'Редактировать'))
    expect(
      within(card).getByText('Пометки «уточнить»: Уровень обеспечения ИТ, Примечание'),
    ).toBeInTheDocument()
    await userEvent.click(footer(card, 'Готово'))
    expect(within(card).getByText('Пометки «уточнить»: Примечание')).toBeInTheDocument()
  })

  it('пометка только по полю вне просмотра — строки пометок нет', async () => {
    mockApi(modeHandlers('viewer', { tree: syntTree({ clarify_fields: ['it_level'] }) }))
    const card = await openSynt()
    expect(within(card).queryByText(/Пометки «уточнить»/)).toBeNull()
  })
})

describe('карточка процесса: черновик и ссылки вкладок (спринт 51, ADR-40)', () => {
  it('ссылка «Риски» с черновиком — только после подтверждения', async () => {
    const panel = (url: string) => () => json(processPanelFixture(url.endsWith('=true')))
    mockApi(
      modeHandlers('admin', {
        extra: {
          'GET /auth/me': () => json(testUser('admin', ['developer', 'mc'])),
          [`GET /risk/processes/${SYNT}/risks`]: panel(''),
          [`GET /risk/processes/${SYNT}/risks?descendants=true`]: panel('=true'),
        },
      }),
    )
    renderApp(`/mc/processes?process=${SYNT}`)
    const card = await processCard(SYNT_NAME)
    await userEvent.click(within(card).getByRole('button', { name: 'Редактировать' }))
    await userEvent.type(within(mainForm(card)).getByLabelText('Примечание'), ' и черновик')
    const follow = async () => {
      const risks = await processTab(card, 'Риски')
      await userEvent.click(
        await within(risks).findByRole('link', { name: 'Открыть в реестре рисков' }),
      )
      return screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    }

    // «Продолжить правку»: страница не сменилась, черновик на месте
    await userEvent.click(within(await follow()).getByRole('button', { name: 'Продолжить правку' }))
    expect(screen.getByRole('dialog', { name: processCardName(SYNT_NAME) })).toBe(card)
    await processTab(card, 'Основное')
    expect(within(mainForm(card)).getByLabelText('Примечание')).toHaveValue(
      'Синт-примечание и черновик',
    )

    // отказ от черновика — переход по ссылке: карточка закрывается вместе со страницей
    await userEvent.click(
      within(await follow()).getByRole('button', { name: 'Закрыть без сохранения' }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: processCardName(SYNT_NAME) })).toBeNull(),
    )
  })
})

describe('карточка процесса: подразделение и бизнес-юнит из справочника расчёта', () => {
  const UNIT_TREE = [
    { name: 'Синт-БЮ 1', units: ['Синт-отдел А', 'Синт-отдел Б'] },
    { name: 'Синт-БЮ 2', units: ['Синт-отдел А'] },
  ].map((b, bi) => ({
    business_unit: { id: bi + 1, name: b.name },
    fact_total: 0,
    subdivisions: b.units.map((name, si) => ({
      id: (bi + 1) * 10 + si,
      name,
      fact_total: 0,
      positions: [],
    })),
  }))

  async function openUnits(
    unit: { business_unit?: string; responsible_unit?: string },
    structure: unknown[] = UNIT_TREE,
  ) {
    const sent: unknown[] = []
    const tree = withDetails(processTreeFixture())
    Object.assign(flatten(tree).find((p) => p.number === '2.2.1') ?? {}, unit)
    mockApi(
      cardHandlers('admin', (body) => sent.push(body), {
        'GET /processes/tree': () => json(tree),
        'GET /structure/tree': () => json(structure),
      }),
    )
    renderApp('/developer/processes?process=2.2.1')
    const { form } = await openEdit()
    return { form, sent }
  }
  const unitSelect = (form: HTMLElement) =>
    within(form).findByLabelText('Ответственное подразделение')
  const buSelect = (form: HTMLElement) => within(form).findByLabelText('Бизнес-юнит')

  it('выбор подразделения подставляет бизнес-юнит', async () => {
    const { form, sent } = await openUnits({ business_unit: '', responsible_unit: '' })
    await userEvent.selectOptions(await unitSelect(form), 'Синт-отдел Б')
    expect(await buSelect(form)).toHaveValue('Синт-БЮ 1')
    await userEvent.click(saveButton())
    await waitFor(() =>
      expect(sent).toEqual([{ business_unit: 'Синт-БЮ 1', responsible_unit: 'Синт-отдел Б' }]),
    )
  })

  it('одноимённое подразделение — бизнес-юнит своей ветки', async () => {
    const { form } = await openUnits({ business_unit: '', responsible_unit: '' })
    const unit = await unitSelect(form)
    const second = within(unit)
      .getAllByRole('option', { name: 'Синт-отдел А' })
      .find((o) => o.parentElement?.getAttribute('label') === 'Синт-БЮ 2')
    await userEvent.selectOptions(unit, second as HTMLElement)
    expect(await buSelect(form)).toHaveValue('Синт-БЮ 2')
    expect(unit).toHaveDisplayValue('Синт-отдел А')
  })

  it('смена бизнес-юнита очищает чужое подразделение', async () => {
    const { form } = await openUnits({
      business_unit: 'Синт-БЮ 1',
      responsible_unit: 'Синт-отдел Б',
    })
    await userEvent.selectOptions(await buSelect(form), 'Синт-БЮ 2')
    expect(await unitSelect(form)).toHaveValue('')
  })

  it('текст не из справочника сохраняется и помечен', async () => {
    const { form, sent } = await openUnits({
      business_unit: 'Синт-БЮ 1',
      responsible_unit: 'Синт-старый отдел',
    })
    expect(await unitSelect(form)).toHaveDisplayValue('Синт-старый отдел')
    expect(within(form).getByText('Нет в справочнике — выберите из списка')).toBeVisible()
    await userEvent.type(within(form).getByLabelText('Примечание'), ' и т')
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('responsible_unit')
  })

  it('подразделение из другого бизнес-юнита — своя подсказка, текст сохраняется', async () => {
    const { form, sent } = await openUnits({
      business_unit: 'Синт-БЮ 2',
      responsible_unit: 'Синт-отдел Б',
    })
    expect(await unitSelect(form)).toHaveDisplayValue('Синт-отдел Б')
    expect(
      within(form).getByText('Подразделение из другого бизнес-юнита — выберите из списка'),
    ).toBeVisible()
    expect(within(form).queryByText('Нет в справочнике — выберите из списка')).toBeNull()
    // ничего не записано, пока пользователь не выберет
    await userEvent.type(within(form).getByLabelText('Примечание'), ' и т')
    await userEvent.click(saveButton())
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('responsible_unit')
    expect(sent[0]).not.toHaveProperty('business_unit')
  })

  it('смена бизнес-юнита не очищает подразделение, которого нет в справочнике', async () => {
    const { form } = await openUnits({
      business_unit: 'Синт-БЮ 1',
      responsible_unit: 'Синт-старый отдел',
    })
    await userEvent.selectOptions(await buSelect(form), 'Синт-БЮ 2')
    expect(await unitSelect(form)).toHaveDisplayValue('Синт-старый отдел')
  })

  it('с ошибкой проверки поле описано её id, вместе с подсказкой', async () => {
    const { form } = await openUnits({ business_unit: 'Синт-' + 'я'.repeat(200) })
    await userEvent.type(within(form).getByLabelText('Примечание'), ' и т')
    await userEvent.click(saveButton())
    const select = await buSelect(form)
    const error = await within(form).findByRole('alert')
    expect(select).toHaveAttribute('aria-invalid', 'true')
    const ids = (select.getAttribute('aria-describedby') ?? '').split(' ')
    expect(ids).toContain(error.id)
    expect(ids).toHaveLength(2)
    expect(document.getElementById(ids.find((i) => i !== error.id) ?? '')).toHaveTextContent(
      'Нет в справочнике',
    )
  })

  it('пустой справочник — текстовые поля', async () => {
    const { form } = await openUnits({ responsible_unit: 'Синт-старый отдел' }, [])
    await waitFor(() => expect(within(form).getByLabelText('Бизнес-юнит').tagName).toBe('INPUT'))
    expect(within(form).getByLabelText('Ответственное подразделение')).toHaveValue(
      'Синт-старый отдел',
    )
  })
})
