import type { RiskHeatmap } from '../../../api/riskAnalytics'

/** Размеры SVG тепловой карты (px): ячейка, шаг, подписи осей. Радиус ячейки = --radius-small. */
export const HEAT = {
  axisW: 112,
  headH: 32,
  cell: 112,
  cellH: 76,
  gap: 4,
  titleH: 44,
  noteH: 16,
  legendH: 36,
  pad: 12,
  radius: 6,
  /** символов в строке пометки (≈ ширина сетки при 11 px) */
  noteChars: 104,
} as const

/** Строки пометок под заголовком: перенос по словам. */
export function wrapNotes(notes: string[], width: number = HEAT.noteChars): string[] {
  const lines: string[] = []
  for (const note of notes) {
    let line = ''
    for (const word of note.split(' ')) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line)
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) lines.push(line)
  }
  return lines
}

/** Высота шапки SVG: заголовок (PNG) и пометки среза. */
export const heatTop = (title: boolean, lines: number) =>
  (title ? HEAT.titleH : 0) + lines * HEAT.noteH + (lines ? 8 : 0)

export const heatSize = (title = true, lines = 0) => ({
  width: HEAT.axisW + 5 * (HEAT.cell + HEAT.gap) + 2 * HEAT.pad,
  height:
    heatTop(title, lines) + HEAT.headH + 5 * (HEAT.cellH + HEAT.gap) + HEAT.legendH + 2 * HEAT.pad,
})

/** Колонки — вероятность по рангу из ответа, строки — уровни 1→5 сверху вниз (как карта зон). */
export function heatAxes(data: RiskHeatmap) {
  const columns = [...data.probabilities]
    .sort((a, b) => a.rank - b.rank || a.code.localeCompare(b.code))
    .map((p) => p.code)
  const levels = [...data.levels].map((l) => l.level).sort((a, b) => a - b)
  return { columns, levels }
}

/**
 * Геометрия тепловой карты на экране (единицы viewBox): SVG растягивается по ширине карточки
 * (width 100%), размеры — только в viewBox. Широкий экран — как выгрузка (код, число, зона);
 * телефон — компактная сетка: код и число, зона — заливкой (подпись — в легенде и aria-label).
 */
export const HEAT_SCREEN = {
  wide: {
    compact: false,
    axisW: 112,
    headH: 32,
    cell: 112,
    cellH: 76,
    gap: 4,
    code: 12,
    count: 24,
  },
  compact: {
    compact: true,
    axisW: 28,
    headH: 28,
    cell: 56,
    cellH: 52,
    gap: 3,
    code: 14,
    count: 24,
  },
} as const

export type HeatGeometry = (typeof HEAT_SCREEN)[keyof typeof HEAT_SCREEN]

export function heatScreenLayout(g: HeatGeometry, columns = 5, rows = 5) {
  const width = g.axisW + columns * (g.cell + g.gap) - g.gap
  const height = g.headH + rows * (g.cellH + g.gap) - g.gap
  const cellAt = (col: number, row: number) => ({
    x: g.axisW + col * (g.cell + g.gap),
    y: g.headH + row * (g.cellH + g.gap),
    width: g.cell,
    height: g.cellH,
  })
  return { width, height, viewBox: `0 0 ${width} ${height}`, cellAt }
}
