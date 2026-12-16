import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { usePhoneLayout } from '../hooks/usePhoneLayout'
import { screenTheme, type ChartTheme } from '../features/orgchart/theme'
import { FS, wrap } from '../features/orgchart/text'
import {
  B_AREA,
  B_BAR_H,
  B_LABEL_W,
  B_ROW_PAD,
  B_TOP,
  B_VALUE_W,
  barsHeight,
  codeSize,
  CX,
  CY,
  defaultFormat,
  labelLayout,
  LINE_H,
  MIN_RADAR_AXES,
  NOT_ASSESSED,
  RADIUS,
  radarFrame,
  screenLabelSize,
  type AxisLabel,
  summaryOf,
  type RadarAxis,
  type RadarSeries,
  type RadarZone,
} from './radar'
import styles from './RadarChart.module.css'
import { cx } from './cx'

export interface RadarSvgProps {
  axes: readonly RadarAxis[]
  /** Один ряд или два (второй — для сравнения) */
  series: readonly RadarSeries[]
  /** Верх шкалы; кольца — целые 1..max */
  max: number
  /** Нижний уровень шкалы: подписи делений — от него (ИТ — 1, зрелость процессов — 0) */
  min?: number
  /** Концентрические зоны лёгкой заливкой (ИТ-зрелость); без них — нейтральные кольца */
  zones?: readonly RadarZone[]
  theme?: ChartTheme
  formatValue?: (value: number) => string
  onAxisClick?: (key: string) => void
  /** Для PDF: без role/aria и интерактива (названия — в таблице) */
  decorative?: boolean
  title?: string
  /** Кегль подписей осей (единицы viewBox); на узком экране — крупнее, чтобы читались */
  labelSize?: number
}

/** Цвета рядов: основной — акцент дизайн-кода, второй — пунктир цвета сравнения. */
const SERIES_TONES = [
  { fill: 'sand-400', fillOpacity: 0.4, stroke: 'graphite-700', width: 2, dash: undefined },
  { fill: 'sky-300', fillOpacity: 0.5, stroke: 'sky-300', width: 3, dash: '8 5' },
] as const

const isNull = (v: number | null | undefined): v is null | undefined =>
  v === null || v === undefined

const unassessedAt = (series: readonly RadarSeries[], i: number) =>
  series.every((s) => isNull(s.values[i]))

const canClick = (axis: RadarAxis, onAxisClick?: (key: string) => void) =>
  !!onAxisClick && axis.clickable !== false

/** Интерактив паутинки на экране: подсветка оси, роуминг фокуса, клавиатура. */
interface Interaction {
  active: string | null
  tabKey: string
  tooltipId: string
  setActive: (key: string | null) => void
  onKeyDown: (event: KeyboardEvent<SVGGElement>, index: number) => void
  register: (key: string, el: SVGGElement | null) => void
}

function Radar({
  axes,
  series,
  max,
  min = 0,
  zones,
  theme,
  onAxisClick,
  labels,
  ui,
}: Required<Pick<RadarSvgProps, 'axes' | 'series' | 'max' | 'theme'>> &
  Pick<RadarSvgProps, 'onAxisClick' | 'zones' | 'min'> & {
    labels: readonly AxisLabel[]
    ui?: Interaction
  }) {
  const n = axes.length
  // подписи делений и маркеры — в том же масштабе, что и подписи осей
  const k = labels.length ? Math.min(2.2, labels[0].size / codeSize(n)) : 1
  const at = (i: number, r: number): [number, number] => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / n
    return [CX + r * Math.cos(angle), CY + r * Math.sin(angle)]
  }
  const scale = (v: number) => (Math.max(0, Math.min(max, v)) / max) * RADIUS
  const ring = (r: number) => axes.map((_, i) => at(i, r).join(',')).join(' ')
  const rings = Array.from({ length: max }, (_, k) => k + 1)
  const ticks = Array.from({ length: max - min + 1 }, (_, k) => k + min)
  const active = ui?.active ?? null

  return (
    <>
      {/* зоны: от внешней к внутренней, каждая перекрывает следующую */}
      {zones
        ? [...zones]
            .reverse()
            .map((zone) => (
              <polygon
                key={zone.to}
                data-zone={zone.label}
                points={ring(scale(zone.to))}
                fill={theme.color(zone.fill)}
                stroke={zone.to < max ? theme.color(zone.stroke) : 'none'}
                strokeOpacity={0.45}
                strokeWidth={1}
              />
            ))
        : null}
      {rings.map((k) => (
        <polygon
          key={k}
          data-ring={k}
          points={ring(scale(k))}
          fill="none"
          stroke={theme.color(k === max ? 'grey-400' : 'grey-300')}
          strokeWidth={k === max ? 1 : 0.75}
        />
      ))}
      {axes.map((axis, i) => {
        const [x, y] = at(i, RADIUS)
        const on = axis.key === active
        return (
          <line
            key={axis.key}
            data-spoke={axis.key}
            x1={CX}
            y1={CY}
            x2={x}
            y2={y}
            stroke={theme.color(on ? 'graphite-700' : 'grey-300')}
            strokeWidth={on ? 1.5 : 0.75}
            strokeDasharray={unassessedAt(series, i) ? '3 4' : undefined}
          />
        )
      })}
      {/* ряд сравнения — под основным */}
      {[...series.entries()].reverse().map(([si, s]) => {
        const tone = SERIES_TONES[si % SERIES_TONES.length]
        const points = axes
          .map((_, i) => (isNull(s.values[i]) ? null : at(i, scale(s.values[i] as number))))
          .filter((p): p is [number, number] => p !== null)
        return (
          <g key={s.name} data-series={s.name}>
            {points.length >= 3 ? (
              <polygon
                points={points.map((p) => p.join(',')).join(' ')}
                fill={theme.color(tone.fill)}
                // при сравнении основной ряд прозрачнее, чтобы был виден ряд под ним
                fillOpacity={si === 0 && series.length > 1 ? 0.25 : tone.fillOpacity}
                stroke={theme.color(tone.stroke)}
                strokeWidth={tone.width}
                strokeLinejoin="round"
                strokeDasharray={tone.dash}
                pointerEvents="none"
              />
            ) : null}
            {axes.map((axis, i) => {
              const v = s.values[i]
              if (isNull(v)) return null
              const [px, py] = at(i, scale(v))
              const on = axis.key === active
              return (
                <circle
                  key={axis.key}
                  data-point={axis.key}
                  cx={px}
                  cy={py}
                  r={on ? 6 : 4}
                  fill={theme.color(si === 0 ? tone.stroke : 'white')}
                  stroke={theme.color(si === 0 ? 'white' : 'grey-500')}
                  strokeWidth={1.5}
                  onMouseEnter={ui ? () => ui.setActive(axis.key) : undefined}
                  onMouseLeave={ui ? () => ui.setActive(null) : undefined}
                />
              )
            })}
          </g>
        )
      })}
      {/* подписи делений — на одной (первой) оси, слева от неё */}
      {ticks.map((t) => (
        <text
          key={t}
          data-tick={t}
          x={CX - 6 * k}
          y={CY - scale(t) + 4 * k}
          textAnchor="end"
          fontFamily={theme.font}
          fontSize={FS.label * k}
          fill={theme.color('grey-500')}
        >
          {t}
        </text>
      ))}
      {/* широкие невидимые зоны наведения и клика вдоль осей (мышь); не цели касания */}
      {ui ? (
        <g aria-hidden="true">
          {axes.map((axis, i) => (
            <line
              key={axis.key}
              data-hit={axis.key}
              x1={CX}
              y1={CY}
              x2={labels[i].x}
              y2={labels[i].y}
              stroke={theme.color('white')}
              strokeOpacity={0}
              strokeWidth={14}
              className={canClick(axis, onAxisClick) ? styles.clickable : undefined}
              onMouseEnter={() => ui.setActive(axis.key)}
              onMouseLeave={() => ui.setActive(null)}
              onClick={canClick(axis, onAxisClick) ? () => onAxisClick?.(axis.key) : undefined}
            />
          ))}
        </g>
      ) : null}
      {axes.map((axis, i) => {
        const place = labels[i]
        const unassessed = unassessedAt(series, i)
        const clickable = canClick(axis, onAxisClick)
        const on = axis.key === active
        const [mx, my] = at(i, RADIUS + 7)
        const { hit } = place
        const interactive = ui
          ? {
              ref: (el: SVGGElement | null) => ui.register(axis.key, el),
              tabIndex: axis.key === ui.tabKey ? 0 : -1,
              role: clickable ? 'button' : 'group',
              'aria-label': `${axis.code} ${axis.name}`,
              'aria-describedby': on ? ui.tooltipId : undefined,
              onFocus: () => ui.setActive(axis.key),
              onBlur: () => ui.setActive(null),
              onMouseEnter: () => ui.setActive(axis.key),
              onMouseLeave: () => ui.setActive(null),
              onKeyDown: (event: KeyboardEvent<SVGGElement>) => ui.onKeyDown(event, i),
              onClick: clickable ? () => onAxisClick?.(axis.key) : undefined,
            }
          : {}
        return (
          <g
            key={axis.key}
            data-axis={axis.key}
            data-active={on || undefined}
            className={ui ? cx(styles.axis, clickable && styles.clickable) : undefined}
            {...interactive}
          >
            {/* зона нажатия вокруг подписи; подсветка активной оси */}
            {ui || on ? (
              <rect
                x={hit.left}
                y={hit.top}
                width={hit.right - hit.left}
                height={hit.bottom - hit.top}
                rx={4}
                fill={theme.color(on ? 'sand-100' : 'white')}
                fillOpacity={on ? 1 : 0}
              />
            ) : null}
            {unassessed ? (
              <circle
                data-unassessed={axis.key}
                cx={mx}
                cy={my}
                r={3.5 * k}
                fill={theme.color('white')}
                stroke={theme.color('grey-500')}
                strokeWidth={1.25}
              />
            ) : null}
            <text
              x={place.x}
              y={place.baseline}
              textAnchor={place.anchor}
              fontFamily={theme.font}
              fontSize={place.size}
              fontWeight={theme.bold}
              fill={theme.color(unassessed ? 'grey-500' : 'ink-900')}
              textDecoration={on && clickable ? 'underline' : undefined}
            >
              {axis.code}
            </text>
          </g>
        )
      })}
    </>
  )
}

function Lines({
  lines,
  x,
  y,
  theme,
}: {
  lines: Array<{ text: string; bold?: boolean }>
  x: number
  y: number
  theme: ChartTheme
}) {
  return (
    <text x={x} y={y} textAnchor="start" fontFamily={theme.font} fontSize={FS.caption}>
      {lines.map((line, i) => (
        <tspan
          key={i}
          x={x}
          dy={i === 0 ? 0 : LINE_H}
          fontWeight={line.bold ? theme.bold : 400}
          fill={theme.color('ink-900')}
        >
          {line.text}
        </tspan>
      ))}
    </text>
  )
}

function Bars({
  axes,
  series,
  max,
  theme,
  format,
  onAxisClick,
}: Required<Pick<RadarSvgProps, 'axes' | 'series' | 'max' | 'theme'>> &
  Pick<RadarSvgProps, 'onAxisClick'> & { format: (v: number) => string }) {
  const rowH = series.length * B_BAR_H + 2 * B_ROW_PAD + LINE_H
  const height = barsHeight(axes, series.length)
  const x0 = B_LABEL_W
  const ticks = Array.from({ length: max + 1 }, (_, k) => k)
  return (
    <>
      {ticks.map((k) => {
        const x = x0 + (B_AREA * k) / max
        return (
          <g key={k}>
            <line
              x1={x}
              x2={x}
              y1={B_TOP - 6}
              y2={height - 8}
              stroke={theme.color(k === 0 ? 'grey-400' : 'grey-300')}
              strokeWidth={1}
            />
            <text
              x={x}
              y={B_TOP - 12}
              textAnchor="middle"
              fontFamily={theme.font}
              fontSize={FS.label}
              fill={theme.color('grey-500')}
            >
              {k}
            </text>
          </g>
        )
      })}
      {axes.map((axis, i) => {
        const top = B_TOP + i * rowH
        const clickable = canClick(axis, onAxisClick)
        const lines = [
          { text: axis.code, bold: true },
          ...wrap(axis.name, B_LABEL_W - 16, FS.caption, false, 2).map((text) => ({ text })),
        ]
        return (
          <g
            key={axis.key}
            data-axis={axis.key}
            className={clickable ? styles.clickable : undefined}
            onClick={clickable ? () => onAxisClick?.(axis.key) : undefined}
          >
            <title>{`${axis.code} ${axis.name}`}</title>
            <rect
              x={0}
              y={top}
              width={B_LABEL_W + B_AREA + B_VALUE_W}
              height={rowH}
              fill={theme.color('white')}
              fillOpacity={0}
            />
            <Lines lines={lines} x={0} y={top + B_ROW_PAD + FS.caption} theme={theme} />
            {unassessedAt(series, i) ? (
              <text
                x={x0 + 8}
                y={top + B_ROW_PAD + FS.caption}
                fontFamily={theme.font}
                fontSize={FS.caption}
                fill={theme.color('grey-500')}
              >
                {NOT_ASSESSED}
              </text>
            ) : null}
            {series.map((s, si) => {
              const v = s.values[i]
              if (isNull(v)) return null
              const tone = SERIES_TONES[si % SERIES_TONES.length]
              const y = top + B_ROW_PAD + si * B_BAR_H
              const w = (B_AREA * Math.max(0, Math.min(max, v))) / max
              return (
                <g key={s.name} data-point={axis.key}>
                  <rect
                    x={x0}
                    y={y}
                    width={w}
                    height={B_BAR_H - 2}
                    rx={3}
                    fill={theme.color(tone.fill)}
                    stroke={theme.color(si === 0 ? tone.stroke : 'grey-500')}
                    strokeWidth={1}
                    strokeDasharray={tone.dash}
                  />
                  <text
                    x={x0 + w + 6}
                    y={y + B_BAR_H - 3}
                    fontFamily={theme.font}
                    fontSize={FS.caption}
                    fontWeight={theme.bold}
                    fill={theme.color('ink-900')}
                  >
                    {format(v)}
                  </text>
                </g>
              )
            })}
          </g>
        )
      })}
    </>
  )
}

/**
 * «Чистый» SVG диаграммы (экран и PDF): паутинка, при < 3 осях — столбцы.
 * Цвета — только токены через тему (на экране var(), в PDF — разрешённые значения).
 */
export function RadarSvg({
  axes,
  series,
  max,
  min,
  zones,
  theme = screenTheme,
  formatValue = defaultFormat,
  onAxisClick,
  decorative,
  title = '',
  labelSize,
  labels: given,
  ui,
}: RadarSvgProps & { ui?: Interaction; labels?: readonly AxisLabel[] }) {
  const bars = axes.length < MIN_RADAR_AXES
  const codes = axes.map((a) => a.code).join('\u0000')
  // раскладка подписей — один раз на набор осей и кегль (экран передаёт готовую)
  const own = useMemo(
    () => (given || bars ? [] : labelLayout(codes.split('\u0000'), labelSize)),
    [given, bars, codes, labelSize],
  )
  const labels = given ?? own
  const { x, y, width, height } = radarFrame(axes, series.length, labels)
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={decorative ? undefined : styles.svg}
      width={decorative ? width : undefined}
      height={decorative ? height : undefined}
      viewBox={`${x} ${y} ${width} ${height}`}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : summaryOf(title, axes, series, formatValue)}
      data-view={bars ? 'bars' : 'radar'}
    >
      {bars ? (
        <Bars
          axes={axes}
          series={series}
          max={max}
          theme={theme}
          format={formatValue}
          onAxisClick={onAxisClick}
        />
      ) : (
        <Radar
          axes={axes}
          series={series}
          max={max}
          min={min}
          zones={zones}
          theme={theme}
          onAxisClick={onAxisClick}
          labels={labels}
          ui={ui}
        />
      )}
    </svg>
  )
}

export interface RadarChartProps extends Omit<RadarSvgProps, 'theme' | 'decorative'> {
  /** Заголовок: начало aria-label и подпись скрытой таблицы */
  title: string
  /** Подсвеченная ось (связь с таблицей на странице); без него — внутреннее состояние */
  activeKey?: string | null
  onActiveChange?: (key: string | null) => void
  /** Элементы справа в строке легенды (переключатели) */
  legendExtra?: ReactNode
}

const NEXT_KEYS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
}

function Tooltip({
  id,
  axis,
  index,
  series,
  format,
  clickable,
}: {
  id: string
  axis: RadarAxis
  index: number
  series: readonly RadarSeries[]
  format: (v: number) => string
  clickable: boolean
}) {
  return (
    <div id={id} role="tooltip" className={styles.tooltip}>
      <strong className={styles.tooltipTitle}>{`${axis.code} ${axis.name}`}</strong>
      {series.map((s) => {
        const v = s.values[index]
        return (
          <span key={s.name} className={styles.tooltipRow}>
            {series.length > 1 ? `${s.name}: ` : 'Значение: '}
            <b>{isNull(v) ? NOT_ASSESSED : format(v)}</b>
          </span>
        )
      })}
      {axis.note ? <span className={styles.tooltipNote}>{axis.note}</span> : null}
      {clickable ? <span className={styles.tooltipNote}>Клик или Enter — подпроцессы</span> : null}
    </div>
  )
}

/**
 * Паутинка значений по осям: шкала 0..max, один или два ряда, null — «не оценено».
 * На осях — коды; полное название — в подсказке при наведении или фокусе оси.
 * Доступность: role="img" с aria-label по всем значениям, скрытая таблица для скринридера,
 * оси фокусируются (стрелки — соседняя ось, Enter — проваливание).
 */
export function RadarChart(props: RadarChartProps) {
  const {
    axes,
    series,
    title,
    zones,
    formatValue = defaultFormat,
    activeKey,
    onActiveChange,
    onAxisClick,
    legendExtra,
  } = props
  const tooltipId = useId()
  const [ownActive, setOwnActive] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const nodes = useRef(new Map<string, SVGGElement>())
  const [stageWidth, stageRef] = useElementWidth()
  const labelSize = screenLabelSize(axes.length, stageWidth)
  const codes = axes.map((a) => a.code).join('\u0000')
  const radar = axes.length >= MIN_RADAR_AXES
  // раскладка подписей — один раз за рендер: для SVG, рамки и подсказки
  const labels = useMemo(
    () => (radar ? labelLayout(codes.split('\u0000'), labelSize) : []),
    [radar, codes, labelSize],
  )
  // телефон: на паутинке — только коды осей, расшифровка — списком под ней
  const narrow = usePhoneLayout()
  if (axes.length === 0) return <p className={styles.empty}>Нет данных для диаграммы.</p>

  const active = activeKey !== undefined ? activeKey : ownActive
  const setActive = (key: string | null) => {
    setOwnActive(key)
    onActiveChange?.(key)
  }
  const tabKey = axes.some((a) => a.key === focusKey) ? (focusKey as string) : axes[0].key
  const ui: Interaction = {
    active,
    tabKey,
    tooltipId,
    setActive: (key) => {
      if (key) setFocusKey(key)
      setActive(key)
    },
    register: (key, el) => {
      if (el) nodes.current.set(key, el)
      else nodes.current.delete(key)
    },
    onKeyDown: (event, index) => {
      const axis = axes[index]
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (canClick(axis, onAxisClick)) onAxisClick?.(axis.key)
        return
      }
      let next: number | null = null
      if (event.key in NEXT_KEYS) next = (index + NEXT_KEYS[event.key] + axes.length) % axes.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = axes.length - 1
      if (next === null) return
      event.preventDefault()
      const key = axes[next].key
      setFocusKey(key)
      nodes.current.get(key)?.focus()
    },
  }

  const activeIndex = axes.findIndex((a) => a.key === active)
  const hasUnassessed = radar && axes.some((_, i) => unassessedAt(series, i))
  const view = radarFrame(axes, series.length, labels)
  const place = radar && activeIndex >= 0 ? labels[activeIndex] : null
  const pct = (v: number, from: number, size: number) => ((v - from) / size) * 100

  return (
    <figure className={styles.figure}>
      <figcaption className={styles.legend}>
        <span className={styles.legendItems}>
          {series.map((s, i) => (
            <span key={s.name} className={styles.legendItem} data-tone={i}>
              {s.name}
            </span>
          ))}
          {radar && zones
            ? zones.map((zone) => (
                <span
                  key={zone.label}
                  className={styles.zoneItem}
                  style={{
                    ['--swatch-fill' as string]: `var(--${zone.fill})`,
                    ['--swatch-stroke' as string]: `var(--${zone.stroke})`,
                  }}
                >
                  {zone.label}
                </span>
              ))
            : null}
          {hasUnassessed ? <span className={styles.hollowItem}>{NOT_ASSESSED}</span> : null}
        </span>
        {legendExtra}
      </figcaption>
      <div ref={stageRef} className={styles.stage}>
        <RadarSvg
          {...props}
          labelSize={labelSize}
          labels={radar ? labels : undefined}
          ui={radar ? ui : undefined}
        />
        {place ? (
          <div
            className={styles.tooltipAnchor}
            data-side={place.sin < 0 ? 'top' : 'bottom'}
            style={{
              left: `${pct(place.x, view.x, view.width)}%`,
              top: `${pct(place.y, view.y, view.height)}%`,
              ['--shift' as string]: `${-pct(place.x, view.x, view.width)}%`,
            }}
          >
            <Tooltip
              id={tooltipId}
              axis={axes[activeIndex]}
              index={activeIndex}
              series={series}
              format={formatValue}
              clickable={canClick(axes[activeIndex], onAxisClick)}
            />
          </div>
        ) : null}
      </div>
      {radar && narrow ? (
        <ol className={styles.axisList} aria-label="Оси диаграммы">
          {axes.map((axis) => (
            <li key={axis.key} data-active={axis.key === active || undefined}>
              <span className={styles.axisCode}>{axis.code}</span>
              {axis.name}
            </li>
          ))}
        </ol>
      ) : null}
      {/* обёртка: таблица шире 1 px не растягивает документ (абсолютная таблица — по контенту) */}
      <div className={styles.srOnly}>
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">Ось</th>
              {series.map((s) => (
                <th key={s.name} scope="col">
                  {s.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {axes.map((axis, i) => (
              <tr key={axis.key}>
                <th scope="row">{`${axis.code} ${axis.name}`}</th>
                {series.map((s) => {
                  const v = s.values[i]
                  return <td key={s.name}>{isNull(v) ? NOT_ASSESSED : formatValue(v)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  )
}

/**
 * Ширина элемента (ResizeObserver) через callback ref: подключается и тогда, когда элемент
 * появляется не в первом рендере (данные пришли после пустого состояния). Без ResizeObserver
 * (jsdom) — null.
 */
function useElementWidth(): [number | null, (el: HTMLElement | null) => void] {
  const [width, setWidth] = useState<number | null>(null)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el || typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry.contentRect.width / 8) * 8),
    )
    observer.current.observe(el)
  }, [])
  return [width, ref]
}
