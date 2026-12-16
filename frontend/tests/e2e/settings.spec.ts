import { expect, test, type Page } from '@playwright/test'
import { ADMIN_USER, mockApi } from './support/mockApi'

/** PNG 1×1 — «загруженное» изображение страницы входа. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

const ORG = 'ООО Синт-Пример'
const NO_IMAGES = { login_logo: 0, login_photo_1: 0, login_photo_2: 0, login_photo_3: 0 }

/**
 * Поверх общего мок-роутера: вход, настройки сервиса и названия контуров в памяти. Названия
 * организаций из `PUT /admin/settings/contours/{code}` сразу видны в `/auth/me` (шапка).
 */
async function mockSettings(
  page: Page,
  {
    signedIn = true,
    images = NO_IMAGES,
    resetAllowed = true,
    resets = [],
  }: {
    signedIn?: boolean
    images?: typeof NO_IMAGES
    resetAllowed?: boolean
    resets?: unknown[]
  } = {},
) {
  await mockApi(page, { signedIn: false })
  const contours = ADMIN_USER.contours.map((item) => ({ ...item }))
  const texts = {
    service_name: 'Расчёт численности',
    tagline: 'HR-функция · внутренний инструмент',
  }
  const admin = () => ({
    ...texts,
    images,
    contours: contours.map((item) => ({ ...item, logo: { mode: 'default', version: 0 } })),
  })
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me')
      return signedIn ? json({ ...ADMIN_USER, contours }) : json({ detail: 'Нужен вход' }, 401)
    if (path === '/public/settings') return json({ ...texts, images })
    if (path.startsWith('/public/images/'))
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG })
    if (path === '/admin/settings' && method === 'GET') return json(admin())
    const dataState = {
      allowed: resetAllowed,
      jobs_active: 0,
      contours: [
        { code: 'developer', employees: 131, processes: 42, requests: 3, risks: 0 },
        { code: 'mc', employees: 20, processes: 7, requests: 0, risks: 51 },
      ],
    }
    if (path === '/admin/data' && method === 'GET') return json(dataState)
    if (path === '/admin/data/reset' && method === 'POST') {
      resets.push(request.postDataJSON())
      return json(dataState)
    }
    const contour = /^\/admin\/settings\/contours\/(developer|mc)$/.exec(path)
    if (contour && method === 'PUT') {
      const body = request.postDataJSON() as {
        name: string
        short_name: string
        org_name: string | null
      }
      Object.assign(contours.find((item) => item.code === contour[1]) ?? {}, body)
      return json(admin())
    }
    return route.fallback()
  })
}

test('администратор задаёт организацию Застройщика — она в шапке', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockSettings(page)
  await page.goto('/developer/settings')
  const card = page.getByTestId('settings-contour-developer')
  await expect(card.getByLabel('Название контура')).toHaveValue('Застройщик')
  await card.getByLabel('Организация').fill(ORG)
  await card.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByText('Организация сохранена')).toBeVisible()
  await expect(page.getByRole('banner').getByText(ORG)).toBeVisible()
})

test('страница входа: загруженное фото во втором слоте видно, остальные — заглушки', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockSettings(page, {
    signedIn: false,
    images: { ...NO_IMAGES, login_photo_2: 1700000000000 },
  })
  await page.goto('/login')
  const photo = page.locator('img[src*="/public/images/login_photo_2"]')
  await expect(photo).toBeVisible()
  await expect
    .poll(() => photo.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  await expect(page.getByTestId('login-photo-placeholder')).toHaveCount(2)
})

test('данные сервиса: очистка с примером', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const resets: unknown[] = []
  await mockSettings(page, { resets })
  await page.goto('/developer/settings')
  const section = page.getByTestId('settings-data')
  await expect(section.getByText('131')).toBeVisible()
  await section.getByRole('button', { name: 'Очистить и заполнить примером' }).click()
  const dialog = page.getByRole('dialog', { name: 'Очистить и заполнить примером?' })
  await dialog.getByLabel('Введите ОЧИСТИТЬ').fill('ОЧИСТИТЬ')
  await dialog.getByRole('button', { name: 'Очистить и заполнить' }).click()
  await expect(page).toHaveURL(/\/developer$/)
  await expect(page.getByText('Данные очищены, загружен пример')).toBeVisible()
  expect(resets).toEqual([{ mode: 'demo', confirm: 'ОЧИСТИТЬ' }])
})

test('данные сервиса: без флага', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockSettings(page, { resetAllowed: false })
  await page.goto('/developer/settings')
  const section = page.getByTestId('settings-data')
  await expect(
    section.getByText(
      'Очистка выключена на этом сервере. Её включает администратор сервера (ALLOW_DATA_RESET)',
    ),
  ).toBeVisible()
  await expect(section.getByRole('button')).toHaveCount(0)
})

for (const width of [375, 768, 1024, 1280]) {
  test(`страница настроек на ${width} px без горизонтальной прокрутки`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockSettings(page)
    await page.goto('/developer/settings')
    await expect(page.getByTestId('settings-contour-mc')).toBeVisible()
    await expect(page.getByTestId('settings-data')).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    )
    expect(overflow).toBe(true)
  })
}
