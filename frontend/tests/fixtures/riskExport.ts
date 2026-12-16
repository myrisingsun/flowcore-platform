import type { RiskReimport, RiskReimportApply, RiskReimportItem } from '../../src/api/riskExport'
import type { RiskSnapshotBrief } from '../../src/api/riskMatrix'
import type { TreeBusinessUnit } from '../../src/api/reference'

// Обезличенные данные выгрузки «v3+» и обратной загрузки (строго по схеме API).

export function snapshotBriefFixture(
  overrides: Partial<RiskSnapshotBrief> = {},
): RiskSnapshotBrief {
  return {
    id: 1,
    snapshot_date: '2026-09-30',
    kind: 'manual',
    version_id: 1,
    version_number: '1.0',
    created_at: '2026-09-30T09:00:00Z',
    created_by: 'admin',
    meeting_id: null,
    risks: 51,
    zones: { green: 10, yellow: 33, orange: 8, red: 0, none: 0 },
    ...overrides,
  }
}

function item(overrides: Partial<RiskReimportItem> & Pick<RiskReimportItem, 'id' | 'kind'>) {
  const base: RiskReimportItem = {
    id: overrides.id,
    kind: overrides.kind,
    label: '',
    risk_code: null,
    risk_codes: [],
    action_code: null,
    field: null,
    file_value: null,
    service_value: null,
    exported_value: null,
    assessment: null,
    conflict: false,
    service_changed_at: null,
    applicable: true,
    note: null,
  }
  return { ...base, ...overrides }
}

/** Дифф: оценка R-08, поле R-02 с конфликтом, статус R-03 (не применяется), новый риск, мероприятия. */
export function reimportFixture(overrides: Partial<RiskReimport> = {}): RiskReimport {
  return {
    id: 7,
    export_id: 3,
    file_name: 'матрица_v3+_правки.xlsx',
    created_at: '2026-10-17T10:00:00Z',
    uploaded_by: 'admin',
    exported_at: '2026-10-16T09:00:00Z',
    summary: {
      risks_new: 1,
      fields: 2,
      assessments: 1,
      actions_new: 1,
      actions_changed: 1,
      conflicts: 1,
      not_applicable: 1,
    },
    items: [
      item({
        id: 11,
        kind: 'assessment',
        label: 'Оценка',
        risk_code: 'R-08',
        file_value: '4; C',
        service_value: '3; C',
        exported_value: '3; C',
        assessment: {
          level: 4,
          probability_code: 'C',
          consequence_codes: ['FIN'],
          priority_code: 'C4',
          score: 12,
          zone_code: 'orange',
        },
      }),
      item({
        id: 12,
        kind: 'field',
        label: 'Сценарий',
        risk_code: 'R-02',
        field: 'scenario',
        file_value: 'Сценарий из файла',
        service_value: 'Сценарий, исправленный в сервисе',
        exported_value: 'Сценарий на момент выгрузки',
        conflict: true,
        service_changed_at: '2026-10-16T15:00:00Z',
      }),
      item({
        id: 13,
        kind: 'field',
        label: 'Статус',
        risk_code: 'R-03',
        field: 'status',
        file_value: 'Закрыт',
        service_value: 'Открыт',
        exported_value: 'Открыт',
        applicable: false,
        note: 'Статус риска меняется в карточке',
      }),
      item({
        id: 14,
        kind: 'risk_new',
        label: 'Отказ насосной станции',
        risk_code: 'R-52',
        file_value: 'Отказ насосной станции',
      }),
      item({
        id: 15,
        kind: 'action_field',
        label: 'Статус мероприятия',
        risk_codes: ['R-08'],
        action_code: 'M-004',
        field: 'status',
        file_value: 'В работе',
        service_value: 'Запланировано',
        exported_value: 'Запланировано',
      }),
      item({
        id: 16,
        kind: 'action_new',
        label: 'Проверить пломбы счётчиков',
        risk_codes: ['R-08'],
        file_value: 'Проверить пломбы счётчиков',
      }),
    ],
    warnings: ['Лист «История оценок» не читается при обратной загрузке'],
    applied_at: null,
    applied_by: null,
    applied: [],
    ...overrides,
  }
}

export function applyFixture(overrides: Partial<RiskReimportApply> = {}): RiskReimportApply {
  return {
    reimport_id: 7,
    applied: 4,
    risks_created: ['R-52'],
    fields: 0,
    assessments: 1,
    actions_created: ['M-021'],
    actions_changed: 1,
    journal_entries: 4,
    ...overrides,
  }
}

/** Оргструктура контура: должности для фильтра «Должность владельца». */
export const TREE: TreeBusinessUnit[] = [
  {
    business_unit: { id: 1, name: 'Эксплуатация' },
    fact_total: 3,
    subdivisions: [
      {
        id: 10,
        name: 'Служба главного инженера',
        fact_total: 3,
        positions: [
          {
            key: 'chief-engineer',
            name: 'Главный инженер',
            department: 'СГИ',
            block: null,
            calc_type: 'fixed',
            driver_code: null,
            fact: 1,
            norm_status: 'fixed',
            is_active: true,
          },
          {
            key: 'energy-engineer',
            name: 'Инженер-энергетик',
            department: 'СГИ',
            block: null,
            calc_type: 'driver',
            driver_code: 'D01',
            fact: 2,
            norm_status: 'input',
            is_active: true,
          },
        ],
      },
    ],
  },
]
