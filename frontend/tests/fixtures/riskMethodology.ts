import type {
  RiskDictionaryItem,
  RiskImpact,
  RiskMapWarning,
  RiskVersion,
  RiskVersionBrief,
  RiskZoneMapCell,
} from '../../src/api/risk'

/**
 * Версия методологии в формате ответа GET /risk/methodology/versions/{id}
 * (RiskMethodologyVersionOut). Структура — как у книги v3 (5 типов × 5 уровней, A–E, 4 зоны,
 * грейды A/B/C, правила); тексты синтетические.
 */
const PROBABILITY = ['A', 'B', 'C', 'D', 'E'] as const
const TYPES = ['ОПЕР', 'ФИН', 'ПРАВ', 'РЕП', 'БЕЗ'] as const

/** Карта зон: строка — вероятность A…E, колонки — уровни 1…5 (монотонная, A5 — оранжевая, C2 — жёлтая). */
const MAP: Record<(typeof PROBABILITY)[number], string[]> = {
  A: ['green', 'green', 'yellow', 'yellow', 'orange'],
  B: ['green', 'yellow', 'yellow', 'orange', 'orange'],
  C: ['yellow', 'yellow', 'orange', 'orange', 'red'],
  D: ['yellow', 'orange', 'orange', 'red', 'red'],
  E: ['yellow', 'orange', 'red', 'red', 'red'],
}

export function zoneMapFixture(overrides: Record<string, string | null> = {}): RiskZoneMapCell[] {
  return PROBABILITY.flatMap((p) =>
    [1, 2, 3, 4, 5].map((level) => {
      const code = `${p}${level}`
      return {
        code,
        probability_code: p,
        level,
        zone_code: code in overrides ? overrides[code] : MAP[p][level - 1],
      }
    }),
  )
}

export function briefFixture(overrides: Partial<RiskVersionBrief> = {}): RiskVersionBrief {
  return {
    id: 1,
    number: '1.0',
    status: 'published',
    published_at: '2026-10-01',
    created_at: '2026-10-01T09:00:00Z',
    updated_at: '2026-10-01T09:00:00Z',
    comment: 'Импорт книги v3',
    protocol_ref: null,
    based_on_id: null,
    author: 'admin',
    ...overrides,
  }
}

export function versionFixture(
  overrides: Partial<RiskVersion> = {},
  map: Record<string, string | null> = {},
): RiskVersion {
  return {
    ...briefFixture(),
    passport: { Назначение: 'Синтетическая методология для тестов' },
    consequence_types: TYPES.map((code, i) => ({
      code,
      name: `Тип ${code}`,
      sort: i + 1,
      is_active: true,
    })),
    consequence_levels: [1, 2, 3, 4, 5].map((level) => ({ level, name: `Уровень ${level}` })),
    criteria: [1, 2, 3, 4, 5].flatMap((level) =>
      TYPES.map((type_code) => ({ level, type_code, text: `Критерий ${type_code}-${level}` })),
    ),
    fin_thresholds: [
      { level: 1, min_rub: null, max_rub: 1000000, text: 'до 1 млн ₽' },
      { level: 2, min_rub: 1000000, max_rub: 5000000, text: null },
      { level: 3, min_rub: 5000000, max_rub: 20000000, text: null },
      { level: 4, min_rub: 20000000, max_rub: 100000000, text: null },
      { level: 5, min_rub: 100000000, max_rub: null, text: 'свыше 100 млн ₽' },
    ],
    probability: PROBABILITY.map((code, i) => ({
      code,
      rank: i + 1,
      definition: `Определение ${code}`,
      application_rule: `Правило ${code}`,
    })),
    zones: [
      ['green', 'Зелёная — принять'],
      ['yellow', 'Жёлтая — мониторинг'],
      ['orange', 'Оранжевая — снижать'],
      ['red', 'Красная — немедленно'],
    ].map(([code, name], i) => ({
      code,
      name,
      strategy: `Стратегия зоны ${i + 1}`,
      owner_actions: `Действия владельца ${i + 1}`,
      report_period: i < 2 ? 'Ежеквартально' : 'Ежемесячно',
      color: null,
      sort: i,
      escalation_to: i >= 2 ? 'Комитет по рискам' : null,
      escalation_term: i >= 2 ? '5 р. д.' : null,
      requires_plan: i >= 2,
      requires_deadline: i >= 2,
      requires_control_confirmation: i === 3,
    })),
    zone_map: zoneMapFixture(map),
    grades: [
      {
        code: 'A',
        norm_term: '30 минут',
        norm_value: 30,
        norm_unit: 'minutes',
        description: 'Срочно',
        sort: 0,
      },
      {
        code: 'B',
        norm_term: '1 р. д.',
        norm_value: 1,
        norm_unit: 'work_days',
        description: null,
        sort: 1,
      },
      { code: 'C', norm_term: null, norm_value: null, norm_unit: null, description: null, sort: 2 },
    ],
    rules: Array.from({ length: 17 }, (_, i) => ({
      source: `Источник ${i + 1}`,
      trigger: `Триггер ${i + 1}`,
      grade_code: ['A', 'B', 'C'][i % 3],
      norm_term: null,
      responders_text: 'Руководитель направления',
      action: 'Зафиксировать и сообщить',
      recorded_in: 'Реестр рисков',
      sort: i + 1,
    })),
    rating: { rating_base: 10, rating_divisor: 3, object_coefficients: { 'Объект 1': 1.5 } },
    warnings: [],
    ...overrides,
  }
}

export const draftFixture = (overrides: Partial<RiskVersion> = {}) =>
  versionFixture({
    id: 2,
    number: '1.1',
    status: 'draft',
    published_at: null,
    comment: null,
    based_on_id: 1,
    ...overrides,
  })

export const NON_MONOTONIC: RiskMapWarning = {
  kind: 'non_monotonic',
  cell: 'B2',
  message: 'Зона понижается с ростом уровня последствий: B2 → B3',
}

export function impactFixture(overrides: Partial<RiskImpact> = {}): RiskImpact {
  return {
    version_id: 2,
    active_version_id: 1,
    total: 51,
    changed: 1,
    zone_changed: 1,
    rows: [
      {
        risk_id: 3,
        risk: 'R-03',
        name: 'Срыв сроков подрядчиком',
        old_code: 'C2',
        old_score: 6,
        old_zone: 'yellow',
        new_code: 'C2',
        new_score: 6,
        new_zone: 'orange',
        zone_changed: true,
      },
    ],
    ...overrides,
  }
}

export const dictionaryFixture = (): RiskDictionaryItem[] => [
  { id: 11, name: 'Подрядчики', sort: 1, is_active: true },
  { id: 12, name: 'Регуляторы', sort: 2, is_active: true },
]
