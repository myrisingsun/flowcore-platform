import type { TreeBusinessUnit } from '../../src/api/reference'
import type {
  RiskAlias,
  RiskAssignment,
  RiskBrief,
  RiskLinkingReport,
  RiskPositionRef,
  RiskProcessPanel,
  RiskProcessProfile,
  RiskRelinkResult,
  RiskSlices,
  RiskVnd,
  RiskZoneCounts,
} from '../../src/api/riskLinking'

/**
 * Увязка S19 в формате ответов API (RiskPositionRefOut, RiskLinkingReportOut, …).
 * Только должности, коды и учётные записи — без ФИО (152-ФЗ).
 */

export function positionFixture(overrides: Partial<RiskPositionRef> = {}): RiskPositionRef {
  return {
    key: 'gd',
    name: 'Генеральный директор',
    department: 'Дирекция',
    block: null,
    subdivision_id: 20,
    subdivision: 'Дирекция',
    business_unit_id: 2,
    business_unit: 'Управление',
    in_structure: true,
    assigned: true,
    assignments: 1,
    assigned_since: '2026-09-01',
    ...overrides,
  }
}

export const GD = positionFixture()
export const CHIEF_ENGINEER = positionFixture({
  key: 'chief-engineer',
  name: 'Главный инженер',
  department: 'Служба главного инженера',
  subdivision_id: 10,
  subdivision: 'Служба главного инженера',
  business_unit_id: 1,
  business_unit: 'Эксплуатация',
  assigned: false,
  assignments: 0,
  assigned_since: null,
})

/** Оргструктура контура УК (GET /structure/tree): подразделения 10 и 20. */
export const MC_TREE: TreeBusinessUnit[] = [
  {
    business_unit: { id: 1, name: 'Эксплуатация' },
    fact_total: 1,
    subdivisions: [
      {
        id: 10,
        name: 'Служба главного инженера',
        fact_total: 1,
        positions: [
          {
            key: 'chief-engineer',
            name: 'Главный инженер',
            department: 'Служба главного инженера',
            block: null,
            calc_type: 'fixed',
            driver_code: null,
            fact: 1,
            norm_status: 'fixed',
            is_active: true,
          },
        ],
      },
    ],
  },
  {
    business_unit: { id: 2, name: 'Управление' },
    fact_total: 1,
    subdivisions: [
      {
        id: 20,
        name: 'Дирекция',
        fact_total: 1,
        positions: [
          {
            key: 'gd',
            name: 'Генеральный директор',
            department: 'Дирекция',
            block: null,
            calc_type: 'fixed',
            driver_code: null,
            fact: 1,
            norm_status: 'fixed',
            is_active: true,
          },
        ],
      },
    ],
  },
]

const zones = (overrides: Partial<RiskZoneCounts> = {}): RiskZoneCounts => ({
  green: 0,
  yellow: 0,
  orange: 0,
  red: 0,
  none: 0,
  ...overrides,
})

export function linkingReportFixture(
  overrides: Partial<RiskLinkingReport> = {},
): RiskLinkingReport {
  return {
    summary: {
      risks: 51,
      owners_linked: 0,
      owners_vacant: 0,
      rules: 17,
      rules_linked: 0,
      unmatched: { owners: 51, controls: 51, responders: 17, processes: 1, legal_entities: 1 },
      references: {
        mentions: 22,
        vnd_mentions: 19,
        process_mentions: 3,
        codes: 7,
        vnd_links: 13,
        vnd_codes: 6,
        process_links: 2,
        process_codes: 1,
        process_gaps: ['2.2.4'],
      },
    },
    owners: [
      {
        text: 'ГД',
        id: 'a1b2c3d4e5f60718',
        has_person_name: false,
        risks: ['R-01', 'R-02'],
        rules: [],
        ambiguous: false,
        candidates: [
          {
            key: 'gd',
            name: 'Генеральный директор',
            department: 'Дирекция',
            block: null,
            score: 0.9,
          },
        ],
      },
    ],
    controls: [
      {
        text: 'Служба контроля',
        id: 'b2c3d4e5f6071829',
        has_person_name: false,
        risks: ['R-03'],
        rules: [],
        ambiguous: true,
        candidates: [],
      },
    ],
    responders: [
      {
        text: 'Диспетчер',
        id: 'c3d4e5f60718293a',
        has_person_name: false,
        risks: [],
        rules: [3, 5],
        ambiguous: false,
        candidates: [],
      },
    ],
    external: [],
    processes: [{ number: '2.2.4', risks: ['R-05', 'R-07'] }],
    legal_entities: [
      {
        text: 'Объект-1',
        id: 'd4e5f60718293a4b',
        has_person_name: false,
        records: ['K-001'],
        risks: ['R-01'],
        candidates: [{ id: 5, name: 'ООО «Синт-Объект-1»', score: 0.8 }],
      },
    ],
    ...overrides,
  }
}

export function relinkFixture(overrides: Partial<RiskRelinkResult> = {}): RiskRelinkResult {
  return {
    owners: 2,
    controls: 0,
    rules: 0,
    legal_entities: 0,
    process_gaps: ['2.2.4'],
    unmatched: { owners: 49, controls: 51, responders: 17, processes: 1, legal_entities: 1 },
    moved: 0,
    alias: null,
    journal_entries: 3,
    ...overrides,
  }
}

export function aliasFixture(overrides: Partial<RiskAlias> = {}): RiskAlias {
  return {
    id: 1,
    kind: 'position',
    group_id: 'e5f60718293a4b5c',
    text: 'Генеральный директор УК',
    position_key: 'gd',
    position_name: 'Генеральный директор',
    external: false,
    legal_entity_id: null,
    legal_entity_name: null,
    created_at: '2026-10-15T09:00:00Z',
    ...overrides,
  }
}

export function processProfileFixture(
  overrides: Partial<RiskProcessProfile> = {},
): RiskProcessProfile {
  return {
    number: '2.2',
    name: 'Техническая эксплуатация',
    parent_number: '2',
    depth: 2,
    in_list: true,
    status: 'linked',
    direct_risks: 1,
    total: 3,
    zones: zones({ orange: 1, yellow: 2 }),
    avg_score: 7.3,
    max_score: 8,
    vacant_owners: 1,
    ...overrides,
  }
}

export const PROCESS_PROFILES: RiskProcessProfile[] = [
  processProfileFixture(),
  processProfileFixture({
    number: '2.2.1',
    name: 'Обслуживание инженерных систем',
    parent_number: '2.2',
    depth: 3,
    direct_risks: 2,
    total: 2,
    zones: zones({ yellow: 2 }),
    avg_score: 6,
    max_score: 6,
    vacant_owners: 0,
  }),
  processProfileFixture({
    number: '2.2.4',
    name: null,
    parent_number: '2.2',
    depth: 3,
    in_list: false,
    status: 'gap',
    direct_risks: 1,
    total: 1,
    zones: zones({ orange: 1 }),
    avg_score: 8,
    max_score: 8,
    vacant_owners: 1,
  }),
]

export function briefFixture(code: string, overrides: Partial<RiskBrief> = {}): RiskBrief {
  return {
    code,
    name: `Риск ${code}: сбой в эксплуатации объекта`,
    priority_code: 'B3',
    score: 6,
    zone_code: 'yellow',
    zone_name: null,
    zone_color: null,
    owner_text: 'Главный инженер',
    owner_position: CHIEF_ENGINEER,
    owner_vacant: true,
    process_numbers: ['2.2.1'],
    ...overrides,
  }
}

export function processPanelFixture(descendants: boolean): RiskProcessPanel {
  const risks = descendants
    ? [
        briefFixture('R-05', { priority_code: 'B4', score: 8, zone_code: 'orange' }),
        briefFixture('R-02', { owner_position: GD, owner_vacant: false }),
        briefFixture('R-03'),
      ]
    : [briefFixture('R-05', { priority_code: 'B4', score: 8, zone_code: 'orange' })]
  return {
    number: '2.2',
    name: 'Техническая эксплуатация',
    in_list: true,
    status: 'linked',
    descendants,
    profile: {
      total: risks.length,
      zones: descendants ? zones({ orange: 1, yellow: 2 }) : zones({ orange: 1 }),
      avg_score: descendants ? 6.7 : 8,
      max_score: 8,
      vacant_owners: descendants ? 2 : 1,
    },
    top: risks.slice(0, 5),
    risks,
  }
}

/** Срез по владельцам, свод: бизнес-юнит → подразделение → должность. */
export function slicesFixture(): RiskSlices {
  const node = (name: string, codes: string[], extra: Partial<RiskZoneCounts> = {}) => ({
    name,
    risk_codes: codes,
    total: codes.length,
    zones: zones(extra),
    avg_score: 6,
    max_score: 8,
    vacant_owners: 0,
  })
  return {
    role: 'owner',
    tree: 'summary',
    total: node('Все риски', ['R-01', 'R-02', 'R-03'], { yellow: 2, orange: 1 }),
    without_position: node('Без должности', ['R-03'], { yellow: 1 }),
    nodes: [
      {
        ...node('Управление', ['R-01', 'R-02'], { yellow: 1, orange: 1 }),
        children: [
          {
            ...node('Дирекция', ['R-01', 'R-02'], { yellow: 1, orange: 1 }),
            positions: [
              {
                ...node('Генеральный директор', ['R-01', 'R-02'], { yellow: 1, orange: 1 }),
                key: 'gd',
                vacant: false,
              },
            ],
          },
        ],
      },
    ],
  }
}

export function vndFixture(overrides: Partial<RiskVnd> = {}): RiskVnd {
  return {
    id: 1,
    source_key: 'Р-2.1-01',
    code: 'Р-2.1-01',
    name: 'Регламент технической эксплуатации',
    status: 'referenced',
    process_number: '2.2.1',
    process_name: 'Обслуживание инженерных систем',
    process_status: 'linked',
    plan_no: null,
    purpose: null,
    responsible_text: 'Главный инженер',
    priority: null,
    risk_codes: ['R-01'],
    created_at: '2026-10-01T09:00:00Z',
    updated_at: '2026-10-01T09:00:00Z',
    ...overrides,
  }
}

export function assignmentFixture(overrides: Partial<RiskAssignment> = {}): RiskAssignment {
  return {
    id: 1,
    position_key: 'gd',
    position_name: 'Генеральный директор',
    department: 'Дирекция',
    source: 'org',
    started_on: '2026-09-01',
    ended_on: null,
    active: true,
    org_import_id: 3,
    org_row_id: 17,
    employee_code: 'T-0017',
    user_login: null,
    comment: null,
    created_at: '2026-09-01T09:00:00Z',
    updated_at: '2026-09-01T09:00:00Z',
    ...overrides,
  }
}
