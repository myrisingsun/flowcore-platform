import type { ProcessRoles, ProcessStructure } from '../../src/api/processModel'
import type { ProcessNode } from '../../src/api/processes'
import { ownerKey } from './stageGrid'

/** Управленческая структура и роли процессов (спринт 60, ADR-48): синтетика «Синт-…». */

type Position = ProcessStructure['blocks'][number]['directions'][number]['positions'][number]
type Role = ProcessRoles['roles'][number]['role']

const names = ['Первый', 'Второй', 'Третий', 'Четвёртый', 'Пятый']

/** `people` — сколько сотрудников в должности; 0 — вакансия. */
export const position = (key: string, people = 1, extra: string[] = []): Position => ({
  key,
  keys: [key, ...extra],
  name: key.split('|').pop()!,
  employees: names.slice(0, people).map((n) => ({ fio: `Синт-${n} Иван Иванович` })),
  vacant: people === 0,
})

/**
 * Два блока: в «Деп 1» директор (слитая должность с двумя ключами) стоит в «Руководстве
 * департамента» (пустой id), аналитик и вакансия — в направлении; в «Деп 2» — инженер и должность без
 * ролей.
 */
export const DIRECTOR = 'Синт-Деп 1||Синт-Директор'
export const DIRECTOR_TWIN = 'Синт-Деп 1|Руководство департамента|Синт-Директор'
export const ANALYST = 'Синт-Деп 1|Синт-Блок 1|Синт-Аналитик'
export const VACANT = 'Синт-Деп 1|Синт-Блок 1|Синт-Эксперт'
export const ENGINEER = 'Синт-Деп 2|Синт-Блок 2|Синт-Инженер'
export const IDLE = 'Синт-Деп 2|Синт-Блок 2|Синт-Стажёр'
export const GONE = 'Синт-Деп 9||Синт-Прежняя должность'

export const structureFixture = (): ProcessStructure => ({
  import: { id: 12, file_name: 'synthetic.xlsx', structure_date: null },
  blocks: [
    {
      id: 'Синт-Деп 1',
      name: 'Синт-Деп 1',
      directions: [
        {
          id: '',
          name: 'Руководство департамента',
          positions: [position(DIRECTOR, 2, [DIRECTOR_TWIN])],
        },
        {
          id: 'Синт-Блок 1',
          name: 'Синт-Блок 1',
          positions: [position(ANALYST), position(VACANT, 0)],
        },
      ],
    },
    {
      id: 'Синт-Деп 2',
      name: 'Синт-Деп 2',
      directions: [
        { id: 'Синт-Блок 2', name: 'Синт-Блок 2', positions: [position(ENGINEER), position(IDLE)] },
      ],
    },
    {
      id: 'Синт-Деп 3',
      name: 'Синт-Деп 3',
      directions: [
        {
          id: '',
          name: 'Руководство департамента',
          positions: [position('Синт-Деп 3||Синт-Юрист')],
        },
      ],
    },
  ],
})

export const role = (code: Role, key: string, inOrgchart = true): ProcessRoles['roles'][number] => {
  const name = key.split('|').pop()!
  return {
    role: code,
    position_key: key,
    keys: [key],
    position: name,
    label: name,
    text: `${name} — Синт-Первый И.И.`,
    in_orgchart: inOrgchart,
    vacant: false,
  }
}

export const processRoles = (
  number: string,
  roles: ProcessRoles['roles'],
  missing = false,
): ProcessRoles => ({ process_number: number, roles, process_missing: missing })

export const ownedBy = (key: string, inOrgchart = true): Partial<ProcessNode> => {
  const name = key.split('|').pop()!
  return {
    owner: `${name} — Синт-Первый И.И.`,
    owner_key: key,
    roles_meta: [
      {
        role: 'owner',
        key,
        keys: [key],
        position: name,
        in_orgchart: inOrgchart,
        vacant: false,
        via_person: null,
        via_at: null,
      },
    ],
  }
}

// ---------- структура к демо-набору сетки (`developerGrid`) ----------

const BLOCKS: [string, string[]][] = [
  ['Синт-Блок управления и корпоративных функций', ['', 'Синт-Право']],
  ['Синт-Блок развития', ['Синт-Земля', 'Синт-Продукт и аналитика рынка']],
  ['Синт-Блок проектирования и строительства', ['Синт-Проект', 'Синт-Стройка', 'Синт-Сдача']],
  ['Синт-Блок финансов', ['Синт-Право', 'Синт-Экономика']],
  ['Синт-Блок продаж и сервиса', ['Синт-Продажи']],
  ['Синт-Блок без процессов', ['Синт-Архив']],
]
/** Длинные названия — для проверки переносов и высоты строк. */
const LONG: Record<number, string> = {
  2: 'Синт-Заместитель генерального директора по корпоративному управлению и внутреннему контролю',
  14: 'Синт-Руководитель направления технического надзора и взаимодействия с эксплуатацией',
  // одноимённые должности разных направлений
  7: 'Синт-Юрист',
  25: 'Синт-Юрист',
  24: 'Синт-Главный инженер проектов многоквартирных домов',
}

/** Двойная фамилия — для проверки, что ФИО не выходит за строку, столбец и лист. */
export const LONG_FIO = 'Синт-Верхнекамско-Синт-Преображенская Александра Константиновна'

/**
 * 36 должностей в шести блоках: владельцы демо-набора — 1…34 по порядку, последние две — без ролей.
 * Девятая — вакансия, на десятой — трое сотрудников, на четвёртой — длинная двойная фамилия.
 */
export function gridStructure(): ProcessStructure {
  const units = BLOCKS.flatMap(([block, list]) => list.map((direction) => ({ block, direction })))
  const last = units.length - 1
  const unitOf = (n: number) => (n > 34 ? last : Math.floor(((n - 1) * last) / 34))
  const all = Array.from({ length: 36 }, (_, i) => i + 1)
  return {
    import: { id: 12, file_name: 'synthetic.xlsx', structure_date: null },
    blocks: BLOCKS.map(([block, list]) => ({
      id: block,
      name: block,
      directions: list.map((direction) => ({
        id: direction,
        name: direction || 'Руководство блока',
        positions: all
          .filter((n) => {
            const unit = units[unitOf(n)]
            return unit.block === block && unit.direction === direction
          })
          .map((n) => ({
            ...position(ownerKey(n), n === 9 ? 0 : n === 10 ? 3 : 1),
            name: LONG[n] ?? `Синт-Должность ${n}`,
            ...(n === 4 ? { employees: [{ fio: LONG_FIO }] } : {}),
          })),
      })),
    })),
  }
}

/** Названия вымышленного демо-набора сервиса (ADR-38): реальная длина слов на карточках. */
export const DEMO_NAMES: Record<string, string> = {
  '1': 'Девелопмент и инвестиции',
  '1.1': 'Инвестиционный анализ',
  '1.1.1': 'Поиск и оценка земельных участков',
  '1.1.2': 'Финансовая модель проекта',
  '1.2': 'Получение исходно-разрешительной документации',
  '1.2.1': 'Оформление прав на земельный участок',
  '1.2.2': 'Согласование градостроительной документации',
  '2': 'Проектирование',
  '2.1': 'Разработка проектной документации',
  '2.1.1': 'Архитектурные решения',
  '2.1.2': 'Инженерные сети и сметы',
  '2.2': 'Экспертиза проектной документации',
  '3': 'Строительство',
  '3.1': 'Подготовка к строительству',
  '3.1.1': 'Тендеры и выбор подрядчиков',
  '3.2': 'Строительно-монтажные работы',
  '3.2.1': 'Календарно-сетевое планирование',
  '3.2.2': 'Строительный контроль',
  '3.3': 'Ввод объекта в эксплуатацию',
  '3.3.1': 'Получение разрешения на ввод',
  '4': 'Продажи и клиентский сервис',
  '4.1': 'Продажа жилой недвижимости',
  '4.1.1': 'Заключение договоров с покупателями',
  '4.1.2': 'Работа с покупателями',
  '4.2': 'Маркетинг и продвижение',
  '4.2.1': 'Рекламные кампании',
  '4.3': 'Послепродажное обслуживание',
  '4.3.1': 'Обработка гарантийных обращений',
  '5': 'Финансы и экономика',
  '5.1': 'Бюджетирование',
  '5.1.1': 'Формирование бюджета проекта',
  '5.2': 'Проектное финансирование',
  '5.2.1': 'Привлечение кредитных средств',
  '5.2.2': 'Расчёты с подрядчиками',
  '5.3': 'Бухгалтерский и налоговый учёт',
  '6': 'Управление персоналом',
  '6.1': 'Подбор и адаптация',
  '6.2': 'Кадровое делопроизводство',
  '6.2.1': 'Приём и увольнение',
  '7': 'Информационные технологии',
  '7.1': 'Развитие информационных систем',
}

/** Роли к демо-набору: 4.1.2 и 4.1.1 — по два исполнителя в разных блоках, 7.1 — двое в одном. */
export function gridRoles(processes: readonly ProcessNode[]): ProcessRoles[] {
  const two: Record<string, number[]> = { '4.1.2': [12, 21], '4.1.1': [6, 14], '7.1': [2, 3] }
  const none = new Set(['1.1.1', '2.2', '5.3'])
  return processes
    .filter((p) => p.number.includes('.') && !none.has(p.number))
    .map((p, i) =>
      processRoles(p.number, [
        ...(two[p.number] ?? [(i % 34) + 1]).map((n) => role('executor', ownerKey(n))),
        role('participant', ownerKey(((i + 9) % 34) + 1)),
        ...(i % 2 ? [role('informed', ownerKey(((i + 20) % 34) + 1))] : []),
      ]),
    )
}
