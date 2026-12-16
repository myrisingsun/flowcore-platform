/** Типы, геометрия и подписи паутинки (общие для экрана и PDF). */

export interface RadarAxis {
  key: string
  /** Код оси (номер процесса) — единственная подпись на диаграмме */
  code: string
  /** Полное название: во всплывающей подсказке и в таблице */
  name: string
  /** Пояснение в подсказке (например, покрытие оценками) */
  note?: string
  /** Ось кликабельна (при заданном onAxisClick); по умолчанию — да */
  clickable?: boolean
}

export interface RadarSeries {
  name: string
  /** Значения по осям в том же порядке; null — не оценено (точка не рисуется) */
  values: ReadonlyArray<number | null>
}

/** Концентрическая зона шкалы: от предыдущей границы (или центра) до `to`. */
export interface RadarZone {
  to: number
  /** токен заливки */
  fill: string
  /** токен образца в легенде */
  stroke: string
  label: string
}

export const NOT_ASSESSED = 'не оценено'

/** Ниже этого числа осей паутинка не читается — показываем столбцы. */
export const MIN_RADAR_AXES = 3
/** Больше осей — подписи кодов меньшим кеглем. */
export const DENSE_AXES = 24

const num = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
export const defaultFormat = (value: number) => num.format(value)

// Геометрия паутинки (px viewBox): квадрат, подписи-коды — за внешним кольцом
export const R_SIZE = 760
export const CX = R_SIZE / 2
export const CY = R_SIZE / 2
export const RADIUS = 305
export const LABEL_GAP = 16
/** Подписи строк в столбчатом виде */
export const LINE_H = 15

// Геометрия столбчатого вида
export const B_LABEL_W = 240
export const B_AREA = 400
export const B_VALUE_W = 80
export const B_TOP = 28
export const B_BAR_H = 14
export const B_ROW_PAD = 12

/** Кегль кода оси: крупно, при > DENSE_AXES осей — меньше. */
export const codeSize = (n: number) => (n > DENSE_AXES ? 13 : 15)

export type Anchor = 'start' | 'middle' | 'end'

/** Положение подписи оси i из n на радиусе r: выравнивание по стороне. */
function placeAt(i: number, n: number, r: number, size: number) {
  const angle = -Math.PI / 2 + (2 * Math.PI * i) / n
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const x = CX + r * cos
  const y = CY + r * sin
  const anchor: Anchor = cos > 0.12 ? 'start' : cos < -0.12 ? 'end' : 'middle'
  // базовая линия: у верхних подписей — над точкой, у нижних — под ней, сбоку — по центру
  const baseline = y + size * 0.35 + sin * size * 0.55
  return { angle, cos, sin, x, y, r, baseline, anchor, size }
}

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export type AxisLabel = ReturnType<typeof placeAt> & {
  /** Рамка текста (оценка ширины по textWidth) */
  box: Box
  /** Зона нажатия: рамка с полями LABEL_PAD */
  hit: Box
}

/** Поля зоны нажатия подписи (в долях кегля). */
export const LABEL_PAD = 0.4
/** Ширина строки Open Sans, полужирный (как textWidth в orgchart/text). */
const boldWidth = (text: string, size: number) => text.length * size * 0.6

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

function labelAt(code: string, i: number, n: number, r: number, size: number): AxisLabel {
  const place = placeAt(i, n, r, size)
  const w = boldWidth(code, size)
  const left =
    place.anchor === 'start' ? place.x : place.anchor === 'end' ? place.x - w : place.x - w / 2
  const box = {
    left,
    top: place.baseline - size,
    right: left + w,
    bottom: place.baseline + size * 0.25,
  }
  const pad = size * LABEL_PAD
  const hit = {
    left: box.left - pad,
    top: box.top - pad,
    right: box.right + pad,
    bottom: box.bottom + pad,
  }
  return { ...place, box, hit }
}

/**
 * Раскладка подписей осей по окружности с учётом длины текста: подпись, чья зона нажатия
 * задевает уже размещённые, отодвигается наружу по своей оси (до 12 шагов по полкегля).
 */
export function labelLayout(codes: readonly string[], size = codeSize(codes.length)): AxisLabel[] {
  const n = codes.length
  const placed: AxisLabel[] = []
  codes.forEach((code, i) => {
    let r = RADIUS + LABEL_GAP
    let label = labelAt(code, i, n, r, size)
    for (let step = 0; step < 12 && placed.some((p) => overlaps(p.hit, label.hit)); step += 1) {
      r += size * 0.5
      label = labelAt(code, i, n, r, size)
    }
    placed.push(label)
  })
  return placed
}

/** Рамка паутинки вместе с подписями: квадрат R_SIZE, расширенный под выступающие подписи. */
export function radarBounds(labels: readonly AxisLabel[]) {
  const left = Math.min(0, ...labels.map((l) => Math.floor(l.hit.left)))
  const top = Math.min(0, ...labels.map((l) => Math.floor(l.hit.top)))
  const right = Math.max(R_SIZE, ...labels.map((l) => Math.ceil(l.hit.right)))
  const bottom = Math.max(R_SIZE, ...labels.map((l) => Math.ceil(l.hit.bottom)))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function summaryOf(
  title: string,
  axes: readonly RadarAxis[],
  series: readonly RadarSeries[],
  format: (value: number) => string = defaultFormat,
): string {
  const parts = axes.map((axis, i) => {
    const values = series.map((s) => {
      const v = s.values[i]
      const text = v === null || v === undefined ? NOT_ASSESSED : format(v)
      return series.length > 1 ? `${s.name} ${text}` : text
    })
    return `${axis.code} ${axis.name} — ${values.join(', ')}`
  })
  return `${title}: ${parts.join('; ')}`
}

export function barsHeight(axes: readonly RadarAxis[], seriesCount: number) {
  return B_TOP + axes.length * (seriesCount * B_BAR_H + 2 * B_ROW_PAD + LINE_H) + 8
}

/** Рамка диаграммы: паутинка — квадрат с выступающими подписями, столбцы — по числу осей. */
export function radarFrame(
  axes: readonly RadarAxis[],
  seriesCount: number,
  labels: readonly AxisLabel[],
) {
  if (axes.length < MIN_RADAR_AXES)
    return {
      x: 0,
      y: 0,
      width: B_LABEL_W + B_AREA + B_VALUE_W,
      height: barsHeight(axes, seriesCount),
    }
  return radarBounds(labels)
}

/** Размер viewBox (PDF): раскладка подписей кеглем по умолчанию или заданным. */
export function radarViewBox(axes: readonly RadarAxis[], seriesCount: number, labelSize?: number) {
  const labels =
    axes.length < MIN_RADAR_AXES
      ? []
      : labelLayout(
          axes.map((a) => a.code),
          labelSize,
        )
  return radarFrame(axes, seriesCount, labels)
}

/** Наименьший экранный кегль подписи оси, px (= --fs-caption). */
const MIN_LABEL_PX = 12

/**
 * Кегль подписей осей в единицах viewBox: на узкой сцене паутинка уменьшается вместе с
 * viewBox — кегль растёт, чтобы подпись оставалась не мельче MIN_LABEL_PX (у плотных
 * диаграмм — с ограничением, иначе подписи уходят далеко от колец).
 */
export function screenLabelSize(n: number, stageWidth: number | null): number {
  const base = codeSize(n)
  if (!stageWidth) return base
  const need = (MIN_LABEL_PX * R_SIZE) / stageWidth
  return Math.round(Math.min(Math.max(base, need), n > DENSE_AXES ? 22 : 34))
}
