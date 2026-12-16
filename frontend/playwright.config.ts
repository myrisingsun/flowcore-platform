import { defineConfig, devices } from '@playwright/test'

const PORT = 5273

/**
 * Проекты устройств (спринт 23) — только движок Chromium: WebKit в CI не ставится, профили
 * iPhone/iPad воспроизводятся размером окна, userAgent, isMobile и hasTouch.
 */
const chromiumDevice = (name: keyof typeof devices) => {
  const { defaultBrowserType: _engine, ...device } = devices[name]
  void _engine
  return { ...device, browserName: 'chromium' as const }
}

const RESPONSIVE = /responsive\.spec\.ts$/

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    acceptDownloads: true,
    locale: 'ru-RU',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: RESPONSIVE },
    {
      name: 'mobile-375',
      testMatch: RESPONSIVE,
      use: {
        ...chromiumDevice('iPhone SE'),
        viewport: { width: 375, height: 667 },
        isMobile: true,
        hasTouch: true,
      },
    },
    { name: 'iphone', testMatch: RESPONSIVE, use: chromiumDevice('iPhone 13') },
    {
      name: 'tablet-768',
      testMatch: RESPONSIVE,
      use: { ...chromiumDevice('iPad (gen 7)'), viewport: { width: 768, height: 1024 } },
    },
    { name: 'ipad', testMatch: RESPONSIVE, use: chromiumDevice('iPad (gen 7)') },
    {
      name: 'tablet-1024',
      testMatch: RESPONSIVE,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 }, hasTouch: true },
    },
  ],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
