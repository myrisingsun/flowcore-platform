import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { json, problem, renderApp, testUser } from './helpers'

const ADMIN_BOTH = testUser('admin', ['developer', 'mc'])

/** /auth/me — пользователь; остальные запросы разделов не нужны тестам меню (404). */
function api(user: ReturnType<typeof testUser> = ADMIN_BOTH) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/auth/me') ? json(user) : problem(404, 'Не найдено'),
    ),
  )
}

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

const menu = () => screen.findByRole('navigation', { name: 'Основное меню' })
const toggle = (nav: HTMLElement, name: string) => within(nav).getByRole('button', { name })

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.style.overflow = ''
})

describe('меню: разделы и подгруппы', () => {
  it('Главная — первый пункт, ведёт на индекс контура; заголовок шапки «Главная»', async () => {
    api()
    renderApp('/developer')
    const nav = await menu()
    const links = within(nav).getAllByRole('link')
    expect(links[0]).toHaveAccessibleName('Главная')
    expect(links[0]).toHaveAttribute('href', '/developer')
    expect(links[0]).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('heading', { name: 'Главная', level: 1 })).toBeInTheDocument()
  })

  it('«Начало работы» — второй пункт, у всех ролей и контуров', async () => {
    for (const [role, contour] of [
      ['admin', 'developer'],
      ['viewer', 'mc'],
    ] as const) {
      api(testUser(role, ['developer', 'mc']))
      const { unmount } = renderApp(`/${contour}/guide`)
      const link = within(await menu()).getAllByRole('link')[1]
      expect(link).toHaveAccessibleName('Начало работы')
      expect(link).toHaveAttribute('href', `/${contour}/guide`)
      expect(link).toHaveAttribute('aria-current', 'page')
      expect(
        await screen.findByRole('heading', { name: 'Начало работы', level: 1 }),
      ).toBeInTheDocument()
      unmount()
    }
  })

  it('раздел сворачивается и разворачивается кликом, aria-expanded и aria-controls', async () => {
    api()
    renderApp('/developer')
    const nav = await menu()
    const org = toggle(nav, 'Организация')
    expect(org).toHaveAttribute('aria-expanded', 'true')
    const panel = document.getElementById(org.getAttribute('aria-controls') ?? '')
    expect(panel).toContainElement(within(nav).getByRole('link', { name: 'Органиграмма' }))

    await userEvent.click(org)
    expect(org).toHaveAttribute('aria-expanded', 'false')
    expect(panel).toHaveAttribute('data-collapsed', 'true')
    expect(within(nav).queryByRole('link', { name: 'Органиграмма' })).not.toBeInTheDocument()

    await userEvent.click(org)
    expect(org).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Органиграмма' })).toBeVisible()
  })

  it('клавиатура: Enter и пробел на заголовке раздела', async () => {
    api()
    renderApp('/developer')
    const nav = await menu()
    const processes = toggle(nav, 'Процессы')
    act(() => processes.focus())
    await userEvent.keyboard('{Enter}')
    expect(processes).toHaveAttribute('aria-expanded', 'false')
    await userEvent.keyboard(' ')
    expect(processes).toHaveAttribute('aria-expanded', 'true')
  })

  it('подгруппы «Рисков» сворачиваются отдельно от раздела', async () => {
    api()
    renderApp('/mc')
    const nav = await menu()
    const setup = toggle(nav, 'Настройка')
    await userEvent.click(setup)
    expect(setup).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav).queryByRole('link', { name: 'Методология' })).not.toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Реестр рисков' })).toBeVisible()
    expect(toggle(nav, 'Риски')).toHaveAttribute('aria-expanded', 'true')
  })

  it('свёрнутость запоминается по контуру', async () => {
    api()
    const first = renderApp('/developer')
    await userEvent.click(toggle(await menu(), 'Организация'))
    first.unmount()

    renderApp('/developer')
    expect(toggle(await menu(), 'Организация')).toHaveAttribute('aria-expanded', 'false')
    expect(JSON.parse(localStorage.getItem('headcount.nav.collapsed.developer') ?? '[]')).toEqual([
      'org',
    ])
    // В другом контуре — своё состояние.
    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    expect(toggle(await menu(), 'Организация')).toHaveAttribute('aria-expanded', 'true')
  })

  it('раздел и подгруппа текущей страницы раскрываются автоматически', async () => {
    localStorage.setItem(
      'headcount.nav.collapsed.mc',
      JSON.stringify(['risk', 'risk-setup', 'org']),
    )
    api()
    renderApp('/mc/methodology')
    const nav = await menu()
    expect(toggle(nav, 'Риски')).toHaveAttribute('aria-expanded', 'true')
    expect(toggle(nav, 'Настройка')).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Методология' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(toggle(nav, 'Организация')).toHaveAttribute('aria-expanded', 'false')
  })

  it('переход в свёрнутый раздел раскрывает его', async () => {
    api()
    renderApp('/developer')
    const nav = await menu()
    await userEvent.click(toggle(nav, 'Администрирование'))
    expect(toggle(nav, 'Администрирование')).toHaveAttribute('aria-expanded', 'false')
    // В иконочном режиме видны все пункты: переходим в «Журнал изменений» и разворачиваем меню.
    await userEvent.click(within(nav).getByRole('button', { name: 'Свернуть меню' }))
    await userEvent.click(within(nav).getByRole('link', { name: 'Журнал изменений' }))
    await userEvent.click(within(nav).getByRole('button', { name: 'Развернуть меню' }))
    expect(toggle(nav, 'Администрирование')).toHaveAttribute('aria-expanded', 'true')
    expect(within(nav).getByRole('link', { name: 'Журнал изменений' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })
})

describe('меню: фильтр по контуру и роли', () => {
  it('Застройщик — «Риски» с подгруппами и пункт матрицы, как в УК (ADR-39)', async () => {
    api()
    renderApp('/developer')
    const nav = await menu()
    for (const name of ['Риски', 'Работа', 'Анализ', 'Настройка'])
      expect(toggle(nav, name)).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Реестр рисков' })).toHaveAttribute(
      'href',
      '/developer/risks',
    )
    expect(within(nav).getByRole('link', { name: 'Справочники' })).toHaveAttribute(
      'href',
      '/developer/risk-references',
    )
    expect(within(nav).getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
      'href',
      '/developer/imports#risk-matrix',
    )
    for (const name of ['Запросы', 'Новый запрос', 'Сравнение', 'Драйверы', 'ИТ-системы'])
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
  })

  it('УК (admin) — без пунктов расчёта, «Риски» с подгруппами', async () => {
    api()
    renderApp('/mc')
    const nav = await menu()
    for (const name of ['Новый запрос', 'Сравнение', 'Драйверы'])
      expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Запросы' })).toHaveAttribute(
      'href',
      '/mc/requests',
    )
    for (const name of ['Риски', 'Работа', 'Анализ', 'Настройка'])
      expect(toggle(nav, name)).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Матрица рисков v3' })).toHaveAttribute(
      'href',
      '/mc/imports#risk-matrix',
    )
  })

  it('гость (УК) — «Риски» и разделы администрирования для чтения, без «Пользователей» (ADR-22)', async () => {
    api(testUser({ mc: 'viewer' }))
    renderApp('/mc')
    const nav = await menu()
    for (const name of ['Риски', 'Работа', 'Анализ', 'Настройка'])
      expect(toggle(nav, name)).toBeInTheDocument()
    for (const name of [
      'Реестр рисков',
      'Аналитика',
      'Методология',
      'Мои задачи',
      'Уведомления',
      'Юридические должности',
      'Задания',
      'Загрузки',
      'Матрица рисков v3',
    ])
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
    expect(within(nav).queryByRole('link', { name: 'Пользователи' })).not.toBeInTheDocument()
  })

  it('non-admin has no settings item', async () => {
    for (const role of ['calc_user', 'viewer'] as const) {
      api(testUser(role))
      const { unmount } = renderApp('/developer')
      const nav = await menu()
      for (const name of ['Настройки сервиса', 'Оформление', 'Пользователи'])
        expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument()
      unmount()
    }
  })

  it('администратор: «Настройки сервиса» вместо «Оформления»', async () => {
    api(testUser('admin'))
    renderApp('/developer')
    const nav = await menu()
    expect(within(nav).getByRole('link', { name: 'Настройки сервиса' })).toHaveAttribute(
      'href',
      '/developer/settings',
    )
    expect(within(nav).queryByRole('link', { name: 'Оформление' })).not.toBeInTheDocument()
  })

  it('/developer/branding и /developer/settings у гостя ведут на главную контура', async () => {
    for (const path of ['/developer/branding', '/developer/settings']) {
      api(testUser('viewer'))
      const { unmount } = renderApp(path)
      expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
      unmount()
    }
  })

  it('гость (Застройщик) — без «Нового запроса»', async () => {
    api(testUser({ developer: 'viewer' }))
    renderApp('/developer')
    const nav = await menu()
    expect(within(nav).queryByRole('link', { name: 'Новый запрос' })).not.toBeInTheDocument()
    for (const name of ['Запросы', 'Сравнение', 'Драйверы'])
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
  })
})

describe('меню: режимы по ширине экрана', () => {
  it('десктоп: «Свернуть меню» → иконки с подсказкой, выбор запоминается', async () => {
    viewport(1440)
    api()
    const view = renderApp('/developer')
    const nav = await menu()
    await userEvent.click(within(nav).getByRole('button', { name: 'Свернуть меню' }))
    expect(within(nav).queryByRole('button', { name: 'Организация' })).not.toBeInTheDocument()
    expect(within(nav).getByRole('group', { name: 'Организация' })).toBeInTheDocument()
    const orgchart = within(nav).getByRole('link', { name: 'Органиграмма' })
    await userEvent.hover(orgchart)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Органиграмма')
    await userEvent.unhover(orgchart)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(localStorage.getItem('headcount.nav.compact')).toBe('1')
    view.unmount()

    renderApp('/developer')
    const again = await menu()
    expect(within(again).getByRole('button', { name: 'Развернуть меню' })).toBeInTheDocument()
    await userEvent.click(within(again).getByRole('button', { name: 'Развернуть меню' }))
    expect(toggle(again, 'Организация')).toBeInTheDocument()
  })

  it('планшет: иконки по умолчанию, подсказка по фокусу, «Развернуть меню» — поверх контента', async () => {
    viewport(800)
    api()
    renderApp('/developer')
    const nav = await menu()
    expect(within(nav).queryByRole('button', { name: 'Организация' })).not.toBeInTheDocument()
    act(() => within(nav).getByRole('link', { name: 'Журнал изменений' }).focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Журнал изменений')

    await userEvent.click(within(nav).getByRole('button', { name: 'Развернуть меню' }))
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    expect(within(drawer).getByRole('button', { name: 'Организация' })).toBeInTheDocument()
    expect(localStorage.getItem('headcount.nav.compact')).toBeNull()
  })

  it('телефон: меню скрыто, бургер открывает выдвижную панель; Esc закрывает', async () => {
    viewport(375)
    api()
    renderApp('/developer')
    const burger = await screen.findByRole('button', { name: 'Открыть меню' })
    expect(screen.queryByRole('navigation', { name: 'Основное меню' })).not.toBeInTheDocument()
    expect(burger).toHaveAttribute('aria-expanded', 'false')

    await userEvent.click(burger)
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    expect(burger).toHaveAttribute('aria-expanded', 'true')
    expect(burger).toHaveAttribute('aria-controls', drawer.id)
    expect(within(drawer).getByRole('button', { name: 'Закрыть меню' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')

    // Фокус не выходит из панели: Shift+Tab с первого элемента — на последний.
    await userEvent.tab({ shift: true })
    expect(drawer).toContainElement(document.activeElement as HTMLElement)

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Меню' })).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    expect(burger).toHaveFocus()
  })

  it('телефон: переход по пункту и клик по фону закрывают панель', async () => {
    viewport(375)
    api()
    renderApp('/developer')
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть меню' }))
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    await userEvent.click(within(drawer).getByRole('link', { name: 'Журнал изменений' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Меню' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('heading', { name: 'Журнал изменений', level: 1 })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Открыть меню' }))
    const scrim = screen.getByRole('dialog', { name: 'Меню' }).previousElementSibling
    await userEvent.click(scrim as HTMLElement)
    expect(screen.queryByRole('dialog', { name: 'Меню' })).not.toBeInTheDocument()
  })

  it('телефон: пользователь, роль и переключатель контура — в меню под аватаром', async () => {
    viewport(375)
    api()
    renderApp('/developer')
    const profile = await screen.findByRole('button', { name: 'Профиль и контур' })
    expect(screen.queryByText('Синт-Пользователь Один')).not.toBeInTheDocument()
    await userEvent.click(profile)
    expect(screen.getByText('Синт-Пользователь Один')).toBeInTheDocument()
    expect(screen.getByText('Администратор')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'УК' }))
    expect(await screen.findByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/mc')
    expect(screen.queryByText('Синт-Пользователь Один')).not.toBeInTheDocument()
  })
})

describe('меню: активный пункт с якорем', () => {
  it.each([
    ['/mc/imports#risk-matrix', 'Матрица рисков v3', 'Загрузки'],
    ['/mc/imports', 'Загрузки', 'Матрица рисков v3'],
  ])('%s — активен только «%s»', async (path, activeName, otherName) => {
    Element.prototype.scrollIntoView = vi.fn()
    api()
    renderApp(path)
    const nav = await menu()
    const active = within(nav).getByRole('link', { name: activeName })
    const other = within(nav).getByRole('link', { name: otherName })
    expect(active).toHaveAttribute('aria-current', 'page')
    expect(active.className).toMatch(/active/)
    expect(other).not.toHaveAttribute('aria-current')
    expect(other.className).not.toMatch(/active/)
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
  })
})

describe('каркас: подсказка, выдвижная панель, меню пользователя', () => {
  it('подсказка иконочного меню следует за пунктом при прокрутке меню', async () => {
    viewport(800)
    api()
    renderApp('/developer')
    const nav = await menu()
    const link = within(nav).getByRole('link', { name: 'Органиграмма' })
    const rect = (top: number) => ({
      top,
      bottom: top + 44,
      left: 8,
      right: 56,
      width: 48,
      height: 44,
      x: 8,
      y: top,
      toJSON: () => ({}),
    })
    link.getBoundingClientRect = () => rect(200)
    await userEvent.hover(link)
    expect(screen.getByRole('tooltip')).toHaveStyle({ top: '222px', left: '56px' })
    link.getBoundingClientRect = () => rect(150)
    fireEvent.scroll(nav)
    expect(screen.getByRole('tooltip')).toHaveStyle({ top: '172px' })
  })

  it('шапка выдвижной панели — сервис и контур', async () => {
    viewport(375)
    api()
    renderApp('/mc')
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть меню' }))
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    expect(within(drawer).getByAltText('Логотип')).toBeInTheDocument()
    expect(
      within(drawer).getByText('Расчёт численности · Управляющая компания'),
    ).toBeInTheDocument()
  })

  it('телефон: контур в шапке доступен, фокус в панель пользователя, клик вне — закрывает', async () => {
    viewport(375)
    api()
    renderApp('/mc')
    expect(await screen.findByTestId('contour-name')).toHaveTextContent('Управляющая компания')
    await userEvent.click(screen.getByRole('button', { name: 'Профиль и контур' }))
    const panel = screen.getByRole('group', { name: 'Профиль и контур' })
    expect(panel).toHaveFocus()
    expect(screen.getAllByTestId('contour-name')).toHaveLength(1)
    await userEvent.click(screen.getByRole('heading', { name: 'Главная', level: 1 }))
    expect(screen.queryByRole('group', { name: 'Профиль и контур' })).not.toBeInTheDocument()
  })
})
