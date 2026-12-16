import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setContour } from '../src/api/contour'
import { developerSummary } from './fixtures/home'
import { json, mockApi, renderApp, testUser } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  setContour(null)
  document.title = ''
})

const ORG = 'ООО Синт-Пример'

function api(
  me: unknown,
  branding: { mode: string; version: number } = { mode: 'hidden', version: 0 },
) {
  mockApi({
    'GET /auth/me': () => json(me),
    'GET /home/summary': () => json(developerSummary()),
    'GET /branding': () => json(branding),
    'GET /jobs?active=true': () => json([]),
    'GET /notifications': () => json({ items: [], unread: 0 }),
  })
}

/** Верхняя панель — первый banner (у страниц бывают свои шапки). */
const topBar = async () => (await screen.findAllByRole('banner'))[0]

describe('названия из /auth/me', () => {
  it('header shows org name', async () => {
    api(testUser('admin', ['developer'], { orgName: { developer: ORG } }))
    renderApp('/developer')
    const header = await topBar()
    expect(await within(header).findByText(ORG)).toBeInTheDocument()
    expect(within(header).queryByText('Расчёт численности')).toBeNull()
  })

  it('header falls back to service name', async () => {
    api(testUser('admin', ['developer'], { serviceName: 'Синт-Сервис' }))
    renderApp('/developer')
    const header = await topBar()
    expect(await within(header).findByText('Синт-Сервис')).toBeInTheDocument()
  })

  it('empty org name falls back to service name', async () => {
    api(
      testUser('admin', ['developer'], {
        serviceName: 'Синт-Сервис',
        orgName: { developer: null },
      }),
    )
    renderApp('/developer')
    const header = await topBar()
    expect(await within(header).findByText('Синт-Сервис')).toBeInTheDocument()
  })

  it('switcher uses short names', async () => {
    api(testUser('admin', ['developer', 'mc'], { shortName: { mc: 'Синт' } }))
    renderApp('/developer')
    expect(await screen.findByRole('tab', { name: 'Синт' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'УК' })).toBeNull()
  })

  it('document title', async () => {
    api(testUser('admin', ['developer'], { orgName: { developer: ORG } }))
    renderApp('/developer/orgchart')
    await topBar()
    await expect.poll(() => document.title).toBe(`Органиграмма · ${ORG}`)
  })

  it('default logo is placeholder', async () => {
    api(testUser('admin'), { mode: 'default', version: 0 })
    renderApp('/developer')
    const header = await topBar()
    const img = await within(header).findByRole('img', { name: 'Логотип' })
    expect(img.getAttribute('src')).toContain('logo-placeholder')
  })

  it('drawer shows org name and contour name', async () => {
    api(testUser('admin', ['developer'], { orgName: { developer: ORG } }))
    mockMobile()
    renderApp('/developer')
    await userEvent.click(await screen.findByRole('button', { name: 'Открыть меню' }))
    const drawer = screen.getByRole('dialog', { name: 'Меню' })
    expect(within(drawer).getByText(`${ORG} · Застройщик`)).toBeInTheDocument()
  })
})

function mockMobile() {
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
}
