import type { Page } from '@playwright/test'
import { largeModel } from '../../fixtures/largeModel'
import { toTree } from '../../fixtures/processes'
import { mockModelToolbar } from './modelToolbarMock'

/** Целевой объём (спринт 62): 200 процессов, 100 должностей, 400 связей. */
export async function mockLargeModel(page: Page) {
  await mockModelToolbar(page)
  // выбор вида не запоминается: каждое открытие страницы — с одного и того же
  await page.route('**/api/v1/me/ui-preferences**', (r) => r.fulfill({ json: [] }))
  await page.route('**/api/v1/me/ui-preferences/**', (r) =>
    r.fulfill({ json: { key: '', value: r.request().postDataJSON(), updated_at: '2026-12-28' } }),
  )
  const { processes, structure, model } = largeModel()
  await page.route('**/api/v1/processes/tree', (r) => r.fulfill({ json: toTree(processes) }))
  await page.route('**/api/v1/processes/owners', (r) =>
    r.fulfill({ json: { import: null, rows: [], unmatched: [] } }),
  )
  await page.route('**/api/v1/process-model/structure', (r) => r.fulfill({ json: structure }))
  await page.route('**/api/v1/process-model', (r) => r.fulfill({ json: model }))
}
