import { useLayoutEffect, useState } from 'react'
import { fmtDelta } from './format'
import styles from './Requests.module.css'

export interface BarDatum {
  name: string
  value: number
}

/** Ширина по умолчанию (до замера и без ResizeObserver, например в тестах). */
const DEFAULT_W = 684
const LABEL_W = 200
const VALUE_W = 64
const ROW_H = 32
const BAR_H = 18
/** Уже этого — подпись над столбцом, столбец во всю ширину (телефон). */
const STACK_BELOW = 480
/** Высота строки подписи в узком режиме. */
const LABEL_H = 18

/** Шаг округления замера: мелкие колебания ширины не вызывают перерисовку. */
const WIDTH_STEP = 8

/**
 * Ширина контейнера: SVG рисуется в масштабе 1:1, подписи не уменьшаются вместе с viewBox.
 * Callback ref — замер подключается и тогда, когда блок появился не в первом рендере
 * (сначала «Нет данных», потом диаграмма).
 */
function useWidth() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(DEFAULT_W)
  useLayoutEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const next = Math.floor(node.clientWidth / WIDTH_STEP) * WIDTH_STEP
      if (next > 0) setWidth(next)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return [setNode, width] as const
}

/** Столбчатая диаграмма (горизонтальные столбцы) на инлайн-SVG: подписи значений, aria-label. */
export function BarChart({ data, title }: { data: BarDatum[]; title: string }) {
  const [ref, width] = useWidth()
  if (data.length === 0) return <p className={styles.muted}>Нет данных для диаграммы.</p>
  const stacked = width < STACK_BELOW
  const max = Math.max(1, ...data.map((d) => Math.abs(d.value)))
  const negative = data.some((d) => d.value < 0)
  const labelW = stacked ? 0 : Math.min(LABEL_W, Math.round(width * 0.3))
  // Место под подписи значений: справа, а при отрицательных значениях — и слева от нуля.
  const barArea = Math.max(1, width - labelW - (negative ? 2 : 1) * VALUE_W)
  // Ноль сдвигается вправо только если есть отрицательные значения.
  const zeroX = labelW + (negative ? VALUE_W + barArea / 2 : 0)
  const scale = (negative ? barArea / 2 : barArea) / max
  const rowH = stacked ? LABEL_H + ROW_H : ROW_H
  const height = data.length * rowH + 8
  const summary = `${title}: ${data.map((d) => `${d.name} ${fmtDelta(d.value)}`).join('; ')}`

  return (
    <div ref={ref} className={styles.chartBox}>
      <svg
        className={styles.chart}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={summary}
      >
        <line className={styles.chartAxis} x1={zeroX} x2={zeroX} y1={0} y2={height} />
        {data.map((d, i) => {
          const y = 4 + i * rowH + (stacked ? LABEL_H : 0)
          const w = Math.abs(d.value) * scale
          const x = d.value < 0 ? zeroX - w : zeroX
          const valueX = d.value < 0 ? x - 6 : zeroX + w + 6
          return (
            <g key={d.name}>
              {stacked ? (
                <text className={styles.chartLabel} x={0} y={y - 6}>
                  <FitLabel name={d.name} width={width} />
                </text>
              ) : (
                <text className={styles.chartLabel} x={0} y={y + BAR_H - 4}>
                  <FitLabel name={d.name} width={labelW - 8} />
                </text>
              )}
              <rect
                className={d.value < 0 ? styles.barNeg : styles.barPos}
                x={x}
                y={y}
                width={w}
                height={BAR_H}
                rx={3}
              />
              <text
                className={styles.chartValue}
                x={valueX}
                y={y + BAR_H - 4}
                textAnchor={d.value < 0 ? 'end' : 'start'}
              >
                {fmtDelta(d.value)}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Подпись столбца: длинная — укорачивается с многоточием, полная — в подсказке. */
function FitLabel({ name, width }: { name: string; width: number }) {
  // Средняя ширина знака подписи (--fs-caption 12 px, Open Sans) ≈ 6,6 px.
  const fits = Math.max(4, Math.floor(width / 6.6))
  if (name.length <= fits) return <>{name}</>
  return (
    <>
      <title>{name}</title>
      {`${name.slice(0, fits - 1).trimEnd()}…`}
    </>
  )
}
