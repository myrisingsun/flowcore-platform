import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ControlPoint, Flow, ProcessPoint } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Card, Chip, Select, Tabs } from '../../components'
import { cx } from '../../components/cx'
import { IconClose } from '../../components/icons'
import type { FlowDirection } from '../processes/FlowForm'
import { displayCode, flowNameText } from '../processes/model'
import { ProcessRoleValue } from '../processes/ProcessRoleValue'
import { ROLE_CODES, ROLE_LABELS } from '../processes/roles'
import {
  OWNER_GROUPS,
  type OwnerProcessItem,
  type OwnerProcesses,
} from '../structure/positionProcesses'
import { OWNER_SCOPE_LABELS, TRACE_DEPTH_LABELS, TRACE_DIRECTION_LABELS } from './captions'
import { groupText, type ConditionGroup } from './conditions'
import { outputRows, type ModelEdge, type ModelIoItem, type ModelNode } from './graph'
import { cleanText, ownerRelation, ownerScopeForced, type OwnerScope } from './highlight'
import type { GateDocument } from './gates'
import type { IoSection } from './layout'
import { KIND_LABELS, responsibleText } from './points'
import { PointMarkerIcon } from './PointMarker'
import styles from './ProcessModel.module.css'
import type { ActiveCount } from './scenario'
import { spanNote, spanText, type Span } from './stages'
import type { TraceDepth, TraceDirection, TraceOptions } from './trace'

/**
 * Боковая панель схемы процессной модели (спринт 37, ADR-27): узел, стрелка или процессы
 * владельца; спринт 38 (ADR-28) — контрольные точки; спринт 43 (ADR-33) — выходы процесса.
 * Названия связей и выходов, внешние стороны, тексты владельцев, названия и примечания точек
 * могут содержать ФИО (ADR-12, ADR-25, ADR-28, ADR-33): показываются только здесь, в адрес
 * страницы и localStorage не попадают.
 */

/** Процессы перечня по номеру — подписи сторон связи. */
export type ProcessIndex = ReadonlyMap<string, ProcessNode>

/**
 * Как панель открыта действием пользователя: `keyboard` — с клавиатуры (фокус переходит на
 * заголовок панели), `pointer` — нажатием. Не задано — панель открыта адресом страницы: фокус и
 * прокрутка не меняются.
 */
export type PanelEntry = 'keyboard' | 'pointer'

/** Ниже этой ширины панель стоит под холстом (см. `.withPanel`). */
const NARROW = '(max-width: 1023px)'

export function Panel({
  label,
  caption,
  title,
  entry,
  onClose,
  children,
}: {
  label: string
  caption: string
  title: ReactNode
  entry?: PanelEntry
  onClose: () => void
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  // только при открытии панели: `entry` читается один раз
  useEffect(() => {
    const el = heading.current
    if (!el || !entry) return
    if (entry === 'keyboard') el.focus()
    // на узком экране панель под холстом — показать её; под сеткой этапов — нет: выбранное осталось
    // бы за краем, к панели ведёт кнопка «К паспорту»
    if (window.matchMedia?.(NARROW).matches && !el.closest('[data-stage-grid]'))
      el.closest('[role="complementary"]')?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Esc закрывает панель, как кнопка «Закрыть панель»; при открытом окне — оно закрывается первым
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  return (
    <Card className={styles.panel} role="complementary" aria-label={label}>
      <div className={styles.panelHead}>
        <div className={styles.panelTitle}>
          <span className="label">{caption}</span>
          <h3 ref={heading} tabIndex={-1}>
            {title}
          </h3>
        </div>
        <button
          type="button"
          className={styles.close}
          aria-label="Закрыть панель"
          onClick={onClose}
        >
          <IconClose />
        </button>
      </div>
      {children}
    </Card>
  )
}

/** Название связи; пустое — «Без названия» приглушённо (ADR-31). */
function FlowName({ name }: { name: string }) {
  return (
    <span className={cx(styles.ioName, !name.trim() && styles.ioNameEmpty)}>
      {flowNameText(name)}
    </span>
  )
}

const titleOf = (index: ProcessIndex, number: string): string => {
  const p = index.get(number)
  return p ? `${displayCode(p)} ${p.name}` : number
}

/** Другая сторона связи без названия — главная строка: «код — название». */
const sideTitleOf = (index: ProcessIndex, number: string): string => {
  const p = index.get(number)
  return p ? `${displayCode(p)} — ${p.name}` : number
}

const codeOf = (index: ProcessIndex, number: string): string => {
  const p = index.get(number)
  return p ? displayCode(p) : number
}

/** Справочник точек и привязки по id — подписи точек в панелях. */
export interface PointLookup {
  points: ReadonlyMap<number, ControlPoint>
  links: ReadonlyMap<number, ProcessPoint>
}

/** Точки процесса узла — только свои (спринт 42: точки подпроцессов к предку не поднимаются). */
function NodePoints({ node, lookup }: { node: ModelNode; lookup: PointLookup }) {
  const items = node.points.flatMap((item) => {
    const point = lookup.points.get(item.pointId)
    const link = lookup.links.get(item.linkId)
    return point && link ? [{ item, point, link }] : []
  })
  return (
    <section aria-label="Контрольные точки" className={styles.section}>
      <span className="label">Контрольные точки · {items.length}</span>
      {items.length === 0 ? (
        <p className={styles.empty}>Нет</p>
      ) : (
        <ul className={styles.list}>
          {items.map(({ item, point, link }) => (
            <li key={item.linkId} className={styles.io}>
              <span className={styles.pointTitle}>
                <PointMarkerIcon kind={point.kind} />
                <span className={styles.ioName}>{point.name}</span>
              </span>
              <span className={styles.ioSide}>{responsibleText(link)}</span>
              {link.note ? <span className={styles.ioSide}>{link.note}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---------- условия и сценарий (спринт 39) ----------

/** Условия процесса узла и его состояние при выбранных значениях. */
export interface NodeScenario {
  /** условия процесса узла по условиям справочника; пусто — действует всегда */
  groups: ConditionGroup[]
  /** выбрано хотя бы одно условие */
  selected: boolean
  inactive: boolean
  /** названия собственных невыполненных условий */
  failing: string[]
  /** активные и все подпроцессы следующего уровня, если активны не все */
  subprocesses: ActiveCount | null
}

function NodeConditions({ scenario }: { scenario: NodeScenario }) {
  const { groups, selected, inactive, failing, subprocesses } = scenario
  const quoted = failing.map((name) => `«${name}»`).join(', ')
  return (
    <section aria-label="Условия применимости" className={styles.section}>
      <span className="label">Условия применимости</span>
      {groups.length === 0 ? (
        <p className={styles.empty}>Действует всегда</p>
      ) : (
        <ul className={styles.list}>
          {groups.map((group) => (
            <li key={group.condition.id} className={styles.io}>
              {groupText(group)}
            </li>
          ))}
        </ul>
      )}
      {selected ? (
        <p className={styles.scenarioState} role="status">
          {!inactive
            ? 'Активен при выбранных условиях'
            : failing.length > 0
              ? `Неактивен: не выполнено ${failing.length > 1 ? 'условия' : 'условие'} ${quoted}`
              : 'Неактивен: неактивен вышестоящий процесс'}
        </p>
      ) : null}
      {subprocesses ? (
        <p className={styles.empty}>
          Активных подпроцессов: {subprocesses.active} из {subprocesses.total}
        </p>
      ) : null}
    </section>
  )
}

// ---------- этапы и роли (спринт 58) ----------

function NodeStages({ spans, onEdit }: { spans: readonly Span[]; onEdit?: () => void }) {
  return (
    <section aria-label="Этапы" className={styles.section}>
      <span className="label">Этапы</span>
      {spans.length === 0 ? (
        <p className={styles.empty}>Не указаны</p>
      ) : (
        <ul className={styles.list}>
          {spans.map((span) => (
            <li key={span.index} className={styles.io}>
              <span className={styles.ioName}>{spanText(span)}</span>
              <span className={styles.ioSide}>{spanNote(span)}</span>
            </li>
          ))}
        </ul>
      )}
      {onEdit ? (
        <span className={styles.rowActions}>
          <Button variant="text" className={styles.pointButton} onClick={onEdit}>
            Изменить этапы и роли
          </Button>
        </span>
      ) : null}
    </section>
  )
}

function NodeRoles({ process }: { process: ProcessNode }) {
  const groups = ROLE_CODES.map((role) => ({
    role,
    rows: (process.roles ?? []).filter((r) => r.role === role),
  })).filter((g) => g.rows.length > 0)
  return (
    <section aria-label="Роли" className={styles.section}>
      <span className="label">Роли</span>
      {groups.length === 0 ? (
        <p className={styles.empty}>Не указаны</p>
      ) : (
        <ul className={styles.list}>
          {groups.map(({ role, rows }) => (
            <li key={role} className={styles.io}>
              <span className={styles.ioSide}>{ROLE_LABELS[role]}</span>
              {rows.map((r) => (
                <span key={r.position_key}>{r.text}</span>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ---------- узел ----------

const DIRECTIONS = (['to', 'from', 'both'] satisfies TraceDirection[]).map((value) => ({
  value,
  label: TRACE_DIRECTION_LABELS[value],
}))

const DEPTHS = (['neighbours', 'all'] satisfies TraceDepth[]).map((value) => ({
  value,
  label: TRACE_DEPTH_LABELS[value],
}))

const DEFAULT_TRACE: TraceOptions = { direction: 'both', depth: 'all' }

/** Условие связи словами и действует ли она в выбранном сценарии. */
export type FlowNote = (flowId: number) => { condition: string | null; inactive: boolean }

/** Процесс панели и подписи его связей (спринт 59): владельцы сторон, условия. */
interface FlowContext {
  process: ProcessNode
  index: ProcessIndex
  flowNote?: FlowNote
}

/**
 * Связь словами: у того же владельца или передача другому, условие, запускает ли получателя. Те же
 * правила, что у цвета и пунктира линий сетки.
 */
function FlowMarks({ item, context }: { item: ModelIoItem; context: FlowContext }) {
  const { process, index, flowNote } = context
  const { counterpart } = item
  const other = counterpart.kind === 'process' ? index.get(counterpart.number) : undefined
  const relation = other ? ownerRelation(process, other) : null
  const missing = counterpart.kind === 'process' && counterpart.missing
  const { condition = null, inactive = false } = flowNote?.(item.flowId) ?? {}
  return (
    <>
      {relation ? (
        <span className={styles.ioSide}>
          {relation === 'same'
            ? 'Тот же владелец'
            : relation === 'transfer'
              ? `Передача другому владельцу: ${cleanText(other!.owner)}`
              : 'Владелец не указан'}
        </span>
      ) : null}
      {condition ? <span className={styles.ioSide}>Условия: {condition}</span> : null}
      {item.isTrigger || missing || inactive ? (
        <span className={styles.marks}>
          {item.isTrigger ? <Chip tone="from_fact">запускает</Chip> : null}
          {missing ? <Chip>нет в перечне</Chip> : null}
          {inactive ? <Chip>неактивна</Chip> : null}
        </span>
      ) : null}
    </>
  )
}

function IoList({
  title,
  items,
  side,
  context,
}: {
  title: string
  items: readonly ModelIoItem[]
  /** предлог перед другой стороной и подпись, когда она не указана */
  side: { prefix: string; none: string }
  context: FlowContext
}) {
  const { index } = context
  return (
    <section aria-label={title} className={styles.section}>
      <span className="label" tabIndex={-1} data-section-title="">
        {title} · {items.length}
      </span>
      {items.length === 0 ? (
        <p className={styles.empty}>Нет</p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => {
            const { counterpart } = item
            const sideText =
              counterpart.kind === 'process'
                ? `${side.prefix} ${titleOf(index, counterpart.number)}`
                : counterpart.kind === 'external'
                  ? `${side.prefix} ${counterpart.text} · внешняя сторона`
                  : side.none
            return (
              <li key={item.flowId} className={styles.io}>
                {item.name.trim() ? (
                  <>
                    <FlowName name={item.name} />
                    <span className={styles.ioSide}>{sideText}</span>
                  </>
                ) : (
                  // связь без названия (ADR-31): главная строка — другая сторона, как в карточке
                  <span className={styles.ioName}>
                    {counterpart.kind === 'process'
                      ? sideTitleOf(index, counterpart.number)
                      : counterpart.kind === 'external'
                        ? `${counterpart.text} · внешняя сторона`
                        : side.none}
                  </span>
                )}
                <FlowMarks item={item} context={context} />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/**
 * Раздел «Выходы» панели узла (спринт 43, ADR-33): выход и его получатели («кому: …») или метка
 * «Не используется»; у admin и пользователя — «Передать…» (окно выхода `OutputForm`), гость — только
 * чтение.
 */
function OutputList({
  node,
  context,
  onTransfer,
}: {
  node: ModelNode
  context: FlowContext
  onTransfer?: (outputId: number) => void
}) {
  const { index } = context
  const rows = outputRows(node)
  const recipient = (item: ModelIoItem) => {
    const { counterpart } = item
    return counterpart.kind === 'process'
      ? `кому: ${titleOf(index, counterpart.number)}`
      : counterpart.kind === 'external'
        ? `кому: ${counterpart.text} · внешняя сторона`
        : 'получатель не указан'
  }
  return (
    <section aria-label="Выходы" className={styles.section}>
      <span className="label" tabIndex={-1} data-section-title="">
        Выходы · {rows.length}
      </span>
      {rows.length === 0 ? (
        <p className={styles.empty}>Нет</p>
      ) : (
        <ul className={styles.list}>
          {rows.map(({ key, name, output, transfers }) => (
            <li key={key} className={styles.io} data-output={output?.id}>
              <span className={styles.pointTitle}>
                <FlowName name={name} />
                {output && !output.used ? <Chip tone="undefined">Не используется</Chip> : null}
              </span>
              {transfers.map((item) => (
                <span key={item.flowId} className={styles.recipient}>
                  <span className={styles.ioSide}>{recipient(item)}</span>
                  <FlowMarks item={item} context={context} />
                </span>
              ))}
              {output && onTransfer ? (
                <span className={styles.rowActions}>
                  <Button
                    variant="text"
                    className={styles.pointButton}
                    aria-label={`Передать выход «${name}»`}
                    onClick={() => onTransfer(output.id)}
                  >
                    Передать…
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function NodePanel({
  node,
  linked = true,
  index,
  points,
  scenario,
  spans = null,
  trace,
  entry,
  focusSection = null,
  onOpenCard,
  onEditStages,
  onAddFlow,
  onTransfer,
  onTrace,
  flowNote,
  documents = [],
  onClose,
}: {
  node: ModelNode
  /** процесс на схеме; false — из списка «Не связаны» или в «Этапах и гейтах»: без трассировки */
  linked?: boolean
  index: ProcessIndex
  /** справочник точек и привязки — раздел «Контрольные точки» */
  points: PointLookup
  /** условия процесса и состояние при выборе (спринт 39); нет условий в справочнике — нет */
  scenario?: NodeScenario | null
  /** этапы процесса (спринт 58); null — этапы в контуре не заведены, разделов этапов и ролей нет */
  spans?: readonly Span[] | null
  entry?: PanelEntry
  /** действующая трассировка от этого узла */
  trace: TraceOptions | null
  /** «ещё N» схемы: фокус — на заголовок раздела; «не используется» — раздел «Выходы» */
  focusSection?: { number: string; section: IoSection } | null
  onOpenCard: () => void
  /** карточка процесса на вкладке «Этапы и роли»; нет — ссылки нет (гость) */
  onEditStages?: () => void
  /**
   * Добавить предшественника (`in`) или последователя (`out`) — окно набора связи `LinkForm`,
   * как в карточке (спринт 42, спринт 43); нет — кнопок нет (гость)
   */
  onAddFlow?: (direction: FlowDirection) => void
  /** «Передать…» выхода процесса (спринт 43): окно `OutputForm`; нет — кнопок нет (гость) */
  onTransfer?: (outputId: number) => void
  /** включить или изменить трассировку; null — убрать */
  onTrace: (options: TraceOptions | null) => void
  /** условие связи и её активность в сценарии (спринт 59) */
  flowNote?: FlowNote
  /** документы процесса для гейтов при выбранном сценарии (спринт 59) */
  documents?: readonly GateDocument[]
  onClose: () => void
}) {
  const { process } = node
  const context: FlowContext = { process, index, flowNote }
  // выбор до нажатия «Включить трассировку»; при действующей трассировке списки меняют её сразу
  const [draft, setDraft] = useState<TraceOptions>(trace ?? DEFAULT_TRACE)
  // `trace` приходит из адреса, а адрес обновляется с задержкой: списки показывают и дополняют
  // `draft`, иначе быстрая смена второго списка потеряла бы первый выбор. Адрес изменился
  // («Назад», ссылка) — `draft` берётся из него
  const [seen, setSeen] = useState(trace)
  if (trace?.direction !== seen?.direction || trace?.depth !== seen?.depth) {
    setSeen(trace)
    if (trace) setDraft(trace)
  }
  const body = useRef<HTMLDivElement>(null)
  // после фокуса заголовка панели (его ставит `Panel` при открытии); каждое нажатие «ещё N» —
  // новый `focusSection`, фокус переносится и на уже выбранный раздел
  useEffect(() => {
    if (!focusSection || focusSection.number !== node.number) return
    const title = focusSection.section === 'inputs' ? 'Входы' : 'Выходы'
    body.current
      ?.querySelector<HTMLElement>(`section[aria-label="${title}"] [data-section-title]`)
      ?.focus()
  }, [focusSection, node.number])
  const change = (next: TraceOptions) => {
    setDraft(next)
    if (trace) onTrace(next)
  }
  return (
    <Panel
      label={`Процесс ${process.number}`}
      caption={displayCode(process)}
      title={process.name}
      entry={entry}
      onClose={onClose}
    >
      <div className={styles.section}>
        <span className="label">Владелец</span>
        <div className={styles.owner}>
          <ProcessRoleValue process={process} role="owner" vacancyChipOnly />
        </div>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onOpenCard}>
          Открыть карточку
        </Button>
        {onAddFlow ? (
          <>
            <Button variant="secondary" onClick={() => onAddFlow('in')}>
              + Предшественник
            </Button>
            <Button variant="secondary" onClick={() => onAddFlow('out')}>
              + Последователь
            </Button>
          </>
        ) : null}
      </div>
      {spans ? (
        <>
          <NodeStages spans={spans} onEdit={onEditStages} />
          <NodeRoles process={process} />
        </>
      ) : null}
      {linked ? (
        <div className={styles.trace} role="group" aria-label="Трассировка">
          <Select
            label="Трассировка"
            options={DIRECTIONS}
            value={draft.direction}
            onChange={(event) =>
              change({ ...draft, direction: event.target.value as TraceDirection })
            }
          />
          <Select
            label="Глубина"
            options={DEPTHS}
            value={draft.depth}
            onChange={(event) => change({ ...draft, depth: event.target.value as TraceDepth })}
          />
          {trace ? (
            <Button variant="secondary" onClick={() => onTrace(null)}>
              Убрать трассировку
            </Button>
          ) : (
            <Button onClick={() => onTrace(draft)}>Включить трассировку</Button>
          )}
        </div>
      ) : null}
      <div ref={body} style={{ display: 'contents' }}>
        <IoList
          title="Входы"
          items={node.inputs}
          side={{ prefix: 'от:', none: 'источник не указан' }}
          context={context}
        />
        <OutputList node={node} context={context} onTransfer={onTransfer} />
      </div>
      {documents.length > 0 ? (
        <section aria-label="Артефакты к гейтам" className={styles.section}>
          <span className="label">Артефакты к гейтам · {documents.length}</span>
          <ul className={styles.list}>
            {documents.map(({ gate, item, needed }) => (
              <li key={item.artifact.id} className={cx(styles.io, !needed && styles.gateSkipped)}>
                <span className={styles.ioName}>{item.artifact.name}</span>
                <span className={styles.ioSide}>
                  для гейта {gate.code} · {gate.name}
                </span>
                {item.when ? <span className={styles.gateWhen}>если {item.when}</span> : null}
                {needed ? null : (
                  <span className={styles.ioSide}>Не требуется в этом сценарии</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <NodePoints node={node} lookup={points} />
      {scenario ? <NodeConditions scenario={scenario} /> : null}
    </Panel>
  )
}

// ---------- стрелка ----------

/** Связь стрелки: обе стороны — процессы перечня. */
export type EdgeFlow = Flow & { source_number: string; target_number: string }

export function EdgePanel({
  edge,
  flows,
  index,
  conditionsOf,
  inactive,
  entry,
  onSelect,
  onClose,
}: {
  edge: ModelEdge
  entry?: PanelEntry
  /** связи стрелки в порядке схемы; обе стороны каждой — процессы */
  flows: readonly EdgeFlow[]
  index: ProcessIndex
  /** условия связи словами (спринт 39); нет — null */
  conditionsOf?: (flow: EdgeFlow) => string | null
  /** связи, неактивные при выбранных условиях */
  inactive?: ReadonlySet<number>
  /** выбрать процесс-получатель связи */
  onSelect: (number: string) => void
  onClose: () => void
}) {
  const ends = `${codeOf(index, edge.source)} → ${codeOf(index, edge.target)}`
  return (
    <Panel
      label={`Связи ${ends}`}
      caption="Связи стрелки"
      title={ends}
      entry={entry}
      onClose={onClose}
    >
      <section aria-label="Переданные выходы" className={styles.section}>
        <span className="label">Переданные выходы · {flows.length}</span>
        <ul className={styles.list}>
          {flows.map((flow) => {
            const conditions = conditionsOf?.(flow) ?? null
            const off = inactive?.has(flow.id) ?? false
            return (
              <li key={flow.id}>
                <button
                  type="button"
                  className={styles.rowButton}
                  onClick={() => onSelect(flow.target_number)}
                >
                  <FlowName name={flow.name} />
                  <span className={styles.ioSide}>
                    {codeOf(index, flow.source_number)} → {codeOf(index, flow.target_number)}
                  </span>
                  {conditions ? <span className={styles.ioSide}>Условия: {conditions}</span> : null}
                  {flow.is_trigger || off ? (
                    <span className={styles.marks}>
                      {flow.is_trigger ? <Chip tone="from_fact">запускает</Chip> : null}
                      {off ? <Chip>неактивна</Chip> : null}
                    </span>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      </section>
    </Panel>
  )
}

// ---------- владелец ----------

const SCOPES = (['result', 'all'] satisfies OwnerScope[]).map((id) => ({
  id,
  label: OWNER_SCOPE_LABELS[id],
}))

function OwnerRow({
  item,
  onSelect,
}: {
  item: OwnerProcessItem
  onSelect: (number: string) => void
}) {
  const body = (
    <>
      <span className={styles.rowCode}>{displayCode(item)}</span>
      <span className={styles.rowText}>
        {item.name === null ? (
          <span className={styles.empty}>нет в перечне процессов</span>
        ) : (
          <span className={styles.ioName}>{item.name}</span>
        )}
        <span className={styles.ioSide}>{item.caption}</span>
      </span>
    </>
  )
  return (
    <li>
      {item.name === null ? (
        <div className={styles.ownerRow}>{body}</div>
      ) : (
        <button
          type="button"
          className={`${styles.rowButton} ${styles.ownerRow}`}
          onClick={() => onSelect(item.number)}
        >
          {body}
        </button>
      )}
    </li>
  )
}

export function OwnerPanel({
  label,
  position,
  groups,
  error,
  scope,
  entry,
  onScope,
  onSelect,
  onClose,
}: {
  /** название должности или текст поля «Владелец» */
  label: string
  /** владелец — должность (иначе записан текстом) */
  position: boolean
  /** null — процессы должности загружаются или не загрузились */
  groups: OwnerProcesses | null
  error: unknown
  scope: OwnerScope
  entry?: PanelEntry
  onScope: (scope: OwnerScope) => void
  /** выбрать узел процесса на схеме */
  onSelect: (number: string) => void
  onClose: () => void
}) {
  return (
    <Panel
      label="Процессы владельца"
      caption={position ? 'Владелец — должность' : 'Владелец указан текстом'}
      title={label}
      entry={entry}
      onClose={onClose}
    >
      <div className={styles.section}>
        <span className="label">Подсвечивать</span>
        <Tabs
          label="Какие процессы владельца подсвечивать"
          items={
            groups && ownerScopeForced(groups)
              ? SCOPES.map((item) => ({ ...item, disabled: item.id === 'result' }))
              : SCOPES
          }
          value={scope}
          onChange={(id) => onScope(id as OwnerScope)}
        />
      </div>
      {groups ? (
        // прочие блоки пустыми не показываются; у владельца-текста участия не бывает
        OWNER_GROUPS.filter(
          ({ key }) =>
            key === 'result' || (position && key === 'participant') || groups[key].length > 0,
        ).map(({ key, title }) => (
          <section key={key} aria-label={title} className={styles.section}>
            <span className="label">
              {title} · {groups[key].length}
            </span>
            {groups[key].length === 0 ? (
              <p className={styles.empty}>Нет</p>
            ) : (
              <ul className={styles.list}>
                {groups[key].map((item) => (
                  <OwnerRow key={item.number} item={item} onSelect={onSelect} />
                ))}
              </ul>
            )}
          </section>
        ))
      ) : error ? (
        <p role="alert" className={styles.panelError}>
          {errorText(error)}
        </p>
      ) : (
        <p role="status" className={styles.empty}>
          Загрузка…
        </p>
      )}
    </Panel>
  )
}

// ---------- контрольные точки ----------

function PointProcessRow({
  link,
  index,
  onSelect,
}: {
  link: ProcessPoint
  index: ProcessIndex
  onSelect: (number: string) => void
}) {
  if (link.process_missing)
    return (
      <li>
        <div className={styles.ownerRow}>
          <span className={styles.rowCode}>{link.process_number}</span>
          <span className={styles.empty}>Процесс {link.process_number} удалён</span>
        </div>
      </li>
    )
  const process = index.get(link.process_number)
  // процесс есть в перечне, но индекс страницы его ещё не знает — номер без перехода
  if (!process)
    return (
      <li>
        <div className={styles.ownerRow}>
          <span className={styles.rowCode}>{link.process_number}</span>
          <span className={styles.rowText}>
            <span className={styles.ioSide}>{responsibleText(link)}</span>
            {link.note ? <span className={styles.ioSide}>{link.note}</span> : null}
          </span>
        </div>
      </li>
    )
  return (
    <li>
      <button
        type="button"
        className={`${styles.rowButton} ${styles.ownerRow}`}
        onClick={() => onSelect(link.process_number)}
      >
        <span className={styles.rowCode}>{displayCode(process)}</span>
        <span className={styles.rowText}>
          <span className={styles.ioName}>{process.name}</span>
          <span className={styles.ioSide}>{responsibleText(link)}</span>
          <span className={styles.ioSide}>
            Владелец процесса: {process.owner?.trim() || 'не указан'}
          </span>
          {link.note ? <span className={styles.ioSide}>{link.note}</span> : null}
        </span>
      </button>
    </li>
  )
}

/**
 * Панель «Контрольные точки» (спринт 38, ADR-28): точка → процессы → ответственный и владелец
 * процесса. Нажатие на процесс выбирает его узел на схеме; «Подсветить» — подсветка по точке
 * (в адрес идёт только id точки). Процесс удалён («разрыв») — строка без нажатия.
 */
export function PointsPanel({
  points,
  links,
  index,
  active,
  entry,
  onHighlight,
  onSelect,
  onDictionary,
  onClose,
}: {
  /** справочник в порядке `sort` */
  points: readonly ControlPoint[]
  /** привязки контура в порядке API */
  links: readonly ProcessPoint[]
  index: ProcessIndex
  /** id точки действующей подсветки */
  active: number | null
  entry?: PanelEntry
  /** подсветить по точке; null — снять подсветку */
  onHighlight: (id: number | null) => void
  onSelect: (number: string) => void
  onDictionary: () => void
  onClose: () => void
}) {
  return (
    <Panel
      label="Контрольные точки"
      caption="Процессная модель"
      title="Контрольные точки"
      entry={entry}
      onClose={onClose}
    >
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onDictionary}>
          Справочник точек
        </Button>
      </div>
      {points.length === 0 ? (
        <p className={styles.empty}>Точек пока нет — добавьте их в справочнике.</p>
      ) : (
        points.map((point) => {
          const own = links.filter((l) => l.control_point_id === point.id)
          const lit = active === point.id
          return (
            <section key={point.id} aria-label={point.name} className={styles.section}>
              <div className={styles.pointHead}>
                <span className={styles.pointTitle}>
                  <PointMarkerIcon kind={point.kind} />
                  <span className={styles.ioName}>{point.name}</span>
                  <span className={styles.ioSide}>{KIND_LABELS[point.kind]}</span>
                </span>
                {own.some((l) => !l.process_missing) ? (
                  <Button
                    variant="text"
                    className={styles.pointButton}
                    aria-pressed={lit}
                    onClick={() => onHighlight(lit ? null : point.id)}
                  >
                    {lit ? 'Снять подсветку' : 'Подсветить'}
                  </Button>
                ) : null}
              </div>
              {own.length === 0 ? (
                <p className={styles.empty}>Не привязана к процессам</p>
              ) : (
                <ul className={styles.list} aria-label={`Процессы точки ${point.name}`}>
                  {own.map((link) => (
                    <PointProcessRow key={link.id} link={link} index={index} onSelect={onSelect} />
                  ))}
                </ul>
              )}
            </section>
          )
        })
      )}
    </Panel>
  )
}
