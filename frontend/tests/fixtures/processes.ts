import type {
  Artifact,
  ConditionsReport,
  ControlPointsReport,
  Flow,
  FlowsReport,
  Output,
  Party,
  StagesReport,
} from '../../src/api/processModel'
import type {
  PositionsTree,
  ProcessLink,
  ProcessNode,
  ProcessReport,
} from '../../src/api/processes'

/** Обезличенные данные: владельцы — только должности, без ФИО. */

type Extra = Partial<Omit<ProcessNode, 'number' | 'name' | 'children'>>

const KINDS: Record<string, string> = {
  '1': 'Процессы управления и развития',
  '2': 'Основные бизнес-процессы',
  '3': 'Обеспечивающие бизнес-процессы',
}

function node(number: string, name: string, extra: Extra = {}): ProcessNode {
  const parts = number.split('.')
  return {
    number,
    parent_number: parts.length > 1 ? parts.slice(0, -1).join('.') : null,
    // как на сервере: число сегментов номера (корень «1» — 1)
    depth: parts.length,
    sort: 0,
    name,
    kind: KINDS[parts[0]],
    business_unit: 'Застройщик',
    responsible_unit: null,
    owner: null,
    manager: null,
    methodologist: null,
    it_level: null,
    it_systems: [],
    direction: null,
    map_code: null,
    note: null,
    duration_value: null,
    duration_unit: 'days',
    trigger: null,
    needs_clarification: false,
    clarify_fields: [],
    owner_key: null,
    manager_key: null,
    methodologist_key: null,
    roles_meta: [],
    stages: [],
    roles: [],
    children: [],
    ...extra,
  }
}

/** Собирает дерево из плоского списка по номерам (родитель — номер без последнего сегмента). */
export function toTree(flat: ProcessNode[]): ProcessNode[] {
  const byNumber = new Map<string, ProcessNode>(
    flat.map((p, i) => [p.number, { ...p, sort: i, children: [] }]),
  )
  const roots: ProcessNode[] = []
  for (const p of byNumber.values()) {
    const parent = p.parent_number ? byNumber.get(p.parent_number) : undefined
    if (parent) parent.children.push(p)
    else roots.push(p)
  }
  return roots
}

export function processTreeFixture(): ProcessNode[] {
  return toTree([
    node('1', 'Процессы управления и развития', { map_code: '—' }),
    node('1.1', 'Стратегическое управление', {
      map_code: 'А.1',
      owner: 'Генеральный директор',
      manager: 'Директор по стратегии',
    }),
    node('1.1.1', 'Разработка стратегии', { map_code: 'А.1.1' }),
    node('1.1.2', 'Бюджетирование', {
      map_code: 'А.1.2',
      owner: 'Финансовый директор [уточнить]',
      needs_clarification: true,
      clarify_fields: ['owner'],
    }),
    node('2', 'Основные бизнес-процессы', { map_code: 'вид бизнеса' }),
    node('2.1', 'Девелопмент', { map_code: 'Д.1', owner: 'Директор по девелопменту' }),
    node('2.1.1', 'Поиск земельных участков', { map_code: 'Д.1.1' }),
    node('2.1.1.1', 'Экспертиза участка', {
      map_code: 'Д.1.1.1',
      note: 'Нет методолога [разрыв: процесс без владельца]',
      clarify_fields: ['note'],
    }),
    node('2.2', 'Строительство', { map_code: 'Д.2–Д.6', owner: 'Технический директор' }),
    node('2.2.1', 'Технический надзор', {
      map_code: 'Д.9*',
      note: '[расхождение с картой вер. 1.0]',
      clarify_fields: ['note'],
    }),
    node('3', 'Обеспечивающие бизнес-процессы'),
    node('3.1', 'Управление персоналом', {
      map_code: 'Ш / Щ',
      owner: 'Директор по персоналу',
      business_unit: 'Корпоративный центр',
    }),
    node('3.1.1', 'Подбор персонала', {
      map_code: 'Ш.1',
      business_unit: 'Корпоративный центр',
      // пометка только у методолога и подразделения: флага «требует уточнения» нет
      responsible_unit: 'Отдел подбора [уточнить подчинённость]',
      methodologist: '[уточнить методолога]',
      clarify_fields: ['methodologist', 'responsible_unit'],
    }),
  ])
}

/** Синтетика для замеров: ровно `total` процессов (3 типа, 24 процесса уровня 1). */
export function syntheticProcessTree(total = 270): ProcessNode[] {
  const flat: ProcessNode[] = []
  const perType = [5, 12, 7]
  const level2: string[] = []
  perType.forEach((cols, t) => {
    const type = String(t + 1)
    flat.push(node(type, KINDS[type]))
    for (let c = 1; c <= cols; c++) {
      const n1 = `${type}.${c}`
      flat.push(
        node(n1, `Процесс уровня 1 номер ${n1} с длинным наименованием`, {
          map_code: `${'АДШ'[t]}.${c}`,
          owner: 'Директор по направлению',
        }),
      )
      for (let s = 1; s <= 4; s++) {
        const n2 = `${n1}.${s}`
        flat.push(
          node(n2, `Подпроцесс ${n2}: планирование, организация и контроль работ`, {
            map_code: `${'АДШ'[t]}.${c}.${s}`,
            needs_clarification: s === 4,
          }),
        )
        level2.push(n2)
      }
    }
  })
  const kids = new Map<string, number>()
  for (let i = 0; flat.length < total; i++) {
    const parent = level2[i % level2.length]
    const k = (kids.get(parent) ?? 0) + 1
    kids.set(parent, k)
    flat.push(node(`${parent}.${k}`, `Операция ${parent}.${k} по регламенту`))
  }
  // дочерние строки должны идти за родителем (sort — порядок в листе)
  flat.sort((a, b) => {
    const pa = a.number.split('.').map(Number)
    const pb = b.number.split('.').map(Number)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] ?? -1) - (pb[i] ?? -1)
      if (d) return d
    }
    return 0
  })
  return toTree(flat)
}

/** Перечень контура УК (обезличен): другие процессы, чем у Застройщика. */
export function mcProcessTreeFixture(): ProcessNode[] {
  return toTree([
    node('2', 'Основные бизнес-процессы', { business_unit: 'Управляющая компания' }),
    node('2.1', 'Эксплуатация жилого фонда', {
      map_code: 'У.1',
      business_unit: 'Управляющая компания',
      owner: 'Главный инженер',
    }),
  ])
}

const UNITS = ['days', 'workdays', 'hours'] as const

/**
 * Поля подробного режима карты (обезличено: только должности и подразделения): менеджер,
 * методолог, подразделение, зрелость 0–5, ИТ 1–5, ИТ-системы (0–5 шт.), нормативный срок
 * (1–30, единицы по кругу) и триггер — детерминированно; заданные значения не меняются.
 */
export function withDetails(tree: ProcessNode[]): ProcessNode[] {
  let i = 0
  const fill = (p: ProcessNode): ProcessNode => {
    const n = i++
    const own =
      p.depth === 1
        ? {}
        : {
            ...(p.duration_value === null || p.duration_value === undefined
              ? { duration_value: 1 + (n % 30), duration_unit: UNITS[n % 3] }
              : {}),
            trigger: p.trigger ?? 'Поступление заявки в работу по регламенту процесса',
            owner: p.owner ?? 'Директор по направлению',
            manager: p.manager ?? 'Руководитель направления',
            methodologist: p.methodologist ?? 'Методолог отдела бизнес-процессов',
            responsible_unit: p.responsible_unit ?? 'Департамент операционной деятельности',
            maturity_level: n % 6,
            it_automation: 1 + (n % 5),
            it_systems: Array.from({ length: n % 6 }, (_, k) => ({
              id: k + 1,
              name: `Учётная система ${k + 1}`,
            })),
          }
    return { ...p, ...own, children: p.children.map(fill) }
  }
  return tree.map(fill)
}

/** Сотрудники для поиска в выборе роли — вымышленные ФИО «Синт-…» (спринты 26–27). */
export const PEOPLE = [
  {
    id: 101,
    key: 'tn-chief',
    fio: 'Синт-Петрова Анна Сергеевна',
    position: 'Главный инженер',
    department: 'Технический надзор',
    block: null,
  },
  {
    id: 102,
    key: 'tn-lead',
    fio: 'Синт-Орлов Борис Викторович',
    position: 'Руководитель направления',
    department: 'Технический надзор',
    block: 'Блок А',
  },
]

/** История ручных правок процесса (ADR-14), новые сверху. */
export function processEditsFixture() {
  return [
    {
      field: 'owner' as const,
      version: 1,
      old_value: 'Главный инженер',
      new_value: 'Главный инженер',
      old_key: null,
      new_key: 'tn-chief',
      via_person: 'Синт-Петрова А.С.',
      author: 'hr',
      created_at: '2026-10-23T10:15:00+03:00',
    },
  ]
}

/**
 * Дерево должностей последней загрузки оргструктуры (выбор роли процесса, спринт 27):
 * вымышленные ФИО «Синт-…», одна вакансия.
 */
export function positionsTreeFixture(): PositionsTree {
  const pos = (key: string, name: string, fios: string[]) => ({
    key,
    keys: [key],
    name,
    employees: fios.map((fio) => ({ fio })),
  })
  return {
    import: { id: 3, file_name: 'оргструктура.xlsx', structure_date: '2026-10-01' },
    departments: [
      {
        name: 'Технический надзор',
        blocks: [
          {
            id: 'head',
            name: 'Руководство департамента',
            positions: [pos('tn-chief', 'Главный инженер', ['Синт-Петрова Анна Сергеевна'])],
          },
          {
            id: 'a',
            name: 'Блок А',
            positions: [
              pos('tn-lead', 'Руководитель направления', ['Синт-Орлов Борис Викторович']),
              pos('tn-inspector', 'Инспектор', []),
            ],
          },
        ],
      },
      {
        name: 'Финансы',
        blocks: [
          {
            id: 'head',
            name: 'Руководство департамента',
            positions: [
              pos('fin-director', 'Финансовый директор', ['Синт-Лебедев Игорь Петрович']),
            ],
          },
        ],
      },
    ],
  }
}

/** Ссылки на документы процесса (обезличено). */
export function processLinksFixture(): ProcessLink[] {
  return [
    {
      id: 1,
      kind: 'normative',
      title: 'Регламент технического надзора',
      url: 'https://docs.example.ru/reglament-tn',
      created_at: '2026-10-22T09:00:00+03:00',
    },
    {
      id: 2,
      kind: 'scheme',
      title: 'Схема процесса в нотации BPMN',
      url: 'https://docs.example.ru/scheme-tn',
      created_at: '2026-10-22T09:05:00+03:00',
    },
  ]
}

/** Запись «Документы и информация»; `sort` по умолчанию — id, вид не указан. */
export function artifact(
  id: number,
  name: string,
  kind: Artifact['kind'] = null,
  description: string | null = null,
): Artifact {
  return { id, name, kind, description, sort: id }
}

/** Внешняя сторона справочника; `sort` по умолчанию — id. */
export function party(id: number, name: string, description: string | null = null): Party {
  return { id, name, description, sort: id }
}

/**
 * Связь по умолчанию: без концов, без примечания, не триггер. Запись справочника — по
 * инварианту БД: пустое название — `artifact_id` пуст, иначе это запись выхода (`output_id`) или,
 * без выхода, запись с номером связи.
 */
export function flow(id: number, name: string, extra: Partial<Flow> = {}): Flow {
  return {
    id,
    output_id: null,
    artifact_id: name.trim() === '' ? null : (extra.output_id ?? id),
    source_number: null,
    source_text: null,
    source_party_id: null,
    target_number: null,
    target_text: null,
    target_party_id: null,
    name,
    note: null,
    is_trigger: false,
    sort: id,
    source_missing: false,
    target_missing: false,
    condition_value_ids: [],
    ...extra,
  }
}

/** Выход процесса (спринт 43, ADR-33); `sort` и запись справочника (ADR-35) по умолчанию — id. */
export function output(id: number, processNumber: string, name: string, sort = id): Output {
  return { id, process_number: processNumber, artifact_id: id, name, sort }
}

/**
 * Связи процессов (спринт 35, ADR-25) — синтетика, внешние стороны «Синт-…». У 2.2.1 четыре входа
 * (процесс-источник с триггером, внешняя сторона, источник не указан, разрыв — процесса 4.7 нет
 * в перечне) и два выхода (процессу 3.1.1 и внешней стороне); связь 1.1.1 → 1.1.2 — чужая.
 * Передачи от процессов — передачи выходов (`processOutputsFixture`, спринт 43).
 */
export function processFlowsFixture(): Flow[] {
  return [
    flow(1, 'Градостроительный план участка', {
      output_id: 11,
      source_number: '2.1.1',
      target_number: '2.2.1',
      note: 'Передаётся после экспертизы участка',
      is_trigger: true,
    }),
    flow(2, 'Акт скрытых работ', { source_text: 'Синт-Подрядчик', target_number: '2.2.1' }),
    flow(3, 'Заявка на проверку', { target_number: '2.2.1' }),
    flow(4, 'Журнал работ', {
      output_id: 15,
      source_number: '4.7',
      source_missing: true,
      target_number: '2.2.1',
    }),
    flow(5, 'Предписание об устранении', {
      output_id: 12,
      source_number: '2.2.1',
      target_number: '3.1.1',
    }),
    flow(6, 'Отчёт технического надзора', {
      output_id: 13,
      source_number: '2.2.1',
      target_text: 'Синт-Заказчик',
    }),
    flow(7, 'Проект бюджета', { output_id: 14, source_number: '1.1.1', target_number: '1.1.2' }),
  ]
}

/** Выходы процессов к `processFlowsFixture`: у 2.2.1 два, у 4.7 (разрыв) — уцелевший выход. */
export function processOutputsFixture(): Output[] {
  return [
    output(11, '2.1.1', 'Градостроительный план участка'),
    output(12, '2.2.1', 'Предписание об устранении'),
    output(13, '2.2.1', 'Отчёт технического надзора'),
    output(14, '1.1.1', 'Проект бюджета'),
    output(15, '4.7', 'Журнал работ'),
  ]
}

/** Блок «Входы и выходы» отчёта загрузки; по умолчанию — как у сервера: листа в файле нет. */
export function flowsReport(extra: Partial<FlowsReport> = {}): FlowsReport {
  return {
    sheet: false,
    applied: false,
    added: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    breaks: 0,
    conditions_changed: 0,
    outputs_added: 0,
    outputs_renamed: 0,
    outputs_removed: 0,
    outputs_unused: 0,
    artifacts_added: 0,
    parties_added: 0,
    removed_items: [],
    removed_outputs: [],
    errors: [],
    warnings: [],
    ...extra,
  }
}

/** Блок «Контрольные точки» отчёта загрузки (спринт 38): по умолчанию — листа нет. */
export function pointsReport(extra: Partial<ControlPointsReport> = {}): ControlPointsReport {
  return {
    sheet: false,
    applied: false,
    added: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    breaks: 0,
    points_created: 0,
    points_updated: 0,
    removed_items: [],
    errors: [],
    warnings: [],
    ...extra,
  }
}

/** Блок «Условия» отчёта загрузки (спринт 39): по умолчанию — листа нет. */
export function conditionsReport(extra: Partial<ConditionsReport> = {}): ConditionsReport {
  return {
    sheet: false,
    conditions_added: 0,
    values_added: 0,
    descriptions_filled: 0,
    errors: [],
    processes_changed: 0,
    warnings: [],
    ...extra,
  }
}

/** Блок «Этапы» отчёта загрузки (спринт 56): по умолчанию ничего не изменено. */
export const stagesReport = (extra: Partial<StagesReport> = {}): StagesReport => ({
  processes_changed: 0,
  changed: [],
  warnings: [],
  ...extra,
})

/** Лист «Роли» отчёта загрузки (спринт 57): по умолчанию листа нет. */
export const rolesReport = (
  extra: Partial<ProcessReport['roles']> = {},
): ProcessReport['roles'] => ({
  sheet: false,
  applied: false,
  added: 0,
  removed: 0,
  processes_changed: 0,
  changed: [],
  errors: [],
  ...extra,
})
