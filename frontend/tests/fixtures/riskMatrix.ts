import type { RiskDictionaryItem } from '../../src/api/risk'
import type {
  RiskAssessment,
  RiskChecklistItem,
  RiskLegalEntity,
  RiskCard,
  RiskHints,
  RiskJournalEntry,
  RiskList,
  RiskMeeting,
  RiskMeetingDetail,
  RiskRecord,
  RiskRow,
} from '../../src/api/riskMatrix'

/**
 * Матрица рисков в формате ответов API S17 (RiskRowOut, RiskCardOut, …). Структура — как у
 * книги v3; тексты синтетические, владельцы — только должности (без ФИО).
 */

export const dict = (id: number, name: string, sort = id): RiskDictionaryItem => ({
  id,
  name,
  sort,
  is_active: true,
})

export const SOURCES = [dict(1, 'Эксплуатация'), dict(2, 'Договоры')]
export const CATEGORIES = [dict(11, 'Операционный'), dict(12, 'Финансовый')]
export const ORIGINS = [dict(21, 'Книга v3'), dict(22, 'Интерфейс')]
export const STATUSES = [
  dict(31, 'Открыт'),
  dict(32, 'В работе'),
  dict(33, 'Принят'),
  dict(34, 'Закрыт'),
]

/** Юрлица контура (GET /risk/legal-entities): УК и объектовые; одно — недействующее. */
export const LEGAL_ENTITIES: RiskLegalEntity[] = [
  { id: 4, name: 'ООО «Синт-Управляющая компания»', sort: 1, coefficient: null, is_active: true },
  { id: 5, name: 'ООО «Синт-Объект-1»', sort: 2, coefficient: 1, is_active: true },
  { id: 6, name: 'ООО «Синт-Объект-2»', sort: 3, coefficient: 1.5, is_active: true },
  { id: 7, name: 'ООО «Синт-Объект-архив»', sort: 4, coefficient: null, is_active: false },
]

export function checklistItemFixture(
  overrides: Partial<RiskChecklistItem> = {},
): RiskChecklistItem {
  return {
    id: 1,
    number: 1,
    grade_code: 'A',
    norm_term: '1 р. д.',
    area_id: 41,
    area: 'Безопасность',
    violation_group: 'Пломбы',
    violation: 'Нет пломб на щитах',
    category_id: 51,
    category: 'Техническая',
    legal_basis: null,
    update_note: null,
    risk_codes: ['R-03', 'R-44'],
    ...overrides,
  }
}

const ZONES: Record<string, string> = {
  A1: 'green',
  A2: 'green',
  B2: 'yellow',
  C2: 'yellow',
  A3: 'yellow',
  B3: 'yellow',
  B4: 'orange',
  C4: 'orange',
  A5: 'orange',
}

/** Код, балл и зона оценки «B4» (ранг A=1 … E=5). */
export function evalOf(code: string) {
  const probability = code[0]
  const level = Number(code.slice(1))
  return {
    level,
    probability_code: probability,
    priority_code: code,
    score: level * ('ABCDE'.indexOf(probability) + 1),
    zone_code: ZONES[code] ?? 'yellow',
    zone_name: null,
    zone_color: null,
  }
}

export function riskRowFixture(
  n: number,
  priority = 'B3',
  overrides: Partial<RiskRow> = {},
): RiskRow {
  const code = `R-${String(n).padStart(2, '0')}`
  return {
    id: n,
    code,
    sort: n,
    name: `Риск ${n}: сбой в эксплуатации объекта`,
    scenario: 'Синтетический сценарий',
    legal_basis: null,
    source: { id: 1, name: 'Эксплуатация' },
    category: { id: 11, name: 'Операционный' },
    origin: { id: 21, name: 'Книга v3' },
    status: { id: 31, name: 'Открыт' },
    status_kind: 'open',
    status_reason: null,
    consequence_codes: ['ОПЕР'],
    measures_text: 'Регламент; обход',
    owner_text: 'Генеральный директор',
    owner_position_key: null,
    control_text: 'Руководитель службы контроля',
    control_position_keys: [],
    owner_position: null,
    owner_vacant: false,
    owner_position_origin: null,
    control_positions_manual: [],
    control_positions_excluded: [],
    control_positions: [],
    process_numbers: [],
    oversight_text: null,
    kri_text: null,
    links_text: null,
    links_comment: null,
    current: {
      ...evalOf(priority),
      assessment_id: n,
      assessed_at: '2026-10-01T09:00:00Z',
      version_id: 1,
      version_number: '1.0',
    },
    target: {
      level: null,
      probability_code: null,
      priority_code: null,
      score: null,
      zone_code: null,
      due: null,
    },
    legal_entity_ids: [],
    flag_kinds: [],
    flag_count: 0,
    no_plan: false,
    plan_gaps: [],
    deleted: false,
    deleted_at: null,
    deleted_reason: null,
    updated_at: '2026-10-01T09:00:00Z',
    ...overrides,
  }
}

/** Реестр: n рисков, каждый третий — оранжевый (B4). */
export function riskListFixture(n = 6, filter?: (row: RiskRow) => boolean): RiskList {
  const items = Array.from({ length: n }, (_, i) =>
    riskRowFixture(i + 1, (i + 1) % 3 === 1 ? 'B4' : 'B3'),
  ).filter(filter ?? (() => true))
  return { total: items.length, items }
}

export function assessmentFixture(overrides: Partial<RiskAssessment> = {}): RiskAssessment {
  return {
    id: 1,
    assessed_at: '2026-10-01T09:00:00Z',
    assessed_by: 'admin',
    version_id: 1,
    version_number: '1.0',
    ...evalOf('B4'),
    consequence_codes: ['ОПЕР', 'ФИН'],
    justification: 'Оценка из книги v3',
    channel: 'file',
    ...overrides,
  }
}

export function riskCardFixture(overrides: Partial<RiskCard> = {}): RiskCard {
  const row = riskRowFixture(1, 'B4', {
    consequence_codes: ['ОПЕР', 'ФИН'],
    target: {
      level: 3,
      probability_code: 'A',
      priority_code: 'A3',
      score: 3,
      zone_code: 'yellow',
      due: '2026-12-31',
    },
    flag_kinds: ['clarify'],
    flag_count: 1,
  })
  return {
    ...row,
    history: [
      assessmentFixture({
        id: 2,
        assessed_at: '2026-10-10T09:00:00Z',
        version_id: 2,
        version_number: '1.1',
        channel: 'recalc',
        justification: 'Пересчёт по методологии v1.1',
      }),
      assessmentFixture(),
    ],
    decision_record: null,
    decision_meeting: null,
    deleted_by: null,
    actions: [
      {
        id: 1,
        code: 'M-0001',
        name: 'Регламент',
        status: 'planned',
        origin: 'registry_q',
        action_type: null,
        responsible_text: null,
        responsible_position_key: null,
        due_plan: null,
        overdue: false,
      },
    ],
    kri: [{ id: 1, name: 'Число инцидентов', formula: null, source: null, period: null, sort: 1 }],
    checklist_items: [
      { id: 1, number: 1, grade_code: 'A', area: 'Безопасность', violation: 'Нет пломб' },
    ],
    grade_rules: [{ rule_no: 2, grade_code: 'B', source: 'Обход', trigger: 'Замечание' }],
    processes: [{ number: '2.2.4', name: null, status: 'gap', origin: 'file' }],
    vnd: [],
    legal_entities: [],
    flags: [
      {
        id: 1,
        entity: 'risk',
        entity_key: 'R-01',
        field: 'owner',
        kind: 'clarify',
        text: '[уточнить владельца]',
        from_import: true,
        created_at: '2026-10-01T09:00:00Z',
        risk_code: 'R-01',
      },
    ],
    questions: [{ id: 1, number: 1, question: 'Кто владелец риска?', status: 'open' }],
    committee_records: [
      {
        id: 1,
        code: 'K-001',
        meeting_id: 1,
        event: 'Срыв пломб',
        status: 'В работе',
        priority_code: 'B4',
      },
    ],
    ...overrides,
  }
}

export function hintsFixture(preview: string | null = null): RiskHints {
  const types = [
    { code: 'ОПЕР', name: 'Операционные' },
    { code: 'ФИН', name: 'Финансовые' },
  ]
  return {
    version_id: 1,
    version_number: '1.0',
    types,
    levels: [1, 2, 3, 4, 5].map((level) => ({
      level,
      name: `Уровень ${level}`,
      criteria: types.map((t) => ({ type_code: t.code, text: `Критерий ${t.code}-${level}` })),
    })),
    fin_thresholds: [{ level: 4, min_rub: 10000000, max_rub: 40000000, text: '10–40 млн ₽' }],
    probability: ['A', 'B', 'C', 'D', 'E'].map((code, i) => ({
      code,
      rank: i + 1,
      definition: `Определение ${code}`,
      application_rule: null,
    })),
    preview: preview ? evalOf(preview) : null,
  }
}

export function journalFixture(): RiskJournalEntry[] {
  return [
    {
      id: 1,
      ts: '2026-10-10T09:00:00Z',
      user: 'admin',
      entity: 'risk',
      entity_key: 'R-01',
      field: 'owner',
      old_value: 'Финансовый директор',
      new_value: 'Генеральный директор',
      comment: null,
    },
  ]
}

export function meetingFixture(overrides: Partial<RiskMeeting> = {}): RiskMeeting {
  return {
    id: 1,
    meeting_date: '2026-09-03',
    protocol_ref: 'Протокол № 1',
    participants: 'Генеральный директор; финансовый директор',
    origin: 'import',
    snapshot_id: 1,
    snapshot_date: '2026-09-03',
    records: 1,
    created_at: '2026-10-01T09:00:00Z',
    ...overrides,
  }
}

export function recordFixture(overrides: Partial<RiskRecord> = {}): RiskRecord {
  return {
    id: 1,
    code: 'K-001',
    meeting_id: 1,
    meeting_date: '2026-09-03',
    protocol_ref: 'Протокол № 1',
    risk_code: 'R-01',
    risk_name: 'Риск 1: сбой в эксплуатации объекта',
    registered_on: '2026-09-01',
    registered_text: null,
    event: 'Срыв пломб',
    legal_entity_id: 5,
    legal_entity_text: null,
    legal_entity_name: 'ООО «Синт-Объект-1»',
    owner_text: 'Генеральный директор',
    priority_code: 'B4',
    zone_code: 'orange',
    status: 'В работе',
    plan_text: 'Реестр пломб',
    due_text: 'Октябрь',
    monthly_result: null,
    escalation: null,
    current_priority_code: 'B4',
    current_zone_code: 'orange',
    snapshot_priority_code: 'B4',
    snapshot_zone_code: 'orange',
    ...overrides,
  }
}

export function meetingDetailFixture(
  overrides: Partial<RiskMeetingDetail> = {},
): RiskMeetingDetail {
  return { ...meetingFixture(), items: [recordFixture()], ...overrides }
}
