import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BASE_SCALE, PAGE_MARGIN, type PaperFormat } from '../../orgchart/pdf/pages'
import {
  createPdf,
  drawLogo,
  parseSvg,
  PDF_FONT,
  placeSvg,
  SVG_NS,
  withOffscreenHost,
} from '../../orgchart/pdf/pdfKit'
import { resolvedTheme, type ChartTheme } from '../../orgchart/theme'
import { displayCode } from '../../processes/model'
import { NO_OWNER } from '../gridLayout'
import { cleanText, ownerRelation } from '../highlight'
import type { RaciMatrix } from '../raci'
import { MODEL_ROLES, ROLE_WORDS } from '../structure'
import { NO_EXECUTOR_KEY } from '../structureGrid'
import type { AppendixTable } from './appendix'
import { planGrid, type GridPagesInput, type GridPlan } from './gridPages'
import { GridSheetSvg, type GridLook } from './GridSheetSvg'
import { KeySvg } from './MarksSvg'
import { planRaci, RACI_SHEET } from './raciPages'
import { RaciSheetSvg } from './RaciSheetSvg'
import { MODEL_PDF_TITLE, pdfDateText } from './sheet'
import { cellLines, planTablePages, TABLE } from './tables'
import { TableSvg } from './TableSvg'
import {
  CAPTION,
  keyLayout,
  setText,
  sheetArea,
  stackBlocks,
  VIEW_TITLES,
  viewPdfFileName,
  type KeyItem,
  type SheetArea,
  type SheetView,
} from './viewSheets'

/**
 * PDF сетки «Этапы и гейты» и матрицы RACI (спринт 62, ADR-47, ADR-48): весь вид, а не видимая часть, —
 * из тех же расчётов, что на экране. Векторный текст, шрифт Open Sans, масштаб всегда 100 %. ФИО — как на
 * экране (ADR-27); в имени файла — вид, контур и дата. Между листами управление отдаётся странице.
 */

export interface ViewPdfBase {
  contour: string
  /** название организации; не задано — null */
  organization: string | null
  /** разрез, уровень, сценарий, подсветка — словами, по строке */
  notes: readonly string[]
  paper: PaperFormat
  logoSrc: string | null
  /** название сервиса — автор в свойствах PDF */
  creator: string
  date?: Date
}

interface Sheet {
  /** «Этапы 1–6 из 12» */
  part: string | null
  content: ReactElement
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve))

async function writePdf(
  view: SheetView,
  { contour, organization, notes, paper, logoSrc, creator, date = new Date() }: ViewPdfBase,
  sheetsOf: (area: SheetArea) => Sheet[],
): Promise<{ filename: string; sheets: number }> {
  const theme = resolvedTheme()
  // матрица — свой раздел (ADR-49): заголовок листа — её, вид в строке места не повторяется
  const title = view === 'raci' ? VIEW_TITLES.raci : MODEL_PDF_TITLE
  const { doc, logo } = await createPdf(paper, title, logoSrc, creator)
  const right = doc.internal.pageSize.getWidth() - PAGE_MARGIN
  const textX = PAGE_MARGIN + (logo ? (22 * logo.w) / logo.h + 24 : 0)
  const wrap = (text: string) => cellLines(text, right - CAPTION.right - textX, CAPTION.size)
  const place = wrap(
    [organization, contour, view === 'raci' ? null : VIEW_TITLES[view]].filter(Boolean).join(' · '),
  )
  const lines = [...place, ...notes.flatMap(wrap)]
  const area = sheetArea(paper, lines.length)
  const sheets = sheetsOf(area)

  const header = (n: number, part: string | null) => {
    if (n > 1) doc.addPage(paper, 'landscape')
    drawLogo(doc, logo, PAGE_MARGIN, PAGE_MARGIN)
    doc.setFont(PDF_FONT, 'bold').setFontSize(14).setTextColor(theme.color('ink-900'))
    doc.text(title, textX, PAGE_MARGIN + 11)
    doc.setFont(PDF_FONT, 'normal').setFontSize(CAPTION.size)
    lines.forEach((line, i) => {
      doc.setTextColor(theme.color(i < place.length ? 'grey-500' : 'ink-900'))
      doc.text(line, textX, PAGE_MARGIN + 25 + i * CAPTION.lh)
    })
    doc.setTextColor(theme.color('grey-500'))
    ;[`Лист ${n} из ${sheets.length}`, pdfDateText(date), part].forEach((text, i) => {
      if (text) doc.text(text, right, PAGE_MARGIN + 11 + i * CAPTION.lh, { align: 'right' })
    })
    const y = PAGE_MARGIN + area.headerH - 10
    doc.setDrawColor(theme.color('grey-300')).setLineWidth(0.75)
    doc.line(PAGE_MARGIN, y, right, y)
  }
  await withOffscreenHost(async (host) => {
    for (const [i, { part, content }] of sheets.entries()) {
      await pause()
      header(i + 1, part)
      await placeSvg(
        doc,
        host,
        parseSvg(
          renderToStaticMarkup(
            <svg xmlns={SVG_NS} width={area.w} height={area.h} viewBox={`0 0 ${area.w} ${area.h}`}>
              {content}
            </svg>,
          ),
        ),
        {
          x: PAGE_MARGIN,
          y: PAGE_MARGIN + area.headerH,
          width: area.w * BASE_SCALE,
          height: area.h * BASE_SCALE,
        },
      )
    }
  })
  await pause()
  const filename = viewPdfFileName(view, contour, date)
  doc.save(filename)
  return { filename, sheets: sheets.length }
}

// ---------- сетка ----------

export interface GridPdfInput extends ViewPdfBase, Omit<GridPagesInput, 'width' | 'height'> {
  look: GridLook
  /** разрез «По структуре» */
  structure: boolean
}

const mark = (kind: 'text' | 'chip' | 'gate', text: string): KeyItem['sample'] => ({
  kind: 'mark',
  mark: { kind, text },
})

/**
 * Пояснения к тому, что может быть в файле; с готовой разбивкой — только к тому, что в нём есть: отметки
 * — по карточкам листов, вид связи — по нарисованным линиям, «на других листах» — по самой разбивке.
 */
function gridKey({ model, edges, look, structure }: GridPdfInput, plan?: GridPlan): KeyItem[] {
  const cards = model.rows.flatMap((r) => r.items)
  const isOff = (c: (typeof cards)[number]) => look.inactive.has(c.process.number)
  const isDim = (c: (typeof cards)[number]) =>
    isOff(c) || (look.lit !== null && !look.lit.has(c.process.number))
  const bright = cards.filter((c) => !isDim(c))
  const marks = plan
    ? new Set(
        plan.sets.flatMap((_, s) =>
          plan.pages.flatMap((_, p) =>
            plan.cardsOf(s, p).flatMap((c) => c.marks.flat().map((m) => m.kind)),
          ),
        ),
      )
    : null
  const drawn = plan?.links.filter((l) => l.sheet !== null).map((l) => l.link)
  const offEdge = (edge: string) => look.inactiveEdges?.has(edge) ?? false
  /** линии бледные и вне подсветки цветом о владельце не говорят */
  const lines = (transfer: boolean) =>
    drawn
      ? drawn.some(
          (l) =>
            l.transfer === transfer && !offEdge(l.edge) && (look.litEdges?.has(l.edge) ?? true),
        )
      : edges.length > 0
  const items: (KeyItem | false)[] = [
    ...(structure
      ? MODEL_ROLES.filter((role) => bright.some((c) => c.role === role)).map((role): KeyItem => ({
          sample: { kind: 'role', role },
          text: ROLE_WORDS[role].verb,
        }))
      : []),
    bright.some((c) => c.below) && {
      sample: { kind: 'below' },
      text: 'роль у подчинённой должности',
    },
    (marks?.has('gate') ?? cards.some((c) => c.gates.length > 0)) && {
      sample: mark('gate', 'для G1'),
      text: 'готовит документ для гейта',
    },
    cards.some((c) => c.span.total > 1) && {
      sample: mark('text', '1 из 2'),
      text: 'процесс идёт несколько раз',
    },
    cards.some((c) => c.conditions) && {
      sample: mark('chip', 'условие'),
      text: 'нужен не в каждом проекте',
    },
    cards.some(isOff) && { sample: { kind: 'struck' }, text: 'не действует в выбранном сценарии' },
    cards.some((c) => isDim(c) && !isOff(c)) && {
      sample: { kind: 'dim' },
      text: 'вне подсветки',
    },
    lines(true) && {
      sample: { kind: 'line', tone: 'transfer' },
      text: 'работа переходит другому владельцу',
    },
    lines(false) && {
      sample: { kind: 'line', tone: 'own' },
      text: 'остаётся у того же владельца',
    },
    (drawn?.some((l) => offEdge(l.edge)) ?? (look.inactiveEdges?.size ?? 0) > 0) && {
      sample: { kind: 'line', tone: 'off' },
      text: 'связь не действует в сценарии',
    },
    (plan ? plan.links.some((l) => l.sheet === null) : edges.length > 0) && {
      sample: mark('text', 'из 1.2 · в 3.2'),
      text: 'связи с процессами на других листах',
    },
  ]
  return items.filter((item) => item !== false)
}

const RELATION = {
  transfer: 'переходит другому',
  same: 'тот же',
  unknown: 'не указан',
} as const

const OFF = ' (не действует в сценарии)'

/** Процессы без этапа и все связи сетки: у связи — условие целиком и листы. */
function gridTables({ model, look }: GridPdfInput, plan: GridPlan): AppendixTable[] {
  const process = new Map(
    model.rows.flatMap((r) => r.items.map((c) => [c.process.number, c.process] as const)),
  )
  const name = (number: string) => {
    const p = process.get(number)!
    return `${displayCode(p)} ${p.name}`
  }
  const tables: AppendixTable[] = [
    {
      title: `Без этапа · ${model.unstaged.length}`,
      empty: '',
      columns: [
        { title: 'Код', share: 0.1 },
        { title: 'Процесс', share: 0.5 },
        { title: 'Владелец', share: 0.4 },
      ],
      rows: model.unstaged.map((p) => {
        const off = look.inactive.has(p.number)
        return {
          cells: [displayCode(p), `${p.name}${off ? OFF : ''}`, cleanText(p.owner) || NO_OWNER],
          muted: off || (look.lit !== null && !look.lit.has(p.number)),
        }
      }),
    },
    {
      title: `Связи · ${plan.links.length}`,
      empty: '',
      columns: [
        { title: 'Откуда', share: 0.28 },
        { title: 'Куда', share: 0.28 },
        { title: 'Владелец', share: 0.12 },
        { title: 'Условие', share: 0.2 },
        { title: 'Где на листах', share: 0.12 },
      ],
      rows: plan.links.map(({ link, sheet, ends }) => {
        const off = look.inactiveEdges?.has(link.edge) ?? false
        return {
          cells: [
            name(link.from),
            `${name(link.to)}${off ? OFF : ''}`,
            RELATION[ownerRelation(process.get(link.from)!, process.get(link.to)!)],
            link.condition?.full.replace('Связь действует при условии — ', '') ?? '',
            sheet === null
              ? `листы ${ends[0] + 1} и ${ends[1] + 1}`
              : `линия на листе ${sheet + 1}`,
          ],
          muted: off || (look.litEdges !== null && !look.litEdges.has(link.edge)),
        }
      }),
    },
  ]
  return tables.filter((t) => t.rows.length > 0)
}

const TABLE_GAP = 20

/** Таблицы после листов вида; `used` — занято на последнем из них, px. */
function addTables(
  sheets: Sheet[],
  tables: readonly AppendixTable[],
  area: SheetArea,
  used: number,
  theme: ChartTheme,
): void {
  const blocks = tables.flatMap((table) => {
    const columns = table.columns.map((c) => ({ title: c.title, width: c.share * area.w }))
    const pages = planTablePages(
      columns,
      table.rows.map((r) => r.cells),
      { ...TABLE, height: area.h - TABLE.titleH },
    )
    const muted = new Set(table.rows.flatMap((r, i) => (r.muted ? [i] : [])))
    return pages.pages.map((page, i) => {
      const last = page.rows[page.rows.length - 1]
      return {
        h: TABLE.titleH + last.y + last.h,
        content: (
          <TableSvg
            title={table.title}
            continued={i > 0}
            columns={columns}
            plan={pages}
            page={page}
            muted={muted}
            empty={table.empty}
            width={area.w}
            theme={theme}
          />
        ),
      }
    })
  })
  const at = stackBlocks(
    blocks.map((b) => b.h),
    area.h,
    used,
    TABLE_GAP,
  )
  const first = sheets.length - 1
  blocks.forEach(({ content }, i) => {
    const n = first + at[i].sheet
    const block = <g transform={`translate(0 ${at[i].y})`}>{content}</g>
    if (n < sheets.length)
      sheets[n] = {
        ...sheets[n],
        content: (
          <>
            {sheets[n].content}
            {block}
          </>
        ),
      }
    else sheets.push({ part: null, content: block })
  })
}

const UNCOUNTED =
  'подписи строк считают и группы процессов верхнего уровня, и процессы без этапа — карточек у них нет'

/** «Владеет N» больше числа карточек: у групп уровня 1 и процессов без этапа карточек нет. */
const captionsExceed = ({ rows }: GridPdfInput['model']): boolean =>
  rows.some(
    (row) =>
      'caption' in row &&
      'count' in row &&
      // «Без исполнителя» сам называет скрытые и процессы без этапа
      row.key !== NO_EXECUTOR_KEY &&
      row.caption !== '' &&
      Number(row.count) > new Set(row.items.map((c) => c.process.number)).size,
  )

export function exportGridPdf(input: GridPdfInput): Promise<{ filename: string; sheets: number }> {
  // в строке разреза, а не отдельной: ещё одна строка колонтитула убавила бы место на каждом листе
  const [cut, ...rest] = input.notes
  const notes = captionsExceed(input.model) ? [`${cut} · ${UNCOUNTED}`, ...rest] : input.notes
  return writePdf('stages', { ...input, notes }, (area) => {
    const theme = resolvedTheme()
    const { model, look } = input
    // место — под всю возможную легенду: какие пояснения нужны, известно только после разбивки
    const height = area.h - keyLayout(gridKey(input), area.w).h
    const build = (even: boolean) => {
      const plan = planGrid({ ...input, width: area.w, height, even })
      const key = keyLayout(gridKey(input, plan), area.w)
      const sheets: Sheet[] = plan.sets.flatMap((set, s) =>
        plan.pages.map((_, p) => ({
          part: setText('Этапы', set, model.columns.length),
          content: (
            <>
              <KeySvg items={key.items} theme={theme} />
              <g transform={`translate(0 ${key.h})`}>
                <GridSheetSvg
                  model={model}
                  plan={plan}
                  set={s}
                  page={p}
                  look={look}
                  theme={theme}
                />
              </g>
            </>
          ),
        })),
      )

      addTables(
        sheets,
        gridTables(input, plan),
        area,
        key.h + plan.head.h + plan.pages[plan.pages.length - 1].h,
        theme,
      )
      return { sheets, tail: plan.tail }
    }
    const plain = build(false)
    if (!plain.tail) return plain.sheets
    // таблицы после сетки занимают остаток последнего листа: без хвоста листов не должно стать больше
    const even = build(true)
    return even.sheets.length <= plain.sheets.length ? even.sheets : plain.sheets
  })
}

// ---------- матрица ----------

export function exportRaciPdf(
  input: ViewPdfBase & { matrix: RaciMatrix },
): Promise<{ filename: string; sheets: number }> {
  return writePdf('raci', input, (area) => {
    const theme = resolvedTheme()
    const { matrix } = input
    const key = keyLayout(
      MODEL_ROLES.map((role) => ({
        sample: { kind: 'letter' as const, role },
        text: ROLE_WORDS[role].verb,
      })),
      area.w,
    )
    const plan = planRaci(matrix, area.w, area.h - key.h)
    const sheets: Sheet[] = plan.sets.flatMap((set, s) =>
      plan.pages.map((_, p) => ({
        part: setText('Столбцы', set, matrix.columns.length),
        content: (
          <>
            <KeySvg items={key.items} theme={theme} />
            <g transform={`translate(0 ${key.h})`}>
              <RaciSheetSvg matrix={matrix} plan={plan} set={s} page={p} theme={theme} />
            </g>
          </>
        ),
      })),
    )
    if (plan.short.length > 0)
      addTables(
        sheets,
        [
          {
            title: `Полные названия столбцов · ${plan.short.length}`,
            empty: '',
            columns: [
              { title: 'Номер', share: 0.08 },
              { title: 'Название', share: 0.52 },
              { title: 'Где в структуре', share: 0.4 },
            ],
            rows: plan.short.map(({ text, path }, i) => ({
              cells: [`(${i + 1})`, text, path.join(' · ')],
              muted: false,
            })),
          },
        ],
        area,
        key.h + plan.headH + plan.pages[plan.pages.length - 1].h + RACI_SHEET.totals,
        theme,
      )
    return sheets
  })
}
