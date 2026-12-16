import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN, json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

/** Урезанный docs/seed/params.json. */
const SCHEMA = {
  object_params: [
    { code: 'P01', name: 'Количество объектов', unit: 'шт', group: 'А. Масштаб объекта' },
    { code: 'P03', name: 'Продаваемая площадь, всего', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P04', name: 'в т.ч. апартаменты', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P05', name: 'в т.ч. коммерческие помещения', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P10', name: 'Класс объекта', unit: 'класс', group: 'А. Масштаб объекта' },
    { code: 'P11', name: 'Дата начала реализации', unit: 'дата', group: 'Б. Сроки реализации' },
    {
      code: 'P17',
      name: 'Плановый темп продаж',
      unit: 'лотов/мес',
      group: 'В. Интенсивность нагрузки',
    },
    {
      code: 'P24',
      name: 'Создание отдельного юридического лица',
      unit: 'да / нет',
      group: 'Г. Организационно-финансовые условия',
    },
  ],
  phases: [
    { code: 'F1', name: 'Проектирование (вкл. ИРД)' },
    { code: 'F2', name: 'СМР' },
  ],
  validation: ['P04+P05<=P03', 'P07+P08+P09==P06'],
  enums: { P10: ['премиум', 'бизнес', 'комфорт'], P24: ['да', 'нет'] },
}

const REQUEST = {
  id: 7,
  number: 'ЧС-2026-007',
  request_date: '2026-09-01',
  initiator: 'HR',
  basis: 'Решение',
  object_name: 'ЖК Тестовый',
  object_type: 'Очередь',
  params: { P01: 3, P03: 42000, P04: 38000, P05: 4000, F1: 1, F2: 0 },
  milestones: {},
  special_conditions: '',
  copied_from_id: null,
  warnings: [],
}

const TOTALS_V2 = {
  fact: 368,
  units_s0: 368,
  units_s1: 378,
  delta_units: 10,
  fte_s0: 367.5,
  fte_s1: 377.83,
  delta_fte: 10.33,
}
const V1 = {
  id: 11,
  request_id: 7,
  version_no: 1,
  calculated_at: '2026-09-25T10:00:00Z',
  calculated_by: 'admin',
  totals: { ...TOTALS_V2, units_s1: 380, delta_units: 12 },
  by_business_unit: [],
}
const V2 = {
  ...V1,
  id: 12,
  version_no: 2,
  calculated_at: '2026-09-26T10:00:00Z',
  totals: TOTALS_V2,
}

const pos = (key: string, name: string, bu: string, delta: number, status = 'fixed') => ({
  position_key: key,
  business_unit: bu,
  subdivision: 'Отдел',
  department: null,
  block: null,
  position: name,
  fact: 4,
  norm_applied: 1.5,
  norm_status: status,
  driver_code: 'D07',
  driver_s0: 10,
  driver_s1: 12,
  fte_s0: 4,
  fte_s1: 4 + delta,
  units_s0: 4,
  units_s1: 4 + delta,
  delta_units: delta,
  delta_fte: delta,
})
const RESULTS = [
  pos('gip', 'ГИП', 'Проектировщики', 2),
  pos('pto', 'Инженер ПТО', 'Управление', 0, 'from_fact'),
  pos('cs', 'Менеджер по продажам', 'Клиентский сервис', 7),
]

const base = (user: typeof ADMIN | typeof VIEWER = ADMIN) => ({
  'GET /auth/me': () => json(user),
  'GET /params/schema': () => json(SCHEMA),
})

describe('форма «Новый запрос»', () => {
  it('генерирует поля, группы, единицы и перечисления из /params/schema', async () => {
    mockApi(base())
    renderApp('/developer/requests/new')

    expect(await screen.findByLabelText(/^P03 · Продаваемая площадь/)).toBeInTheDocument()
    for (const title of [
      'А. Масштаб объекта',
      'Б. Сроки реализации',
      'В. Интенсивность нагрузки',
      'Г. Организационно-финансовые условия',
    ])
      expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.getAllByText('м²').length).toBe(3)
    expect(screen.getByText('лотов/мес')).toBeInTheDocument()

    const classSelect = screen.getByLabelText(/^P10 · Класс объекта/)
    expect(
      within(classSelect)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['— не выбрано —', 'премиум', 'бизнес', 'комфорт'])
    expect(screen.getByLabelText(/^P11 · /)).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText(/^P24 · /)).toBeInstanceOf(HTMLSelectElement)
    expect(screen.getByRole('checkbox', { name: /F2/ })).toBeInTheDocument()
    expect(screen.getByLabelText(/^K · Коэффициент одновременности/)).toBeInTheDocument()
  })

  it('предупреждения блокируют «Рассчитать» и объясняют причину', async () => {
    mockApi(base())
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText(/^P03 · /), '100')
    await user.type(screen.getByLabelText(/^P04 · /), '80')
    await user.type(screen.getByLabelText(/^P05 · /), '40')

    expect(
      await screen.findByText(/Сумма P04 \+ P05 \(120\) больше, чем P03 \(100\)/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Рассчитать' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()

    await user.clear(screen.getByLabelText(/^P05 · /))
    await user.type(screen.getByLabelText(/^P05 · /), '10')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Рассчитать' })).toBeEnabled())
  })

  it('проверяет числа в строке', async () => {
    mockApi(base())
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText(/^P17 · /), 'abc')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    expect((await screen.findAllByText('Введите число не меньше 0')).length).toBe(1)
    expect(screen.getByText('Укажите наименование объекта')).toBeInTheDocument()
  })

  it('«Рассчитать» сохраняет (пустые числовые = 0), считает и открывает результат', async () => {
    let sent: { params: Record<string, unknown> } | undefined
    const fetchMock = mockApi({
      ...base(),
      'POST /requests': (init) => {
        sent = JSON.parse(String(init?.body))
        return json({ ...REQUEST, warnings: [] }, 201)
      },
      'POST /requests/7/calculate': () => json(V1),
      'GET /requests/7': () => json(REQUEST),
      'GET /requests/7/versions': () => json([V1]),
      'GET /versions/11/results?group_by=position': () => json(RESULTS),
      'GET /requests?limit=50&offset=0': () => json({ items: [], total: 0 }),
    })
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText('Наименование объекта'), 'ЖК Тестовый')
    await user.type(screen.getByLabelText(/^P03 · /), '1000,5')
    await user.click(screen.getByRole('checkbox', { name: /F1/ }))
    await user.click(screen.getByRole('button', { name: 'Рассчитать' }))

    expect(await screen.findByText('Численность в базе')).toBeInTheDocument()
    expect(sent?.params).toMatchObject({ P01: 0, P03: 1000.5, P04: 0, F1: 1, F2: 0 })
    expect(sent?.params).not.toHaveProperty('K')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/requests/7/calculate',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('для viewer форма только для чтения', async () => {
    mockApi({ ...base(VIEWER), 'GET /requests/7': () => json(REQUEST) })
    renderApp('/developer/requests/7/edit')

    const area = await screen.findByLabelText(/^P03 · /)
    expect(area).toBeDisabled()
    expect(area).toHaveValue('42000')
    expect(screen.queryByRole('button', { name: 'Рассчитать' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    expect(screen.getByText(/Режим просмотра/)).toBeInTheDocument()
  })
})

describe('«Результат расчёта»', () => {
  const resultHandlers = (user: typeof ADMIN | typeof VIEWER = ADMIN) => ({
    ...base(user),
    'GET /requests/7': () => json(REQUEST),
    'GET /requests/7/versions': () => json([V1, V2]),
    'GET /versions/12/results?group_by=position': () => json(RESULTS),
    'GET /versions/11/results?group_by=position': () => json(RESULTS.slice(0, 1)),
    'GET /versions/11': () => json(V1),
  })

  it('показывает карточки, версии и таблицу с группировкой по БЮ', async () => {
    mockApi(resultHandlers())
    renderApp('/developer/requests/7/result')

    expect(await screen.findByText('Численность в базе')).toBeInTheDocument()
    const label = (text: string) =>
      screen.getByText(text).closest('div')?.parentElement as HTMLElement
    expect(within(label('С новым объектом')).getByText('378')).toBeInTheDocument()
    expect(within(label('Прирост, шт. ед.')).getByText('+10')).toBeInTheDocument()
    expect(within(label('Прирост, FTE')).getByText('+10,33')).toBeInTheDocument()
    expect(screen.getByText('Запрос ЧС-2026-007 · версия 2 от 26.09.2026')).toBeInTheDocument()

    expect(await screen.findByText('ГИП')).toBeInTheDocument()
    expect(within(screen.getByRole('table')).getByText('Проектировщики')).toBeInTheDocument()
    expect(screen.getByText('Из факта (не подтв.)')).toBeInTheDocument()
    expect(screen.getAllByText('Фикс')).toHaveLength(2)
  })

  it('фильтр «только с приростом» скрывает должности без прироста', async () => {
    mockApi(resultHandlers())
    renderApp('/developer/requests/7/result')
    const user = userEvent.setup()

    expect(await screen.findByText('Инженер ПТО')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Только с приростом' }))

    expect(screen.queryByText('Инженер ПТО')).not.toBeInTheDocument()
    expect(screen.getByText('ГИП')).toBeInTheDocument()
    expect(screen.getByText('Менеджер по продажам')).toBeInTheDocument()
  })

  it('переключает версии расчёта', async () => {
    mockApi(resultHandlers())
    renderApp('/developer/requests/7/result')
    const user = userEvent.setup()

    const panel = await screen.findByRole('complementary', { name: 'Версии расчёта' })
    expect(within(panel).getByRole('button', { name: /Версия 2/ })).toHaveAttribute(
      'aria-current',
      'true',
    )
    await user.click(within(panel).getByRole('button', { name: /Версия 1/ }))

    expect(
      await screen.findByText('Запрос ЧС-2026-007 · версия 1 от 25.09.2026'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Инженер ПТО')).not.toBeInTheDocument()
  })

  it('«Скопировать запрос» открывает копию на редактирование', async () => {
    const copy = { ...REQUEST, id: 8, number: 'ЧС-2026-008', copied_from_id: 7 }
    const fetchMock = mockApi({
      ...resultHandlers(),
      'POST /requests/7/copy': () => json(copy, 201),
      'GET /requests/8': () => json(copy),
      'GET /requests?limit=50&offset=0': () => json({ items: [], total: 0 }),
    })
    renderApp('/developer/requests/7/result')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Скопировать запрос' }))

    expect(await screen.findByText('Запрос ЧС-2026-008')).toBeInTheDocument()
    expect(screen.getByLabelText(/^P03 · /)).toHaveValue('42000')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/requests/7/copy',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('viewer не видит «Пересчитать» и «Скопировать запрос»', async () => {
    mockApi(resultHandlers(VIEWER))
    renderApp('/developer/requests/7/result')

    expect(await screen.findByText('Численность в базе')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Пересчитать' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Скопировать запрос' })).not.toBeInTheDocument()
  })

  it('ошибка 422 при пересчёте показывает причину', async () => {
    mockApi({
      ...resultHandlers(),
      'POST /requests/7/calculate': () => problem(422, 'Расчёт невозможен: P04+P05 больше P03'),
    })
    renderApp('/developer/requests/7/result')

    await userEvent.click(await screen.findByRole('button', { name: 'Пересчитать' }))
    expect(await screen.findByText('Расчёт невозможен: P04+P05 больше P03')).toBeInTheDocument()
  })
})
