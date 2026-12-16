import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setContour } from '../src/api/contour'
import { SK } from '../src/api/settings'
import { checkImage } from '../src/features/settings/checkImage'
import { developerSummary } from './fixtures/home'
import { ADMIN, json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  setContour(null)
})

const contourOut = (code: string, name: string, short: string, mode = 'default') => ({
  code,
  name,
  short_name: short,
  org_name: null as string | null,
  logo: { mode, version: 0 },
})

const settings = (over: Record<string, unknown> = {}) => ({
  service_name: 'Расчёт численности',
  tagline: 'HR-функция · внутренний инструмент',
  images: { login_logo: 0, login_photo_1: 0, login_photo_2: 0, login_photo_3: 0 },
  contours: [
    contourOut('developer', 'Застройщик', 'Застройщик'),
    contourOut('mc', 'Управляющая компания', 'УК'),
  ],
  ...over,
})

type Handler = (init?: RequestInit) => Response | Promise<Response>

function page(extra: Record<string, Handler> = {}, current = settings()) {
  return mockApi({
    'GET /auth/me': () => json(ADMIN),
    'GET /home/summary': () => json(developerSummary()),
    'GET /branding': () => json({ mode: 'default', version: 0 }),
    'GET /jobs?active=true': () => json([]),
    'GET /notifications': () => json({ items: [], unread: 0 }),
    'GET /admin/settings': () => json(current),
    'GET /public/settings': () => json({ ...current, contours: undefined }),
    ...extra,
  })
}

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body))
const callsTo = (fetchMock: ReturnType<typeof mockApi>, method: string, suffix: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => (init?.method ?? 'GET') === method && String(url).endsWith(suffix),
  )

const png = (name = 'logo.png', type = 'image/png', size = 10) =>
  new File([new Uint8Array(size)], name, { type })

describe('«Настройки сервиса»: тексты', () => {
  it('admin edits texts: уходят обрезанные значения, ошибка 422 — у формы', async () => {
    let fail = true
    const fetchMock = page({
      'PUT /admin/settings': (init) =>
        fail
          ? problem(422, 'Название сервиса не длиннее 80 символов.')
          : json(settings({ ...bodyOf(init) })),
    })
    renderApp('/developer/settings')
    const form = await screen.findByRole('form', { name: 'Сервис' })
    const name = within(form).getByLabelText('Название сервиса')
    await waitFor(() => expect(name).toHaveValue('Расчёт численности'))
    await userEvent.clear(name)
    await userEvent.type(name, '  Синт-Сервис  ')
    const tagline = within(form).getByLabelText('Подпись на странице входа')
    await userEvent.clear(tagline)
    await userEvent.type(tagline, ' Синт-подпись ')
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))

    expect(await within(form).findByText('Название сервиса не длиннее 80 символов.')).toBeVisible()
    expect(bodyOf(callsTo(fetchMock, 'PUT', '/admin/settings')[0][1])).toEqual({
      service_name: 'Синт-Сервис',
      tagline: 'Синт-подпись',
    })

    fail = false
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Настройки сохранены')).toBeVisible()
  })

  it('пустое название сервиса — ошибка в форме, запроса нет', async () => {
    const fetchMock = page()
    renderApp('/developer/settings')
    const form = await screen.findByRole('form', { name: 'Сервис' })
    const name = within(form).getByLabelText('Название сервиса')
    await waitFor(() => expect(name).toHaveValue('Расчёт численности'))
    await userEvent.clear(name)
    await userEvent.click(within(form).getByRole('button', { name: 'Сохранить' }))
    expect(await within(form).findByText('Введите название сервиса')).toBeVisible()
    expect(callsTo(fetchMock, 'PUT', '/admin/settings')).toHaveLength(0)
  })
})

describe('«Настройки сервиса»: организации', () => {
  it('contour card saves org name: пустая «Организация» уходит как null', async () => {
    const fetchMock = page({
      'PUT /admin/settings/contours/developer': () => json(settings()),
    })
    renderApp('/developer/settings')
    const card = await screen.findByTestId('settings-contour-developer')
    const org = within(card).getByLabelText('Организация')
    await userEvent.type(org, '   ')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(callsTo(fetchMock, 'PUT', '/admin/settings/contours/developer')).toHaveLength(1),
    )
    expect(bodyOf(callsTo(fetchMock, 'PUT', '/admin/settings/contours/developer')[0][1])).toEqual({
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
    })

    await userEvent.type(org, ' ООО Синт-Пример ')
    await userEvent.click(within(card).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(callsTo(fetchMock, 'PUT', '/admin/settings/contours/developer')).toHaveLength(2),
    )
    expect(
      bodyOf(callsTo(fetchMock, 'PUT', '/admin/settings/contours/developer')[1][1]).org_name,
    ).toBe('ООО Синт-Пример')
  })

  it('contour logo modes: «Скрыт» → PUT logo-mode {mode: hidden}', async () => {
    const fetchMock = page({
      'PUT /admin/settings/contours/mc/logo-mode': () => json(settings()),
    })
    renderApp('/developer/settings')
    const card = await screen.findByTestId('settings-contour-mc')
    await userEvent.click(within(card).getByRole('radio', { name: 'Скрыт' }))
    await waitFor(() => expect(callsTo(fetchMock, 'PUT', '/contours/mc/logo-mode')).toHaveLength(1))
    expect(bodyOf(callsTo(fetchMock, 'PUT', '/contours/mc/logo-mode')[0][1])).toEqual({
      mode: 'hidden',
    })
  })

  it('«Своё изображение»: PNG уходит на POST …/contours/mc/logo, ошибка сервера — у зоны', async () => {
    const detail = 'Изображение больше 4000×4000 px.'
    const sent: string[] = []
    class FakeXhr {
      upload = { onprogress: null }
      status = 422
      responseText = JSON.stringify({ status: 422, detail })
      withCredentials = false
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open(method: string, url: string) {
        sent.push(`${method} ${url}`)
      }
      setRequestHeader() {}
      send() {
        this.onload?.()
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    page()
    renderApp('/developer/settings')
    const card = await screen.findByTestId('settings-contour-mc')
    await userEvent.click(within(card).getByRole('radio', { name: 'Своё изображение' }))
    fireEvent.change(within(card).getByLabelText('Файл: Своё изображение'), {
      target: { files: [png()] },
    })
    expect(await within(card).findByText(detail)).toBeVisible()
    expect(sent).toEqual(['POST /api/v1/admin/settings/contours/mc/logo'])
  })

  it('«Своё изображение»: файл больше 1 МБ — ошибка, загрузки нет', async () => {
    const fetchMock = page()
    renderApp('/developer/settings')
    const card = await screen.findByTestId('settings-contour-mc')
    await userEvent.click(within(card).getByRole('radio', { name: 'Своё изображение' }))
    const input = within(card).getByLabelText('Файл: Своё изображение')
    fireEvent.change(input, { target: { files: [png('big.png', 'image/png', 1024 * 1024 + 1)] } })
    expect(await within(card).findByText('Файл больше 1 МБ.')).toBeVisible()
    expect(callsTo(fetchMock, 'POST', '/logo')).toHaveLength(0)
  })
})

describe('«Настройки сервиса»: страница входа', () => {
  it('image slot upload and delete: POST и DELETE, кэш public и admin инвалидируется', async () => {
    let current = settings()
    const sent: string[] = []
    class FakeXhr {
      upload: { onprogress: ((event: unknown) => void) | null } = { onprogress: null }
      status = 200
      responseText = ''
      withCredentials = false
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open(method: string, url: string) {
        sent.push(`${method} ${url}`)
      }
      setRequestHeader() {}
      send() {
        current = settings({
          images: {
            login_logo: 0,
            login_photo_1: 1700000000000,
            login_photo_2: 0,
            login_photo_3: 0,
          },
        })
        this.responseText = JSON.stringify(current)
        this.onload?.()
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    const fetchMock = page({
      'GET /admin/settings': () => json(current),
      'DELETE /admin/settings/images/login_photo_1': () => {
        current = settings()
        return json(current)
      },
    })
    const { queryClient } = renderApp('/developer/settings')
    queryClient.setQueryData(SK.public, { service_name: 'x', tagline: '', images: {} })
    const section = await screen.findByTestId('settings-login')
    const slot = within(section).getByRole('group', { name: 'Фото 1' })
    expect(within(slot).queryByRole('img')).toBeNull()
    fireEvent.change(within(slot).getByLabelText('Файл: Фото 1'), {
      target: { files: [png('photo.png')] },
    })
    await waitFor(() => expect(sent).toEqual(['POST /api/v1/admin/settings/images/login_photo_1']))
    expect(await within(slot).findByRole('img')).toHaveAttribute(
      'src',
      '/api/v1/public/images/login_photo_1?v=1700000000000',
    )
    expect(queryClient.getQueryState(SK.public)?.isInvalidated).toBe(true)

    await userEvent.click(within(slot).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(within(slot).queryByRole('img')).toBeNull())
    expect(callsTo(fetchMock, 'DELETE', '/images/login_photo_1')).toHaveLength(1)
  })

  it('фото больше 10 МБ и неподходящий тип — ошибка у слота, загрузки нет', async () => {
    page()
    renderApp('/developer/settings')
    const slot = within(await screen.findByTestId('settings-login')).getByRole('group', {
      name: 'Фото 2',
    })
    fireEvent.change(within(slot).getByLabelText('Файл: Фото 2'), {
      target: { files: [png('x.gif', 'image/gif')] },
    })
    expect(await within(slot).findByText('Допустимы только PNG и JPEG.')).toBeVisible()
    fireEvent.change(within(slot).getByLabelText('Файл: Фото 2'), {
      target: { files: [png('big.png', 'image/png', 10 * 1024 * 1024 + 1)] },
    })
    expect(await within(slot).findByText('Файл больше 10 МБ.')).toBeVisible()
  })
})

describe('«Настройки сервиса»: проверка файла и ошибки', () => {
  it('«Удалить» убирает прежнюю ошибку загрузки', async () => {
    class FailXhr {
      upload: { onprogress: ((event: unknown) => void) | null } = { onprogress: null }
      status = 422
      responseText = JSON.stringify({ status: 422, detail: 'Синт-ошибка загрузки' })
      withCredentials = false
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open() {}
      setRequestHeader() {}
      send() {
        this.onload?.()
      }
    }
    vi.stubGlobal('XMLHttpRequest', FailXhr)
    const current = settings({
      images: { login_logo: 0, login_photo_1: 1700000000000, login_photo_2: 0, login_photo_3: 0 },
    })
    page({
      'GET /admin/settings': () => json(current),
      'DELETE /admin/settings/images/login_photo_1': () => json(settings()),
    })
    renderApp('/developer/settings')
    const slot = within(await screen.findByTestId('settings-login')).getByRole('group', {
      name: 'Фото 1',
    })
    fireEvent.change(within(slot).getByLabelText('Файл: Фото 1'), {
      target: { files: [png('photo.png')] },
    })
    expect(await within(slot).findByText('Синт-ошибка загрузки')).toBeVisible()
    await userEvent.click(within(slot).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(within(slot).queryByText('Синт-ошибка загрузки')).toBeNull())
  })

  it('«Удалить» убирает прежнюю ошибку проверки файла', async () => {
    page(
      { 'DELETE /admin/settings/images/login_photo_1': () => json(settings()) },
      settings({
        images: { login_logo: 0, login_photo_1: 1700000000000, login_photo_2: 0, login_photo_3: 0 },
      }),
    )
    renderApp('/developer/settings')
    const slot = within(await screen.findByTestId('settings-login')).getByRole('group', {
      name: 'Фото 1',
    })
    fireEvent.change(within(slot).getByLabelText('Файл: Фото 1'), {
      target: { files: [png('x.gif', 'image/gif')] },
    })
    expect(await within(slot).findByText('Допустимы только PNG и JPEG.')).toBeVisible()
    await userEvent.click(within(slot).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(within(slot).queryByText('Допустимы только PNG и JPEG.')).toBeNull())
  })

  it('checkImage: пустой тип — по расширению файла', () => {
    expect(checkImage(png('Фото.JPG', ''), 10)).toBeNull()
    expect(checkImage(png('logo.png', ''), 1)).toBeNull()
    expect(checkImage(png('a.jpeg', ''), 10)).toBeNull()
    expect(checkImage(png('a.gif', ''), 10)).toBe('Допустимы только PNG и JPEG.')
    expect(checkImage(png('noext', ''), 10)).toBe('Допустимы только PNG и JPEG.')
    expect(checkImage(png('a.jpg', 'image/gif'), 10)).toBe('Допустимы только PNG и JPEG.')
  })
})

describe('доступ', () => {
  it('пользователь без прав администратора сервиса — переход на главную', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('calc_user')),
      'GET /home/summary': () => json(developerSummary()),
      'GET /jobs?active=true': () => json([]),
      'GET /notifications': () => json({ items: [], unread: 0 }),
      'GET /branding': () => json({ mode: 'default', version: 0 }),
    })
    renderApp('/developer/settings')
    expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
    expect(screen.queryByTestId('settings-service')).toBeNull()
  })
})
