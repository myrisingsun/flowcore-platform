/** Геометрия жестов холста (чистые функции): щипок двумя пальцами. */

export type Point = readonly [number, number]

export interface View {
  x: number
  y: number
  k: number
}

const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

/**
 * Трансформация после щипка: масштаб — отношение расстояний между пальцами, точка схемы под
 * серединой пальцев в начале жеста остаётся под их текущей серединой (сдвиг двумя пальцами).
 */
export function pinchTransform(
  start: View,
  from: readonly [Point, Point],
  to: readonly [Point, Point],
  clamp: (k: number) => number = (k) => k,
): View {
  const d0 = dist(from[0], from[1])
  const k = clamp(d0 > 0 ? (start.k * dist(to[0], to[1])) / d0 : start.k)
  const [mx0, my0] = mid(from[0], from[1])
  const [mx, my] = mid(to[0], to[1])
  // точка схемы под начальной серединой
  const px = (mx0 - start.x) / start.k
  const py = (my0 - start.y) / start.k
  return { x: mx - px * k, y: my - py * k, k }
}
