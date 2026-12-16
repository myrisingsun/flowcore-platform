import type {
  OrgChartBlock,
  OrgChartDepartment,
  OrgChartEmployee,
  OrgChartPosition,
  OrgChartRoot,
  OrgMatrixLink,
} from '../../api/orgchart'
import {
  blockCounts,
  blockId,
  boxCounts,
  boxEmployees,
  deptCounts,
  deptId,
  positionId,
  rootCounts,
  sharesKey,
  type Counts,
  type Matches,
  type Mode,
} from './model'
import { FS, textWidth, wrap, wrapToken } from './text'

export const SIZE = {
  rootW: 280,
  rootH: 72,
  deptW: 240,
  deptH: 84,
  blockW: 240,
  blockH: 108,
  /** дополнительная строка блока (ФИО, найденная должность) */
  lineH: 18,
  colGap: 24,
  levelGap: 56,
} as const

/** Список сотрудников в прямоугольнике должности: отступ сверху, высота строки. */
export const STAFF = { gap: 6, lh: 16 } as const
/** Сколько ФИО по должности видно в свёрнутом списке. */
export const STAFF_VISIBLE = 3

/**
 * Прямоугольник должности под карточкой блока: отступ слева от края блока (там же линия
 * столбца), ширина, отступ от карточки, шаг между прямоугольниками, внутренние поля,
 * строка названия и строка численности.
 */
export const POSITION = {
  indent: 16,
  w: 224,
  top: 12,
  gap: 8,
  pad: 10,
  titleLh: 16,
  countH: 20,
} as const
/** Ширина текста в прямоугольнике должности. */
const BOX_INNER = POSITION.w - 2 * POSITION.pad

/**
 * Строка контактов. Без `part` — значение целиком: почта и/или телефон (вместе, если помещаются).
 * С `part` — одна из строк длинного значения (`email` или `phone` — его полный текст для ссылки):
 * `text` — часть, `line` — номер строки с нуля, `lines` — сколько строк у значения.
 */
export interface ContactLine {
  email?: string
  phone?: string
  part?: { text: string; line: number; lines: number }
}

/** Разделитель почты и телефона в одной строке. */
export const CONTACT_SEP = ' · '

/** Строки одного значения: по частям, если оно не помещается в строку целиком. */
function valueLines(key: 'email' | 'phone', value: string, parts: string[]): ContactLine[] {
  if (parts.length === 1) return [{ [key]: value }]
  return parts.map((text, line) => ({ [key]: value, part: { text, line, lines: parts.length } }))
}

/**
 * Строки контактов сотрудника (ADR-16): почта и телефон мелким шрифтом (FS.label); пустые значения
 * не выводятся. Почта и телефон — в одной строке, если помещаются, иначе каждый со своей строки.
 * Значение шире строки переносится целиком, без многоточия: почта — частями `wrapToken`,
 * телефон — по словам.
 */
export function contactLines(
  contact: { email?: string | null; phone?: string | null },
  width: number,
): ContactLine[] {
  const email = contact.email?.trim() || undefined
  const phone = contact.phone?.trim() || undefined
  if (email && phone && textWidth(`${email}${CONTACT_SEP}${phone}`, FS.label) <= width)
    return [{ email, phone }]
  return [
    ...(email ? valueLines('email', email, wrapToken(email, width, FS.label)) : []),
    ...(phone ? valueLines('phone', phone, wrap(phone, width, FS.label, false, Infinity)) : []),
  ]
}

/**
 * Строка списка сотрудников прямоугольника должности: строка ФИО, контакты или ссылка
 * «ещё N» / «свернуть» (`key` — id прямоугольника, `position` — название должности).
 */
export type StaffRow =
  | { kind: 'employee'; text: string }
  /** контакты сотрудника под ФИО (только при переключателе «Контакты») */
  | ({ kind: 'contact' } & ContactLine)
  | { kind: 'more'; key: string; position: string; hidden: number }
  | { kind: 'less'; key: string; position: string }

/** Раскрытые списки: id прямоугольников должностей или 'all' (PDF — списки полностью). */
export type Expanded = ReadonlySet<string> | 'all'

export type NodeKind = 'root' | 'dept' | 'block' | 'position'

export interface LNode {
  id: string
  kind: NodeKind
  x: number
  y: number
  w: number
  h: number
  root?: OrgChartRoot
  dept?: OrgChartDepartment
  block?: OrgChartBlock
  /** должность прямоугольника (узел 'position') */
  position?: OrgChartPosition
  /** id блока, под карточкой которого стоит прямоугольник должности */
  ownerId?: string
  /** строки названия прямоугольника должности (до 2) */
  title?: string[]
  /** подпись матричного подчинения прямоугольника (переключатель «Матричное подчинение») */
  caption?: string[]
  /** у узла есть скрываемые потомки */
  expandable: boolean
  collapsed: boolean
  counts: Counts
  /** найденное у руководителя блока (должность, ФИО) */
  matched?: string[]
  /** сотрудники прямоугольника должности (только при включённых ФИО) */
  staff: StaffRow[]
  /** контакты руководителя блока под его ФИО (переключатель «Контакты») */
  headContacts?: ContactLine[]
  /** подпись матричного подчинения руководителя блока в карточке */
  headCaption?: string[]
  /** на пути к найденной должности; у прямоугольника — сама найденная должность */
  onPath: boolean
}

export interface LLink {
  id: string
  d: string
  hot: boolean
}

export interface Layout {
  nodes: LNode[]
  links: LLink[]
  width: number
  height: number
}

/** Колонок в ряду: число или 'auto' — подбор под соотношение сторон `targetAspect`. */
export type Columns = number | 'auto'

/** Колонок в ряду блоков по умолчанию — экран; PDF подбирает под формат листа. */
export const ROW_COLUMNS = 6
/** Соотношение сторон (ширина / высота) для 'auto' по умолчанию — лист A альбомный. */
export const DEFAULT_ASPECT = Math.SQRT2

export interface LayoutOptions {
  mode: Mode
  /** блоков в ряду департамента (по умолчанию ROW_COLUMNS); длиннее — перенос на следующий ряд */
  columns?: Columns
  /** департаментов в ряду (по умолчанию все в одном ряду); длиннее — перенос на следующий ряд */
  deptColumns?: Columns
  /** целевое соотношение сторон схемы (ширина / высота) для 'auto'; по умолчанию √2 */
  targetAspect?: number
  /** итоги департаментов, если в `root` только часть блоков (продолжение на следующей странице) */
  deptTotals?: ReadonlyMap<string, Counts>
  /** итог корня, если в `root` только часть департаментов (обзор PDF на нескольких листах) */
  rootTotals?: Counts
  /** прямоугольники должностей под карточками блоков; по умолчанию да, обзор PDF — нет */
  positionBoxes?: boolean
  /** почта и телефон под ФИО (переключатель «Контакты», только вместе с ФИО) */
  showContacts?: boolean
  /** матричные связи — только при включённом переключателе: подписи у должностей-источников */
  matrix?: OrgMatrixLink[]
  /** id свёрнутых узлов: 'root' и d:<департамент> */
  collapsed: ReadonlySet<string>
  includeRoot: boolean
  showNames: boolean
  /** раскрытые списки сотрудников; по умолчанию все свёрнуты до STAFF_VISIBLE */
  expanded?: Expanded
  matches?: Matches
}

/**
 * Сотрудники прямоугольника `id`: ФИО переносятся по словам (до 2 строк), при `contacts` под
 * ФИО — строки контактов (почта, телефон). Список длиннее STAFF_VISIBLE свёрнут до «ещё N»,
 * пока прямоугольник не раскрыт.
 */
function staffRows(
  employees: OrgChartEmployee[],
  position: string,
  id: string,
  expanded: Expanded,
  contacts: boolean,
): StaffRow[] {
  const rows: StaffRow[] = []
  const long = employees.length > STAFF_VISIBLE
  const open = expanded === 'all' || !long || expanded.has(id)
  for (const e of open ? employees : employees.slice(0, STAFF_VISIBLE)) {
    // пустое ФИО в оргструктуре — вакансия; строка остаётся: список с руководителем = штат
    for (const text of wrap(e.fio || 'Вакансия', BOX_INNER, FS.caption, false, 2))
      rows.push({ kind: 'employee', text })
    if (contacts)
      for (const line of contactLines(e, BOX_INNER)) rows.push({ kind: 'contact', ...line })
  }
  if (!open)
    rows.push({ kind: 'more', key: id, position, hidden: employees.length - STAFF_VISIBLE })
  else if (long && expanded !== 'all') rows.push({ kind: 'less', key: id, position })
  return rows
}

/** Опции подготовки блока к раскладке — общие для экрана и плана листов PDF. */
export interface ItemOptions {
  mode: Mode
  showNames: boolean
  /** контакты под ФИО — только вместе с `showNames` */
  showContacts: boolean
  expanded: Expanded
  matches?: Matches
  /** прямоугольники должностей под карточкой; без них (обзор PDF) столбец — одна карточка */
  positionBoxes: boolean
  /** матричные связи (переключатель включён) — подписи у должностей-источников */
  matrix?: OrgMatrixLink[]
}

/**
 * Подпись матричного подчинения должности с ключами `keys`: по каждой связи, где она источник,
 * «Функц. → должность» и с новой строки «(департамент · блок)» — каждая часть до двух строк
 * (многоточие — только внутри части): подразделение цели видно и у длинной должности, а на
 * листе без цели связь видна только по подписи. Есть всегда, когда переключатель включён,
 * даже если линия не нарисована: высота не зависит от разбиения на листы.
 */
function matrixCaption(keys: string[], matrix: OrgMatrixLink[] | undefined): string[] {
  if (!matrix) return []
  return matrix
    .filter((link) => sharesKey(link.source.keys, keys))
    .flatMap(({ target: t }) =>
      [`Функц. → ${t.position}`, `(${t.department} · ${t.block})`].flatMap((part) =>
        wrap(part, BOX_INNER, FS.label, false, 2),
      ),
    )
}

/** Прямоугольник должности: id, строки названия, подпись, сотрудники, численность и высота. */
export interface PositionItem {
  p: OrgChartPosition
  id: string
  title: string[]
  /** подпись матричного подчинения (пусто без переключателя) */
  caption: string[]
  staff: StaffRow[]
  counts: Counts
  h: number
}

/**
 * Высота прямоугольника: поля, название, подпись матричного подчинения, сотрудники
 * (с отступом сверху), численность.
 */
const positionHeight = (titleLines: number, captionLines: number, staffLines: number) =>
  2 * POSITION.pad +
  titleLines * POSITION.titleLh +
  captionLines * STAFF.lh +
  (staffLines ? STAFF.gap + staffLines * STAFF.lh : 0) +
  POSITION.countH

/**
 * Прямоугольники должностей блока в порядке должностей. Руководитель блока — в шапке
 * карточки: его должность (по ключам) показывается без его строки и скрывается, если в ней
 * никого не осталось (`boxCounts`, `boxEmployees`). Сотрудники — только при ФИО.
 */
export function positionItems(block: OrgChartBlock, options: ItemOptions): PositionItem[] {
  if (!options.positionBoxes) return []
  const contacts = options.showNames && options.showContacts
  const items: PositionItem[] = []
  for (const p of block.positions) {
    const counts = boxCounts(block, p, options.mode)
    if (!counts) continue
    const id = positionId(p)
    const title = wrap(p.position, BOX_INNER, FS.caption, true, 2)
    const caption = matrixCaption(p.keys, options.matrix)
    const staff = options.showNames
      ? staffRows(boxEmployees(block, p), p.position, id, options.expanded, contacts)
      : []
    const h = positionHeight(title.length, caption.length, staff.length)
    items.push({ p, id, title, caption, staff, counts, h })
  }
  return items
}

/** Строки контактов руководителя в шапке карточки (под ФИО). */
export function headContactLines(block: OrgChartBlock, showContacts: boolean): ContactLine[] {
  const head = block.head
  if (!showContacts || !head?.fio) return []
  return contactLines(head, SIZE.blockW - 24)
}

/** Пометка имени части блока, перенесённой на следующий лист PDF. */
export const CONTINUED = ' (продолжение)'

/**
 * Строки названия в карточке блока (две строки, жирным FS.table): длинное — с многоточием.
 * У продолжения блока пометка — всегда второй строкой, название — в одну строку: так пометка
 * видна при любой длине названия, а высота карточки та же.
 */
export function blockNameLines(name: string, width: number): string[] {
  if (!name.endsWith(CONTINUED)) return wrap(name, width, FS.table, true, 2)
  const base = name.slice(0, -CONTINUED.length)
  return [...wrap(base, width, FS.table, true, 1), CONTINUED.trim()]
}

/**
 * Высота карточки блока (без прямоугольников): шапка, ФИО и контакты руководителя, подпись
 * его матричного подчинения (`captionLines` строк), «Найдено».
 */
export function blockHeight(
  block: OrgChartBlock,
  showNames: boolean,
  hasMatch: boolean,
  showContacts = false,
  captionLines = 0,
): number {
  const fio = showNames && block.head?.fio ? SIZE.lineH : 0
  const contacts = showNames ? headContactLines(block, showContacts).length * SIZE.lineH : 0
  return SIZE.blockH + fio + contacts + captionLines * SIZE.lineH + (hasMatch ? SIZE.lineH : 0)
}

/**
 * Блок, подготовленный к раскладке: id, найденное у руководителя, подпись его матричного
 * подчинения, прямоугольники должностей, высота карточки `cardH` и высота всего столбца `h`
 * (карточка и прямоугольники под ней).
 */
export interface BlockItem {
  block: OrgChartBlock
  bid: string
  matched?: string[]
  /** найден руководитель или должность блока — путь поиска подсвечивается до блока */
  hot: boolean
  /**
   * подпись матричного подчинения руководителя в карточке (пусто без переключателя и когда
   * прямоугольник его должности виден — подпись тогда в прямоугольнике)
   */
  headCaption: string[]
  boxes: PositionItem[]
  cardH: number
  h: number
}

/** Блок к раскладке — одна функция высоты столбца для экрана и плана листов PDF. */
export function blockItem(
  dept: OrgChartDepartment,
  block: OrgChartBlock,
  options: ItemOptions,
): BlockItem {
  const bid = blockId(dept, block)
  const matched = options.matches?.blocks.get(bid)
  const found = options.matches?.positions
  const boxes = positionItems(block, options)
  // подпись руководителя — в карточке, только если прямоугольник его должности скрыт
  // (в ней никого не осталось): иначе она в прямоугольнике, и линия идёт от него
  const head = block.head
  const headCaption =
    head && !boxes.some((b) => sharesKey(b.p.keys, head.keys))
      ? matrixCaption(head.keys, options.matrix)
      : []
  const cardH = blockHeight(
    block,
    options.showNames,
    !!matched,
    options.showContacts,
    headCaption.length,
  )
  const column = boxes.length
    ? POSITION.top + boxes.reduce((sum, b) => sum + b.h, 0) + (boxes.length - 1) * POSITION.gap
    : 0
  return {
    block,
    bid,
    matched,
    hot: !!matched || block.positions.some((p) => found?.has(positionId(p))),
    headCaption,
    boxes,
    cardH,
    h: cardH + column,
  }
}

/** Ширина ряда из `cols` блоков. */
const gridWidth = (cols: number) => cols * SIZE.blockW + (cols - 1) * SIZE.colGap

/** Отклонение соотношения сторон от целевого: вдвое шире и вдвое уже — одинаково далеко. */
const aspectError = (w: number, h: number, target: number) =>
  Math.abs(Math.log(w / Math.max(h, 1) / target))

/** Перебор 1..n колонок: число с наименьшим отклонением соотношения сторон от целевого. */
function pickColumns(
  n: number,
  target: number,
  size: (cols: number) => { w: number; h: number },
): number {
  let best = 1
  let bestError = Infinity
  for (let k = 1; k <= n; k++) {
    const { w, h } = size(k)
    const error = aspectError(w, h, target)
    if (error < bestError - 1e-9) {
      best = k
      bestError = error
    }
  }
  return best
}

/** Поддерево департамента: карточка и под ней ряды блоков по `cols`. */
interface DeptBox {
  dept: OrgChartDepartment
  id: string
  collapsed: boolean
  list: BlockItem[]
  cols: number
  /** высота каждого ряда блоков — по самому высокому блоку */
  rowHs: number[]
  /** ширина рядов блоков (0 — блоков нет) */
  grid: number
  /** место под вертикальную шину рядов блоков слева (0 — один ряд) */
  spine: number
  w: number
  h: number
}

type DeptBase = Pick<DeptBox, 'dept' | 'id' | 'collapsed' | 'list'>

function measureDept(base: DeptBase, columns: number): DeptBox {
  const n = base.list.length
  const cols = Math.max(1, Math.min(columns, n))
  const rowHs: number[] = []
  for (let i = 0; i < n; i += cols)
    rowHs.push(Math.max(...base.list.slice(i, i + cols).map((it) => it.h)))
  const grid = n ? gridWidth(cols) : 0
  const spine = rowHs.length > 1 ? SIZE.colGap : 0
  return {
    ...base,
    cols,
    rowHs,
    grid,
    spine,
    w: Math.max(SIZE.deptW, grid) + spine,
    h: SIZE.deptH + rowHs.reduce((sum, h) => sum + SIZE.levelGap + h, 0),
  }
}

/**
 * Сетка департаментов: колонка — место под шину рядов блоков и самое широкое поддерево
 * (карточки департаментов колонки — на одной вертикали), высота ряда — по самому высокому.
 */
interface DeptGrid {
  cols: number
  /** место под вертикальную шину рядов блоков слева в колонке */
  colSpines: number[]
  colWs: number[]
  rowHs: number[]
  w: number
  h: number
}

function deptGrid(boxes: DeptBox[], columns: number, includeRoot: boolean): DeptGrid {
  const cols = Math.max(1, Math.min(columns, boxes.length))
  const colSpines: number[] = Array.from({ length: cols }, () => 0)
  const colBodies: number[] = Array.from({ length: cols }, () => 0)
  const rowHs: number[] = []
  boxes.forEach((b, i) => {
    const c = i % cols
    const r = Math.floor(i / cols)
    colSpines[c] = Math.max(colSpines[c], b.spine)
    colBodies[c] = Math.max(colBodies[c], b.w - b.spine)
    rowHs[r] = Math.max(rowHs[r] ?? 0, b.h)
  })
  const colWs = colSpines.map((s, c) => s + colBodies[c])
  const spine = includeRoot && rowHs.length > 1 ? SIZE.colGap : 0
  const w = colWs.reduce((sum, x) => sum + x, 0) + (cols - 1) * SIZE.colGap + spine
  const h =
    (includeRoot ? SIZE.rootH + SIZE.levelGap : 0) +
    rowHs.reduce((sum, x) => sum + x, 0) +
    (rowHs.length - 1) * SIZE.levelGap
  return { cols, colSpines, colWs, rowHs, w: Math.max(w, includeRoot ? SIZE.rootW : 0), h }
}

/** Ряд дочерних узлов под общей шиной: верх карточек и центры по X. */
interface ChildRow {
  top: number
  children: Array<{ id: string; x: number; hot: boolean }>
}

/**
 * Связи «родитель → ряды дочерних узлов» (корень → департаменты, департамент → блоки):
 * ствол от родителя к шине первого ряда, горизонтальная шина каждого ряда, ветка к каждому
 * узлу; несколько рядов связаны вертикальной шиной слева (`spineX`).
 */
function addRowLinks(
  links: LLink[],
  lineXs: number[],
  parent: { id: string; cx: number; bottom: number },
  spineX: number,
  rows: ChildRow[],
) {
  if (rows.length === 0) return
  let lastHotRow = -1
  rows.forEach((row, r) => {
    if (row.children.some((c) => c.hot)) lastHotRow = r
  })
  const busYs = rows.map((row) => row.top - SIZE.levelGap / 2)
  rows.forEach((row, r) => {
    const busY = busYs[r]
    const xs = row.children.map((c) => c.x)
    const from = Math.min(
      xs[0],
      ...(r === 0 ? [parent.cx] : []),
      ...(rows.length > 1 ? [spineX] : []),
    )
    const to = Math.max(xs[xs.length - 1], ...(r === 0 ? [parent.cx] : []))
    if (r === 0)
      links.push({
        id: `l:${parent.id}:trunk`,
        d: `M${parent.cx},${parent.bottom} V${busY}`,
        hot: lastHotRow >= 0,
      })
    if (to > from)
      links.push({
        id: `l:${parent.id}:bus:${r}`,
        d: `M${from},${busY} H${to}`,
        hot: lastHotRow >= r,
      })
    for (const c of row.children)
      links.push({ id: `l:${c.id}`, d: `M${c.x},${busY} V${row.top}`, hot: c.hot })
  })
  if (rows.length > 1) {
    lineXs.push(spineX)
    links.push({
      id: `l:${parent.id}:spine`,
      d: `M${spineX},${busYs[0]} V${busYs[busYs.length - 1]}`,
      hot: lastHotRow >= 1,
    })
  }
}

/**
 * Раскладка «дерево с переносом»: корень сверху, под ним шина и департаменты рядами по
 * `deptColumns` (колонки сетки выровнены по самому широкому поддереву); под каждым
 * департаментом — его блоки рядами по `columns`. Ряды связаны вертикальной шиной слева.
 * 'auto' — число колонок, при котором соотношение сторон ближе всего к `targetAspect`.
 */
export function buildLayout(root: OrgChartRoot, options: LayoutOptions): Layout {
  const { collapsed, includeRoot, showNames, matches, mode, deptTotals } = options
  const target = options.targetAspect ?? DEFAULT_ASPECT
  const columns = options.columns ?? ROW_COLUMNS
  const contacts = showNames && !!options.showContacts
  const itemOptions: ItemOptions = {
    mode,
    showNames,
    showContacts: contacts,
    expanded: options.expanded ?? new Set<string>(),
    matches,
    positionBoxes: options.positionBoxes !== false,
    matrix: options.matrix,
  }
  const rootCollapsed = includeRoot && collapsed.has('root')
  const depts = rootCollapsed ? [] : root.departments

  const nodes: LNode[] = []
  const links: LLink[] = []
  /** X линий левее карточек (вертикальные шины рядов) — для сдвига в начало координат */
  const lineXs: number[] = []
  const anyMatch = (matches?.depts.size ?? 0) > 0

  const items = (dept: OrgChartDepartment): BlockItem[] =>
    dept.blocks.map((block) => blockItem(dept, block, itemOptions))

  const boxes = depts.map((dept) => {
    const id = deptId(dept)
    const isCollapsed = collapsed.has(id)
    const base: DeptBase = {
      dept,
      id,
      collapsed: isCollapsed,
      list: isCollapsed ? [] : items(dept),
    }
    const cols =
      columns === 'auto'
        ? pickColumns(base.list.length, target, (k) => measureDept(base, k))
        : columns
    return measureDept(base, cols)
  })
  const dc = options.deptColumns ?? boxes.length
  const grid = deptGrid(
    boxes,
    dc === 'auto' ? pickColumns(boxes.length, target, (k) => deptGrid(boxes, k, includeRoot)) : dc,
    includeRoot,
  )

  // левый край колонок и верх рядов сетки; карточки департаментов колонки — на одной вертикали
  const colLefts: number[] = []
  let left = 0
  for (const w of grid.colWs) {
    colLefts.push(left)
    left += w + SIZE.colGap
  }
  const rowTops: number[] = []
  let top = includeRoot ? SIZE.rootH + SIZE.levelGap : 0
  for (const h of grid.rowHs) {
    rowTops.push(top)
    top += h + SIZE.levelGap
  }
  const centers = boxes.map((_, i) => {
    const c = i % grid.cols
    return colLefts[c] + grid.colSpines[c] + (grid.colWs[c] - grid.colSpines[c]) / 2
  })
  const firstRow = centers.slice(0, grid.cols)
  const rootCx = firstRow.length ? (firstRow[0] + firstRow[firstRow.length - 1]) / 2 : 0

  if (includeRoot) {
    nodes.push({
      id: 'root',
      kind: 'root',
      x: rootCx - SIZE.rootW / 2,
      y: 0,
      w: SIZE.rootW,
      h: SIZE.rootH,
      root,
      expandable: root.departments.length > 0,
      collapsed: rootCollapsed,
      counts: options.rootTotals ?? rootCounts(root, mode),
      staff: [],
      onPath: anyMatch,
    })
    const rows: ChildRow[] = grid.rowHs.map((_, r) => ({
      top: rowTops[r],
      children: boxes.slice(r * grid.cols, (r + 1) * grid.cols).map((b, c) => ({
        id: b.id,
        x: centers[r * grid.cols + c],
        hot: matches?.depts.has(b.id) ?? false,
      })),
    }))
    addRowLinks(links, lineXs, { id: 'root', cx: rootCx, bottom: SIZE.rootH }, -SIZE.colGap, rows)
  }

  const blockNode = (dept: OrgChartDepartment, it: BlockItem, x: number, y: number): LNode => ({
    id: it.bid,
    kind: 'block',
    x,
    y,
    w: SIZE.blockW,
    h: it.cardH,
    dept,
    block: it.block,
    expandable: false,
    collapsed: false,
    counts: blockCounts(it.block, mode),
    matched: it.matched,
    staff: [],
    headContacts: contacts ? headContactLines(it.block, true) : undefined,
    headCaption: it.headCaption.length ? it.headCaption : undefined,
    onPath: it.hot,
  })

  /**
   * Прямоугольники должностей столбцом под карточкой блока (`x`, `y` — её левый верхний угол),
   * на общей линии: вертикаль от низа карточки в поле `POSITION.indent` до середины последнего
   * прямоугольника и отросток к каждому. Найденные — на пути поиска.
   */
  const addColumn = (it: BlockItem, x: number, y: number) => {
    const lineX = x + POSITION.indent / 2
    const boxX = x + POSITION.indent
    let top = y + it.cardH + POSITION.top
    let mid = 0
    let anyFound = false
    for (const b of it.boxes) {
      const found = matches?.positions.has(b.id) ?? false
      anyFound ||= found
      nodes.push({
        id: b.id,
        kind: 'position',
        x: boxX,
        y: top,
        w: POSITION.w,
        h: b.h,
        position: b.p,
        ownerId: it.bid,
        title: b.title,
        caption: b.caption.length ? b.caption : undefined,
        expandable: false,
        collapsed: false,
        counts: b.counts,
        staff: b.staff,
        onPath: found,
      })
      mid = top + b.h / 2
      links.push({ id: `${b.id}<`, d: `M${lineX},${mid} H${boxX}`, hot: found })
      top += b.h + POSITION.gap
    }
    if (it.boxes.length > 0)
      links.push({ id: `${it.bid}>p`, d: `M${lineX},${y + it.cardH} V${mid}`, hot: anyFound })
  }

  boxes.forEach((box, i) => {
    const { dept, id } = box
    const cx = centers[i]
    const deptY = rowTops[Math.floor(i / grid.cols)]
    nodes.push({
      id,
      kind: 'dept',
      x: cx - SIZE.deptW / 2,
      y: deptY,
      w: SIZE.deptW,
      h: SIZE.deptH,
      dept,
      expandable: dept.blocks.length > 0,
      collapsed: box.collapsed,
      counts: deptTotals?.get(id) ?? deptCounts(dept, mode),
      staff: [],
      onPath: matches?.depts.has(id) ?? false,
    })
    // блоки рядами под шиной департамента
    const gridLeft = cx - box.grid / 2
    const rows: ChildRow[] = []
    let y = deptY + SIZE.deptH + SIZE.levelGap
    box.rowHs.forEach((h, r) => {
      const children = box.list.slice(r * box.cols, (r + 1) * box.cols).map((it, c) => {
        const x = gridLeft + c * (SIZE.blockW + SIZE.colGap) + SIZE.blockW / 2
        nodes.push(blockNode(dept, it, x - SIZE.blockW / 2, y))
        addColumn(it, x - SIZE.blockW / 2, y)
        return { id: it.bid, x, hot: it.hot }
      })
      rows.push({ top: y, children })
      y += h + SIZE.levelGap
    })
    addRowLinks(links, lineXs, { id, cx, bottom: deptY + SIZE.deptH }, gridLeft - SIZE.colGap, rows)
  })

  if (import.meta.env.DEV) assertUniqueIds(nodes, links)
  if (nodes.length === 0) return { nodes, links, width: 0, height: 0 }
  const minX = Math.min(...nodes.map((n) => n.x), ...lineXs)
  const maxX = Math.max(...nodes.map((n) => n.x + n.w))
  const maxY = Math.max(...nodes.map((n) => n.y + n.h))
  // сдвиг в начало координат; пути пересчитываются вместе с узлами
  for (const n of nodes) n.x -= minX
  for (const l of links) l.d = shiftPath(l.d, -minX)
  return { nodes, links, width: maxX - minX, height: maxY }
}

/**
 * Дубль id узла или связи — дубль React-ключа: при смене охвата лишние копии остаются в DOM
 * на старых координатах. В dev-сборке и тестах — ошибка.
 */
function assertUniqueIds(nodes: LNode[], links: LLink[]) {
  for (const ids of [nodes.map((n) => n.id), links.map((l) => l.id)]) {
    const seen = new Set<string>()
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`Органиграмма: повторяется id узла ${id}`)
      seen.add(id)
    }
  }
}

/** Сдвигает по X абсолютные координаты пути вида `M x,y V y H x V y`. */
function shiftPath(d: string, dx: number): string {
  return d.replace(/([MH])(-?[\d.]+)(,(-?[\d.]+))?/g, (_m, cmd: string, a: string, rest: string) =>
    cmd === 'M' ? `M${Number(a) + dx}${rest ?? ''}` : `H${Number(a) + dx}`,
  )
}
