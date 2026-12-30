import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import {
  exportGridPdf,
  exportRaciPdf,
  type GridPdfInput,
} from '../src/features/process-model/pdf/exportViewPdf'
import { gateTitle, LETTERS, stageTitle } from '../src/features/process-model/raci'
import { toTree } from './fixtures/processes'
import { conditionsFixture, processConditionsRow, scenariosFixture } from './fixtures/scenario'
import {
  demoSizeView,
  developerView,
  gridInput,
  largeView,
  matrixOf,
  type Cut,
} from './fixtures/viewPdf'
import { ownerKey } from './fixtures/stageGrid'
import { json, mockApi, testUser } from './helpers'

/**
 * PDF сетки «Этапы и гейты» и матрицы RACI (спринт 62, ADR-47, ADR-48): листы, колонтитул, легенда,
 * таблицы; окно выгрузки, занятая кнопка, ошибка. jsPDF и svg2pdf подменены: записываются разметка
 * листов и тексты колонтитула. Данные — «Синт-…».
 */
const pdf = vi.hoisted(() => {
  const state = {
    sheets: [] as string[],
    texts: [] as string[],
    saved: [] as string[],
    papers: [] as string[],
    titles: [] as string[],
    /** ждать перед созданием файла; отказ — ошибка построения */
    gate: Promise.resolve() as Promise<void>,
  }
  const target: Record<string, unknown> = {
    internal: { pageSize: { getWidth: () => 1190.55, getHeight: () => 841.89 } },
    save: (name: string) => void state.saved.push(name),
  }
  const doc: unknown = new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop in obj) return Reflect.get(obj, prop, receiver)
      if (prop === 'then') return undefined
      if (prop === 'text')
        return (text: string) => {
          state.texts.push(text)
          return receiver
        }
      return () => receiver
    },
  })
  return { state, doc }
})

vi.mock('../src/features/orgchart/pdf/pdfKit', () => ({
  PDF_FONT: 'Open Sans',
  SVG_NS: 'http://www.w3.org/2000/svg',
  createPdf: async (paper: string, title: string) => {
    pdf.state.papers.push(paper)
    pdf.state.titles.push(title)
    await pdf.state.gate
    return { doc: pdf.doc, logo: null }
  },
  drawLogo: () => 0,
  withOffscreenHost: async (run: (host: HTMLElement) => Promise<unknown>) =>
    run(document.createElement('div')),
  parseSvg: (markup: string) => markup,
  placeSvg: async (_doc: unknown, _host: unknown, svg: string) => void pdf.state.sheets.push(svg),
}))
vi.mock('../src/features/orgchart/theme', async (original) => ({
  ...(await original<typeof import('../src/features/orgchart/theme')>()),
  resolvedTheme: () => ({
    color: (token: string) => `token-${token}`,
    font: 'Open Sans',
    bold: 'bold',
  }),
}))

beforeEach(() => {
  const { sheets, texts, saved, papers, titles } = pdf.state
  for (const list of [sheets, texts, saved, papers, titles]) list.length = 0
  pdf.state.gate = Promise.resolve()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const DATE = new Date(2026, 11, 28)
const base = {
  contour: 'Застройщик',
  organization: 'Синт-Организация',
  notes: ['Синт-Разрез', 'Сценарий не выбран'],
  paper: 'a3' as const,
  logoSrc: null,
  creator: 'Синт-Сервис',
  date: DATE,
}
const grid = (cut: Cut, extra: Partial<GridPdfInput> = {}, view = developerView()) =>
  exportGridPdf({
    ...base,
    ...gridInput(view, cut),
    structure: cut !== 'owners',
    look: { inactive: new Set(), inactiveEdges: null, lit: null, litEdges: null },
    ...extra,
  })
const doc = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml')
const textOf = (svg: string) =>
  [...doc(svg).querySelectorAll('text')].map((t) => t.textContent).join(' ')

describe('файл сетки', () => {
  it('колонтитул каждого листа: организация, контур, вид, разрез, сценарий, дата, номер листа', async () => {
    const { filename, sheets } = await grid('owners')
    expect(filename).toBe('Этапы_и_гейты-Застройщик-28122026.pdf')
    expect(pdf.state.saved).toEqual([filename])
    expect(pdf.state.sheets).toHaveLength(sheets)
    const times = (text: string) => pdf.state.texts.filter((t) => t === text).length
    expect(times('Синт-Организация · Застройщик · Этапы и гейты')).toBe(sheets)
    expect(times('Синт-Разрез')).toBe(sheets)
    expect(times('Сценарий не выбран')).toBe(sheets)
    expect(times('28.12.2026')).toBe(sheets)
    expect(pdf.state.texts.filter((t) => t.startsWith('Лист '))).toEqual(
      Array.from({ length: sheets }, (_, i) => `Лист ${i + 1} из ${sheets}`),
    )
  })

  it('разметка — готовые цвета без интерактива; на листах сетки — этапы, гейты и легенда', async () => {
    await grid('position')
    const sheets = pdf.state.sheets.filter((s) => s.includes('data-grid-sheet'))
    expect(sheets.length).toBeGreaterThan(1)
    for (const svg of pdf.state.sheets) {
      for (const part of ['foreignObject', '<marker', 'var(', 'tabindex', '<button', 'NaN', '…'])
        expect(svg).not.toContain(part)
      for (const [, color] of svg.matchAll(/(?:fill|stroke)="([^"]+)"/g))
        expect(color).toMatch(/^(none|token-[a-z0-9-]+)$/)
      for (const [, size] of svg.matchAll(/font-size="([\d.]+)"/g))
        // 1 px листа — 0,75 pt
        expect(Number(size) * 0.75).toBeGreaterThanOrEqual(7)
    }
    for (const svg of sheets) {
      const text = textOf(svg)
      for (const part of ['владеет', 'исполняет', 'G1 · артефактов: 2', '8 · Синт-Этап 8', 'Гейты'])
        expect(text).toContain(part)
    }
  })

  it('связи: линия или коды на карточках; в таблице — все, с листами и условием целиком', async () => {
    await grid('owners')
    const input = gridInput(developerView(), 'owners')
    const all = pdf.state.sheets.map(textOf).join(' ')
    expect(all).toContain(`Связи · ${input.edges.length}`)
    const lines = pdf.state.sheets.reduce(
      (n, s) => n + doc(s).querySelectorAll('[data-link]').length,
      0,
    )
    expect(all.match(/линия на листе \d/g)).toHaveLength(lines)
    expect(all.match(/листы \d и \d/g) ?? []).toHaveLength(input.edges.length - lines)
    expect(all).toContain('Синт-Финансирование: Синт-Проектное')
  })

  it('легенда — только то, что есть в файле: роли, вид связи, связи на других листах', async () => {
    const TEXTS = {
      transfer: 'работа переходит другому владельцу',
      own: 'остаётся у того же владельца',
      off: 'связь не действует в сценарии',
      far: 'связи с процессами на других листах',
    }
    const key = () =>
      [...doc(pdf.state.sheets[0]).querySelectorAll('[data-key] text')].map((t) => t.textContent)
    const input = gridInput(developerView(), 'owners')
    // одна связь у соседних строк — линия на первом листе
    const cards = input.model.rows.flatMap((r) => r.items.map((c) => c.process.number))
    const edge = input.edges.find(
      (e) => cards.slice(0, 6).includes(e.source) && cards.slice(0, 6).includes(e.target),
    )!
    expect(edge).toBeDefined()
    await grid('owners', { edges: [edge], paper: 'a2' })
    const drawn = pdf.state.sheets.join('').match(/data-link=/g) ?? []
    expect(drawn).toHaveLength(1)
    expect(key()).not.toContain(TEXTS.far)
    expect(key()).not.toContain(TEXTS.off)
    expect([TEXTS.transfer, TEXTS.own].filter((t) => key().includes(t))).toHaveLength(1)

    pdf.state.sheets.length = 0
    await grid('owners')
    const all = pdf.state.sheets.map(textOf).join(' ')
    expect(key().includes(TEXTS.far)).toBe(/листы \d+ и \d+/.test(all))
    expect(key()).not.toContain(TEXTS.off)
    expect(key()).not.toContain('вне подсветки')

    // роли, которых нет ни на одной карточке, не поясняются
    pdf.state.sheets.length = 0
    const view = developerView()
    view.model.process_roles = []
    await grid('block', {}, view)
    expect(key()).toContain('владеет')
    for (const role of ['исполняет', 'участвует', 'информируется'])
      expect(key()).not.toContain(role)
  })

  it('подпись строки считает процессы без карточек — об этом сказано в шапке', async () => {
    const said = () => pdf.state.texts.some((t) => t.includes('карточек у них нет'))
    const view = developerView()
    await grid('position', {}, view)
    const rows = gridInput(view, 'position').model.rows as unknown as {
      count: number
      caption: string
      items: { process: { number: string } }[]
    }[]
    const more = rows.some(
      (r) => r.caption !== '' && r.count > new Set(r.items.map((c) => c.process.number)).size,
    )
    expect(more).toBe(true)
    expect(said()).toBe(true)
    pdf.state.texts.length = 0
    // без групп уровня 1 и без процессов без этапа сноски нет
    const staged = new Set(view.model.process_stages.map((p) => p.process_number))
    view.processes = view.processes.filter((p) => p.number.includes('.') && staged.has(p.number))
    await grid('position', {}, view)
    expect(said()).toBe(false)
    await grid('owners')
    expect(said()).toBe(false)
  })

  it('«Без этапа» — таблицей; не действующие и вне подсветки — словами и бледнее', async () => {
    const view = developerView()
    view.model.process_stages = view.model.process_stages.filter((p) => p.process_number !== '7.1')
    const off = new Set(['5.2'])
    await grid(
      'block',
      {
        ...gridInput(view, 'block', off),
        look: { inactive: off, inactiveEdges: null, lit: new Set(['1.1', '5.2']), litEdges: null },
      },
      view,
    )
    const all = pdf.state.sheets.map(textOf).join(' ')
    expect(all).toContain('Без этапа · 1')
    expect(all).toContain('Синт-Процесс 7.1')
    expect(all).toContain('не действует')
    expect(all).toContain('вне подсветки')
    const dim = pdf.state.sheets.flatMap((s) =>
      [...doc(s).querySelectorAll('[data-card][data-dim]')].map((c) =>
        c.getAttribute('data-card')!,
      ),
    )
    expect(dim.length).toBeGreaterThan(0)
    expect(dim.some((id) => id.includes('5.2'))).toBe(true)
  })

  it('этапы не поместились в ширину: наборы столбцов, карточки помечены на обоих листах', async () => {
    const view = largeView()
    const more = Array.from({ length: 8 }, (_, i) => ({
      ...view.model.stages[0],
      id: 90 + i,
      number: 9 + i,
      name: `Синт-Этап ${9 + i}`,
    }))
    view.model.stages = [...view.model.stages, ...more]
    view.model.process_stages = view.model.process_stages.map((p, i) =>
      i === 0
        ? { ...p, intervals: [{ ...p.intervals[0], from_stage_id: 70, to_stage_id: 97 }] }
        : p,
    )
    await grid('block', {}, view)
    expect(pdf.state.texts).toContain('Этапы 1–8 из 16')
    expect(pdf.state.texts).toContain('Этапы 9–16 из 16')
    const texts = pdf.state.sheets.map(textOf)
    expect(texts.some((t) => t.includes('продолжается'))).toBe(true)
    expect(texts.some((t) => /продолжение (?!\))/.test(t))).toBe(true)
  })
})

describe('файл матрицы', () => {
  it('буквы, должность и человек, итоги под каждым набором столбцов, номера столбцов', async () => {
    const matrix = matrixOf(developerView(), 'position')
    const { filename } = await exportRaciPdf({ ...base, matrix })
    expect(filename).toBe('Матрица_RACI-Застройщик-28122026.pdf')
    const letters = pdf.state.sheets.flatMap((s) =>
      [...doc(s).querySelectorAll('[data-row] text')].map((t) => t.textContent!),
    )
    for (const letter of ['A', 'R', 'C', 'I'] as const)
      expect(letters.filter((t) => t === letter).length).toBe(
        matrix.totals[letter].reduce((a, b) => a + b, 0),
      )
    const parts = new Set(pdf.state.texts.filter((t) => t.startsWith('Столбцы ')))
    expect(parts.size).toBeGreaterThan(1)
    const totals = pdf.state.sheets.filter((s) => s.includes('data-totals'))
    expect(totals).toHaveLength(parts.size)
    for (const s of totals) expect(textOf(s)).toContain(`Итого · процессов: ${matrix.rows.length}`)
    for (const s of pdf.state.sheets.filter((s) => s.includes('data-raci-sheet')))
      for (const word of ['владеет', 'исполняет', 'участвует', 'информируется'])
        expect(textOf(s)).toContain(word)
  })

  it.each(['block', 'direction', 'position'] as const)(
    'итоги каждого столбца каждого листа равны расчёту: %s',
    async (level) => {
      const matrix = matrixOf(developerView(), level)
      await exportRaciPdf({ ...base, matrix })
      const seen: number[] = []
      for (const svg of pdf.state.sheets) {
        const sheet = doc(svg)
        const totals = sheet.querySelector('[data-totals]')
        if (!totals) continue
        const shown = [...sheet.querySelectorAll('[data-column]')].map((c) =>
          Number(c.getAttribute('data-column')),
        )
        seen.push(...shown)
        for (const letter of ['A', 'R', 'C', 'I'] as const) {
          const cells = [...totals.querySelectorAll(`[data-total="${letter}"] [data-total-column]`)]
          expect(cells.map((c) => Number(c.getAttribute('data-total-column')))).toEqual(shown)
          expect(cells.map((c) => Number(c.textContent))).toEqual(
            shown.map((i) => matrix.totals[letter][i]),
          )
        }
      }
      expect(seen).toEqual(matrix.columns.map((_, i) => i))
    },
  )

  it('демо-набор Застройщика на A3: «Должность» — 9 листов, «Направление» — 4, «Блок» — 2', async () => {
    const view = demoSizeView()
    const count = async (level: 'block' | 'direction' | 'position') => {
      // шапка — как у страницы: число скрытых столбцов места на листе не отнимает
      const notes = ['Столбцы: Направление · Скрыто пустых столбцов: 129', base.notes[1]]
      return (await exportRaciPdf({ ...base, notes, matrix: matrixOf(view, level) })).sheets
    }
    expect(await count('position')).toBe(9)
    expect(await count('direction')).toBe(4)
    expect(await count('block')).toBe(2)
  })

  it('названия повёрнуты; не поместившееся — целиком в расшифровке', async () => {
    const matrix = matrixOf(demoSizeView(), 'position')
    await exportRaciPdf({ ...base, matrix })
    const sheets = pdf.state.sheets.map(doc)
    const columns = sheets.flatMap((s) => [...s.querySelectorAll('[data-column] [data-turned]')])
    expect(columns.length).toBeGreaterThanOrEqual(matrix.columns.length)
    for (const c of columns) expect(c.getAttribute('transform')).toContain('rotate(-90)')
    const table = textOf(pdf.state.sheets[pdf.state.sheets.length - 1])
    const refs = new Set(columns.flatMap((c) => c.textContent!.match(/… \((\d+)\)/)?.[1] ?? []))
    expect(refs.size).toBeGreaterThan(0)
    expect(table).toContain(`Полные названия столбцов · `)
    for (const n of refs) expect(table).toContain(`(${n}) `)
  })

  it('участники: шапка разной глубины, ФИО должности на уровне «Блок»; заголовок — «Матрица RACI»', async () => {
    const who = ['b:Синт-Блок финансов', `p:${ownerKey(1)}`]
    const matrix = matrixOf(developerView(), 'block', false, who)
    await exportRaciPdf({ ...base, matrix })
    const sheet = doc(pdf.state.sheets[0])
    const heads = [...sheet.querySelectorAll('[data-column]')]
    expect(heads.map((c) => c.textContent)).toEqual([
      expect.stringMatching(/^Синт-Должность 1.*Синт-Первый И\.И\./),
      'Синт-Блок финансов',
    ])
    expect([...sheet.querySelectorAll('[data-band]')].map((b) => b.textContent)).toHaveLength(2)
    expect(pdf.state.titles).toEqual(['Матрица RACI'])
    expect(pdf.state.texts).toContain('Матрица RACI')
    expect(pdf.state.texts).toContain('Синт-Организация · Застройщик')
    expect(pdf.state.texts.join()).not.toContain('Процессная модель')
  })

  it('этапы, гейты и документы — все, с буквами источника; линии столбцов их не пересекают', async () => {
    const matrix = matrixOf(developerView(), 'block', false, [], 'gates')
    await exportRaciPdf({ ...base, matrix })
    const rows = pdf.state.sheets.flatMap((s) => [
      ...doc(s).querySelectorAll('[data-kind]:not([data-continued])'),
    ])
    const of = (kind: string) =>
      rows.filter((r) => r.getAttribute('data-kind') === kind).map((r) => r.textContent!)
    expect(of('stage')).toEqual(matrix.groups.map((g) => stageTitle(g.stage)))
    const gates = matrix.groups.flatMap((g) => g.gate ?? [])
    expect(gates).toHaveLength(8)
    expect(of('gate')).toEqual(gates.map((g) => gateTitle(g.gate)))
    expect(of('process')).toHaveLength(matrix.groups.flatMap((g) => g.rows).length)
    const documents = gates.flatMap((g) => g.documents)
    expect(of('document')).toHaveLength(documents.length)
    documents.forEach((d, i) => {
      expect(of('document')[i]).toContain(d.item.artifact.name)
      expect(of('document')[i]).toMatch(
        new RegExp(`${d.cells.map((c) => (c ? LETTERS[c.role] : '')).join('')}$`),
      )
    })
    const all = pdf.state.sheets.map(textOf).join(' ')
    expect(all).toContain(`Итого · процессов: ${matrix.rows.length}`)
    expect(all).toContain('(продолжение)')
  })

  it('без столбцов: процессы с пометками есть', async () => {
    const matrix = matrixOf(developerView(), 'block')
    const { sheets } = await exportRaciPdf({
      ...base,
      matrix: {
        ...matrix,
        columns: [],
        rows: matrix.rows.map((r) => ({ ...r, cells: [], mark: 'A, R вне структуры' })),
        totals: { A: [], R: [], C: [], I: [] },
      },
    })
    expect(sheets).toBeGreaterThan(0)
    expect(pdf.state.sheets.map(textOf).join(' ')).toContain('A, R вне структуры')
    expect(pdf.state.sheets.map(textOf).join(' ')).toContain('Синт-Процесс 1.1')
  })
})

describe('страница', () => {
  /** `query` — адрес с раздела: `raci?…` или `process-model?…` */
  async function open(query: string, model: object = {}) {
    const view = developerView()
    mockApi({
      'GET /auth/me': () => json(testUser('viewer')),
      'GET /processes/tree': () => json(toTree(view.processes)),
      'GET /processes/owners': () => json({ import: null, rows: view.owners, unmatched: [] }),
      'GET /process-model/structure': () => json(view.structure),
      'GET /process-model': () =>
        json({
          outputs: [],
          control_points: [],
          process_points: [],
          scenarios: scenariosFixture(),
          ...view.model,
          ...model,
        }),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
    })
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ToastProvider>
          <MemoryRouter initialEntries={[`/developer/${query}`]}>
            <App />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(button()).toBeEnabled())
  }
  const button = () => screen.getByRole('button', { name: /^(Выгрузить PDF|Формируем PDF…)$/ })
  const run = async () => {
    await userEvent.click(button())
    const dialog = await screen.findByRole('dialog', { name: 'Выгрузить PDF' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выгрузить' }))
  }

  it('кнопка занята без потери фокуса, конец объявлен; формат запоминается', async () => {
    let done = () => {}
    pdf.state.gate = new Promise((resolve) => (done = resolve))
    await open('raci?level=block')
    await userEvent.click(button())
    const dialog = await screen.findByRole('dialog', { name: 'Выгрузить PDF' })
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Формат' }), 'a2')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выгрузить' }))
    await waitFor(() => expect(pdf.state.papers).toEqual(['a2']))
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    expect(button()).toHaveTextContent('Формируем PDF…')
    expect(button()).toHaveFocus()
    expect(screen.getByText('Формируем файл PDF')).toHaveAttribute('role', 'status')
    await userEvent.click(button())
    expect(screen.queryByRole('dialog', { name: 'Выгрузить PDF' })).toBeNull()
    done()
    await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))
    expect(button()).toHaveFocus()
    expect(screen.getByText('Файл PDF готов')).toHaveAttribute('role', 'status')
    expect(pdf.state.saved).toHaveLength(1)
    await userEvent.click(button())
    expect(screen.getByRole('combobox', { name: 'Формат' })).toHaveValue('a2')
  })

  it('ошибка — уведомлением; выгрузить можно снова', async () => {
    pdf.state.gate = Promise.reject(new Error('Синт-сбой'))
    pdf.state.gate.catch(() => {})
    const log = vi.spyOn(console, 'error')
    await open('process-model?view=stages&cut=owners')
    await run()
    expect(
      await screen.findByText('Не удалось сформировать PDF. Попробуйте ещё раз.'),
    ).toBeInTheDocument()
    expect(pdf.state.saved).toEqual([])
    expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('Синт-')
    pdf.state.gate = Promise.resolve()
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
  })

  it.each([
    ['process-model?view=stages&cut=owners', 'Строки: по владельцам'],
    [
      'process-model?view=stages&cut=structure&level=direction',
      'Строки: по структуре, раскрыто до: Направление',
    ],
    [
      'raci?level=position',
      `Столбцы: Должность · Скрыто пустых столбцов: ${matrixOf(developerView(), 'position').emptyColumns}`,
    ],
  ])('%s: поиск на файл не влияет, об этом сказано; разрез — в шапке', async (query, note) => {
    await open(query)
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    const before = [...pdf.state.sheets]
    expect(before.length).toBeGreaterThan(0)
    expect(pdf.state.texts.some((t) => t === note || t.startsWith(`${note} · подписи`))).toBe(true)
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск процесса' }), '2.1.1')
    pdf.state.sheets.length = 0
    await userEvent.click(button())
    const dialog = await screen.findByRole('dialog', { name: 'Выгрузить PDF' })
    expect(within(dialog).getByText('Поиск на файл не влияет.')).toBeVisible()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Выгрузить' }))
    await waitFor(() => expect(pdf.state.saved).toHaveLength(2))
    expect(pdf.state.sheets).toEqual(before)
  })

  it('узел раскрыт вручную — в файле раскрыт, о нём сказано в шапке', async () => {
    await open('process-model?view=stages&cut=structure&level=block')
    const node = (await screen.findAllByRole('button', { expanded: false })).find(
      (b) => b.closest('[data-owner-row], [data-row], [role="row"]') !== null,
    )
    await userEvent.click(node!)
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    expect(
      pdf.state.texts.some((t) =>
        t.startsWith(
          'Строки: по структуре, раскрыто до: Блок · часть строк раскрыта или свёрнута вручную',
        ),
      ),
    ).toBe(true)
  })

  it.each([
    'process-model?view=stages&cut=owners',
    'process-model?view=stages&cut=structure&level=position',
    'raci?level=position',
  ])('%s: выбранный процесс файл не меняет', async (query) => {
    const files: string[][] = []
    for (const sel of ['', '&sel=2.1.1']) {
      pdf.state.sheets.length = pdf.state.texts.length = pdf.state.saved.length = 0
      await open(`${query}${sel}`)
      if (sel)
        expect(await screen.findByRole('heading', { name: /Синт-Процесс 2\.1\.1/ })).toBeVisible()
      await run()
      await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
      files.push([...pdf.state.sheets, ...pdf.state.texts])
      cleanup()
    }
    expect(files[0].length).toBeGreaterThan(2)
    expect(files[1]).toEqual(files[0])
  })

  it.each([
    'process-model?view=stages&cut=owners',
    'process-model?view=stages&cut=structure&level=block',
    'raci?level=block',
  ])('%s: название сценария — в шапке каждого листа', async (query) => {
    await open(`${query}&sc=2`, { conditions: conditionsFixture() })
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    expect(pdf.state.sheets.length).toBeGreaterThan(1)
    const named = pdf.state.texts.filter((t) => t.startsWith('Сценарий: Синт-Сценарий внешний'))
    expect(named).toHaveLength(pdf.state.sheets.length)
  })

  it('«Скрыть неактивные»: число «Без исполнителя» в файле — по всему контуру', async () => {
    const model = {
      conditions: conditionsFixture(),
      process_conditions: [processConditionsRow('2.2', [11])],
    }
    const labels: string[] = []
    for (const hide of ['', '&hide=1']) {
      pdf.state.sheets.length = pdf.state.saved.length = 0
      await open(`process-model?view=stages&cut=structure&level=block&cond=12${hide}`, model)
      await run()
      await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
      labels.push(pdf.state.sheets.map(textOf).join(' '))
      cleanup()
    }
    expect(labels[0]).toMatch(/Без исполнителя · 3 из них не действуют 1/)
    expect(labels[1]).toMatch(/Без исполнителя · 3 из них скрыто сценарием 1/)
    expect(labels[1]).not.toMatch(/Синт-Процесс 2\.2(?!\.)/)
  })

  it('пустые столбцы матрицы показаны — о скрытых не сказано', async () => {
    await open('raci?level=position')
    await userEvent.click(await screen.findByRole('button', { name: /^Скрыто пустых столбцов: / }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /пустые столбцы/i }))
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    expect(pdf.state.texts).toContain('Столбцы: Должность · с пустыми столбцами')
    expect(pdf.state.texts.some((t) => t.includes('Скрыто пустых столбцов'))).toBe(false)
  })

  it('участники — в шапке теми же словами, что в Excel; «Показывать все процессы» — тоже', async () => {
    const who = ['b:Синт-Блок финансов', `p:${ownerKey(1)}`]
    const query = `raci?level=block${who.map((id) => `&who=${encodeURIComponent(id)}`).join('')}`
    const { hiddenRows } = matrixOf(developerView(), 'block', false, who)
    expect(hiddenRows).toBeGreaterThan(0)
    for (const [extra, note] of [
      ['', `Скрыто процессов без участия: ${hiddenRows}`],
      ['&all=1', 'все процессы'],
    ]) {
      pdf.state.saved.length = pdf.state.texts.length = 0
      await open(query + extra)
      await run()
      await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
      expect(pdf.state.texts).toContain(`Столбцы: Блок · Участники: 2 · ${note}`)
      cleanup()
    }
  })

  it('вид строк и этап — в шапке теми же словами, что в Excel; участники — с числом документов', async () => {
    const who = `&who=${encodeURIComponent(`p:${ownerKey(1)}`)}`
    for (const [query, note] of [
      ['&rows=stages', 'Столбцы: Блок · Строки: по этапам'],
      ['&rows=gates&stage=73', 'Столбцы: Блок · Строки: этапы и гейты · Этап: 4 · Синт-Этап 4'],
      [
        `&rows=gates${who}`,
        /^Столбцы: Блок · Строки: этапы и гейты · Участники: 1 · Скрыто без участия: процессов \d+, документов \d+$/,
      ],
    ] as const) {
      pdf.state.saved.length = pdf.state.texts.length = 0
      await open(`raci?level=block${query}`)
      await run()
      await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
      const line = pdf.state.texts.find((t) => t.startsWith('Столбцы: '))!
      if (typeof note === 'string') expect(line.startsWith(note)).toBe(true)
      else expect(line).toMatch(note)
      cleanup()
    }
  })

  it('сценарий в матрице: о непоказанных процессах сказано — когда такие есть', async () => {
    const note = (t: string) => t.includes('недействующие процессы не показаны')
    await open('raci?level=block&cond=32')
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(1))
    expect(pdf.state.texts.some(note)).toBe(true)
    expect(pdf.state.sheets.map(textOf).join(' ')).not.toMatch(/Синт-Процесс 5\.2(?!\.)/)
    cleanup()
    pdf.state.texts.length = 0
    // условие выбрано, но действуют все
    await open('raci?level=block&cond=12')
    await run()
    await waitFor(() => expect(pdf.state.saved).toHaveLength(2))
    expect(pdf.state.texts.some(note)).toBe(false)
  })
})
