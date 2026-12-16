import { useQuery } from '@tanstack/react-query'
import { memo, useMemo, type ReactNode } from 'react'
import { itLevelOf } from '../../api/it'
import { fetchProcessModel, PMK } from '../../api/processModel'
import { maturityOf, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import {
  ColGroup,
  ColumnResizer,
  TableToolbar,
  useColumnSizing,
  useTableColumns,
  type ColumnMeta,
} from '../../components'
import tableStyles from '../../components/Table.module.css'
import { cx } from '../../components/cx'
import { IconChevron, IconNew } from '../../components/icons'
import { ItChip } from '../it/ItChip'
import { MaturityChip } from '../maturity/MaturityChip'
import { Marked } from './Marked'
import { durationText, levelOf, triggerText } from './model'
import { NO_IO, processIo, type IoList, type ProcessIo } from './outputs'
import styles from './Processes.module.css'

export interface ProcessListProps {
  tree: ProcessNode[]
  query: string
  /** совпадения фильтров/поиска; null — фильтры не активны */
  matched: ReadonlySet<string> | null
  /** совпадения и их предки */
  visible: ReadonlySet<string> | null
  /** состояние разворота (номера раскрытых процессов) */
  open: ReadonlySet<string>
  onToggle: (number: string) => void
  /** открыть карточку процесса (клик по названию, уровню зрелости или ИТ) */
  onSelect: (number: string) => void
  /** «+» в строке: процесс в тип или подпроцесс; без обработчика кнопок нет (гость) */
  onAdd?: (parent: ProcessNode) => void
}

interface Ctx {
  q: string
  onSelect: (number: string) => void
  /** входы и выходы процесса; undefined — процессная модель ещё не загружена */
  io?: ProcessIo
}

interface Col extends ColumnMeta {
  render: (p: ProcessNode, ctx: Ctx) => ReactNode
  cell?: string
}

type TextKey = 'name' | 'map_code' | 'kind' | 'business_unit' | 'responsible_unit' | 'owner'
type MoreKey = 'manager' | 'methodologist' | 'direction' | 'note'

/**
 * Название открывает карточку процесса — и у типов (корней); подпись содержит видимое название
 * (WCAG 2.5.3).
 */
function NameButton({ p, q, onSelect }: { p: ProcessNode } & Omit<Ctx, 'io'>) {
  return (
    <button
      type="button"
      className={styles.nameButton}
      aria-label={`Открыть карточку процесса ${p.number} «${p.name}»`}
      onClick={() => onSelect(p.number)}
    >
      <Marked text={p.name} query={q} />
    </button>
  )
}

/** Строк в столбце «Входы» / «Выходы»; остальные — «ещё N» (как в узле схемы модели). */
const IO_LINES = 3

/** Ячейка «Входы» / «Выходы»: до трёх названий, «ещё N», связи без содержания — последней строкой. */
function IoCell({ list }: { list: IoList | undefined }) {
  if (!list) return null
  if (list.names.length === 0 && list.blank === 0) return <span className={styles.muted}>—</span>
  const more = list.names.length - IO_LINES
  return (
    <ul className={styles.ioList}>
      {list.names.slice(0, IO_LINES).map((name, i) => (
        <li key={i}>{name}</li>
      ))}
      {more > 0 ? <li className={styles.muted}>ещё {more}</li> : null}
      {list.blank > 0 ? <li className={styles.muted}>Связи без содержания: {list.blank}</li> : null}
    </ul>
  )
}

const io = (key: 'inputs' | 'outputs', header: string): Col => ({
  key,
  header,
  cell: styles.ioCell,
  render: (_p, ctx) => <IoCell list={ctx.io?.[key]} />,
})

const text = (key: TextKey | MoreKey, header: string, search = false): Col => ({
  key,
  header,
  cell: styles.cell,
  render: (p, { q }) => <Marked text={p[key] ?? null} query={search ? q : ''} />,
})

/** Столбцы перечня (кроме «№» — его ячейка с разворотом строится отдельно). */
const COLUMNS: Col[] = [
  {
    key: 'name',
    header: 'Наименование',
    required: true,
    cell: styles.cell,
    render: (p, { q, onSelect }) => (
      <>
        <NameButton p={p} q={q} onSelect={onSelect} />
        {p.needs_clarification ? (
          <span className={styles.clarifyTag}>требует уточнения</span>
        ) : null}
      </>
    ),
  },
  {
    key: 'maturity',
    header: 'Зрелость',
    render: (p, { onSelect }) => (
      <button
        type="button"
        className={styles.levelButton}
        aria-label={`Зрелость ${p.number}: открыть карточку процесса`}
        onClick={() => onSelect(p.number)}
      >
        <MaturityChip level={maturityOf(p)} />
      </button>
    ),
  },
  {
    key: 'it',
    header: 'ИТ',
    render: (p, { onSelect }) => (
      <button
        type="button"
        className={styles.levelButton}
        aria-label={`ИТ ${p.number}: открыть карточку процесса`}
        onClick={() => onSelect(p.number)}
      >
        <ItChip level={itLevelOf(p)} />
      </button>
    ),
  },
  text('map_code', 'Код карты', true),
  text('kind', 'Тип'),
  text('business_unit', 'БЮ'),
  text('responsible_unit', 'Подразделение'),
  text('owner', 'Владелец', true),
  text('manager', 'Менеджер'),
  text('methodologist', 'Методолог'),
  // входы и выходы (спринт 50): из процессной модели, тексты — только на странице
  io('inputs', 'Входы'),
  io('outputs', 'Выходы'),
  text('direction', 'Направление'),
  text('note', 'Примечание'),
  // срок и триггер (спринт 33) — скрыты по умолчанию, включаются в «Столбцах»
  {
    key: 'duration',
    header: 'Срок',
    defaultHidden: true,
    cell: styles.cell,
    render: (p) => <Marked text={durationText(p)} />,
  },
  {
    key: 'trigger',
    header: 'Триггер',
    defaultHidden: true,
    cell: styles.cell,
    // запускающий вход — «Получение «…» от …», текст — уточнением (спринт 35)
    render: (p) => <Marked text={triggerText(p)} />,
  },
]

const NUMBER: Col = { key: 'number', header: '№', required: true, render: () => null }
const ALL = [NUMBER, ...COLUMNS]
/**
 * Наименьшая ширина одного видимого столбца перечня без заданных ширин, px (≈ 123): таблица не
 * уже `COLUMN_MIN × число видимых столбцов`, лишнее прокручивается внутри карточки. Значение —
 * прежние 1600 px на 13 столбцов по умолчанию (до спринта 50). Не выводится из числа столбцов
 * намеренно: с «Входами» и «Выходами» по умолчанию видны 15 столбцов, и 1600 / 15 сузило бы
 * каждый до ≈ 107 px; вместо этого таблица становится шире — 15 × 123 ≈ 1846 px. Скрытые в
 * «Столбцах» столбцы её сужают, показанные срок и триггер — расширяют.
 */
const COLUMN_MIN = 1600 / 13

const bySort = (nodes: readonly ProcessNode[]) => [...nodes].sort((a, b) => a.sort - b.sort)

/** Древовидная таблица процессов: уровень 0 — заголовки типов, уровень 1 — жирные строки. */
export function ProcessList({
  tree,
  query,
  matched,
  visible,
  open,
  onToggle,
  onSelect,
  onAdd,
}: ProcessListProps) {
  // Настройка столбцов (спринт 25): «№» и «Наименование» обязательны.
  const columnsState = useTableColumns('processes.list', ALL)
  const shown = columnsState.visible
  const rest = useMemo(() => shown.filter((c) => c !== NUMBER), [shown])
  // входы и выходы — из процессной модели (общий кэш с карточкой процесса), только если столбцы видны
  const withIo = shown.some((c) => c.key === 'inputs' || c.key === 'outputs')
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel, enabled: withIo })
  const ioMap = useMemo(
    () => (model.data ? processIo(model.data.flows, model.data.outputs ?? []) : null),
    [model.data],
  )
  const [tableRef, sizing] = useColumnSizing({
    columns: shown,
    widths: columnsState.widths,
    setWidth: columnsState.setWidth,
    enabled: true,
    contentKey: tree.length > 0,
  })

  const filtering = visible !== null
  const rows: ProcessNode[] = []
  const walk = (nodes: readonly ProcessNode[]) => {
    for (const node of bySort(nodes)) {
      if (visible && !visible.has(node.number)) continue
      rows.push(node)
      // при фильтре путь к совпадениям раскрыт всегда
      if (filtering || open.has(node.number)) walk(node.children)
    }
  }
  walk(tree)

  return (
    <>
      <TableToolbar state={columnsState}>
        {withIo && model.error ? (
          <span className={styles.error}>
            Входы и выходы не загружены: {errorText(model.error)}
          </span>
        ) : null}
      </TableToolbar>
      <div className={styles.tableWrap}>
        <table
          ref={tableRef}
          className={cx(tableStyles.table, styles.table, sizing.fixed && tableStyles.fixed)}
          style={sizing.tableStyle ?? { minWidth: Math.round(COLUMN_MIN * shown.length) }}
          aria-label="Перечень бизнес-процессов"
        >
          <ColGroup columns={shown} sizing={sizing} />
          <thead>
            <tr>
              {shown.map((c) => (
                <th
                  key={c.key}
                  className={tableStyles.th}
                  data-col={c.key}
                  title={sizing.fixed ? c.header : undefined}
                  aria-label={sizing.resizable(c) ? c.header : undefined}
                >
                  {c.header}
                  <ColumnResizer column={c} sizing={sizing} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={shown.length} className={tableStyles.empty}>
                  {filtering ? 'Ничего не найдено' : 'Перечень пуст'}
                </td>
              </tr>
            ) : null}
            {rows.map((p) => (
              <ProcessRow
                key={p.number}
                p={p}
                columns={rest}
                query={matched?.has(p.number) ? query : ''}
                hit={!!matched?.has(p.number)}
                filtering={filtering}
                expanded={filtering || open.has(p.number)}
                onToggle={onToggle}
                onSelect={onSelect}
                onAdd={onAdd}
                io={ioMap ? (ioMap.get(p.number) ?? NO_IO) : undefined}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** Строка перечня: перетаскивание разделителя (состояние таблицы) её не перерисовывает. */
const ProcessRow = memo(function ProcessRow({
  p,
  columns,
  query: q,
  hit,
  filtering,
  expanded,
  onToggle,
  onSelect,
  onAdd,
  io,
}: {
  p: ProcessNode
  columns: Col[]
  query: string
  hit: boolean
  filtering: boolean
  expanded: boolean
  onToggle: (number: string) => void
  onSelect: (number: string) => void
  onAdd?: (parent: ProcessNode) => void
  io: ProcessIo | undefined
}) {
  const level = levelOf(p)
  const number = (
    <div className={styles.numCell} style={{ paddingLeft: `calc(var(--sp-4) * ${level})` }}>
      {p.children.length === 0 ? (
        <span className={styles.toggleStub} />
      ) : (
        <button
          type="button"
          className={cx(styles.toggle, !expanded && styles.toggleClosed)}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Свернуть' : 'Развернуть'} ${p.number}`}
          disabled={filtering}
          onClick={() => onToggle(p.number)}
        >
          {/* шеврон, а не «+»: «+» в строке — только «Добавить» (спринт 34) */}
          <IconChevron />
        </button>
      )}
      <Marked text={p.number} query={q} />
      {/* у правого края ячейки «№»: столбцы и разворот не сдвигаются */}
      {onAdd ? (
        <button
          type="button"
          className={styles.addRow}
          aria-label={
            level === 0 ? `Добавить процесс в тип «${p.name}»` : `Добавить подпроцесс к ${p.number}`
          }
          title={level === 0 ? 'Добавить процесс в тип' : 'Добавить подпроцесс'}
          onClick={() => onAdd(p)}
        >
          <IconNew />
        </button>
      ) : null}
    </div>
  )
  if (level === 0)
    return (
      <tr className={styles.typeRow} data-level={0}>
        <td className={tableStyles.td}>{number}</td>
        <td className={tableStyles.td} colSpan={columns.length}>
          <NameButton p={p} q={q} onSelect={onSelect} />
        </td>
      </tr>
    )
  return (
    <tr data-level={level} className={cx(level === 1 && styles.levelRow, hit && styles.hitRow)}>
      <td className={tableStyles.td}>{number}</td>
      {columns.map((c) => (
        <td key={c.key} className={cx(tableStyles.td, c.cell)}>
          {c.render(p, { q, onSelect, io })}
        </td>
      ))}
    </tr>
  )
})
