import { expect, test, type Page } from '@playwright/test'
import { ADMIN_USER, mockApi } from './support/mockApi'

/**
 * «Гость» (ADR-22, решение заказчика 04.12.2026): видит всё в своём контуре, включая модуль
 * рисков, юридические должности, задания и колокольчик, — только для чтения. Пользователь —
 * синтетический, роль «Гость» в обоих контурах.
 */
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
    { code: 'mc', name: 'Управляющая компания', short_name: 'УК', org_name: null, role: 'viewer' },
  ],
}

/** Поиск сотрудников, дерево должностей с ФИО и шаблоны с правом правки — не для гостя (ADR-22). */
const GUEST_FORBIDDEN = [
  '/orgchart/people',
  '/orgchart/positions-tree',
  '/imports/org/template.xlsx',
  '/imports/fm/template.xlsx',
  '/risk/imports/template.xlsx',
]

/**
 * Общий мок-роутер, вход гостем. Запросы с изменением и GET к закрытым для гостя адресам
 * запоминаются — их быть не должно.
 */
async function asGuest(page: Page) {
  await mockApi(page)
  const violations: string[] = []
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    if (path === '/auth/me') return route.fulfill({ status: 200, json: GUEST })
    if (request.method() !== 'GET' || GUEST_FORBIDDEN.includes(path))
      violations.push(`${request.method()} ${path}`)
    return route.fallback()
  })
  return violations
}

const menu = (page: Page) => page.getByRole('navigation', { name: 'Основное меню' })

test('гость (УК): модуль рисков в меню, реестр и карточка риска — без правки', async ({ page }) => {
  const violations = await asGuest(page)
  await page.goto('/mc/risks')
  await expect(page.getByRole('banner').getByText('Гость', { exact: true })).toBeVisible()
  for (const name of ['Реестр рисков', 'Реестр исполнения', 'Методология', 'Аналитика'])
    await expect(menu(page).getByRole('link', { name })).toBeVisible()

  const table = page.getByRole('table', { name: 'Реестр рисков' })
  await expect(table.getByRole('link', { name: 'R-01' })).toBeVisible()
  await expect(table.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Создать риск' })).toHaveCount(0)

  await table.getByRole('link', { name: 'R-01' }).click()
  const form = page.getByRole('form', { name: 'Описание' })
  await expect(form.getByLabel('Название')).toBeDisabled()
  await expect(form.getByRole('button', { name: 'Сохранить' })).toHaveCount(0)
  for (const name of ['Сменить статус', 'Удалить риск'])
    await expect(page.getByRole('button', { name })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Паспорт (DOCX)' })).toBeVisible()
  expect(violations).toEqual([])
})

test('гость (УК): методология и мероприятие — просмотр, «прочитано» только у заданий', async ({
  page,
}) => {
  const violations = await asGuest(page)
  // Уведомления о заданиях — своя лента пользователя: гость отмечает прочитанными;
  // уведомления рисков — общее на контур состояние прочтения, гостю недоступно (ADR-22)
  await page.route('**/api/v1/notifications', (route) =>
    route.fulfill({
      status: 200,
      json: {
        unread: 1,
        items: [
          {
            id: 1,
            kind: 'job_done',
            title: 'Синт-задание готово',
            body: 'Синт-текст',
            job_id: null,
            read: false,
            read_at: null,
            created_at: '2026-11-02T08:05:00Z',
            expires_at: '2099-11-09T08:05:00Z',
          },
        ],
      },
    }),
  )
  await page.route('**/api/v1/notifications/1/read', (route) =>
    route.fulfill({ status: 200, json: { id: 1, read: true } }),
  )
  await page.goto('/mc/methodology')
  await expect(page.getByRole('group', { name: 'Карта зон 5×5' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Создать черновик' })).toHaveCount(0)
  await expect(
    page.getByText('Только просмотр: методологию меняют администратор и пользователь.'),
  ).toBeVisible()

  await page.goto('/mc/risk-actions/M-0001')
  await expect(page.getByRole('form', { name: 'Поля мероприятия' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Сменить статус' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Изменить ответственного' })).toHaveCount(0)

  await page.getByRole('button', { name: /^Уведомления/ }).click()
  const feed = page.getByRole('dialog', { name: 'Лента уведомлений' })
  const riskPart = feed.getByRole('region', { name: 'Уведомления по рискам' })
  await expect(riskPart).toBeVisible()
  await expect(riskPart.getByText('Срок M-0001 через 7 дней')).toBeVisible()
  await expect(riskPart.getByRole('button', { name: 'Прочитать все' })).toHaveCount(0)
  await expect(riskPart.getByRole('button', { name: /^Отметить прочитанным/ })).toHaveCount(0)
  const jobsPart = feed.getByRole('region', { name: 'Задания' })
  await expect(
    jobsPart.getByRole('button', { name: 'Прочитать все уведомления о заданиях' }),
  ).toBeEnabled()
  const read = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith('/api/v1/notifications/1/read'),
  )
  await jobsPart.getByRole('button', { name: 'Отметить прочитанным: Синт-задание готово' }).click()
  await read
  expect(violations).toEqual([])
})

for (const contour of ['developer', 'mc'] as const)
  test(`гость (${contour}): «Загрузки» — примеры с предупреждением, шаблонов нет`, async ({
    page,
  }) => {
    const violations = await asGuest(page)
    await page.goto(`/${contour}/imports`)
    const org = page.getByRole('region', { name: 'Оргструктура' })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      org.getByRole('button', { name: 'Скачать пример' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('Пример_org.xlsx')
    // у матрицы в УК примера нет
    const examples = contour === 'mc' ? 3 : 4
    await expect(page.getByRole('button', { name: 'Скачать пример' })).toHaveCount(examples)
    await expect(page.getByText(/^Пример — .* демо-сервере/)).toHaveCount(examples)
    await expect(page.getByRole('button', { name: 'Скачать шаблон' })).toHaveCount(0)
    expect(violations).toEqual([])
  })
