import { MARKER } from './points'

/**
 * Маркер «⚠ N» неиспользуемых выходов процесса (спринт 43, ADR-33): подпись и геометрия. Чистые
 * функции; названий выходов здесь нет — только число.
 */

/** Подпись маркера для чтения с экрана: только число. */
export const unusedLabel = (count: number): string => `Неиспользуемых выходов: ${count}`

/**
 * Пути маркера в квадрате `MARKER` с левым верхним углом (`x`, `y`): треугольник, черта и точка
 * знака «!». Только пути: без `<marker>`, `var()` и символа «⚠» (его нет в шрифте PDF) — тот же
 * рисунок на экране, в легенде и PDF.
 */
export function unusedPaths(x: number, y: number): { frame: string; stem: string; dot: string } {
  const s = MARKER
  const c = x + s / 2
  return {
    frame: `M${c} ${y + 0.75} L${x + s - 0.6} ${y + s - 1} L${x + 0.6} ${y + s - 1} Z`,
    stem: `M${c} ${y + 4.2} V${y + 7.6}`,
    dot: `M${c - 0.6} ${y + 8.6} H${c + 0.6} V${y + 9.8} H${c - 0.6} Z`,
  }
}
