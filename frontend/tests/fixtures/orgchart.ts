import type {
  OrgChart,
  OrgChartBlock,
  OrgChartDepartment,
  OrgMatrixLink,
  OrgPositionRef,
  OrgSubordination,
} from '../../src/api/orgchart'

/**
 * Обезличенные данные: должности и подразделения вымышленные, ФИО — заглушки
 * вида «Синт-Сотрудник <блок>-<должность>-<№>»; контакты — синтетические
 * (`synt-NNN@example.invalid`, `+7 000 000-00-NN`, ADR-16). Вакансия — строка без ФИО.
 * Как в API, строка руководителя блока — первая строка его должности (с его ФИО и контактами).
 */
const stubFio = (name: string, p: number, i: number) =>
  `Синт-Сотрудник ${name.slice(0, 3)}-${p + 1}-${i + 1}`

interface Contact {
  email: string
  phone: string
}
/** Источник синтетических контактов: счётчик на одну фикстуру. */
type Contacts = (() => Contact) | undefined

function contactSource(enabled: boolean): Contacts {
  if (!enabled) return undefined
  let n = 0
  return () => {
    n += 1
    return {
      email: `synt-${String(n).padStart(3, '0')}@example.invalid`,
      phone: `+7 000 000-00-${String(n % 100).padStart(2, '0')}`,
    }
  }
}

/**
 * Должность: название, штат, (необязательно) вакансий из штата — последние строки без ФИО —
 * и численность «с объектом» в режиме расчёта (по умолчанию = штат; база всегда = штат).
 */
type PositionRow = [string, number] | [string, number, number] | [string, number, number, number]

/**
 * Блок: численность расчёта (`overlay`) — сумма по должностям, как в API.
 * `fio` руководителя задаёт и признак вакансии; в ответ ФИО попадает только при `names`.
 */
function block(
  name: string,
  headPosition: string,
  headcount: number,
  positions: PositionRow[],
  overlay = false,
  fio?: string,
  names = false,
  contact?: Contacts,
): OrgChartBlock {
  // ключ руководителя — ключ его должности в блоке (как в API), иначе свой
  const at = positions.findIndex(([position]) => position === headPosition)
  const headKey = at >= 0 ? `${name}#${at}` : `${name}#head`
  const headContact = fio && names ? contact?.() : undefined
  const s1 = (row: PositionRow) => row[3] ?? row[1]
  const s0 = positions.reduce((s, row) => s + row[1], 0)
  const withObject = positions.reduce((s, row) => s + s1(row), 0)
  return {
    // как в API: пустой блок оргструктуры слит с «Руководство департамента», id = ''
    id: name === 'Руководство департамента' ? '' : name,
    name,
    headcount,
    vacancies: positions.reduce((s, row) => s + (row[2] ?? 0), 0),
    head: {
      key: headKey,
      keys: [headKey],
      position: headPosition,
      level: 3,
      // руководитель без ФИО в оргструктуре — вакансия (не ПДн, в API не зависит от with_names)
      vacant: !fio,
      ...(fio && names ? { fio, ...headContact } : {}),
    },
    units_s0: overlay ? s0 : null,
    units_s1: overlay ? withObject : null,
    delta_units: overlay ? withObject - s0 : null,
    positions: positions.map((row, i) => {
      const [position, fact, vacancies = 0] = row
      // строка руководителя — первая в его должности; руководитель-вакансия — строка без ФИО
      const employee = (e: number) =>
        i === at && e === 0 && fio
          ? { fio, ...headContact }
          : e < fact - vacancies
            ? { fio: stubFio(name, i, e), ...contact?.() }
            : { fio: null }
      return {
        key: `${name}#${i}`,
        keys: [`${name}#${i}`],
        position,
        fact,
        vacancies,
        level: null,
        units_s0: overlay ? fact : null,
        units_s1: overlay ? s1(row) : null,
        delta_units: overlay ? s1(row) - fact : null,
        ...(names ? { employees: Array.from({ length: fact }, (_, e) => employee(e)) } : {}),
      }
    }),
  }
}

/**
 * Копия блока с другим id и именем: ключи должностей и руководителя — с префиксом id,
 * как у разных блоков в API (id прямоугольников должностей не повторяются).
 */
export function copyBlock(source: OrgChartBlock, id: string, name = id): OrgChartBlock {
  const rekey = (key: string) => `${id}/${key}`
  return {
    ...source,
    id,
    name,
    head: source.head
      ? { ...source.head, key: rekey(source.head.key), keys: source.head.keys.map(rekey) }
      : null,
    positions: source.positions.map((p) => ({
      ...p,
      key: rekey(p.key),
      keys: p.keys.map(rekey),
    })),
  }
}

function dept(name: string, blocks: OrgChartBlock[]): OrgChartDepartment {
  const total = blocks.reduce((s, b) => s + b.headcount, 0)
  const vacancies = blocks.reduce((s, b) => s + b.vacancies, 0)
  const has = blocks.some((b) => b.units_s0 !== null)
  const s0 = blocks.reduce((s, b) => s + (b.units_s0 ?? b.headcount), 0)
  const s1 = blocks.reduce((s, b) => s + (b.units_s1 ?? b.units_s0 ?? b.headcount), 0)
  return {
    name,
    total_fact: total,
    vacancies,
    units_s0: has ? s0 : null,
    units_s1: has ? s1 : null,
    delta_units: has ? s1 - s0 : null,
    blocks,
  }
}

/**
 * Конец связи подчинения — как в API: ключи должности и подпись, без ФИО. Должность ищется
 * по названию (в блоке `block`, если задан).
 */
function positionRef(
  departments: OrgChartDepartment[],
  position: string,
  block?: string,
): OrgPositionRef {
  for (const d of departments)
    for (const b of d.blocks) {
      const p = b.positions.find((x) => x.position === position)
      if (p && (block === undefined || b.name === block))
        return { key: p.key, keys: p.keys, position, department: d.name, block: b.name }
    }
  throw new Error(`В фикстуре нет должности «${position}»`)
}

/**
 * Подчинение «Главного инженера проекта» для окна должности (`GET /orgchart/subordination`):
 * административный руководитель по «Уровню», матричных руководителей нет, матрично ему подчинён
 * специалист по закупкам (как в `orgchartFixture({ matrix: true })`). Без ФИО.
 */
export function subordinationFixture(): OrgSubordination {
  const { departments } = orgchartFixture().root
  return {
    admin: positionRef(departments, 'Начальник сметного отдела'),
    admin_rule: 'level',
    matrix: [],
    matrix_subordinates: [positionRef(departments, 'Специалист по закупкам')],
  }
}

/** Матричная связь «должность → её матричный руководитель» (по названиям должностей). */
export const matrixLink = (
  departments: OrgChartDepartment[],
  source: string,
  target: string,
): OrgMatrixLink => ({
  source: positionRef(departments, source),
  target: positionRef(departments, target),
})

export interface Options {
  overlay?: boolean
  names?: boolean
  /** почта и телефон (только вместе с `names`, как в API) */
  contacts?: boolean
  /** три матричные связи (`matrix`): внутри департамента, между департаментами и на руководителя */
  matrix?: boolean
}

/**
 * Факт 30 человек, вакансий 2: в «Сметы» — у сметчика, в «Закупки» — руководитель блока;
 * у каждого блока руководитель — строка одной из его должностей. В расчёте +4 у блока
 * «Клиентский сервис» (менеджеры +3, поддержка +1) и +2 у «Проектирование» (инженеры +1,
 * главный инженер проекта +1).
 *
 * Матричное подчинение (`matrix`): специалист поддержки → директор департамента клиентского
 * сервиса (соседний блок), специалист по закупкам → главный инженер проекта (другой
 * департамент), инженер-проектировщик → начальник сметного отдела (руководитель «Смет»: он один
 * в должности, прямоугольника нет — линия к карточке блока).
 */
export function orgchartFixture({
  overlay = false,
  names = false,
  contacts = false,
  matrix = false,
}: Options = {}): OrgChart {
  const withContacts = names && contacts
  const c = contactSource(withContacts)
  const departments = [
    dept('Департамент клиентского сервиса', [
      block(
        'Клиентский сервис',
        'Руководитель клиентского сервиса',
        10,
        [
          ['Менеджер по работе с клиентами', 8, 0, 11],
          ['Руководитель клиентского сервиса', 1],
          ['Специалист поддержки', 1, 0, 2],
        ],
        overlay,
        'Синт-Иванов Иван Иванович',
        names,
        c,
      ),
      block(
        'Руководство департамента',
        'Директор департамента клиентского сервиса',
        2,
        [['Директор департамента клиентского сервиса', 2]],
        overlay,
        'Синт-Петрова Анна Сергеевна',
        names,
        c,
      ),
    ]),
    dept('Департамент проектирования', [
      block(
        'Проектирование',
        'Главный инженер проекта',
        12,
        [
          ['Инженер-проектировщик', 9, 0, 10],
          ['Главный инженер проекта', 3, 0, 4],
        ],
        overlay,
        'Синт-Сидоров Пётр Ильич',
        names,
        c,
      ),
      block(
        'Сметы',
        'Начальник сметного отдела',
        3,
        [
          ['Начальник сметного отдела', 1],
          ['Сметчик', 2, 1],
        ],
        overlay,
        'Синт-Кузнецова Мария Олеговна',
        names,
        c,
      ),
    ]),
    dept('Департамент закупок', [
      block(
        'Закупки',
        'Руководитель закупок',
        3,
        [
          ['Руководитель закупок', 1, 1],
          ['Специалист по закупкам', 2],
        ],
        false,
        undefined,
        names,
        c,
      ),
    ]),
  ]
  const total = departments.reduce((s, d) => s + d.total_fact, 0)
  const vacancies = departments.reduce((s, d) => s + d.vacancies, 0)
  return {
    import: { id: 7, file_name: 'org_2026-09-17.xlsx', structure_date: '2026-09-17' },
    with_names: names,
    with_contacts: withContacts,
    overlay: overlay ? { version_id: 55, request_number: 'З-2026-001', version_no: 2 } : null,
    root: {
      name: 'Акционер / руководство',
      total_fact: total,
      vacancies,
      units_s0: overlay ? total : null,
      units_s1: overlay ? total + 6 : null,
      delta_units: overlay ? 6 : null,
      departments,
    },
    matrix: matrix
      ? [
          matrixLink(
            departments,
            'Специалист поддержки',
            'Директор департамента клиентского сервиса',
          ),
          matrixLink(departments, 'Специалист по закупкам', 'Главный инженер проекта'),
          matrixLink(departments, 'Инженер-проектировщик', 'Начальник сметного отдела'),
        ]
      : [],
  }
}

/**
 * Пунктир над прямоугольником: департамент из трёх одинаковых блоков «Проектирование» в ряд;
 * матричная связь — от инженера-проектировщика первого блока к главному инженеру проекта
 * третьего. Линия проходит над названием «Главный инженер проекта» среднего блока.
 */
export function matrixOverBoxFixture(): OrgChart {
  const chart = orgchartFixture()
  const design = chart.root.departments[1].blocks[0]
  const names = ['Синт-блок 1', 'Синт-блок 2', 'Синт-блок 3']
  const departments = [
    dept(
      'Синт-департамент',
      names.map((name) => copyBlock(design, name)),
    ),
  ]
  const total = departments[0].total_fact
  return {
    ...chart,
    root: {
      ...chart.root,
      total_fact: total,
      vacancies: departments[0].vacancies,
      departments,
    },
    matrix: [
      {
        source: positionRef(departments, 'Инженер-проектировщик', names[0]),
        target: positionRef(departments, 'Главный инженер проекта', names[2]),
      },
    ],
  }
}

/**
 * Синтетическая структура для замеров: ~368 сотрудников, ~215 должностей, вакансия — в первой
 * должности второго блока каждого департамента; `names` — с ФИО-заглушками,
 * `contacts` (вместе с `names`) — с синтетическими контактами.
 */
export function syntheticOrgchart({
  names = false,
  contacts = false,
}: { names?: boolean; contacts?: boolean } = {}): OrgChart {
  const withContacts = names && contacts
  const c = contactSource(withContacts)
  const departments: OrgChartDepartment[] = []
  let positionsCount = 0
  const target = 368
  for (let d = 0; d < 8; d++) {
    const blocks: OrgChartBlock[] = []
    for (let b = 0; b < 5; b++) {
      const rows: PositionRow[] = []
      for (let p = 0; p < 6 && positionsCount < 215; p++) {
        const fact = positionsCount < target - 215 ? 2 : 1
        const vacant = b === 1 && p === 0 ? 1 : 0
        // в расчёте +1 у первой должности первого блока департамента
        const withObject = fact + (b === 0 && p === 0 ? 1 : 0)
        rows.push([
          `Должность ${d + 1}.${b + 1}.${p + 1} (ведущий специалист)`,
          fact,
          vacant,
          withObject,
        ])
        positionsCount++
      }
      if (rows.length === 0) continue
      blocks.push(
        block(
          `Блок ${d + 1}.${b + 1} с длинным названием функции`,
          `Руководитель блока ${d + 1}.${b + 1}`,
          rows.reduce((s, r) => s + r[1], 0),
          rows,
          true,
          `Руководитель-${d + 1}.${b + 1} Тестовый`,
          names,
          c,
        ),
      )
    }
    if (blocks.length) departments.push(dept(`Департамент № ${d + 1}`, blocks))
  }
  const total = departments.reduce((s, x) => s + x.total_fact, 0)
  const vacancies = departments.reduce((s, x) => s + x.vacancies, 0)
  return {
    import: { id: 1, file_name: 'synthetic.xlsx', structure_date: '2026-09-17' },
    with_names: names,
    with_contacts: withContacts,
    overlay: { version_id: 1, request_number: 'З-2026-001', version_no: 1 },
    root: {
      name: 'Акционер / руководство',
      total_fact: total,
      vacancies,
      units_s0: total,
      units_s1: total + 8,
      delta_units: 8,
      departments,
    },
    matrix: [],
  }
}
