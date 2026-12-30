import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { App } from '../src/App'
import { ToastProvider } from '../src/components'

export type TestRole = 'admin' | 'calc_user' | 'viewer'
export type TestContour = 'developer' | 'mc'

const CONTOUR_NAMES: Record<TestContour, string> = {
  developer: 'Застройщик',
  mc: 'Управляющая компания',
}

const SHORT_NAMES: Record<TestContour, string> = { developer: 'Застройщик', mc: 'УК' }

/** Названия из настроек сервиса (S47): по умолчанию — значения миграции, организации не заданы. */
export interface TestNames {
  serviceName?: string
  orgName?: Partial<Record<TestContour, string | null>>
  shortName?: Partial<Record<TestContour, string>>
}

/**
 * Ответ GET /auth/me: роль в каждом из контуров (ADR-08); `is_admin` — когда роль admin везде. Роль можно задать одну на все
 * контуры или по контурам: `testUser({ developer: 'viewer', mc: 'admin' })`.
 */
export function testUser(
  roles: TestRole | Partial<Record<TestContour, TestRole>> = 'admin',
  contours: TestContour[] = ['developer'],
  names: TestNames = {},
) {
  const byContour =
    typeof roles === 'string' ? Object.fromEntries(contours.map((code) => [code, roles])) : roles
  const list = (Object.keys(byContour) as TestContour[]).map((code) => ({
    code,
    name: CONTOUR_NAMES[code],
    short_name: names.shortName?.[code] ?? SHORT_NAMES[code],
    org_name: names.orgName?.[code] ?? null,
    role: byContour[code] as TestRole,
  }))
  return {
    id: '00000000-0000-4000-8000-000000000001',
    login: 'admin',
    full_name: 'Синт-Пользователь Один',
    role: list[0]?.role ?? ('viewer' as TestRole),
    contours: list,
    // Администратор сервиса (ADR-22) — роль admin во всех контурах ответа.
    is_admin: list.length > 0 && list.every((item) => item.role === 'admin'),
    service_name: names.serviceName ?? 'Расчёт численности',
  }
}

export const ADMIN = testUser('admin')

export function problem(status: number, detail: string): Response {
  return new Response(JSON.stringify({ status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type Handler = (init?: RequestInit) => Response | Promise<Response>

/** Подменяет fetch: ключ — «МЕТОД /путь» без префикса /api/v1. */
export function mockApi(handlers: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '')
    const key = `${init?.method ?? 'GET'} ${path}`
    const handler = handlers[key]
    if (!handler) throw new Error(`Нет обработчика для ${key}`)
    return handler(init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Заголовок X-Contour запроса к API (undefined — заголовка нет). */
export function contourOf(init?: RequestInit): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.['X-Contour']
}

/** Файл для скачивания (fetch + blob) с именем из Content-Disposition. */
export function file(name: string): Response {
  return new Response('PK', {
    status: 200,
    headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` },
  })
}

/** Перехват скачиваний: blob-ссылки и клик по ссылке; возвращает имена «скачанных» файлов. */
export function stubDownloads(): string[] {
  const names: string[] = []
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download)
  })
  return names
}

export function renderApp(initialPath: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <App />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { ...view, queryClient }
}

/**
 * Доступное имя карточки процесса по названию: в заголовке перед названием — индекс по карте,
 * если он есть («Д.9* Технический надзор», спринт 51). Точное имя — строкой с индексом.
 */
export const processCardName = (name: string) =>
  new RegExp(`^(.+ )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

/** Карточка процесса — модальное окно с индексом и названием процесса в заголовке. */
export const processCard = (name: string | RegExp) =>
  screen.findByRole('dialog', { name: typeof name === 'string' ? processCardName(name) : name })

/** Открыть вкладку карточки процесса и вернуть её панель. */
export async function processTab(card: HTMLElement, tab: string): Promise<HTMLElement> {
  await userEvent.click(within(card).getByRole('tab', { name: tab }))
  return within(card).getByRole('tabpanel', { name: tab })
}

// ---------- панель настроек «Процессной модели» (спринт 55, ADR-44) ----------

type ModelWindow = 'Подсветка' | 'Вид' | 'Ещё'
const modelWindow = (name: ModelWindow) => screen.queryByRole('dialog', { name })

/** Закрыть открытое окно панели настроек. */
export function closeModelWindow() {
  for (const name of ['Подсветка', 'Вид', 'Ещё'] as const)
    if (modelWindow(name))
      fireEvent.click(screen.getByRole('button', { name: `Закрыть «${name}»` }))
}

/** Окно панели настроек, как у пользователя, — одно: другое закрывается. */
export function openModelWindow(name: ModelWindow): HTMLElement {
  if (!modelWindow(name)) {
    closeModelWindow()
    fireEvent.click(screen.getByRole('button', { name }))
  }
  return screen.getByRole('dialog', { name })
}

const HIGHLIGHT = ['Подсветить по', 'Направление', 'Владелец', 'Подразделение', 'Контрольная точка']
/** Список по подписи; списки подсветки — в окне «Подсветка». */
export function modelCombo(name: string): HTMLElement {
  if (HIGHLIGHT.includes(name)) openModelWindow('Подсветка')
  return screen.getByRole('combobox', { name })
}
/** Галочка и вид узла — в окне «Вид». */
export function modelField(name: string): HTMLElement {
  return within(openModelWindow('Вид')).getByRole('checkbox', { name })
}
export function modelRadio(name: string): HTMLElement {
  return within(openModelWindow('Вид')).getByRole('radio', { name })
}

/** Боковая панель из окна «Ещё». */
export async function openModelPanel(name: 'Контрольные точки' | 'Проверка модели') {
  // у «Проверки модели» в названии — число замечаний (спринт 62)
  const item = new RegExp(`^${name}( · \\d+)?$`)
  await userEvent.click(within(openModelWindow('Ещё')).getByRole('button', { name: item }))
  return screen.findByRole('complementary', { name })
}

/** Справочник точек — из панели «Контрольные точки». */
export async function openPointsDictionary() {
  const side = await openModelPanel('Контрольные точки')
  await userEvent.click(within(side).getByRole('button', { name: 'Справочник точек' }))
  return screen.findByRole('dialog', { name: 'Справочник контрольных точек' })
}

/** Метки включённых настроек в строке состояния. */
export const modelChips = () =>
  screen
    .queryAllByRole('button', { name: /^Сбросить: / })
    .map((b) => b.getAttribute('aria-label')?.slice(10))
