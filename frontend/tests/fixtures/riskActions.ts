import type {
  RiskAction,
  RiskActionCard,
  RiskActionList,
  RiskMonthlyDraft,
  RiskMyTasks,
  RiskNotification,
  RiskNotificationFeed,
  RiskNotificationSettings,
  RiskTask,
  RiskUnassignedGroup,
} from '../../src/api/riskActions'
import { CHIEF_ENGINEER, GD } from './riskLinking'

/**
 * Мероприятия S20 в формате ответов API (RiskActionOut, RiskActionCardOut, …). Тексты
 * синтетические; ответственные и контроль — только должности (без ФИО).
 */

export function actionFixture(n: number, overrides: Partial<RiskAction> = {}): RiskAction {
  const code = `M-${String(n).padStart(4, '0')}`
  return {
    id: n,
    code,
    name: `Мероприятие ${n}: регламент обхода`,
    purpose: null,
    action_type: { id: 61, name: 'Превентивная', kind: 'preventive' },
    effect: 'probability',
    status: 'planned',
    status_label: 'Запланировано',
    origin: 'registry_q',
    risks: [{ code: 'R-01', name: 'Риск 1', zone_code: 'orange', owner_position_key: GD.key }],
    zone_code: 'orange',
    responsible_position_key: CHIEF_ENGINEER.key,
    responsible_position: CHIEF_ENGINEER,
    responsible_text: null,
    co_executors: [],
    legal_entities: [],
    due_plan: '2026-11-30',
    due_fact: null,
    overdue: false,
    overdue_days: 0,
    transfers: 0,
    frequent_transfers: false,
    budget: null,
    escalation: false,
    result_comment: null,
    evidence: [],
    requires_confirmation: true,
    confirmation: null,
    cancel_reason: null,
    priority: null,
    committee_record_code: null,
    vnd_id: null,
    merged_into: null,
    merged_at: null,
    created_at: '2026-10-01T09:00:00Z',
    updated_at: '2026-10-01T09:00:00Z',
    ...overrides,
  }
}

export function actionCardFixture(overrides: Partial<RiskActionCard> = {}): RiskActionCard {
  return {
    ...actionFixture(1),
    due_changes: [],
    control_position_keys: [GD.key],
    control_positions: [GD],
    allowed_transitions: ['in_progress', 'cancelled'],
    merged_from: [],
    ...overrides,
  }
}

export function actionListFixture(items: RiskAction[] = defaultActions()): RiskActionList {
  return {
    total: items.length,
    metrics: {
      total: items.length,
      on_time_share: 0.75,
      overdue: items.filter((a) => a.overdue).length,
      without_responsible: items.filter((a) => !a.responsible_position_key).length,
      avg_transfers: 1.5,
    },
    items,
  }
}

/** Реестр: вторая мера — 2 переноса, третья — 3 (частые) и просрочена. */
export const defaultActions = () => [
  actionFixture(1),
  actionFixture(2, { transfers: 2 }),
  actionFixture(3, {
    transfers: 3,
    frequent_transfers: true,
    overdue: true,
    overdue_days: 12,
    due_plan: '2026-10-05',
    status: 'in_progress',
    status_label: 'В работе',
  }),
]

export function unassignedFixture(): RiskUnassignedGroup[] {
  const base = {
    status: 'unassigned' as const,
    status_label: 'Не назначено',
    responsible_position_key: null,
    responsible_position: null,
    responsible_text: 'Служба эксплуатации',
    due_plan: null,
  }
  return [
    {
      owner_position_key: GD.key,
      owner_position: GD,
      label: GD.name ?? GD.key,
      risks: ['R-01', 'R-02'],
      count: 2,
      actions: [
        actionFixture(1, { ...base, name: 'Регламент обхода' }),
        actionFixture(2, {
          ...base,
          name: 'Регламент обходов',
          risks: [
            { code: 'R-02', name: 'Риск 2', zone_code: 'yellow', owner_position_key: GD.key },
          ],
        }),
      ],
    },
  ]
}

export function taskFixture(overrides: Partial<RiskTask> = {}): RiskTask {
  return {
    id: 5,
    kind: 'reassess',
    title: 'Переоценить риск R-01',
    risk_code: 'R-01',
    risk_name: 'Риск 1',
    position_key: GD.key,
    position: GD,
    status: 'open',
    note: null,
    created_at: '2026-10-15T09:00:00Z',
    closed_at: null,
    ...overrides,
  }
}

export function myTasksFixture(overrides: Partial<RiskMyTasks> = {}): RiskMyTasks {
  return {
    scope: 'all',
    position_keys: [],
    positions: [],
    actions: [actionFixture(1), actionFixture(3, { overdue: true, overdue_days: 4 })],
    risks: [
      {
        code: 'R-01',
        name: 'Риск 1',
        zone_code: 'orange',
        owner_position_key: GD.key,
        no_plan: true,
        plan_gaps: ['no_budget'],
        actions: 2,
        actions_overdue: 1,
      },
    ],
    pending: {
      reassess: [taskFixture()],
      unassigned: [
        actionFixture(7, {
          status: 'unassigned',
          status_label: 'Не назначено',
          responsible_position_key: null,
          responsible_position: null,
          due_plan: null,
        }),
      ],
      confirmations: [
        actionFixture(4, { status: 'done', status_label: 'Выполнено', due_fact: '2026-10-10' }),
      ],
    },
    counts: { actions: 2, overdue: 1, risks: 1, reassess: 1, unassigned: 1, confirmations: 1 },
    ...overrides,
  }
}

export function notificationFixture(overrides: Partial<RiskNotification> = {}): RiskNotification {
  return {
    id: 1,
    kind: 'reminder',
    title: 'Срок M-0001 через 7 дней',
    body: 'Мероприятие M-0001: срок 30.11.2026',
    position_key: null,
    payload: { action_code: 'M-0001', days: 7 },
    deliveries: {},
    read: false,
    read_at: null,
    created_at: '2026-10-16T09:00:00Z',
    updated_at: '2026-10-16T09:00:00Z',
    ...overrides,
  }
}

export function feedFixture(items = defaultFeed()): RiskNotificationFeed {
  return { unread: items.filter((i) => !i.read).length, items }
}

export const defaultFeed = () => [
  notificationFixture(),
  notificationFixture({
    id: 2,
    kind: 'digest',
    title: 'Дайджест недели',
    payload: { overdue: ['M-0003'] },
    body: 'Просрочено: 1; срок ≤ 7 дней: 2; ждут подтверждения: 1',
  }),
  notificationFixture({
    id: 3,
    title: 'Срок M-0002 через 7 дней',
    payload: { action_code: 'M-0002' },
    read: true,
  }),
]

export function settingsFixture(): RiskNotificationSettings {
  return { reminder_days: 7, digest_weekday: 1, channels: ['in_app'], updated_at: null }
}

export function monthlyDraftFixture(): RiskMonthlyDraft {
  return {
    code: 'K-001',
    draft: 'Выполнено: M-0001 (регламент обхода). Просрочено: M-0003. В работе — 1.',
    current: null,
    done: [
      {
        code: 'M-0001',
        name: 'Регламент обхода',
        status: 'confirmed',
        due_plan: '2026-10-01',
        due_fact: '2026-09-30',
      },
    ],
    overdue: [
      {
        code: 'M-0003',
        name: 'Реестр пломб',
        status: 'in_progress',
        due_plan: '2026-10-05',
        due_fact: null,
      },
    ],
    other: { in_progress: 1 },
    on: '2026-10-17',
  }
}
