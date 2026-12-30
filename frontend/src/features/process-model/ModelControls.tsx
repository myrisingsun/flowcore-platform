import { useId, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import type { ControlPoint, ProcessPoint } from '../../api/processModel'
import { Button, Chip, Input, Popover, Select } from '../../components'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { useContourPath } from '../contour/useContour'
import { TRACE_DEPTH_LABELS, TRACE_DIRECTION_LABELS } from './captions'
import { GridControls, type GridControlsProps } from './GridControls'
import type { HighlightOptions } from './highlight'
import { KIND_LABELS } from './points'
import styles from './ProcessModel.module.css'
import {
  RaciControls,
  RaciExport,
  type RaciControlsProps,
  type RaciExportProps,
} from './RaciControls'
import { RaciLegend } from './RaciView'
import { StageLegend } from './StageGrid'
import type { TraceDepth, TraceDirection, TraceOptions } from './trace'
import type { ViewFieldKey } from './viewFields'
import { ViewSettings } from './ViewSettings'

/**
 * Вид подсветки в списке «Подсветить по»; `trace` — трассировка от узла (окно «Подсветка» и панель узла);
 * `unused` — неиспользуемые выходы (спринт 43), включается в «Проверке модели» и маркером «⚠ N».
 * Оба в списке — только пока действуют.
 */
export type HighlightMode = 'none' | 'direction' | 'unit' | 'owner' | 'point' | 'unused' | 'trace'

const MODES: Array<{ value: HighlightMode; label: string }> = [
  { value: 'none', label: 'Нет' },
  { value: 'direction', label: 'Направление' },
  { value: 'owner', label: 'Владелец' },
  { value: 'unit', label: 'Подразделение' },
  { value: 'point', label: 'Контрольная точка' },
]

const VALUE_LABELS = { direction: 'Направление', owner: 'Владелец', unit: 'Подразделение' }

/** Значение списка «Владелец» для должности из ссылки, которой нет в полях «Владелец» перечня. */
export const LINKED_OWNER = 'linked'

const counted = (label: string, count: number) => `${label} (${count})`

/**
 * Список «Контрольная точка»: точки, у которых есть привязки к процессам перечня, в скобках — их
 * число («разрывы» не считаются); выбранная точка остаётся в списке, даже если таких привязок нет.
 */
function pointOptions(
  points: readonly ControlPoint[],
  links: readonly ProcessPoint[],
  value: string,
): Array<{ value: string; label: string }> {
  const live = new Map<number, number>()
  for (const l of links)
    if (!l.process_missing) live.set(l.control_point_id, (live.get(l.control_point_id) ?? 0) + 1)
  return points
    .filter((p) => live.has(p.id) || String(p.id) === value)
    .map((p) => ({
      value: String(p.id),
      label: counted(`${p.name} · ${KIND_LABELS[p.kind].toLowerCase()}`, live.get(p.id) ?? 0),
    }))
}

export interface HighlightSettingsProps {
  options: HighlightOptions
  mode: HighlightMode
  /** справочник контрольных точек — список «Контрольная точка» (спринт 38) */
  points: readonly ControlPoint[]
  /** привязки точек к процессам: в списке — точки с привязками к процессам перечня */
  links: readonly ProcessPoint[]
  /**
   * Значение второго списка: ключ «Направления» или подразделения, у владельца — номер строки
   * списка владельцев или `LINKED_OWNER`, у точки — её id; пустая строка — не выбрано.
   */
  value: string
  onMode: (mode: HighlightMode) => void
  onValue: (value: string) => void
  /**
   * Название должности, пришедшей по ссылке «Показать на модели»: в полях «Владелец» перечня её
   * нет (роли менеджера, методолога или по функциональной матрице) — в списке она показана
   * текущим значением, пока выбрана.
   */
  linked?: string | null
  /** выбранный узел схемы словами («Д.8 — Строительство»); null — трассировать не от чего */
  traceNode: string | null
  /** действующая трассировка */
  trace: TraceOptions | null
  /** включить или изменить трассировку; null — убрать */
  onTrace: (options: TraceOptions | null) => void
  /** вид «Этапы и гейты» (спринт 58): линий связей нет — трассировки тоже */
  stages?: boolean
}

/** Окно «Подсветка»: по чему подсветить и трассировка от выбранного процесса. Подсветка — одна. */
function HighlightSettings({
  options,
  points,
  links,
  mode,
  value,
  onMode,
  onValue,
  linked,
  traceNode,
  trace,
  onTrace,
  stages = false,
}: HighlightSettingsProps) {
  const modes =
    mode === 'trace'
      ? [...MODES, { value: 'trace', label: 'Трассировка' }]
      : mode === 'unused'
        ? [...MODES, { value: 'unused', label: 'Неиспользуемые выходы' }]
        : MODES
  const empty = [{ value: '', label: 'Не выбрано' }]
  const owners = options.owners.map((o, index) => ({
    kind: o.owner.kind,
    value: String(index),
    label: counted(o.label, o.count),
  }))
  return (
    <div className={styles.settings}>
      <Select
        label="Подсветить по"
        options={modes}
        value={mode}
        onChange={(event) => onMode(event.target.value as HighlightMode)}
      />
      {mode === 'direction' || mode === 'unit' ? (
        <Select
          label={VALUE_LABELS[mode]}
          options={[
            ...empty,
            ...(mode === 'direction' ? options.directions : options.units).map((o) => ({
              value: o.value,
              label: counted(o.label, o.count),
            })),
          ]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      {mode === 'owner' ? (
        <Select
          label={VALUE_LABELS.owner}
          options={empty}
          groups={[
            {
              label: 'Должности',
              options: [
                ...(linked ? [{ value: LINKED_OWNER, label: linked }] : []),
                ...owners.filter((o) => o.kind === 'position'),
              ],
            },
            { label: 'Указаны текстом', options: owners.filter((o) => o.kind === 'text') },
          ]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      {mode === 'point' ? (
        <Select
          label="Контрольная точка"
          options={[...empty, ...pointOptions(points, links, value)]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      {stages ? null : <TraceSettings node={traceNode} trace={trace} onTrace={onTrace} />}
    </div>
  )
}

const TRACE_DIRECTIONS = [
  { value: '', label: 'Нет' },
  ...(['to', 'from', 'both'] satisfies TraceDirection[]).map((value) => ({
    value,
    label: TRACE_DIRECTION_LABELS[value],
  })),
]
const TRACE_DEPTHS = (['neighbours', 'all'] satisfies TraceDepth[]).map((value) => ({
  value,
  label: TRACE_DEPTH_LABELS[value],
}))

/** Трассировка от выбранного процесса: списки действуют сразу. */
function TraceSettings({
  node,
  trace,
  onTrace,
}: {
  node: string | null
  trace: TraceOptions | null
  onTrace: (options: TraceOptions | null) => void
}) {
  // адрес обновляется с задержкой: списки показывают свой выбор, иначе быстрая смена второго
  // списка потеряла бы первый (как в панели узла)
  const [draft, setDraft] = useState<{ direction: TraceDirection | ''; depth: TraceDepth }>({
    direction: trace?.direction ?? '',
    depth: trace?.depth ?? 'all',
  })
  const [seen, setSeen] = useState(trace)
  if (trace?.direction !== seen?.direction || trace?.depth !== seen?.depth) {
    setSeen(trace)
    setDraft({ direction: trace?.direction ?? '', depth: trace?.depth ?? draft.depth })
  }
  const change = (next: typeof draft) => {
    setDraft(next)
    onTrace(next.direction === '' ? null : { direction: next.direction, depth: next.depth })
  }
  return (
    <div className={styles.trace} role="group" aria-label="Трассировка">
      <p className={styles.traceNode}>
        {node ?? 'Чтобы включить трассировку, сначала нажмите процесс на схеме'}
      </p>
      <Select
        label="Трассировка"
        options={TRACE_DIRECTIONS}
        disabled={node === null}
        value={draft.direction}
        onChange={(event) =>
          change({ ...draft, direction: event.target.value as TraceDirection | '' })
        }
      />
      <Select
        label="Глубина"
        options={TRACE_DEPTHS}
        disabled={node === null || draft.direction === ''}
        value={draft.depth}
        onChange={(event) => change({ ...draft, depth: event.target.value as TraceDepth })}
      />
    </div>
  )
}

/** Строка окна «Ещё»: название и пояснение. */
function MoreItem({
  label,
  hint,
  ...target
}: { label: string; hint: string } & ({ onClick: () => void } | { to: string })) {
  const id = useId()
  const props = { className: styles.moreItem, 'aria-label': label, 'aria-describedby': id }
  const content = (
    <>
      <span className={styles.ioName}>{label}</span>
      <span id={id} className={styles.ioSide}>
        {hint}
      </span>
    </>
  )
  return (
    <li>
      {'to' in target ? (
        <Link {...props} to={target.to}>
          {content}
        </Link>
      ) : (
        <button type="button" {...props} onClick={target.onClick}>
          {content}
        </button>
      )}
    </li>
  )
}

const trigger = (label: string) => (
  <>
    {label}
    <span className={styles.chevronDown}>
      <IconChevron />
    </span>
  </>
)

const ALL_RESET = 'Настройки сброшены'

/** Метка включённой настройки в строке состояния. */
export interface ModelChip {
  id: string
  text: string
  onRemove: () => void
  /** нажатие на текст метки: открыть панель «Процессы владельца» */
  onOpen?: () => void
}

export interface ModelControlsProps {
  /** панель целиком — для возврата фокуса на кнопку или метку закрытой панели */
  rootRef: RefObject<HTMLDivElement>
  query: string
  onQuery: (query: string) => void
  /** результат поиска словами; null — поиск пуст */
  found: string | null
  highlight: HighlightSettingsProps
  /** включённые поля «Показывать на схеме» */
  fields: ReadonlySet<ViewFieldKey>
  onField: (key: ViewFieldKey, on: boolean) => void
  /** «Все» — включить все переключатели расширенного вида */
  onAll: () => void
  /** открыть панель «Сценарий» (спринт 39) */
  onScenarioPanel: () => void
  /** открыть панель «Контрольные точки» */
  onPointsPanel: () => void
  /** открыть панель «Проверка модели» (спринт 40) */
  onChecksPanel: (byLink: boolean) => void
  /** замечаний «Проверки модели»; 0 — ссылки нет */
  problems: number
  chips: readonly ModelChip[]
  onResetAll: () => void
  /** «Строки» и «Раскрыть до» — второй ряд «Этапов и гейтов» (спринт 60); null — нет */
  grid?: GridControlsProps | null
  /**
   * второй ряд «Матрицы RACI» (спринт 61); null — другой вид. Подсветки, «Вида» и контрольных точек у
   * матрицы нет: они к ней не относятся
   */
  raci?: (RaciControlsProps & RaciExportProps) | null
  /** режим «Во весь экран»: вместо «Ещё» — «Выйти» */
  onExit?: () => void
  /** там же: «Скрыть панель» рядом с «Выйти» — верхней полосы с такой кнопкой не видно */
  onHide?: () => void
}

/**
 * Панель настроек схемы (спринт 55, ADR-44): в одном ряду поиск и четыре кнопки — «Подсветка»,
 * «Сценарий», «Вид», «Ещё» (во весь экран — «Выйти»). Под ним — общий ряд: настройки сетки или
 * матрицы, ссылка «Проверка модели · N», когда есть замечания (спринт 62), и строка состояния, когда
 * что-то включено: результат поиска, метки с «×» и «Сбросить всё».
 */
export function ModelControls({
  rootRef,
  query,
  onQuery,
  found,
  highlight,
  fields,
  onField,
  onAll,
  onScenarioPanel,
  onPointsPanel,
  onChecksPanel,
  problems,
  chips,
  onResetAll,
  grid = null,
  raci = null,
  onExit,
  onHide,
}: ModelControlsProps) {
  const path = useContourPath()
  const checks = problems > 0 ? `Проверка модели · ${problems}` : 'Проверка модели'
  /** что снято меткой или «Сбросить всё»: само по себе исчезновение метки диктор не объявляет */
  const [said, setSaid] = useState({ text: '', gone: false })
  const removed = (text: string) => `Снято: ${text}`
  // метки ещё на месте — говорить рано; появились снова — следующее снятие будет новым сообщением
  const still =
    said.text === ALL_RESET ? chips.length > 0 : chips.some((c) => said.text === removed(c.text))
  if (said.text && still === said.gone)
    setSaid(still ? { text: '', gone: false } : { ...said, gone: true })
  return (
    <div ref={rootRef} className={styles.controls}>
      <div className={styles.bar} role="group" aria-label="Настройки схемы">
        <Input
          className={cx(styles.search, (highlight.stages || raci) && styles.searchNarrow)}
          label="Поиск процесса"
          labelHidden
          type="search"
          autoComplete="off"
          placeholder="Найти процесс"
          title={
            raci?.rows === 'gates'
              ? 'Процесс, документ или гейт: код или название'
              : 'Номер, код по карте или название'
          }
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onClear={() => onQuery('')}
        />
        <div className={styles.barButtons}>
          {raci ? null : (
            <Popover
              data-highlight-toggle=""
              align="start"
              label={trigger('Подсветка')}
              title="Подсветка"
            >
              {() => <HighlightSettings {...highlight} />}
            </Popover>
          )}
          <Button
            className={styles.barButton}
            data-scenario-panel=""
            variant="secondary"
            onClick={onScenarioPanel}
          >
            Сценарий
          </Button>
          {/* настройки «Вида» — о рисунке графа: в «Этапах и гейтах» ни одна не действует */}
          {raci ? (
            <Popover align="start" label="Как читать" title="Как читать матрицу">
              {() => <RaciLegend />}
            </Popover>
          ) : highlight.stages ? (
            <Popover align="start" label="Как читать" title="Как читать сетку">
              {() => <StageLegend structure={grid?.cut === 'structure'} />}
            </Popover>
          ) : (
            <Popover data-view-toggle="" align="start" label={trigger('Вид')} title="Вид">
              {() => <ViewSettings fields={fields} onField={onField} onAll={onAll} />}
            </Popover>
          )}
          {raci && onExit ? <RaciExport {...raci} /> : null}
          {onExit ? (
            <>
              <Button
                className={cx(styles.barButton, styles.exit)}
                data-panel-toggle=""
                variant="secondary"
                onClick={onHide}
              >
                Скрыть панель
              </Button>
              <Button
                className={styles.barButton}
                data-full-exit=""
                variant="secondary"
                onClick={onExit}
              >
                Выйти
              </Button>
            </>
          ) : (
            <Popover data-more-toggle="" align="start" label={trigger('Ещё')} title="Ещё">
              {(close) => (
                <ul className={styles.more}>
                  {raci ? null : (
                    <MoreItem
                      label="Контрольные точки"
                      hint="Вехи, контроль и решения по процессам"
                      onClick={() => {
                        close()
                        onPointsPanel()
                      }}
                    />
                  )}
                  <MoreItem
                    label={checks}
                    hint="Что не заполнено или потеряло связь"
                    onClick={() => {
                      close()
                      onChecksPanel(false)
                    }}
                  />
                  <MoreItem
                    label="Справочники процессов"
                    hint="Документы, внешние стороны, точки и условия"
                    to={path('/process-dictionaries')}
                  />
                </ul>
              )}
            </Popover>
          )}
          {raci && !onExit ? <RaciExport {...raci} /> : null}
        </div>
      </div>
      <span className="visually-hidden" role="status">
        {said.gone ? said.text : null}
      </span>
      {grid || raci || (problems > 0 && !onExit) || found !== null || chips.length > 0 ? (
        <div className={styles.second}>
          {grid ? <GridControls {...grid} /> : null}
          {raci ? <RaciControls {...raci} /> : null}
          {/* во весь экран панель «Проверка модели» не открывается (ADR-44) */}
          {problems > 0 && !onExit ? (
            <button
              type="button"
              className={styles.checksLink}
              data-checks-link=""
              onClick={() => onChecksPanel(true)}
            >
              {checks}
            </button>
          ) : null}
          {found !== null || chips.length > 0 ? (
            <div className={styles.state} role="group" aria-label="Сейчас включено">
              {found !== null ? (
                <span className={styles.status} role="status">
                  {found}
                </span>
              ) : null}
              {/* во весь экран на телефоне — одной прокручиваемой строкой, «Сбросить всё» виден всегда */}
              <div className={styles.chips}>
                {chips.map((chip) => (
                  <Chip
                    key={chip.id}
                    tone="input"
                    title={chip.text}
                    removeLabel={`Сбросить: ${chip.text}`}
                    onRemove={() => {
                      setSaid({ text: removed(chip.text), gone: false })
                      chip.onRemove()
                    }}
                  >
                    {chip.onOpen ? (
                      <button
                        type="button"
                        className={styles.chipOpen}
                        data-owner-panel=""
                        onClick={chip.onOpen}
                      >
                        {chip.text}
                      </button>
                    ) : (
                      chip.text
                    )}
                  </Chip>
                ))}
              </div>
              {chips.length > 0 ? (
                <Button
                  variant="text"
                  className={styles.resetAll}
                  onClick={() => {
                    setSaid({ text: ALL_RESET, gone: false })
                    onResetAll()
                  }}
                >
                  Сбросить всё
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
