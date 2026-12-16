import { expect, test, type Page } from '@playwright/test'
import type { Artifact } from '../../src/api/processModel'
import { artifact, flow, output, party } from '../fixtures/processes'
import { ADMIN_USER, mockApi, type MockedApi } from './support/mockApi'

/**
 * Спринт 46 (ADR-35): страница «Справочники процессов» — «Создают» и «Получают», объединение
 * записей, шаблон и загрузка Excel, гость. Названия записей — свободные тексты («Синт-…»).
 * Объединение и загрузка — мок сервера в этом файле; сервер объединяет выходы и передачи записи.
 */

test.use({ viewport: { width: 1440, height: 900 } })

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Мок объединения записей и Excel-справочников поверх общего мока (регистрируется позже). */
async function mockDictionaries(page: Page, api: MockedApi) {
  const sent: string[] = []
  await page.route('**/api/v1/process-model/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const dry = new URL(request.url()).searchParams.get('dry_run') === 'true'
    const merge = /^\/process-model\/artifacts\/(\d+)\/merge$/.exec(path)
    if (merge && request.method() === 'POST') {
      const id = Number(merge[1])
      const into = (request.postDataJSON() as { into_id: number }).into_id
      if (dry) return route.fulfill({ json: { processes: 2, outputs_merged: 0, flows_merged: 0 } })
      api.model.artifacts = (api.model.artifacts ?? []).filter((a) => a.id !== id)
      api.model.outputs = api.model.outputs.map((o) =>
        o.artifact_id === id ? { ...o, artifact_id: into } : o,
      )
      api.model.flows = api.model.flows.map((f) =>
        f.artifact_id === id ? { ...f, artifact_id: into } : f,
      )
      return route.fulfill({ json: { processes: 2, outputs_merged: 0, flows_merged: 0 } })
    }
    if (path === '/process-model/dictionaries/parties/template.xlsx')
      return route.fulfill({
        headers: {
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Внешние стороны 2026-12-10.xlsx')}`,
        },
        body: Buffer.from('PK'),
      })
    if (path === '/process-model/dictionaries/parties/import' && request.method() === 'POST') {
      sent.push(dry ? 'dry_run' : 'apply')
      if (!dry) api.model.parties = [...(api.model.parties ?? []), party(901, 'Синт-Банк')]
      return route.fulfill({
        status: dry ? 200 : 201,
        json: { kind: 'parties', created: 1, updated: 0, unchanged: 0, errors: [] },
      })
    }
    return route.fallback()
  })
  return sent
}

/** Модель с выходами «Синт-…»: процессы 2.2.1, 3.1.1, 2.1.1 и 1.1.1 есть в карте мока. */
function seed(api: MockedApi, extra: Artifact[], outputs: ReturnType<typeof output>[]) {
  api.model.artifacts = [...(api.model.artifacts ?? []), ...extra]
  api.model.outputs = [...api.model.outputs, ...outputs]
}

test('«Создают» и «Получают»: номера записи ведут на карточку процесса', async ({ page }) => {
  const api = await mockApi(page)
  seed(api, [artifact(21, 'Синт-Акт')], [{ ...output(21, '2.2.1', 'Синт-Акт'), artifact_id: 21 }])
  api.model.flows.push(
    flow(21, 'Синт-Акт', {
      output_id: 21,
      artifact_id: 21,
      source_number: '2.2.1',
      target_number: '3.1.1',
    }),
  )
  await page.goto('/developer/process-dictionaries')
  const row = page.getByRole('row').filter({ hasText: 'Синт-Акт' })
  const cells = row.getByRole('cell')
  await expect(cells.nth(2).getByRole('link', { name: '2.2.1' })).toBeVisible()
  await expect(cells.nth(3).getByRole('link', { name: '3.1.1' })).toBeVisible()
  await cells.nth(3).getByRole('link', { name: '3.1.1' }).click()
  await expect(page).toHaveURL(/\/developer\/processes\?process=3\.1\.1$/)
})

test('объединение: предпросмотр, одна запись, «Создают» — оба процесса', async ({ page }) => {
  const api = await mockApi(page)
  await mockDictionaries(page, api)
  seed(
    api,
    [artifact(31, 'Синт-Справка'), artifact(32, 'Синт-справка ф.1')],
    [
      { ...output(31, '1.1.1', 'Синт-Справка'), artifact_id: 31 },
      { ...output(32, '2.1.1', 'Синт-справка ф.1'), artifact_id: 32 },
    ],
  )
  await page.goto('/developer/process-dictionaries')
  await page.getByRole('button', { name: 'Синт-справка ф.1' }).click()
  const dialog = page.getByRole('dialog', { name: 'Документ или информация' })
  await dialog.getByRole('combobox', { name: 'Объединить в…' }).fill('Синт-Справка')
  await page.getByRole('option', { name: /^Синт-Справка/ }).click()
  await expect(dialog.getByText(/Будут затронуты процессов 2/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Объединить' }).click()
  await expect(page.getByText('Записи объединены')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  const rows = page.getByRole('row').filter({ hasText: /Синт-[Сс]правка/ })
  await expect(rows).toHaveCount(1)
  const creators = rows.getByRole('cell').nth(2)
  await expect(creators.getByRole('link', { name: '1.1.1' })).toBeVisible()
  await expect(creators.getByRole('link', { name: '2.1.1' })).toBeVisible()
})

test('шаблон, загрузка, применить: запись появляется в таблице', async ({ page }) => {
  const api = await mockApi(page)
  const sent = await mockDictionaries(page, api)
  await page.goto('/developer/process-dictionaries?tab=parties')
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать шаблон' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('Внешние стороны 2026-12-10.xlsx')

  await page.getByRole('button', { name: 'Загрузить из Excel' }).click()
  const dialog = page.getByRole('dialog', { name: 'Загрузка: Внешние стороны' })
  await dialog.getByLabel(/^Файл:/).setInputFiles({
    name: 'Внешние стороны.xlsx',
    mimeType: XLSX,
    buffer: Buffer.from('PK'),
  })
  await expect(dialog.getByText('Новых — 1, изменённых — 0, без изменений — 0')).toBeVisible()
  await dialog.getByRole('button', { name: 'Применить' }).click()
  await expect(page.getByText('Справочник обновлён')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Синт-Банк' })).toBeVisible()
  expect(sent).toEqual(['dry_run', 'apply'])
})

test('гость: вкладки и «Скачать шаблон» есть, правки и загрузки нет', async ({ page }) => {
  await mockApi(page)
  const GUEST = {
    ...ADMIN_USER,
    login: 'synt-guest',
    full_name: 'Синт-Гость',
    role: 'viewer',
    is_admin: false,
    contours: [
      {
        code: 'developer',
        name: 'Застройщик',
        short_name: 'Застройщик',
        org_name: null,
        role: 'viewer',
      },
      {
        code: 'mc',
        name: 'Управляющая компания',
        short_name: 'УК',
        org_name: null,
        role: 'viewer',
      },
    ],
  }
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: GUEST }))
  await page.goto('/developer/process-dictionaries')
  await expect(
    page.getByRole('tablist', { name: 'Справочники процессов' }).getByRole('tab'),
  ).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Скачать шаблон' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Загрузить из Excel' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '+ Запись' })).toHaveCount(0)
})
