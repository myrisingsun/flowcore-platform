import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setContour } from '../src/api/contour'
import { TopBar } from '../src/components'
import { SidebarDrawer } from '../src/components/Sidebar'
import { resolveLogoSrc, useBranding } from '../src/features/branding/useBranding'
import { drawLogo } from '../src/features/orgchart/pdf/pdfKit'
import { developerSummary } from './fixtures/home'
import { ADMIN, contourOf, json, mockApi, renderApp, testUser } from './helpers'

// pdfKit тянет jsPDF и svg2pdf: для drawLogo достаточно заглушек.
vi.mock('jspdf', () => ({ jsPDF: class {} }))
vi.mock('svg2pdf.js', () => ({ svg2pdf: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  setContour(null)
})

const VERSION = 1733300000000
const CUSTOM_SRC = `/api/v1/branding/developer/logo.png?v=${VERSION}`

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe('useBranding', () => {
  it('стандартный: нейтральная заглушка и на светлом, и на тёмном фоне', async () => {
    mockApi({ 'GET /branding': () => json({ mode: 'default', version: 0 }) })
    const { result } = renderHook(() => useBranding('developer'), { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.mode).toBe('default')
    expect(result.current.src).toContain('logo-placeholder')
    expect(result.current.srcOnDark).toContain('logo-placeholder')
  })

  it('скрыт: src и srcOnDark — null', async () => {
    mockApi({ 'GET /branding': () => json({ mode: 'hidden', version: VERSION }) })
    const { result } = renderHook(() => useBranding('developer'), { wrapper })
    await waitFor(() => expect(result.current.mode).toBe('hidden'))
    expect(result.current.src).toBeNull()
    expect(result.current.srcOnDark).toBeNull()
  })

  it('своё изображение: адрес контура с версией — и на светлом, и на тёмном фоне', async () => {
    setContour('mc')
    const fetchMock = mockApi({ 'GET /branding': () => json({ mode: 'custom', version: VERSION }) })
    const { result } = renderHook(() => useBranding('mc'), { wrapper })
    await waitFor(() => expect(result.current.mode).toBe('custom'))
    expect(result.current.src).toBe(`/api/v1/branding/mc/logo.png?v=${VERSION}`)
    expect(result.current.srcOnDark).toBe(result.current.src)
    expect(contourOf(fetchMock.mock.calls[0][1])).toBe('mc')
  })

  it('пока настройка загружается — логотипа нет (стандартный не мелькает)', async () => {
    let answer: (response: Response) => void = () => {}
    mockApi({ 'GET /branding': () => new Promise<Response>((resolve) => (answer = resolve)) })
    const { result } = renderHook(() => useBranding('developer'), { wrapper })
    expect(result.current).toEqual({
      mode: undefined,
      src: null,
      srcOnDark: null,
      isLoading: true,
    })
    answer(json({ mode: 'custom', version: VERSION }))
    await waitFor(() => expect(result.current.src).toBe(CUSTOM_SRC))
  })
})

function renderTopBar(props: {
  logoSrc: string | null
  logoPending?: boolean
  onLogoError?: () => void
}) {
  return render(
    <MemoryRouter>
      <TopBar
        title="Главная"
        serviceLabel="Синт-Сервис"
        contourName="Застройщик"
        userName="Синт Синтов"
        userRole="Администратор"
        onLogout={() => {}}
        homeHref="/developer"
        {...props}
      />
    </MemoryRouter>,
  )
}

describe('TopBar: логотип', () => {
  it('своё изображение — в ссылке на главную, нейтральная подпись «Логотип»', () => {
    renderTopBar({ logoSrc: CUSTOM_SRC })
    const link = screen.getByRole('link', { name: 'На главную' })
    expect(within(link).getByRole('img', { name: 'Логотип' })).toHaveAttribute('src', CUSTOM_SRC)
  })

  it('изображение не загрузилось — скрыто, настройка перечитывается', () => {
    const onLogoError = vi.fn()
    renderTopBar({ logoSrc: CUSTOM_SRC, onLogoError })
    fireEvent.error(screen.getByRole('img', { name: 'Логотип' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('link', { name: 'На главную' })).not.toBeEmptyDOMElement()
    expect(onLogoError).toHaveBeenCalledTimes(1)
  })

  it('скрыт — изображения нет, ссылка на главную с подписью', () => {
    renderTopBar({ logoSrc: null })
    expect(screen.queryByRole('img')).toBeNull()
    const link = screen.getByRole('link', { name: 'На главную' })
    expect(link).toHaveAttribute('href', '/developer')
    expect(link).not.toBeEmptyDOMElement()
  })

  it('пока загружается — ни логотипа, ни значка', () => {
    renderTopBar({ logoSrc: null, logoPending: true })
    const link = screen.getByRole('link', { name: 'На главную' })
    expect(link).toBeEmptyDOMElement()
  })
})

function renderDrawer(props: {
  logoSrc: string | null
  logoOnPlate?: boolean
  onLogoError?: () => void
}) {
  return render(
    <SidebarDrawer
      open
      onClose={() => {}}
      id="drawer"
      serviceLabel="Синт-Сервис"
      contourName="Застройщик"
      {...props}
    >
      <button type="button">Пункт</button>
    </SidebarDrawer>,
  )
}

describe('выдвижное меню: логотип', () => {
  it('своё изображение — на светлой подложке', () => {
    renderDrawer({ logoSrc: CUSTOM_SRC, logoOnPlate: true })
    const plate = screen.getByTestId('drawer-logo-plate')
    expect(within(plate).getByRole('img', { name: 'Логотип' })).toHaveAttribute('src', CUSTOM_SRC)
  })

  it('изображение не загрузилось — скрыто вместе с подложкой, настройка перечитывается', () => {
    const onLogoError = vi.fn()
    renderDrawer({ logoSrc: CUSTOM_SRC, logoOnPlate: true, onLogoError })
    fireEvent.error(screen.getByRole('img', { name: 'Логотип' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByTestId('drawer-logo-plate')).toBeNull()
    expect(onLogoError).toHaveBeenCalledTimes(1)
  })

  it('скрыт — только подпись сервиса', () => {
    renderDrawer({ logoSrc: null })
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('Синт-Сервис · Застройщик')).toBeInTheDocument()
  })
})

describe('resolveLogoSrc: логотип для PDF', () => {
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

  it('настройка ещё не загружена — ждёт её и отдаёт адрес своего изображения', async () => {
    mockApi({ 'GET /branding': () => json({ mode: 'custom', version: VERSION }) })
    await expect(resolveLogoSrc(client(), 'developer')).resolves.toBe(CUSTOM_SRC)
  })

  it('устаревший кэш перечитывается: другой администратор скрыл логотип', async () => {
    const queryClient = client()
    queryClient.setQueryData(['developer', 'branding'], { mode: 'custom', version: VERSION })
    mockApi({ 'GET /branding': () => json({ mode: 'hidden', version: VERSION + 1 }) })
    await expect(resolveLogoSrc(queryClient, 'developer')).resolves.toBeNull()
    expect(queryClient.getQueryData(['developer', 'branding'])).toEqual({
      mode: 'hidden',
      version: VERSION + 1,
    })
  })

  it('стандартный — в PDF без логотипа (заглушка в документ не попадает)', async () => {
    mockApi({ 'GET /branding': () => json({ mode: 'default', version: 0 }) })
    await expect(resolveLogoSrc(client(), 'developer')).resolves.toBeNull()
  })

  it('своё изображение другого контура — адрес с кодом контура', async () => {
    mockApi({ 'GET /branding': () => json({ mode: 'custom', version: VERSION }) })
    await expect(resolveLogoSrc(client(), 'mc')).resolves.toBe(
      `/api/v1/branding/mc/logo.png?v=${VERSION}`,
    )
  })

  it('ошибка запроса — PDF без логотипа', async () => {
    mockApi({ 'GET /branding': () => json({ status: 500, detail: 'сбой' }, 500) })
    await expect(resolveLogoSrc(client(), 'developer')).resolves.toBeNull()
  })
})

describe('PDF: drawLogo', () => {
  it('скрытый логотип — ширина 0, изображение не выводится', () => {
    const addImage = vi.fn()
    const doc = { addImage } as unknown as Parameters<typeof drawLogo>[0]
    expect(drawLogo(doc, null, 32, 32)).toBe(0)
    expect(addImage).not.toHaveBeenCalled()
  })

  it('логотип выводится с сохранением пропорций', () => {
    const addImage = vi.fn()
    const doc = { addImage } as unknown as Parameters<typeof drawLogo>[0]
    expect(drawLogo(doc, { data: 'data:image/png;base64,', w: 200, h: 44 }, 32, 32)).toBe(100)
    expect(addImage).toHaveBeenCalledWith('data:image/png;base64,', 'PNG', 32, 32, 100, 22)
  })
})

describe('приложение: логотип контура', () => {
  it('своё изображение — в верхней панели; «Настройки сервиса» в меню администратора', async () => {
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /home/summary': () => json(developerSummary()),
      'GET /branding': () => json({ mode: 'custom', version: VERSION }),
    })
    renderApp('/developer')
    const link = await screen.findByRole('link', { name: 'На главную' })
    await waitFor(() =>
      expect(within(link).getByRole('img', { name: 'Логотип' })).toHaveAttribute('src', CUSTOM_SRC),
    )
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).getByRole('link', { name: 'Настройки сервиса' })).toHaveAttribute(
      'href',
      '/developer/settings',
    )
  })

  it('скрыт — в верхней панели нет логотипа, ссылка «На главную»', async () => {
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /home/summary': () => json(developerSummary()),
      'GET /branding': () => json({ mode: 'hidden', version: VERSION }),
    })
    renderApp('/developer')
    expect(await screen.findByRole('link', { name: 'На главную' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Логотип' })).toBeNull()
  })

  it('своё изображение не загрузилось — скрыто, настройка перечитана', async () => {
    let mode = 'custom'
    const fetchMock = mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /home/summary': () => json(developerSummary()),
      'GET /branding': () => json({ mode, version: VERSION }),
    })
    renderApp('/developer')
    const img = await screen.findByRole('img', { name: 'Логотип' })
    mode = 'hidden'
    fireEvent.error(img)
    expect(screen.queryByRole('img', { name: 'Логотип' })).toBeNull()
    expect(await screen.findByRole('link', { name: 'На главную' })).toBeInTheDocument()
    const reads = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/branding'))
    expect(reads).toHaveLength(2)
  })

  it('телефон: пока настройка загружается, в выдвижном меню логотипа нет', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    mockApi({
      'GET /auth/me': () => json(ADMIN),
      'GET /home/summary': () => json(developerSummary()),
      'GET /branding': () => new Promise<Response>(() => {}),
    })
    renderApp('/developer')
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть меню' }))
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    expect(within(drawer).getByText('Расчёт численности · Застройщик')).toBeInTheDocument()
    expect(within(drawer).queryByRole('img')).toBeNull()
  })

  it('гость: страница настроек недоступна, прежний адрес ведёт на главную (ADR-22)', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('viewer')),
      'GET /home/summary': () => json(developerSummary()),
      'GET /branding': () => json({ mode: 'hidden', version: 0 }),
      'GET /jobs?active=true': () => json([]),
      'GET /notifications': () => json({ items: [], unread: 0 }),
    })
    renderApp('/developer/branding')
    expect(await screen.findByRole('heading', { name: 'Главная · Застройщик' })).toBeVisible()
    const nav = screen.getByRole('navigation', { name: 'Основное меню' })
    expect(within(nav).queryByRole('link', { name: 'Оформление' })).toBeNull()
    expect(within(nav).queryByRole('link', { name: 'Настройки сервиса' })).toBeNull()
  })
})
