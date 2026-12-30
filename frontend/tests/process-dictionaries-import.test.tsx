import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessModel } from '../src/api/processModel'
import { ProcessImportReport } from '../src/features/imports/ProcessImportReport'
import {
  conditionsReport,
  rolesReport,
  stagesReport,
  flowsReport,
  pointsReport,
} from './fixtures/processes'
import { json, mockApi, renderApp, stubDownloads, testUser, type TestRole } from './helpers'

/**
 * Загрузка справочника из Excel на странице «Справочники процессов» (спринт 46, ADR-35).
 * Данные синтетические; в окне — только номера строк и подписи кодов.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const EMPTY: ProcessModel = {
  artifacts: [],
  parties: [],
  outputs: [],
  flows: [],
  control_points: [],
  process_points: [],
  conditions: [],
  process_conditions: [],
  scenarios: [],
  stages: [],
  gates: [],
  process_stages: [],
  process_roles: [],
  owners_missing: [],
}

/** Минимальный XHR: uploadMultipart шлёт файл через XMLHttpRequest. */
function stubUpload(status: number, body: unknown) {
  const sent: string[] = []
  class FakeXhr {
    status = status
    responseText = JSON.stringify(body)
    upload = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    open(_method: string, url: string) {
      sent.push(url)
    }
    setRequestHeader() {}
    send() {
      setTimeout(() => this.onload?.(), 0)
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return sent
}

function api(role: TestRole = 'admin') {
  return mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /process-model': () => json(EMPTY),
  })
}

const openDialog = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Загрузить из Excel' }))
  return screen.findByRole('dialog')
}
const pick = async (dialog: HTMLElement) =>
  userEvent.upload(within(dialog).getByLabelText(/^Файл:/), new File(['x'], 'справочник.xlsx'))

describe('загрузка справочника из Excel', () => {
  it('этапы и гейты: счётчики по листам, у ошибки — лист, строка и причина (спринт 56)', async () => {
    api()
    const sheet = (name: string, created: number) => ({
      sheet: name,
      created,
      updated: 0,
      unchanged: 1,
    })
    stubUpload(200, {
      kind: 'stages',
      created: 3,
      updated: 0,
      unchanged: 3,
      sheets: [sheet('Этапы', 2), sheet('Гейты', 1), sheet('Артефакты гейтов', 0)],
      errors: [{ sheet: 'Гейты', row: 4, code: 'stage_taken' }],
    })
    renderApp('/developer/process-dictionaries?tab=stages')
    const dialog = await openDialog()
    await pick(dialog)
    const sheets = await within(dialog).findByRole('list', { name: 'Изменения по листам' })
    expect(sheets).toHaveTextContent('«Этапы»: новых — 2, изменённых — 0, без изменений — 1')
    expect(within(sheets).getAllByRole('listitem')).toHaveLength(3)
    expect(within(dialog).getByRole('list', { name: 'Ошибки строк' })).toHaveTextContent(
      'Лист «Гейты», строка 4: у этапа уже есть другой гейт',
    )
    expect(within(dialog).getByRole('button', { name: 'Применить' })).toBeDisabled()
  })

  it('этапы и гейты: у каждого кода ошибки есть текст', async () => {
    api()
    const codes = (
      'empty_name name_too_long description_too_long separators conflict limit ' +
      'bad_stage_number number_taken order_conflict empty_code code_too_long code_not_text ' +
      'no_stage unknown_stage stage_taken decided_by_too_long unknown_gate number_not_text ' +
      'bad_process no_process bad_conditions'
    ).split(' ')
    stubUpload(200, {
      kind: 'stages',
      created: 0,
      updated: 0,
      unchanged: 0,
      errors: codes.map((code, i) => ({ sheet: 'Гейты', row: i + 2, code })),
    })
    renderApp('/developer/process-dictionaries?tab=stages')
    const dialog = await openDialog()
    await pick(dialog)
    const list = await within(dialog).findByRole('list', { name: 'Ошибки строк' })
    const texts = within(list)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(texts).toHaveLength(codes.length)
    for (const text of texts) expect(text).not.toMatch(/: [a-z_]+$/)
  })

  it('предпросмотр с ошибками: «Применить» недоступна, видна «Строка 3»', async () => {
    api()
    const sent = stubUpload(200, {
      kind: 'artifacts',
      created: 1,
      updated: 0,
      unchanged: 2,
      errors: [{ row: 3, code: 'bad_kind' }],
    })
    renderApp('/developer/process-dictionaries')
    const dialog = await openDialog()
    await pick(dialog)
    expect(await within(dialog).findByText(/Строка 3/)).toHaveTextContent(
      'Строка 3: неизвестный вид',
    )
    expect(within(dialog).getByText('Новых — 1, изменённых — 0, без изменений — 2')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Применить' })).toBeDisabled()
    expect(sent).toEqual(['/api/v1/process-model/dictionaries/artifacts/import?dry_run=true'])
  })

  it('без ошибок: «Применить» отправляет запрос без dry_run, закрывает окно и показывает тост', async () => {
    const fetchMock = api()
    const sent = stubUpload(200, {
      kind: 'artifacts',
      created: 1,
      updated: 1,
      unchanged: 0,
      errors: [],
    })
    renderApp('/developer/process-dictionaries')
    const dialog = await openDialog()
    await pick(dialog)
    const apply = await within(dialog).findByRole('button', { name: 'Применить' })
    await waitFor(() => expect(apply).toBeEnabled())
    await userEvent.click(apply)
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toBe('/api/v1/process-model/dictionaries/artifacts/import')
    expect(await screen.findByText('Справочник обновлён')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // модель перечитана после применения
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/process-model')).length,
      ).toBe(2),
    )
  })

  it('после неудачного «Применить» новый предпросмотр не показывает старую ошибку', async () => {
    api()
    let call = 0
    class FakeXhr {
      status = 200
      responseText = ''
      upload = { onprogress: null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open() {}
      setRequestHeader() {}
      send() {
        call += 1
        // 1: предпросмотр, 2: применение (сбой), 3: новый предпросмотр
        this.status = call === 2 ? 500 : 200
        this.responseText = JSON.stringify(
          call === 2
            ? { detail: 'Сбой применения' }
            : { kind: 'artifacts', created: 1, updated: 0, unchanged: 0, errors: [] },
        )
        setTimeout(() => this.onload?.(), 0)
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    renderApp('/developer/process-dictionaries')
    const dialog = await openDialog()
    await pick(dialog)
    const apply = await within(dialog).findByRole('button', { name: 'Применить' })
    await waitFor(() => expect(apply).toBeEnabled())
    await userEvent.click(apply)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Сбой применения')
    await pick(dialog)
    await waitFor(() => expect(call).toBe(3))
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull())
    expect(within(dialog).getByText('Новых — 1, изменённых — 0, без изменений — 0')).toBeVisible()
  })

  it('подпись «limit» зависит от справочника', async () => {
    api()
    stubUpload(200, {
      kind: 'conditions',
      created: 0,
      updated: 0,
      unchanged: 0,
      errors: [{ row: 4, code: 'limit' }],
    })
    renderApp('/developer/process-dictionaries?tab=conditions')
    const dialog = await openDialog()
    await pick(dialog)
    expect(await within(dialog).findByText(/Строка 4/)).toHaveTextContent(
      'Строка 4: больше 100 условий или 50 значений у условия',
    )
  })

  it('422 при применении показывает строки ошибок и оставляет «Применить» недоступной', async () => {
    api()
    let call = 0
    class FakeXhr {
      status = 200
      responseText = ''
      upload = { onprogress: null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      open() {}
      setRequestHeader() {}
      send() {
        call += 1
        this.status = call === 1 ? 200 : 422
        this.responseText = JSON.stringify(
          call === 1
            ? { kind: 'artifacts', created: 1, updated: 0, unchanged: 0, errors: [] }
            : {
                detail: 'В файле есть ошибки',
                errors: [{ row: 5, code: 'conflict' }],
              },
        )
        setTimeout(() => this.onload?.(), 0)
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    renderApp('/developer/process-dictionaries')
    const dialog = await openDialog()
    await pick(dialog)
    const apply = await within(dialog).findByRole('button', { name: 'Применить' })
    await waitFor(() => expect(apply).toBeEnabled())
    await userEvent.click(apply)
    expect(await within(dialog).findByText(/Строка 5/)).toHaveTextContent(
      'Строка 5: у записи в разных строках разные значения',
    )
    expect(within(dialog).getByRole('button', { name: 'Применить' })).toBeDisabled()
  })

  it('ошибка всего файла показывается текстом ответа', async () => {
    api()
    stubUpload(422, { detail: 'В файле нет листа «Внешние стороны» с нужными столбцами' })
    renderApp('/developer/process-dictionaries?tab=parties')
    const dialog = await openDialog()
    await pick(dialog)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'В файле нет листа «Внешние стороны» с нужными столбцами',
    )
  })

  it('гость: шаблон есть, загрузки нет; шаблон скачивается по виду вкладки', async () => {
    const names = stubDownloads()
    const fetchMock = mockApi({
      'GET /auth/me': () => json(testUser('viewer')),
      'GET /process-model': () => json(EMPTY),
      'GET /process-model/dictionaries/parties/template.xlsx': () =>
        new Response('PK', {
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Внешние стороны 2026-12-10.xlsx')}`,
          },
        }),
    })
    renderApp('/developer/process-dictionaries?tab=parties')
    await userEvent.click(await screen.findByRole('button', { name: 'Скачать шаблон' }))
    await waitFor(() => expect(names).toEqual(['Внешние стороны 2026-12-10.xlsx']))
    expect(screen.queryByRole('button', { name: 'Загрузить из Excel' })).toBeNull()
    expect(fetchMock).toHaveBeenCalled()
  })
})

describe('отчёт загрузки карты: пополнение справочников', () => {
  const show = (artifacts_added: number, parties_added: number) =>
    render(
      <MemoryRouter>
        <ProcessImportReport
          report={{
            new: [],
            removed: [],
            changed: [],
            unchanged: 0,
            errors: [],
            edits_kept: [],
            kept_columns: [],
            roles_text_only: [],
            warnings: [],
            orphans: [],
            risk_linking: null,
            flows: flowsReport({ sheet: true, applied: true, artifacts_added, parties_added }),
            control_points: pointsReport(),
            conditions: conditionsReport(),
            stages: stagesReport(),
            roles: rolesReport(),
          }}
        />
      </MemoryRouter>,
    )

  it('строка «Справочник пополнен» при ненулевых счётчиках', () => {
    show(2, 3)
    expect(
      screen.getByText('Справочник пополнен: документов — 2, внешних сторон — 3'),
    ).toBeInTheDocument()
  })

  it('без новых записей строки нет', () => {
    show(0, 0)
    expect(screen.queryByText(/Справочник пополнен: документов/)).toBeNull()
  })
})
