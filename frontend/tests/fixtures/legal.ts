import type {
  JdTemplate,
  JdVersion,
  LegalLinkReport,
  LegalPosition,
  LegalPositionDetail,
  LegalUnlinked,
} from '../../src/api/legal'
import type { PositionsTree } from '../../src/api/processes'

/**
 * Юридические должности (спринт 29): синтетические юрлица «ООО «Синт-N»» и должности
 * «Синт-…». ФИО нет — ни в штатном расписании, ни в дереве выбора (только вакансии).
 */

export const ENTITY_1 = 'ООО «Синт-1»'
export const ENTITY_2 = 'ООО «Синт-2»'

const ENGINEER_KEY = 'Синт-департамент|Синт-блок|Синт-Инженер'
const CHIEF_KEY = 'Синт-департамент||Синт-Начальник'

export function legalPositionsFixture(): LegalPosition[] {
  return [
    {
      id: 1,
      legal_entity: ENTITY_1,
      subdivision: 'Синт-отдел проектирования',
      name: 'Синт-Инженер-конструктор',
      rate: 2,
      source: 'file',
      is_active: true,
      management_key: ENGINEER_KEY,
      management: {
        key: ENGINEER_KEY,
        keys: [ENGINEER_KEY],
        name: 'Синт-Инженер',
        department: 'Синт-департамент',
        block: 'Синт-блок',
        in_orgchart: true,
      },
      has_functions: false,
      has_requirements: false,
    },
    {
      id: 2,
      legal_entity: ENTITY_1,
      subdivision: 'Синт-отдел снабжения',
      name: 'Синт-Экономист',
      rate: 1.5,
      source: 'file',
      is_active: true,
      management_key: null,
      management: null,
      has_functions: true,
      has_requirements: false,
    },
    {
      id: 3,
      legal_entity: ENTITY_2,
      subdivision: '',
      name: 'Синт-Юрист',
      rate: null,
      source: 'manual',
      is_active: true,
      management_key: null,
      management: null,
      has_functions: false,
      has_requirements: false,
    },
    {
      id: 4,
      legal_entity: ENTITY_2,
      subdivision: 'Синт-отдел кадров',
      name: 'Синт-Специалист',
      rate: 1,
      source: 'file',
      is_active: false,
      management_key: 'Синт-департамент|Синт-архив|Синт-Специалист',
      management: {
        key: 'Синт-департамент|Синт-архив|Синт-Специалист',
        keys: ['Синт-департамент|Синт-архив|Синт-Специалист'],
        name: 'Синт-Специалист',
        department: 'Синт-департамент',
        block: 'Синт-архив',
        in_orgchart: false,
      },
      has_functions: false,
      has_requirements: false,
    },
  ]
}

/** Карточка: собственной правки нет, содержание даёт связанная управленческая. */
export function legalDetailFixture(
  id: number,
  patch: Partial<LegalPositionDetail> = {},
): LegalPositionDetail {
  const base = legalPositionsFixture().find((p) => p.id === id)
  if (!base) throw new Error(`Нет должности ${id}`)
  const linked = base.management !== null
  return {
    ...base,
    functions: null,
    requirements: null,
    suggested: {
      functions: linked ? 'Синт-функция 1\nСинт-функция 2' : '',
      requirements: linked ? 'Синт-требование 1' : '',
      processes: linked ? [{ number: '1.1', name: 'Синт-процесс', roles: ['owner'] }] : [],
    },
    ...patch,
  }
}

/** Дерево выбора управленческой должности: одна загрузка, только вакансии (без ФИО). */
export function legalTreeFixture(): PositionsTree {
  const pos = (key: string, name: string) => ({ key, keys: [key], name, employees: [] })
  return {
    import: { id: 5, file_name: 'оргструктура.xlsx', structure_date: '2026-10-01' },
    departments: [
      {
        name: 'Синт-департамент',
        blocks: [
          {
            id: 'head',
            name: 'Руководство департамента',
            positions: [pos(CHIEF_KEY, 'Синт-Начальник')],
          },
          {
            id: 'b1',
            name: 'Синт-блок',
            positions: [pos(ENGINEER_KEY, 'Синт-Инженер')],
          },
        ],
      },
    ],
  }
}

export const CHIEF = CHIEF_KEY

export function unlinkedFixture(): LegalUnlinked[] {
  return [
    {
      key: CHIEF_KEY,
      keys: [CHIEF_KEY],
      name: 'Синт-Начальник',
      department: 'Синт-департамент',
      block: 'Руководство департамента',
    },
    {
      key: 'Синт-департамент|Синт-блок|Синт-Аналитик',
      keys: ['Синт-департамент|Синт-блок|Синт-Аналитик'],
      name: 'Синт-Аналитик',
      department: 'Синт-департамент',
      block: 'Синт-блок',
    },
  ]
}

export function linkReportFixture(patch: Partial<LegalLinkReport> = {}): LegalLinkReport {
  return {
    added: 2,
    updated: 1,
    deactivated: 1,
    links_changed: 3,
    duplicates: 1,
    management_only: 4,
    not_found: [5, 9],
    conflicts: [12],
    key_mismatch: [7],
    ...patch,
  }
}

export const NO_CHANGES: LegalLinkReport = {
  added: 0,
  updated: 0,
  deactivated: 0,
  links_changed: 0,
  duplicates: 0,
  management_only: 2,
  not_found: [],
  conflicts: [],
  key_mismatch: [],
}

/** Метки формы с описаниями — как отдаёт GET /legal/jd-template (jd_render.MARK_DESCRIPTIONS). */
export const MARKS: JdTemplate['marks'] = [
  { name: 'legal_entity', description: 'Юридическое лицо' },
  { name: 'subdivision', description: 'Подразделение юрлица (может быть пустым)' },
  { name: 'position', description: 'Название юридической должности' },
  { name: 'rate', description: 'Количество ставок, например «1,5» (может быть пустым)' },
  { name: 'management_position', description: 'Связанная управленческая должность' },
  { name: 'department', description: 'Департамент управленческой должности' },
  { name: 'block', description: 'Блок / направление управленческой должности' },
  { name: 'functions', description: 'Функции — список строк' },
  { name: 'requirements', description: 'Требования — список строк' },
  {
    name: 'processes',
    description: 'Процессы — список; у пункта поля number (номер), name (название), roles (роли)',
  },
  { name: 'general', description: 'Общие положения — список строк из раздела формы' },
  { name: 'rights', description: 'Права — список строк из раздела формы' },
  { name: 'responsibility', description: 'Ответственность — список строк из раздела формы' },
  { name: 'date', description: 'Дата формирования ДИ, «дд.мм.гггг»' },
]

export function jdTemplateFixture(patch: Partial<JdTemplate> = {}): JdTemplate {
  return {
    version: 3,
    file_name: 'Синт-форма ДИ.docx',
    sections: {
      general: 'Синт-общее положение 1\nСинт-общее положение 2',
      rights: 'Синт-право',
      responsibility: 'Синт-ответственность',
    },
    created_at: '2026-11-01T10:00:00+03:00',
    marks: MARKS,
    ...patch,
  }
}

export function jdVersionsFixture(): JdVersion[] {
  return [
    {
      version: 3,
      file_name: 'Синт-форма ДИ.docx',
      created_at: '2026-11-01T10:00:00+03:00',
      created_by: 'hr',
    },
    {
      version: 2,
      file_name: 'Синт-форма ДИ.docx',
      created_at: '2026-10-30T09:00:00+03:00',
      created_by: 'hr',
    },
    {
      version: 1,
      file_name: 'Типовая форма ДИ.docx',
      created_at: '2026-10-29T08:00:00+03:00',
      created_by: null,
    },
  ]
}
