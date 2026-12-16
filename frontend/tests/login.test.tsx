import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { developerSummary } from './fixtures/home'
import { ADMIN, json, mockApi, problem, renderApp } from './helpers'

afterEach(() => vi.unstubAllGlobals())

describe('экран входа', () => {
  it('успешный вход ведёт в приложение и отправляет JSON с cookie', async () => {
    let signedIn = false
    const fetchMock = mockApi({
      'GET /auth/me': () => (signedIn ? json(ADMIN) : problem(401, 'Требуется вход')),
      'POST /auth/login': () => {
        signedIn = true
        return json(ADMIN)
      },
      'GET /home/summary': () => json(developerSummary()),
    })
    renderApp('/login')

    await userEvent.type(await screen.findByLabelText('Логин'), 'admin')
    await userEvent.type(screen.getByLabelText('Пароль'), 'secret')
    await userEvent.click(screen.getByRole('button', { name: 'Войти' }))

    expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeInTheDocument()
    const loginCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(loginCall?.[0]).toBe('/api/v1/auth/login')
    expect(loginCall?.[1]?.credentials).toBe('include')
    expect(JSON.parse(String(loginCall?.[1]?.body))).toEqual({ login: 'admin', password: 'secret' })
  })

  it('показывает detail ошибки сервера, в том числе о блокировке', async () => {
    const detail = 'Слишком много попыток. Вход заблокирован на 15 минут.'
    mockApi({
      'GET /auth/me': () => problem(401, 'Требуется вход'),
      'POST /auth/login': () => problem(423, detail),
    })
    renderApp('/login')

    await userEvent.type(await screen.findByLabelText('Логин'), 'admin')
    await userEvent.type(screen.getByLabelText('Пароль'), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Войти' }))

    expect(await screen.findByText(detail)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Запросы на расчёт' })).not.toBeInTheDocument()
  })

  it('не отправляет пустую форму и подсказывает, что заполнить', async () => {
    const fetchMock = mockApi({
      'GET /auth/me': () => problem(401, 'Требуется вход'),
      'GET /public/settings': () =>
        json({ service_name: 'Расчёт численности', tagline: '', images: {} }),
    })
    renderApp('/login')

    await userEvent.click(await screen.findByRole('button', { name: 'Войти' }))

    expect(await screen.findByText('Введите логин')).toBeInTheDocument()
    expect(screen.getByText('Введите пароль')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })
})

describe('экран входа: настройки сервиса (спринт 47)', () => {
  const NONE = { login_logo: 0, login_photo_1: 0, login_photo_2: 0, login_photo_3: 0 }
  const configured = (images: Record<string, number> = NONE, tagline = 'Синт-подпись') =>
    mockApi({
      'GET /auth/me': () => problem(401, 'Требуется вход'),
      'GET /public/settings': () => json({ service_name: 'Синт-Сервис', tagline, images }),
    })

  it('shows configured texts', async () => {
    configured()
    renderApp('/login')
    expect(await screen.findByRole('heading', { level: 1, name: 'Синт-Сервис' })).toBeVisible()
    expect(screen.getByText('Синт-подпись')).toBeVisible()
    expect(screen.getAllByTestId('login-photo-placeholder')).toHaveLength(3)
    expect(screen.getByRole('img', { name: 'Логотип' })).toHaveAttribute(
      'src',
      expect.stringContaining('logo-placeholder'),
    )
  })

  it('uploaded photo replaces placeholder', async () => {
    configured({ ...NONE, login_photo_2: 1700000000000 })
    const { container } = renderApp('/login')
    await screen.findByRole('heading', { level: 1, name: 'Синт-Сервис' })
    expect(screen.getAllByTestId('login-photo-placeholder')).toHaveLength(2)
    expect(
      container.querySelector('img[src="/api/v1/public/images/login_photo_2?v=1700000000000"]'),
    ).not.toBeNull()
  })

  it('uploaded logo is shown instead of the placeholder', async () => {
    configured({ ...NONE, login_logo: 1700000000001 })
    renderApp('/login')
    expect(await screen.findByRole('img', { name: 'Логотип' })).toHaveAttribute(
      'src',
      '/api/v1/public/images/login_logo?v=1700000000001',
    )
  })

  it('empty tagline hides line', async () => {
    configured(NONE, '')
    renderApp('/login')
    await screen.findByRole('heading', { level: 1, name: 'Синт-Сервис' })
    expect(screen.queryByText('HR-функция · внутренний инструмент')).toBeNull()
    expect(document.querySelector('.label')).toBeNull()
  })

  it('error falls back to defaults', async () => {
    mockApi({
      'GET /auth/me': () => problem(401, 'Требуется вход'),
      'GET /public/settings': () => problem(500, 'сбой'),
    })
    renderApp('/login')
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Расчёт численности' }),
    ).toBeVisible()
    expect(screen.getByText('HR-функция · внутренний инструмент')).toBeVisible()
  })

  it('пока настройки загружаются, тексты не показываются, форма на месте', async () => {
    mockApi({
      'GET /auth/me': () => problem(401, 'Требуется вход'),
      'GET /public/settings': () => new Promise<Response>(() => {}),
    })
    renderApp('/login')
    expect(await screen.findByRole('button', { name: 'Войти' })).toBeVisible()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByRole('img', { name: 'Логотип' })).toBeNull()
  })

  it('document.title равен названию сервиса', async () => {
    configured()
    renderApp('/login')
    await waitFor(() => expect(document.title).toBe('Синт-Сервис'))
  })

  it('своё изображение не загрузилось — вместо него заглушка, настройка перечитана', async () => {
    const fetchMock = configured({ ...NONE, login_logo: 5 })
    renderApp('/login')
    const img = await screen.findByRole('img', { name: 'Логотип' })
    fireEvent.error(img)
    expect(screen.getByRole('img', { name: 'Логотип' })).toHaveAttribute(
      'src',
      expect.stringContaining('logo-placeholder'),
    )
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/public/settings')),
      ).toHaveLength(2),
    )
  })
})
