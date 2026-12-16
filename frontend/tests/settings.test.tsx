import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settingSchema } from '../src/features/drivers/settingSchema'
import { ADMIN, json, mockApi, problem, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

const SETTINGS = [
  { code: 'G01', name: 'Площадь портфеля', value: 1200, unit: 'м²', comment: null },
  {
    code: 'G02',
    name: 'Число объектов',
    value: null,
    unit: 'шт.',
    comment: '[уточнить у заказчика]',
  },
  { code: 'G09', name: 'Доля совмещения', value: 0.2, unit: null, comment: null },
]

const api = (user: typeof ADMIN | typeof VIEWER, extra: Record<string, () => Response> = {}) =>
  mockApi({
    'GET /auth/me': () => json(user),
    'GET /drivers': () => json([]),
    'GET /settings': () => json(SETTINGS),
    'GET /audit?limit=50&offset=0': () => json({ items: [], total: 0 }),
    ...extra,
  })

describe('параметры портфеля', () => {
  it('показывает таблицу, чип «Не задано» и комментарий как есть', async () => {
    api(VIEWER)
    renderApp('/developer/drivers')
    expect(await screen.findByText('Площадь портфеля')).toBeInTheDocument()
    expect(screen.getByText('Не задано')).toBeInTheDocument()
    expect(screen.getByText('[уточнить у заказчика]')).toBeInTheDocument()
    expect(screen.getByText('1200')).toBeInTheDocument()
  })

  it('viewer: кнопок изменения параметров нет', async () => {
    api(VIEWER)
    renderApp('/developer/drivers')
    await screen.findByText('Площадь портфеля')
    expect(screen.queryByRole('button', { name: /Изменить параметр/ })).not.toBeInTheDocument()
  })

  it('admin: сохраняет значение, в PATCH уходит число', async () => {
    const patch = vi.fn(() => json({ ...SETTINGS[1], value: 3.5 }))
    const fetchMock = api(ADMIN, { 'PATCH /settings/G02': patch })
    renderApp('/developer/drivers')
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить параметр G02' }))
    await userEvent.type(screen.getByLabelText('Значение', { selector: 'input' }), '3,5')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(patch).toHaveBeenCalled())
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ value: 3.5 })
  })

  it('admin: G09 больше 1 не проходит проверку, запрос не уходит', async () => {
    const patch = vi.fn(() => json(SETTINGS[2]))
    api(ADMIN, { 'PATCH /settings/G09': patch })
    renderApp('/developer/drivers')
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить параметр G09' }))
    const input = screen.getByLabelText('Значение', { selector: 'input' })
    await userEvent.clear(input)
    await userEvent.type(input, '1,5')
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText('Введите число от 0 до 1')).toBeInTheDocument()
    expect(patch).not.toHaveBeenCalled()
  })

  it('403 показывает понятный текст', async () => {
    api(ADMIN, { 'PATCH /settings/G01': () => problem(403, 'Запрещено') })
    renderApp('/developer/drivers')
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить параметр G01' }))
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    expect(await screen.findByText(/могут администратор и пользователь/)).toBeInTheDocument()
  })

  it('схема: отрицательное и пустое значение отклоняются', () => {
    const schema = settingSchema('G01')
    expect(schema.safeParse({ value: '0' }).success).toBe(true)
    expect(schema.safeParse({ value: '-1' }).success).toBe(false)
    expect(schema.safeParse({ value: '' }).success).toBe(false)
    expect(settingSchema('G09').safeParse({ value: '1' }).success).toBe(true)
  })
})
