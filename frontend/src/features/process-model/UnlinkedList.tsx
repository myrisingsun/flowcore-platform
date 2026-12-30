import { useId, useMemo, useState } from 'react'
import type { ProcessNode } from '../../api/processes'
import { Card, Input } from '../../components'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { useMediaQuery } from '../../hooks/useBreakpoint'
import { displayCode, norm } from '../processes/model'
import type { ModelPointItem } from './graph'
import { PointMarkerIcon } from './PointMarker'
import { KIND_ORDER } from './points'
import styles from './ProcessModel.module.css'
import { UnusedMarkerIcon } from './UnusedMarker'

/** На узком телефоне список — свёрнутый блок над схемой. */
const NARROW = '(max-width: 480px)'

/** Строка дерева: процесс без связей (кнопка) или предок как контекст (тип или связанный процесс). */
interface Row {
  process: ProcessNode
  /** уровень отступа: тип — 0 */
  level: number
  /** процесс без связей — его можно выбрать */
  unlinked: boolean
  /** код родителя-процесса — для чтения с экрана: «в составе Д.3»; у процесса уровня 2 — null */
  parent: string | null
}

/** Совпадение с запросом (уже `norm`): номер, код по карте или название — как в `ProcessPicker`. */
const matches = (p: ProcessNode, q: string) =>
  [p.number, p.map_code, p.name].some((field) => norm(field).includes(q))

/**
 * Строки дерева по номеру (тип → процесс → подпроцесс): процессы без связей, подходящие под
 * запрос, и их предки как контекст, чтобы дерево читалось.
 */
function rowsOf(tree: readonly ProcessNode[], unlinked: ReadonlySet<string>, q: string): Row[] {
  const rows: Row[] = []
  const walk = (
    list: readonly ProcessNode[],
    level: number,
    parent: ProcessNode | null,
  ): boolean => {
    let any = false
    for (const p of list) {
      const own = unlinked.has(p.number) && (q === '' || matches(p, q))
      const at = rows.length
      const below = walk(p.children, level + 1, p)
      if (own || below) {
        rows.splice(at, 0, {
          process: p,
          level,
          unlinked: unlinked.has(p.number),
          parent: parent?.number.includes('.') ? displayCode(parent) : null,
        })
        any = true
      }
    }
    return any
  }
  walk(tree, 0, null)
  return rows
}

/**
 * Маркеры контрольных точек строки по видам, как в узле схемы: число — когда точек вида больше
 * одной. Подпись вида — для чтения с экрана.
 */
function RowMarkers({ items }: { items: readonly ModelPointItem[] }) {
  const groups = KIND_ORDER.map((kind) => ({
    kind,
    count: items.filter((p) => p.kind === kind).length,
  })).filter((g) => g.count > 0)
  if (groups.length === 0) return null
  return (
    <span className={styles.rowMarkers}>
      {groups.map(({ kind, count }) => (
        <span key={kind} className={styles.rowMarker} data-points={kind} data-count={count}>
          <PointMarkerIcon kind={kind} />
          {count > 1 ? count : null}
        </span>
      ))}
    </span>
  )
}

/**
 * Маркер «⚠ N» неиспользуемых выходов строки (спринт 43), как в узле схемы: число — всегда; подпись
 * «Неиспользуемых выходов: N» — для чтения с экрана (видимое число в ней уже есть).
 */
function RowUnused({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className={cx(styles.rowMarkers, styles.rowUnused)}>
      <span className={styles.rowMarker} data-unused={count}>
        <UnusedMarkerIcon count={count} />
        <span aria-hidden="true">{count}</span>
      </span>
    </span>
  )
}

/**
 * Список «Не связаны» (спринт 42, ADR-31): процессы уровня ≥ 2 без связей деревом по номеру, с
 * поиском и числом. Нажатие выбирает процесс — его панель с кнопками ввода связей. Предки, которые
 * сами на схеме, и типы — серым, без нажатия. У строки — маркеры контрольных точек процесса (по
 * переключателю «Контрольные точки») и «⚠ N» неиспользуемых выходов (всегда, спринт 43). Иерархия видна отступом, для чтения с экрана — «в составе …» в
 * названии кнопки строки. Строка поиска — только в состоянии компонента.
 */
export function UnlinkedList({
  processes,
  tree,
  selected,
  highlighted = null,
  points = null,
  unused = null,
  forceOpen = false,
  onSelect,
}: {
  /** процессы без связей (`ModelGraph.unlinked`) */
  processes: readonly ProcessNode[]
  /** перечень — предки строк */
  tree: readonly ProcessNode[]
  /** номер выбранного процесса */
  selected: string | null
  /** процессы подсветки (владелец, контрольная точка); null — подсветки нет */
  highlighted?: ReadonlySet<string> | null
  /** контрольные точки по номеру процесса; null — маркеры не показываются */
  points?: ReadonlyMap<string, readonly ModelPointItem[]> | null
  /** неиспользуемых выходов по номеру процесса (спринт 43); null — выходов нет */
  unused?: ReadonlyMap<string, number> | null
  /** список раскрыт и на узком экране (на схеме нет узлов) */
  forceOpen?: boolean
  /** выбрать процесс; `keyboard` — нажатие с клавиатуры */
  onSelect: (number: string, keyboard: boolean) => void
}) {
  const bodyId = useId()
  const narrow = useMediaQuery(NARROW)
  /** раскрытие, выбранное пользователем; null — по ширине экрана */
  const [toggled, setToggled] = useState<boolean | null>(null)
  const [query, setQuery] = useState('')
  const open = toggled ?? (forceOpen || !narrow)
  const numbers = useMemo(() => new Set(processes.map((p) => p.number)), [processes])
  const q = norm(query.trim())
  const rows = useMemo(() => rowsOf(tree, numbers, q), [tree, numbers, q])

  return (
    <Card className={styles.unlinked} role="region" aria-label="Не связаны">
      <button
        type="button"
        className={styles.unlinkedHead}
        data-unlinked-toggle=""
        aria-expanded={open}
        // свёрнутый список не отрисован: ссылка — только на раскрытый
        aria-controls={open ? bodyId : undefined}
        onClick={() => setToggled(!open)}
      >
        <span className="label">Не связаны · {processes.length}</span>
        <span className={cx(styles.chevron, !open && styles.chevronClosed)} aria-hidden="true">
          <IconChevron />
        </span>
      </button>
      {open ? (
        <div id={bodyId} className={styles.unlinkedBody}>
          <Input
            label="Поиск в списке"
            type="search"
            placeholder="Номер, код или название"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery('')}
            clearLabel="Очистить поиск в списке"
          />
          {rows.length === 0 ? (
            <p className={styles.empty}>Ничего не найдено</p>
          ) : (
            <ul className={styles.unlinkedList} aria-label="Процессы без связей">
              {rows.map(({ process: p, level, unlinked, parent }) => {
                const indent = { paddingLeft: `calc(var(--sp-4) * ${level})` }
                if (!unlinked)
                  return (
                    <li key={p.number} style={indent} className={styles.unlinkedContext}>
                      {level === 0 ? (
                        p.name
                      ) : (
                        <>
                          <span className={styles.rowCode}>{displayCode(p)}</span> {p.name}
                        </>
                      )}
                    </li>
                  )
                const current = selected === p.number
                return (
                  <li key={p.number} style={indent}>
                    <button
                      type="button"
                      data-unlinked={p.number}
                      aria-pressed={current}
                      className={cx(
                        styles.rowButton,
                        styles.unlinkedRow,
                        current && styles.rowCurrent,
                        highlighted && !highlighted.has(p.number) && styles.unlinkedDim,
                      )}
                      onClick={(event) => onSelect(p.number, event.detail === 0)}
                    >
                      <span className={styles.rowCode}>{displayCode(p)}</span>
                      <span className={styles.ioName}>
                        {p.name}
                        <RowMarkers items={points?.get(p.number) ?? []} />
                        <RowUnused count={unused?.get(p.number) ?? 0} />
                      </span>
                      {parent ? (
                        <span className="visually-hidden">{`, в составе ${parent}`}</span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : null}
    </Card>
  )
}
