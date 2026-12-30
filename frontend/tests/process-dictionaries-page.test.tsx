import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessModel } from '../src/api/processModel'
import { artifact, flow, output, party } from './fixtures/processes'
import { json, mockApi, problem, renderApp, testUser, type TestRole } from './helpers'

/**
 * Страница «Справочники процессов» (спринт 46, ADR-35). Данные синтетические: «Синт-…».
 * Договор (1) создаёт процесс 1.1, передаётся 1.2 и от внешней стороны — 1.3; акт и счёт, банк
 * не используются.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const BUYER = 'Синт-Покупатель'

function modelFixture(): ProcessModel {
  return {
    artifacts: [
      artifact(1, 'Синт-Договор', 'document', 'Синт-описание договора'),
      artifact(2, 'Синт-Акт'),
      artifact(3, 'Синт-Счёт', 'decision'),
    ],
    parties: [party(1, BUYER), party(2, 'Синт-Банк')],
    outputs: [{ ...output(11, '1.1', 'Синт-Договор'), artifact_id: 1 }],
    flows: [
      flow(1, 'Синт-Договор', {
        artifact_id: 1,
        output_id: 11,
        source_number: '1.1',
        target_number: '1.2',
      }),
      flow(2, 'Синт-Договор', {
        artifact_id: 1,
        source_text: BUYER,
        source_party_id: 1,
        target_number: '1.3',
      }),
    ],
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
}

function api(role: TestRole = 'admin', extra: Record<string, () => Response> = {}) {
  return mockApi({
    'GET /auth/me': () => json(testUser(role)),
    'GET /process-model': () => json(modelFixture()),
    ...extra,
  })
}

const rowNames = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('button')?.textContent)

describe('«Справочники процессов»', () => {
  it('opens the tab from the address', async () => {
    api()
    renderApp('/developer/process-dictionaries?tab=parties')
    expect(await screen.findByRole('button', { name: BUYER })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Внешние стороны' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.queryByRole('button', { name: 'Синт-Договор' })).toBeNull()
    expect(
      screen.getByRole('heading', { name: 'Справочники процессов', level: 2 }),
    ).toBeInTheDocument()
  })

  it('shows creators and receivers of a document', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await screen.findByRole('button', { name: 'Синт-Договор' })
    const row = screen.getByRole('button', { name: 'Синт-Договор' }).closest('tr')!
    expect(within(row).getByRole('link', { name: '1.1' })).toHaveAttribute(
      'href',
      '/developer/processes?process=1.1',
    )
    expect(row).toHaveTextContent('от Синт-Покупатель → 1.3')
    expect(row).toHaveTextContent('Документ')
    expect(screen.getByRole('tab', { name: 'Документы и информация' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('filters by search text', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await screen.findByRole('button', { name: 'Синт-Договор' })
    await userEvent.type(screen.getByLabelText('Поиск'), '  АКТ ')
    expect(rowNames()).toEqual(['Синт-Акт'])
  })

  it('filters unused entries and entries without a kind', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await screen.findByRole('button', { name: 'Синт-Договор' })
    await userEvent.click(screen.getByLabelText('Не используется'))
    expect(rowNames()).toEqual(expect.arrayContaining(['Синт-Акт', 'Синт-Счёт']))
    expect(rowNames()).toHaveLength(2)
    await userEvent.click(screen.getByLabelText('Вид не указан'))
    expect(rowNames()).toEqual(['Синт-Акт'])
  })

  it('marks a document without creators', async () => {
    const model = modelFixture()
    model.flows.push(
      flow(3, 'Синт-Счёт', {
        artifact_id: 3,
        source_text: BUYER,
        source_party_id: 1,
        target_number: '1.4',
      }),
    )
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /process-model': () => json(model),
    })
    renderApp('/developer/process-dictionaries')
    const row = (await screen.findByRole('button', { name: 'Синт-Счёт' })).closest('tr')!
    expect(row).toHaveTextContent('не создаёт ни один процесс')
    expect(within(row).queryByText('Не используется')).toBeNull()
  })

  it('hides write controls from a guest', async () => {
    api('viewer')
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Договор' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Название')).toHaveAttribute('readonly')
    expect(within(dialog).getByLabelText('Название')).toHaveAttribute('autocomplete', 'off')
    expect(within(dialog).getByLabelText('Вид')).toBeDisabled()
    for (const name of ['Сохранить', 'Удалить', 'Объединить']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(within(dialog).queryByLabelText('Объединить в…')).toBeNull()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('button', { name: '+ Запись' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Загрузить из Excel' })).toBeNull()
  })

  it('shows the rename impact before saving', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Договор' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText(/Переименование затронет/)).toBeNull()
    await userEvent.type(within(dialog).getByLabelText('Название'), ' 2')
    // процессы 1.1 (создаёт) и 1.3 (получает от внешней стороны); 1.2 — получатель процесса
    expect(
      within(dialog).getByText('Переименование затронет процессов 2, связей 2'),
    ).toBeInTheDocument()
  })

  it('allows delete only for an unused entry', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Договор' }))
    expect(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Удалить' }),
    ).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    await userEvent.click(screen.getByRole('button', { name: 'Синт-Акт' }))
    expect(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Удалить' }),
    ).toBeEnabled()
  })

  it('writes nothing to storage while editing', async () => {
    api()
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Договор' }))
    await userEvent.type(screen.getByLabelText('Название'), ' X')
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('previews and confirms a merge', async () => {
    const calls: string[] = []
    const summary = {
      processes: 3,
      outputs_merged: 1,
      flows_merged: 2,
      gate_artifacts: 0,
      gate_artifacts_merged: 0,
      gate_sources_dropped: 0,
    }
    api('admin', {
      'POST /process-model/artifacts/2/merge?dry_run=true': () => {
        calls.push('dry')
        return json(summary)
      },
      'POST /process-model/artifacts/2/merge?dry_run=false': () => {
        calls.push('merge')
        return json(summary)
      },
    })
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Акт' }))
    const dialog = await screen.findByRole('dialog')
    const picker = within(dialog).getByRole('combobox', { name: 'Объединить в…' })
    await userEvent.type(picker, 'договор')
    expect(screen.queryByText(/в справочник/)).toBeNull()
    await userEvent.click(screen.getByRole('option', { name: /Синт-Договор/ }))
    expect(
      await within(dialog).findByText(
        'Будут затронуты процессов 3, склеится выходов 1 и передач 2',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Эта запись будет удалена, её выходы и передачи перейдут к «Синт-Договор»',
      ),
    ).toBeInTheDocument()
    // гейтов объединение не касается — о них ни слова
    expect(dialog).not.toHaveTextContent(/гейт/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Объединить' }))
    await waitFor(() => expect(calls).toEqual(['dry', 'merge']))
  })

  it('объединение: склеенные артефакты гейтов и снятые источники названы до подтверждения', async () => {
    api('admin', {
      'POST /process-model/artifacts/2/merge?dry_run=true': () =>
        json({
          processes: 0,
          outputs_merged: 0,
          flows_merged: 0,
          gate_artifacts: 3,
          gate_artifacts_merged: 2,
          gate_sources_dropped: 1,
        }),
    })
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Акт' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Объединить в…' }), 'договор')
    await userEvent.click(screen.getByRole('option', { name: /Синт-Договор/ }))
    expect(await within(dialog).findByText(/таких гейтов 2\. В каждом останется/)).toBeVisible()
    expect(dialog).toHaveTextContent(
      'Процессы-источники у них разные в гейтах: 1. Там останется источник записи «Синт-Договор»',
    )
  })

  it('shows the server message when delete is refused', async () => {
    api('admin', {
      'DELETE /process-model/artifacts/2': () =>
        problem(409, 'Используется: процессов 1, связей 1'),
    })
    renderApp('/developer/process-dictionaries')
    await userEvent.click(await screen.findByRole('button', { name: 'Синт-Акт' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Удалить' }),
    )
    expect(await screen.findByText('Используется: процессов 1, связей 1')).toBeInTheDocument()
  })

  it('lists points and conditions read-only with a link to the model', async () => {
    api()
    renderApp('/developer/process-dictionaries?tab=points')
    expect(
      await screen.findByRole('button', { name: 'Открыть в процессной модели' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Запись' })).toBeNull()
  })
})

describe('переход в процессную модель', () => {
  it('opens the points dictionary once from the page state', async () => {
    mockApi({
      'GET /auth/me': () => json(testUser('admin')),
      'GET /process-model': () => json(modelFixture()),
      'GET /processes/tree': () => json([]),
      'GET /me/ui-preferences?prefix=table:': () => json([]),
    })
    renderApp('/developer/process-dictionaries?tab=points')
    await userEvent.click(
      await screen.findByRole('button', { name: 'Открыть в процессной модели' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Справочник контрольных точек' }),
    ).toBeInTheDocument()
  })
})
