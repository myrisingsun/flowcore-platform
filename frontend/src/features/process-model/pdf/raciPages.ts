import { FS } from '../../orgchart/text'
import {
  bandLevels,
  bandsOf,
  gateTitle,
  linesOf,
  NO_DOCUMENTS,
  sourceText,
  stagesText,
  stageTitle,
  type RaciColumn,
  type RaciLine,
  type RaciMatrix,
} from '../raci'
import { measureText } from './measure'
import {
  columnSets,
  MARK,
  markLines,
  textLines,
  type ColumnSet,
  type PlacedMark,
} from './viewSheets'

/**
 * Матрица RACI по листам PDF (спринт 62, ADR-48): чистая функция. Источник — `raciMatrix`, а не таблица
 * на экране: поиск на файл не влияет. Столбцы делятся на наборы, строки — на страницы; шапка и первый
 * столбец — на каждом листе, итоги — под последней строкой каждого набора.
 *
 * Названия столбцов горизонтальные, пока все столбцы помещаются на один лист; иначе повёрнуты на 90°:
 * столбец — ширина трёх строк текста, а не слова. Столбцы участников (спринт 64) бывают разной глубины:
 * узел-столбец занимает шапку от конца своих полос до низа.
 * Название, которому не хватило места, кончается отсылкой «… (3)» — целиком оно в `short`.
 *
 * По этапам (спринт 65): заголовок этапа и гейт не отрываются от следующей строки; лист, который начинается
 * не с этапа, повторяет заголовок этапа — и гейта, если дальше его документы — с «(продолжение)».
 */

export const RACI_SHEET = {
  /** первый столбец: место, оставшееся от столбцов структуры, — в этих пределах */
  label: 280,
  maxLabel: 460,
  /** столбец с горизонтальным названием */
  column: 120,
  /** шире наименьшего, пока слово в шапке не помещается целиком, но не больше */
  wordColumn: 150,
  /** столбец не шире: на экране — вдвое от 132 px */
  maxColumn: 264,
  /** столбец с повёрнутым названием: три строки по `turnedLh` и поля `turnedPad` */
  turned: 50,
  turnedLh: 14,
  turnedPad: 4,
  /** длина повёрнутой строки вместе с полями */
  turnedMin: 56,
  turnedMax: 208,
  /** короче — только если так матрица займёт меньше страниц */
  turnedLeast: 176,
  padX: 8,
  padY: 4,
  lh: 16,
  letter: 20,
  /** документ и «документов нет» — под названием гейта; у гейта слева — ромб */
  indent: 18,
  totals: 68,
} as const

export interface RaciBand {
  /** столбцы набора, от 0 */
  from: number
  span: number
  lines: string[]
  /** название повёрнуто на 90° */
  turned: boolean
}

export interface RaciSetHead {
  bands: RaciBand[][]
  /** название и, у должности, кто на ней; `top` — верх столбца в шапке, под полосами его предков */
  columns: { name: string[]; person: string[]; top: number }[]
}

export interface RaciPageRow {
  /** место в `linesOf` */
  index: number
  line: RaciLine
  /** отступ текста слева */
  indent: number
  /** заголовок повторён в начале листа */
  continued: boolean
  y: number
  h: number
  name: string[]
  notes: PlacedMark[][]
  /** этапы — в последней строке названия, у правого края */
  inline: boolean
}

export interface RaciPage {
  rows: RaciPageRow[]
  h: number
}

export interface RaciPlan {
  sets: ColumnSet[]
  label: number
  column: number
  /** названия столбцов повёрнуты на 90° */
  turned: boolean
  heads: RaciSetHead[]
  /** высота полос и строки названий — одна на все листы */
  bandH: number[]
  columnH: number
  headH: number
  pages: RaciPage[]
  /** не поместились в шапку: номер отсылки — место + 1 */
  short: { text: string; path: string[] }[]
}

const { turnedLh, turnedPad, turnedMin, turnedMax, turnedLeast } = RACI_SHEET
const CONTINUED = '(продолжение)'

const wordsOf = (text: string) => text.split(/\s+|(?<=-)/)
/** Слова целиком помещаются в строку. */
const whole = (text: string, width: number, bold = true) =>
  wordsOf(text).every((w) => measureText(w, FS.caption, bold) <= width)
const turnedLines = (width: number) => Math.floor((width - 2 * turnedPad) / turnedLh)
const inner = (h: number) => h - 2 * turnedPad

/** Наименьшая высота шапки, при которой все повёрнутые названия помещаются, — или предел. */
function turnedHeight(fits: ((width: number) => boolean)[], max: number): number {
  let h: number = turnedMin
  let left = fits
  while (h < max) {
    left = left.filter((fit) => !fit(inner(h)))
    if (left.length === 0) break
    h = Math.min(max, h + 8)
  }
  return h
}

export function planRaci(matrix: RaciMatrix, width: number, height: number): RaciPlan {
  const { columns } = matrix
  const lines = linesOf(matrix)
  const { padX, padY, lh } = RACI_SHEET
  const count = columns.length

  // ---------- ширина ----------
  const words = [...bandsOf(columns).flatMap((band) => band.map((b) => b.name))]
    .concat(columns.map((c) => c.node.name))
    .flatMap(wordsOf)
  const word = Math.max(0, ...words.map((w) => measureText(w, FS.caption, true))) + 2 * padX
  const flat = Math.min(RACI_SHEET.wordColumn, Math.max(RACI_SHEET.column, Math.ceil(word)))
  const turned = count * flat > width - RACI_SHEET.label
  const least = turned ? RACI_SHEET.turned : flat
  const { sets } = columnSets(count, width - RACI_SHEET.label, least)
  const size = sets[0].to + 1
  // ни у кого нет ролей в структуре: столбец процессов — единственный
  const label = count === 0 ? width : Math.min(RACI_SHEET.maxLabel, width - size * least)
  const column =
    count === 0 ? 0 : turned ? least : Math.min(RACI_SHEET.maxColumn, (width - label) / size)

  // ---------- шапка ----------
  /** строк полос — одна на все листы, даже если на листе только блоки */
  const levels = bandLevels(columns)
  const parts = sets.map((set, n) => {
    const own = columns.slice(set.from, set.to + 1)
    const before = columns[set.from - 1]
    const last = n > 0 ? bandsOf([before], levels) : null
    return bandsOf(own, levels).map((band, depth) =>
      band.map((b) => ({
        ...b,
        path: own[b.from].path.slice(0, depth),
        continued: b.from === 0 && last?.[depth][0]?.id === b.id,
      })),
    )
  })
  type Part = (typeof parts)[number][number][number]
  const full = (b: Part) => (b.continued ? `${b.name} ${CONTINUED}` : b.name)
  const most = (list: readonly number[]) => Math.max(1, ...list) * lh + 2 * padY
  const headOf = (max: number) => {
    const short: RaciPlan['short'] = []
    const refs = new Map<string, number>()
    const refOf = (id: string, text: string, path: string[]) => {
      if (!refs.has(id)) refs.set(id, short.push({ text, path }))
      return refs.get(id)!
    }
    /** Не больше `most` строк; не поместилось — «… (3)». */
    const clip = (text: string, at: number, bold: boolean, most: number, ref: () => number) => {
      const lines = textLines(text, at, FS.caption, bold)
      if (lines.length <= most) return lines
      const tail = `… (${ref()})`
      let last = lines[most - 1]
      while (last && measureText(last + tail, FS.caption, bold) > at) last = last.slice(0, -1)
      return [...lines.slice(0, most - 1), last.trimEnd() + tail]
    }
    const depths = parts[0].map((_, depth) => {
      const all = parts.flatMap((p) => p[depth])
      const flatLines = (b: Part) =>
        textLines(full(b), b.span * column - 2 * padX, FS.caption, true)
      const stands = (b: Part) => whole(full(b), b.span * column - 2 * padX)
      // повёрнуто — только то, что уже своего названия: слово рвётся или строк больше двух
      const narrow = turned ? all.filter((b) => !stands(b) || flatLines(b).length > 2) : []
      const rest = all.filter((b) => !narrow.includes(b))
      const h = Math.max(
        most(rest.map((b) => flatLines(b).length)),
        narrow.length === 0
          ? 0
          : turnedHeight(
              narrow.map((b) => (at) => {
                const text = full(b)
                return (
                  whole(text, at) &&
                  textLines(text, at, FS.caption, true).length <= turnedLines(b.span * column)
                )
              }),
              max,
            ),
      )
      const place = (b: Part): RaciBand => {
        const { from, span } = b
        const lines = flatLines(b)
        if (!turned || (stands(b) && most([lines.length]) <= h))
          return { from, span, lines, turned: false }
        const room = turnedLines(span * column)
        const ref = () => refOf(b.id, b.name, b.path)
        const all = textLines(full(b), inner(h), FS.caption, true)
        return {
          from,
          span,
          turned: true,
          lines:
            all.length <= room
              ? all
              : b.continued
                ? [...clip(b.name, inner(h), true, room - 1, ref), CONTINUED]
                : clip(b.name, inner(h), true, room, ref),
        }
      }
      return { h, bands: parts.map((p) => p[depth].map(place)) }
    })
    const bandH = depths.map((d) => d.h)
    const topOf = (c: RaciColumn) => bandH.slice(0, c.path.length).reduce((sum, h) => sum + h, 0)
    const bandsH = bandH.reduce((sum, h) => sum + h, 0)
    /** место, которое столбцу добавляют строки полос ниже его начала */
    const above = (c: RaciColumn) => bandsH - topOf(c)

    const room = turnedLines(column)
    const fitsColumn = (c: RaciColumn) => (width: number) => {
      const { node, person } = c
      const at = width + above(c)
      return (
        whole(node.name, at) &&
        textLines(node.name, at, FS.caption, true).length +
          (person === null ? 0 : textLines(person, at, FS.caption).length) <=
          room
      )
    }
    const turnedH = turned ? turnedHeight(columns.map(fitsColumn), max) : 0
    const heads = sets.map((set, n): RaciSetHead => ({
      bands: depths.map((d) => d.bands[n]),
      columns: columns.slice(set.from, set.to + 1).map((c) => {
        const { node, person, path } = c
        const top = topOf(c)
        if (!turned)
          return {
            top,
            name: textLines(node.name, column - 2 * padX, FS.caption, true),
            person: person === null ? [] : textLines(person, column - 2 * padX, FS.caption),
          }
        const ref = () =>
          refOf(node.id, person === null ? node.name : `${node.name} — ${person}`, path)
        const at = inner(turnedH) + above(c)
        const who = person === null ? [] : clip(person, at, false, 1, ref)
        return { top, name: clip(node.name, at, true, room - who.length, ref), person: who }
      }),
    }))
    const columnH = turned
      ? turnedH
      : Math.max(
          most([]),
          ...heads.flatMap((h) =>
            h.columns.map((c) => most([c.name.length + c.person.length]) - (bandsH - c.top)),
          ),
        )
    return { heads, bandH, columnH, headH: bandsH + columnH, short }
  }

  // ---------- строки ----------
  type Placed = Omit<RaciPageRow, 'y'>
  const at = label - 2 * padX
  /** заголовки занимают и место столбцов: их букв в строке нет */
  const across = at + Math.min(...sets.map((s) => s.to - s.from + 1)) * column
  const heading = (line: RaciLine, index: number, continued = false): Placed => {
    const [text, indent] =
      line.kind === 'stage'
        ? [stageTitle(line.stage), 0]
        : line.kind === 'gate'
          ? [gateTitle(line.gate), RACI_SHEET.indent]
          : [NO_DOCUMENTS, RACI_SHEET.indent]
    const name = textLines(
      continued ? `${text} ${CONTINUED}` : text,
      across - indent,
      FS.caption,
      line.kind !== 'none',
    )
    const h = name.length * lh + 2 * padY
    return { index, line, indent, continued, h, name, notes: [], inline: false }
  }
  const placed = lines.map((line, index): Placed => {
    if (line.kind !== 'process' && line.kind !== 'document') return heading(line, index)
    const isProcess = line.kind === 'process'
    const indent = isProcess ? 0 : RACI_SHEET.indent
    const width = at - indent
    const [title, about, frame] = isProcess
      ? [`${line.row.code} ${line.row.process.name}`, stagesText(line.row.spans), line.row.mark]
      : [
          line.document.item.artifact.name,
          sourceText(line.document),
          line.document.note ?? line.document.mark,
        ]
    const name = textLines(title, width, FS.caption, true)
    let notes = markLines(
      [
        ...(about ? [{ kind: 'text', text: about } as const] : []),
        ...(frame ? [{ kind: 'frame', text: frame } as const] : []),
      ],
      width,
    )
    const last = notes[0]?.[notes[0].length - 1]
    const shift = last ? width - last.x - last.w : 0
    const inline =
      notes.length === 1 && measureText(name[name.length - 1], FS.caption, true) + 12 <= shift
    if (inline) notes = [notes[0].map((m) => ({ ...m, x: m.x + shift }))]
    const h = name.length * lh + (inline ? 0 : notes.length * MARK.lh) + 2 * padY
    return { index, line, indent, continued: false, h, name, notes, inline }
  })
  /** строка вместе с заголовками над ней; `lead` — что повторить, если с неё начнётся лист */
  interface Block {
    rows: Placed[]
    lead: Placed[]
  }
  const blocks: Block[] = []
  let above: Placed[] = []
  let stage: Placed | null = null
  let gate: Placed | null = null
  for (const row of placed) {
    const { kind } = row.line
    if (above.length === 0) {
      const inGate = kind === 'document' || kind === 'none'
      blocks.push({
        rows: [],
        lead: (kind === 'stage' ? [] : [stage, inGate ? gate : null])
          .filter((r) => r !== null)
          .map((r) => heading(r.line, r.index, true)),
      })
    }
    blocks[blocks.length - 1].rows.push(row)
    if (kind === 'stage') [stage, gate] = [row, null]
    if (kind === 'gate') gate = row
    above = kind === 'stage' || kind === 'gate' ? [...above, row] : []
  }
  const sheetRows = (list: readonly Block[]) => [
    ...(list[0]?.lead ?? []),
    ...list.flatMap((b) => b.rows),
  ]
  const sum = (list: readonly Block[]) => sheetRows(list).reduce((s, r) => s + r.h, 0)
  const splitBy = (free: number) => {
    const split: Block[][] = [[]]
    for (const block of blocks) {
      const page = split[split.length - 1]
      // последняя строка — на одном листе с итогами
      const extra = block === blocks[blocks.length - 1] ? RACI_SHEET.totals : 0
      if (page.length > 0 && sum([...page, block]) + extra > free) split.push([block])
      else page.push(block)
    }
    // хвост из одной-двух строк не остаётся на отдельном листе: две последние страницы — поровну
    if (split.length > 1) {
      const tail = split.splice(-2).flat()
      const cut = tail
        .map((_, i) => i)
        .slice(1)
        .map((i) => [i, sum(tail.slice(0, i)), sum(tail.slice(i)) + RACI_SHEET.totals])
        .filter(([, a, b]) => a <= free && b <= free)
        .sort((x, y) => Math.abs(x[1] - x[2]) - Math.abs(y[1] - y[2]))[0]
      const i = cut ? cut[0] : tail.length - 1
      split.push(tail.slice(0, i), tail.slice(i))
    }
    return split
  }
  let head = headOf(turnedMax)
  let split = splitBy(height - head.headH)
  for (let max = turnedMax - 8; turned && split.length > 1 && max >= turnedLeast; max -= 8) {
    const lower = headOf(max)
    const fewer = splitBy(height - lower.headH)
    if (fewer.length < split.length) [head, split] = [lower, fewer]
  }
  const pages = split.map((list): RaciPage => {
    let y = 0
    const own = sheetRows(list).map((row) => {
      const placedRow = { ...row, y }
      y += row.h
      return placedRow
    })
    return { rows: own, h: y }
  })
  return { sets, label, column, turned, ...head, pages }
}
