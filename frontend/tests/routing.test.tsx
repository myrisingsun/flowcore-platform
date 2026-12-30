import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN, json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

describe('защищённые маршруты', () => {
  it.each(['/developer/drivers', '/developer/process-model?process=2.8'])(
    'без сессии перенаправляют на /login: %s',
    async (path) => {
      const fetchMock = mockApi({ 'GET /auth/me': () => problem(401, 'Требуется вход') })
      renderApp(path)

      expect(await screen.findByRole('button', { name: 'Войти' })).toBeInTheDocument()
      expect(screen.queryByRole('navigation', { name: 'Основное меню' })).not.toBeInTheDocument()
      // данные раздела (дерево процессов, связи, карточка) без сессии не запрашиваются
      const calls = fetchMock.mock.calls.map(([url]) => String(url))
      expect(calls).toContain('/api/v1/auth/me')
      expect(calls.filter((url) => url.includes('process'))).toEqual([])
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    },
  )

  it('с сессией открывают раздел', async () => {
    mockApi({ 'GET /auth/me': () => json(ADMIN) })
    renderApp('/developer/drivers')

    expect(await screen.findByRole('heading', { name: 'Драйверы', level: 2 })).toBeInTheDocument()
  })
})

describe('раздел «Процессная модель»', () => {
  it.each(['developer', 'mc'] as const)(
    '/%s/process-model открывает раздел, пункт меню — после «Карты процессов»',
    async (contour) => {
      mockApi({
        'GET /auth/me': () => json(testUser('viewer', [contour])),
        'GET /processes/tree': () => json([]),
        'GET /process-model': () => json({ flows: [] }),
      })
      renderApp(`/${contour}/process-model`)

      expect(
        await screen.findByRole('heading', { name: 'Процессная модель', level: 2 }),
      ).toBeInTheDocument()
      // заголовок верхней панели — название раздела, а не название сервиса
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Процессная модель')
      const menu = screen.getByRole('navigation', { name: 'Основное меню' })
      const links = within(menu)
        .getAllByRole('link')
        .map((a) => a.textContent)
      expect(links.indexOf('Владельцы процессов')).toBe(links.indexOf('Карта процессов') + 1)
      expect(links.indexOf('Процессная модель')).toBe(links.indexOf('Владельцы процессов') + 1)
      expect(links.indexOf('Матрица RACI')).toBe(links.indexOf('Процессная модель') + 1)
      expect(within(menu).getByRole('link', { name: 'Процессная модель' })).toHaveAttribute(
        'href',
        `/${contour}/process-model`,
      )
      expect(within(menu).getByRole('link', { name: 'Процессная модель' })).toHaveAttribute(
        'aria-current',
        'page',
      )
    },
  )
})

describe('каркас приложения', () => {
  it('рендерит все пункты левого меню', async () => {
    mockApi({ 'GET /auth/me': () => json(ADMIN) })
    renderApp('/developer/requests')

    const menu = await screen.findByRole('navigation', { name: 'Основное меню' })
    const labels = [
      'Запросы',
      'Новый запрос',
      'Функциональная структура',
      'Органиграмма',
      'Драйверы',
      'Загрузки',
      'Журнал изменений',
      'Карта процессов',
      'Процессная модель',
    ]
    for (const label of labels) {
      expect(within(menu).getByRole('link', { name: label })).toBeInTheDocument()
    }
    expect(within(menu).getByRole('link', { name: 'Запросы' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('показывает пользователя в верхней панели, выход возвращает на /login', async () => {
    const fetchMock = mockApi({
      'GET /auth/me': () => json(ADMIN),
      'POST /auth/logout': () => new Response(null, { status: 204 }),
    })
    const { queryClient } = renderApp('/developer/requests')

    expect(await screen.findByText('Синт-Пользователь Один')).toBeInTheDocument()
    // данные сессии (в том числе ФИО) после выхода не остаются в кэше вкладки
    queryClient.setQueryData(['developer', 'orgchart', 'people', 'Синт'], [{ fio: 'Синт-Тест' }])
    expect(screen.getByText('Администратор')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Выйти' }))

    expect(await screen.findByRole('button', { name: 'Войти' })).toBeInTheDocument()
    expect(queryClient.getQueryData(['developer', 'orgchart', 'people', 'Синт'])).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    )
  })
})
