import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHIEF,
  ENTITY_1,
  ENTITY_2,
  jdTemplateFixture,
  jdVersionsFixture,
  legalDetailFixture,
  legalPositionsFixture,
  legalTreeFixture,
  linkReportFixture,
  NO_CHANGES,
  unlinkedFixture,
} from './fixtures/legal'
import {
  contourOf,
  file,
  json,
  mockApi,
  problem,
  renderApp,
  stubDownloads,
  testUser,
  type TestRole,
} from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Handlers = Parameters<typeof mockApi>[0]

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>

function handlers(role: TestRole = 'admin', extra: Handlers = {}): Handlers {
  return {
    'GET /auth/me': () => json(testUser(role, ['developer', 'mc'])),
    'GET /me/ui-preferences?prefix=table:': () => json([]),
    'GET /legal/positions': () => json(legalPositionsFixture()),
    'GET /legal/unlinked': () => json(unlinkedFixture()),
    'GET /legal/positions/1': () => json(legalDetailFixture(1)),
    'GET /legal/positions/2': () => json(legalDetailFixture(2)),
    'GET /legal/positions/3': () => json(legalDetailFixture(3)),
    'GET /orgchart/positions-tree': () => json(legalTreeFixture()),
    'GET /legal/jd-template': () => json(jdTemplateFixture()),
    'GET /legal/jd-template/versions': () => json(jdVersionsFixture()),
    ...extra,
  }
}

interface Reply {
  status: number
  body: unknown
  /** Ответ приходит после этого обещания (запрос «в пути») */
  hold?: Promise<unknown>
}

/** Подмена XMLHttpRequest: загрузка файла отвечает заданными ответами, запросы запоминаются. */
function mockUpload(replies: Reply[]) {
  const sent: Array<{ url: string; headers: Record<string, string> }> = []
  class FakeXhr {
    status = 0
    responseText = ''
    withCredentials = false
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    headers: Record<string, string> = {}
    open(_method: string, url: string) {
      sent.push({ url, headers: this.headers })
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value
    }
    send() {
      const reply: Reply = replies.shift() ?? { status: 500, body: {} }
      void Promise.resolve(reply.hold).then(() =>
        setTimeout(() => {
          this.status = reply.status
          this.responseText = JSON.stringify(reply.body)
          this.onload?.()
        }, 0),
      )
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return sent
}

const positionsTable = async () => {
  await screen.findByText('Синт-Инженер-конструктор')
  return screen.getByRole('table', { name: 'Юридические должности' })
}

/** Названия должностей в строках таблицы. */
const rowNames = (table: HTMLElement) =>
  within(table)
    .getAllByRole('button', { name: /^Карточка должности / })
    .map((b) => b.textContent)

/** Значение счётчика отчёта (Metric: подпись, затем значение). */
const metric = (scope: HTMLElement, label: string) =>
  within(scope).getByText(label).nextElementSibling?.textContent

const openCard = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `Карточка должности ${name}` }))
  return screen.findByRole('dialog', { name })
}

describe('«Организация» → «Юридические должности»', () => {
  it('admin: пункт меню, заголовок, вкладки и таблица штатного расписания', async () => {
    const fetchMock = mockApi(handlers())
    renderApp('/developer/legal')
    const table = await positionsTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('link', { name: 'Юридические должности' })).toHaveAttribute(
      'href',
      '/developer/legal',
    )
    expect(screen.getByRole('heading', { name: 'Юридические должности', level: 2 })).toBeVisible()
    const tabs = await screen.findByRole('tablist', { name: 'Разделы' })
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['Юридические должности', 'Без юридических (2)', 'Форма ДИ']),
    )
    expect(rowNames(table)).toEqual([
      'Синт-Инженер-конструктор',
      'Синт-Экономист',
      'Синт-Юрист',
      'Синт-Специалист',
    ])
    const rowOf = (name: string) =>
      within(table)
        .getByRole('button', { name: `Карточка должности ${name}` })
        .closest('tr') as HTMLElement
    const engineer = rowOf('Синт-Инженер-конструктор')
    expect(engineer).toHaveTextContent('Синт-Инженер')
    expect(engineer).toHaveTextContent('Синт-департамент · Синт-блок')
    const economist = rowOf('Синт-Экономист')
    expect(within(economist).getByText('Без связи')).toBeInTheDocument()
    expect(within(economist).getByText('1,5')).toBeInTheDocument()
    const specialist = rowOf('Синт-Специалист')
    expect(within(specialist).getByText('нет в оргструктуре')).toBeInTheDocument()
    expect(within(specialist).getByText('неактивна')).toBeInTheDocument()

    for (const [url, init] of fetchMock.mock.calls)
      if (String(url).includes('/legal/')) expect(contourOf(init)).toBe('developer')
  })

  it('«Скачать шаблон» запрашивает шаблон файла связки с контуром', async () => {
    const downloads = stubDownloads()
    const fetchMock = mockApi(
      handlers('admin', {
        'GET /legal/imports/template.xlsx': () => file('Шаблон_связки_должностей.xlsx'),
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()

    await userEvent.click(screen.getByRole('button', { name: 'Скачать шаблон' }))
    await waitFor(() => expect(downloads).toEqual(['Шаблон_связки_должностей.xlsx']))
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/legal/imports/template.xlsx'),
    )
    expect(contourOf(call?.[1])).toBe('developer')
  })

  it('загрузка файла связки: отчёт со счётчиками и номерами строк, повтор без правок — «Изменений нет»', async () => {
    const sent = mockUpload([
      { status: 201, body: { report: linkReportFixture() } },
      { status: 201, body: { report: NO_CHANGES } },
    ])
    const fetchMock = mockApi(handlers())
    renderApp('/developer/legal')
    await positionsTable()
    const listCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/legal/positions')).length
    const before = listCalls()

    const input = screen.getByLabelText('Файл: Файл связки должностей')
    await userEvent.upload(input, new File(['x'], 'связка.xlsx'))
    const report = await screen.findByRole('region', { name: 'Отчёт загрузки файла связки' })
    expect(metric(report, 'Добавлено')).toBe('2')
    expect(metric(report, 'Обновлено')).toBe('1')
    expect(metric(report, 'Неактивно')).toBe('1')
    expect(metric(report, 'Связей изменено')).toBe('3')
    expect(metric(report, 'Дубли')).toBe('1')
    const rows = (title: string) =>
      within(report).getByText(title).closest('li')?.querySelector('[data-rows]')?.textContent
    expect(rows('Не найдены в оргструктуре')).toBe('строки 5, 9')
    expect(rows('Конфликты')).toBe('строка 12')
    expect(rows('Ключ не совпал с названием')).toBe('строка 7')
    expect(within(report).getByText(/Строк без юридической должности/)).toHaveTextContent('4')
    expect(within(report).queryByText('Изменений нет')).not.toBeInTheDocument()
    expect(sent[0].url).toBe('/api/v1/legal/imports')
    expect(sent[0].headers['X-Contour']).toBe('developer')
    // после загрузки список должностей и «Без юридических» перечитываются
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before))

    await userEvent.upload(input, new File(['x'], 'связка.xlsx'))
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Отчёт загрузки файла связки' })).getByText(
          'Изменений нет',
        ),
      ).toBeInTheDocument(),
    )
    const again = screen.getByRole('region', { name: 'Отчёт загрузки файла связки' })
    expect(within(again).queryByText('Не найдены в оргструктуре')).not.toBeInTheDocument()

    // отчёт — состояние страницы: переживает переход на другую вкладку и обратно
    await userEvent.click(screen.getByRole('tab', { name: 'Без юридических (2)' }))
    expect(screen.queryByRole('region', { name: 'Отчёт загрузки файла связки' })).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: 'Юридические должности' }))
    const back = await screen.findByRole('region', { name: 'Отчёт загрузки файла связки' })
    expect(within(back).getByText('Изменений нет')).toBeInTheDocument()
  })

  it('список не загрузился — только ошибка, без таблицы, отбора и приглашения', async () => {
    mockApi(
      handlers('admin', {
        'GET /legal/positions': () => problem(500, 'Сервис временно недоступен'),
      }),
    )
    renderApp('/developer/legal')
    expect(await screen.findByText('Сервис временно недоступен')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Юридические должности' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Юридическое лицо' })).toBeNull()
    expect(screen.queryByText(/Юридических должностей нет/)).toBeNull()
    // загрузка файла связки доступна и при ошибке списка
    expect(screen.getByLabelText('Файл: Файл связки должностей')).toBeInTheDocument()
  })

  it('ошибка загрузки файла связки — текст сервера', async () => {
    mockUpload([{ status: 422, body: { detail: 'Не указано юридическое лицо: строки 4, 6' } }])
    mockApi(handlers())
    renderApp('/developer/legal')
    await positionsTable()
    await userEvent.upload(
      screen.getByLabelText('Файл: Файл связки должностей'),
      new File(['x'], 'связка.xlsx'),
    )
    expect(await screen.findByText('Не указано юридическое лицо: строки 4, 6')).toBeInTheDocument()
  })

  it('фильтр по юрлицу и подразделению', async () => {
    mockApi(handlers())
    renderApp('/developer/legal')
    const table = await positionsTable()
    const entity = screen.getByRole('combobox', { name: 'Юридическое лицо' })
    const subdivision = screen.getByRole('combobox', { name: 'Подразделение' })
    // подразделение отбирается только внутри юрлица
    expect(subdivision).toBeDisabled()

    await userEvent.selectOptions(entity, ENTITY_1)
    expect(subdivision).toBeEnabled()
    expect(rowNames(table)).toEqual(['Синт-Инженер-конструктор', 'Синт-Экономист'])
    expect(
      within(subdivision)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Все подразделения', 'Синт-отдел проектирования', 'Синт-отдел снабжения'])

    await userEvent.selectOptions(subdivision, 'Синт-отдел снабжения')
    expect(rowNames(table)).toEqual(['Синт-Экономист'])

    // смена юрлица сбрасывает подразделение
    await userEvent.selectOptions(entity, ENTITY_2)
    expect(rowNames(table)).toEqual(['Синт-Юрист', 'Синт-Специалист'])
    await userEvent.selectOptions(subdivision, 'Без подразделения')
    expect(rowNames(table)).toEqual(['Синт-Юрист'])

    await userEvent.selectOptions(entity, 'Все юрлица')
    expect(rowNames(table)).toHaveLength(4)
    expect(subdivision).toBeDisabled()
    expect(subdivision).toHaveDisplayValue('Все подразделения')
  })

  it('карточка → «Выбрать управленческую» → PATCH с management_key', async () => {
    const patches: Array<Record<string, unknown>> = []
    mockApi(
      handlers('admin', {
        'PATCH /legal/positions/2': (init) => {
          patches.push(bodyOf(init))
          return json(
            legalDetailFixture(2, {
              management_key: CHIEF,
              management: {
                key: CHIEF,
                keys: [CHIEF],
                name: 'Синт-Начальник',
                department: 'Синт-департамент',
                block: 'Руководство департамента',
                in_orgchart: true,
              },
            }),
          )
        },
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Экономист')
    expect(within(card).getByText('Не связана')).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Выбрать управленческую' }))
    const picker = await screen.findByRole('dialog', {
      name: 'Управленческая должность: выбор должности',
    })
    await userEvent.click(
      await within(picker).findByRole('treeitem', { name: 'Руководство департамента' }),
    )
    await userEvent.click(
      within(picker).getByRole('treeitem', { name: 'Синт-Начальник — вакансия' }),
    )
    await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))

    await waitFor(() => expect(patches).toEqual([{ management_key: CHIEF }]))
    expect(await within(card).findByText('Синт-Начальник')).toBeInTheDocument()
    expect(
      within(card).getByText('Синт-департамент · Руководство департамента'),
    ).toBeInTheDocument()
  })

  it('чужой ключ связи — 422 с текстом сервера', async () => {
    mockApi(
      handlers('admin', {
        'PATCH /legal/positions/2': () =>
          problem(422, 'Должность не найдена в текущей оргструктуре контура'),
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Экономист')
    await userEvent.click(within(card).getByRole('button', { name: 'Выбрать управленческую' }))
    const picker = await screen.findByRole('dialog', {
      name: 'Управленческая должность: выбор должности',
    })
    await userEvent.click(await within(picker).findByRole('treeitem', { name: 'Синт-блок' }))
    await userEvent.click(within(picker).getByRole('treeitem', { name: 'Синт-Инженер — вакансия' }))
    await userEvent.click(within(picker).getByRole('button', { name: 'Выбрать' }))
    expect(
      await within(card).findByText('Должность не найдена в текущей оргструктуре контура'),
    ).toBeInTheDocument()
  })

  it('«Снять связь» в окне выбора: PATCH с management_key: null, «Не связана»', async () => {
    const patches: Array<Record<string, unknown>> = []
    mockApi(
      handlers('admin', {
        'PATCH /legal/positions/1': (init) => {
          patches.push(bodyOf(init))
          return json(
            legalDetailFixture(1, {
              management_key: null,
              management: null,
              suggested: { functions: '', requirements: '', processes: [] },
            }),
          )
        },
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Инженер-конструктор')
    expect(within(card).getByText('Синт-департамент · Синт-блок')).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: 'Выбрать управленческую' }))
    const picker = await screen.findByRole('dialog', {
      name: 'Управленческая должность: выбор должности',
    })
    expect(within(picker).queryByRole('button', { name: 'Очистить роль' })).toBeNull()
    await userEvent.click(within(picker).getByRole('button', { name: 'Снять связь' }))

    await waitFor(() => expect(patches).toEqual([{ management_key: null }]))
    expect(await within(card).findByText('Не связана')).toBeInTheDocument()
    expect(await screen.findByText('Связь снята')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Заполнить из управленческой' })).toBeNull()
  })

  it('«Заполнить из управленческой» копирует suggested в поля, «Сохранить» шлёт правку', async () => {
    const patches: Array<Record<string, unknown>> = []
    mockApi(
      handlers('admin', {
        'PATCH /legal/positions/1': (init) => {
          patches.push(bodyOf(init))
          return json(
            legalDetailFixture(1, {
              functions: 'Синт-функция 1\nСинт-функция 2\nСинт-функция 3',
              requirements: 'Синт-требование 1',
              has_functions: true,
              has_requirements: true,
            }),
          )
        },
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Инженер-конструктор')
    const functions = within(card).getByRole('textbox', { name: 'Функции' })
    const requirements = within(card).getByRole('textbox', { name: 'Требования' })
    expect(functions).toHaveValue('')
    expect(requirements).toHaveValue('')

    await userEvent.click(within(card).getByRole('button', { name: 'Заполнить из управленческой' }))
    expect(functions).toHaveValue('Синт-функция 1\nСинт-функция 2')
    expect(requirements).toHaveValue('Синт-требование 1')

    await userEvent.type(functions, '{Enter}Синт-функция 3')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(patches).toEqual([
        {
          functions: 'Синт-функция 1\nСинт-функция 2\nСинт-функция 3',
          requirements: 'Синт-требование 1',
        },
      ]),
    )
    expect(await screen.findByText('Должность сохранена')).toBeInTheDocument()
  })

  it('«Заполнить из управленческой» не затирает поле, для которого текста у управленческой нет', async () => {
    mockApi(
      handlers('admin', {
        'GET /legal/positions/1': () =>
          json(
            legalDetailFixture(1, {
              functions: 'Синт-своя функция',
              has_functions: true,
              suggested: { functions: '', requirements: 'Синт-требование 1', processes: [] },
            }),
          ),
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Инженер-конструктор')
    const functions = within(card).getByRole('textbox', { name: 'Функции' })
    expect(functions).toHaveValue('Синт-своя функция')

    await userEvent.click(within(card).getByRole('button', { name: 'Заполнить из управленческой' }))
    expect(functions).toHaveValue('Синт-своя функция')
    expect(within(card).getByRole('textbox', { name: 'Требования' })).toHaveValue(
      'Синт-требование 1',
    )
  })

  it('несохранённая правка: закрытие карточки спрашивает подтверждение', async () => {
    mockApi(handlers())
    renderApp('/developer/legal')
    await positionsTable()

    // без правок — закрывается сразу
    let card = await openCard('Синт-Инженер-конструктор')
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку должности' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    card = await openCard('Синт-Инженер-конструктор')
    const functions = within(card).getByRole('textbox', { name: 'Функции' })
    await userEvent.type(functions, 'Синт-функция')

    await userEvent.keyboard('{Escape}')
    const confirm = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Продолжить правку' }))
    expect(screen.queryByRole('dialog', { name: 'Закрыть без сохранения?' })).toBeNull()
    expect(functions).toHaveValue('Синт-функция')

    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку должности' }))
    const again = await screen.findByRole('dialog', { name: 'Закрыть без сохранения?' })
    await userEvent.click(within(again).getByRole('button', { name: 'Закрыть без сохранения' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('должность из файла: название и ставки только для чтения, удалить нельзя', async () => {
    mockApi(handlers())
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Инженер-конструктор')
    for (const label of ['Название должности', 'Количество ставок']) {
      const input = within(card).getByRole('textbox', { name: label })
      expect(input).toHaveAttribute('readonly')
      // подсказка связана с полем: диктор читает, почему поле не меняется
      expect(input).toHaveAccessibleDescription(
        'Название и ставки должности из файла связки меняются в файле связки.',
      )
    }
    expect(within(card).queryByRole('button', { name: 'Удалить должность' })).toBeNull()
  })

  it('ручная должность: переименование и удаление', async () => {
    const sent: Array<{ method: string; body?: unknown }> = []
    mockApi(
      handlers('admin', {
        'PATCH /legal/positions/3': (init) => {
          sent.push({ method: 'PATCH', body: bodyOf(init) })
          return json(legalDetailFixture(3, { name: 'Синт-Юрисконсульт', rate: 0.5 }))
        },
        'DELETE /legal/positions/3': () => {
          sent.push({ method: 'DELETE' })
          return new Response(null, { status: 204 })
        },
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    const card = await openCard('Синт-Юрист')
    const name = within(card).getByRole('textbox', { name: 'Название должности' })
    expect(name).not.toHaveAttribute('readonly')
    await userEvent.clear(name)
    await userEvent.type(name, 'Синт-Юрисконсульт')
    await userEvent.type(within(card).getByRole('textbox', { name: 'Количество ставок' }), '0,5')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(sent[0]).toEqual({
        method: 'PATCH',
        body: { name: 'Синт-Юрисконсульт', rate: '0.5', functions: null, requirements: null },
      }),
    )

    await userEvent.click(within(card).getByRole('button', { name: 'Удалить должность' }))
    const confirm = await screen.findByRole('dialog', { name: 'Удалить должность?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(sent[1]).toEqual({ method: 'DELETE' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('«Добавить должность» создаёт ручную должность', async () => {
    const created: Array<Record<string, unknown>> = []
    mockApi(
      handlers('admin', {
        'POST /legal/positions': (init) => {
          created.push(bodyOf(init))
          return json(legalDetailFixture(3), 201)
        },
      }),
    )
    renderApp('/developer/legal')
    await positionsTable()
    await userEvent.click(screen.getByRole('button', { name: 'Добавить должность' }))
    const dialog = await screen.findByRole('dialog', { name: 'Новая юридическая должность' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    expect(await within(dialog).findByText('Укажите юридическое лицо')).toBeInTheDocument()
    expect(created).toEqual([])

    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Юридическое лицо' }),
      ENTITY_2,
    )
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Должность' }), 'Синт-Юрист')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    await waitFor(() =>
      expect(created).toEqual([
        { legal_entity: ENTITY_2, subdivision: '', name: 'Синт-Юрист', rate: null },
      ]),
    )
    expect(await screen.findByRole('dialog', { name: 'Синт-Юрист' })).toBeInTheDocument()
  })

  it('вкладка «Без юридических»: список и счётчик', async () => {
    mockApi(handlers())
    renderApp('/developer/legal')
    await positionsTable()
    await userEvent.click(screen.getByRole('tab', { name: 'Без юридических (2)' }))
    const panel = screen.getByRole('tabpanel', { name: 'Без юридических' })
    expect(within(panel).getByText('Управленческих должностей без юридических: 2')).toBeVisible()
    const table = within(panel).getByRole('table', {
      name: 'Управленческие должности без юридических',
    })
    expect(within(table).getByText('Синт-Начальник')).toBeInTheDocument()
    expect(within(table).getByText('Синт-Аналитик')).toBeInTheDocument()
    expect(within(table).getAllByText('Синт-департамент')).toHaveLength(2)
  })

  it('гость: страница, карточка и форма ДИ только для чтения (ADR-22)', async () => {
    const fetchMock = mockApi(handlers('viewer'))
    renderApp('/developer/legal')
    const table = await positionsTable()

    const menu = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(menu).getByRole('link', { name: 'Юридические должности' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(rowNames(table)).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Скачать шаблон' })).toBeNull()
    expect(screen.queryByText('Файл связки должностей')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Добавить должность' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Все ДИ' })).toBeNull()
    expect(within(table).queryByRole('button', { name: /^Сформировать ДИ/ })).toBeNull()

    const card = await openCard('Синт-Экономист')
    expect(await within(card).findByRole('textbox', { name: 'Функции' })).toHaveAttribute(
      'readonly',
    )
    expect(within(card).getByRole('textbox', { name: 'Название должности' })).toHaveAttribute(
      'readonly',
    )
    expect(within(card).queryByRole('button', { name: 'Выбрать управленческую' })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Сохранить' })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Удалить должность' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Сформировать ДИ' })).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: 'Закрыть карточку должности' }))

    await userEvent.click(screen.getByRole('tab', { name: 'Форма ДИ' }))
    const panel = screen.getByRole('tabpanel', { name: 'Форма ДИ' })
    expect(await within(panel).findByText(/^Версия 3 ·/)).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Скачать форму' })).toBeInTheDocument()
    expect(within(panel).queryByText('Загрузить новую форму')).toBeNull()
    for (const area of within(panel).getAllByRole('textbox'))
      expect(area).toHaveAttribute('readonly')
    expect(within(panel).queryByRole('button', { name: 'Сохранить' })).toBeNull()

    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('positions-tree'))).toBe(false)
  })
})

describe('вкладка «Форма ДИ»', () => {
  const openForm = async () => {
    await positionsTable()
    await userEvent.click(screen.getByRole('tab', { name: 'Форма ДИ' }))
    return screen.getByRole('tabpanel', { name: 'Форма ДИ' })
  }

  it('версия, метки, скачивание формы и история версий', async () => {
    const downloads = stubDownloads()
    mockApi(handlers('admin', { 'GET /legal/jd-template.docx': () => file('Синт-форма ДИ.docx') }))
    renderApp('/developer/legal')
    const panel = await openForm()
    expect(await within(panel).findByText(/^Версия 3 ·/)).toBeInTheDocument()
    const marks = within(panel).getByRole('list', { name: 'Метки формы' })
    expect(within(marks).getAllByRole('listitem')).toHaveLength(14)
    const entityMark = within(marks).getByText('{{ legal_entity }}').closest('li') as HTMLElement
    expect(within(entityMark).getByText('Юридическое лицо')).toBeInTheDocument()
    const processesMark = within(marks).getByText('{{ processes }}').closest('li') as HTMLElement
    expect(processesMark).toHaveTextContent(/список; у пункта поля number .*name .*roles/)
    const versions = within(panel).getByRole('list', { name: 'Версии формы' })
    expect(await within(versions).findAllByRole('listitem')).toHaveLength(3)

    await userEvent.click(within(panel).getByRole('button', { name: 'Скачать форму' }))
    await waitFor(() => expect(downloads).toEqual(['Синт-форма ДИ.docx']))
  })

  it('загрузка новой формы: 422 показывает перечень меток, успешная — новая версия', async () => {
    const sent = mockUpload([
      { status: 422, body: { detail: 'Форма содержит неизвестные метки: fio, salary' } },
      { status: 201, body: jdTemplateFixture({ version: 4, file_name: 'Синт-форма 2.docx' }) },
    ])
    let version = 3
    mockApi(
      handlers('admin', {
        'GET /legal/jd-template': () =>
          json(jdTemplateFixture({ version, file_name: 'Синт-форма 2.docx' })),
      }),
    )
    renderApp('/developer/legal')
    const panel = await openForm()
    await within(panel).findByText(/^Версия 3 ·/)
    const input = within(panel).getByLabelText('Файл: Загрузить новую форму')
    expect(input).toHaveAttribute('accept', expect.stringContaining('.docx'))

    await userEvent.upload(input, new File(['x'], 'форма.docx'))
    expect(
      await within(panel).findByText('Форма содержит неизвестные метки: fio, salary'),
    ).toBeInTheDocument()

    version = 4
    await userEvent.upload(input, new File(['x'], 'форма.docx'))
    expect(await screen.findByText('Загружена форма, версия 4')).toBeInTheDocument()
    expect(await within(panel).findByText(/^Версия 4 ·/)).toBeInTheDocument()
    expect(sent.map((s) => s.url)).toEqual([
      '/api/v1/legal/jd-template',
      '/api/v1/legal/jd-template',
    ])
  })

  it('форма больше 5 МБ — 413 с текстом сервера', async () => {
    mockUpload([{ status: 413, body: { detail: 'Размер файла превышает 5 МБ' } }])
    mockApi(handlers())
    renderApp('/developer/legal')
    const panel = await openForm()
    await within(panel).findByText(/^Версия 3 ·/)
    await userEvent.upload(
      within(panel).getByLabelText('Файл: Загрузить новую форму'),
      new File(['x'], 'форма.docx'),
    )
    expect(await within(panel).findByText('Размер файла превышает 5 МБ')).toBeInTheDocument()
    expect(within(panel).getByText(/^Версия 3 ·/)).toBeInTheDocument()
  })

  it('ответ загрузки после смены контура не попадает в форму другого контура', async () => {
    let release: () => void = () => {}
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    mockUpload([{ status: 201, body: jdTemplateFixture({ version: 4 }), hold }])
    mockApi(
      handlers('admin', {
        'GET /legal/jd-template': (init) =>
          json(
            contourOf(init) === 'mc'
              ? jdTemplateFixture({ version: 7, file_name: 'Синт-форма УК.docx' })
              : jdTemplateFixture(),
          ),
      }),
    )
    renderApp('/developer/legal')
    const panel = await openForm()
    await within(panel).findByText(/^Версия 3 ·/)
    await userEvent.upload(
      within(panel).getByLabelText('Файл: Загрузить новую форму'),
      new File(['x'], 'форма.docx'),
    )

    // пока загрузка «в пути», администратор переходит в контур УК
    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    await userEvent.click(await screen.findByRole('tab', { name: 'Форма ДИ' }))
    const mc = screen.getByRole('tabpanel', { name: 'Форма ДИ' })
    expect(await within(mc).findByText(/^Версия 7 ·/)).toBeInTheDocument()

    release()
    expect(await screen.findByText('Загружена форма, версия 4')).toBeInTheDocument()
    expect(within(mc).getByText(/^Версия 7 ·/)).toBeInTheDocument()
    expect(within(mc).queryByText(/^Версия 4 ·/)).toBeNull()
  })

  it('несохранённые разделы: загрузка формы спрашивает подтверждение, «Продолжить правку» сохраняет правку', async () => {
    const sent = mockUpload([
      { status: 201, body: jdTemplateFixture({ version: 4, file_name: 'Синт-форма 2.docx' }) },
    ])
    mockApi(handlers())
    renderApp('/developer/legal')
    const panel = await openForm()
    const form = await within(panel).findByRole('form', { name: 'Разделы формы' })
    const rights = within(form).getByRole('textbox', { name: 'Права' })
    await userEvent.type(rights, '{Enter}Синт-право 2')
    const input = within(panel).getByLabelText('Файл: Загрузить новую форму')

    await userEvent.upload(input, new File(['x'], 'форма.docx'))
    const confirm = await screen.findByRole('dialog', {
      name: 'Загрузить форму без сохранения разделов?',
    })
    expect(confirm).toHaveTextContent('Несохранённые правки общих разделов будут потеряны')
    await userEvent.click(within(confirm).getByRole('button', { name: 'Продолжить правку' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Загрузить форму без сохранения разделов?' }),
      ).toBeNull(),
    )
    expect(sent).toHaveLength(0)
    expect(within(form).getByRole('textbox', { name: 'Права' })).toHaveValue(
      'Синт-право\nСинт-право 2',
    )

    // второй раз — загрузка без сохранения разделов: новая версия, разделы — с сервера
    await userEvent.upload(input, new File(['x'], 'форма.docx'))
    const again = await screen.findByRole('dialog', {
      name: 'Загрузить форму без сохранения разделов?',
    })
    await userEvent.click(within(again).getByRole('button', { name: 'Загрузить без сохранения' }))
    expect(await screen.findByText('Загружена форма, версия 4')).toBeInTheDocument()
    expect(sent.map((s) => s.url)).toEqual(['/api/v1/legal/jd-template'])
    const fresh = await within(panel).findByRole('form', { name: 'Разделы формы' })
    expect(within(fresh).getByRole('textbox', { name: 'Права' })).toHaveValue('Синт-право')
  })

  it('без правок разделов форма загружается без подтверждения', async () => {
    const sent = mockUpload([{ status: 201, body: jdTemplateFixture({ version: 4 }) }])
    mockApi(handlers())
    renderApp('/developer/legal')
    const panel = await openForm()
    await within(panel).findByRole('form', { name: 'Разделы формы' })
    await userEvent.upload(
      within(panel).getByLabelText('Файл: Загрузить новую форму'),
      new File(['x'], 'форма.docx'),
    )
    expect(await screen.findByText('Загружена форма, версия 4')).toBeInTheDocument()
    expect(sent).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: /без сохранения разделов/ })).toBeNull()
  })

  it('три раздела и «Сохранить» — PUT с текстами, новая версия', async () => {
    const puts: Array<Record<string, unknown>> = []
    mockApi(
      handlers('admin', {
        'PUT /legal/jd-template/sections': (init) => {
          puts.push(bodyOf(init))
          return json(jdTemplateFixture({ version: 4, sections: bodyOf(init) as never }))
        },
      }),
    )
    renderApp('/developer/legal')
    const panel = await openForm()
    const form = await within(panel).findByRole('form', { name: 'Разделы формы' })
    const general = within(form).getByRole('textbox', { name: 'Общие положения' })
    expect(general).toHaveValue('Синт-общее положение 1\nСинт-общее положение 2')
    expect(within(form).getByRole('textbox', { name: 'Права' })).toHaveValue('Синт-право')
    const responsibility = within(form).getByRole('textbox', { name: 'Ответственность' })
    await userEvent.type(responsibility, '{Enter}Синт-ответственность 2')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(puts).toEqual([
        {
          general: 'Синт-общее положение 1\nСинт-общее положение 2',
          rights: 'Синт-право',
          responsibility: 'Синт-ответственность\nСинт-ответственность 2',
        },
      ]),
    )
    expect(await screen.findByText('Разделы сохранены, версия 4')).toBeInTheDocument()
  })
})
