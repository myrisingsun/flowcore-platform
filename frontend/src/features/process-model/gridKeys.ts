/**
 * Стрелки внутри сетки «Этапы и гейты» и матрицы RACI (спринт 62, ADR-47, ADR-48). Чистая функция:
 * остановки описаны местами в сетке, а не элементами страницы.
 */

export interface Stop {
  /** строка сетки: у неё одна подпись и одна или несколько линий карточек */
  row: number
  /** линия сверху вниз */
  line: number
  /** столбцы от 0; -1 — подпись строки */
  from: number
  to: number
}

export const MOVE_KEYS: ReadonlySet<string> = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
])

const LABEL = -1

/**
 * Куда перейти из остановки `at`; null — некуда. `stops` — сверху вниз и слева направо. Вверх и вниз —
 * ближайшая линия, где занят тот же столбец; `drift` — если такой нет, ближайшее место соседней линии.
 */
export function nextStop(
  stops: readonly Stop[],
  at: number,
  key: string,
  { ctrl, drift }: { ctrl: boolean; drift: boolean },
): number | null {
  const cur = stops[at]
  if (!cur) return null
  const all = stops.map((_, i) => i)
  const line = all.filter((i) => stops[i].line === cur.line)
  if (key === 'Home') return (ctrl ? all : line)[0]
  if (key === 'End') return (ctrl ? all : line).at(-1)!
  if (key === 'ArrowRight') return line[line.indexOf(at) + 1] ?? null
  if (key === 'ArrowLeft') {
    const own = all.find((i) => stops[i].row === cur.row && stops[i].from === LABEL)
    return line[line.indexOf(at) - 1] ?? (own === at ? null : (own ?? null))
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null

  const step = key === 'ArrowDown' ? 1 : -1
  const away = (i: number) => (stops[i].line - cur.line) * step
  const ahead = all.filter((i) => away(i) > 0)
  const middle = (s: Stop) => (s.from + s.to) / 2
  /** ближайшая линия из `list`, в ней — ближайшее по столбцу */
  const nearest = (list: number[]) =>
    list.reduce<number | null>((best, i) => {
      if (best === null) return i
      const lines = away(i) - away(best)
      const columns =
        Math.abs(middle(stops[i]) - middle(cur)) - Math.abs(middle(stops[best]) - middle(cur))
      return lines < 0 || (lines === 0 && columns < 0) ? i : best
    }, null)
  const same = nearest(ahead.filter((i) => stops[i].from <= cur.to && cur.from <= stops[i].to))
  if (same !== null || !drift) return same
  return nearest(ahead.filter((i) => stops[i].from !== LABEL)) ?? nearest(ahead)
}
