import type { CSSProperties, ReactNode } from 'react'
import type { ProcessNode } from '../../api/processes'
import { zoneOf } from '../it/levels'
import { MATURITY_ZONE_TOKENS, maturityZoneOf } from '../maturity/zones'
import type { ChartTheme } from '../orgchart/theme'
import { FS, textWidth, wrap } from '../orgchart/text'
import { ZONE_ORDER, zoneLabel } from '../risk/methodology/model'
import {
  BAND_COLORS,
  MAP,
  type DetailRow,
  type LCard,
  type LColumn,
  type MapLayout,
  type RiskMark,
} from './layout'
import { displayCode } from './model'
import styles from './Processes.module.css'

export interface MapProps {
  layout: MapLayout
  theme: ChartTheme
  /** совпадения фильтров/поиска; null — поиск не активен */
  matched?: ReadonlySet<string> | null
  selected?: string | null
  /** без обработчика карточки статичны (PDF) */
  onSelect?: (p: ProcessNode) => void
  /** переключатель подробностей у карточки и заголовка колонки (только экран) */
  onToggle?: (p: ProcessNode) => void
  /** «+»: процесс в тип (шапка полосы) или подпроцесс (только экран, право на изменение) */
  onAdd?: (parent: ProcessNode) => void
}

/** Сторона кнопки (переключатель подробностей, «+») в правом верхнем углу карточки. */
const TOGGLE = 22
/** Место под кнопку в строке кода: кнопка и промежуток. */
const SLOT = TOGGLE + 4

export function Text({
  x,
  y,
  size,
  fill,
  theme,
  bold = false,
  anchor,
  children,
}: {
  x: number
  y: number
  size: number
  fill: string
  theme: ChartTheme
  bold?: boolean
  anchor?: 'end' | 'middle'
  children: ReactNode
}) {
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fontFamily={theme.font}
      fontWeight={bold ? theme.bold : 400}
      textAnchor={anchor}
      fill={fill}
    >
      {children}
    </text>
  )
}

/**
 * Положение блока. На экране — CSS-трансформация с переходом (плавная перекладка при
 * раскрытии), в PDF — атрибут transform (svg2pdf читает только его).
 */
function place(x: number, y: number, animate: boolean) {
  return animate
    ? { className: styles.moving, style: { transform: `translate(${x}px, ${y}px)` } }
    : { transform: `translate(${x} ${y})` }
}

/**
 * Высота прямоугольника: атрибут — всегда (PDF и запасной вариант для браузеров без
 * CSS-геометрии SVG), на экране дополнительно CSS-свойство — для плавного перехода.
 */
const sized = (h: number, animate: boolean): { height: number; style?: CSSProperties } =>
  animate ? { height: h, style: { height: h } } : { height: h }

/** Кликабельный процесс: мышь и клавиатура (Enter/пробел). */
export function Selectable({
  process,
  onSelect,
  dim,
  label = `Процесс ${process.number} «${process.name}»`,
  children,
}: {
  process: ProcessNode
  onSelect?: (p: ProcessNode) => void
  dim: boolean
  label?: string
  children: ReactNode
}) {
  const common = { opacity: dim ? 0.35 : 1, 'data-process': process.number }
  if (!onSelect) return <g {...common}>{children}</g>
  return (
    <g
      {...common}
      role="button"
      tabIndex={0}
      aria-label={label}
      style={{ cursor: 'pointer' }}
      onClick={() => onSelect(process)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(process)
        }
      }}
    >
      {children}
    </g>
  )
}

/** Шеврон «Показать / Скрыть подробности» — отдельная кнопка рядом с карточкой. */
function Toggle({
  process,
  open,
  x,
  y,
  dim,
  theme,
  onToggle,
}: {
  process: ProcessNode
  open: boolean
  x: number
  y: number
  dim: boolean
  theme: ChartTheme
  onToggle: (p: ProcessNode) => void
}) {
  const c = theme.color
  return (
    <g
      role="button"
      tabIndex={0}
      data-toggle=""
      aria-expanded={open}
      aria-label={`${open ? 'Скрыть' : 'Показать'} подробности ${process.number}`}
      transform={`translate(${x} ${y})`}
      opacity={dim ? 0.35 : 1}
      style={{ cursor: 'pointer' }}
      onClick={() => onToggle(process)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onToggle(process)
        }
      }}
    >
      <rect width={TOGGLE} height={TOGGLE} rx={6} fill={c('grey-100')} />
      <polyline
        className={styles.chevron}
        points="7,9.5 11,13.5 15,9.5"
        fill="none"
        stroke={c('graphite-700')}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ transform: open ? 'rotate(180deg)' : undefined }}
      />
    </g>
  )
}

/** «+» — добавить процесс; отдельная кнопка рядом с карточкой, как переключатель. */
function AddButton({
  process,
  label,
  x,
  y,
  dim,
  theme,
  onAdd,
}: {
  process: ProcessNode
  label: string
  x: number
  y: number
  dim: boolean
  theme: ChartTheme
  onAdd: (p: ProcessNode) => void
}) {
  const c = theme.color
  return (
    <g
      role="button"
      tabIndex={0}
      data-add=""
      aria-label={label}
      transform={`translate(${x} ${y})`}
      opacity={dim ? 0.35 : 1}
      style={{ cursor: 'pointer' }}
      onClick={() => onAdd(process)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onAdd(process)
        }
      }}
    >
      <title>{label}</title>
      <rect width={TOGGLE} height={TOGGLE} rx={6} fill={c('grey-100')} />
      <path
        d="M11 6.5 V15.5 M6.5 11 H15.5"
        stroke={c('graphite-700')}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
    </g>
  )
}

const addSubLabel = (p: ProcessNode) => `Добавить подпроцесс к ${displayCode(p)} «${p.name}»`

/** Маркер «требует уточнения»: круг цвета предупреждения с «!». */
function Flag({ x, y, theme }: { x: number; y: number; theme: ChartTheme }) {
  const c = theme.color
  return (
    <g data-flag="">
      <circle cx={x} cy={y} r={7} fill={c('sand-400')} />
      <Text x={x} y={y + 4} size={FS.label} fill={c('ink-900')} theme={theme} bold anchor="middle">
        !
      </Text>
    </g>
  )
}

/** SVG-вариант чипа (как `Chip`): светлая заливка, рамка основного цвета. */
export function SvgChip({
  x,
  y,
  text,
  fill,
  stroke,
  theme,
}: {
  x: number
  y: number
  text: string
  fill: string
  stroke: string
  theme: ChartTheme
}) {
  const w = textWidth(text, FS.label) + 16
  return (
    <g data-chip={text}>
      <rect
        x={x}
        y={y}
        width={w}
        height={MAP.chipH}
        rx={MAP.chipH / 2}
        fill={fill}
        stroke={stroke}
      />
      <Text x={x + 8} y={y + 14} size={FS.label} fill={theme.color('ink-900')} theme={theme}>
        {text}
      </Text>
    </g>
  )
}

function Chips({
  row,
  x,
  theme,
}: {
  row: Extract<DetailRow, { kind: 'chips' }>
  x: number
  theme: ChartTheme
}) {
  const c = theme.color
  const chips: ReactNode[] = []
  let at = x
  if (row.maturity !== null) {
    // как MaturityChip: цвет зоны зрелости процессов (0–1 / 2–3 / 4–5)
    const text = `Зрелость ${row.maturity}`
    const tokens = MATURITY_ZONE_TOKENS[maturityZoneOf(row.maturity)]
    chips.push(
      <SvgChip
        key="m"
        x={at}
        y={row.y}
        text={text}
        fill={c(tokens.light)}
        stroke={c(tokens.main)}
        theme={theme}
      />,
    )
    at += textWidth(text, FS.label) + 16 + 6
  }
  if (row.it !== null) {
    // как ItChip: цвет зоны методологии ИТ
    const zone = zoneOf(row.it)
    chips.push(
      <SvgChip
        key="it"
        x={at}
        y={row.y}
        text={`ИТ ${row.it}`}
        fill={c(`zone-${zone}-100`)}
        stroke={c(`zone-${zone}`)}
        theme={theme}
      />,
    )
  }
  return <>{chips}</>
}

/** Полоса рисков по зонам пропорционально числу + общее число. */
function Risks({
  risk,
  x,
  y,
  w,
  theme,
}: {
  risk: RiskMark
  x: number
  y: number
  w: number
  theme: ChartTheme
}) {
  const c = theme.color
  const sum = ZONE_ORDER.reduce((s, z) => s + risk.zones[z], 0)
  const parts = ZONE_ORDER.filter((z) => risk.zones[z] > 0)
  let at = x
  return (
    <g data-risks={risk.total}>
      <title>
        {parts.map((z) => `${zoneLabel(z)}: ${risk.zones[z]}`).join(', ') || 'Зона не назначена'}
      </title>
      <Text x={x} y={y + 12} size={FS.caption} fill={c('graphite-700')} theme={theme}>
        <tspan fill={c('grey-500')}>Риски: </tspan>
        {String(risk.total)}
      </Text>
      {sum > 0
        ? parts.map((z) => {
            const segment = (risk.zones[z] / sum) * w
            const rect = (
              <rect
                key={z}
                data-zone={z}
                x={at}
                y={y + MAP.lh + 2}
                width={segment}
                height={MAP.barH}
                fill={c(`risk-${z}`)}
              />
            )
            at += segment
            return rect
          })
        : null}
    </g>
  )
}

/** Блок подробностей: чипы, поля «Подпись: значение», ИТ-системы, риски. */
function Details({
  rows,
  w,
  pad,
  theme,
  animate,
}: {
  rows: DetailRow[]
  w: number
  pad: number
  theme: ChartTheme
  animate: boolean
}) {
  const c = theme.color
  if (rows.length === 0) return null
  return (
    <g className={animate ? styles.reveal : undefined} data-details="">
      <line
        x1={pad}
        x2={w - MAP.cardPad}
        y1={rows[0].y - 5}
        y2={rows[0].y - 5}
        stroke={c('grey-200')}
      />
      {rows.map((row, i) => {
        if (row.kind === 'chips') return <Chips key={i} row={row} x={pad} theme={theme} />
        if (row.kind === 'risks')
          return (
            <Risks
              key={i}
              risk={row.risk}
              x={pad}
              y={row.y}
              w={w - pad - MAP.cardPad}
              theme={theme}
            />
          )
        const prefix = `${row.label}:`
        return (
          <g key={i} data-field={row.label}>
            {row.lines.map((line, j) => (
              <Text
                key={j}
                x={pad}
                y={row.y + 12 + j * MAP.lh}
                size={FS.caption}
                fill={c('graphite-700')}
                theme={theme}
              >
                {j === 0 && line.startsWith(prefix) ? (
                  <>
                    <tspan fill={c('grey-500')}>{prefix}</tspan>
                    {line.slice(prefix.length)}
                  </>
                ) : (
                  line
                )}
              </Text>
            ))}
          </g>
        )
      })}
    </g>
  )
}

function stateOf(number: string, matched: MapProps['matched'], selected: MapProps['selected']) {
  const hit = !!matched && matched.has(number)
  return { hit, dim: !!matched && !hit, active: selected === number }
}

function Card({ card, props }: { card: LCard; props: MapProps }) {
  const { theme, matched, selected, onSelect, onToggle, onAdd } = props
  const c = theme.color
  const { x, y, w, h, process: p } = card
  const animate = !!onSelect
  const s = stateOf(p.number, matched, selected)
  // кнопки справа в строке кода: переключатель у края, «+» левее; номер и флаг — левее кнопок
  const toggleX = w - MAP.cardPad - TOGGLE + 4
  const buttonsW = (onToggle ? SLOT : 0) + (onAdd ? SLOT : 0)
  const right = w - MAP.cardPad - buttonsW - (p.needs_clarification ? 18 : 0)
  return (
    <g {...place(x, y, animate)}>
      <Selectable process={p} onSelect={onSelect} dim={s.dim}>
        <rect
          width={w}
          {...sized(h, animate)}
          className={animate ? styles.stretch : undefined}
          rx={8}
          fill={s.hit ? c('sky-300') : c('white')}
          stroke={s.active || s.hit ? c('ink-900') : c('grey-300')}
          strokeWidth={s.active ? 2 : 1}
        />
        <Text
          x={MAP.cardPad}
          y={MAP.cardPad + 12}
          size={FS.caption}
          fill={c('ink-900')}
          theme={theme}
          bold
        >
          {card.code}
        </Text>
        {card.code !== p.number ? (
          <Text
            x={right}
            y={MAP.cardPad + 12}
            size={FS.label}
            fill={c('grey-500')}
            theme={theme}
            anchor="end"
          >
            {p.number}
          </Text>
        ) : null}
        {p.needs_clarification ? (
          <Flag x={w - MAP.cardPad - 6 - buttonsW} y={MAP.cardPad + 8} theme={theme} />
        ) : null}
        {card.nameLines.map((line, i) => (
          <Text
            key={i}
            x={MAP.cardPad}
            y={MAP.cardPad + 12 + (i + 1) * MAP.lh}
            size={FS.caption}
            fill={c('graphite-700')}
            theme={theme}
          >
            {line}
          </Text>
        ))}
        {card.details ? (
          <Details rows={card.details} w={w} pad={MAP.cardPad} theme={theme} animate={animate} />
        ) : null}
      </Selectable>
      {/* «+» левее шеврона — и раньше в порядке Tab */}
      {onAdd ? (
        <AddButton
          process={p}
          label={addSubLabel(p)}
          x={toggleX - (onToggle ? SLOT : 0)}
          y={MAP.cardPad - 5}
          dim={s.dim}
          theme={theme}
          onAdd={onAdd}
        />
      ) : null}
      {onToggle ? (
        <Toggle
          process={p}
          open={card.details !== null}
          x={toggleX}
          y={MAP.cardPad - 5}
          dim={s.dim}
          theme={theme}
          onToggle={onToggle}
        />
      ) : null}
    </g>
  )
}

function ColumnHead({ col, props, tone }: { col: LColumn; props: MapProps; tone: string }) {
  const { theme, matched, selected, onSelect, onToggle, onAdd } = props
  const c = theme.color
  const { x, y, w, h, process: p } = col
  const animate = !!onSelect
  const s = stateOf(p.number, matched, selected)
  const toggleX = w - MAP.cardPad - TOGGLE + 4
  const buttonsW = (onToggle ? SLOT : 0) + (onAdd ? SLOT : 0)
  const nameTop = MAP.cardPad + 24 + 14
  const ownerTop = nameTop + col.nameLines.length * 17 + 6
  return (
    <g {...place(x, y, animate)}>
      <Selectable process={p} onSelect={onSelect} dim={s.dim}>
        <rect
          width={w}
          {...sized(h, animate)}
          className={animate ? styles.stretch : undefined}
          rx={10}
          fill={s.hit ? c('sky-300') : c('white')}
          stroke={s.active || s.hit ? c('ink-900') : c(tone)}
          strokeWidth={s.active ? 2.5 : 1.5}
        />
        <rect
          width={6}
          {...sized(h, animate)}
          className={animate ? styles.stretch : undefined}
          rx={3}
          fill={c(tone)}
        />
        <Text
          x={MAP.cardPad + 4}
          y={MAP.cardPad + 18}
          size={FS.body + 4}
          fill={c('ink-900')}
          theme={theme}
          bold
        >
          {col.code}
        </Text>
        {p.needs_clarification ? (
          <Flag x={w - MAP.cardPad - 6 - buttonsW} y={MAP.cardPad + 10} theme={theme} />
        ) : null}
        {col.nameLines.map((line, i) => (
          <Text
            key={`n${i}`}
            x={MAP.cardPad + 4}
            y={nameTop + i * 17}
            size={FS.table}
            fill={c('ink-900')}
            theme={theme}
            bold
          >
            {line}
          </Text>
        ))}
        {col.ownerLines.map((line, i) => (
          <Text
            key={`o${i}`}
            x={MAP.cardPad + 4}
            y={ownerTop + i * MAP.lh}
            size={FS.caption}
            fill={c('grey-500')}
            theme={theme}
          >
            {line}
          </Text>
        ))}
        {col.details ? (
          <Details rows={col.details} w={w} pad={MAP.cardPad + 4} theme={theme} animate={animate} />
        ) : null}
      </Selectable>
      {/* «+» левее шеврона — и раньше в порядке Tab */}
      {onAdd ? (
        <AddButton
          process={p}
          label={addSubLabel(p)}
          x={toggleX - (onToggle ? SLOT : 0)}
          y={MAP.cardPad - 2}
          dim={s.dim}
          theme={theme}
          onAdd={onAdd}
        />
      ) : null}
      {onToggle ? (
        <Toggle
          process={p}
          open={col.details !== null}
          x={toggleX}
          y={MAP.cardPad - 2}
          dim={s.dim}
          theme={theme}
          onToggle={onToggle}
        />
      ) : null}
    </g>
  )
}

/** Содержимое SVG карты (без внешнего <svg>): экран и PDF. */
export function MapContent(props: MapProps) {
  const { layout, theme, onSelect, onAdd } = props
  const c = theme.color
  const animate = !!onSelect
  return (
    <>
      {layout.bands.map((band) => {
        const colors = BAND_COLORS[band.tone]
        // заголовок не заходит под «+» у правого края шапки
        const titleW = band.w - MAP.pad * 2 - (onAdd ? SLOT : 0)
        const [title] = wrap(band.title.toUpperCase(), titleW, FS.body + 2, true, 1)
        return (
          <g key={band.process.number} role="region" aria-label={`Полоса «${band.title}»`}>
            <g {...place(band.x, band.y, animate)}>
              <rect
                width={band.w}
                {...sized(band.h, animate)}
                className={animate ? styles.stretch : undefined}
                rx={16}
                fill={c('grey-100')}
                stroke={c(colors.head)}
                strokeWidth={1.5}
              />
              {/* заголовок полосы открывает карточку типа (корня) */}
              <Selectable
                process={band.process}
                onSelect={onSelect}
                dim={false}
                label={`Открыть карточку типа ${band.process.number} «${band.process.name}»`}
              >
                <path
                  d={`M0 ${MAP.bandHeadH} V16 a16 16 0 0 1 16 -16 H${band.w - 16} a16 16 0 0 1 16 16 V${MAP.bandHeadH} Z`}
                  fill={c(colors.head)}
                />
                <Text
                  x={MAP.pad}
                  y={26}
                  size={FS.body + 2}
                  fill={c(colors.text)}
                  theme={theme}
                  bold
                >
                  {title}
                </Text>
              </Selectable>
              {onAdd ? (
                <AddButton
                  process={band.process}
                  label={`Добавить процесс в тип «${band.title}»`}
                  x={band.w - MAP.pad - TOGGLE}
                  y={(MAP.bandHeadH - TOGGLE) / 2}
                  dim={false}
                  theme={theme}
                  onAdd={onAdd}
                />
              ) : null}
            </g>
            {band.columns.map((col) => (
              <g key={col.process.number}>
                <ColumnHead col={col} props={props} tone={colors.head} />
                {col.cards.map((card) => (
                  <Card key={card.process.number} card={card} props={props} />
                ))}
              </g>
            ))}
          </g>
        )
      })}
    </>
  )
}
