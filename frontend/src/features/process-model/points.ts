import type { ControlPoint, ControlPointKind, ProcessPoint } from '../../api/processModel'

/**
 * Контрольные точки процессной модели (спринт 38, ADR-28): вид точки словами, геометрия маркера
 * и выборки по привязкам. Чистые функции; названия, описания и примечания точек — свободные
 * тексты (могут содержать ФИО): здесь они не читаются, в адрес страницы идёт только id точки.
 */

export const KIND_LABELS: Record<ControlPointKind, string> = {
  milestone: 'Веха',
  control: 'Контроль',
  decision: 'Решение',
}

/** Порядок видов: в узле схемы, легенде и списке выбора вида. */
export const KIND_ORDER: readonly ControlPointKind[] = ['milestone', 'control', 'decision']

export const KIND_OPTIONS = KIND_ORDER.map((value) => ({ value, label: KIND_LABELS[value] }))

/** Сторона квадрата маркера, px. */
export const MARKER = 12

/**
 * Маркер вида в квадрате `MARKER` с левым верхним углом (`x`, `y`): флажок — веха, круг —
 * контроль, ромб — решение. `stem` — древко флажка (только линия), `shape` — фигура (заливка и
 * рамка). Только пути: без `<marker>` и `var()` — тот же рисунок на экране и в PDF.
 */
export function markerPaths(
  kind: ControlPointKind,
  x: number,
  y: number,
): { shape: string; stem: string | null } {
  const s = MARKER
  switch (kind) {
    case 'milestone':
      return {
        stem: `M${x + 2} ${y + 0.5} V${y + s}`,
        shape: `M${x + 2.5} ${y + 0.5} L${x + s - 0.5} ${y + 3.75} L${x + 2.5} ${y + 7} Z`,
      }
    case 'control': {
      const r = s / 2 - 1
      return {
        stem: null,
        shape: `M${x + 1} ${y + s / 2} a${r} ${r} 0 1 0 ${2 * r} 0 a${r} ${r} 0 1 0 ${-2 * r} 0 Z`,
      }
    }
    case 'decision':
      return {
        stem: null,
        shape: `M${x + s / 2} ${y + 0.5} L${x + s - 0.5} ${y + s / 2} L${x + s / 2} ${y + s - 0.5} L${x + 0.5} ${y + s / 2} Z`,
      }
  }
}

/** Номера процессов, у которых стоит точка `id` («разрывы» — без процесса — не входят). */
export function pointProcessNumbers(links: readonly ProcessPoint[], id: number): Set<string> {
  return new Set(
    links
      .filter((l) => l.control_point_id === id && !l.process_missing)
      .map((l) => l.process_number),
  )
}

/**
 * Ответственный за точку у процесса: «должность — ФИО» по текущей оргструктуре (как владелец
 * процесса, ADR-28; только в тексте панелей и карточки), иначе подпись должности; владелец
 * процесса, когда должность не указана.
 */
export function responsibleText(link: ProcessPoint): string {
  if (!link.responsible_key) return 'Ответственный — владелец процесса'
  return `Ответственный: ${link.responsible_text ?? link.responsible ?? 'должности нет в оргструктуре'}`
}

/** Точки справочника по id. */
export const pointsById = (points: readonly ControlPoint[]): Map<number, ControlPoint> =>
  new Map(points.map((p) => [p.id, p]))
