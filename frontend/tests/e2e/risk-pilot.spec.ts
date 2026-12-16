import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { RiskAssessment, RiskCard, RiskSnapshotBrief } from '../../src/api/riskMatrix'
import { riskImportFixture } from '../fixtures/risk'
import { applyFixture, reimportFixture, snapshotBriefFixture, TREE } from '../fixtures/riskExport'
import {
  CATEGORIES,
  evalOf,
  hintsFixture,
  LEGAL_ENTITIES,
  ORIGINS,
  recordFixture,
  riskCardFixture,
  riskListFixture,
  SOURCES,
  STATUSES,
} from '../fixtures/riskMatrix'
import { briefFixture } from '../fixtures/riskMethodology'

const USER = {
  login: 'hr',
  full_name: 'Тестовый специалист',
  role: 'admin',
  contours: [
    {
      code: 'developer',
      name: 'Застройщик',
      short_name: 'Застройщик',
      org_name: null,
      role: 'admin',
    },
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'admin' },
  ],
}
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const BOOK_NAME = 'Матрица рисков v3+ №3 2026-10-17.xlsx'

/**
 * Сервер модуля рисков в памяти для сквозного сценария пилотного комитета (спринт 22):
 * импорт книги → реестр → карточка → переоценка → снимок → выгрузка «v3+» → обратная
 * загрузка с диффом → применение. Данные рисков мока — контура УК, другой контур — 404.
 */
async function mockApi(page: Page) {
  const writes: Array<{ method: string; path: string; contour: string; body: unknown }> = []
  let card: RiskCard = riskCardFixture()
  const snapshots: RiskSnapshotBrief[] = [snapshotBriefFixture()]
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour'] ?? ''
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    if (method !== 'GET') {
      const multipart = (request.headers()['content-type'] ?? '').startsWith('multipart/')
      writes.push({ method, path, contour, body: multipart ? 'файл' : request.postDataJSON() })
    }

    // импорт книги v3
    if (path === '/risk/imports/v3' && method === 'POST') return json(riskImportFixture(), 201)
    if (path === '/risk/imports') return json([])
    if (path === '/imports/org' || path === '/imports/processes') return json([])

    // реестр, карточка, переоценка
    if (path === '/risk/dictionaries/sources') return json(SOURCES)
    if (path === '/risk/dictionaries/categories') return json(CATEGORIES)
    if (path === '/risk/dictionaries/origins') return json(ORIGINS)
    if (path === '/risk/dictionaries/risk_statuses') return json(STATUSES)
    if (path === '/risk/committee/records') return json([recordFixture()])
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
    if (path === '/risk/assessment-hints') {
      const level = url.searchParams.get('level')
      const probability = url.searchParams.get('probability')
      return json(hintsFixture(level && probability ? `${probability}${level}` : null))
    }
    if (path === '/risk/risks') return json(riskListFixture(51))
    if (path === '/risk/risks/R-01') return json(card)
    if (path === '/risk/risks/R-01/assessments' && method === 'POST') {
      const body = request.postDataJSON() as {
        consequence_types: string[]
        level: number
        probability_code: string
        justification: string
      }
      const ev = evalOf(`${body.probability_code}${body.level}`)
      const record: RiskAssessment = {
        id: 3,
        assessed_at: '2026-10-17T10:00:00Z',
        assessed_by: 'hr',
        version_id: 1,
        version_number: '1.0',
        ...ev,
        consequence_codes: body.consequence_types,
        justification: body.justification,
        channel: 'ui',
      }
      card = {
        ...card,
        consequence_codes: body.consequence_types,
        current: {
          ...ev,
          assessment_id: 3,
          assessed_at: record.assessed_at,
          version_id: 1,
          version_number: '1.0',
        },
        history: [record, ...card.history],
      }
      return json(record, 201)
    }

    // комитет: заседания и снимки
    if (path === '/risk/committee/meetings') return json([])
    if (path === '/risk/snapshots' && method === 'POST') {
      const body = request.postDataJSON() as { snapshot_date: string }
      const created = snapshotBriefFixture({
        id: snapshots.length + 1,
        snapshot_date: body.snapshot_date,
        created_at: '2026-10-17T10:05:00Z',
      })
      snapshots.unshift(created)
      return json({ ...created, payload: { risks: [] } }, 201)
    }
    if (path === '/risk/snapshots') return json(snapshots)

    // выгрузка «v3+» и обратная загрузка
    if (path === '/risk/methodology/versions') return json([briefFixture()])
    if (path === '/structure/tree') return json(TREE)
    if (path === '/risk/exports/v3.xlsx')
      return route.fulfill({
        status: 200,
        headers: {
          'content-type': XLSX,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(BOOK_NAME)}`,
          'cache-control': 'no-store',
        },
        body: Buffer.from('PK\u0003\u0004 книга v3+'),
      })
    if (path === '/risk/exports/reimport' && method === 'POST') return json(reimportFixture(), 201)
    if (path === '/risk/exports/reimport/7/apply' && method === 'POST')
      return json(
        applyFixture({
          applied: 1,
          risks_created: [],
          actions_created: [],
          actions_changed: 0,
          journal_entries: 1,
        }),
      )

    if (path === '/requests') return json({ items: [], total: 0 })
    if (path === '/requests/stats')
      return json({
        requests_in_year: 0,
        total_delta_units: 0,
        total_delta_fte: 0,
        positions_undefined_norm: 0,
      })
    return json({ detail: 'Не найдено' }, 404)
  })
  return { writes }
}

test('пилотный комитет: импорт → реестр → карточка → переоценка → снимок → выгрузка → обратная загрузка', async ({
  page,
}) => {
  const api = await mockApi(page)
  const menu = page.getByRole('navigation', { name: 'Основное меню' })

  // 1. загрузка книги v3 в контуре УК
  await page.goto('/mc/imports#risk-matrix')
  await page.getByLabel('Файл: Матрица рисков v3').setInputFiles({
    name: 'матрица_v3.xlsx',
    mimeType: XLSX,
    buffer: Buffer.from('PK'),
  })
  const report = page.getByRole('region', { name: 'Отчёт импорта матрицы рисков' })
  await expect(report).toBeVisible()
  await expect(
    report.getByRole('group', { name: 'Зоны риска' }).getByText('Оранжевая: 16'),
  ).toBeVisible()

  // 2. реестр → карточка R-01
  await menu.getByRole('link', { name: 'Реестр рисков' }).click()
  await expect(page).toHaveURL(/\/mc\/risks$/)
  await expect(page.getByText('Найдено рисков: 51')).toBeVisible()
  await page
    .getByRole('table', { name: 'Реестр рисков' })
    .getByRole('link', { name: 'R-01' })
    .click()
  await expect(page).toHaveURL(/\/mc\/risks\/R-01$/)

  // 3. переоценка: B4 → A3, запись истории канала «Интерфейс»
  await page.getByRole('tab', { name: 'Оценка и история' }).click()
  const current = page.getByRole('region', { name: 'Текущая и целевая оценка' })
  await expect(current.getByText('B4 · Оранжевая')).toBeVisible()
  await page.getByRole('button', { name: 'Переоценить' }).click()
  const dialog = page.getByRole('dialog', { name: 'Переоценка R-01' })
  await dialog.getByLabel('Уровень последствий').selectOption('3')
  await dialog.getByLabel('Вероятность').selectOption('A')
  await dialog.getByLabel('Обоснование').fill('Мероприятия выполнены, переоценка к комитету')
  await dialog.getByRole('button', { name: 'Сохранить оценку' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(current.getByText('A3 · Жёлтая').first()).toBeVisible()
  const history = page.getByRole('region', { name: 'История оценок' })
  await expect(history.getByRole('row').nth(1)).toContainText('Интерфейс')

  // 4. снимок матрицы на сегодня
  await menu.getByRole('link', { name: 'Комитет' }).click()
  await expect(page).toHaveURL(/\/mc\/committee$/)
  const snapshotsTable = page.getByRole('region', { name: 'Снимки матрицы' })
  await expect(snapshotsTable.getByRole('row')).toHaveCount(2)
  await snapshotsTable.getByRole('button', { name: 'Сделать снимок' }).click()
  const snapDialog = page.getByRole('dialog', { name: 'Ручной снимок матрицы' })
  await snapDialog.getByRole('button', { name: 'Сделать снимок' }).click()
  await expect(snapDialog).toHaveCount(0)
  await expect(page.getByText(/Снимок на .* создан: рисков 51/)).toBeVisible()
  await expect(snapshotsTable.getByRole('row')).toHaveCount(3)

  // 5. выгрузка книги «v3+» текущего состояния
  await menu.getByRole('link', { name: 'Выгрузка и загрузка' }).click()
  await expect(page).toHaveURL(/\/mc\/risk-exports$/)
  const downloadPromise = page.waitForEvent('download')
  await page
    .getByRole('region', { name: 'Книга v3+' })
    .getByRole('button', { name: 'Выгрузить' })
    .click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(BOOK_NAME)
  expect(
    readFileSync(await download.path())
      .subarray(0, 2)
      .toString('latin1'),
  ).toBe('PK')

  // 6. обратная загрузка правленой книги: дифф → применить только оценку R-08
  await page.getByLabel('Файл: Выгрузка v3+ с правками').setInputFiles({
    name: 'матрица_v3+_правки.xlsx',
    mimeType: XLSX,
    buffer: Buffer.from('PK'),
  })
  const diff = page.getByRole('table', { name: 'Дифф обратной загрузки' })
  await expect(diff).toBeVisible()
  for (const label of [
    'Применить: Риск R-08 · Статус мероприятия',
    'Применить: Риск R-52 · Отказ насосной станции',
    'Применить: Риск R-08 · Проверить пломбы счётчиков',
  ]) {
    const box = page.getByLabel(label)
    if (await box.isChecked()) await box.uncheck()
  }
  await expect(page.getByLabel('Применить: Риск R-08 · Оценка')).toBeChecked()
  await page.getByRole('button', { name: 'Применить выбранное' }).click()
  await expect(
    page.getByRole('status', { name: 'Итог применения' }).getByText('Применено элементов: 1'),
  ).toBeVisible()

  // запросы на запись — только в контуре УК, в порядке сценария
  expect(api.writes.map((w) => `${w.method} ${w.path} @${w.contour}`)).toEqual([
    'POST /risk/imports/v3 @mc',
    'POST /risk/risks/R-01/assessments @mc',
    'POST /risk/snapshots @mc',
    'POST /risk/exports/reimport @mc',
    'POST /risk/exports/reimport/7/apply @mc',
  ])
  expect(api.writes[1].body).toEqual({
    consequence_types: ['ОПЕР', 'ФИН'],
    level: 3,
    probability_code: 'A',
    justification: 'Мероприятия выполнены, переоценка к комитету',
  })
  expect(api.writes[2].body).toMatchObject({ kind: 'manual' })
  expect(api.writes[4].body).toEqual({ items: [11] })
})
