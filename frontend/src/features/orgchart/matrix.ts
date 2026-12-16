import type { OrgMatrixLink, OrgPositionRef } from '../../api/orgchart'
import { SIZE, type Layout, type LNode } from './layout'
import { sharesKey } from './model'

/** Линия матричного подчинения: пунктир `d` и стрелка `arrow` к матричному руководителю. */
export interface MatrixPath {
  id: string
  d: string
  arrow: string
}

/** Легенда линий схемы: на экране при включённом переключателе и в шапке листов PDF. */
export const MATRIX_LEGEND = 'сплошная — административное · пунктир — матричное'

/** Стрелка у цели: длина и половина ширины. */
const ARROW = { len: 8, half: 4 } as const
/**
 * Вынос контрольных точек скобки, когда концы в одном столбце: линия отходит вправо на ¾
 * выноса (12 px) — в промежуток между блоками (SIZE.colGap).
 */
const BRACKET = 16

/** В должности (по слитым ключам) есть ключ из `ref`: прямоугольник, руководитель блока. */
const isRef = (keys: string[] | undefined, ref: OrgPositionRef) =>
  !!keys && sharesKey(keys, ref.keys)

/**
 * Узел конца связи на холсте или листе: прямоугольник должности; иначе карточка блока, где
 * должность — руководитель (его прямоугольник скрыт); иначе карточка свёрнутого департамента
 * с этой должностью. null — конца нет (должность на другом листе или вне охвата).
 */
function endNode(layout: Layout, ref: OrgPositionRef): LNode | null {
  const { nodes } = layout
  return (
    nodes.find((n) => n.kind === 'position' && isRef(n.position?.keys, ref)) ??
    nodes.find((n) => n.kind === 'block' && isRef(n.block?.head?.keys, ref)) ??
    nodes.find(
      (n) =>
        n.kind === 'dept' &&
        n.collapsed &&
        !!n.dept?.blocks.some(
          (b) => isRef(b.head?.keys, ref) || b.positions.some((p) => isRef(p.keys, ref)),
        ),
    ) ??
    null
  )
}

/** Стрелка-треугольник с вершиной в (x, y); `dir` — направление линии у цели по X. */
const arrowAt = (x: number, y: number, dir: 1 | -1) =>
  `M${x},${y} L${x - dir * ARROW.len},${y - ARROW.half} L${x - dir * ARROW.len},${y + ARROW.half} Z`

/**
 * Кубическая кривая между серединами высоты узлов: от правого края источника к левому краю
 * цели (цель левее — от левого края к правому). Концы в одном столбце — скобкой справа, от
 * правого края к правому краю, чтобы линия не шла сквозь прямоугольники столбца.
 */
function curve(s: LNode, t: LNode): Omit<MatrixPath, 'id'> {
  const sy = s.y + s.h / 2
  const ty = t.y + t.h / 2
  if (s.x < t.x + t.w && t.x < s.x + s.w) {
    const [x1, x2] = [s.x + s.w, t.x + t.w]
    const bend = Math.max(x1, x2) + BRACKET
    return {
      d: `M${x1},${sy} C${bend},${sy} ${bend},${ty} ${x2},${ty}`,
      arrow: arrowAt(x2, ty, -1),
    }
  }
  const dir = t.x > s.x ? 1 : -1
  const x1 = dir > 0 ? s.x + s.w : s.x
  const x2 = dir > 0 ? t.x : t.x + t.w
  const k = dir * Math.max(SIZE.colGap, Math.abs(x2 - x1) / 2)
  return {
    d: `M${x1},${sy} C${x1 + k},${sy} ${x2 - k},${ty} ${x2},${ty}`,
    arrow: arrowAt(x2, ty, dir),
  }
}

/**
 * Пунктир матричного подчинения по готовой раскладке — отдельно от линий дерева
 * (`layout.links` не меняются). Линия рисуется, только если оба конца есть на холсте или
 * листе и это разные узлы.
 */
export function matrixPaths(layout: Layout, matrix: OrgMatrixLink[]): MatrixPath[] {
  const paths: MatrixPath[] = []
  for (const { source, target } of matrix) {
    const s = endNode(layout, source)
    const t = endNode(layout, target)
    if (!s || !t || s === t) continue
    paths.push({ id: `m:${source.key}>${target.key}`, ...curve(s, t) })
  }
  return paths
}
