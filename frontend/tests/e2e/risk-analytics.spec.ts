import { expect, test, type Page } from '@playwright/test'
import { heatmapFixture, pivotFixture, SNAPSHOTS } from '../fixtures/riskAnalytics'
import {
  CATEGORIES,
  LEGAL_ENTITIES,
  ORIGINS,
  riskListFixture,
  SOURCES,
  STATUSES,
} from '../fixtures/riskMatrix'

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

/** Сервер в памяти: тепловая карта v3 и реестр с фильтром по приоритету и категории. */
async function mockApi(page: Page) {
  const sent: Array<{ path: string; search: string }> = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    sent.push({ path, search: url.search })

    if (path === '/risk/analytics/heatmap') return json(heatmapFixture())
    if (path === '/risk/analytics/pivot') return json(widePivot())
    if (path === '/risk/snapshots') return json(SNAPSHOTS)
    if (path === '/risk/risks') {
      // Ячейка A4 книги v3 — 14 рисков.
      return json(riskListFixture(url.searchParams.getAll('priority').includes('A4') ? 14 : 51))
    }
    if (path === '/risk/dictionaries/sources') return json(SOURCES)
    if (path === '/risk/dictionaries/categories') return json(CATEGORIES)
    if (path === '/risk/dictionaries/origins') return json(ORIGINS)
    if (path === '/risk/dictionaries/risk_statuses') return json(STATUSES)
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
    if (path === '/risk/assessment-hints') return json({ types: [] })
    if (path === '/risk/processes') return json([])
    if (path === '/structure/tree') return json([])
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
  return sent
}

test('тепловая карта → клик по ячейке → реестр с фильтром среза и приоритетом', async ({
  page,
}) => {
  const sent = await mockApi(page)
  await page.goto('/mc/requests')
  await page
    .getByRole('navigation', { name: 'Основное меню' })
    .getByRole('link', { name: 'Аналитика' })
    .click()
  await expect(page).toHaveURL(/\/mc\/risk-analytics$/)

  const grid = page.getByRole('group', { name: 'Тепловая карта 5×5' })
  const a4 = grid.getByRole('button', { name: 'A4: рисков 14, зона: Оранжевая' })
  await expect(a4).toBeVisible()
  await expect(grid.getByRole('button', { name: /^B3: рисков 9,/ })).toBeVisible()

  // Фильтр среза — в адресе страницы.
  const categories = page.getByRole('button', { name: /^Категория/ })
  await categories.click()
  // Чекбокс управляемый: отметка появляется после обновления адреса (переход React Router).
  const operational = page.getByRole('checkbox', { name: 'Операционный' })
  await operational.click()
  await expect(operational).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/category_id=11/)
  await expect
    .poll(() =>
      sent.some((r) => r.path === '/risk/analytics/heatmap' && r.search.includes('category_id=11')),
    )
    .toBe(true)

  await a4.click()
  await expect(page).toHaveURL(/\/mc\/risks\?category_id=11&priority=A4$/)
  await expect(page.getByText('Найдено рисков: 14')).toBeVisible()
  const last = sent.filter((r) => r.path === '/risk/risks').at(-1)
  expect(last?.search).toContain('priority=A4')
  expect(last?.search).toContain('category_id=11')
})

/** Широкая сводная «владелец × юрлицо»: 12 строк × 24 колонки (обезличенные подписи). */
function widePivot() {
  const base = pivotFixture()
  const m = base.total
  const rows = Array.from({ length: 12 }, (_, i) => ({
    key: `o${i}`,
    label: `Руководитель направления ${i + 1}`,
  }))
  const cols = Array.from({ length: 24 }, (_, i) => ({
    key: `le${i}`,
    label: `ООО «Тестовое юрлицо ${i + 1}»`,
  }))
  const item = (count: number) => ({ ...m, count, cell: [], registry: null })
  return {
    ...base,
    rows_dim: 'owner',
    cols_dim: 'legal_entity',
    rows,
    cols,
    cells: rows.flatMap((r, i) =>
      cols.map((c, j) => ({ row: r.key, col: c.key, ...item(((i + j) % 5) + 1) })),
    ),
    row_totals: rows.map((r) => ({ key: r.key, ...item(60) })),
    col_totals: cols.map((c) => ({ key: c.key, ...item(30) })),
    total: item(720),
  }
}

test('широкая сводная на десктопе: прокрутка внутри карточки, документ не шире окна', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page)
  await page.goto('/mc/risk-analytics?tab=pivot&mode=current&rows=owner&cols=legal_entity')
  const table = page.getByRole('table', { name: 'Сводная таблица' })
  await expect(table.getByRole('rowheader', { name: 'Руководитель направления 12' })).toBeVisible()
  const sizes = await page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement
    const wrap = document.querySelector('[aria-label="Сводная: прокрутка"]') as HTMLElement
    return {
      doc: doc.scrollWidth - doc.clientWidth,
      wrapScroll: wrap.scrollWidth - wrap.clientWidth,
      wrapHeight: wrap.scrollHeight - wrap.clientHeight,
      head: getComputedStyle(wrap.querySelector('tbody th') as Element).position,
    }
  })
  expect(sizes.doc).toBeLessThanOrEqual(0)
  // по горизонтали — внутри обёртки, по вертикали — без ограничения высоты
  expect(sizes.wrapScroll).toBeGreaterThan(0)
  expect(sizes.wrapHeight).toBeLessThanOrEqual(1)
  expect(sizes.head).toBe('sticky')
})
