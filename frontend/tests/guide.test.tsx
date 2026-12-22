import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadinessStep } from '../src/api/home'
import { navItems } from '../src/components/Sidebar'
import { MODULES, STEPS, visibleModules } from '../src/features/guide/content'
import { json, problem, renderApp, testUser, type TestContour, type TestRole } from './helpers'

/** Страница «Начало работы» (спринт 54). Данные синтетические. */

const CONTOURS: TestContour[] = ['developer', 'mc']
const ROLES: TestRole[] = ['admin', 'calc_user', 'viewer']
const DEVELOPER = [
  'Оргструктура',
  'Карта бизнес-процессов',
  'Функциональная матрица',
  'ИТ-системы',
  'Юридические должности',
  'Матрица рисков v3',
  'Драйверы и параметры портфеля',
  'Запрос на расчёт',
]
const MC = [
  'Оргструктура',
  'Карта бизнес-процессов',
  'ИТ-системы',
  'Юридические должности',
  'Матрица рисков v3',
]

const step = (id: ReadinessStep['id'], patch: Partial<ReadinessStep> = {}): ReadinessStep => ({
  id,
  required: ['org', 'processes', 'settings', 'request'].includes(id),
  done: false,
  count: 0,
  updated_at: null,
  missing: [],
  ...patch,
})
const done = (id: ReadinessStep['id']) =>
  step(id, { done: true, count: 5, updated_at: '2026-12-20T09:00:00Z' })

const DEVELOPER_STEPS = [
  done('org'),
  done('processes'),
  step('fm'),
  step('it_systems'),
  step('legal'),
  step('risks'),
  step('settings', { count: 7, updated_at: '2026-12-20T09:00:00Z', missing: ['G02', 'G03'] }),
  step('request'),
]
const MC_STEPS = ['org', 'processes', 'it_systems', 'legal', 'risks'].map((id) =>
  step(id as ReadinessStep['id']),
)

/** /auth/me и /home/readiness; остальные запросы — 404. `null` — состояние не загрузилось. */
function api(
  steps: ReadinessStep[] | null,
  role: TestRole = 'admin',
  contours: TestContour[] = CONTOURS,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return json(testUser(role, contours))
    if (url.endsWith('/home/readiness'))
      return steps ? json({ contour: 'developer', steps }) : problem(500, 'Сервис недоступен')
    return problem(404, 'Не найдено')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const list = () => screen.findByRole('list', { name: 'Порядок заполнения' })
const stepItem = async (title: string) =>
  within(await list())
    .getByRole('heading', { name: title })
    .closest('li') as HTMLElement
const more = (title: string) =>
  screen.findByRole('button', { name: `Подробнее о модуле «${title}»` })

const DRIVERS_NOTE = 'Проверьте и базовые значения драйверов'

const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  Element.prototype.scrollIntoView = scrollIntoView
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

/** Меню контура и роли без «Главной» и самой страницы — по тем же правилам, что у Sidebar. */
const menuOf = (contour: TestContour, role: TestRole) =>
  navItems(contour === 'developer', true, role !== 'viewer', role === 'admin').filter(
    (item) => item.to !== '' && item.to !== '/guide',
  )
const byTo = (a: { to: string }, b: { to: string }) => a.to.localeCompare(b.to)

describe('описание разделов', () => {
  it.each(CONTOURS.flatMap((contour) => ROLES.map((role) => [contour, role] as const)))(
    'every menu item is described: %s, %s',
    (contour, role) => {
      const menu = menuOf(contour, role)
      const sections = visibleModules(contour, role === 'admin', menu).flatMap((m) => m.sections)
      expect(sections.map(({ to, label }) => ({ to, label })).sort(byTo)).toEqual(
        [...menu].sort(byTo),
      )
      for (const section of sections) expect(section.text.trim()).not.toBe('')
    },
  )

  it('в описаниях нет разделов, которых нет в меню ни у кого', () => {
    const known = new Set(
      CONTOURS.flatMap((contour) => menuOf(contour, 'admin')).map((item) => item.to),
    )
    for (const module of MODULES)
      for (const { to } of [module, ...module.sections]) expect([...known]).toContain(to)
    for (const { to } of Object.values(STEPS)) expect([...known]).toContain(to)
  })

  it.each(CONTOURS)(
    '%s: каждый адрес — существующий раздел',
    async (contour) => {
      for (const { to, label } of menuOf(contour, 'admin')) {
        api(DEVELOPER_STEPS)
        const view = renderApp(`/${contour}${to}`)
        const nav = await screen.findByRole('navigation', { name: 'Основное меню' })
        // неизвестный маршрут увёл бы на главную, и активной стала бы «Главная»
        await waitFor(() =>
          expect(within(nav).getByRole('link', { name: label })).toHaveAttribute(
            'aria-current',
            'page',
          ),
        )
        view.unmount()
      }
    },
    30_000,
  )
})

describe('шаги заполнения', () => {
  it('обязательность шагов в текстах — как у сервера', () => {
    const server = Object.fromEntries(DEVELOPER_STEPS.map((s) => [s.id, s.required]))
    expect(Object.fromEntries(Object.entries(STEPS).map(([id, s]) => [id, s.required]))).toEqual(
      server,
    )
  })

  it('Застройщик: порядок, состояние и следующий обязательный шаг', async () => {
    api(DEVELOPER_STEPS)
    renderApp('/developer/guide')
    await screen.findByText('Заполнено 2 из 4 обязательных шагов.')
    const titles = within(await list())
      .getAllByRole('heading')
      .map((h) => h.textContent)
    expect(titles).toEqual(DEVELOPER)
    expect(await stepItem('Оргструктура')).toHaveTextContent('Загружено 20.12.2026')
    expect(await stepItem('Функциональная матрица')).toHaveTextContent('Не загружено')

    const settings = await stepItem('Драйверы и параметры портфеля')
    expect(settings).toHaveTextContent('Не заданы параметры: G02, G03')
    expect(settings).toHaveTextContent(DRIVERS_NOTE)
    expect(settings).toHaveTextContent('незаданный параметр считается нулём')
    expect(settings).not.toHaveTextContent('Загружено')
    expect(settings).toHaveAttribute('aria-current', 'step')
    expect(settings).toHaveTextContent('Следующий шаг')
    expect((await list()).querySelectorAll('[aria-current]')).toHaveLength(1)
    expect(await stepItem('Запрос на расчёт')).toHaveTextContent('Расчёта ещё нет')
  })

  it('заполненный контур: «Параметры G01–G09 заданы», «Расчёт выполнен», следующего шага нет', async () => {
    api(DEVELOPER_STEPS.map((s) => done(s.id)))
    renderApp('/developer/guide')
    await screen.findByText('Обязательные шаги выполнены: 4 из 4.')
    const settings = await stepItem('Драйверы и параметры портфеля')
    expect(settings).toHaveTextContent('Параметры G01–G09 заданы')
    // метка — только о параметрах: базовые значения драйверов состояние не проверяет
    expect(settings).toHaveTextContent(DRIVERS_NOTE)
    expect(settings).not.toHaveTextContent('считается нулём')
    expect(await stepItem('Запрос на расчёт')).toHaveTextContent('Расчёт выполнен 20.12.2026')
    // дата загрузки — только у оргструктуры и матрицы, у остальных это может быть дата правки
    for (const title of ['Оргструктура', 'Функциональная матрица'])
      expect(await stepItem(title)).toHaveTextContent('Загружено 20.12.2026')
    for (const title of [
      'Карта бизнес-процессов',
      'ИТ-системы',
      'Юридические должности',
      'Матрица рисков v3',
    ])
      expect(await stepItem(title)).toHaveTextContent('Обновлено 20.12.2026')
    expect((await list()).querySelector('[aria-current]')).toBeNull()
  })

  it('УК: пять шагов без расчёта, обязательных — два', async () => {
    api(MC_STEPS)
    renderApp('/mc/guide')
    await screen.findByText('Заполнено 0 из 2 обязательных шагов.')
    const titles = within(await list())
      .getAllByRole('heading')
      .map((h) => h.textContent)
    expect(titles).toEqual(MC)
    expect(await stepItem('Оргструктура')).toHaveAttribute('aria-current', 'step')
  })

  it('кнопки шага: шаблон и пример с описанием, «Перейти»; предупреждение одно', async () => {
    api(DEVELOPER_STEPS)
    renderApp('/developer/guide')
    const org = await stepItem('Оргструктура')
    for (const name of ['Скачать шаблон', 'Скачать пример'])
      expect(within(org).getByRole('button', { name })).toHaveAccessibleDescription('Оргструктура')
    expect(
      within(org).getByRole('link', { name: 'Перейти к шагу «Оргструктура»' }),
    ).toHaveAttribute('href', '/developer/imports')
    const notes = screen.getAllByText(/Пример — вымышленная организация/)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toHaveTextContent('только на тестовом или демо-сервере')
    expect(notes[0]).toHaveTextContent('Очистка удаляет данные обоих контуров')
    // до загрузки: тексты методики шаблона — общие; фаз в файле запроса нет
    expect(await stepItem('Матрица рисков v3')).toHaveTextContent(
      'Тексты методики в шаблоне общие: проверьте их до первой загрузки',
    )
    expect(await stepItem('Запрос на расчёт')).toHaveTextContent(
      'Фаз в файле нет: отметьте их в разделе «Фазы объекта»',
    )
    // матрица: заранее сказано, к каким должностям она не привязывается
    expect(await stepItem('Функциональная матрица')).toHaveTextContent(
      'К должностям, добавленным загрузкой оргструктуры, матрица не привязывается',
    )
  })

  it('ошибка состояния: шаги без состояния, сообщение, модули на месте', async () => {
    api(null)
    renderApp('/developer/guide')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Не удалось загрузить состояние заполнения',
    )
    const titles = within(await list())
      .getAllByRole('heading')
      .map((h) => h.textContent)
    expect(titles).toEqual(DEVELOPER)
    expect(await list()).not.toHaveTextContent(/загружено|обновлено|Следующий шаг/i)
    // обязательность известна и без состояния
    expect(within(await list()).getAllByText('Обязательно')).toHaveLength(4)
    expect(within(await list()).getAllByText('Необязательно')).toHaveLength(4)
    expect(await more('Риски')).toBeInTheDocument()

    const fetchMock = api(DEVELOPER_STEPS)
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await screen.findByText('Заполнено 2 из 4 обязательных шагов.')
    expect(fetchMock).toHaveBeenCalled()
  })
})

describe('гость', () => {
  it.each(CONTOURS)('%s: состояние и примеры, без шаблонов и «Нового запроса»', async (contour) => {
    api(contour === 'mc' ? MC_STEPS : DEVELOPER_STEPS, 'viewer')
    renderApp(`/${contour}/guide#calc`)
    const steps = await list()
    await within(steps).findAllByText(/Не загружено/)
    expect(within(steps).getAllByRole('button', { name: 'Скачать пример' })).toHaveLength(
      contour === 'mc' ? 5 : 7,
    )
    // шаблон формы запроса гостю доступен, остальные — только с правом правки
    expect(within(steps).queryAllByRole('button', { name: 'Скачать шаблон' })).toHaveLength(
      contour === 'mc' ? 0 : 1,
    )
    expect(steps.querySelector('[aria-current]')).toBeNull()
    const main = screen.getByRole('main')
    expect(main).not.toHaveTextContent('Новый запрос')
    expect(main).not.toHaveTextContent('Есть книга рисков')
    expect(main).not.toHaveTextContent(DRIVERS_NOTE)
    expect(main).not.toHaveTextContent('Пользователи')
    expect(main).not.toHaveTextContent('Настройки сервиса')
  })
})

describe('карточки модулей', () => {
  it('якорь открывает карточку и прокручивает к ней', async () => {
    api(DEVELOPER_STEPS)
    renderApp('/developer/guide#risks')
    const toggle = await screen.findByRole('button', { name: 'Подробнее о модуле «Риски»' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const card = document.getElementById('risks') as HTMLElement
    expect(within(card).getByRole('link', { name: 'Реестр рисков' })).toHaveAttribute(
      'href',
      '/developer/risks',
    )
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    expect(scrollIntoView.mock.contexts[0]).toBe(card)
    expect(await more('Процессы')).toHaveAttribute('aria-expanded', 'false')
  })

  it('кнопка раскрывает и сворачивает разделы без прокрутки и без хранилищ браузера', async () => {
    api(DEVELOPER_STEPS)
    renderApp('/developer/guide')
    const toggle = await more('Процессы')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const card = document.getElementById('processes') as HTMLElement
    expect(within(card).queryByRole('link', { name: 'Владельцы процессов' })).toBeNull()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByRole('link', { name: 'Владельцы процессов' })).toBeVisible()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('УК: вместо расчёта — честное пояснение, драйверов нет', async () => {
    api(MC_STEPS)
    renderApp('/mc/guide')
    await more('Расчёт численности')
    const card = document.getElementById('calc') as HTMLElement
    expect(card).toHaveTextContent('методика расчёта ещё не подключена')
    expect(card).not.toHaveTextContent('Драйвер')
    await userEvent.click(await more('Администрирование'))
    expect(document.getElementById('admin')).not.toHaveTextContent('матриц')
  })

  it('роли, контуры пользователя и словарь', async () => {
    api(DEVELOPER_STEPS, 'calc_user')
    renderApp('/developer/guide')
    const roles = await screen.findByRole('region', { name: 'Роли' })
    expect(within(roles).getByText('Ваша роль').closest('div')).toHaveTextContent('Пользователь')
    const contours = screen.getByRole('region', { name: 'Контуры' })
    expect(contours).toHaveTextContent('«Застройщик»')
    expect(contours).toHaveTextContent('«Управляющая компания»')
    expect(screen.getByRole('region', { name: 'Словарь' })).toHaveTextContent('Драйвер')
  })
})
