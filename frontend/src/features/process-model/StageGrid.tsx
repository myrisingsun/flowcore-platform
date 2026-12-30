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
  type RefObject,
} from 'react'
import { Link } from 'react-router-dom'
import type { Flow, Gate, Stage } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { Card } from '../../components'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { Popover } from '../../components/Popover'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useContourPath } from '../contour/useContour'
import { displayCode } from '../processes/model'
import { useCanEdit } from '../useCanEdit'
import type { ConditionLookup } from './conditions'
import { GateItems } from './GatePanel'
import { gateDocuments, type GateDocument, type GateState } from './gates'
import type { ModelEdge } from './graph'
import { gridLinks, routeCards, structureLinks, type GridLink } from './gridLinks'
import { MOVE_KEYS, nextStop, type Stop } from './gridKeys'
import { GridLines, MANY_LINES, type LineState } from './GridLines'
import { routeLinks, type RouteGeometry } from './gridRoutes'
import {
  layoutGrid,
  NO_OWNER,
  ownerRowText,
  type OwnerRow,
  type StageCard,
  type StageColumn,
  type StageGridModel,
} from './gridLayout'
import styles from './StageGrid.module.css'
import { INACTIVE_DASH } from './scenario'
import { cleanText } from './highlight'
import { spanNote, spanText } from './stages'
import { MODEL_ROLES, type ModelRole, type StructureLevel } from './structure'
import { stageCaption, structureRowText, type StructureRow } from './structureGrid'
import { RoleMark, StructureLabel, type StructureActions } from './StructureLabel'
import { SkipBack, SkipOver } from './SkipLinks'
import { Tip } from './Tip'
import { useBoardPlace } from './useBoardPlace'

/**
 * Вид «Этапы и гейты» (спринт 58, ADR-47): столбцы — этапы, на границе этапа — гейт, строки —
 * владельцы, карточка стоит на своих этапах, связи — линиями под карточками (спринт 59; на телефоне
 * линий нет). На телефоне — список по этапам с теми же карточками.
 * Подписи владельцев и свободные тексты могут содержать ФИО (ADR-12): только на экране.
 */

export interface StageGridProps {
  model: StageGridModel
  /** разрез «По структуре» (спринт 60, ADR-48); null — строки-владельцы */
  structure?: StructureActions | null
  /** боковая панель открыта */
  panel?: boolean
  phone: boolean
  /** режим «Во весь экран»: сетка — во всю высоту слоя */
  full: boolean
  /** условия связей словами */
  lookup: ConditionLookup
  /** стрелки показанного графа и их связи */
  edges: readonly ModelEdge[]
  flows: readonly Flow[]
  /** стрелки, которые не действуют в сценарии; null — сценарий не выбран */
  inactiveEdges: ReadonlySet<string> | null
  /** стрелки подсветки; null — подсветки нет */
  litEdges: ReadonlySet<string> | null
  /** артефакты гейтов при выбранном сценарии, по id гейта */
  gates: ReadonlyMap<number, GateState>
  /** id выбранного гейта */
  gate: number | null
  onGate: (id: number, keyboard: boolean) => void
  /** процесс-источник в окне этапа */
  onSource: (number: string) => void
  /** строка пояснения: что выбрано и что с ним связано; null — ничего не выбрано */
  note: string | null
  /** снять выбор; фокус возвращается на выбранную карточку или гейт */
  onClear: () => void
  /** перейти к панели, которая стоит под сеткой */
  onPanel: () => void
  /** найденное поиском; null — поиск пуст */
  matched: ReadonlySet<string> | null
  /** подсвеченное; null — подсветки нет */
  lit: ReadonlySet<string> | null
  /** выбранный процесс с соседями или источники выбранного гейта; null — ничего не выбрано */
  focus: ReadonlySet<string> | null
  /** не действуют в выбранном сценарии */
  inactive: ReadonlySet<string>
  /** номер выбранного процесса */
  selected: string | null
  onSelect: (number: string, keyboard: boolean, opener: HTMLElement) => void
}

/** Ромб гейта: на границе этапа и у карточек, которые дают гейту артефакт. */
export function GateMark({ size = 8 }: { size?: number }) {
  return (
    <svg className={styles.mark} width={size} height={size} viewBox="0 0 8 8" aria-hidden="true">
      <path d="M4 0 8 4 4 8 0 4Z" fill="currentColor" />
    </svg>
  )
}

type CardState = Pick<
  StageGridProps,
  'matched' | 'lit' | 'focus' | 'inactive' | 'selected' | 'onSelect'
>
type GateProps = Pick<StageGridProps, 'gates' | 'gate' | 'onGate' | 'onSource'>
type LinkProps = Pick<StageGridProps, 'lookup' | 'edges' | 'flows' | 'inactiveEdges' | 'litEdges'>

/**
 * Вид карточки. Найденное поиском не приглушается никогда; выбор важнее подсветки; то, что процесс не действует в сценарии,
 * говорит метка — и у найденного, и у приглушённого.
 */
const cardState = (
  number: string,
  { matched, lit, focus, inactive, selected }: Omit<CardState, 'onSelect'>,
) => ({
  dim: matched?.has(number)
    ? false
    : focus
      ? !focus.has(number) || inactive.has(number)
      : matched !== null || (lit !== null && !lit.has(number)) || inactive.has(number),
  off: inactive.has(number),
  chosen: selected === number,
})

type GridRow = OwnerRow | StructureRow
const isNode = (row: GridRow): row is StructureRow => 'depth' in row

/** Владелец карточки: в разрезе по структуре строка — не владелец процесса. */
const ownerOfCard = (row: GridRow, process: ProcessNode) =>
  isNode(row) ? cleanText(process.owner) || NO_OWNER : ownerRowText(row)

/** Отступ дерева. */
const depthStyle = (depth: number) => ({ '--depth': depth }) as CSSProperties

const rowLabel = (row: GridRow) =>
  isNode(row)
    ? [structureRowText(row), row.caption].filter(Boolean).join('; ')
    : ownerFact(ownerRowText(row))

const ownerFact = (owner: string) => (owner === NO_OWNER ? owner : `Владелец: ${owner}`)

const documentsText = (items: readonly GateDocument[]) =>
  `${items.length > 1 ? 'документы' : 'документ'}: ${items.map((d) => d.item.artifact.name).join(', ')}`

/**
 * Что карточка даёт гейтам при выбранном сценарии: коды — на карточке, строки — в подсказке. Текстом:
 * `memo` карточки сравнивает значения.
 */
function cardGates({ process, gates }: StageCard, states: StageGridProps['gates']) {
  const documents = gateDocuments(process.number, gates, states)
  const codes: string[] = []
  const facts: string[] = []
  for (const gate of gates) {
    const own = documents.filter((d) => d.gate === gate)
    const needed = own.filter((d) => d.needed)
    const skipped = own.filter((d) => !d.needed)
    if (needed.length > 0) {
      codes.push(gate.code)
      facts.push(`Для гейта ${gate.code} даёт ${documentsText(needed)}`)
    }
    if (skipped.length > 0)
      facts.push(
        `Гейту ${gate.code} в этом сценарии не ${skipped.length > 1 ? 'требуются' : 'требуется'}: ${skipped.map((d) => d.item.artifact.name).join(', ')}`,
      )
  }
  return { gives: codes.join(', '), giveFacts: facts.join('\n') }
}

/** `.owner` в стилях — столбец владельцев */
const ROLE_CLASS: Record<ModelRole, string> = {
  owner: styles.roleOwner,
  executor: styles.executor,
  participant: styles.participant,
  informed: styles.informed,
}

/**
 * Кнопка процесса: карточка сетки, списка телефона или «Без этапа» (`card` нет). `memo`: ввод в
 * поиск и выбор перерисовывают только карточки, у которых изменился вид.
 */
const ProcessButton = memo(function ProcessButton({
  process,
  card,
  owner,
  gives = '',
  giveFacts = '',
  list = false,
  line,
  dim,
  off,
  chosen,
  onSelect,
}: ReturnType<typeof cardState> & {
  onSelect: StageGridProps['onSelect']
  process: ProcessNode
  card?: StageCard
  /** владелец словами */
  owner: string
  /** коды гейтов, которым процесс даёт документы, и строки подсказки о них */
  gives?: string
  giveFacts?: string
  /** строка списка: владелец и этапы — в самой карточке */
  list?: boolean
  /** линия строки сетки, от 0 */
  line?: number
}) {
  const { number, name } = process
  const code = displayCode(process)
  const repeat = card && card.span.total > 1 ? `${card.span.index} из ${card.span.total}` : null
  const mark = off ? 'off' : card?.conditions ? 'condition' : null
  // карточка в один столбец: все отметки словами не помещаются. «Не действует» и без метки видно:
  // код и название зачёркнуты, причина — в подсказке и доступном имени
  const narrow = !list && card !== undefined && card.from === card.to
  const tight = narrow && Boolean(repeat || gives || card.role)
  // метка роли и повтор занимают строку целиком; «Инф.» — ещё и место кода гейта рядом с «усл.»
  const full = narrow && Boolean(card.role && repeat)
  const showGives =
    gives && !full && !(narrow && mark === 'condition' && (repeat || card.role === 'informed'))
  const givesText = narrow && (repeat || mark || card?.role === 'informed') ? gives : `для ${gives}`
  const listNote = list
    ? `${card && card.from !== card.to ? `${spanNote({ ...card.span, total: 1 })} · ` : ''}${owner}`
    : null
  /** «усл.» — значок: рисует стиль, условие целиком — в имени */
  const short = narrow && Boolean(repeat || card.role)
  // имя начинается с того, что на карточке видно, — в том же порядке (WCAG 2.5.3)
  const badges = [
    repeat ? `· ${repeat}` : null,
    mark === 'off' && !tight ? 'не действует' : null,
    mark === 'condition' && !full && !short ? 'условие' : null,
    showGives ? givesText : null,
  ].filter((badge) => badge !== null)
  const label = [code, ...badges, name].join(' ')
  const facts = [
    card
      ? `${card.from === card.to ? 'Этап' : 'Этапы'}: ${spanText(card.span)}`
      : 'Этапы не указаны',
    card?.roleFact ?? null,
    list ? null : ownerFact(owner),
    ...giveFacts.split('\n').filter(Boolean),
    card?.conditions ? `Действует при условии — ${card.conditions}` : null,
    off ? 'Не действует в выбранном сценарии' : null,
  ].filter((fact) => fact !== null)
  return (
    <button
      type="button"
      className={cx(
        styles.card,
        list && styles.listCard,
        card?.role && ROLE_CLASS[card.role],
        card?.below && styles.below,
        off && styles.struck,
        dim && styles.dim,
        chosen && styles.selected,
      )}
      style={
        card && line !== undefined
          ? ({
              gridColumn: `${card.from + 1} / ${card.to + 2}`,
              gridRow: line + 1,
              '--span': card.to - card.from + 1,
            } as CSSProperties)
          : undefined
      }
      data-process={number}
      data-role={card?.role ?? undefined}
      data-executes={card?.executes || undefined}
      data-card={card ? `${number}:${card.span.index}` : undefined}
      data-at={card && line !== undefined ? `${line}:${card.from}:${card.to}` : undefined}
      aria-label={[label, listNote, ...facts].filter(Boolean).join('; ')}
      aria-current={chosen ? 'true' : undefined}
      onClick={(event) => onSelect(number, event.detail === 0, event.currentTarget)}
    >
      <span className={styles.cardText}>
        <span className={cx(styles.cardHead, tight && styles.tight)}>
          {card?.role ? <RoleMark role={card.role} /> : null}
          <span className={styles.code}>
            <span className={styles.codeText}>{code}</span>
            {repeat ? ` · ${repeat}` : null}
          </span>{' '}
          {mark === 'off' && !tight ? <span className={styles.off}>не действует</span> : null}{' '}
          {mark === 'condition' && !full ? (
            short ? (
              <span
                className={cx(styles.condition, styles.glyph)}
                aria-hidden="true"
                data-glyph="усл."
              />
            ) : (
              <span className={styles.condition}>условие</span>
            )
          ) : null}{' '}
          {/* повтор и метка в одном столбце: код гейта — в подсказке */}
          {showGives ? (
            <span className={styles.gives}>
              <GateMark />
              <span className={styles.givesCode}>{givesText}</span>
            </span>
          ) : null}
        </span>{' '}
        <span className={styles.name}>{name}</span>{' '}
        {listNote ? <span className={styles.listNote}>{listNote}</span> : null}
      </span>
      <Tip
        text={[
          `${code} ${name}`,
          repeat ? `Повтор ${repeat}` : null,
          ...facts,
          list ? ownerFact(owner) : null,
        ]
          .filter(Boolean)
          .join('\n')}
      />
    </button>
  )
})

/** Гейт — кнопка: паспорт справа, процессы-источники яркие. Число — обязательных артефактов. */
function GateBox({
  gate,
  state,
  chosen,
  onGate,
}: {
  gate: Gate
  state: GateState
  chosen: boolean
  onGate: StageGridProps['onGate']
}) {
  const artifacts = `артефактов: ${state.required.length}`
  const skipped =
    state.skipped.length > 0 ? `не требуются в сценарии: ${state.skipped.length}` : null
  return (
    <button
      type="button"
      className={cx(styles.gate, chosen && styles.gateChosen)}
      data-gate={gate.id}
      aria-pressed={chosen}
      aria-label={[`Гейт ${gate.code} · ${artifacts}`, gate.name, skipped]
        .filter(Boolean)
        .join('; ')}
      onClick={(event) => onGate(gate.id, event.detail === 0)}
    >
      <span className={styles.gateHead}>
        <b>{gate.code}</b> · {artifacts}
      </span>{' '}
      <span className={styles.gateName}>{gate.name}</span>
      <Tip
        text={[`${gate.code} · ${gate.name}`, `обязательных ${artifacts}`, skipped]
          .filter(Boolean)
          .join('\n')}
      />
    </button>
  )
}

/** Этап кнопкой: в окне — полное название, описание, гейт, кто решает и какие документы нужны. */
function StageInfo({
  stage,
  gate,
  state,
  onSource,
}: {
  stage: Stage
  gate: Gate | null
  state: GateState | undefined
  onSource: StageGridProps['onSource']
}) {
  return (
    <div className={styles.info}>
      <Popover
        className={styles.infoButton}
        align="start"
        label={
          <span
            className={styles.stage}
            title={[stage.name, stage.description].filter(Boolean).join('\n')}
          >
            <span className={styles.stageName}>
              {stage.number} · {stage.name}
            </span>
          </span>
        }
        title={`Этап ${stage.number} · ${stage.name}`}
        closeLabel="Закрыть"
      >
        {(close) => (
          <div className={styles.infoBody}>
            {stage.description ? <p>{stage.description}</p> : null}
            <span className="label">Гейт в конце этапа</span>
            {gate && state ? (
              <>
                <b>
                  {gate.code} · {gate.name}
                </b>
                {gate.decided_by ? <p>Решает: {gate.decided_by}</p> : null}
                <GateItems
                  gate={gate}
                  state={state}
                  onSource={(number) => {
                    close()
                    onSource(number)
                  }}
                />
              </>
            ) : (
              <p>Гейта нет</p>
            )}
          </div>
        )}
      </Popover>
    </div>
  )
}

const columnsStyle = (count: number) => ({ '--columns': count }) as CSSProperties

/** Столько текста карточки по ширине достаточно, чтобы прочитать код и название. */
const READABLE = 120

/** Видимая часть кода и названия: без шапки, столбца владельцев и того, что за краем. */
function visibleText(board: HTMLElement, card: HTMLElement) {
  const area = board.getBoundingClientRect()
  const text = card.firstElementChild!.getBoundingClientRect()
  const left = area.left + (board.querySelector('[data-corner]')?.clientWidth ?? 0)
  const top = area.top + (board.querySelector('[data-grid-head]')?.clientHeight ?? 0)
  const bottom = Math.min(area.top + board.clientHeight, window.innerHeight)
  return {
    text,
    width: Math.min(text.right, area.left + board.clientWidth) - Math.max(text.left, left),
    height: Math.min(text.bottom, bottom) - Math.max(text.top, top),
  }
}

/** Код и название карточки можно прочитать. */
function readable(board: HTMLElement, card: HTMLElement): boolean {
  const { text, width, height } = visibleText(board, card)
  return height >= text.height && width >= Math.min(text.width, READABLE)
}

/** Карточка целиком видна по высоте: шире сетки она бывает, выше — нет. */
function tall(board: HTMLElement, card: HTMLElement): boolean {
  const [b, area] = [card.getBoundingClientRect(), board.getBoundingClientRect()]
  const top = area.top + (board.querySelector('[data-grid-head]')?.clientHeight ?? 0)
  return b.top >= top && b.bottom <= area.top + board.clientHeight
}

/** Обе карточки помещаются в сетку по высоте с полями прокрутки. */
function fitTogether(board: HTMLElement, a: HTMLElement, b: HTMLElement): boolean {
  const [x, y] = [a.getBoundingClientRect(), b.getBoundingClientRect()]
  const head = board.querySelector('[data-grid-head]')?.clientHeight ?? 0
  return Math.max(x.bottom, y.bottom) - Math.min(x.top, y.top) <= board.clientHeight - head - 40
}

/** Показать карточку целиком; поля сетки (`scroll-padding`) — шапка и столбец владельцев. */
const reveal = (card: HTMLElement) => card.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })

/**
 * Фокус с клавиатуры: карточка — целиком на виду, этап в закреплённой шапке — не под углом. Браузер
 * сам не сдвигает сетку, если элемент виден хотя бы краем. Нажатие мышью сетку не двигает.
 */
function showFocused(event: FocusEvent<HTMLElement>) {
  const el = event.target
  if (!el.matches(':focus-visible')) return
  if (el.matches('[data-card]')) return reveal(el)
  if (el.matches('[data-node], [data-position]')) return showLabel(event.currentTarget, el)
  const column = el.closest<HTMLElement>('[data-stage]')
  if (column) showColumn(event.currentTarget, column)
}

/**
 * Сдвинуть сетку вбок, чтобы столбец этапа был виден целиком — не под столбцом владельцев и не под
 * затуханием края (его ширина — поле прокрутки справа).
 */
function showColumn(root: HTMLElement, el: HTMLElement) {
  const column = el.getBoundingClientRect()
  const from = root.getBoundingClientRect().left
  const left = from + (root.querySelector('[data-corner]')?.clientWidth ?? 0)
  if (column.left < left) root.scrollLeft -= left - column.left
  else {
    const fade = parseFloat(getComputedStyle(root).scrollPaddingRight) || 0
    root.scrollLeft += Math.max(0, column.right + fade - from - root.clientWidth)
  }
}

/** Подпись строки — под шапкой; вбок сетка не сдвигается: столбец подписей закреплён. */
function showLabel(root: HTMLElement, label: HTMLElement) {
  const [b, area] = [label.getBoundingClientRect(), root.getBoundingClientRect()]
  const top = root.querySelector('[data-corner]')!.getBoundingClientRect().bottom
  const bottom = Math.min(area.top + root.clientHeight, window.innerHeight)
  if (b.top >= top && b.bottom <= bottom) return
  root.scrollTop += label.parentElement!.getBoundingClientRect().top - top
}

/**
 * Стрелки, Home и End — по сетке (спринт 62): шапка этапов, гейты, затем строки. Tab по-прежнему
 * проходит всё подряд.
 */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const root = event.currentTarget
  const target = event.target as HTMLElement
  // окно этапа — в портале: его клавиши приходят сюда же
  if (!root.contains(target) || !MOVE_KEYS.has(event.key)) return
  if (event.altKey || event.shiftKey || event.metaKey) return
  const found: { el: HTMLElement; at: Stop }[] = []
  const add = (el: HTMLElement | null, row: number, line: number, from: number, to = from) => {
    if (el) found.push({ el, at: { row, line, from, to } })
  }
  const columns = [...root.querySelectorAll<HTMLElement>('[data-stage]')]
  columns.forEach((c, i) => add(c.querySelector('button:not([data-gate])'), 0, 0, i))
  columns.forEach((c, i) => add(c.querySelector('[data-gate]'), 1, 1, i))
  let first = 2
  root.querySelectorAll('[data-owner-row]').forEach((row, r) => {
    let lines = 1
    add(row.querySelector('[data-node], [data-position]'), r + 2, first, -1)
    const cards = [...row.querySelectorAll<HTMLElement>('[data-at]')].map((el) => {
      const [line, from, to] = el.dataset.at!.split(':').map(Number)
      lines = Math.max(lines, line + 1)
      return { el, line, from, to }
    })
    // слева направо в каждой линии: карточки строки разложены по этапам, а не по линиям
    cards.sort((a, b) => a.line - b.line || a.from - b.from)
    for (const c of cards) add(c.el, r + 2, first + c.line, c.from, c.to)
    first += lines
  })
  const at = found.findIndex(({ el }) => el === target)
  if (at < 0) return
  // и на краю: прокрутка увела бы карточку в фокусе под шапку
  event.preventDefault()
  const next = nextStop(
    found.map((f) => f.at),
    at,
    event.key,
    { ctrl: event.ctrlKey, drift: true },
  )
  if (next !== null) found[next].el.focus()
}

/** Затухание у края, за которым сетка продолжается (как у `Tabs`). */
export function Edges({
  board,
  bottom = true,
}: {
  board: RefObject<HTMLElement>
  /** и у нижнего края: у матрицы RACI там закреплены итоги */
  bottom?: boolean
}) {
  const [more, setMore] = useState({ right: false, bottom: false })
  /** полосы прокрутки, если они занимают место */
  const [bars, setBars] = useState({ right: 0, bottom: 0 })
  useEffect(() => {
    const el = board.current
    if (!el) return
    const update = () => {
      const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 1
      const bottom = el.scrollTop < el.scrollHeight - el.clientHeight - 1
      setMore((m) => (m.right === right && m.bottom === bottom ? m : { right, bottom }))
      const w = el.offsetWidth - el.clientWidth
      const h = el.offsetHeight - el.clientHeight
      setBars((b) => (b.right === w && b.bottom === h ? b : { right: w, bottom: h }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    observer?.observe(el)
    if (el.firstElementChild) observer?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [board])
  return (
    <>
      {more.right ? <span className={styles.moreRight} data-more="right" style={bars} /> : null}
      {bottom && more.bottom ? (
        <span className={styles.moreBottom} data-more="bottom" style={bars} />
      ) : null}
    </>
  )
}

/** Места карточек и границ этапов внутри сетки: на вход прокладки линий. */
function measure(body: HTMLElement, rows: ReturnType<typeof routeCards>): RouteGeometry {
  const origin = body.getBoundingClientRect()
  const columns = [...body.querySelectorAll('[data-column-line]')].map((el) =>
    el.getBoundingClientRect(),
  )
  const cards = [...body.querySelectorAll('[data-card]')].map((el) => el.getBoundingClientRect())
  const bounds = [columns[0].left, ...columns.map((c) => c.right)].map((x) => x - origin.left)
  const lines: { top: number; bottom: number }[] = []
  // карточки в разметке — в порядке раскладки
  rows.forEach(({ line }, i) => {
    lines[line] = { top: cards[i].top - origin.top, bottom: cards[i].bottom - origin.top }
  })
  return {
    bounds,
    gutter: cards.length > 0 ? cards[0].left - origin.left - bounds[rows[0].from] : 0,
    lines,
    bottom: origin.height,
  }
}

const sameGeometry = (a: RouteGeometry | null, b: RouteGeometry) =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * Линии связей: прокладка — от раскладки, размеров и связей. Поиск, выбор и подсветка меняют только
 * вид линий.
 */
function useGridLines(
  body: RefObject<HTMLDivElement>,
  placed: ReturnType<typeof layoutGrid<StageCard>>,
  { edges, flows, lookup }: LinkProps,
  /** разрез «По структуре»: линии — только у выбранного процесса; null — разрез по владельцам */
  structure: { selected: string | null } | null,
) {
  const byStructure = structure !== null
  const focus = structure?.selected ?? null
  const cards = useMemo(() => routeCards(placed), [placed])
  const links = useMemo(
    () =>
      byStructure
        ? structureLinks(placed, edges, flows, lookup, focus)
        : gridLinks(placed, edges, flows, lookup),
    [placed, edges, flows, lookup, byStructure, focus],
  )
  const [geometry, setGeometry] = useState<{ cards: typeof cards; at: RouteGeometry } | null>(null)
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const update = () => {
      const at = measure(el, cards)
      setGeometry((g) => (g?.cards === cards && sameGeometry(g.at, at) ? g : { cards, at }))
    }
    update()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    observer?.observe(el)
    return () => observer?.disconnect()
  }, [body, cards])
  return useMemo(() => {
    // размеры прежней раскладки: новые измерит `useLayoutEffect` до показа
    if (geometry?.cards !== cards) return []
    const routes = new Map(routeLinks(cards, links, geometry.at).map((r) => [r.id, r]))
    return links.flatMap((link) => {
      const route = routes.get(link.id)
      return route ? [{ link, route }] : []
    })
  }, [geometry, cards, links])
}

function Board({
  columns,
  rows,
  structure,
  onSelect,
  lookup,
  edges,
  flows,
  inactiveEdges,
  litEdges,
  gates,
  gate,
  onGate,
  onSource,
  matched,
  lit,
  focus,
  inactive,
  selected,
  onPale,
}: CardState &
  GateProps &
  LinkProps & {
    columns: StageColumn[]
    rows: GridRow[]
    structure: StructureActions | null
    /** связей много, и все линии бледные: об этом говорит строка пояснения */
    onPale: (pale: boolean) => void
  }) {
  const frame = useRef<HTMLDivElement>(null)
  const board = useRef<HTMLDivElement>(null)
  /** нажатая карточка (у повторов процесса их несколько) и что в ней было видно до выбора */
  const pressed = useRef<{
    el: HTMLElement
    seen: ReturnType<typeof visibleText>
    keyboard: boolean
  } | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const placed = useMemo(() => layoutGrid(rows), [rows])
  const lines = useGridLines(
    body,
    placed,
    { lookup, edges, flows, inactiveEdges, litEdges },
    structure ? { selected } : null,
  )
  const searching = matched !== null
  const lineState = useCallback(
    (link: GridLink): LineState => {
      if (selected) return link.from === selected || link.to === selected ? 'bright' : 'faint'
      if (gate !== null || searching) return 'faint'
      return litEdges && !litEdges.has(link.edge) ? 'faint' : 'normal'
    },
    [selected, gate, searching, litEdges],
  )
  const calm = !selected && gate === null && !searching && !litEdges
  const pale = calm && lines.length > MANY_LINES
  useLayoutEffect(() => onPale(pale), [pale, onPale])
  const select = useCallback(
    (number: string, keyboard: boolean, el: HTMLElement) => {
      if (board.current) pressed.current = { el, seen: visibleText(board.current, el), keyboard }
      onSelect(number, keyboard, el)
    },
    [onSelect],
  )

  useBoardPlace(frame)

  /** карточки процесса в порядке строк сетки */
  const cardsOf = (number: string) =>
    [...(board.current?.querySelectorAll<HTMLElement>('[data-card]') ?? [])].filter(
      (el) => el.dataset.process === number,
    )
  // первый найденный — в порядке строк сетки
  const first = matched
    ? placed.flatMap((r) => r.cards).find((c) => matched.has(c.item.process.number))?.item
    : undefined
  const firstId = first?.id
  useEffect(() => {
    if (first) cardsOf(first.process.number).slice(0, 1).forEach(reveal)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstId])
  // Выбранный процесс: сетка сдвигается, только если его код и название не прочитать. Панель справа
  // к этому времени уже сузила сетку. Нажатая карточка видна не хуже прежнего — сетка на месте
  useEffect(() => {
    const root = board.current
    const press = pressed.current
    pressed.current = null
    if (!root) return
    if (!selected) {
      // панель закрыта, сетка стала шире: карточка, на которую вернулся фокус, — по-прежнему целиком
      const focused = root.querySelector<HTMLElement>('[data-card]:focus-visible')
      if (focused) reveal(focused)
      return
    }
    const own = cardsOf(selected)
    const executing = own.filter((el) => el.dataset.executes)
    const target = own.find((el) => el === press?.el)
    if (target && press) {
      const now = visibleText(root, target)
      const kept = now.width >= press.seen.width - 1 && now.height >= press.seen.height - 1
      if (!kept && !readable(root, target)) reveal(target)
      // с клавиатуры — и исполнителя, если обе карточки помещаются; мышью сетка не сдвигается
      if (press.keyboard && !target.dataset.executes) {
        const near = executing.find((el) => fitTogether(root, target, el))
        if (near && !executing.some((el) => tall(root, el))) {
          reveal(target)
          near.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
        }
      }
      return
    }
    // из адреса или из панели: по структуре линии идут к исполнителям — показать одного целиком
    const show = () => {
      if (executing.length > 0 ? executing.some((el) => tall(root, el)) : false) return
      if (executing.length === 0 && own.some((el) => readable(root, el))) return
      const [first] = executing.length > 0 ? executing : own
      if (first) reveal(first)
    }
    show()
    // шрифт догрузился — высота строк другая
    let live = true
    if (document.fonts?.status === 'loading')
      void document.fonts.ready.then(() => {
        if (live) show()
      })
    return () => {
      live = false
    }
  }, [selected])
  // выбранная должность: её строка — на виду
  const position = structure?.position ?? null
  useEffect(() => {
    const root = board.current
    if (!root || position === null) return
    const label =
      [...root.querySelectorAll<HTMLElement>('[data-position]')].find(
        (el) => el.dataset.position === position,
      ) ?? root.querySelector<HTMLElement>('[data-holds]')
    if (!label) return
    const [b, area] = [label.getBoundingClientRect(), root.getBoundingClientRect()]
    const top = root.querySelector('[data-corner]')!.getBoundingClientRect().bottom
    if (b.top >= top && b.bottom <= area.bottom) return
    label.parentElement!.scrollIntoView?.({ block: 'start', inline: 'nearest' })
  }, [position])
  // выбранный гейт: ни одного процесса-источника не видно — сетка показывает первый; столбец самого
  // гейта виден всегда
  useEffect(() => {
    const root = board.current
    if (!root || gate === null) return
    const own = [...(gates.get(gate)?.sources ?? [])].flatMap(cardsOf)
    if (own.length > 0 && !own.some((el) => readable(root, el))) reveal(own[0])
    const column = root.querySelector(`[data-gate="${gate}"]`)?.closest<HTMLElement>('[data-stage]')
    if (column) showColumn(root, column)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate])
  return (
    <div ref={frame} className={styles.frame}>
      <div
        ref={board}
        className={styles.board}
        role="group"
        aria-label={`Процессы по этапам и ${structure ? 'структуре' : 'владельцам'}`}
        onFocus={showFocused}
        onKeyDown={moveFocus}
      >
        <div className={styles.grid} style={columnsStyle(columns.length)}>
          <div className={styles.head} data-grid-head="">
            <div className={styles.corner} data-corner="">
              <span className="label">Этапы</span>
              <span className="label">Гейты</span>
            </div>
            <div className={styles.headTrack}>
              {columns.map(({ stage, gate: own }) => {
                const state = own ? gates.get(own.id) : undefined
                return (
                  <div key={stage.id} className={styles.column} data-stage={stage.number}>
                    <StageInfo stage={stage} gate={own} state={state} onSource={onSource} />
                    {own && state ? (
                      <>
                        <GateBox
                          gate={own}
                          state={state}
                          chosen={own.id === gate}
                          onGate={onGate}
                        />
                        <span className={styles.gatePin} data-gate-pin="">
                          <GateMark size={14} />
                        </span>
                      </>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
          <div ref={body} className={styles.body}>
            <div className={styles.lines} aria-hidden="true">
              {columns.map(({ stage, gate: own }) => (
                <span
                  key={stage.id}
                  className={own ? styles.gateLine : styles.stageLine}
                  data-column-line=""
                />
              ))}
            </div>
            <GridLines lines={lines} inactive={inactiveEdges} calm={calm} stateOf={lineState} />
            {rows.map((row, i) => {
              const node = isNode(row)
              return (
                <div
                  key={row.key}
                  className={cx(
                    styles.row,
                    node && styles.nodeRow,
                    node && !row.position && row.depth === 0 && styles.blockRow,
                    node && row.open && styles.openRow,
                  )}
                  data-owner-row=""
                  data-depth={node ? row.depth : undefined}
                  role="group"
                  aria-label={rowLabel(row)}
                >
                  {node && structure ? (
                    <div
                      className={cx(styles.owner, styles.nodeCell)}
                      style={depthStyle(row.depth)}
                    >
                      <StructureLabel row={row} actions={structure} />
                    </div>
                  ) : null}
                  {node ? null : (
                    <div className={styles.owner}>
                      <span className={styles.ownerName}>
                        {row.title ?? `Без владельца · ${row.processes}`}
                      </span>
                      {row.unit ? <span className={styles.ownerUnit}>{row.unit}</span> : null}
                      {row.person ? <span className={styles.ownerNote}>{row.person}</span> : null}
                      {row.missing ? (
                        <span className={styles.ownerNote}>Нет в оргструктуре</span>
                      ) : null}
                    </div>
                  )}
                  <div className={styles.track}>
                    {placed[i].cards.map(({ item, line }) => (
                      <ProcessButton
                        key={item.id}
                        {...cardState(item.process.number, {
                          matched,
                          lit,
                          focus,
                          inactive,
                          selected,
                        })}
                        onSelect={select}
                        process={item.process}
                        card={item}
                        {...cardGates(item, gates)}
                        owner={ownerOfCard(row, item.process)}
                        line={line}
                      />
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <Edges board={board} />
    </div>
  )
}

/**
 * Телефон: этап, его гейт и процессы, которые на этапе идут. При поиске — только найденное: иначе
 * переход к первому найденному увёл бы страницу от поля поиска.
 */
function StageList({
  columns,
  rows,
  structure,
  gates,
  gate,
  onGate,
  ...state
}: CardState &
  Omit<GateProps, 'onSource'> & {
    columns: StageColumn[]
    rows: GridRow[]
    structure: StructureActions | null
  }) {
  return (
    <div className={styles.list} role="group" aria-label="Процессы по этапам">
      {columns.map(({ stage, gate: own }, column) => {
        const gateItems = own ? gates.get(own.id) : undefined
        const groups = rows.flatMap((row) => {
          const cards = row.items
            .filter((c) => c.from <= column && column <= c.to)
            .filter((c) => !state.matched || state.matched.has(c.process.number))
          return cards.length > 0 ? [{ row, cards }] : []
        })
        // по структуре процесс стоит в строке каждой своей должности: на этапе он — один
        const count = new Set(groups.flatMap((g) => g.cards.map((c) => c.process.number))).size
        return (
          <details key={stage.id} open className={styles.listStage} data-stage={stage.number}>
            <summary className={styles.listHead}>
              <span className={styles.stageName}>
                {stage.number} · {stage.name}
              </span>
              <span className={styles.listCount}>
                {count}
                <span className={styles.chevron}>
                  <IconChevron />
                </span>
              </span>
            </summary>
            {own && gateItems ? (
              <GateBox gate={own} state={gateItems} chosen={own.id === gate} onGate={onGate} />
            ) : null}
            {count === 0 ? (
              <p className={styles.note}>{state.matched ? 'Не найдено' : 'Процессов нет'}</p>
            ) : (
              groups.map(({ row, cards }) => {
                const list = cards.map((card) => (
                  <ProcessButton
                    key={card.id}
                    {...cardState(card.process.number, state)}
                    onSelect={state.onSelect}
                    process={card.process}
                    card={card}
                    {...cardGates(card, gates)}
                    owner={ownerOfCard(row, card.process)}
                    list
                  />
                ))
                return isNode(row) && structure ? (
                  <div
                    key={row.key}
                    className={styles.listGroup}
                    role="group"
                    aria-label={[structureRowText(row), row.path.join(' → ')]
                      .filter(Boolean)
                      .join('; ')}
                  >
                    <StructureLabel
                      row={{
                        ...row,
                        count: cards.length,
                        caption: stageCaption(row, cards, state.inactive),
                      }}
                      actions={structure}
                      plain
                    />
                    {list}
                  </div>
                ) : (
                  <Fragment key={row.key}>{list}</Fragment>
                )
              })
            )}
          </details>
        )
      })}
    </div>
  )
}

/** «Без этапа · N»: свёрнутая полоса; открыта, когда искать больше негде (`forceOpen`). */
function Unstaged({
  processes,
  forceOpen,
  ...state
}: CardState & { processes: ProcessNode[]; forceOpen: boolean }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const found = state.matched !== null && processes.some((p) => state.matched?.has(p.number))
  const chosen = processes.some((p) => p.number === state.selected)
  // найденное или выбранное раскрывает полосу один раз: свернуть её по-прежнему можно
  const wanted = found || chosen
  const [seen, setSeen] = useState(false)
  if (wanted !== seen) {
    setSeen(wanted)
    if (wanted) setOpen(true)
  }
  const shown = open || forceOpen
  const title = (
    <span>
      <b>Без этапа · {processes.length}</b>
      <span className={styles.unstagedHint}> — у этих процессов этапы не указаны</span>
    </span>
  )
  return (
    <Card className={styles.unstaged} role="group" aria-label="Без этапа">
      {/* раскрыта насильно — сворачивать нечем */}
      {forceOpen ? (
        <div className={styles.unstagedHead}>{title}</div>
      ) : (
        <button
          type="button"
          className={styles.unstagedHead}
          data-unstaged-toggle=""
          aria-expanded={shown}
          aria-controls={id}
          onClick={() => setOpen(!shown)}
        >
          {title}
          <span className={cx(styles.chevron, !shown && styles.chevronClosed)}>
            <IconChevron />
          </span>
        </button>
      )}
      {shown ? (
        <div id={id} className={styles.unstagedList}>
          {processes.map((p) => (
            <ProcessButton
              key={p.number}
              {...cardState(p.number, state)}
              onSelect={state.onSelect}
              process={p}
              owner={p.owner?.trim() || NO_OWNER}
            />
          ))}
        </div>
      ) : null}
    </Card>
  )
}

/** Без выбора: как читать линии и что делать дальше. */
const HINT =
  'Тёмная линия — работа переходит другому владельцу, серая — остаётся у того же. Нажмите процесс или гейт, чтобы увидеть его связи.'
const HINT_PALE = 'Связей много, они показаны бледно. Нажмите процесс, чтобы увидеть его связи.'
const HINT_ROLES = 'В — владеет, И — исполняет, У — участвует, Инф. — информируется.'
/** Разрез «По структуре»: должности видны только на своём уровне. */
const structureHint = (level: StructureLevel, phone: boolean) =>
  [
    HINT_ROLES,
    phone
      ? level === 'position'
        ? 'Нажмите процесс, гейт или должность, чтобы узнать подробности.'
        : 'Нажмите процесс или гейт. Должности — при «Раскрыть до: Должность».'
      : level === 'position'
        ? 'Линии появятся, когда вы нажмёте процесс; нажмите должность, чтобы открыть её паспорт.'
        : 'Линии появятся, когда вы нажмёте процесс; раскройте блок, чтобы увидеть должности.',
  ].join(' ')
const HINT_PLAIN = 'Нажмите процесс или гейт, чтобы увидеть, с чем он связан.'

/** Этапов в справочнике нет: что здесь появится и что сделать. */
export function StagesEmpty({ matrix = false }: { matrix?: boolean }) {
  const path = useContourPath()
  const canEdit = useCanEdit()
  return (
    <Card className={styles.empty}>
      <h3>Этапы проекта ещё не заведены</h3>
      <p>
        {matrix
          ? 'Здесь процессы встанут под своими этапами, а документы — под гейтами. Пока смотрите строки «Процессы».'
          : 'Здесь процессы встанут по ходу проекта: столбцы — этапы и гейты, строки — владельцы.'}
        {canEdit
          ? ' Начните со справочника «Этапы и гейты», затем укажите этапы в карточках процессов.'
          : ` ${matrix ? 'Группы появятся' : 'Сетка появится'}, когда этапы заведут в справочнике.`}
      </p>
      {canEdit ? (
        <Link
          className={cx(buttonStyles.button, buttonStyles.secondary)}
          to={path('/process-dictionaries?tab=stages')}
        >
          Открыть справочник этапов
        </Link>
      ) : null}
    </Card>
  )
}

export function StageGrid({
  model,
  structure = null,
  panel = false,
  phone,
  full,
  lookup,
  edges,
  flows,
  inactiveEdges,
  litEdges,
  gates,
  gate,
  onGate,
  onSource,
  note,
  onClear,
  onPanel,
  onSelect,
  ...rest
}: StageGridProps) {
  // обработчик страницы новый на каждую отрисовку: карточкам — постоянный
  const latest = useRef(onSelect)
  useEffect(() => {
    latest.current = onSelect
  })
  const select = useCallback<StageGridProps['onSelect']>((...args) => latest.current(...args), [])
  const state = { ...rest, onSelect: select }
  const area = useRef<HTMLDivElement>(null)
  const [pale, setPale] = useState(false)
  const executing =
    structure && !phone && rest.selected !== null
      ? model.rows
          .flatMap((r) => r.items)
          .some((c) => c.role && c.executes && c.process.number === rest.selected)
      : false
  /** «К исполнителю»: карточки «И» выбранного процесса по очереди */
  const shownExecutor = useRef<HTMLElement | null>(null)
  const toExecutor = () => {
    const cards = [
      ...(area.current?.querySelectorAll<HTMLElement>('[data-role][data-executes]') ?? []),
    ].filter((el) => el.dataset.process === rest.selected)
    const next = cards[(cards.indexOf(shownExecutor.current!) + 1) % cards.length]
    shownExecutor.current = next
    next?.focus({ preventScroll: true })
    if (next) reveal(next)
  }
  const { columns, rows, unstaged } = model
  if (columns.length === 0) return <StagesEmpty />
  return (
    <div
      ref={area}
      className={cx(
        styles.area,
        full && styles.full,
        structure && styles.byStructure,
        // с восьми этапов столбцы на рабочем экране — у наименьшей ширины
        structure && columns.length >= 8 && styles.dense,
        panel && styles.beside,
      )}
    >
      {unstaged.length > 0 ? (
        <Unstaged {...state} processes={unstaged} forceOpen={rows.length === 0} />
      ) : null}
      {/* всегда на месте: выбор не сдвигает сетку */}
      <div className={cx(styles.explain, structure && styles.explainStructure)}>
        <p className={styles.explainText} data-explain="">
          {/* объявляется только выбор: вид называет нажатая вкладка, сценарий — его панель */}
          <span role="status">{note}</span>
          {note === null
            ? structure
              ? structureHint(structure.level, phone)
              : phone || edges.length === 0
                ? HINT_PLAIN
                : pale
                  ? HINT_PALE
                  : HINT
            : null}
        </p>
        {note === null ? null : (
          <span className={styles.explainActions}>
            {executing ? (
              <button type="button" className={styles.explainButton} onClick={toExecutor}>
                К исполнителю
              </button>
            ) : null}
            <button
              type="button"
              className={cx(styles.explainButton, styles.toPanel)}
              onClick={onPanel}
            >
              К паспорту
            </button>
            <button type="button" className={styles.explainButton} onClick={onClear}>
              Снять выбор
            </button>
          </span>
        )}
      </div>
      <SkipOver>{phone ? 'Пропустить список' : 'Пропустить сетку'}</SkipOver>
      {phone ? (
        <StageList
          {...state}
          columns={columns}
          rows={rows}
          structure={structure}
          gates={gates}
          gate={gate}
          onGate={onGate}
        />
      ) : (
        <Board
          // другой разрез или уровень — другие строки: сетка сверху, выбранное — на виду
          key={structure?.level ?? 'owners'}
          {...state}
          columns={columns}
          rows={rows}
          structure={structure}
          lookup={lookup}
          edges={edges}
          flows={flows}
          inactiveEdges={inactiveEdges}
          litEdges={litEdges}
          gates={gates}
          gate={gate}
          onGate={onGate}
          onSource={onSource}
          onPale={setPale}
        />
      )}
      <SkipBack>{phone ? 'К началу списка' : 'К началу сетки'}</SkipBack>
    </div>
  )
}

const LegendLine = ({ className, dash }: { className: string; dash?: string }) => (
  <svg className={className} width="36" height="10" viewBox="0 0 36 10" aria-hidden="true">
    <path className={styles.wire} d="M0 5H30" strokeDasharray={dash} />
    <path className={styles.arrow} d="M36 5 29 1.5V8.5Z" />
  </svg>
)

const ROLE_NOTES = {
  owner: 'Владеет: отвечает за результат процесса.',
  executor: 'Исполняет: делает работу. Линии связей идут к исполнителям.',
  participant: 'Участвует: помогает в работе.',
  informed: 'Информируется: получает сведения о процессе.',
}

/** Окно «Как читать»: что значат столбцы, гейты и отметки карточек. */
export function StageLegend({ structure = false }: { structure?: boolean }) {
  const phone = usePhoneLayout()
  return (
    <dl className={styles.legend} tabIndex={0} aria-label="Как читать сетку">
      <dt>Этап</dt>
      <dd>Часть проекта. Этапы идут по порядку{phone ? '' : ', слева направо'}.</dd>
      {structure ? (
        <>
          <dt>Строка</dt>
          <dd>
            Блок, направление или должность.
            {phone ? '' : ' Нажмите блок или направление, чтобы раскрыть его.'}
          </dd>
          {MODEL_ROLES.map((role) => (
            <Fragment key={role}>
              <dt>
                <span className={cx(styles.sample, ROLE_CLASS[role])}>
                  <RoleMark role={role} />
                  Процесс
                </span>
              </dt>
              <dd>{ROLE_NOTES[role]}</dd>
            </Fragment>
          ))}
          <dt>
            <span className={cx(styles.sample, styles.below)}>Тень</span>
          </dt>
          <dd>
            Роль — у подчинённой должности. Показана старшая: владеет, исполняет, участвует,
            информируется.
          </dd>
          {/* в списке телефона число — по карточкам этапа */}
          {phone ? null : (
            <>
              <dt>«владеет 3»</dt>
              <dd>
                Число процессов в строке. Карточек бывает меньше: в число входят группы процессов
                верхнего уровня и процессы без этапа, карточек у них нет.
              </dd>
            </>
          )}
          <dt>Без исполнителя</dt>
          <dd>
            Процессы, у которых никто не указан в роли «исполняет». Владелец исполнителем не
            считается.
          </dd>
        </>
      ) : phone ? null : (
        <>
          <dt>Строка</dt>
          <dd>Владелец — должность, которая отвечает за процессы этой строки.</dd>
        </>
      )}
      <dt>
        <span className={styles.gives}>
          <GateMark size={12} />
          Гейт
        </span>
      </dt>
      <dd>Решение в конце этапа. Без него следующий этап не начинается.</dd>
      <dt>Артефакт</dt>
      <dd>Документ, который нужен для решения на гейте.</dd>
      <dt>
        <span className={styles.gives}>
          <GateMark />
          для G2
        </span>
      </dt>
      <dd>
        Процесс готовит документ для гейта G2.
        {phone ? '' : ' На узкой карточке часть отметок не помещается — они в подсказке.'}
      </dd>
      {phone ? null : (
        <>
          <dt>
            <LegendLine className={styles.transfer} />
          </dt>
          <dd>Работа переходит другому владельцу.</dd>
          <dt>
            <LegendLine className={styles.own} />
          </dt>
          <dd>Работа остаётся у того же владельца или владелец не указан.</dd>
          <dt>
            <LegendLine className={styles.offLine} dash={INACTIVE_DASH.edge} />
          </dt>
          <dd>Связь не действует в выбранном сценарии.</dd>
          <dt>Без стрелки</dt>
          <dd>Линия без стрелки у края карточки проходит под ней.</dd>
          <dt>
            <span className={styles.condition}>если …</span>
          </dt>
          <dd>
            Связь нужна не в каждом проекте. Условие целиком — в подсказке и в панели процесса.
          </dd>
        </>
      )}
      <dt>1 из 2</dt>
      <dd>Процесс идёт два раза, это — первый.</dd>
      <dt>
        <span className={styles.condition}>условие</span>
      </dt>
      <dd>Процесс нужен не в каждом проекте. На узкой карточке — «усл.».</dd>
      <dt>
        <span className={cx(styles.sample, styles.dim, styles.struck)}>
          <span className={styles.name}>Зачёркнут</span>
        </span>
      </dt>
      <dd>Процесс не нужен в выбранном сценарии. На широкой карточке — ещё и «не действует».</dd>
      <dt>
        <span className={cx(styles.sample, styles.dim)}>Бледная</span>
      </dt>
      <dd>Процесс не подходит под поиск или подсветку либо не действует.</dd>
      {phone ? null : (
        <>
          <dt>Клавиши</dt>
          <dd>
            Tab и стрелки — по карточкам, Enter — открыть, Esc — закрыть. «Пропустить сетку» — сразу
            к тому, что после неё.
          </dd>
        </>
      )}
      <dd className={styles.legendNote}>
        Нажмите процесс — яркими останутся только его входы и выходы. Нажмите гейт — только
        процессы, которые готовят для него документы. Подробности —{' '}
        {phone ? 'под списком' : 'справа'}; второе нажатие снимает выбор.
      </dd>
    </dl>
  )
}
