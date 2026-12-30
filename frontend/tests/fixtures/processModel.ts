import type { ControlPoint, Flow, ProcessPoint } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { flow, toTree } from './processes'

/**
 * Синтетика для схемы процессной модели (спринт 36): без ФИО; роли процессов, названия связей и
 * внешние стороны — «Синт-…» (по ним тесты проверяют, что эти тексты не попадают на схему).
 */

const TYPES: Record<string, string> = {
  '1': 'Процессы управления и развития',
  '2': 'Основные бизнес-процессы',
  '3': 'Обеспечивающие бизнес-процессы',
}

export function modelNode(
  number: string,
  name: string,
  extra: Partial<ProcessNode> = {},
): ProcessNode {
  const parts = number.split('.')
  return {
    number,
    parent_number: parts.length > 1 ? parts.slice(0, -1).join('.') : null,
    depth: parts.length,
    sort: 0,
    name,
    kind: TYPES[parts[0]] ?? null,
    business_unit: 'Застройщик',
    responsible_unit: null,
    owner: 'Синт-Владелец',
    manager: 'Синт-Менеджер',
    methodologist: 'Синт-Методолог',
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

const MANAGE = [
  'Стратегическое управление',
  'Бюджетирование и финансовое планирование',
  'Управление рисками',
  'Управление портфелем проектов',
  'Корпоративное управление',
  'Управление качеством',
]

/** Цепочка основного процесса — в порядке карты. */
export const MODEL_CHAIN = [
  'Поиск земельных участков',
  'Разработка концепции проекта',
  'Проектирование',
  'Получение разрешительной документации',
  'Финансирование проекта',
  'Закупки и выбор подрядчиков',
  'Подготовка площадки',
  'Строительство',
  'Технический надзор',
  'Инженерные сети',
  'Благоустройство территории',
  'Маркетинг проекта',
  'Продажи',
  'Сопровождение сделок',
  'Ввод объекта в эксплуатацию',
  'Передача ключей',
  'Гарантийное обслуживание',
]

const SUPPORT = [
  'Управление персоналом',
  'Информационные технологии',
  'Юридическое сопровождение',
  'Бухгалтерский и налоговый учёт',
  'Административно-хозяйственное обеспечение',
  'Безопасность',
  'Документооборот',
]

/**
 * Модель, похожая на контур Застройщика: 3 типа, 17 процессов цепочки (Д.1–Д.17), 6 процессов
 * управления и 7 обеспечения, у части — подпроцессы.
 */
export function modelTreeFixture(): ProcessNode[] {
  const flat: ProcessNode[] = []
  const group = (type: string, letter: string, names: string[]) => {
    flat.push(modelNode(type, TYPES[type]))
    names.forEach((name, i) => {
      const number = `${type}.${i + 1}`
      flat.push(modelNode(number, name, { map_code: `${letter}.${i + 1}` }))
      if (i % 2 === 0)
        for (let s = 1; s <= 2; s++)
          flat.push(
            modelNode(`${number}.${s}`, `${name}: этап ${s}`, {
              map_code: `${letter}.${i + 1}.${s}`,
            }),
          )
    })
  }
  group('1', 'А', MANAGE)
  group('2', 'Д', MODEL_CHAIN)
  group('3', 'Ш', SUPPORT)
  return toTree(flat)
}

const link = (id: number, source: string, target: string, extra: Partial<Flow> = {}): Flow =>
  flow(id, `Синт-выход ${id}`, { source_number: source, target_number: target, ...extra })

/**
 * 27 связей: соседи по цепочке, ребро вперёд через несколько колонок, два ребра назад, связи с
 * управлением и обеспечением, узел-хаб 3.3 (пять входов и два выхода), три связи подпроцессов
 * одной пары узлов (2.3 → 2.4), две связи внутри узла 2.9 (между его подпроцессами: связь процесса
 * со своим подпроцессом сервер не создаёт), внешняя сторона и «разрыв».
 */
export function modelFlowsFixture(): Flow[] {
  return [
    link(1, '2.1', '2.2'),
    link(2, '2.2', '2.3'),
    link(3, '2.3', '2.4'),
    link(4, '2.3.1', '2.4'),
    link(5, '2.3.2', '2.4'),
    link(6, '2.7', '2.8'),
    link(7, '2.8', '2.9'),
    link(8, '2.12', '2.13'),
    link(9, '2.13', '2.14'),
    link(10, '2.15', '2.16'),
    link(11, '2.3', '2.8'),
    link(12, '2.9', '2.8'),
    link(13, '2.17', '2.3'),
    link(14, '1.1', '2.1'),
    link(15, '1.1', '2.2'),
    link(16, '1.2', '2.5'),
    link(17, '2.5', '1.2'),
    link(18, '1.3', '2.8'),
    link(19, '2.1', '3.3'),
    link(20, '2.4', '3.3'),
    link(21, '2.6', '3.3'),
    link(22, '2.13', '3.3'),
    link(23, '1.5', '3.3'),
    link(24, '3.3', '2.14'),
    link(25, '3.3', '2.6'),
    link(26, '3.1.1', '2.8'),
    link(27, '2.14', '3.4'),
    // на схему не попадают: внутри узла, внешняя сторона, «разрыв»
    link(28, '2.9.1', '2.9.2'),
    link(29, '2.9.2', '2.9.1'),
    flow(30, 'Синт-выход 30', { source_text: 'Синт-Подрядчик', target_number: '2.8' }),
    flow(31, 'Синт-выход 31', {
      source_number: '4.7',
      source_missing: true,
      target_number: '2.9',
    }),
  ]
}

/**
 * Синтетика для замера: ровно `total` процессов (3 типа, 40 процессов уровня 2: 14 управления,
 * 12 основных, 14 обеспечения, остальные — подпроцессы) и `flowCount` связей между процессами
 * разных веток; генератор с фиксированным зерном.
 */
export function syntheticModel(
  total = 300,
  flowCount = 1000,
): { tree: ProcessNode[]; flows: Flow[] } {
  const flat: ProcessNode[] = []
  const top: ProcessNode[] = []
  ;[14, 12, 14].forEach((count, t) => {
    const type = String(t + 1)
    flat.push(modelNode(type, TYPES[type]))
    for (let i = 1; i <= count; i++) {
      const p = modelNode(`${type}.${i}`, `Синт-процесс ${type}.${i} планирование и контроль`, {
        map_code: `${'АДШ'[t]}.${i}`,
      })
      flat.push(p)
      top.push(p)
    }
  })
  const kids = new Map<string, number>()
  for (let i = 0; flat.length < total; i++) {
    const parent = top[i % top.length].number
    const k = (kids.get(parent) ?? 0) + 1
    kids.set(parent, k)
    flat.push(modelNode(`${parent}.${k}`, `Синт-подпроцесс ${parent}.${k}`))
  }
  const ends = flat.filter((p) => p.depth >= 2).map((p) => p.number)
  let seed = 36
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const pick = () => ends[Math.floor(next() * ends.length) % ends.length]
  const branch = (number: string) => number.split('.').slice(0, 2).join('.')
  const flows: Flow[] = []
  while (flows.length < flowCount) {
    const source = pick()
    const target = pick()
    if (branch(source) !== branch(target)) flows.push(link(flows.length + 1, source, target))
  }
  // дочерние строки идут за родителем (sort — порядок в листе)
  flat.sort((a, b) => {
    const x = a.number.split('.').map(Number)
    const y = b.number.split('.').map(Number)
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] ?? -1) - (y[i] ?? -1)
      if (d) return d
    }
    return 0
  })
  return { tree: toTree(flat), flows }
}

// ---------- спринт 37: анализ схемы ----------

/** Ключи должностей («департамент|блок|должность») — без ФИО; первые два — одна слитая должность. */
export const KEY_BUILD = 'Синт-департамент строительства|Синт-блок|синт-директор по строительству'
export const KEY_BUILD_2 = 'Синт-департамент строительства||синт-директор по строительству'
export const KEY_SALES = 'Синт-департамент продаж||синт-директор по продажам'
/** Должность, которой нет среди владельцев перечня (только менеджер). */
export const KEY_MANAGER = 'Синт-департамент продаж||синт-менеджер'
/** Должность, связанная с процессами только функциональной матрицей. */
export const KEY_MATRIX = 'Синт-департамент продаж||синт-аналитик'
/** Вторая строка оргструктуры той же должности (слита с `KEY_MATRIX`): своих процессов нет. */
export const KEY_MATRIX_2 = 'Синт-департамент продаж|Синт-блок|синт-аналитик'

const ownerMeta = (key: string, keys: string[], position: string) => ({
  role: 'owner' as const,
  key,
  keys,
  position,
  in_orgchart: true,
  vacant: false,
  via_person: null,
  via_at: null,
})

const BUILD = (key: string): Partial<ProcessNode> => ({
  owner: 'Синт-Директор по строительству — Синт-Иванов И.И.',
  owner_key: key,
  roles_meta: [ownerMeta(key, [KEY_BUILD, KEY_BUILD_2], 'Синт-Директор по строительству')],
})

const SALES: Partial<ProcessNode> = {
  owner: 'Синт-Директор по продажам — Синт-Петров П.П.',
  owner_key: KEY_SALES,
  roles_meta: [ownerMeta(KEY_SALES, [KEY_SALES], 'Синт-Директор по продажам')],
}

/** Что меняется у процессов модели: владельцы (несколько должностей, остальные текстом), срезы. */
const ANALYSIS: Record<string, Partial<ProcessNode>> = {
  '2.1': { owner: 'Синт-Руководитель проекта', direction: 'Синт-Девелопмент' },
  '2.2': { owner: 'Синт-Руководитель  проекта [уточнить]', direction: 'Синт-Девелопмент' },
  '2.3': { owner: 'Синт-Главный инженер', direction: 'синт-девелопмент' },
  '2.3.1': { owner: 'Синт-Главный инженер', responsible_unit: 'Синт-Проектный офис' },
  '2.4': { owner: 'Синт-Главный инженер', business_unit: 'Синт-Проектный офис' },
  '2.8': { ...BUILD(KEY_BUILD), responsible_unit: 'Синт-Дирекция строительства' },
  '2.9': { ...BUILD(KEY_BUILD_2), responsible_unit: 'Синт-Дирекция строительства' },
  '2.12': { ...SALES, direction: 'Синт-Продажи' },
  '2.13': { ...SALES, direction: 'Синт-Продажи' },
  '2.14': { direction: 'Синт-Продажи', manager: 'Синт-Руководитель проекта' },
}

/**
 * Модель спринта 36 с владельцами (две должности, одна из них слитая; остальные — текстом),
 * «Направлением» и подразделениями; у 2.3.1 — подпроцессы уровня 4.
 */
export function analysisTreeFixture(): ProcessNode[] {
  const tree = modelTreeFixture()
  const walk = (nodes: ProcessNode[]) => {
    for (const p of nodes) {
      Object.assign(p, ANALYSIS[p.number])
      if (p.number === '2.3.1')
        p.children = [1, 2].map((s) =>
          modelNode(`2.3.1.${s}`, `Синт-раздел проекта ${s}`, { owner: 'Синт-Главный инженер' }),
        )
      walk(p.children)
    }
  }
  walk(tree)
  return tree
}

/**
 * Связи спринта 36 и связи для уровней декомпозиции: между подпроцессами 2.3, со входом в 2.3.1
 * из другой ветки, между подпроцессами 2.3.1, с внешними сторонами (выход 2.3.2 и вход 2.2);
 * связь 2.8 → 2.9 запускает получателя.
 */
export function analysisFlowsFixture(): Flow[] {
  return [
    ...modelFlowsFixture().map((f) => (f.id === 7 ? { ...f, is_trigger: true } : f)),
    link(40, '2.3.1', '2.3.2'),
    link(41, '2.1.2', '2.3.1'),
    link(42, '2.3.1.1', '2.3.1.2'),
    flow(43, 'Синт-выход 43', { source_number: '2.3.2', target_text: 'Синт-Заказчик' }),
    flow(44, 'Синт-выход 44', { source_text: 'Синт-Подрядчик', target_number: '2.2' }),
  ]
}

const positionProcess = (number: string, name: string | null, roles: string[]) => ({
  number,
  name,
  map_code: name ? `Д.${number.split('.')[1]}` : null,
  role: roles[0],
  roles,
})

/**
 * Карточки должностей (`GET /positions/<ключ>`): у слитой должности директора по строительству —
 * владение 2.8 и 2.9, владение по матрице 2.10, участие в 2.3 и роль менеджера 2.7; процесса 4.1
 * нет в перечне.
 */
export const POSITION_PROCESSES: Record<string, ReturnType<typeof positionProcess>[]> = {
  [KEY_BUILD]: [
    positionProcess('2.8', 'Строительство', ['process_owner']),
    positionProcess('2.10', 'Инженерные сети', ['owner']),
    positionProcess('2.3', 'Проектирование', ['participant']),
    positionProcess('4.1', null, ['participant']),
  ],
  [KEY_BUILD_2]: [
    positionProcess('2.9', 'Технический надзор', ['process_owner']),
    positionProcess('2.7', 'Подготовка площадки', ['process_manager']),
  ],
  [KEY_SALES]: [
    positionProcess('2.12', 'Маркетинг проекта', ['process_owner']),
    positionProcess('2.13', 'Продажи', ['process_owner', 'participant']),
  ],
  [KEY_MANAGER]: [positionProcess('2.14', 'Сопровождение сделок', ['process_manager'])],
  [KEY_MATRIX]: [
    positionProcess('2.12', 'Маркетинг проекта', ['owner']),
    positionProcess('2.13', 'Продажи', ['participant']),
  ],
  [KEY_MATRIX_2]: [],
}

/** Ответ `GET /positions/<ключ>` — только поля, нужные окну должности и панели владельца. */
export function positionFixture(key: string) {
  const [department, block, name] = key.split('|')
  return { key, name, department, block: block || null, processes: POSITION_PROCESSES[key] ?? [] }
}

// ---------- спринт 38: контрольные точки ----------

/** Подпись должности ответственного (`ProcessPointOut.responsible`): без ФИО. */
export const BUILD_LABEL =
  'синт-директор по строительству — Синт-блок — Синт-департамент строительства'

/** «Должность — ФИО» ответственного (`ProcessPointOut.responsible_text`), как владелец процесса. */
export const BUILD_TEXT = 'синт-директор по строительству — Синт-Сидоров С.С.'

/** Справочник: решение у трёх процессов, веха — у одного и у «разрыва», контроль, точка без привязок. */
export function pointsFixture(): ControlPoint[] {
  return [
    {
      id: 1,
      name: 'Синт-Решение инвестиционного комитета',
      kind: 'decision',
      description: 'Синт-описание решения',
      sort: 1,
      uses: 3,
    },
    { id: 2, name: 'Синт-Веха проекта', kind: 'milestone', description: null, sort: 2, uses: 2 },
    { id: 3, name: 'Синт-Контроль качества', kind: 'control', description: null, sort: 3, uses: 1 },
    {
      id: 4,
      name: 'Синт-Точка без привязок',
      kind: 'control',
      description: null,
      sort: 4,
      uses: 0,
    },
  ]
}

const pointLink = (
  id: number,
  number: string,
  point: number,
  extra: Partial<ProcessPoint> = {},
): ProcessPoint => ({
  id,
  process_number: number,
  control_point_id: point,
  responsible_key: null,
  responsible: null,
  responsible_text: null,
  note: null,
  sort: 0,
  process_missing: false,
  ...extra,
})

/**
 * Привязки (в порядке API): у 2.3 — решение с ответственным и примечанием, у подпроцессов 2.3.1 и
 * 2.3.1.1 — веха и решение, у 2.8 — решение с ответственным и контроль без него (владелец
 * процесса), веха у удалённого процесса 4.7 — «разрыв».
 */
export function processPointsFixture(): ProcessPoint[] {
  return [
    pointLink(11, '2.3', 1, {
      responsible_key: KEY_BUILD,
      responsible: BUILD_LABEL,
      responsible_text: BUILD_TEXT,
      note: 'Синт-примечание к точке',
    }),
    pointLink(12, '2.3.1', 2),
    pointLink(13, '2.3.1.1', 1),
    pointLink(14, '2.8', 1, {
      responsible_key: KEY_BUILD,
      responsible: BUILD_LABEL,
      responsible_text: BUILD_TEXT,
    }),
    pointLink(15, '2.8', 3, { sort: 1 }),
    pointLink(16, '4.7', 2, { process_missing: true }),
  ]
}

/** Блок `control_points` карточки должности `KEY_BUILD` / `KEY_BUILD_2` (окно должности). */
export function positionPointsFixture(key: string) {
  const item = (
    number: string,
    name: string | null,
    point: ControlPoint,
    via: 'responsible' | 'owner',
  ) => ({
    process_number: number,
    process_name: name,
    map_code: name ? `Д.${number.split('.').slice(1).join('.')}` : null,
    control_point_id: point.id,
    name: point.name,
    kind: point.kind,
    via,
  })
  const [decision, milestone, control] = pointsFixture()
  if (key === KEY_BUILD)
    return [
      item('2.3', 'Проектирование', decision, 'responsible'),
      item('2.8', 'Строительство', decision, 'responsible'),
      item('2.8', 'Строительство', control, 'owner'),
    ]
  if (key === KEY_BUILD_2)
    return [
      // та же привязка, что и у первого ключа слитой должности, — одна строка в окне
      item('2.8', 'Строительство', control, 'owner'),
      item('4.7', null, milestone, 'responsible'),
    ]
  return []
}
