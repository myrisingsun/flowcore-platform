import type { RiskImport, RiskImportReport, RiskSheetReport } from '../../src/api/risk'

const sheet = (
  n: number,
  title: string,
  object: string,
  loaded: number,
  changed = 0,
): RiskSheetReport => ({
  sheet: n,
  title,
  object,
  loaded,
  new: loaded - changed,
  changed,
  unchanged: 0,
  missing: 0,
  details: {
    new: [],
    changed: changed > 0 ? ['R-03', 'R-21'].slice(0, changed) : [],
    missing: [],
  },
})

/** Отчёт импорта книги v3 (обезличенный) в формате ответа API: счётчики — как у реальной книги, тексты — синтетические. */
export function riskReportFixture(overrides: Partial<RiskImportReport> = {}): RiskImportReport {
  return {
    sheets: [
      sheet(0, '0. Читать первым', 'methodology', 1),
      sheet(1, '1. Карта определения', 'probability_scale', 5),
      sheet(2, '2. Приоритет и стратегия', 'zone_map', 25),
      sheet(3, '3. Реестр рисков', 'risks', 51, 2),
      sheet(3, '3. Реестр рисков', 'actions', 212),
      sheet(3, '3. Реестр рисков', 'kri', 113),
      sheet(5, '5. Грейды — источники', 'grade_rules', 17),
      sheet(6, '6. Объектовый чек-лист', 'checklist_items', 175),
      sheet(8, '8. Реестр комитета', 'committee_records', 7),
      sheet(9, '9. План разработки', 'actions', 20),
      sheet(10, '10. Вопросы', 'calibration_questions', 12),
    ],
    unmatched: {
      owners: [{ risk: 'R-07', text: 'Руководитель сервиса объектов' }],
      controls: [{ risk: 'R-12', text: 'Служба внутреннего аудита' }],
      processes: [
        { risk: 'R-03', text: 'УК 9.9.1' },
        { risk: 'R-21', text: 'УК 9.9.2' },
      ],
      legal_entities: [{ risk: null, text: 'ООО «Тестовое юрлицо»' }],
      responders: [{ risk: null, text: 'Диспетчер объекта', rule: 3 }],
    },
    flags: { total: 24, by_type: { clarify: 20, gap: 2, mismatch: 2 } },
    mismatches: [],
    summary: {
      risks: 51,
      actions: 212,
      kri: 113,
      checklist: 175,
      rules: 17,
      committee: 7,
      dev_plan: 20,
      no_plan: 16,
      questions: 12,
      zones: { green: 2, yellow: 33, orange: 16, red: 0 },
      by_category: [
        { name: 'Операционные', risks: 30, avg_score: 7.4, max_score: 12, orange: 9, red: 0 },
        { name: 'Правовые', risks: 21, avg_score: 8.15, max_score: 15, orange: 7, red: 0 },
      ],
      by_source: [
        { name: 'Подрядчики', risks: 18, avg_score: 8, max_score: 12, orange: 6, red: 0 },
      ],
    },
    errors: [],
    warnings: [],
    file_values_available: true,
    ...overrides,
  }
}

export function riskImportFixture(overrides: Partial<RiskImport> = {}): RiskImport {
  return {
    id: 1,
    file_name: 'матрица_v3.xlsx',
    created_at: '2026-10-01T09:00:00Z',
    uploaded_by: 'admin',
    report: riskReportFixture(),
    ...overrides,
  }
}

/** Повторная загрузка той же книги: всё «без изменений». */
export function riskUnchangedReport(): RiskImportReport {
  const base = riskReportFixture()
  const sheets = base.sheets.map((s) => ({
    ...s,
    new: 0,
    changed: 0,
    unchanged: s.loaded,
    details: { new: [], changed: [], missing: [] },
  }))
  return { ...base, sheets }
}
