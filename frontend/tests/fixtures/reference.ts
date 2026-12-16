import type { AuditPage, Driver, Position, Setting } from '../../src/api/reference'

/** Обезличенные справочники для адаптивных e2e: драйверы, G01–G09, журнал, карточка должности. */
export const DRIVERS: Driver[] = [
  {
    code: 'D01',
    name: 'Количество объектов в эксплуатации',
    unit: 'шт',
    logic: 'Сумма объектов портфеля и нового объекта (P01)',
    base_value: 12,
    base_value_source: 'Портфель на 01.09.2026',
    positions_count: 14,
  },
  {
    code: 'D07',
    name: 'Продаваемая площадь, тыс. м²',
    unit: 'тыс. м²',
    logic: 'P03 / 1000; для апартаментов и коммерции — отдельные нормативы',
    base_value: 418.5,
    base_value_source: 'План продаж',
    positions_count: 9,
  },
]

export const SETTINGS: Setting[] = [
  { code: 'G01', name: 'Объектов в портфеле', value: 12, unit: 'шт', comment: 'На начало года' },
  { code: 'G09', name: 'Порог округления', value: null, unit: 'FTE', comment: null },
]

export const AUDIT: AuditPage = {
  total: 2,
  items: [
    {
      ts: '2026-09-25T10:00:00Z',
      user_login: 'admin',
      entity: 'driver',
      entity_key: 'D07',
      field: 'base_value',
      old_value: '410',
      new_value: '418.5',
      comment: 'Уточнён план продаж на 2026 год с учётом новых очередей',
    },
    {
      ts: '2026-09-24T09:30:00Z',
      user_login: 'admin',
      entity: 'position',
      entity_key: 'energy-engineer',
      field: 'norm_input',
      old_value: null,
      new_value: '1.5',
      comment: null,
    },
  ],
}

export const positionDetail = (key: string): Position => ({
  key,
  name: 'Инженер-энергетик',
  department: 'СГИ',
  block: null,
  subdivision_id: 10,
  subdivision_name: 'Служба главного инженера',
  business_unit: 'Эксплуатация',
  calc_type: 'driver',
  driver_code: 'D01',
  driver_name: 'Количество объектов в эксплуатации',
  norm_input: 1.5,
  norm_source: 'Норматив отрасли',
  base_min: 1,
  load_phase: 'Эксплуатация',
  rationale: 'Один инженер на полтора объекта в эксплуатации.',
  is_active: true,
  fact: 2,
  norm_status: 'input',
  fm: null,
  requirements_note: null,
  processes: [],
  control_points: [],
})

const side = (units: number) => ({
  fact: 4,
  units_s0: 4,
  units_s1: units,
  delta_units: units - 4,
  fte_s0: 4,
  fte_s1: units - 0.25,
  delta_fte: units - 4.25,
})

/** GET /compare: две версии запроса ЧС-2026-007, строка «только справа» и итог. */
export const requestCompareFixture = () => ({
  left: {
    version_id: 70,
    request_number: 'ЧС-2026-007',
    version_no: 1,
    object_name: 'ЖК Тестовый',
  },
  right: {
    version_id: 70,
    request_number: 'ЧС-2026-007',
    version_no: 2,
    object_name: 'ЖК Тестовый',
  },
  rows: [
    {
      key: 'gip',
      business_unit: 'Проектировщики',
      subdivision: 'Отдел технического надзора',
      position: 'Главный инженер проекта',
      presence: 'both' as const,
      left: side(6),
      right: side(7),
      diff: { units_s1: 1, delta_units: 1, fte_s1: 1, delta_fte: 1 },
    },
    {
      key: 'cs',
      business_unit: 'Клиентский сервис',
      subdivision: 'Отдел продаж',
      position: 'Менеджер по продажам',
      presence: 'right_only' as const,
      left: null,
      right: side(11),
      diff: { units_s1: 11, delta_units: 7, fte_s1: 10.75, delta_fte: 6.75 },
    },
  ],
  totals: {
    left: side(6),
    right: side(18),
    diff: { units_s1: 12, delta_units: 8, fte_s1: 11.75, delta_fte: 7.75 },
  },
})
