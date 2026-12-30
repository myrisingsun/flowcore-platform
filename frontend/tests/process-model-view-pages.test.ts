import { describe, expect, it } from 'vitest'
import { layoutGrid } from '../src/features/process-model/gridLayout'
import { GRID, planGrid } from '../src/features/process-model/pdf/gridPages'
import { measureText } from '../src/features/process-model/pdf/measure'
import { planRaci, RACI_SHEET } from '../src/features/process-model/pdf/raciPages'
import {
  columnSets,
  keyLayout,
  MARK,
  markLines,
  sheetArea,
  stackBlocks,
  textLines,
  viewPdfFileName,
} from '../src/features/process-model/pdf/viewSheets'
import { NO_EXECUTOR_KEY } from '../src/features/process-model/structureGrid'
import {
  documentText,
  gateTitle,
  linesOf,
  stageTitle,
  type RaciLine,
  type RaciMatrix,
} from '../src/features/process-model/raci'
import { displayCode } from '../src/features/processes/model'
import { FS } from '../src/features/orgchart/text'
import {
  demoSizeView,
  developerView,
  gridInput,
  largeView,
  matrixOf,
  mcView,
  mixedParticipants,
  randomView,
  type Cut,
  type ViewFixture,
} from './fixtures/viewPdf'
import { ownerKey } from './fixtures/stageGrid'

/**
 * Листы PDF сетки и матрицы (спринт 62, ADR-47, ADR-48): ничего не потеряно, не повторено и не вышло за
 * поля. Проверяется на демо-наборах, целевом объёме и случайных моделях. Данные — «Синт-…».
 */

const A3 = { width: 1512, height: 940 }
const glued = (lines: readonly string[]) => lines.join('').replace(/\s/g, '')

const SETS: [string, () => ViewFixture, { width: number; height: number }][] = [
  ['застройщик', developerView, A3],
  ['УК', mcView, A3],
  ['200 × 100 × 400', largeView, A3],
  ['200 × 100 × 400, A2', largeView, { width: 2170, height: 1400 }],
  ...Array.from({ length: 30 }, (_, i): (typeof SETS)[number] => [
    `случайный ${i + 1}`,
    () => randomView(i + 1),
    { width: 900 + (i % 4) * 300, height: 700 + (i % 3) * 200 },
  ]),
]
const CUTS: Cut[] = ['owners', 'block', 'direction', 'position']

function checkGrid(view: ViewFixture, cut: Cut, size: { width: number; height: number }) {
  const input = gridInput(view, cut)
  const plan = planGrid({ ...input, ...size })
  const placed = layoutGrid(input.model.rows)
  const { pages, sets, head, column } = plan
  // хвост из одной-двух строк — поровну с соседней страницей, без новых листов
  const even = planGrid({ ...input, ...size, even: true })
  expect(even.pages).toHaveLength(pages.length)
  expect(even.pages.flatMap((p) => p.rows.map((r) => r.index))).toEqual(
    pages.flatMap((p) => p.rows.map((r) => r.index)),
  )
  for (const p of even.pages) expect(head.h + p.h).toBeLessThanOrEqual(size.height + 0.01)

  // столбцы — подряд, без пропусков; лист не шире поля
  expect(
    sets.flatMap(({ from, to }) => Array.from({ length: to - from + 1 }, (_, i) => from + i)),
  ).toEqual(input.model.columns.map((_, i) => i))
  for (const s of sets)
    expect(GRID.label + (s.to - s.from + 1) * column + GRID.gutter).toBeLessThanOrEqual(
      size.width + 0.01,
    )

  // строки — подряд, каждая целиком или частями на соседних листах; линии карточек — ровно по разу
  const seen: string[] = []
  const parts = pages.flatMap((p, page) => p.rows.map((r) => ({ ...r, page })))
  expect([...new Set(parts.map((r) => r.index))]).toEqual(placed.map((_, i) => i))
  for (const r of parts) seen.push(...r.lines.map((l) => `${r.index}/${l.index}`))
  expect(seen).toEqual(
    placed.flatMap((r, i) => Array.from({ length: r.lines }, (_, l) => `${i}/${l}`)),
  )
  placed.forEach((_, index) => {
    const own = parts.filter((r) => r.index === index)
    expect(own.map((r) => r.page)).toEqual(own.map((_, i) => own[0].page + i))
    expect(own.map((r) => r.part)).toEqual(
      own.length === 1 ? [null] : own.map((_, i) => ({ n: i + 1, of: own.length })),
    )
    // у продолжения строка названа снова
    for (const r of own.slice(1))
      expect(r.label.map((l) => l.text).join(' ')).toContain('(продолжение)')
  })

  pages.forEach((p, n) => {
    expect(p.rows.length).toBeGreaterThan(0)
    expect(head.h + p.h).toBeLessThanOrEqual(size.height + 0.01)
    let y = p.context.length > 0 ? p.context.length * GRID.lh + 8 : 0
    for (const r of p.rows) {
      expect(r.y).toBeCloseTo(y)
      y += r.h
      expect(r.label.length * GRID.lh).toBeLessThanOrEqual(r.h)
      for (const l of r.lines) {
        expect(l.y).toBeGreaterThanOrEqual(r.y)
        expect(l.y + l.h).toBeLessThanOrEqual(r.y + r.h)
      }
    }
    expect(p.h).toBeCloseTo(y)
    if (cut === 'owners') return
    // заголовок раскрытого узла не остаётся внизу листа один
    const rows = input.model.rows as unknown as {
      open: boolean | null
      path: string[]
      key: string
    }[]
    const last = p.rows[p.rows.length - 1]
    if (n < pages.length - 1) expect(rows[last.index].open).not.toBe(true)
    const first = rows[p.rows[0].index]
    expect(p.context.join(' ').includes('(продолжение)')).toBe(n > 0 && first.path.length > 0)
  })

  // карточки: каждая — на одной странице строк и на каждом наборе столбцов, который пересекает
  const cards = new Map<string, { page: number; sets: number[] }>()
  sets.forEach((set, s) =>
    pages.forEach((_, page) => {
      for (const c of plan.cardsOf(s, page)) {
        const at = cards.get(c.card.id) ?? { page, sets: [] }
        cards.set(c.card.id, at)
        expect(at.page).toBe(page)
        at.sets.push(s)
        expect(c.left).toBe(c.card.from < set.from)
        expect(c.right).toBe(c.card.to > set.to)
        const marks = c.marks.flat().map((m) => m.text)
        expect([
          marks.join(' ').includes('продолжение'),
          marks.join(' ').includes('продолжается'),
        ]).toEqual([c.left, c.right])
        expect(c.x).toBeGreaterThanOrEqual(GRID.label)
        expect(c.x + c.w).toBeLessThanOrEqual(size.width)
        // тексты целиком и внутри карточки
        const inner = c.w - 2 * GRID.padX
        expect(glued(c.name)).toBe(c.card.process.name.replace(/\s/g, ''))
        for (const line of c.name)
          expect(measureText(line, FS.caption, true)).toBeLessThanOrEqual(inner)
        for (const m of c.marks.flat()) expect(m.x + m.w).toBeLessThanOrEqual(inner + 0.01)
        expect(
          c.marks.length * MARK.lh + (c.name.length + c.far.length) * GRID.lh + 2 * GRID.padY,
        ).toBeLessThanOrEqual(c.h + 0.01)
      }
    }),
  )
  const all = placed.flatMap((r) => r.cards.map((c) => c.item))
  expect(cards.size).toBe(all.length)
  for (const card of all)
    expect(cards.get(card.id)!.sets).toEqual(
      sets.flatMap((s, i) => (card.from <= s.to && card.to >= s.from ? [i] : [])),
    )

  // связь — линией на одном листе или названа на обеих карточках; линия — в пределах строк
  const drawn = new Set<string>()
  sets.forEach((_, s) =>
    pages.forEach((p, page) => {
      for (const { link, route } of plan.routesOf(s, page)) {
        expect(drawn.has(link.id)).toBe(false)
        drawn.add(link.id)
        for (const at of route.points) {
          expect(at.x).toBeGreaterThanOrEqual(GRID.label)
          expect(at.x).toBeLessThanOrEqual(size.width)
          expect(at.y).toBeGreaterThanOrEqual(0)
          expect(at.y).toBeLessThanOrEqual(p.h + 0.01)
        }
      }
    }),
  )
  const farOf = new Map<string, string>()
  sets.forEach((_, s) =>
    pages.forEach((_, page) => {
      for (const c of plan.cardsOf(s, page)) farOf.set(c.card.id, glued(c.far))
    }),
  )
  // на карточке — коды именно её связей с другими листами, без лишних и повторов
  const codeOf = new Map(all.map((c) => [c.process.number, displayCode(c.process)]))
  const wanted = new Map<string, { из: Set<string>; в: Set<string> }>()
  const at = (id: string) => {
    if (!wanted.has(id)) wanted.set(id, { из: new Set(), в: new Set() })
    return wanted.get(id)!
  }
  for (const { link, sheet } of plan.links) {
    if (sheet !== null) continue
    at(link.source).в.add(codeOf.get(link.to)!)
    at(link.target).из.add(codeOf.get(link.from)!)
  }
  for (const card of all) {
    const want = wanted.get(card.id)
    const found = { из: new Set<string>(), в: new Set<string>() }
    for (const part of (farOf.get(card.id) || '').split('·').filter(Boolean)) {
      const [, side, codes] = /^(из|в)(.+)$/.exec(part)!
      const list = codes.split(',')
      expect(new Set(list).size).toBe(list.length)
      list.forEach((code) => found[side as 'из' | 'в'].add(code))
    }
    expect(found).toEqual(want ?? { из: new Set(), в: new Set() })
  }
  for (const { link, sheet, ends } of plan.links) {
    expect(drawn.has(link.id)).toBe(sheet !== null)
    if (sheet !== null) continue
    expect(ends[0]).not.toBe(ends[1])
    expect(farOf.get(link.source)).toMatch(/в\d/)
    expect(farOf.get(link.target)).toMatch(/^из\d/)
  }
  return plan
}

describe('сетка по листам', () => {
  it.each(SETS)('%s: карточки, строки и связи — ровно по разу, всё в полях', (_, view, size) => {
    const fixture = view()
    for (const cut of CUTS) checkGrid(fixture, cut, size)
  })

  it('служебные строки — в файле: без исполнителя, не сопоставлены; без этапа — отдельно', () => {
    const fixture = randomView(4)
    const { model } = gridInput(fixture, 'position')
    const keys = (model.rows as unknown as { key: string; title: string }[]).map((r) => r.key)
    expect(keys).toContain(NO_EXECUTOR_KEY)
    const labels = checkGrid(fixture, 'position', A3).pages.flatMap((p) =>
      p.rows.map((r) => r.label.map((l) => l.text).join(' ')),
    )
    expect(labels.some((l) => l.startsWith('Без исполнителя · '))).toBe(true)
    expect(labels.some((l) => l.startsWith('Не сопоставлены с'))).toBe(true)
  })

  it('хвост из одной-двух строк: две последние страницы — поровну, листов не больше', () => {
    let tails = 0
    for (const cut of CUTS) {
      const input = gridInput(developerView(), cut)
      for (let height = 500; height < 1400; height += 23) {
        const plain = planGrid({ ...input, width: 1512, height })
        if (!plain.tail) continue
        const even = planGrid({ ...input, width: 1512, height, even: true })
        const [a, b] = even.pages.slice(-2)
        const last = plain.pages[plain.pages.length - 1]
        expect(even.pages).toHaveLength(plain.pages.length)
        expect(b.h).toBeGreaterThanOrEqual(last.h)
        expect(a.rows.length).toBeGreaterThan(0)
        if (!even.tail || b.rows.length > last.rows.length) tails += 1
        // заголовок раскрытого узла внизу листа не остаётся
        const row = input.model.rows[a.rows[a.rows.length - 1].index]
        expect('open' in row && row.open).not.toBe(true)
      }
    }
    expect(tails).toBeGreaterThan(5)
  })

  it('без этапа и гейтов: пустая модель не ломает разбивку', () => {
    const input = gridInput(developerView(), 'owners')
    const plan = planGrid({
      ...input,
      ...A3,
      model: { ...input.model, rows: [] },
      edges: [],
    })
    expect(plan.pages).toEqual([{ context: [], rows: [], h: 0 }])
  })
})

const titleOf = (line: RaciLine): string =>
  line.kind === 'process'
    ? `${line.row.code} ${line.row.process.name}`
    : line.kind === 'stage'
      ? stageTitle(line.stage)
      : line.kind === 'gate'
        ? gateTitle(line.gate)
        : line.kind === 'document'
          ? line.document.item.artifact.name
          : 'обязательных документов нет'

/** Листы матрицы: ничего не потеряно, шапка — в пределах столбцов и строк. */
function checkRaci(matrix: RaciMatrix, size: { width: number; height: number }) {
  const plan = planRaci(matrix, size.width, size.height)
  const { sets, pages, heads, label, column, headH, bandH, columnH, turned, short } = plan
  // название целиком — или начало, отсылка «… (3)» и полный текст в расшифровке
  const holds = (lines: string[], text: string) => {
    const [, start, ref] = /^(.*)…\((\d+)\)(?:\(продолжение\))?$/.exec(glued(lines)) ?? []
    if (ref === undefined) return expect(glued(lines)).toBe(text.replace(/\s/g, ''))
    expect(text.replace(/\s/g, '').startsWith(start)).toBe(true)
    expect(short[Number(ref) - 1].text).toContain(text)
  }
  const room = (w: number) => Math.floor((w - 2 * RACI_SHEET.turnedPad) / RACI_SHEET.turnedLh)
  const lines = linesOf(matrix)
  // каждая строка — ровно один раз; повторённые в начале листа заголовки — сверх того
  expect(pages.flatMap((p) => p.rows.filter((r) => !r.continued).map((r) => r.index))).toEqual(
    lines.map((_, i) => i),
  )
  expect(sets.flatMap((s) => matrix.columns.slice(s.from, s.to + 1).map((c) => c.node.id))).toEqual(
    matrix.columns.map((c) => c.node.id),
  )
  expect(headH).toBeCloseTo(bandH.reduce((a, b) => a + b, columnH))
  pages.forEach((p, n) => {
    const totals = n === pages.length - 1 ? RACI_SHEET.totals : 0
    expect(headH + p.h + totals).toBeLessThanOrEqual(size.height + 0.01)
    let y = 0
    for (const r of p.rows) {
      expect(r.y).toBeCloseTo(y)
      y += r.h
      const { line } = r
      expect(line).toEqual(lines[r.index])
      expect(glued(r.name)).toBe(
        `${titleOf(line)}${r.continued ? '(продолжение)' : ''}`.replace(/\s/g, ''),
      )
      const notes = glued(r.notes.flat().map((m) => m.text))
      if (line.kind === 'process' && line.row.mark)
        expect(notes).toContain(line.row.mark.replace(/\s/g, ''))
      if (line.kind === 'document')
        expect(notes.replace(/·/g, '')).toBe(documentText(line.document).replace(/[\s·]/g, ''))
    }
    // заголовок этапа и гейт — не последней строкой листа; лист без своего этапа называет его
    expect(['stage', 'gate']).not.toContain(p.rows.at(-1)!.line.kind)
    if (matrix.groups.length > 0) expect(p.rows[0].line.kind).toBe('stage')
    p.rows.forEach((r, i) => {
      if (['document', 'none'].includes(r.line.kind))
        expect(p.rows.slice(0, i).some((x) => x.line.kind === 'gate')).toBe(true)
    })
  })
  sets.forEach((s, i) => {
    const own = matrix.columns.slice(s.from, s.to + 1)
    expect(label + own.length * column).toBeLessThanOrEqual(size.width + 0.01)
    heads[i].columns.forEach((c, k) => {
      holds(c.name, own[k].node.name)
      holds(c.person, own[k].person ?? '')
      // узел-столбец — от конца своих полос до низа шапки
      const top = bandH.slice(0, own[k].path.length).reduce((a, b) => a + b, 0)
      expect(c.top).toBeCloseTo(top)
      // в пределах столбца — и строк, и длины
      const length = turned ? headH - top - 2 * RACI_SHEET.turnedPad : column - 2 * RACI_SHEET.padX
      for (const line of c.name)
        expect(measureText(line, FS.caption, true)).toBeLessThanOrEqual(length)
      for (const line of c.person) expect(measureText(line, FS.caption)).toBeLessThanOrEqual(length)
      if (turned) expect(c.name.length + c.person.length).toBeLessThanOrEqual(room(column))
      else
        expect(
          (c.name.length + c.person.length) * RACI_SHEET.lh + 2 * RACI_SHEET.padY,
        ).toBeLessThanOrEqual(headH - top + 0.01)
    })
    // полосы накрывают все столбцы, у которых есть этот предок, и только их; оборванная на прежнем листе — «(продолжение)»
    for (const [depth, band] of heads[i].bands.entries()) {
      expect(band.flatMap((b) => Array.from({ length: b.span }, (_, n) => b.from + n))).toEqual(
        own.flatMap((c, n) => (c.path.length > depth ? [n] : [])),
      )
      for (const b of band) {
        const w = b.span * column
        const name = own[b.from].path[depth]
        holds(
          b.lines,
          b.lines.join(' ').includes('(продолжение)') && !glued(b.lines).includes('…')
            ? `${name} (продолжение)`
            : name,
        )
        const length = b.turned ? bandH[depth] - 2 * RACI_SHEET.turnedPad : w - 2 * RACI_SHEET.padX
        for (const line of b.lines)
          expect(measureText(line, FS.caption, true)).toBeLessThanOrEqual(length)
        if (b.turned) expect(b.lines.length).toBeLessThanOrEqual(room(w))
        else
          expect(b.lines.length * RACI_SHEET.lh + 2 * RACI_SHEET.padY).toBeLessThanOrEqual(
            bandH[depth],
          )
      }
      const before = matrix.columns[s.from - 1]
      const pathOf = (c: typeof before | undefined) =>
        c && c.path.length > depth ? c.path.slice(0, depth + 1).join('|') : null
      if (pathOf(before) !== null && pathOf(before) === pathOf(own[0]))
        expect(band[0].lines.join(' ')).toContain('(продолжение)')
    }
  })
}

describe('матрица по листам', () => {
  it.each(SETS)('%s: строки и столбцы — ровно по разу, шапка целиком', (_, view, size) => {
    const fixture = view()
    for (const level of ['block', 'direction', 'position'] as const) {
      for (const empty of [false, true]) checkRaci(matrixOf(fixture, level, empty), size)
      // столбцы участников — разной глубины
      const mixed = matrixOf(fixture, level, false, mixedParticipants(fixture))
      expect(mixed.columns.length).toBeGreaterThan(0)
      checkRaci(mixed, size)
      for (const rows of ['stages', 'gates'] as const)
        checkRaci(matrixOf(fixture, level, false, [], rows), size)
    }
  })

  it('по этапам: на любой высоте листа заголовок не отрывается, продолжение названо', () => {
    const matrix = matrixOf(developerView(), 'block', false, [], 'gates')
    let continued = 0
    for (let height = 300; height < 1000; height += 13) {
      checkRaci(matrix, { width: 1512, height })
      const { pages } = planRaci(matrix, 1512, height)
      continued += pages.flatMap((p) => p.rows.filter((r) => r.continued)).length
      // продолжение — только в начале листа
      for (const { rows } of pages) expect(rows.slice(2).some((r) => r.continued)).toBe(false)
    }
    expect(continued).toBeGreaterThan(10)
  })

  it('участники: немного столбцов — названия горизонтально, на любом уровне', () => {
    const view = developerView()
    const who = ['b:Синт-Блок финансов', `p:${ownerKey(1)}`]
    for (const level of ['block', 'position'] as const) {
      const plan = planRaci(matrixOf(view, level, false, who), A3.width, A3.height)
      expect(plan.sets).toHaveLength(1)
      expect(plan.turned).toBe(false)
      expect(plan.column).toBeGreaterThanOrEqual(RACI_SHEET.column)
    }
  })

  it('нет столбцов: процессы — на всю ширину, набор один', () => {
    const matrix = { ...matrixOf(developerView(), 'block'), columns: [] }
    const plan = planRaci(matrix, 1500, 900)
    expect(plan.sets).toEqual([{ from: 0, to: -1 }])
    expect(plan.label).toBe(1500)
    expect(plan.pages.flatMap((p) => p.rows)).toHaveLength(matrix.rows.length)
  })

  it('слово в названии столбца не рвётся: горизонтально — до 150 px, повёрнуто — вся высота шапки', () => {
    const view = largeView()
    view.structure.blocks[0].name = 'Инвестиционно-юридическое (предположительно)'
    const block = planRaci(matrixOf(view, 'block'), 1512, 940)
    expect(block.turned).toBe(false)
    expect(block.column).toBeGreaterThanOrEqual(140)
    expect(block.heads[0].columns[0].name).toContain('(предположительно)')
    view.structure.blocks[0].directions[0].name = 'Инвестиционно-юридическое (предположительно)'
    const direction = planRaci(matrixOf(view, 'direction'), 1512, 940)
    expect(direction.turned).toBe(true)
    expect(direction.heads[0].columns[0].name).toEqual([
      'Инвестиционно-',
      'юридическое',
      '(предположительно)',
    ])
  })

  it('размер демо-набора: 22 столбца и больше на листе A3, строки — в одну линию, хвоста нет', () => {
    const view = demoSizeView()
    const at = (level: 'block' | 'direction' | 'position') =>
      planRaci(matrixOf(view, level), 1512, 920)
    const sizes = (level: 'block' | 'direction' | 'position') => {
      const { sets, pages } = at(level)
      return [sets.map((s) => s.to - s.from + 1), pages.length]
    }
    expect(sizes('position')).toEqual([[22, 22, 22, 20], 2])
    expect(sizes('direction')).toEqual([[21, 21], 2])
    expect(sizes('block')).toEqual([[9], 2])
    expect(at('position').column).toBe(50)
    for (const level of ['block', 'direction', 'position'] as const) {
      const rows = at(level).pages.map((p) => p.rows)
      expect(rows.flat().filter((r) => r.inline && r.h === 24).length).toBeGreaterThan(30)
      expect(rows[rows.length - 1].length).toBeGreaterThan(10)
    }
  })

  it('одна-две последние строки не остаются на отдельном листе', () => {
    const matrix = matrixOf(developerView(), 'block')
    for (let height = 400; height < 1000; height += 7) {
      const { pages } = planRaci(matrix, 1512, height)
      if (pages.length > 1) expect(pages[pages.length - 1].rows.length).toBeGreaterThan(2)
    }
  })
})

describe('общие расчёты листа', () => {
  it('столбцы делятся поровну', () => {
    expect(columnSets(20, 1200, 150).sets).toEqual([
      { from: 0, to: 6 },
      { from: 7, to: 13 },
      { from: 14, to: 19 },
    ])
    expect(columnSets(3, 100, 150).sets).toHaveLength(3)
    expect(columnSets(1, 1200, 120, 264).width).toBe(264)
  })

  it('слово шире строки делится после дефиса, без дефиса — по знакам, без потерь', () => {
    expect(textLines('Строительно-монтажные работы', 118, FS.caption, true)).toEqual([
      'Строительно-',
      'монтажные',
      'работы',
    ])
    const lines = textLines('сверхдлинноесловобезпробелов', 60, FS.caption)
    expect(lines.length).toBeGreaterThan(2)
    expect(lines.join('')).toBe('сверхдлинноесловобезпробелов')
  })

  it('отметки переносятся на строку ниже, легенда — в пределах ширины', () => {
    const marks = Array.from(
      { length: 6 },
      (_, i) => ({ kind: 'chip', text: `условие ${i}` }) as const,
    )
    const lines = markLines(marks, 150)
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.flat().map((m) => m.text)).toEqual(marks.map((m) => m.text))
    const key = keyLayout(
      marks.map((mark) => ({ sample: { kind: 'mark', mark }, text: 'пояснение' })),
      400,
    )
    expect(new Set(key.items.map((i) => i.y)).size).toBeGreaterThan(1)
    for (const i of key.items) expect(i.x + i.w).toBeLessThanOrEqual(400)
  })

  it('таблицы: первая — на остатке листа, если помещается', () => {
    expect(stackBlocks([100, 300], 500, 350, 20)).toEqual([
      { sheet: 0, y: 370 },
      { sheet: 1, y: 0 },
    ])
    expect(stackBlocks([200], 500, 400, 20)).toEqual([{ sheet: 1, y: 0 }])
  })

  it('место под колонтитулом и имя файла', () => {
    expect(sheetArea('a3', 4).h).toBeLessThan(sheetArea('a3', 3).h)
    expect(sheetArea('a2', 3).w).toBeGreaterThan(sheetArea('a3', 3).w)
    const date = new Date(2026, 11, 8)
    expect(viewPdfFileName('stages', 'Управляющая компания', date)).toBe(
      'Этапы_и_гейты-Управляющая_компания-08122026.pdf',
    )
    expect(viewPdfFileName('raci', 'Застройщик', date)).toBe('Матрица_RACI-Застройщик-08122026.pdf')
  })
})
