import type {
  RiskDashboard,
  RiskEntityProfile,
  RiskHeatCell,
  RiskHeatmap,
  RiskPivot,
  RiskSliceItem,
  RiskSliceList,
  RiskSnapshotCompare,
  SliceMode,
} from '../../src/api/riskAnalytics'
import type { RiskSnapshotBrief } from '../../src/api/riskMatrix'

/**
 * Срезы S21 в формате ответов API (RiskHeatmapOut, RiskPivotOut, …). Числа тепловой карты —
 * как у книги v3 (14 в A4, 9 в B3, 7 в A5 и C3; всего 51); тексты синтетические, без ФИО.
 */

const ZONES_OUT = [
  { code: 'green', name: 'Зелёная', color: null },
  { code: 'yellow', name: 'Жёлтая', color: null },
  { code: 'orange', name: 'Оранжевая', color: null },
  { code: 'red', name: 'Красная', color: null },
]

const RANK: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5 }

/** Зона ячейки синтетической карты: по баллу, A4/A5 — оранжевые. */
export function zoneOf(code: string): string {
  if (code === 'A4' || code === 'A5') return 'orange'
  const score = RANK[code[0]] * Number(code.slice(1))
  return score <= 2 ? 'green' : score <= 6 ? 'yellow' : score <= 12 ? 'orange' : 'red'
}

/** Распределение книги v3 по ячейкам: всего 51. */
export const V3_COUNTS: Record<string, number> = {
  A4: 14,
  B3: 9,
  A5: 7,
  C3: 7,
  B4: 5,
  B2: 4,
  C2: 3,
  D3: 2,
}

export const SNAPSHOTS: RiskSnapshotBrief[] = [
  {
    id: 2,
    snapshot_date: '2026-10-01',
    kind: 'committee',
    version_id: 1,
    version_number: '1.0',
    created_at: '2026-10-01T09:00:00Z',
    created_by: 'hr',
    meeting_id: 1,
    risks: 51,
    zones: { green: 0, yellow: 16, orange: 35, red: 0, none: 0 },
  },
  {
    id: 1,
    snapshot_date: '2026-09-03',
    kind: 'manual',
    version_id: 1,
    version_number: '1.0',
    created_at: '2026-09-03T09:00:00Z',
    created_by: 'hr',
    meeting_id: null,
    risks: 50,
    zones: { green: 0, yellow: 17, orange: 33, red: 0, none: 0 },
  },
]

function head(mode: SliceMode, snapshotIds: number[] = [], currentFields: string[] = []) {
  return {
    mode,
    snapshots: SNAPSHOTS.filter((s) => snapshotIds.includes(s.id)).map((s) => ({
      id: s.id,
      snapshot_date: s.snapshot_date,
      kind: s.kind,
      version_number: s.version_number,
    })),
    version_number: '1.0',
    zones: ZONES_OUT,
    current_fields: mode === 'snapshot' ? currentFields : [],
  }
}

const codes = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => `R-${String(from + i).padStart(2, '0')}`)

export function heatmapFixture(
  mode: SliceMode = 'current',
  counts: Record<string, number> = V3_COUNTS,
  snapshotIds: number[] = [],
): RiskHeatmap {
  const cells: RiskHeatCell[] = []
  let next = 1
  for (const level of [1, 2, 3, 4, 5])
    for (const p of ['A', 'B', 'C', 'D', 'E']) {
      const code = `${p}${level}`
      const count = counts[code] ?? 0
      cells.push({
        code,
        level,
        probability_code: p,
        zone_code: zoneOf(code),
        zone_name: null,
        zone_color: null,
        count,
        risk_codes: codes(next, count),
        cell: [`priority:${code}`],
        registry:
          mode === 'snapshot'
            ? null
            : { [mode === 'target' ? 'target_priority' : 'priority']: [code] },
      })
      next += count
    }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return {
    ...head(mode, snapshotIds),
    total,
    outside: 0,
    probabilities: ['A', 'B', 'C', 'D', 'E'].map((code) => ({
      code,
      rank: RANK[code],
      definition: null,
    })),
    levels: [1, 2, 3, 4, 5].map((level) => ({ level, name: null })),
    cells,
  }
}

const measures = (count: number, orange: number, avg: number | null = 6.5) => ({
  count,
  avg_score: avg,
  max_score: count ? 10 : null,
  orange,
  red: 0,
  overdue_actions: 1,
})

/** «Категория × зона»: Операционный — 30 (жёлтых 16, оранжевых 14), Финансовый — 21 (= V3_COUNTS). */
export function pivotFixture(): RiskPivot {
  const drill = (cell: string[], registry: Record<string, string[]> | null) => ({ cell, registry })
  return {
    ...head('current'),
    rows_dim: 'category',
    cols_dim: 'zone',
    rows: [
      { key: '11', label: 'Операционный' },
      { key: '12', label: 'Финансовый' },
    ],
    cols: [
      { key: 'yellow', label: 'Жёлтая' },
      { key: 'orange', label: 'Оранжевая' },
    ],
    cells: [
      {
        row: '11',
        col: 'yellow',
        ...measures(16, 0),
        ...drill(['category:11', 'zone:yellow'], { category_id: ['11'], zone: ['yellow'] }),
      },
      {
        row: '11',
        col: 'orange',
        ...measures(14, 14, 9.3),
        ...drill(['category:11', 'zone:orange'], { category_id: ['11'], zone: ['orange'] }),
      },
      {
        row: '12',
        col: 'orange',
        ...measures(21, 21, 8),
        ...drill(['category:12', 'zone:orange'], null),
      },
    ],
    row_totals: [
      { key: '11', ...measures(30, 14), ...drill(['category:11'], { category_id: ['11'] }) },
      { key: '12', ...measures(21, 21), ...drill(['category:12'], { category_id: ['12'] }) },
    ],
    col_totals: [
      { key: 'yellow', ...measures(16, 0), ...drill(['zone:yellow'], { zone: ['yellow'] }) },
      { key: 'orange', ...measures(35, 35), ...drill(['zone:orange'], { zone: ['orange'] }) },
    ],
    total: { ...measures(51, 35), ...drill([], {}) },
  }
}

export function sliceItem(n: number, overrides: Partial<RiskSliceItem> = {}): RiskSliceItem {
  const code = `R-${String(n).padStart(2, '0')}`
  return {
    id: code,
    code,
    name: `Риск ${n}: сбой в эксплуатации объекта`,
    snapshot_id: null,
    snapshot_date: null,
    category: 'Операционный',
    source: 'Эксплуатация',
    status: 'Открыт',
    owner: 'Генеральный директор',
    owner_position_key: 'gd',
    priority_code: 'A4',
    score: 4,
    zone_code: 'orange',
    zone_name: 'Оранжевая',
    zone_color: null,
    overdue_actions: 0,
    applies: 'all',
    ...overrides,
  }
}

export function sliceListFixture(
  items: RiskSliceItem[],
  mode: SliceMode = 'current',
  total = items.length,
): RiskSliceList {
  return { ...head(mode, mode === 'snapshot' ? [2] : [], ['overdue_actions']), total, items }
}

export function dashboardFixture(): RiskDashboard {
  return {
    ...head('current'),
    total: 51,
    by_zone: { green: 0, yellow: 16, orange: 35, red: 0, none: 0 },
    no_plan: 3,
    no_plan_drill: { cell: ['actions:no_plan'], registry: { no_plan: ['true'] } },
    overdue_actions: 4,
    risks_with_flags: 5,
    open_flags: 7,
    open_questions: 2,
    top: Array.from({ length: 10 }, (_, i) =>
      sliceItem(i + 1, { score: 20 - i, priority_code: 'D5', zone_code: 'red' }),
    ),
    owners: [
      {
        key: 'p:0a1b2c3d4e5f6071',
        label: 'Генеральный директор',
        position_key: 'gd',
        count: 19,
        share: 19 / 51,
        cell: ['owner:p:0a1b2c3d4e5f6071'],
        registry: { owner_position_key: ['gd'] },
      },
      {
        key: 't:9f2c4a1b7d3e5f60',
        label: 'Технический директор',
        position_key: null,
        count: 12,
        share: 12 / 51,
        cell: ['owner:t:9f2c4a1b7d3e5f60'],
        registry: null,
      },
    ],
    execution: Array.from({ length: 12 }, (_, i) => {
      const month = i + 1
      return {
        month: `2026-${String(month).padStart(2, '0')}`,
        done: month === 10 ? 6 : 1,
        confirmed: month === 10 ? 4 : 0,
        overdue: month === 9 ? 3 : 0,
      }
    }),
  }
}

const brief = (s: RiskSnapshotBrief) => ({
  id: s.id,
  snapshot_date: s.snapshot_date,
  kind: s.kind,
  version_number: s.version_number,
  risks: s.risks,
})

const ZONE_CODES = ['green', 'yellow', 'orange', 'red'] as const

/** Сравнение снимков: a=b — пустой дифф; иначе один переход жёлтая → оранжевая и новый риск. */
export function compareFixture(a: number, b: number): RiskSnapshotCompare {
  const same = a === b
  const snapA = SNAPSHOTS.find((s) => s.id === a) ?? SNAPSHOTS[0]
  const snapB = SNAPSHOTS.find((s) => s.id === b) ?? SNAPSHOTS[0]
  // Снимок 2: жёлтых 16, оранжевых 35 (= V3_COUNTS); снимок 1: жёлтых 17, оранжевых 33.
  const diagonal: Record<string, number> = same
    ? { yellow: snapB.zones.yellow, orange: snapB.zones.orange }
    : { yellow: 16, orange: 33 }
  return {
    a: brief(snapA),
    b: brief(snapB),
    zones: [...ZONE_CODES],
    transitions: ZONE_CODES.flatMap((from) =>
      ZONE_CODES.map((to) => {
        let count = from === to ? (diagonal[from] ?? 0) : 0
        if (!same && from === 'yellow' && to === 'orange') count = 1
        return { from_zone: from, to_zone: to, count, risk_codes: codes(1, count) }
      }),
    ),
    new: same
      ? []
      : [
          {
            code: 'R-51',
            name: 'Риск 51: новый',
            a: null,
            b: { priority_code: 'B4', score: 8, zone_code: 'orange' },
            score_delta: null,
            change: 'новый',
          },
        ],
    closed: [],
    changes: same
      ? []
      : [
          {
            code: 'R-07',
            name: 'Риск 7: сбой в эксплуатации объекта',
            a: { priority_code: 'B3', score: 6, zone_code: 'yellow' },
            b: { priority_code: 'B4', score: 8, zone_code: 'orange' },
            score_delta: 2,
            change: 'зона выше',
          },
        ],
    unchanged: same ? snapB.risks : 49,
  }
}

export function entityProfileFixture(): RiskEntityProfile {
  return {
    total: 2,
    excluded: 49,
    zones: { green: 0, yellow: 1, orange: 1, red: 0, none: 0 },
    avg_score: 5,
    max_score: 6,
    orange: 1,
    red: 0,
    risks: [
      sliceItem(1, { applies: 'all' }),
      sliceItem(2, { applies: 'explicit', priority_code: 'B3', score: 6, zone_code: 'yellow' }),
    ],
    actions: {
      total: 3,
      by_status: {
        unassigned: 0,
        planned: 1,
        in_progress: 1,
        done: 1,
        confirmed: 0,
        cancelled: 0,
      },
      overdue: 1,
      metrics: {
        total: 3,
        on_time_share: 0.5,
        overdue: 1,
        without_responsible: 0,
        avg_transfers: 0.3,
      },
    },
    registry: { legal_entity_id: ['5'] },
    legal_entity: { id: 5, name: 'ООО «Синт-Объект-1»', is_active: true },
    objects: [],
  }
}
