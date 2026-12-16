import type {
  ItHistoryItem,
  ItMethodology,
  ItOverview,
  ItSystem,
  ItSystemRef,
} from '../../src/api/it'
import type { ProcessNode } from '../../src/api/processes'

/** Обезличенные данные ИТ-зрелости: владельцы — подразделения, оценщики — учётные записи. */

/** Методология ИТ-зрелости в формате GET /maturity/it/levels (тексты слайда заказчика). */
export const IT_METHODOLOGY: ItMethodology = {
  intro:
    'Оценка уровня автоматизации и целевого состояния формировалась экспертно на основе характеристик автоматизации, покрытия потребностей бизнеса, соответствия информационных систем и процессов друг другу и уровню интеграции информационных систем.',
  levels: [
    {
      level: 1,
      name: 'Начальный',
      zone: 'low',
      zone_name: 'Недостаточно',
      description:
        'Автоматизация исключительно с использованием стандартных наборов программ (Office, почтовый клиент, файловое хранилище).',
      systems: 'Работа ведется вручную',
      business_fit: 'Необходимо внедрение новых инструментов',
      process_fit: 'Нет',
      integration: 'Нет',
    },
    {
      level: 2,
      name: 'Ограниченный',
      zone: 'low',
      zone_name: 'Недостаточно',
      description:
        'Низкий уровень автоматизации с ограниченной функциональностью, характеризуется значительными потерями трудозатрат персонала.',
      systems:
        'Работа ведется вручную или в нескольких независимых инструментах с низким уровнем контроля',
      business_fit: 'Требуются значительные усовершенствования',
      process_fit: 'Низкое',
      integration: 'Низкая',
    },
    {
      level: 3,
      name: 'Средний',
      zone: 'ok',
      zone_name: 'Эффективно',
      description:
        'Базовый уровень автоматизации, средний по индустрии, дающий возможности дальнейшего развития и расширения функций',
      systems:
        'Кластерная автоматизация либо единый инструмент автоматизации, нет покрытия всех процессов',
      business_fit: 'Необходимы некоторые улучшения',
      process_fit: 'Среднее',
      integration: 'Средняя',
    },
    {
      level: 4,
      name: 'Расширенный',
      zone: 'ok',
      zone_name: 'Эффективно',
      description:
        'Расширенный уровень автоматизации ИТ-решениями. Уровень современной, конкурентоспособной организации',
      systems:
        'Автоматизирован сквозной процесс в соответствии с внутренней нормативной документацией',
      business_fit: 'Отвечает большинству требований',
      process_fit: 'Высокое',
      integration: 'Высокая',
    },
    {
      level: 5,
      name: 'Высокий',
      zone: 'high',
      zone_name: 'Избыточно',
      description:
        'Передовые цифровые решения лидеров отрасли. Требует дополнительных расходов, рекомендуется применять выборочно по областям дающим значительные конкурентные преимущества',
      systems: 'Полная интеграция людей, процессов и технологий',
      business_fit: 'Открывает новые бизнес возможности',
      process_fit: 'Очень высокое',
      integration: 'Очень высокая',
    },
  ],
  zones: [
    {
      zone: 'low',
      name: 'Недостаточно',
      levels: [1, 2],
      text: 'На начальных уровнях эффективность труда сотрудников бизнеса и ИТ невысока, снижена отдача от инвестиций в автоматизацию и развитие процессов',
    },
    {
      zone: 'ok',
      name: 'Эффективно',
      levels: [3, 4],
      text: 'Рекомендуемые целевые уровни для большинства процессов. На них возможна максимальная отдача от автоматизации и процессов, для производства и коммерции — 4',
    },
    {
      zone: 'high',
      name: 'Избыточно',
      levels: [5],
      text: 'Требует системного преобразования и значительных инвестиций и редко оправдан',
    },
  ],
}

export const ERP: ItSystemRef = { id: 1, name: '1С:ERP' }
export const EDMS: ItSystemRef = { id: 2, name: 'СЭД Дело' }
export const CRM: ItSystemRef = { id: 3, name: 'CRM Продажи' }

export function systemFixture(extra: Partial<ItSystem> = {}): ItSystem {
  return {
    ...ERP,
    vendor: '1С',
    kind: 'ERP',
    description: 'Учёт и бюджетирование',
    owner: 'Финансовая дирекция',
    is_active: true,
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:00:00Z',
    processes_count: 1,
    functions: [{ process_number: '1.1.2', process_name: 'Бюджетирование', note: 'Бюджеты БДДС' }],
    used_in: ['1.1.2', '2.2.1'],
    // объединение касания функционала и ИТ-оценки процессов (S27)
    processes: [
      {
        number: '1.1.2',
        name: 'Бюджетирование',
        sources: ['functions', 'assessment'],
        it_level: 'Частичная автоматизация',
        // текущая оценка ИТ процесса (спринт 51) — колонка «ИТ-уровень» показывает её
        it_automation: 3,
        note: 'Бюджеты БДДС',
      },
      {
        number: '2.2.1',
        name: 'Технический надзор',
        sources: ['assessment'],
        it_level: null,
        note: null,
      },
    ],
    processes_total: 2,
    ...extra,
  }
}

export function systemsFixture(): ItSystem[] {
  return [
    systemFixture(),
    {
      ...EDMS,
      vendor: 'Электронные офисные системы',
      kind: 'СЭД',
      description: null,
      owner: 'Административная дирекция',
      is_active: true,
      created_at: '2026-09-01T10:00:00Z',
      updated_at: '2026-09-01T10:00:00Z',
      processes_count: 2,
      functions: [],
      used_in: ['2.2.1'],
      processes: [
        {
          number: '2.2.1',
          name: 'Технический надзор',
          sources: ['assessment'],
          it_level: null,
          note: null,
        },
      ],
      processes_total: 1,
    },
    {
      ...CRM,
      vendor: null,
      kind: 'CRM',
      description: null,
      owner: null,
      is_active: false,
      created_at: '2026-09-01T10:00:00Z',
      updated_at: '2026-09-01T10:00:00Z',
      processes_count: 0,
      functions: [],
      used_in: [],
      processes: [],
      processes_total: 0,
    },
  ]
}

/** Верхний уровень ИТ-зрелости: процессы 1-го уровня из processTreeFixture. */
export function itTopOverview(): ItOverview {
  return {
    parent: null,
    axes: [
      {
        number: '1.1',
        name: 'Стратегическое управление',
        map_code: 'А.1',
        own_level: 2,
        avg: 2.5,
        assessed: 2,
        total: 2,
        systems_top: [{ ...ERP, count: 2 }],
      },
      {
        number: '2.1',
        name: 'Девелопмент',
        map_code: 'Д.1',
        own_level: null,
        avg: null,
        assessed: 0,
        total: 2,
        systems_top: [],
      },
      {
        number: '2.2',
        name: 'Строительство',
        map_code: 'Д.2–Д.6',
        own_level: 3,
        avg: 3,
        assessed: 1,
        total: 1,
        systems_top: [
          { ...EDMS, count: 1 },
          { ...ERP, count: 1 },
        ],
      },
      {
        number: '3.1',
        name: 'Управление персоналом',
        map_code: 'Ш / Щ',
        own_level: 5,
        avg: 5,
        assessed: 1,
        total: 1,
        systems_top: [],
      },
    ],
    overall: { avg: 3.2, assessed: 4, total: 6, zones: { low: 1, ok: 2, high: 1, unassessed: 2 } },
  }
}

/** Проваливание в 2.1: один подпроцесс — столбчатый вид. */
export function itDevOverview(): ItOverview {
  return {
    parent: { number: '2.1', name: 'Девелопмент' },
    axes: [
      {
        number: '2.1.1',
        name: 'Поиск земельных участков',
        map_code: 'Д.1.1',
        own_level: 1,
        avg: 1,
        assessed: 1,
        total: 1,
        systems_top: [],
      },
    ],
    overall: { avg: 1, assessed: 1, total: 2, zones: { low: 1, ok: 0, high: 0, unassessed: 1 } },
  }
}

/** История ИТ-оценок в формате API: наборов систем в истории нет (хранится только текущий). */
export function itHistoryFixture(number = '2.2.1'): ItHistoryItem[] {
  return [
    {
      number,
      automation: 2,
      automation_name: 'Ограниченный',
      zone: 'low',
      comment: 'Реестры в Excel',
      assessed_by: 'hr.specialist',
      assessed_at: '2026-09-01T10:00:00+03:00',
    },
    {
      number,
      automation: 3,
      automation_name: 'Средний',
      zone: 'ok',
      comment: 'Предписания в СЭД',
      assessed_by: 'hr.lead',
      assessed_at: '2026-09-20T15:30:00+03:00',
    },
  ]
}

type ItFields = { it_automation: number; it_systems: ItSystemRef[]; it_comment?: string }

/** Дерево с ИТ-оценками: it_automation (1–5 или null), it_systems и it_comment у процессов. */
export function withIt(tree: ProcessNode[], data: Record<string, ItFields>): ProcessNode[] {
  const walk = (nodes: ProcessNode[]): ProcessNode[] =>
    nodes.map((p) => ({
      ...p,
      it_automation: data[p.number]?.it_automation ?? null,
      it_systems: data[p.number]?.it_systems ?? [],
      // it_comment в API пока нет — поле для колонки «Комментарий»
      ...{ it_comment: data[p.number]?.it_comment ?? null },
      children: walk(p.children),
    }))
  return walk(tree)
}
