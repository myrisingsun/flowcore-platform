import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STAFF } from '../src/features/orgchart/layout'
import { copyBlock, matrixOverBoxFixture, orgchartFixture } from './fixtures/orgchart'
import { json, mockApi, problem, renderApp, testUser } from './helpers'

const exportPdf = vi.hoisted(() => vi.fn().mockResolvedValue({ filename: 'x.pdf', pages: 1 }))
vi.mock('../src/features/orgchart/pdf/exportPdf', () => ({ exportOrgchartPdf: exportPdf }))

afterEach(() => {
  vi.unstubAllGlobals()
  exportPdf.mockClear()
})

const FIO = 'Синт-Сидоров Пётр Ильич'

function handlers(role: 'admin' | 'calc_user' | 'viewer' = 'admin') {
  return {
    'GET /auth/me': () => json(testUser(role)),
    'GET /orgchart': () => json(orgchartFixture()),
    'GET /orgchart?with_names=true': () => json(orgchartFixture({ names: true })),
    'GET /orgchart?with_names=true&with_contacts=true': () =>
      json(orgchartFixture({ names: true, contacts: true })),
    'GET /orgchart?overlay_version_id=55': () => json(orgchartFixture({ overlay: true })),
    'GET /requests?limit=200&offset=0': () =>
      json({
        items: [{ id: 1, number: 'З-2026-001', object_name: 'ЖК Тест', versions_count: 1 }],
        total: 1,
      }),
    'GET /requests/1/versions': () =>
      json([{ id: 55, request_id: 1, version_no: 2, calculated_at: '2026-09-20T10:00:00Z' }]),
  }
}

const block = (name: string) => screen.findByRole('group', { name: `Блок «${name}»` })
/** Прямоугольник должности внутри карточки блока. */
const box = (card: HTMLElement, name: string) =>
  within(card).getByRole('group', { name: `Должность «${name}»` })
const strokeOf = (el: HTMLElement) => el.querySelector('rect')?.getAttribute('stroke')

describe('экран «Органиграмма»', () => {
  it('строит дерево из /orgchart: корень, департаменты, блоки с руководителем и численностью', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')

    expect(
      await screen.findByRole('group', { name: 'Корень «Акционер / руководство»' }),
    ).toBeInTheDocument()
    for (const name of ['клиентского сервиса', 'проектирования', 'закупок']) {
      expect(
        screen.getByRole('group', { name: `Департамент «Департамент ${name}»` }),
      ).toBeInTheDocument()
    }
    const card = await block('Проектирование')
    // должность руководителя — в шапке и прямоугольником: в ней ещё двое
    expect(within(card).getAllByText('Главный инженер проекта')).toHaveLength(2)
    // без вакансий — только штат
    expect(within(card).getByText('Штат 12')).toBeInTheDocument()
    expect(within(box(card, 'Главный инженер проекта')).getByText('Штат 2')).toBeInTheDocument()
    expect(within(box(card, 'Инженер-проектировщик')).getByText('Штат 9')).toBeInTheDocument()
    const estimates = await block('Сметы')
    expect(within(estimates).getByText('Штат 3 · ваканс. 1')).toBeInTheDocument()
    expect(within(box(estimates, 'Сметчик')).getByText('Штат 2 · ваканс. 1')).toBeInTheDocument()
    // руководитель один в своей должности — прямоугольника нет; узлы схемы — без прямоугольников
    expect(within(estimates).queryByRole('group', { name: /Начальник сметного/ })).toBeNull()
    expect(document.querySelectorAll('g[data-position]')).toHaveLength(7)
    expect(document.querySelectorAll('g[data-node]')).toHaveLength(1 + 3 + 5)
    expect(
      within(
        screen.getByRole('group', { name: 'Департамент «Департамент проектирования»' }),
      ).getByText('Штат 15 · ваканс. 1'),
    ).toBeInTheDocument()
    // итог в шапке = сумма по блокам: штат, занято, вакансии
    expect(screen.getByTestId('orgchart-summary')).toHaveTextContent(
      'Штат: 30 · занято: 28 · вакансий: 2',
    )
  })

  it('режим «Департамент» оставляет только выбранный департамент', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Проектирование')

    await userEvent.click(screen.getByRole('tab', { name: 'Департамент' }))
    await userEvent.selectOptions(screen.getByLabelText('Департамент'), 'Департамент закупок')

    expect(await block('Закупки')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Блок «Проектирование»' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /^Корень/ })).not.toBeInTheDocument()
    expect(screen.getByTestId('orgchart-summary')).toHaveTextContent(
      'Штат: 3 · занято: 2 · вакансий: 1',
    )
  })

  it('свёртка департамента скрывает его блоки, «Развернуть всё» возвращает', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Закупки')

    await userEvent.click(screen.getByRole('button', { name: 'Свернуть: Департамент закупок' }))
    expect(screen.queryByRole('group', { name: 'Блок «Закупки»' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Развернуть всё' }))
    expect(await block('Закупки')).toBeInTheDocument()
  })

  it('поиск подсвечивает путь к найденной должности и приглушает остальное', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Проектирование')

    await userEvent.type(screen.getByLabelText('Поиск должности'), 'инженер-проект')

    expect(await screen.findByText('Найдено должностей: 1')).toBeInTheDocument()
    const hit = screen.getByRole('group', { name: 'Блок «Проектирование»' })
    // найденная должность — обводкой своего прямоугольника; блок без «Найдено»
    const found = box(hit, 'Инженер-проектировщик')
    expect(found).toHaveAttribute('data-position', 'p:Проектирование#0')
    expect(strokeOf(found)).toBe('var(--ink-900)')
    expect(strokeOf(box(hit, 'Главный инженер проекта'))).toBe('var(--grey-300)')
    expect(within(hit).queryByText(/^Найдено:/)).toBeNull()
    expect(hit).toHaveAttribute('opacity', '1')
    expect(
      screen.getByRole('group', { name: 'Департамент «Департамент проектирования»' }),
    ).toHaveAttribute('opacity', '1')
    expect(screen.getByRole('group', { name: 'Корень «Акционер / руководство»' })).toHaveAttribute(
      'opacity',
      '1',
    )
    expect(screen.getByRole('group', { name: 'Блок «Закупки»' })).toHaveAttribute('opacity', '0.4')
    expect(
      screen.getByRole('group', { name: 'Департамент «Департамент закупок»' }),
    ).toHaveAttribute('opacity', '0.4')
  })

  it('поиск по должности руководителя — «Найдено» в карточке блока', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Проектирование')
    const search = screen.getByLabelText('Поиск должности')

    // руководитель один в должности: прямоугольника нет, найден блок
    await userEvent.type(search, 'руководитель клиентского')
    expect(await screen.findByText('Найдено должностей: 1')).toBeInTheDocument()
    const service = await block('Клиентский сервис')
    expect(within(service).getByText(/^Найдено: Руководитель клиентского/)).toBeInTheDocument()
    expect(strokeOf(box(service, 'Менеджер по работе с клиентами'))).toBe('var(--grey-300)')

    // в должности руководителя ещё двое: «Найдено» в карточке и прямоугольник — одна должность
    await userEvent.clear(search)
    await userEvent.type(search, 'главный инженер')
    expect(await screen.findByText('Найдено должностей: 1')).toBeInTheDocument()
    const design = await block('Проектирование')
    expect(within(design).getByText('Найдено: Главный инженер проекта')).toBeInTheDocument()
    expect(strokeOf(box(design, 'Главный инженер проекта'))).toBe('var(--ink-900)')
  })

  it('режим «Расчёт» показывает базу → с объектом и прирост', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Клиентский сервис')

    await userEvent.click(screen.getByRole('tab', { name: 'Расчёт по запросу' }))
    await userEvent.selectOptions(await screen.findByLabelText('Запрос'), '1')

    await waitFor(() =>
      expect(screen.getByTestId('orgchart-summary')).toHaveTextContent('База 30 → с объектом 36'),
    )
    const card = await block('Клиентский сервис')
    expect(within(card).getByRole('img', { name: '10 → 14' })).toBeInTheDocument()
    expect(within(card).getByText('+4')).toBeInTheDocument()
    // у прямоугольника должности — свой расчёт
    const manager = box(card, 'Менеджер по работе с клиентами')
    expect(within(manager).getByRole('img', { name: '8 → 11' })).toBeInTheDocument()
    expect(within(manager).getByText('+3')).toBeInTheDocument()
    expect(screen.getByTestId('orgchart-summary')).toHaveTextContent('+6')
    // вакансии — по факту оргструктуры и в режиме расчёта
    expect(screen.getByTestId('orgchart-summary')).toHaveTextContent('вакансий: 2')
  })

  it('кнопка «Выгрузить PDF» вызывает генератор с данными схемы', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Проектирование')

    await userEvent.selectOptions(screen.getByLabelText('Формат'), 'a2')
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))

    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    const arg = exportPdf.mock.calls[0][0]
    expect(arg).toMatchObject({
      mode: 'fact',
      paper: 'a2',
      structureDate: '2026-09-17',
      modeLabel: 'Факт',
      withOverview: true,
      showNames: false,
    })
    expect(arg.root.departments).toHaveLength(3)
  })
})

describe('ФИО сотрудников (ПДн, ADR-07)', () => {
  const MANAGER = 'Менеджер по работе с клиентами'
  const emp = (n: number) => `Синт-Сотрудник Кли-1-${n}`
  const withNamesCalled = (fetchMock: ReturnType<typeof mockApi>) =>
    fetchMock.mock.calls.some(([url]) => String(url).endsWith('/orgchart?with_names=true'))

  it.each(['admin', 'calc_user', 'viewer'] as const)(
    'роль %s видит переключатель (выключен по умолчанию) и ФИО после включения',
    async (role) => {
      const fetchMock = mockApi(handlers(role))
      renderApp('/developer/orgchart')
      const toggle = await screen.findByRole('switch', { name: 'ФИО сотрудников' })
      await block('Проектирование')
      expect(toggle).not.toBeChecked()
      expect(screen.queryByText(FIO)).not.toBeInTheDocument()
      expect(screen.queryByText(emp(1))).not.toBeInTheDocument()
      expect(withNamesCalled(fetchMock)).toBe(false)

      await userEvent.click(toggle)
      expect(await screen.findByText(FIO)).toBeInTheDocument()
      expect(screen.getByText(emp(1))).toBeInTheDocument()
      expect(withNamesCalled(fetchMock)).toBe(true)
    },
  )

  it('под должностью — сотрудники; больше трёх — «ещё N», разворот и свёртка по клику', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    const card = await block('Клиентский сервис')
    await within(card).findByText(emp(1))

    const manager = box(card, MANAGER)
    for (const n of [1, 2, 3]) expect(within(manager).getByText(emp(n))).toBeInTheDocument()
    expect(within(card).queryByText(emp(4))).not.toBeInTheDocument()
    expect(within(manager).getByText('ещё 5')).toBeInTheDocument()
    // должность с одним сотрудником — без счётчика
    expect(
      within(box(card, 'Специалист поддержки')).getByText('Синт-Сотрудник Кли-3-1'),
    ).toBeInTheDocument()
    const height = (el: HTMLElement) => Number(el.querySelector('rect')?.getAttribute('height'))
    const [cardBefore, boxBefore] = [height(card), height(manager)]

    await userEvent.click(within(card).getByRole('button', { name: `Показать всех: ${MANAGER}` }))
    for (const n of [4, 5, 6, 7, 8]) expect(within(card).getByText(emp(n))).toBeInTheDocument()
    expect(within(card).queryByText('ещё 5')).not.toBeInTheDocument()
    // прямоугольник вырос под список, карточка блока — нет
    expect(height(box(card, MANAGER))).toBeGreaterThan(boxBefore)
    expect(height(card)).toBe(cardBefore)

    await userEvent.click(within(card).getByRole('button', { name: `Свернуть список: ${MANAGER}` }))
    expect(within(card).queryByText(emp(8))).not.toBeInTheDocument()
    expect(within(card).getByText('ещё 5')).toBeInTheDocument()
  })

  it('поиск находит сотрудника по ФИО и подсвечивает его блок', async () => {
    mockApi(handlers('calc_user'))
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    await screen.findByText(FIO)

    // девятый инженер скрыт под «ещё N», но поиск его находит — в прямоугольнике должности
    const search = screen.getByLabelText('Поиск должности')
    await userEvent.type(search, 'сотрудник про-1-9')

    expect(await screen.findByText('Найдено должностей: 1')).toBeInTheDocument()
    const hit = screen.getByRole('group', { name: 'Блок «Проектирование»' })
    expect(strokeOf(box(hit, 'Инженер-проектировщик'))).toBe('var(--ink-900)')
    expect(within(hit).queryByText(/^Найдено:/)).toBeNull()
    expect(hit).toHaveAttribute('opacity', '1')
    expect(screen.getByRole('group', { name: 'Блок «Закупки»' })).toHaveAttribute('opacity', '0.4')

    // ФИО руководителя — в шапке: найден блок, его строки в прямоугольнике нет
    await userEvent.clear(search)
    await userEvent.type(search, 'сидоров')
    expect(await screen.findByText('Найдено должностей: 1')).toBeInTheDocument()
    const design = await block('Проектирование')
    expect(within(design).getByText(`Найдено: ${FIO}`)).toBeInTheDocument()
    expect(strokeOf(box(design, 'Главный инженер проекта'))).toBe('var(--grey-300)')
    expect(within(design).getAllByText(FIO)).toHaveLength(1)
  })

  it('выключение переключателя убирает ФИО и не оставляет их в localStorage', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    const toggle = await screen.findByRole('switch', { name: 'ФИО сотрудников' })
    await userEvent.click(toggle)
    expect(await screen.findByText(FIO)).toBeInTheDocument()

    await userEvent.click(toggle)
    await waitFor(() => expect(screen.queryByText(FIO)).not.toBeInTheDocument())
    expect(screen.queryByText(emp(1))).not.toBeInTheDocument()
    // должности остаются прямоугольниками — без сотрудников
    expect(box(await block('Клиентский сервис'), MANAGER)).toBeInTheDocument()
    expect(localStorage.length).toBe(0)
  })

  it('PDF с включённым переключателем получает флаг showNames', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    await screen.findByText(FIO)
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))

    await waitFor(() => expect(exportPdf).toHaveBeenCalled())
    expect(exportPdf.mock.calls[0][0].showNames).toBe(true)
  })

  it('ошибка запроса с ФИО показывает русское сообщение', async () => {
    mockApi({
      ...handlers(),
      'GET /orgchart?with_names=true': () => problem(500, 'Внутренняя ошибка сервера'),
    })
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})

describe('контакты сотрудников (ПДн, ADR-16)', () => {
  // синтетика фикстуры: руководитель «Клиентского сервиса» — synt-001, первый сотрудник — synt-002
  const HEAD_EMAIL = 'synt-001@example.invalid'
  const EMAIL = 'synt-002@example.invalid'
  const PHONE = '+7 000 000-00-02'
  const CONTACTS_URL = '/orgchart?with_names=true&with_contacts=true'
  const contactsCalls = (fetchMock: ReturnType<typeof mockApi>) =>
    fetchMock.mock.calls.filter(([url]) => String(url).endsWith(CONTACTS_URL)).length
  const contactQueries = (queryClient: ReturnType<typeof renderApp>['queryClient']) =>
    queryClient
      .getQueryCache()
      .getAll()
      .filter((q) => q.queryKey.includes('contacts'))

  it('без ФИО переключатель «Контакты» недоступен и объясняет почему', async () => {
    const fetchMock = mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    await block('Проектирование')
    const contacts = screen.getByRole('switch', { name: 'Контакты' })
    expect(contacts).toBeDisabled()
    expect(contacts).not.toBeChecked()
    expect(contacts).toHaveAccessibleDescription('Доступно при включённых ФИО сотрудников')
    expect(contactsCalls(fetchMock)).toBe(0)

    await userEvent.click(screen.getByRole('switch', { name: 'ФИО сотрудников' }))
    expect(contacts).toBeEnabled()
  })

  it.each(['admin', 'viewer'] as const)(
    'роль %s: контакты по запросу with_contacts — почта mailto:, телефон tel:',
    async (role) => {
      const fetchMock = mockApi(handlers(role))
      renderApp('/developer/orgchart')
      await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
      let card = await block('Клиентский сервис')
      await within(card).findByText('Синт-Иванов Иван Иванович')
      expect(within(card).queryByText(EMAIL)).not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('switch', { name: 'Контакты' }))
      // схема перестраивается по новому ответу — карточка ищется заново
      expect(await screen.findByText(EMAIL)).toBeInTheDocument()
      card = await block('Клиентский сервис')
      expect(contactsCalls(fetchMock)).toBe(1)
      const mail = within(card).getByRole('link', { name: `Написать: ${EMAIL}` })
      expect(mail).toHaveAttribute('href', `mailto:${EMAIL}`)
      const tel = within(card).getByRole('link', { name: `Позвонить: ${PHONE}` })
      expect(tel).toHaveAttribute('href', 'tel:+70000000002')
      // у руководителя в шапке карточки — тоже
      expect(within(card).getByRole('link', { name: `Написать: ${HEAD_EMAIL}` })).toBeVisible()
      // контакты не в localStorage
      expect(localStorage.length).toBe(0)
    },
  )

  it('выключение «Контакты» убирает их с экрана и из кэша; без ФИО выключаются и контакты', async () => {
    const fetchMock = mockApi(handlers('viewer'))
    const { queryClient } = renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    const contacts = screen.getByRole('switch', { name: 'Контакты' })
    await userEvent.click(contacts)
    expect(await screen.findByText(EMAIL)).toBeInTheDocument()
    expect(contactQueries(queryClient)).toHaveLength(1)

    await userEvent.click(contacts)
    await waitFor(() => expect(screen.queryByText(EMAIL)).not.toBeInTheDocument())
    expect(contactQueries(queryClient)).toHaveLength(0)
    // повторное включение — новый запрос, а не кэш
    await userEvent.click(contacts)
    expect(await screen.findByText(EMAIL)).toBeInTheDocument()
    expect(contactsCalls(fetchMock)).toBe(2)

    await userEvent.click(screen.getByRole('switch', { name: 'ФИО сотрудников' }))
    await waitFor(() => expect(screen.queryByText(EMAIL)).not.toBeInTheDocument())
    expect(contacts).not.toBeChecked()
    expect(contacts).toBeDisabled()
    expect(contactQueries(queryClient)).toHaveLength(0)
    expect(localStorage.length).toBe(0)
  })

  describe('длинные контакты — целиком, без многоточия', () => {
    /** Фикстура, где у первого сотрудника «Клиентского сервиса» заменены контакты. */
    const withContact = (contact: { email?: string; phone?: string }) => {
      const chart = orgchartFixture({ names: true, contacts: true })
      Object.assign(chart.root.departments[0].blocks[0].positions[0].employees![0], contact)
      return chart
    }
    const showContacts = async (chart: ReturnType<typeof orgchartFixture>) => {
      mockApi({
        ...handlers('viewer'),
        'GET /orgchart?with_names=true&with_contacts=true': () => json(chart),
      })
      renderApp('/developer/orgchart')
      await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
      await userEvent.click(screen.getByRole('switch', { name: 'Контакты' }))
    }
    const yOf = (el: Element) => Number(el.getAttribute('y'))

    it('почта в 52 знака — одна ссылка mailto: из нескольких строк', async () => {
      const long = 'synt-002.very-long-department-name-1@example.invalid'
      expect(long).toHaveLength(52)
      await showContacts(withContact({ email: long }))

      await screen.findByRole('link', { name: `Написать: ${long}` })
      const links = document.querySelectorAll(`a[href="mailto:${long}"]`)
      expect(links).toHaveLength(1)
      expect(links[0].textContent?.replace(/\s/g, '')).toBe(long)
      const texts = [...links[0].querySelectorAll('text')]
      expect(texts.length).toBeGreaterThan(1)
      expect(yOf(texts[1]) - yOf(texts[0])).toBe(STAFF.lh)
      expect((await block('Клиентский сервис')).textContent).not.toContain('…')
    })

    it('небезопасный адрес — без ссылки, но тоже целиком', async () => {
      const odd = 'synt-002.very-long-department-name-1@example.invalid?subject=x'
      await showContacts(withContact({ email: odd }))

      const card = await block('Клиентский сервис')
      await within(card).findByText('Синт-Иванов Иван Иванович')
      const texts = [...card.querySelectorAll('[data-contact] text')].map((t) => t.textContent)
      expect(texts.join('')).toContain(odd)
      expect(document.querySelector('a[href^="mailto:synt-002"]')).toBeNull()
      expect(card.textContent).not.toContain('…')
    })

    it('телефон в 44 знака — одна ссылка tel: из нескольких строк', async () => {
      const long = '+7 000 000-00-02 доб. 0001, 0002, 0003, 0004'
      await showContacts(withContact({ phone: long }))

      await screen.findByRole('link', { name: `Позвонить: ${long}` })
      const links = document.querySelectorAll('a[href="tel:+700000000020001000200030004"]')
      expect(links).toHaveLength(1)
      expect(links[0].textContent?.replace(/\s/g, '')).toBe(long.replace(/\s/g, ''))
      expect(links[0].querySelectorAll('text').length).toBeGreaterThan(1)
      expect((await block('Клиентский сервис')).textContent).not.toContain('…')
    })
  })

  it('PDF получает флаг showContacts', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Контакты' }))
    await screen.findByText(EMAIL)
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))

    await waitFor(() => expect(exportPdf).toHaveBeenCalled())
    expect(exportPdf.mock.calls[0][0]).toMatchObject({ showNames: true, showContacts: true })
  })
})

describe('спринт 26: карточка блока, ряды и id узлов', () => {
  const LEAD = 'Руководство департамента'
  const HEAD_FIO = 'Синт-Иванов Иван Иванович'

  /** Руководитель «Клиентского сервиса» — сотрудник своей же должности, как в оргструктуре. */
  function headAmongStaff(): ReturnType<typeof orgchartFixture> {
    const chart = orgchartFixture({ names: true })
    const b = chart.root.departments[0].blocks[0]
    b.positions = b.positions.map((p) =>
      p.position === b.head?.position ? { ...p, employees: [{ fio: HEAD_FIO }] } : p,
    )
    return chart
  }

  /** В департаменте два блока с именем «Руководство департамента» (разные id). */
  function twinLeads(names = false): ReturnType<typeof orgchartFixture> {
    const chart = orgchartFixture({ names })
    const dept = chart.root.departments[0]
    const lead = dept.blocks.find((b) => b.name === LEAD)!
    dept.blocks.push(copyBlock(lead, LEAD))
    return chart
  }

  const nodeIds = () =>
    [...document.querySelectorAll('g[data-node]')].map((g) => g.getAttribute('data-node'))

  it('руководитель в шапке не повторяется в списке должностей', async () => {
    mockApi({
      ...handlers('viewer'),
      'GET /orgchart?with_names=true': () => json(headAmongStaff()),
    })
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    const card = await block('Клиентский сервис')
    await within(card).findByText(HEAD_FIO)

    expect(within(card).getAllByText(HEAD_FIO)).toHaveLength(1)
    // должность руководителя — только в шапке: других сотрудников в ней нет
    expect(within(card).getAllByText('Руководитель клиентского сервиса')).toHaveLength(1)
    expect(within(card).getByText('Синт-Сотрудник Кли-3-1')).toBeInTheDocument()
    expect(within(card).getByText('Штат 10')).toBeInTheDocument()
  })

  it('охват «Департамент»: блоки в ряд под карточкой департамента', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart')
    await block('Клиентский сервис')
    const rectOf = (el: HTMLElement) => el.querySelector('rect') as SVGRectElement
    // вся компания — тоже дерево: блоки департамента в ряд
    expect(rectOf(await block('Клиентский сервис')).getAttribute('y')).toBe(
      rectOf(await block(LEAD)).getAttribute('y'),
    )

    await userEvent.click(screen.getByRole('tab', { name: 'Департамент' }))
    const a = rectOf(await block('Клиентский сервис'))
    const b = rectOf(await block(LEAD))
    expect(a.getAttribute('y')).toBe(b.getAttribute('y'))
    expect(Number(b.getAttribute('x'))).toBeGreaterThan(
      Number(a.getAttribute('x')) + Number(a.getAttribute('width')),
    )
  })

  it('«Вся компания» → «Департамент»: в DOM только узлы выбранного департамента', async () => {
    mockApi({ ...handlers(), 'GET /orgchart': () => json(twinLeads()) })
    renderApp('/developer/orgchart')
    await block('Клиентский сервис')
    expect(screen.getAllByRole('group', { name: `Блок «${LEAD}»` })).toHaveLength(2)
    const all = nodeIds()
    expect(new Set(all).size).toBe(all.length)

    await userEvent.click(screen.getByRole('tab', { name: 'Департамент' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Корень/ })).toBeNull())
    const DEPT = 'Департамент клиентского сервиса'
    expect(nodeIds().sort()).toEqual(
      [`d:${DEPT}`, `b:${DEPT}/Клиентский сервис`, `b:${DEPT}/`, `b:${DEPT}/${LEAD}`].sort(),
    )
    expect(screen.getAllByRole('group', { name: `Блок «${LEAD}»` })).toHaveLength(2)

    // другой департамент и обратно: чужие узлы не остаются на старых координатах
    await userEvent.selectOptions(screen.getByLabelText('Департамент'), 'Департамент закупок')
    await waitFor(() =>
      expect(nodeIds().sort()).toEqual(
        ['d:Департамент закупок', 'b:Департамент закупок/Закупки'].sort(),
      ),
    )
    await userEvent.click(screen.getByRole('tab', { name: 'Вся компания' }))
    await waitFor(() => expect(nodeIds()).toHaveLength(all.length))
    expect(new Set(nodeIds()).size).toBe(all.length)
  })
})

/** Окно должности запрашивает подчинение по ключам; здесь оно не проверяется — корень без связей. */
const rootSubordination = (key: string) => ({
  [`GET /orgchart/subordination?${new URLSearchParams([['key', key]])}`]: () =>
    json({ admin: null, admin_rule: 'root', matrix: [], matrix_subordinates: [] }),
})

describe('спринт 27: должность в органиграмме открывает окно процессов и рисков', () => {
  const HEAD = 'Главный инженер проекта'
  const ENGINEER = 'Инженер-проектировщик'
  const at = (key: string) => `GET /positions/${encodeURIComponent(key)}`
  const detail = (key: string, name: string) => ({
    key,
    name,
    department: 'Департамент проектирования',
    block: 'Проектирование',
    processes: [
      {
        number: '2.2.1',
        name: 'Технический надзор',
        map_code: 'Д.9*',
        role: 'process_owner',
        roles: ['process_owner'],
      },
    ],
  })
  const positionHandlers = {
    [at('Проектирование#1')]: () => json(detail('Проектирование#1', HEAD)),
    [at('Проектирование#0')]: () => json(detail('Проектирование#0', ENGINEER)),
    ...rootSubordination('Проектирование#1'),
    ...rootSubordination('Проектирование#0'),
  }

  it('руководитель в шапке блока — кнопка: клик открывает окно должности', async () => {
    mockApi({ ...handlers('viewer'), ...positionHandlers })
    renderApp('/developer/orgchart')
    const card = await block('Проектирование')
    // кнопка в шапке карточки и кнопка в прямоугольнике должности (в ней ещё двое) — с разными
    // именами: в блоке нет двух кнопок с одним именем
    const head = within(card).getByRole('button', {
      name: `Руководитель блока, должность ${HEAD}: процессы и риски`,
    })
    expect(head.closest('[data-position]')).toBeNull()
    const title = within(box(card, HEAD)).getByRole('button', {
      name: `Должность ${HEAD}: процессы и риски`,
    })
    expect(
      within(card).getAllByRole('button', { name: `Должность ${HEAD}: процессы и риски` }),
    ).toEqual([title])
    expect(head).toHaveAttribute('tabindex', '0')
    expect(head).toHaveAttribute('aria-haspopup', 'dialog')

    await userEvent.click(head)
    const dialog = await screen.findByRole('dialog', { name: HEAD })
    expect(within(dialog).getByText('Департамент проектирования · Проектирование')).toBeVisible()
    const owner = await within(dialog).findByRole('region', { name: 'Отвечает за результат' })
    expect(within(owner).getByRole('link', { name: 'Технический надзор' })).toHaveAttribute(
      'href',
      '/developer/processes?process=2.2.1',
    )
    // гость в Застройщике видит вкладку «Риски» для чтения (ADR-22, ADR-39)
    expect(within(dialog).getByRole('tab', { name: 'Риски' })).toBeInTheDocument()
    expect(
      within(dialog).getByRole('link', { name: 'Открыть карточку должности' }),
    ).toHaveAttribute(
      'href',
      `/developer/structure?position=${encodeURIComponent('Проектирование#1')}`,
    )

    await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('прямоугольник должности без ФИО: клик по названию открывает окно с ключами должности', async () => {
    const fetchMock = mockApi({ ...handlers('viewer'), ...positionHandlers })
    renderApp('/developer/orgchart')
    const card = await block('Проектирование')
    const engineer = box(card, ENGINEER)
    const title = within(engineer).getByRole('button', {
      name: `Должность ${ENGINEER}: процессы и риски`,
    })
    expect(title).toHaveAttribute('aria-haspopup', 'dialog')

    await userEvent.click(title)
    const dialog = await screen.findByRole('dialog', { name: ENGINEER })
    expect(within(dialog).getByText('Департамент проектирования · Проектирование')).toBeVisible()
    expect(await within(dialog).findByRole('link', { name: 'Технический надзор' })).toBeVisible()
    const keyUrl = `/positions/${encodeURIComponent('Проектирование#0')}`
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(keyUrl))).toBe(true)
  })

  it('клик по прямоугольнику должности открывает окно, «ещё N» — только раскрывает список', async () => {
    mockApi({ ...handlers('viewer'), ...positionHandlers })
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    const card = await block('Проектирование')
    const more = await within(box(card, ENGINEER)).findByRole('button', {
      name: `Показать всех: ${ENGINEER}`,
    })

    await userEvent.click(more)
    expect(
      within(box(card, ENGINEER)).getByRole('button', { name: `Свернуть список: ${ENGINEER}` }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()

    // численность внизу прямоугольника — не кнопка, но клик по прямоугольнику открывает окно
    // (только click: нажатие вне кнопок начинает перетаскивание d3-zoom, в jsdom оно падает)
    fireEvent.click(within(box(card, ENGINEER)).getByText('Штат 9'))
    const dialog = await screen.findByRole('dialog', { name: ENGINEER })
    expect(within(dialog).getByText('Департамент проектирования · Проектирование')).toBeVisible()
  })

  it('должность в прямоугольнике: Enter и пробел с клавиатуры открывают окно', async () => {
    mockApi({ ...handlers('viewer'), ...positionHandlers })
    renderApp('/developer/orgchart')
    await userEvent.click(await screen.findByRole('switch', { name: 'ФИО сотрудников' }))
    const card = await block('Проектирование')
    const row = await within(card).findByRole('button', {
      name: `Должность ${ENGINEER}: процессы и риски`,
    })

    row.focus()
    await userEvent.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: ENGINEER })
    expect(await within(dialog).findByRole('link', { name: 'Технический надзор' })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    row.focus()
    await userEvent.keyboard(' ')
    expect(await screen.findByRole('dialog', { name: ENGINEER })).toBeInTheDocument()
    // ФИО и ключи должностей не попадают в localStorage
    expect(localStorage.length).toBe(0)
  })

  it('PDF (статический рендер) — без кнопок должностей и обработчиков', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { ChartContent } = await import('../src/features/orgchart/ChartSvg')
    const { buildLayout } = await import('../src/features/orgchart/layout')
    const { resolvedTheme } = await import('../src/features/orgchart/theme')
    const { root } = orgchartFixture({ names: true })
    const layout = buildLayout(root, {
      mode: 'fact',
      collapsed: new Set(),
      includeRoot: true,
      showNames: true,
      expanded: 'all',
    })
    const markup = renderToStaticMarkup(
      <svg>
        <ChartContent layout={layout} theme={resolvedTheme()} mode="fact" showNames />
      </svg>,
    )
    expect(markup).toContain(ENGINEER)
    expect(markup).toContain(HEAD)
    expect(markup).not.toContain('role="button"')
    expect(markup).not.toContain('процессы и риски')
    expect(markup).not.toContain('tabindex')
  })
})

describe('спринт 28: «В ряд» — дерево с переносом', () => {
  const DEPTS = ['клиентского сервиса', 'проектирования', 'закупок'].map((n) => `Департамент ${n}`)
  const yOf = (el: Element) => (el.querySelector('rect') as SVGRectElement).getAttribute('y')
  const deptRows = () =>
    new Set(DEPTS.map((name) => yOf(screen.getByRole('group', { name: `Департамент «${name}»` }))))
      .size

  /** В департаменте клиентского сервиса шесть блоков. */
  function sixBlocks(): ReturnType<typeof orgchartFixture> {
    const chart = orgchartFixture()
    const dept = chart.root.departments[0]
    const b = dept.blocks[0]
    dept.blocks = Array.from({ length: 6 }, (_, i) => copyBlock(b, `Синт-блок ${i + 1}`))
    return chart
  }

  it('значение берётся из ?cols= и меняет число департаментов в ряду', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart?cols=3')
    await block('Закупки')
    const select = screen.getByLabelText('В ряд')
    expect(select).toHaveValue('3')
    expect(deptRows()).toBe(1)

    await userEvent.selectOptions(select, '2')
    await waitFor(() => expect(deptRows()).toBe(2))
    expect(screen.getByLabelText('В ряд')).toHaveValue('2')
    // «Авто» под соотношение сторон: три департамента не вытягиваются в ленту
    await userEvent.selectOptions(screen.getByLabelText('В ряд'), 'auto')
    await waitFor(() => expect(screen.getByLabelText('В ряд')).toHaveValue('auto'))
    expect(deptRows()).toBe(2)
  })

  it('неизвестное значение ?cols= — «Авто»', async () => {
    mockApi(handlers())
    renderApp('/developer/orgchart?cols=5')
    await block('Закупки')
    expect(screen.getByLabelText('В ряд')).toHaveValue('auto')
  })

  it('охват «Департамент»: «В ряд» задаёт число блоков в ряду и колонки листов PDF', async () => {
    mockApi({ ...handlers(), 'GET /orgchart': () => json(sixBlocks()) })
    renderApp('/developer/orgchart?cols=3')
    await block('Синт-блок 1')
    await userEvent.click(screen.getByRole('tab', { name: 'Департамент' }))
    const rows = () =>
      new Set(
        Array.from({ length: 6 }, (_, i) =>
          yOf(screen.getByRole('group', { name: `Блок «Синт-блок ${i + 1}»` })),
        ),
      ).size
    await waitFor(() => expect(rows()).toBe(2))

    await userEvent.selectOptions(screen.getByLabelText('В ряд'), '6')
    await waitFor(() => expect(rows()).toBe(1))

    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    expect(exportPdf.mock.calls[0][0]).toMatchObject({ withOverview: false, columns: 6 })
  })
})

describe('спринт 30: матричное подчинение', () => {
  const HINT = 'В загруженной оргструктуре нет матричного подчинения'
  const LEGEND = 'сплошная — административное · пунктир — матричное'
  const SWITCH = 'Матричное подчинение'
  const withMatrix = (chart = orgchartFixture({ matrix: true })) => ({
    ...handlers('viewer'),
    'GET /orgchart': () => json(chart),
  })
  const layer = () => document.querySelector('[data-matrix]')

  /** Пунктир (кубическая кривая `M … C …`) проходит через прямоугольник `rect`. */
  const crosses = (d: string, rect: Element) => {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    const [rx, ry, rw, rh] = ['x', 'y', 'width', 'height'].map((a) => Number(rect.getAttribute(a)))
    for (let i = 0; i <= 200; i++) {
      const t = i / 200
      const u = 1 - t
      const x = u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3
      const y = u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3
      if (x > rx && x < rx + rw && y > ry && y < ry + rh) return true
    }
    return false
  }

  it('без связей переключатель недоступен и объясняет почему', async () => {
    mockApi(handlers('viewer'))
    renderApp('/developer/orgchart')
    await block('Проектирование')
    const toggle = screen.getByRole('switch', { name: SWITCH })
    expect(toggle).toBeDisabled()
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAccessibleDescription(HINT)
    expect(layer()).toBeNull()
    expect(screen.queryByText(LEGEND)).toBeNull()
  })

  it('со связями: пунктир поверх карточек без перехвата кликов, подписи и легенда', async () => {
    mockApi(withMatrix())
    renderApp('/developer/orgchart')
    await block('Проектирование')
    const toggle = screen.getByRole('switch', { name: SWITCH })
    expect(toggle).toBeEnabled()
    expect(toggle).not.toBeChecked()
    expect(toggle).not.toHaveAccessibleDescription(HINT)
    expect(layer()).toBeNull()
    expect(screen.queryByText(/^Функц\./)).toBeNull()

    await userEvent.click(toggle)
    const g = layer()!
    expect(g).toHaveAttribute('pointer-events', 'none')
    // слой — последним, после карточек: рисуется поверх
    expect(g.parentElement?.lastElementChild).toBe(g)
    const lines = g.querySelectorAll('path[stroke-dasharray="6 4"]')
    expect(lines).toHaveLength(3)
    for (const line of lines) {
      expect(line).toHaveAttribute('stroke', 'var(--graphite-700)')
      expect(line).toHaveAttribute('stroke-width', '1.5')
      expect(line).toHaveAttribute('fill', 'none')
    }
    // стрелки — отдельные контуры с заливкой (переносятся в PDF)
    expect(g.querySelectorAll('path[fill="var(--graphite-700)"]')).toHaveLength(3)
    // подпись у подчинённого — и к руководителю «Смет», чей прямоугольник скрыт
    expect(
      within(box(await block('Проектирование'), 'Инженер-проектировщик')).getByText(
        /^Функц\. → Начальник сметного/,
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(LEGEND)).toBeVisible()

    await userEvent.click(toggle)
    expect(layer()).toBeNull()
    expect(screen.queryByText(/^Функц\./)).toBeNull()
    expect(screen.queryByText(LEGEND)).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('клик по прямоугольнику под пунктиром открывает окно должности', async () => {
    const HEAD = 'Главный инженер проекта'
    const key = 'Синт-блок 2/Проектирование#1'
    mockApi({
      ...withMatrix(matrixOverBoxFixture()),
      ...rootSubordination(key),
      [`GET /positions/${encodeURIComponent(key)}`]: () =>
        json({
          key,
          name: HEAD,
          department: 'Синт-департамент',
          block: 'Синт-блок 2',
          processes: [],
        }),
    })
    renderApp('/developer/orgchart')
    const middle = await block('Синт-блок 2')
    await userEvent.click(screen.getByRole('switch', { name: SWITCH }))

    const title = within(box(middle, HEAD)).getByRole('button', {
      name: `Должность ${HEAD}: процессы и риски`,
    })
    // пунктир от первого блока к третьему проходит над названием в среднем блоке
    const line = layer()!.querySelector('path[stroke-dasharray]')!
    expect(crosses(line.getAttribute('d')!, title.querySelector('rect')!)).toBe(true)
    expect(title.closest('[data-matrix]')).toBeNull()
    expect(line.closest('[pointer-events="none"]')).toBe(layer())

    await userEvent.click(title)
    expect(await screen.findByRole('dialog', { name: HEAD })).toBeInTheDocument()
  })

  it('PDF получает связи только при включённом переключателе', async () => {
    const chart = orgchartFixture({ matrix: true })
    mockApi(withMatrix(chart))
    renderApp('/developer/orgchart')
    await block('Проектирование')
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1))
    expect(exportPdf.mock.calls[0][0].matrix).toBeUndefined()

    await userEvent.click(screen.getByRole('switch', { name: SWITCH }))
    await userEvent.click(screen.getByRole('button', { name: 'Выгрузить PDF' }))
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(2))
    expect(exportPdf.mock.calls[1][0].matrix).toEqual(chart.matrix)
  })
})
