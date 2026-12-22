import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Report } from '../src/api/reference'
import { ReconciliationReport } from '../src/features/imports/ReconciliationReport'
import { positionFormSchema } from '../src/features/structure/schemas'
import {
  ADMIN,
  contourOf,
  file,
  json,
  mockApi,
  problem,
  renderApp,
  stubDownloads,
  testUser,
} from './helpers'
import { MemoryRouter } from 'react-router-dom'
import { render } from '@testing-library/react'

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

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
  {
    code: 'D02',
    name: 'Число рабочих',
    unit: 'чел.',
    logic: 'Норматив на рабочих',
    base_value: 50,
    base_value_source: 'Ввод',
    positions_count: 0,
  },
]

const TREE = [
  {
    business_unit: { id: 1, name: 'Строительство' },
    fact_total: 7,
    subdivisions: [
      {
        id: 10,
        name: 'Технический надзор',
        fact_total: 7,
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
          {
            key: 'chief',
            name: 'Начальник отдела',
            department: 'ТН',
            block: null,
            calc_type: 'fixed',
            driver_code: null,
            fact: 3,
            norm_status: 'fixed',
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
  fm: {
    n: 5,
    functions: 'Контроль качества работ',
    requirements: null,
    processes: null,
    driver_text: null,
  },
  requirements_note: null,
  processes: [],
}

const structureApi = (
  user: typeof ADMIN | typeof VIEWER,
  extra: Record<string, () => Response> = {},
) =>
  mockApi({
    'GET /auth/me': () => json(user),
    'GET /structure/tree': () => json(TREE),
    'GET /drivers': () => json(DRIVERS),
    'GET /positions/inspector': () => json(POSITION),
    ...extra,
  })

describe('отчёт сверки', () => {
  const report: Report = {
    new: [{ key: 'new-pos', name: 'Новый специалист', department: 'ТН', fact: 2 }],
    missing: [{ key: 'gone', name: 'Пропавший', fact_prev: 1 }],
    changed: [{ key: 'ch', name: 'Изменённый', old: 3, new: 5 }],
    unchanged: 200,
    invalid_emails: 0,
    matrix_links: 0,
    matrix_not_found: [],
    matrix_self: [],
    matrix_conflicts: [],
    matrix_ambiguous: [],
  }

  it('показывает три карточки со ссылками на должности и кнопкой назначения драйвера', async () => {
    const onAssign = vi.fn()
    render(
      <MemoryRouter>
        <ReconciliationReport report={report} canEdit onAssign={onAssign} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Новые' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Исчезнувшие' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Изменён факт' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Новый специалист' })).toHaveAttribute(
      'href',
      '/developer/structure?position=new-pos',
    )
    expect(screen.getByText('было 3 → стало 5')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Назначить драйвер' }))
    expect(onAssign).toHaveBeenCalledWith('new-pos')
  })

  it('не показывает «Назначить драйвер» без прав', () => {
    render(
      <MemoryRouter>
        <ReconciliationReport report={report} canEdit={false} onAssign={vi.fn()} />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: 'Назначить драйвер' })).not.toBeInTheDocument()
  })

  it('показывает число некорректных адресов почты, только если они есть', () => {
    const { rerender } = render(
      <MemoryRouter>
        <ReconciliationReport report={report} canEdit={false} onAssign={vi.fn()} />
      </MemoryRouter>,
    )
    expect(screen.queryByText(/Некорректных адресов почты/)).not.toBeInTheDocument()
    rerender(
      <MemoryRouter>
        <ReconciliationReport
          report={{ ...report, invalid_emails: 3 }}
          canEdit={false}
          onAssign={vi.fn()}
        />
      </MemoryRouter>,
    )
    expect(screen.getByText('Некорректных адресов почты: 3')).toBeInTheDocument()
  })

  const renderReport = (extra: Partial<typeof report>) =>
    render(
      <MemoryRouter>
        <ReconciliationReport report={{ ...report, ...extra }} canEdit onAssign={vi.fn()} />
      </MemoryRouter>,
    )

  it('карточка «Матричное подчинение»: число связей и номера строк по видам ошибок', () => {
    renderReport({
      matrix_links: 12,
      matrix_not_found: [5, 9],
      matrix_self: [7],
      matrix_conflicts: [11, 14, 20],
      matrix_ambiguous: [3],
    })
    const card = screen
      .getByRole('heading', { name: 'Матричное подчинение' })
      .closest('div') as HTMLElement
    expect(within(card).getByText('Связей: 12')).toBeInTheDocument()
    expect(within(card).getByText('Не найдена должность: строки 5, 9')).toBeInTheDocument()
    expect(within(card).getByText('Ссылка на свою должность: строка 7')).toBeInTheDocument()
    expect(
      within(card).getByText('Разные значения у одной должности: строки 11, 14, 20'),
    ).toBeInTheDocument()
    expect(within(card).getByText('Неоднозначно: строка 3')).toBeInTheDocument()
  })

  it('карточка показывает только непустые списки ошибок', () => {
    renderReport({ matrix_links: 4, matrix_not_found: [8] })
    expect(screen.getByText('Связей: 4')).toBeInTheDocument()
    expect(screen.getByText('Не найдена должность: строка 8')).toBeInTheDocument()
    expect(screen.queryByText(/Ссылка на свою должность/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Разные значения у одной должности/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Неоднозначно/)).not.toBeInTheDocument()
  })

  it('связей нет, но есть строки с ошибками — карточка с «Связей: 0»', () => {
    renderReport({ matrix_links: 0, matrix_self: [6] })
    expect(screen.getByRole('heading', { name: 'Матричное подчинение' })).toBeInTheDocument()
    expect(screen.getByText('Связей: 0')).toBeInTheDocument()
    expect(screen.getByText('Ссылка на свою должность: строка 6')).toBeInTheDocument()
  })

  it('без матричного подчинения карточки нет', () => {
    renderReport({})
    expect(screen.queryByRole('heading', { name: 'Матричное подчинение' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Связей:/)).not.toBeInTheDocument()
  })
})

describe('шаблон оргструктуры на странице «Загрузки»', () => {
  const importsApi = (user: typeof ADMIN | typeof VIEWER) =>
    mockApi({
      'GET /auth/me': () => json(user),
      'GET /imports/org': () => json([]),
      'GET /imports/processes': () => json([]),
      'GET /imports/org/template.xlsx': () => file('Оргструктура-03112026.xlsx'),
    })

  it('admin: «Скачать шаблон» скачивает файл из /imports/org/template.xlsx с контуром', async () => {
    const downloads = stubDownloads()
    const fetchMock = importsApi(ADMIN)
    renderApp('/developer/imports')

    const zone = within(await screen.findByRole('region', { name: 'Оргструктура' }))
    await userEvent.click(zone.getByRole('button', { name: 'Скачать шаблон' }))

    await waitFor(() => expect(downloads).toEqual(['Оргструктура-03112026.xlsx']))
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/imports/org/template.xlsx'),
    )
    expect(contourOf(call?.[1])).toBe('developer')
  })

  it('не admin: кнопки нет и шаблон не запрашивается', async () => {
    const fetchMock = importsApi(VIEWER)
    renderApp('/developer/imports')

    await screen.findByText('История загрузок карты процессов')
    expect(screen.queryByRole('button', { name: 'Скачать шаблон' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('template.xlsx'))).toBe(false)
  })
})

describe('дерево структуры', () => {
  it('раскрывается, ищет и открывает карточку должности', async () => {
    structureApi(ADMIN)
    renderApp('/developer/structure')
    await userEvent.click(await screen.findByRole('button', { name: /Строительство/ }))
    await userEvent.click(screen.getByRole('button', { name: /Технический надзор/ }))
    expect(screen.getByRole('button', { name: /Начальник отдела/ })).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Поиск по должности'), 'инспек')
    expect(screen.queryByRole('button', { name: /Начальник отдела/ })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Инспектор/ }))
    expect(await screen.findByLabelText('Норматив')).toBeInTheDocument()
    expect(screen.getByText('Ввод')).toBeInTheDocument()
  })

  it('чекбокс подразделения выбирает все должности и открывает панель массового изменения', async () => {
    structureApi(ADMIN)
    renderApp('/developer/structure')
    await userEvent.click(await screen.findByRole('button', { name: /Строительство/ }))
    expect(screen.queryByText('Изменить для выбранных')).not.toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Выбрать всё: Технический надзор'))
    expect(await screen.findByText('Выбрано должностей: 2')).toBeInTheDocument()
  })
})

describe('массовое изменение', () => {
  it('отправляет только заполненные поля и проверяет норматив', async () => {
    const bulk = vi.fn(() => json({ updated: 2 }))
    const fetchMock = structureApi(ADMIN, { 'PATCH /positions/bulk': bulk })
    renderApp('/developer/structure')
    await userEvent.click(await screen.findByRole('button', { name: /Строительство/ }))
    await userEvent.click(screen.getByLabelText('Выбрать всё: Технический надзор'))
    const form = await screen.findByRole('form', { name: 'Изменить для выбранных' })

    await userEvent.type(within(form).getByLabelText('Норматив'), '0')
    await userEvent.click(within(form).getByRole('button', { name: 'Применить к выбранным' }))
    expect(await within(form).findByText('Норматив должен быть больше 0')).toBeInTheDocument()
    expect(bulk).not.toHaveBeenCalled()

    await userEvent.clear(within(form).getByLabelText('Норматив'))
    await userEvent.type(within(form).getByLabelText('Норматив'), '1,5')
    await userEvent.click(within(form).getByRole('button', { name: 'Применить к выбранным' }))

    await waitFor(() => expect(bulk).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/positions/bulk'))!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
      keys: ['inspector', 'chief'],
      fields: { norm_input: 1.5 },
    })
  })

  it('403 показывает понятный текст', async () => {
    structureApi(ADMIN, { 'PATCH /positions/bulk': () => problem(403, 'Запрещено') })
    renderApp('/developer/structure')
    await userEvent.click(await screen.findByRole('button', { name: /Строительство/ }))
    await userEvent.click(screen.getByLabelText('Выбрать всё: Технический надзор'))
    const form = await screen.findByRole('form', { name: 'Изменить для выбранных' })
    await userEvent.type(within(form).getByLabelText('Базовая численность'), '3')
    await userEvent.click(within(form).getByRole('button', { name: 'Применить к выбранным' }))
    expect(await within(form).findByText(/могут администратор и пользователь/)).toBeInTheDocument()
  })
})

describe('«Участвует в расчёте»', () => {
  const OFF = { ...POSITION, is_active: false, norm_input: null, norm_status: 'undefined' }
  const offTree = [
    {
      ...TREE[0],
      subdivisions: TREE[0].subdivisions.map((sub) => ({
        ...sub,
        positions: sub.positions.map((p) => ({ ...p, is_active: p.key !== 'inspector' })),
      })),
    },
  ]

  it('карточка: отметка сохраняется сразу, даже без норматива; правки формы не теряются', async () => {
    let current = OFF
    const patch = vi.fn(() => {
      current = { ...OFF, is_active: true }
      return json(current)
    })
    const fetchMock = structureApi(ADMIN, {
      'GET /positions/inspector': () => json(current),
      'PATCH /positions/inspector': patch,
    })
    renderApp('/developer/structure?position=inspector')
    const box = await screen.findByRole('checkbox', { name: 'Участвует в расчёте' })
    expect(box).not.toBeChecked()
    expect(screen.getByText(/· не участвует в расчёте/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Источник норматива'), ' 2027')
    await userEvent.click(box)
    expect(await screen.findByText('Должность участвует в расчёте')).toBeInTheDocument()
    expect(box).toBeChecked()
    expect(screen.queryByText(/· не участвует в расчёте/)).not.toBeInTheDocument()
    const call = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'PATCH',
    )!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ is_active: true })
    expect(screen.getByLabelText('Источник норматива')).toHaveValue('Стандарт 2027')
  })

  it('ошибка сохранения: отметка возвращается, текст показан', async () => {
    structureApi(ADMIN, {
      'GET /positions/inspector': () => json(OFF),
      'PATCH /positions/inspector': () => problem(403, 'Запрещено'),
    })
    renderApp('/developer/structure?position=inspector')
    const box = await screen.findByRole('checkbox', { name: 'Участвует в расчёте' })
    await userEvent.click(box)
    expect(await screen.findByRole('alert')).toHaveTextContent(/могут администратор и пользователь/)
    expect(box).not.toBeChecked()
  })

  it('дерево помечает исключённые, панель выбранных меняет только участие', async () => {
    const bulk = vi.fn(() => json({ updated: 2, log_entries: 1 }))
    const fetchMock = structureApi(ADMIN, {
      'GET /structure/tree': () => json(offTree),
      'PATCH /positions/bulk': bulk,
    })
    renderApp('/developer/structure')
    await userEvent.click(await screen.findByRole('button', { name: /Строительство/ }))
    await userEvent.click(screen.getByRole('button', { name: /Технический надзор/ }))
    expect(screen.getByRole('button', { name: /Инспектор/ })).toHaveTextContent('не в расчёте')
    expect(screen.getByRole('button', { name: /Начальник отдела/ })).not.toHaveTextContent(
      'не в расчёте',
    )
    await userEvent.click(screen.getByLabelText('Выбрать всё: Технический надзор'))
    const form = await screen.findByRole('form', { name: 'Изменить для выбранных' })
    await userEvent.selectOptions(within(form).getByLabelText('Участие в расчёте'), 'Участвует')
    await userEvent.click(within(form).getByRole('button', { name: 'Применить к выбранным' }))
    await waitFor(() => expect(bulk).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/positions/bulk'))!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
      keys: ['inspector', 'chief'],
      fields: { is_active: true },
    })
  })

  it('гость видит отметку, но не меняет', async () => {
    structureApi(VIEWER, { 'GET /positions/inspector': () => json(OFF) })
    renderApp('/developer/structure?position=inspector')
    expect(await screen.findByRole('checkbox', { name: 'Участвует в расчёте' })).toBeDisabled()
  })

  it('УК: расчёта нет — ни отметки, ни поля, ни пометок', async () => {
    structureApi(testUser('admin', ['developer', 'mc']), {
      'GET /structure/tree': () => json(offTree),
      'GET /positions/inspector': () => json(OFF),
    })
    renderApp('/mc/structure?position=inspector')
    expect(await screen.findByLabelText('Норматив')).toBeInTheDocument()
    await userEvent.click(await screen.findByLabelText('Выбрать всё: Технический надзор'))
    expect(await screen.findByText('Выбрано должностей: 2')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Участвует в расчёте' })).toBeNull()
    expect(screen.queryByLabelText('Участие в расчёте')).toBeNull()
    expect(screen.queryByText(/не в расчёте|не участвует/)).toBeNull()
  })

  it('отчёт сверки: у новых должностей подсказка — только в контуре с расчётом', () => {
    const report = {
      new: [], missing: [], changed: [], unchanged: 0, invalid_emails: 0, matrix_links: 0,
      matrix_not_found: [], matrix_self: [], matrix_conflicts: [], matrix_ambiguous: [],
    } as Report // prettier-ignore
    const view = (calcEnabled: boolean) => (
      <MemoryRouter>
        <ReconciliationReport
          report={report}
          canEdit
          calcEnabled={calcEnabled}
          onAssign={vi.fn()}
        />
      </MemoryRouter>
    )
    const { rerender } = render(view(true))
    expect(screen.getByText(/отметите у них «Участвует в расчёте»/)).toBeInTheDocument()
    rerender(view(false))
    expect(screen.queryByText(/Участвует в расчёте/)).toBeNull()
  })
})

describe('роль viewer', () => {
  it('видит карточку только для чтения, без сохранения и выбора', async () => {
    structureApi(VIEWER)
    renderApp('/developer/structure?position=inspector')
    expect(await screen.findByLabelText('Норматив')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Выбрать всё/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Норматив')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('Тип расчёта')).toBeDisabled()
  })

  it('на странице драйверов нет кнопок изменения', async () => {
    mockApi({ 'GET /auth/me': () => json(VIEWER), 'GET /drivers': () => json(DRIVERS) })
    renderApp('/developer/drivers')
    expect(await screen.findByText('Площадь объекта')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Изменить/ })).not.toBeInTheDocument()
  })
})

describe('форма должности', () => {
  it('админ: норматив 0 не проходит проверку, запрос не уходит', async () => {
    const patch = vi.fn(() => json(POSITION))
    structureApi(ADMIN, { 'PATCH /positions/inspector': patch })
    renderApp('/developer/structure?position=inspector')
    const norm = await screen.findByLabelText('Норматив')
    await userEvent.clear(norm)
    await userEvent.type(norm, '0')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Норматив должен быть больше 0')).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
  })

  it('схема: base_min — целое не меньше 0', () => {
    const base = { calc_type: 'fixed', driver_code: '', norm_input: '', norm_source: '' } as const
    expect(positionFormSchema.safeParse({ ...base, base_min: '2' }).success).toBe(true)
    expect(positionFormSchema.safeParse({ ...base, base_min: '-1' }).success).toBe(false)
    expect(positionFormSchema.safeParse({ ...base, base_min: '1.5' }).success).toBe(false)
    expect(
      positionFormSchema.safeParse({ ...base, calc_type: 'driver', base_min: '1' }).success,
    ).toBe(false)
  })
})
