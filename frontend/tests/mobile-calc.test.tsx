import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'
import { ADMIN, json, mockApi, renderApp, testUser } from './helpers'

/** Текущий адрес приложения (MemoryRouter). */
const location = { current: '' }
function LocationProbe() {
  const { pathname, search } = useLocation()
  useEffect(() => {
    location.current = pathname + search
  }, [pathname, search])
  return null
}

function renderWithLocation(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

/**
 * Спринт 24, численность на телефоне и планшете: пошаговая форма запроса (< 768), структура
 * «дерево → карточка → назад» (< 1024), таблицы → карточки (< 768). Ширина — мок matchMedia.
 */

/** Ширина окна для matchMedia: (min-width: Npx) совпадает, если width ≥ N. */
function viewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
  })
}

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

const SCHEMA = {
  object_params: [
    { code: 'P01', name: 'Количество объектов', unit: 'шт', group: 'А. Масштаб объекта' },
    { code: 'P03', name: 'Продаваемая площадь, всего', unit: 'м²', group: 'А. Масштаб объекта' },
  ],
  phases: [
    { code: 'F1', name: 'Проектирование (вкл. ИРД)' },
    { code: 'F2', name: 'СМР' },
  ],
  validation: [],
  enums: {},
}

const REQUEST = {
  id: 7,
  number: 'ЧС-2026-007',
  request_date: '2026-09-01',
  initiator: 'HR',
  basis: 'Решение',
  object_name: 'ЖК Тестовый',
  object_type: 'Очередь',
  params: { P01: 3, P03: 42000, F1: 1, F2: 0 },
  milestones: {},
  special_conditions: '',
  copied_from_id: null,
  warnings: [],
}

const TOTALS = {
  fact: 8,
  units_s0: 8,
  units_s1: 10,
  delta_units: 2,
  fte_s0: 8,
  fte_s1: 10,
  delta_fte: 2,
}

const VERSION = {
  id: 11,
  request_id: 7,
  version_no: 1,
  calculated_at: '2026-09-25T10:00:00Z',
  calculated_by: 'admin',
  totals: TOTALS,
  by_business_unit: [],
}

const RESULTS = [
  {
    position_key: 'gip',
    business_unit: 'Проектировщики',
    subdivision: 'Отдел',
    department: null,
    block: null,
    position: 'ГИП',
    fact: 4,
    norm_applied: 1.5,
    norm_status: 'fixed',
    driver_code: 'D07',
    driver_s0: 10,
    driver_s1: 12,
    fte_s0: 4,
    fte_s1: 6,
    units_s0: 4,
    units_s1: 6,
    delta_units: 2,
    delta_fte: 2,
  },
]

const steps = () => screen.getByLabelText('Разделы запроса')
/** Заголовки разделов формы (без блока загрузки файла). */
const sectionHeading = () =>
  screen.getAllByRole('heading', { level: 3 }).filter((h) => h.closest('fieldset'))

describe('форма запроса на телефоне — пошагово', () => {
  it('один раздел на экран, «Далее» проверяет шаг, «Назад» возвращает', async () => {
    viewport(375)
    mockApi({ 'GET /auth/me': () => json(ADMIN), 'GET /params/schema': () => json(SCHEMA) })
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    expect(await screen.findByText('Шаг 1 из 6')).toBeInTheDocument()
    expect(sectionHeading().map((h) => h.textContent)).toEqual(['Реквизиты и основание'])
    expect(within(steps()).getByRole('button', { current: 'step' })).toHaveTextContent(
      'Реквизиты и основание',
    )
    expect(screen.getByRole('button', { name: 'Назад' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Рассчитать' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(screen.getByText('Шаг 2 из 6')).toBeInTheDocument()
    expect(sectionHeading().map((h) => h.textContent)).toEqual(['Сведения об объекте'])

    // обязательное наименование не заполнено — шаг не меняется, ошибка у поля
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(await screen.findByText('Укажите наименование объекта')).toBeInTheDocument()
    expect(screen.getByText('Шаг 2 из 6')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Наименование объекта'), 'ЖК Тестовый')
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(await screen.findByText('Шаг 3 из 6')).toBeInTheDocument()
    expect(screen.getByLabelText(/^P03 · /)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Назад' }))
    expect(screen.getByText('Шаг 2 из 6')).toBeInTheDocument()
    // значение сохраняется при переходах между шагами
    expect(screen.getByLabelText('Наименование объекта')).toHaveValue('ЖК Тестовый')
  })

  it('на шаге вех — карточки вех, «+ Добавить веху» доступна', async () => {
    viewport(375)
    mockApi({ 'GET /auth/me': () => json(ADMIN), 'GET /params/schema': () => json(SCHEMA) })
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await screen.findByText('Шаг 1 из 6')
    await user.click(within(steps()).getByRole('button', { name: /Вехи КСГ/ }))
    expect(screen.getByText('Шаг 5 из 6')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '+ Добавить веху' }))
    await user.click(screen.getByRole('button', { name: '+ Добавить веху' }))
    expect(screen.getByLabelText('Название вехи 2')).toBeInTheDocument()
    expect(screen.getByLabelText('Фаза вехи 2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Удалить веху 1' }))
    expect(screen.queryByLabelText('Название вехи 2')).not.toBeInTheDocument()
  })

  it('смена шага и удаление вехи — без перехода поля из управляемого в неуправляемое', async () => {
    viewport(375)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /params/schema': () => json(SCHEMA),
      'GET /requests/7': () => json(REQUEST),
    })
    renderApp('/developer/requests/7/edit')
    const user = userEvent.setup()

    expect(await screen.findByText('Шаг 1 из 6')).toBeInTheDocument()
    for (let step = 2; step <= 6; step += 1) {
      await user.click(screen.getByRole('button', { name: 'Далее' }))
      expect(await screen.findByText(`Шаг ${step} из 6`)).toBeInTheDocument()
    }
    await user.click(within(steps()).getByRole('button', { name: /Вехи КСГ/ }))
    await user.click(screen.getByRole('button', { name: '+ Добавить веху' }))
    await user.click(screen.getByRole('button', { name: '+ Добавить веху' }))
    await user.type(screen.getByLabelText('Название вехи 2'), 'Сдача')
    await user.click(screen.getByRole('button', { name: 'Удалить веху 1' }))
    expect(screen.getByLabelText('Название вехи 1')).toHaveValue('Сдача')
    for (let step = 4; step >= 1; step -= 1) {
      await user.click(screen.getByRole('button', { name: 'Назад' }))
      expect(screen.getByText(`Шаг ${step} из 6`)).toBeInTheDocument()
    }
    // значения полей на шагах — свои, не соседнего шага
    expect(screen.getByLabelText('Инициатор')).toHaveValue('HR')
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(screen.getByLabelText('Наименование объекта')).toHaveValue('ЖК Тестовый')

    const switched = errors.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((text) =>
        /controlled input to be uncontrolled|uncontrolled input to be controlled/.test(text),
      )
    errors.mockRestore()
    expect(switched).toEqual([])
  })

  it('«Рассчитать» — на последнем шаге; ошибка в другом шаге открывает этот шаг', async () => {
    viewport(375)
    let sent: { object_name: string } | undefined
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /params/schema': () => json(SCHEMA),
      'POST /requests': (init) => {
        sent = JSON.parse(String(init?.body))
        return json(REQUEST, 201)
      },
      'POST /requests/7/calculate': () => json(VERSION),
      'GET /requests/7': () => json(REQUEST),
      'GET /requests/7/versions': () => json([VERSION]),
      'GET /versions/11/results?group_by=position': () => json(RESULTS),
    })
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await screen.findByText('Шаг 1 из 6')
    await user.click(within(steps()).getByRole('button', { name: /Особые условия/ }))
    expect(screen.getByText('Шаг 6 из 6')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Далее' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Рассчитать' }))
    expect(await screen.findByText('Шаг 2 из 6')).toBeInTheDocument()
    expect(screen.getByText('Укажите наименование объекта')).toBeInTheDocument()
    // фокус — на первое поле с ошибкой в открытом шаге
    await waitFor(() => expect(screen.getByLabelText('Наименование объекта')).toHaveFocus())

    await user.type(screen.getByLabelText('Наименование объекта'), 'ЖК Тестовый')
    await user.click(within(steps()).getByRole('button', { name: /Особые условия/ }))
    await user.click(screen.getByRole('button', { name: 'Рассчитать' }))

    expect(await screen.findByText('Численность в базе')).toBeInTheDocument()
    expect(sent?.object_name).toBe('ЖК Тестовый')
  })

  it('просмотр (viewer): шаги листаются без сохранения и расчёта', async () => {
    viewport(375)
    mockApi({
      'GET /auth/me': () => json(VIEWER),
      'GET /params/schema': () => json(SCHEMA),
      'GET /requests/7': () => json(REQUEST),
    })
    renderApp('/developer/requests/7/edit')
    const user = userEvent.setup()

    expect(await screen.findByText('Шаг 1 из 6')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Далее' }))
    expect(screen.getByLabelText('Наименование объекта')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Рассчитать' })).not.toBeInTheDocument()
  })

  it('≥ 768 — все разделы на одной странице, без «Далее»', async () => {
    viewport(800)
    mockApi({ 'GET /auth/me': () => json(ADMIN), 'GET /params/schema': () => json(SCHEMA) })
    renderApp('/developer/requests/new')

    expect(await screen.findByText('Разделы')).toBeInTheDocument()
    for (const title of ['Реквизиты и основание', 'Вехи КСГ', 'Особые условия'])
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Далее' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Рассчитать' })).toBeInTheDocument()
  })
})

const TREE = [
  {
    business_unit: { id: 1, name: 'Строительство' },
    fact_total: 4,
    subdivisions: [
      {
        id: 10,
        name: 'Технический надзор',
        fact_total: 4,
        positions: [
          {
            key: 'inspector',
            name: 'Инспектор',
            department: 'ТН',
            block: null,
            calc_type: 'driver',
            driver_code: 'D01',
            fact: 4,
            norm_status: 'input',
            is_active: true,
          },
        ],
      },
    ],
  },
]

const POSITION = {
  key: 'inspector',
  name: 'Инспектор',
  department: 'ТН',
  block: null,
  subdivision_id: 10,
  subdivision_name: 'Технический надзор',
  business_unit: 'Строительство',
  calc_type: 'driver',
  driver_code: 'D01',
  driver_name: 'Площадь объекта',
  norm_input: 0.5,
  norm_source: 'Стандарт',
  base_min: 2,
  load_phase: 'Стройка',
  rationale: 'Обоснование нормы',
  is_active: true,
  fact: 4,
  norm_status: 'input',
  fm: null,
  requirements_note: null,
  processes: [],
}

const DRIVERS = [
  {
    code: 'D01',
    name: 'Площадь объекта',
    unit: 'м²',
    logic: 'Норматив на площадь',
    base_value: 1000,
    base_value_source: 'Ввод',
    positions_count: 3,
  },
]

const structureApi = () =>
  mockApi({
    'GET /auth/me': () => json(ADMIN),
    'GET /structure/tree': () => json(TREE),
    'GET /drivers': () => json(DRIVERS),
    'GET /positions/inspector': () => json(POSITION),
  })

describe('функциональная структура: одна панель < 1024', () => {
  it('дерево → карточка должности → «Назад» к дереву (раскрытые ветки сохраняются)', async () => {
    viewport(800)
    structureApi()
    renderWithLocation('/developer/structure')
    const user = userEvent.setup()

    const tree = await screen.findByRole('tree', { name: 'Функциональная структура' })
    expect(screen.queryByText(/Выберите должность в дереве/)).not.toBeInTheDocument()
    await user.click(within(tree).getByRole('button', { name: /Строительство/ }))
    await user.click(within(tree).getByRole('button', { name: /Технический надзор/ }))
    await user.click(within(tree).getByRole('button', { name: /Инспектор/ }))

    const title = await screen.findByRole('heading', { name: 'Инспектор' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(screen.queryByRole('tree')).not.toBeInTheDocument() // скрыто (hidden)

    await user.click(screen.getByRole('button', { name: '← Назад к структуре' }))
    expect(await screen.findByRole('tree', { name: 'Функциональная структура' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Инспектор' })).not.toBeInTheDocument()
    // фокус вернулся на кнопку должности, адрес — по истории назад
    await waitFor(() =>
      expect(within(tree).getByRole('button', { name: /Инспектор/ })).toHaveFocus(),
    )
    expect(location.current).toBe('/developer/structure')
  })

  it('карточка по ссылке: «Назад» заменяет адрес, фокус — на должность в дереве', async () => {
    viewport(800)
    structureApi()
    renderWithLocation('/developer/structure?position=inspector')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Инспектор' })).not.toHaveFocus()
    await user.click(screen.getByRole('button', { name: '← Назад к структуре' }))
    const tree = await screen.findByRole('tree', { name: 'Функциональная структура' })
    await waitFor(() =>
      expect(within(tree).getByRole('button', { name: /Инспектор/ })).toHaveFocus(),
    )
    expect(location.current).toBe('/developer/structure')
  })

  it('≥ 1024 — две панели: дерево и карточка рядом, без «Назад»', async () => {
    viewport(1280)
    structureApi()
    renderApp('/developer/structure?position=inspector')

    expect(await screen.findByRole('heading', { name: 'Инспектор' })).toBeInTheDocument()
    expect(screen.getByRole('tree', { name: 'Функциональная структура' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '← Назад к структуре' })).not.toBeInTheDocument()
  })
})

describe('таблицы → карточки на телефоне', () => {
  const driversApi = () =>
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /drivers': () => json(DRIVERS),
      'GET /settings': () =>
        json([{ code: 'G01', name: 'Объектов в портфеле', value: 12, unit: 'шт', comment: null }]),
    })

  it('драйверы и параметры портфеля на 375 — карточки с подписями полей', async () => {
    viewport(375)
    driversApi()
    renderApp('/developer/drivers')

    const list = await screen.findByRole('list', { name: 'Драйверы' })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    const card = within(list).getByRole('listitem')
    expect(within(card).getByText('D01 · Площадь объекта')).toBeInTheDocument()
    expect(within(card).getByText('Базовое значение')).toBeInTheDocument()
    expect(within(card).getByText('1000')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Изменить D01' })).toBeInTheDocument()
    expect(
      within(await screen.findByRole('list', { name: 'Параметры портфеля' })).getByText(
        'G01 · Объектов в портфеле',
      ),
    ).toBeInTheDocument()
  })

  it('драйверы на 1280 — таблица', async () => {
    viewport(1280)
    driversApi()
    renderApp('/developer/drivers')

    await waitFor(() => expect(screen.getAllByRole('table')).toHaveLength(2))
    expect(screen.queryByRole('list', { name: 'Драйверы' })).not.toBeInTheDocument()
  })

  it('результат расчёта на 375 — должности карточками, итог бизнес-юнита выделен', async () => {
    viewport(375)
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /requests/7': () => json(REQUEST),
      'GET /requests/7/versions': () => json([VERSION]),
      'GET /versions/11/results?group_by=position': () => json(RESULTS),
    })
    renderApp('/developer/requests/7/result')

    const list = await screen.findByRole('list', { name: 'Численность по должностям' })
    const [group, position] = within(list).getAllByRole('listitem')
    expect(group).toHaveTextContent('Проектировщики')
    expect(position).toHaveTextContent('ГИП')
    expect(within(position).getByText('Прирост, шт. ед.')).toBeInTheDocument()
    expect(within(position).getByText('+2')).toBeInTheDocument()
  })

  it('журнал на 375 — запись карточкой: сущность, ключ и поле в заголовке', async () => {
    viewport(375)
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /audit?limit=50&offset=0': () =>
        json({
          total: 1,
          items: [
            {
              ts: '2026-09-25T10:00:00Z',
              user_login: 'admin',
              entity: 'driver',
              entity_key: 'D01',
              field: 'base_value',
              old_value: '900',
              new_value: '1000',
              comment: null,
            },
          ],
        }),
    })
    renderApp('/developer/audit')

    const list = await screen.findByRole('list', { name: 'Записи журнала' })
    const card = within(list).getByRole('listitem')
    expect(within(card).getByText('Драйвер D01 · base_value')).toBeInTheDocument()
    expect(within(card).getByText('Стало')).toBeInTheDocument()
    expect(within(card).getByText('1000')).toBeInTheDocument()
    expect(within(card).queryByText('Комментарий')).not.toBeInTheDocument()
  })
})
