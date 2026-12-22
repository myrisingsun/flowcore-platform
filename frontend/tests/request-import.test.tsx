import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ADMIN, json, mockApi, renderApp, testUser } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const VIEWER = { ...testUser('viewer'), login: 'viewer', full_name: 'Наблюдатель' }

/** Урезанный docs/seed/params.json. */
const SCHEMA = {
  object_params: [
    { code: 'P01', name: 'Количество объектов', unit: 'шт', group: 'А. Масштаб объекта' },
    { code: 'P03', name: 'Продаваемая площадь, всего', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P04', name: 'в т.ч. апартаменты', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P05', name: 'в т.ч. коммерческие помещения', unit: 'м²', group: 'А. Масштаб объекта' },
    { code: 'P10', name: 'Класс объекта', unit: 'класс', group: 'А. Масштаб объекта' },
    { code: 'P11', name: 'Дата начала реализации', unit: 'дата', group: 'Б. Сроки реализации' },
    { code: 'P17', name: 'Плановый темп продаж', unit: 'лотов/мес', group: 'В. Интенсивность' },
    { code: 'P24', name: 'Создание юрлица', unit: 'да / нет', group: 'Г. Условия' },
  ],
  phases: [
    { code: 'F1', name: 'Проектирование (вкл. ИРД)' },
    { code: 'F2', name: 'СМР' },
  ],
  validation: ['P04+P05<=P03'],
  enums: { P10: ['премиум', 'бизнес', 'комфорт'], P24: ['да', 'нет'] },
}

const DRAFT = {
  request_date: '2026-09-15',
  initiator: 'Дирекция развития',
  basis: 'Решение инвестиционного комитета',
  object_name: 'ЖК Учебный, очередь 1',
  object_type: 'Новый проект',
  params: {
    P01: 3,
    P03: 42000,
    P04: 38000,
    P05: null,
    P10: 'бизнес',
    P11: '2026-10-15',
    P17: null,
    P24: 'нет',
    F1: 1,
    F2: 0,
    K: null,
  },
  milestones: [{ name: 'Получение ГПЗУ', date: '2026-12-01', note: '' }],
  special_conditions: 'Работа в две смены',
  recognized: ['request_date', 'object_name', 'P01', 'P03', 'P04', 'P10', 'P11', 'P24', 'F1', 'F2'],
  unrecognized: [{ field: 'P05', raw: 'четыре тысячи' }],
  warnings: [],
}

interface Reply {
  status: number
  body: unknown
}

/** Подмена XMLHttpRequest: загрузка файла отвечает заданным ответом, адреса запоминаются. */
function mockUpload(replies: Reply[]) {
  const urls: string[] = []
  class FakeXhr {
    status = 0
    responseText = ''
    withCredentials = false
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    open(_method: string, url: string) {
      urls.push(url)
    }
    setRequestHeader() {}
    send() {
      const reply = replies.shift() ?? { status: 500, body: {} }
      setTimeout(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 } as ProgressEvent)
        this.status = reply.status
        this.responseText = JSON.stringify(reply.body)
        this.onload?.()
      }, 0)
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return urls
}

const base = (user: typeof ADMIN | typeof VIEWER = ADMIN) => ({
  'GET /auth/me': () => json(user),
  'GET /params/schema': () => json(SCHEMA),
})

const file = () => new File(['%PDF-1.7'], 'Запрос_ЧС-2026-001.pdf', { type: 'application/pdf' })
const fileInput = () => screen.getByLabelText('Файл: Загрузить заполненный запрос (DOCX или PDF)')
const ATTENTION = 'Не распознано в загруженном файле — проверьте значение'
const PHASES = 'Фаз в файле нет: отметьте их в разделе «Фазы объекта», иначе прирост будет занижен.'

describe('загрузка заполненного запроса', () => {
  it('подставляет черновик в форму, показывает сводку и подсвечивает нераспознанное', async () => {
    const fetchMock = mockApi(base())
    const urls = mockUpload([{ status: 200, body: DRAFT }])
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await screen.findByLabelText(/^P03 · /)
    await user.upload(fileInput(), file())

    expect(await screen.findByText(/Распознано 6 из 8 параметров, вех: 1\./)).toBeInTheDocument()
    expect(urls).toEqual(['/api/v1/requests/parse'])
    expect(screen.getByLabelText('Наименование объекта')).toHaveValue('ЖК Учебный, очередь 1')
    expect(screen.getByLabelText('Дата')).toHaveValue('2026-09-15')
    expect(screen.getByLabelText('Инициатор')).toHaveValue('Дирекция развития')
    expect(screen.getByLabelText(/^P01 · /)).toHaveValue('3')
    expect(screen.getByLabelText(/^P03 · /)).toHaveValue('42000')
    expect(screen.getByLabelText(/^P10 · /)).toHaveValue('бизнес')
    expect(screen.getByLabelText(/^P11 · /)).toHaveValue('2026-10-15')
    expect(screen.getByLabelText(/^P24 · /)).toHaveValue('нет')
    expect(screen.getByRole('checkbox', { name: /F1/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /F2/ })).not.toBeChecked()
    expect(screen.queryByText(PHASES)).toBeNull() // фаза есть — предупреждать не о чем
    expect(screen.getByLabelText('Название вехи 1')).toHaveValue('Получение ГПЗУ')
    expect(screen.getByLabelText('Окончание вехи 1')).toHaveValue('2026-12-01')
    expect(screen.getByLabelText('Особые условия')).toHaveValue('Работа в две смены')

    const list = screen.getByRole('list', { name: 'Нераспознанные поля' })
    expect(
      within(list).getByText('P05 · в т.ч. коммерческие помещения: «четыре тысячи»'),
    ).toBeInTheDocument()

    // Нераспознанные (P05 из unrecognized, P17 — нет в recognized) подсвечены, остальные — нет.
    const p05 = screen.getByLabelText(/^P05 · /)
    expect(p05).toHaveAttribute('title', ATTENTION)
    expect(p05.closest('[class*="attention"]')).not.toBeNull()
    expect(screen.getByLabelText(/^P17 · /)).toHaveAttribute('title', ATTENTION)
    expect(screen.getByLabelText(/^P03 · /)).not.toHaveAttribute('title')

    // Подсветка снимается при первом редактировании поля.
    await user.type(p05, '4000')
    expect(p05).not.toHaveAttribute('title')
    expect(p05.closest('[class*="attention"]')).toBeNull()
    expect(screen.getByLabelText(/^P17 · /)).toHaveAttribute('title', ATTENTION)

    // Запрос не сохраняется автоматически.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('фаз в файле нет: предупреждение видно, пока не отмечена ни одна фаза', async () => {
    mockApi(base())
    const params = { ...DRAFT.params, F1: undefined, F2: undefined } // JSON их не передаёт
    mockUpload([{ status: 200, body: { ...DRAFT, params, phases: null } }])
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    const phase = await screen.findByRole('checkbox', { name: /F1/ })
    expect(screen.queryByText(PHASES)).toBeNull() // файл ещё не загружен
    await user.upload(fileInput(), file())
    expect(await screen.findByText(PHASES)).toBeVisible()
    expect(phase).not.toBeChecked()

    // только подсказка: расчёт не блокируется
    expect(screen.getByRole('button', { name: 'Рассчитать' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Перейти к фазам' }))
    expect(screen.getByRole('button', { name: /Фазы и коэффициент/ })).toHaveAttribute(
      'aria-current',
      'step',
    )

    await user.click(phase)
    expect(screen.queryByText(PHASES)).toBeNull()
    expect(screen.getByText(/Распознано/)).toBeVisible()
    await user.click(phase)
    expect(screen.getByText(PHASES)).toBeVisible()
  })

  it('спрашивает подтверждение, если в форме уже есть данные', async () => {
    mockApi(base())
    mockUpload([
      { status: 200, body: DRAFT },
      { status: 200, body: DRAFT },
    ])
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    const name = await screen.findByLabelText('Наименование объекта')
    await user.type(name, 'Мой объект')
    await user.upload(fileInput(), file())

    let dialog = await screen.findByRole('dialog', { name: 'Заменить введённые значения?' })
    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(name).toHaveValue('Мой объект')
    expect(screen.queryByText(/Распознано/)).not.toBeInTheDocument()

    await user.upload(fileInput(), file())
    dialog = await screen.findByRole('dialog', { name: 'Заменить введённые значения?' })
    await user.click(within(dialog).getByRole('button', { name: 'Заменить' }))
    await waitFor(() => expect(name).toHaveValue('ЖК Учебный, очередь 1'))
    expect(screen.getByText(/Распознано 6 из 8 параметров/)).toBeInTheDocument()
  })

  it('показывает текст ошибки 422 от сервера', async () => {
    mockApi(base())
    mockUpload([
      { status: 422, body: { detail: 'Скан не поддерживается, загрузите DOCX или PDF с текстом' } },
    ])
    renderApp('/developer/requests/new')
    const user = userEvent.setup()

    await screen.findByLabelText(/^P03 · /)
    await user.upload(fileInput(), file())

    expect(
      await screen.findByText('Скан не поддерживается, загрузите DOCX или PDF с текстом'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Наименование объекта')).toHaveValue('')
  })

  it('блок загрузки скрыт для роли viewer', async () => {
    mockApi(base(VIEWER))
    renderApp('/developer/requests/new')

    expect(await screen.findByText(/Режим просмотра/)).toBeInTheDocument()
    expect(
      screen.queryByText('Загрузить заполненный запрос (DOCX или PDF)'),
    ).not.toBeInTheDocument()
  })
})
