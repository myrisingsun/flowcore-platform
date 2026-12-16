import type { HomeSummary } from '../../src/api/home'

/**
 * Сводки главной строго по схеме HomeSummaryOut. Обезличенные данные: без ФИО,
 * объекты и подразделения — условные названия.
 */

const ok = { available: true, error: null }

function common(): Pick<HomeSummary, 'structure' | 'processes' | 'it_systems' | 'audit'> {
  return {
    structure: {
      ...ok,
      import_id: 7,
      structure_date: '2026-09-01',
      imported_at: '2026-09-02T09:00:00Z',
      fact_total: 1284,
      business_units: [
        { id: 1, name: 'Девелопмент', fact_total: 412 },
        { id: 2, name: 'Строительство и технический надзор за объектами', fact_total: 538 },
        { id: 3, name: 'Финансы', fact_total: 96 },
        { id: 4, name: 'Продажи', fact_total: 238 },
      ],
    },
    processes: {
      ...ok,
      total: 270,
      needs_clarification: 12,
      maturity: { avg: 2.7, assessed: 18, total: 24 },
      it_maturity: {
        avg: 3.1,
        assessed: 20,
        total: 24,
        zones: { low: 5, ok: 12, high: 3, unassessed: 4 },
      },
    },
    it_systems: { ...ok, active: 34 },
    audit: {
      ...ok,
      total: 152,
      items: [
        {
          at: '2026-10-18T10:15:00Z',
          entity: 'position',
          entity_key: 'P-0012',
          field: 'norm',
          author_login: 'analyst',
        },
        {
          at: '2026-10-17T08:00:00Z',
          entity: 'driver',
          entity_key: 'D-03',
          field: 'value',
          author_login: null,
        },
      ],
    },
  }
}

export function developerSummary(): HomeSummary {
  return {
    contour: 'developer',
    role: 'admin',
    generated_at: '2026-10-20T07:30:00Z',
    requests: {
      ...ok,
      year: 2026,
      requests_in_year: 15,
      total_delta_units: 71,
      total_delta_fte: 73.4,
      positions_undefined_norm: 12,
      latest: [
        {
          id: 41,
          number: 'З-041',
          request_date: '2026-10-15',
          object_name: 'ЖК «Северный квартал», корпус 3 — очень длинное название объекта',
          latest_version_id: 905,
          version_no: 2,
          delta_units: 8,
          delta_fte: 8.5,
        },
        {
          id: 40,
          number: 'З-040',
          request_date: '2026-10-10',
          object_name: 'Бизнес-центр «Река»',
          latest_version_id: null,
          version_no: null,
          delta_units: null,
          delta_fte: null,
        },
      ],
    },
    ...common(),
    risks: null,
  }
}

function heatmap() {
  const zones: Record<number, string> = {
    1: 'green',
    2: 'yellow',
    3: 'yellow',
    4: 'orange',
    5: 'red',
  }
  const cells = []
  for (const level of [1, 2, 3, 4, 5])
    for (const p of ['A', 'B', 'C', 'D', 'E'])
      cells.push({
        code: `${p}${level}`,
        level,
        probability_code: p,
        zone_code: zones[level],
        count: p === 'B' && level === 4 ? 6 : p === 'A' ? 1 : 0,
      })
  return cells
}

export function mcAdminSummary(): HomeSummary {
  return {
    contour: 'mc',
    role: 'admin',
    generated_at: '2026-10-20T07:30:00Z',
    requests: null,
    ...common(),
    risks: {
      ...ok,
      loaded: true,
      registry: {
        ...ok,
        total: 51,
        by_zone: { green: 12, yellow: 15, orange: 16, red: 6, none: 2 },
        no_plan: 9,
        overdue_actions: 4,
        risks_with_flags: 7,
        open_flags: 11,
        open_questions: 3,
        heatmap: heatmap(),
        heatmap_outside: 2,
      },
      execution: { ...ok, total: 120, on_time_share: 0.87, overdue: 14, without_responsible: 5 },
      my_tasks: {
        ...ok,
        scope: 'all',
        counts: {
          actions: 23,
          overdue: 4,
          risks: 9,
          reassess: 2,
          unassigned: 5,
          confirmations: 1,
        },
      },
      notifications: { ...ok, unread: 3 },
      committee: {
        ...ok,
        upcoming: { id: 12, meeting_date: '2026-11-05', protocol_ref: 'Протокол № 12', records: 8 },
        last: { id: 11, meeting_date: '2026-09-30', protocol_ref: null, records: 14 },
      },
      linking: {
        ...ok,
        unmatched: { owners: 4, controls: 0, responders: 2, processes: 1, legal_entities: 0 },
      },
    },
  }
}

export function mcViewerSummary(): HomeSummary {
  return { ...mcAdminSummary(), role: 'viewer', risks: null }
}

export function mcNotLoadedSummary(): HomeSummary {
  return {
    ...mcAdminSummary(),
    // Как отдаёт backend: книга не загружена — available=false, loaded=false, error=null
    risks: {
      available: false,
      error: null,
      loaded: false,
      registry: null,
      execution: null,
      my_tasks: null,
      notifications: null,
      committee: null,
      linking: null,
    },
  }
}
