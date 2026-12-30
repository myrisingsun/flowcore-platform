import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react'
import type { Gate } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { Card } from '../../components'
import { cx } from '../../components/cx'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { displayCode } from '../processes/model'
import {
  bandLevels,
  bandsOf,
  documentText,
  gateTitle,
  LETTERS,
  lineCells,
  linesOf,
  NO_DOCUMENTS,
  RACI,
  sourceText,
  stagesText,
  stageTitle,
  type RaciColumn,
  type RaciDocument,
  type RaciLetter,
  type RaciMatrix,
  type RaciRow,
  type RaciRows,
  type RowsMode,
} from './raci'
import { MOVE_KEYS, nextStop, type Stop } from './gridKeys'
import styles from './RaciView.module.css'
import { SkipBack, SkipOver } from './SkipLinks'
import { Edges, GateMark } from './StageGrid'
import grid from './StageGrid.module.css'
import { Tip } from './Tip'
import { MODEL_ROLES, personText, positionsOf, type ModelRole, type NodeRole } from './structure'
import { useBoardPlace } from './useBoardPlace'

/**
 * «Матрица RACI» (спринт 61, ADR-48): процессы по столбцам структуры, в ячейке — старшая роль. Строки
 * бывают по этапам, с гейтами и их документами (спринт 65, ADR-49). На телефоне — список с должностями по
 * ролям. Только чтение; ФИО — только на экране (ADR-07).
 */

const SAY: Record<ModelRole, string> = {
  owner: 'Владеет',
  executor: 'Исполняет',
  participant: 'Участвует',
  informed: 'Информируется',
}
const KEY = 'A — владеет, R — исполняет, C — участвует, I — информируется.'

export interface RaciViewProps {
  matrix: RaciMatrix
  /** чего в таблице нет и почему: столбцов или процессов этапа; null — всё есть */
  tableNote: string | null
  rowsMode: RowsMode
  /** найденное поиском; null — поиск пуст */
  found: RaciRows | null
  phone: boolean
  full: boolean
  /** боковая панель открыта */
  panel: boolean
  /** номер выбранного процесса */
  selected: string | null
  /** ключ выбранной должности */
  position: string | null
  /** id выбранного гейта */
  gate: number | null
  /** что выбрано, словами; null — ничего */
  note: string | null
  onSelect: (number: string, keyboard: boolean, opener: HTMLElement) => void
  onPosition: (key: string, keyboard: boolean, opener: HTMLElement) => void
  onGate: (id: number, keyboard: boolean) => void
  onClear: () => void
  /** перейти к панели под матрицей */
  onPanel: () => void
}

type Actions = Pick<RaciViewProps, 'onSelect' | 'onPosition' | 'onGate'>
type Chosen = Pick<RaciViewProps, 'selected' | 'position' | 'gate'>

function Letter({ role }: { role: ModelRole }) {
  return (
    <span className={cx(styles.letter, styles[role])} data-letter={LETTERS[role]}>
      {LETTERS[role]}
    </span>
  )
}

const columnText = ({ node, person }: RaciColumn) =>
  person === null ? node.name : `${node.name} — ${person}`

/** Должности со старшей ролью: у блока и направления — кто именно. */
const holdersText = (column: RaciColumn, cell: NodeRole) =>
  column.person === null ? cell.holders.map((p) => `${p.name} — ${personText(p)}`).join('; ') : null

function ProcessButton({
  row,
  chosen,
  tabIndex,
  onSelect,
}: {
  row: RaciRow
  chosen: boolean
  tabIndex?: number
  onSelect: Actions['onSelect']
}) {
  const { process, code, mark } = row
  const stages = stagesText(row.spans)
  const text = [`${code} ${process.name}`, stages, mark].filter(Boolean)
  return (
    <button
      type="button"
      className={styles.process}
      tabIndex={tabIndex}
      data-process={process.number}
      aria-current={chosen ? 'true' : undefined}
      aria-label={text.join('; ')}
      onClick={(event) => onSelect(process.number, event.detail === 0, event.currentTarget)}
    >
      <span className={styles.name}>
        <span className={styles.code}>{code}</span> {process.name}
      </span>{' '}
      <span className={styles.stages}>
        {stages} {mark ? <span className={styles.mark}>{mark}</span> : null}
      </span>
      <Tip text={text.join('\n')} />
    </button>
  )
}

/** Документ гейта: нажатие открывает паспорт процесса-источника; источника в перечне нет — текст. */
function DocumentLabel({
  document,
  chosen,
  tabIndex,
  onSelect,
}: {
  document: RaciDocument
  chosen: boolean
  tabIndex?: number
  onSelect: Actions['onSelect']
}) {
  const { artifact, source } = document.item
  const mark = document.note ?? document.mark
  const text = (
    <>
      <span className={styles.name}>{artifact.name}</span>{' '}
      <span className={styles.stages}>
        {source ? `${sourceText(document)} ` : null}
        {mark ? <span className={styles.mark}>{mark}</span> : null}
      </span>
    </>
  )
  if (!source) return <div className={cx(styles.process, styles.document)}>{text}</div>
  return (
    <button
      type="button"
      className={cx(styles.process, styles.document)}
      tabIndex={tabIndex}
      data-source={source.number}
      aria-current={chosen ? 'true' : undefined}
      onClick={(event) => onSelect(source.number, event.detail === 0, event.currentTarget)}
    >
      {text}
      <Tip text={`${artifact.name}\n${documentText(document)}`} />
    </button>
  )
}

function GateButton({
  gate,
  chosen,
  tabIndex,
  onGate,
}: {
  gate: Gate
  chosen: boolean
  tabIndex?: number
  onGate: Actions['onGate']
}) {
  return (
    <button
      type="button"
      className={styles.gate}
      tabIndex={tabIndex}
      data-gate={gate.id}
      aria-current={chosen ? 'true' : undefined}
      onClick={(event) => onGate(gate.id, event.detail === 0)}
    >
      <GateMark size={12} />
      <span>{gateTitle(gate)}</span>
    </button>
  )
}

function PositionButton({
  column,
  chosen,
  tabIndex,
  children,
  onPosition,
}: {
  column: RaciColumn
  chosen: boolean
  tabIndex?: number
  children: React.ReactNode
  onPosition: Actions['onPosition']
}) {
  const position = column.node.position!
  return (
    <button
      type="button"
      className={styles.position}
      tabIndex={tabIndex}
      data-position={position.key}
      aria-pressed={chosen}
      aria-label={[columnText(column), column.path.join(' → ')].filter(Boolean).join('; ')}
      onClick={(event) => onPosition(position.key!, event.detail === 0, event.currentTarget)}
    >
      <span
        className={styles.positionText}
        aria-hidden="true"
        title={[position.name, ...position.employees, column.path.join(' → ')].join('\n')}
      >
        {children}
      </span>
    </button>
  )
}

/** Буквы строки; `source` — строка документа: роли процесса, который его готовит. */
function Cells({
  cells,
  columns,
  process,
  source = false,
  onSelect,
}: {
  cells: readonly (NodeRole | null)[]
  columns: readonly RaciColumn[]
  process: ProcessNode
  source?: boolean
  onSelect: Actions['onSelect']
}) {
  const { number, name } = process
  return cells.map((cell, i) => {
    if (!cell) return <td key={i} />
    const holders = holdersText(columns[i], cell)
    const facts = [
      SAY[cell.role],
      columnText(columns[i]),
      holders,
      `${displayCode(process)} ${name}`,
    ]
    return (
      <td key={i}>
        <button
          type="button"
          className={styles.cell}
          tabIndex={-1}
          {...{ [source ? 'data-source' : 'data-process']: number }}
          // процесс и столбец диктор читает из шапок таблицы
          aria-label={[SAY[cell.role], holders].filter(Boolean).join(': ')}
          onClick={(event) => onSelect(number, event.detail === 0, event.currentTarget)}
        >
          <span
            className={styles.cellBody}
            aria-hidden="true"
            title={facts.filter(Boolean).join('\n')}
          >
            <Letter role={cell.role} />
          </span>
        </button>
      </td>
    )
  })
}

/** Строка — `memo`: наведение и выбор другой строки её не перерисовывают. */
const Row = memo(function Row({
  row,
  columns,
  chosen,
  onSelect,
}: {
  row: RaciRow
  columns: readonly RaciColumn[]
  chosen: boolean
  onSelect: Actions['onSelect']
}) {
  return (
    <tr className={cx(chosen && styles.chosen)}>
      <th scope="row" data-row={row.process.number}>
        <ProcessButton row={row} chosen={chosen} tabIndex={-1} onSelect={onSelect} />
      </th>
      <Cells cells={row.cells} columns={columns} process={row.process} onSelect={onSelect} />
    </tr>
  )
})

const DocumentRow = memo(function DocumentRow({
  document,
  columns,
  chosen,
  onSelect,
}: {
  document: RaciDocument
  columns: readonly RaciColumn[]
  chosen: boolean
  onSelect: Actions['onSelect']
}) {
  const { source } = document.item
  return (
    <tr className={cx(chosen && styles.chosen)} data-document="">
      <th scope="row">
        <DocumentLabel document={document} chosen={chosen} tabIndex={-1} onSelect={onSelect} />
      </th>
      {source ? (
        <Cells
          cells={document.cells}
          columns={columns}
          process={source}
          source
          onSelect={onSelect}
        />
      ) : (
        columns.map((c) => <td key={c.node.id} />)
      )}
    </tr>
  )
})

/** Номер столбца с ролями под указателем или в фокусе; первый столбец и полосы — null. */
function columnAt(event: SyntheticEvent): number | null {
  const cell = (event.target as Element).closest<HTMLTableCellElement>('td, th')
  if (!cell) return null
  if (cell.dataset.column !== undefined) return Number(cell.dataset.column)
  return cell.tagName === 'TD' && cell.colSpan === 1 ? cell.cellIndex - 1 : null
}

/**
 * Место ячейки с кнопкой: строка под шапкой — от 1 по всем группам подряд, шапка — `row` 0; столбец,
 * первый — -1.
 */
interface Place {
  row: number
  column: number
}

function placeOf(target: Element): Place | null {
  const cell = target.closest<HTMLTableCellElement>('td, th')
  if (!cell) return null
  if (cell.dataset.column !== undefined) return { row: 0, column: Number(cell.dataset.column) }
  const line = cell.closest<HTMLTableRowElement>('tbody > tr')
  return line && { row: line.rowIndex - headRows(line) + 1, column: cell.cellIndex - 1 }
}

const headRows = (el: Element) => el.closest('table')!.tHead!.rows.length

/** Кнопка в ячейке; `null` — ячейка пустая. */
const buttonAt = (table: HTMLTableElement, { row, column }: Place) =>
  (row === 0
    ? table.querySelector(`[data-column="${column}"]`)
    : table.rows[row - 1 + headRows(table)]?.cells[column + 1]
  )?.querySelector<HTMLElement>('button') ?? null

/** Ячейка в фокусе — не под закреплёнными шапкой, первым столбцом и итогами и не за краем окна. */
function showCell(root: HTMLElement, el: HTMLElement) {
  const area = root.getBoundingClientRect()
  const at = (selector: string) => root.querySelector(selector)!.getBoundingClientRect()
  const cell = el.closest('td, th')!
  const b = cell.getBoundingClientRect()
  const inHead = cell.closest('thead') !== null
  if (!inHead) {
    const [top, bottom] = [at('thead').bottom, at('tfoot').top]
    // первая строка этапа — вместе с его заголовком: сам он не остановка
    const above = cell.parentElement!.previousElementSibling
    const from = above?.matches('[data-stage-row]') ? above.getBoundingClientRect().top : b.top
    if (from < top) root.scrollTop -= top - from
    else if (b.bottom > bottom) root.scrollTop += b.bottom - bottom
  }
  if (inHead || cell.tagName === 'TD') {
    const left = at('[data-corner]').right
    const right = area.left + root.clientWidth
    if (b.left < left) root.scrollLeft -= left - b.left
    else if (b.right > right) root.scrollLeft += b.right - right
  }
  // таблица выше окна: прокручивается и страница
  const seen = el.getBoundingClientRect()
  const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  if (seen.top < top) window.scrollBy(0, seen.top - top)
  else if (seen.bottom > window.innerHeight) window.scrollBy(0, seen.bottom - window.innerHeight)
}

function RaciTable({
  matrix,
  shown,
  selected,
  position,
  gate,
  onSelect,
  onPosition,
  onGate,
}: Actions &
  Chosen & {
    matrix: RaciMatrix
    shown: RaciRows
  }) {
  const { columns } = matrix
  const frame = useRef<HTMLDivElement>(null)
  const board = useRef<HTMLDivElement>(null)
  useBoardPlace(frame)
  /** столбец выбранной должности, а если своего нет — узел, в котором она находится */
  const chosen = useMemo(() => {
    if (position === null) return -1
    const own = columns.findIndex((c) => c.node.position?.key === position)
    return own >= 0
      ? own
      : columns.findIndex((c) => positionsOf(c.node).some((p) => p.key === position))
  }, [columns, position])
  /** нажатое в таблице: на виду остаётся оно, а не первый повтор процесса; вбок таблица не сдвигается */
  const pressed = useRef<HTMLElement | null>(null)
  const select = useCallback<Actions['onSelect']>(
    (number, keyboard, element) => {
      pressed.current = element
      onSelect(number, keyboard, element)
    },
    [onSelect],
  )
  // выбранное — из адреса или панели — на виду вместе с первой буквой; видимое не сдвигается
  useEffect(() => {
    const press = pressed.current
    pressed.current = null
    const first = (attr: string, value: string) =>
      [...board.current!.querySelectorAll<HTMLElement>(`[${attr}]`)]
        .find((el) => el.getAttribute(attr) === value)
        ?.closest('th')
    const target =
      selected !== null
        ? // процесса на этапе нет — документ, который он готовит
          (press?.closest('tr')?.querySelector('th') ??
          first('data-row', selected) ??
          first('data-source', selected))
        : gate !== null
          ? first('data-gate', String(gate))
          : chosen >= 0
            ? board.current!.querySelector<HTMLElement>(`[data-column="${chosen}"]`)
            : null
    const show = () => {
      // панель закрылась — таблица шире, строки ниже: место с фокусом могло уйти под шапку
      const focused = document.activeElement
      if (!target && focused instanceof HTMLElement && board.current?.contains(focused))
        showCell(board.current, focused)
      target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      if (selected !== null && !press)
        target?.parentElement
          ?.querySelector('td > button')
          ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    show()
    // шрифт догрузился — названия переносятся иначе, строки другой высоты
    let live = true
    if (document.fonts?.status === 'loading')
      void document.fonts.ready.then(() => {
        if (live) show()
      })
    return () => {
      live = false
    }
  }, [selected, gate, chosen])

  // ---------- клавиатура (спринт 62): одна остановка Tab, внутри — стрелки ----------
  /** остановка Tab. Не состояние: её смена не перерисовывает таблицу */
  const stop = useRef<HTMLElement | null>(null)
  const setStop = (el: HTMLElement) => {
    if (stop.current) stop.current.tabIndex = -1
    el.tabIndex = 0
    stop.current = el
  }
  useLayoutEffect(() => {
    // строка с остановкой ушла: поиск, сценарий, пустые столбцы
    if (stop.current?.isConnected) return
    const first = board.current?.querySelector<HTMLElement>('tbody button')
    if (first) setStop(first)
  })
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    const el = event.target
    if (!placeOf(el)) return
    setStop(el)
    if (el.matches(':focus-visible')) showCell(event.currentTarget, el)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!MOVE_KEYS.has(event.key) || event.altKey || event.shiftKey || event.metaKey) return
    const at = placeOf(event.target as Element)
    const table = event.currentTarget.querySelector('table')
    if (!at || !table) return
    // и на краю: прокрутка увела бы ячейку в фокусе под шапку
    event.preventDefault()
    const lines = linesOf(shown)
    const stops: Stop[] = [
      ...columns.flatMap((c, i) => (c.node.position ? [{ row: 0, line: 0, from: i, to: i }] : [])),
      // заголовок этапа и строка без кнопки — не остановки
      ...lines.flatMap((line, r) => [
        ...(line.kind === 'process' ||
        line.kind === 'gate' ||
        (line.kind === 'document' && line.document.item.source)
          ? [{ row: r + 1, line: r + 1, from: -1, to: -1 }]
          : []),
        ...lineCells(line).flatMap((cell, i) =>
          cell ? [{ row: r + 1, line: r + 1, from: i, to: i }] : [],
        ),
      ]),
    ]
    const letter = at.row > 0 && at.column >= 0
    // «начало таблицы» — первый процесс: шапка — над ним
    const next =
      event.key === 'Home' && event.ctrlKey
        ? stops.findIndex((s) => s.row > 0)
        : nextStop(
            stops,
            stops.findIndex((s) => s.row === at.row && s.from === at.column),
            event.key,
            // с буквы — только по своему столбцу
            { ctrl: event.ctrlKey, drift: !letter },
          )
    const to = next === null ? undefined : stops[next]
    if (to) buttonAt(table, { row: to.row, column: to.from })?.focus({ preventScroll: true })
  }
  const help = useId()
  return (
    <div ref={frame} className={grid.frame}>
      <p id={help} className="visually-hidden">
        По таблице — стрелками, Home и End; Enter открывает паспорт, Esc закрывает
      </p>
      <div
        ref={board}
        className={cx(grid.board, styles.board)}
        data-raci-board=""
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      >
        <MatrixTable
          matrix={matrix}
          shown={shown}
          selected={selected}
          gate={gate}
          chosen={chosen}
          help={help}
          onSelect={select}
          onPosition={onPosition}
          onGate={onGate}
        />
      </div>
      <Edges board={board} bottom={false} />
    </div>
  )
}

/** Таблица; наведение — её состояние: высоту области оно не меряет. */
function MatrixTable({
  matrix,
  shown,
  selected,
  gate,
  chosen,
  help,
  onSelect,
  onPosition,
  onGate,
}: Actions &
  Omit<Chosen, 'position'> & {
    matrix: RaciMatrix
    shown: RaciRows
    /** место столбца выбранной должности; -1 — нет */
    chosen: number
    /** id пояснения о клавишах */
    help: string
  }) {
  const { columns, totals } = matrix
  const [hot, setHot] = useState<number | null>(null)
  const bands = useMemo(() => bandsOf(columns), [columns])
  /** строк шапки: столбцы участников бывают разной глубины */
  const levels = bandLevels(columns) + 1
  const mark = (i: number) => cx(i === chosen && styles.chosen, i === hot && styles.hot)
  const rowOf = (row: RaciRow) => (
    <Row
      key={row.process.number}
      row={row}
      columns={columns}
      chosen={row.process.number === selected}
      onSelect={onSelect}
    />
  )
  /** строка на всю ширину: букв в ней нет, а текст остаётся у левого края */
  const span = columns.length + 1
  return (
    <table
      className={cx(styles.table, columns.length === 0 && styles.bare)}
      aria-label="Матрица RACI"
      aria-describedby={help}
      style={{ '--columns': columns.length } as CSSProperties}
      onMouseOver={(event) => setHot(columnAt(event))}
      onMouseLeave={() => setHot(null)}
      onFocus={(event) => setHot(columnAt(event))}
      onBlur={() => setHot(null)}
    >
      <colgroup>
        <col className={styles.first} />
        {columns.map((c, i) => (
          <col key={c.node.id} className={mark(i)} />
        ))}
      </colgroup>
      <thead data-grid-head="">
        {Array.from({ length: levels }, (_, depth) => (
          <tr key={depth}>
            {depth === 0 ? <Corner rows={levels} /> : null}
            {columns.map((c, i) => {
              const own = c.path.length
              if (own < depth) return null
              if (own > depth) {
                const band = bands[depth].find((b) => b.from === i)
                return band ? (
                  <th
                    // в одной строке шапки бывает и сам узел: ключи не должны совпасть
                    key={`band ${i}`}
                    scope="colgroup"
                    colSpan={band.span}
                    className={cx(styles.band, depth > 0 && styles.subBand)}
                    title={band.name}
                  >
                    <span className={styles.bandName}>{band.name}</span>
                  </th>
                ) : null
              }
              // узел-столбец занимает все строки до конца шапки
              return (
                <th
                  key={c.node.id}
                  scope="col"
                  rowSpan={levels - depth}
                  className={mark(i)}
                  data-column={i}
                  data-hot={i === hot || undefined}
                  aria-label={
                    c.node.position || own === 0
                      ? undefined
                      : [c.node.name, c.path.join(' → ')].join('; ')
                  }
                >
                  {c.node.position ? (
                    <PositionButton
                      column={c}
                      chosen={i === chosen}
                      tabIndex={-1}
                      onPosition={onPosition}
                    >
                      <span className={styles.columnName}>{c.node.name}</span>{' '}
                      <span className={styles.person}>{c.person}</span>
                    </PositionButton>
                  ) : (
                    <span className={styles.plain} title={c.node.name}>
                      <span className={styles.columnName}>{c.node.name}</span>
                    </span>
                  )}
                </th>
              )
            })}
          </tr>
        ))}
      </thead>
      {shown.groups.length === 0 ? <tbody>{shown.rows.map(rowOf)}</tbody> : null}
      {shown.groups.map((group) => (
        <tbody key={group.stage?.id ?? 'none'}>
          <tr className={styles.stage} data-stage-row="">
            <th scope="rowgroup" colSpan={span}>
              <span className={styles.spanText}>{stageTitle(group.stage)}</span>
            </th>
          </tr>
          {group.rows.map(rowOf)}
          {group.gate ? (
            <>
              <tr className={cx(styles.gateRow, group.gate.gate.id === gate && styles.chosen)}>
                <th scope="row" colSpan={span}>
                  <GateButton
                    gate={group.gate.gate}
                    chosen={group.gate.gate.id === gate}
                    tabIndex={-1}
                    onGate={onGate}
                  />
                </th>
              </tr>
              {group.gate.documents.map((document) => (
                <DocumentRow
                  key={document.item.artifact.id}
                  document={document}
                  columns={columns}
                  chosen={selected !== null && document.item.source?.number === selected}
                  onSelect={onSelect}
                />
              ))}
              {group.gate.documents.length === 0 ? (
                <tr>
                  <td colSpan={span}>
                    <span className={cx(styles.spanText, styles.none)}>{NO_DOCUMENTS}</span>
                  </td>
                </tr>
              ) : null}
            </>
          ) : null}
        </tbody>
      ))}
      <tfoot data-grid-foot="">
        <tr>
          <th scope="row">Итого · процессов: {matrix.rows.length}</th>
          {columns.map((c, i) => (
            <td key={c.node.id}>
              <span className={styles.totals}>
                {RACI.map((letter: RaciLetter) => (
                  <span key={letter} className={cx(totals[letter][i] === 0 && styles.zero)}>
                    {letter} <b>{totals[letter][i]}</b>
                  </span>
                ))}
              </span>
            </td>
          ))}
        </tr>
      </tfoot>
    </table>
  )
}

const Corner = ({ rows }: { rows: number }) => (
  <th scope="col" rowSpan={rows} className={styles.corner} data-corner="">
    <span className="label">Процессы</span>
  </th>
)

/** Телефон: должности по ролям под процессом или документом. */
function Holders({
  cells,
  columns,
  position,
  onPosition,
}: {
  cells: readonly (NodeRole | null)[]
  columns: readonly RaciColumn[]
  position: string | null
  onPosition: Actions['onPosition']
}) {
  const names = new Map<string, number>()
  for (const c of columns) names.set(columnText(c), (names.get(columnText(c)) ?? 0) + 1)
  return MODEL_ROLES.map((role) => {
    const own = columns.filter((_, i) => cells[i]?.role === role)
    return own.length === 0 ? null : (
      <div key={role} className={styles.role} role="group" aria-label={SAY[role]}>
        <Letter role={role} />
        <ul>
          {own.map((c) => {
            const text = (
              <>
                <span className={styles.columnName}>{c.node.name}</span>{' '}
                {c.person ? <span className={styles.person}>{c.person}</span> : null}{' '}
                {/* одноимённые различает путь */}
                {names.get(columnText(c))! > 1 && c.path.length > 0 ? (
                  <span className={styles.person}>{c.path.join(' → ')}</span>
                ) : null}
              </>
            )
            return (
              <li key={c.node.id}>
                {c.node.position ? (
                  <PositionButton
                    column={c}
                    chosen={c.node.position.key === position}
                    onPosition={onPosition}
                  >
                    {text}
                  </PositionButton>
                ) : (
                  <span className={styles.plain}>{text}</span>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    )
  })
}

/** Телефон: карточки процессов — подряд или по этапам, гейт и его документы — тоже карточками. */
function RaciList({
  columns,
  shown,
  selected,
  position,
  gate,
  onSelect,
  onPosition,
  onGate,
}: Actions & Chosen & { columns: readonly RaciColumn[]; shown: RaciRows }) {
  const holders = { columns, position, onPosition }
  const item = (row: RaciRow) => (
    <li
      key={row.process.number}
      className={cx(styles.item, row.process.number === selected && styles.chosen)}
      aria-label={`${row.code} ${row.process.name}`}
    >
      <ProcessButton row={row} chosen={row.process.number === selected} onSelect={onSelect} />
      <Holders cells={row.cells} {...holders} />
    </li>
  )
  if (shown.groups.length === 0)
    return (
      <ul className={styles.list} aria-label="Матрица RACI по процессам">
        {shown.rows.map(item)}
      </ul>
    )
  return (
    <div className={styles.list} role="group" aria-label="Матрица RACI по этапам">
      {shown.groups.map(({ stage, rows, gate: own }) => (
        <div key={stage?.id ?? 'none'} className={styles.list}>
          <h3 className={styles.stageName}>{stageTitle(stage)}</h3>
          <ul className={styles.list} aria-label={stageTitle(stage)}>
            {rows.map(item)}
            {own ? (
              <>
                <li className={cx(styles.item, own.gate.id === gate && styles.chosen)}>
                  <GateButton gate={own.gate} chosen={own.gate.id === gate} onGate={onGate} />
                  {own.documents.length === 0 ? (
                    <p className={styles.none}>{NO_DOCUMENTS}</p>
                  ) : null}
                </li>
                {own.documents.map((document) => {
                  const chosen = selected !== null && document.item.source?.number === selected
                  return (
                    <li
                      key={`document ${document.item.artifact.id}`}
                      className={cx(styles.item, chosen && styles.chosen)}
                      aria-label={document.item.artifact.name}
                    >
                      <DocumentLabel document={document} chosen={chosen} onSelect={onSelect} />
                      <Holders cells={document.cells} {...holders} />
                    </li>
                  )
                })}
              </>
            ) : null}
          </ul>
        </div>
      ))}
    </div>
  )
}

export function RaciView({
  matrix,
  tableNote,
  rowsMode,
  found,
  phone,
  full,
  panel,
  selected,
  position,
  gate,
  note,
  onSelect,
  onPosition,
  onGate,
  onClear,
  onPanel,
}: RaciViewProps) {
  // обработчики страницы новые на каждую отрисовку: строкам — постоянные
  const latest = useRef({ onSelect, onPosition, onGate })
  useEffect(() => {
    latest.current = { onSelect, onPosition, onGate }
  })
  const select = useCallback<Actions['onSelect']>((...args) => latest.current.onSelect(...args), [])
  const pick = useCallback<Actions['onPosition']>(
    (...args) => latest.current.onPosition(...args),
    [],
  )
  const pickGate = useCallback<Actions['onGate']>((...args) => latest.current.onGate(...args), [])
  const shown = found ?? matrix
  const nothing = shown.rows.length === 0 && shown.groups.length === 0
  const bare = matrix.columns.length === 0
  /** что нажимается: столбец — только должность, на телефоне буквы — не кнопки */
  const targets = [
    'процесс',
    ...(rowsMode === 'gates' ? ['гейт', 'документ'] : []),
    ...(matrix.columns.some((c) => c.node.position) ? ['должность'] : []),
    ...(bare || phone ? [] : ['букву']),
  ]
  const hint = `Нажмите ${targets.join(', ').replace(/, ([^,]+)$/, ' или $1')}, чтобы узнать подробности.`
  const shared = {
    shown,
    selected,
    position,
    gate,
    onSelect: select,
    onPosition: pick,
    onGate: pickGate,
  }
  return (
    <div className={cx(styles.area, full && grid.full, panel && styles.beside)}>
      <div className={cx(grid.explain, grid.explainStructure, styles.explain)}>
        <p className={grid.explainText} data-explain="">
          {KEY} <span role="status">{note}</span>
          {note === null ? hint : null}
        </p>
        {note === null ? null : (
          <span className={grid.explainActions}>
            <button
              type="button"
              className={cx(grid.explainButton, grid.toPanel)}
              onClick={onPanel}
            >
              К паспорту
            </button>
            <button type="button" className={grid.explainButton} onClick={onClear}>
              Снять выбор
            </button>
          </span>
        )}
      </div>
      {tableNote && !nothing ? (
        <p className={styles.tableNote} role="note">
          {tableNote}
        </p>
      ) : null}
      {nothing ? (
        <Card className={grid.empty}>
          <h3>{rowsMode === 'gates' ? 'Ничего не найдено' : 'Процесс не найден'}</h3>
          <p>
            Проверьте код или название. Поиск идёт по процессам
            {rowsMode === 'gates' ? ', документам и гейтам' : ''}, которые есть в матрице.
          </p>
        </Card>
      ) : phone ? (
        <>
          <SkipOver>Пропустить список</SkipOver>
          <RaciList columns={matrix.columns} {...shared} />
          <SkipBack>К началу списка</SkipBack>
        </>
      ) : (
        <RaciTable matrix={matrix} {...shared} />
      )}
    </div>
  )
}

const NOTES: Record<ModelRole, string> = {
  owner: 'Владеет: отвечает за результат. У процесса — один владелец.',
  executor: 'Исполняет: делает работу. Исполнителей может быть несколько.',
  participant: 'Участвует: помогает в работе.',
  informed: 'Информируется: получает сведения о процессе.',
}

/** Окно «Как читать» матрицы. */
export function RaciLegend() {
  const phone = usePhoneLayout()
  return (
    <dl className={grid.legend} tabIndex={0} aria-label="Как читать матрицу">
      {MODEL_ROLES.map((role) => (
        <Fragment key={role}>
          <dt>
            <Letter role={role} />
          </dt>
          <dd>{NOTES[role]}</dd>
        </Fragment>
      ))}
      <dt>Одна буква</dt>
      <dd>
        Если ролей несколько, показана старшая: A, затем R, C, I. У блока и направления — старшая
        роль среди всех должностей внутри.
      </dd>
      <dt>По этапам</dt>
      <dd>
        Процесс стоит в каждом своём этапе, роли везде одни и те же. В итогах он посчитан один раз.
      </dd>
      <dt>Гейт</dt>
      <dd>
        Под гейтом — документы, обязательные в выбранном сценарии. Роли документа — роли процесса,
        который его готовит; в итоги они не входят.
      </dd>
      <dt>Участники</dt>
      <dd>
        Если выбраны и блок, и должность в нём, это два столбца. Роль блока считается вместе с этой
        должностью, поэтому их итоги не складываются.
      </dd>
      <dt>A вне структуры</dt>
      <dd>
        Владелец указан, но его должности нет в последней оргструктуре или он записан текстом. Так
        же отмечены R, C и I.
      </dd>
      <dt>A нет</dt>
      <dd>Владелец процесса не указан.</dd>
      {phone ? null : (
        <>
          <dt>Итого</dt>
          <dd>Сколько букв каждого вида в столбце. Роли вне структуры в итоги не входят.</dd>
          <dt>Клавиши</dt>
          <dd>
            Стрелки — по буквам, Home и End — к краям строки, Enter — открыть паспорт, Esc —
            закрыть.
          </dd>
        </>
      )}
      <dd className={grid.legendNote}>
        Показаны процессы, которые действуют в выбранном сценарии: сначала те, что начинаются
        раньше, а внутри этапа — по номеру. Роли меняются в карточке процесса.
      </dd>
    </dl>
  )
}
