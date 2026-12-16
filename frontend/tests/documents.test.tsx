import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN, contourOf, file, json, mockApi, problem, renderApp, stubDownloads } from './helpers'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TOTALS = {
  fact: 368,
  units_s0: 368,
  units_s1: 378,
  delta_units: 10,
  fte_s0: 367.5,
  fte_s1: 377.83,
  delta_fte: 10.33,
}
const V1 = {
  id: 11,
  request_id: 7,
  version_no: 1,
  calculated_at: '2026-09-25T10:00:00Z',
  calculated_by: 'admin',
  totals: TOTALS,
  by_business_unit: [],
}
const REQUEST = {
  id: 7,
  number: 'ЧС-2026-007',
  request_date: '2026-09-01',
  initiator: 'HR',
  basis: 'Основание',
  object_name: 'ЖК Тестовый',
  object_type: 'ЖК',
  params: {},
  milestones: {},
  special_conditions: '',
  copied_from_id: null,
  warnings: [],
}
const CATALOG = [
  { key: 'order', title: 'Приказ', filename: 'prikaz.docx', kind: 'docx' },
  { key: 'request', title: 'Запрос на расчёт', filename: 'zapros.docx', kind: 'docx' },
  { key: 'result', title: 'Результат расчёта', filename: 'result.xlsx', kind: 'xlsx' },
  { key: 'budget', title: 'Бюджет ФОТ', filename: 'budget.xlsx', kind: 'xlsx' },
]
const PREVIEW = {
  number: 'П-15',
  date: '2026-09-28',
  object_name: 'ЖК Тестовый',
  initiator: 'HR',
  rows: [
    { business_unit: 'Строительство', subdivision: 'Отдел ПТО', units: 12, share: 0.25, fte: 11.5 },
    { business_unit: 'Финансы', subdivision: null, units: 1234, share: 0.75, fte: 1234.5 },
  ],
  totals: { units: 1246, fte: 1246 },
}

const handlers = (preview: () => Response = () => json(PREVIEW)) => ({
  'GET /auth/me': () => json(ADMIN),
  'GET /requests/7': () => json(REQUEST),
  'GET /requests/7/versions': () => json([V1]),
  'GET /versions/11/results?group_by=position': () => json([]),
  'GET /versions/11/documents/catalog': () => json(CATALOG),
  'GET /versions/11/documents/order/preview': preview,
})

async function openModal() {
  renderApp('/developer/requests/7/result')
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Выгрузить документы' }))
  const dialog = await screen.findByRole('dialog', { name: 'Выгрузка документов' })
  await screen.findByRole('checkbox', { name: 'Приказ' })
  return { user, dialog }
}

describe('выгрузка документов', () => {
  it('чек-лист отмечен по умолчанию, пакет скачивается по выбору с заголовком контура', async () => {
    const downloads = stubDownloads()
    const fetchMock = mockApi({
      ...handlers(),
      'GET /versions/11/documents.zip?docs=order,result,budget': () => file('Пакет.zip'),
      'GET /versions/11/documents/order': () => file('Приказ.docx'),
    })
    const { user, dialog } = await openModal()

    for (const box of within(dialog).getAllByRole('checkbox')) expect(box).toBeChecked()
    await user.click(within(dialog).getByRole('checkbox', { name: 'Запрос на расчёт' }))
    await user.click(within(dialog).getByRole('button', { name: 'Скачать пакет (.zip)' }))
    await user.click(within(dialog).getByRole('button', { name: 'Скачать Приказ' }))

    await waitFor(() => expect(downloads).toEqual(['Пакет.zip', 'Приказ.docx']))
    for (const path of [
      '/api/v1/versions/11/documents.zip?docs=order,result,budget',
      '/api/v1/versions/11/documents/order',
    ]) {
      const call = fetchMock.mock.calls.find(([url]) => url === path)
      expect(contourOf(call?.[1])).toBe('developer')
    }
  })

  it('пустой выбор блокирует кнопку и показывает пояснение', async () => {
    mockApi(handlers())
    const { user, dialog } = await openModal()

    for (const box of within(dialog).getAllByRole('checkbox')) await user.click(box)
    expect(within(dialog).getByRole('button', { name: 'Скачать пакет (.zip)' })).toBeDisabled()
    expect(within(dialog).getByText(/Выберите хотя бы один документ/)).toBeInTheDocument()
  })

  it('предпросмотр показывает шапку, строки и итоги по-русски', async () => {
    mockApi(handlers())
    const { dialog } = await openModal()

    expect(await within(dialog).findByText(/Приложение 1 к приказу № П-15/)).toBeInTheDocument()
    expect(within(dialog).getByText(/28\.09\.2026/)).toBeInTheDocument()
    expect(within(dialog).getByText('Отдел ПТО')).toBeInTheDocument()
    expect(within(dialog).getByText('Строительство')).toBeInTheDocument()
    expect(within(dialog).getByText('1 234')).toBeInTheDocument()
    expect(within(dialog).getByText('1 234,50')).toBeInTheDocument()
    expect(within(dialog).getByText('11,50')).toBeInTheDocument()
    expect(within(dialog).getByText('25 %')).toBeInTheDocument()
    expect(within(dialog).getByText(/Итого: 1 246 шт\. ед\. · 1 246,00 FTE/)).toBeInTheDocument()
  })

  it('ошибка предпросмотра показана по-русски, скачивание остаётся доступным', async () => {
    mockApi(handlers(() => problem(404, 'Версия расчёта не найдена.')))
    const { dialog } = await openModal()

    expect(await within(dialog).findByText('Версия расчёта не найдена.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Скачать пакет (.zip)' })).toBeEnabled()
  })
})
