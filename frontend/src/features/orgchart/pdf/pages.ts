import type {
  OrgChartBlock,
  OrgChartDepartment,
  OrgChartPosition,
  OrgChartRoot,
  OrgMatrixLink,
} from '../../../api/orgchart'
import {
  blockItem,
  buildLayout,
  CONTINUED,
  POSITION,
  SIZE,
  type ItemOptions,
  type Layout,
  type LayoutOptions,
} from '../layout'
import { fmtUnits } from '../../requests/format'
import {
  blockCounts,
  deptCounts,
  deptId,
  occupied,
  rootCounts,
  type Counts,
  type Mode,
} from '../model'

export type PaperFormat = 'a3' | 'a2'

/** Размеры листа в pt (альбомная ориентация). */
export const PAPER_PT: Record<PaperFormat, [number, number]> = {
  a3: [1190.55, 841.89],
  a2: [1683.78, 1190.55],
}

export const PAGE_MARGIN = 28
export const HEADER_H = 44
/** 1 px схемы = 0,75 pt (100 %). */
export const BASE_SCALE = 0.75
/** Минимальный масштаб департамента; ниже — перенос на следующую страницу. */
export const MIN_SCALE = 0.6
/**
 * Колонок в ряду блоков на странице департамента: ряд помещается по ширине листа
 * в масштабе не ниже ~95 % (A3: 6 × 264 px, A2: 8 × 264 px).
 */
export const PAGE_COLUMNS: Record<PaperFormat, number> = { a3: 6, a2: 8 }

/** Лист схемы: обзор или департамент. */
export interface ChartPage {
  kind: 'chart'
  layout: Layout
  /** масштаб схемы относительно 100 % (1 px = 0,75 pt) */
  scale: number
  /** подпись под заголовком колонтитула */
  caption: string
  /**
   * Итог листа для колонтитула (штат / занято / вакансии): обзор — компания или её часть,
   * департамент и его части — весь департамент.
   */
  summary: Counts
  /** матричные связи листа — только листы департаментов при включённом переключателе */
  matrix?: OrgMatrixLink[]
}

/** Строка таблицы «Сводка»: компания (0), департамент, блок — с отступом по уровню. */
export interface SummaryRow {
  kind: 'company' | 'dept' | 'block'
  level: number
  name: string
  counts: Counts
}

/** Лист таблицы «Сводка» (длинная таблица — на нескольких листах с повтором заголовка). */
export interface SummaryPage {
  kind: 'summary'
  rows: SummaryRow[]
  caption: string
  /** итог для колонтитула: компания (в охвате «Департамент» — департамент) */
  summary: Counts
}

export type PageSpec = SummaryPage | ChartPage

/** Таблица «Сводка» в pt: высота строки заголовка и строк, отступ уровня, ширина столбца чисел. */
export const SUMMARY = { headH: 28, rowH: 18, indent: 18, colW: 96, fontSize: 10 } as const

interface PlanOptions {
  root: OrgChartRoot
  mode: Mode
  paper: PaperFormat
  showNames: boolean
  /** почта и телефон под ФИО на листах департаментов (переключатель «Контакты») */
  showContacts?: boolean
  withOverview: boolean
  /** блоков в ряду на листах департаментов (выбор «В ряд»); по умолчанию PAGE_COLUMNS */
  columns?: number
  /** матричные связи (переключатель включён): пунктир и подписи на листах департаментов */
  matrix?: OrgMatrixLink[]
}

export function contentArea(paper: PaperFormat): { w: number; h: number } {
  const [pw, ph] = PAPER_PT[paper]
  return { w: pw - PAGE_MARGIN * 2, h: ph - PAGE_MARGIN * 2 - HEADER_H }
}

/**
 * Части блока выше листа: видимые прямоугольники должностей по порядку, пока лист вмещает
 * карточку департамента, карточку блока и столбец; прямоугольник выше листа — отдельной
 * частью. Карточка повторяется в каждой части с численностью всего блока; со второй части —
 * свой id (`#i`) и пометка «(продолжение)». В части без прямоугольника должности руководителя
 * подпись его матричного подчинения — в карточке, поэтому место под карточку — с подписью.
 */
function blockParts(
  dept: OrgChartDepartment,
  block: OrgChartBlock,
  options: ItemOptions,
  maxHeightPx: number,
): OrgChartBlock[] {
  const { boxes } = blockItem(dept, block, options)
  // карточка части без прямоугольников — самая высокая: подпись руководителя в ней
  const { cardH } = blockItem(dept, { ...block, positions: [] }, options)
  const room = maxHeightPx - SIZE.deptH - SIZE.levelGap - cardH - POSITION.top
  const chunks: OrgChartPosition[][] = []
  let chunk: OrgChartPosition[] = []
  let used = 0
  for (const box of boxes) {
    if (chunk.length > 0 && used + POSITION.gap + box.h > room) {
      chunks.push(chunk)
      chunk = []
    }
    used = chunk.length > 0 ? used + POSITION.gap + box.h : box.h
    chunk.push(box.p)
  }
  chunks.push(chunk)
  return chunks.map((positions, i) =>
    i === 0
      ? { ...block, positions }
      : { ...block, id: `${block.id}#${i}`, name: `${block.name}${CONTINUED}`, positions },
  )
}

/**
 * Делит блоки департамента на страницы по высоте (в px схемы) целыми рядами по `columns`
 * блоков — раскладка 'rows': карточка департамента, затем ряды через SIZE.levelGap. Высота
 * ряда — по самому высокому столбцу (карточка и прямоугольники должностей, `blockItem`).
 * Ряд выше листа делится на блоки по одному; блок выше листа — на части по прямоугольникам
 * (`blockParts`), каждая на своём листе: блок и его продолжение в одну раскладку не попадают.
 */
export function splitBlocks(
  dept: OrgChartDepartment,
  options: ItemOptions,
  maxHeightPx: number,
  columns: number,
): OrgChartDepartment['blocks'][] {
  const columnH = new Map(dept.blocks.map((block) => [block, blockItem(dept, block, options).h]))
  /** Высота листа: блоки рядами по `columns`, как в раскладке. */
  const height = (blocks: OrgChartBlock[]) => {
    let h = SIZE.deptH
    for (let i = 0; i < blocks.length; i += columns)
      h += SIZE.levelGap + Math.max(...blocks.slice(i, i + columns).map((b) => columnH.get(b) ?? 0))
    return h
  }
  const pages: OrgChartDepartment['blocks'][] = []
  let current: OrgChartDepartment['blocks'] = []
  const add = (blocks: OrgChartBlock[]) => {
    if (current.length > 0 && height([...current, ...blocks]) > maxHeightPx) {
      pages.push(current)
      current = []
    }
    current.push(...blocks)
  }
  for (let i = 0; i < dept.blocks.length; i += columns) {
    const row = dept.blocks.slice(i, i + columns)
    if (height(row) <= maxHeightPx) {
      add(row)
      continue
    }
    for (const block of row) {
      if (height([block]) <= maxHeightPx) {
        add([block])
        continue
      }
      if (current.length > 0) pages.push(current)
      current = []
      for (const part of blockParts(dept, block, options, maxHeightPx)) pages.push([part])
    }
  }
  if (current.length > 0 || pages.length === 0) pages.push(current)
  return pages
}

/** Масштаб схемы, при котором она помещается в область листа (не крупнее 100 %). */
function fitScale(layout: Layout, area: { w: number; h: number }): number {
  return Math.min(
    1,
    area.w / (layout.width * BASE_SCALE || 1),
    area.h / (layout.height * BASE_SCALE || 1),
  )
}

/**
 * Обзор: дерево с переносом и развёрнутыми блоками (без прямоугольников должностей),
 * департаментов в ряду — под соотношение сторон листа, блоков в ряду — при котором схема
 * крупнее. Мельче MIN_SCALE — листы «Обзор, часть i из n»
 * целыми рядами департаментов; колонок столько, сколько помещается по ширине при MIN_SCALE.
 */
export function planOverview(
  root: OrgChartRoot,
  mode: Mode,
  paper: PaperFormat,
  showNames: boolean,
): ChartPage[] {
  const area = contentArea(paper)
  const options: LayoutOptions = {
    mode,
    collapsed: new Set<string>(),
    includeRoot: true,
    showNames,
    positionBoxes: false,
    targetAspect: area.w / area.h,
    columns: PAGE_COLUMNS[paper],
  }
  // блоков в ряду департамента — при котором обзор крупнее всего
  let full = buildLayout(root, { ...options, deptColumns: 'auto' })
  for (let columns = PAGE_COLUMNS[paper] - 1; columns >= 1; columns--) {
    const next = buildLayout(root, { ...options, columns, deptColumns: 'auto' })
    if (fitScale(next, area) > fitScale(full, area)) {
      full = next
      options.columns = columns
    }
  }
  const fit = fitScale(full, area)
  const company = rootCounts(root, mode)
  if (fit >= MIN_SCALE)
    return [{ kind: 'chart', layout: full, scale: fit, caption: 'Обзор', summary: company }]

  const maxW = area.w / (MIN_SCALE * BASE_SCALE)
  const depts = root.departments
  let cols = 1
  for (let k = depts.length; k > 1; k--)
    if (buildLayout(root, { ...options, deptColumns: k }).width <= maxW) {
      cols = k
      break
    }
  // корень на каждом листе — с итогом всей компании
  const part = (departments: OrgChartDepartment[]) =>
    buildLayout({ ...root, departments }, { ...options, deptColumns: cols, rootTotals: company })
  const groups: OrgChartDepartment[][] = []
  let current: OrgChartDepartment[] = []
  for (let i = 0; i < depts.length; i += cols) {
    const row = depts.slice(i, i + cols)
    if (current.length > 0 && fitScale(part([...current, ...row]), area) < MIN_SCALE) {
      groups.push(current)
      current = []
    }
    current = [...current, ...row]
  }
  groups.push(current)
  return groups.map((departments, i) => {
    const layout = part(departments)
    // один ряд выше листа при 60 % не делится — уменьшаем, а не обрезаем
    return {
      kind: 'chart' as const,
      layout,
      scale: fitScale(layout, area),
      caption: groups.length > 1 ? `Обзор, часть ${i + 1} из ${groups.length}` : 'Обзор',
      // итог части — по её департаментам
      summary: groups.length > 1 ? rootCounts({ ...root, departments }, mode) : company,
    }
  })
}

/**
 * План листов схемы: обзор (дерево компании) + по странице на департамент. Матричное
 * подчинение — только на листах департаментов: на обзоре нет прямоугольников должностей.
 */
export function planPages({
  root,
  mode,
  paper,
  showNames,
  showContacts = false,
  withOverview,
  columns,
  matrix,
}: PlanOptions): ChartPage[] {
  const area = contentArea(paper)
  const pages: ChartPage[] = withOverview ? planOverview(root, mode, paper, showNames) : []
  const perRow = columns ?? PAGE_COLUMNS[paper]

  for (const dept of root.departments) {
    // в PDF списки сотрудников выводятся полностью; блоки — рядами под департаментом,
    // под карточкой блока — прямоугольники должностей
    const options = {
      mode,
      columns: perRow,
      collapsed: new Set<string>(),
      includeRoot: false,
      showNames,
      showContacts,
      expanded: 'all' as const,
      matrix,
    }
    const summary = deptCounts(dept, mode)
    const full = buildLayout({ ...root, departments: [dept] }, options)
    const fit = fitScale(full, area)
    if (fit >= MIN_SCALE) {
      pages.push({
        kind: 'chart',
        layout: full,
        scale: fit,
        caption: `Департамент: ${dept.name}`,
        summary,
        matrix,
      })
      continue
    }
    const totals = new Map<string, Counts>([[deptId(dept), summary]])
    const parts = splitBlocks(
      dept,
      { mode, showNames, showContacts, expanded: 'all', positionBoxes: true, matrix },
      area.h / (MIN_SCALE * BASE_SCALE),
      perRow,
    )
    parts.forEach((blocks, i) => {
      const layout = buildLayout(
        { ...root, departments: [{ ...dept, blocks }] },
        { ...options, deptTotals: totals },
      )
      // прямоугольник выше листа при 60 % (длинный список ФИО) не делится — уменьшаем, а не обрезаем
      const scale = Math.min(MIN_SCALE, area.h / (layout.height * BASE_SCALE || 1))
      pages.push({
        kind: 'chart',
        layout,
        scale,
        caption: `Департамент: ${dept.name} · часть ${i + 1} из ${parts.length}`,
        summary,
        matrix,
      })
    })
  }
  return pages
}

/**
 * Строки сводки: «Компания» (если есть обзор), департаменты, под каждым его блоки.
 * В охвате «Департамент» — только он и его блоки.
 */
export function summaryRows(root: OrgChartRoot, mode: Mode, withCompany: boolean): SummaryRow[] {
  const rows: SummaryRow[] = []
  const top = withCompany ? 1 : 0
  if (withCompany)
    rows.push({ kind: 'company', level: 0, name: 'Компания', counts: rootCounts(root, mode) })
  for (const dept of root.departments) {
    rows.push({ kind: 'dept', level: top, name: dept.name, counts: deptCounts(dept, mode) })
    for (const block of dept.blocks)
      rows.push({
        kind: 'block',
        level: top + 1,
        name: block.name,
        counts: blockCounts(block, mode),
      })
  }
  return rows
}

/**
 * Листы «Сводка»: строки по высоте области листа под заголовком таблицы; департамент
 * не остаётся последней строкой листа без своих блоков.
 */
export function planSummary(
  root: OrgChartRoot,
  mode: Mode,
  paper: PaperFormat,
  withCompany: boolean,
): SummaryPage[] {
  const perPage = Math.max(2, Math.floor((contentArea(paper).h - SUMMARY.headH) / SUMMARY.rowH))
  const rows = summaryRows(root, mode, withCompany)
  const chunks: SummaryRow[][] = []
  let current: SummaryRow[] = []
  rows.forEach((row, i) => {
    const orphan = row.kind === 'dept' && rows[i + 1]?.kind === 'block'
    if (current.length >= perPage || (orphan && current.length === perPage - 1)) {
      chunks.push(current)
      current = []
    }
    current.push(row)
  })
  chunks.push(current)
  const summary = rootCounts(root, mode)
  return chunks.map((chunk, i) => ({
    kind: 'summary',
    rows: chunk,
    caption: chunks.length > 1 ? `Сводка, лист ${i + 1} из ${chunks.length}` : 'Сводка',
    summary,
  }))
}

/** Итог листа в колонтитуле: «Штат N · занято M · вакансий K». */
export const sheetTotals = (c: Counts) =>
  `Штат ${fmtUnits(c.staff)} · занято ${fmtUnits(occupied(c))} · вакансий ${fmtUnits(c.vacancies)}`

/** План документа: листы «Сводка», затем обзор и департаменты. */
export function planDocument(o: PlanOptions): PageSpec[] {
  return [...planSummary(o.root, o.mode, o.paper, o.withOverview), ...planPages(o)]
}

export function pdfFileName(structureDate: string | null, mode: Mode): string {
  const m = structureDate ? /^(\d{4})-(\d{2})-(\d{2})/.exec(structureDate) : null
  const date = m ? `${m[3]}.${m[2]}.${m[1]}` : 'без_даты'
  return `Оргструктура_${date}_${mode === 'calc' ? 'Расчёт' : 'Факт'}.pdf`
}
