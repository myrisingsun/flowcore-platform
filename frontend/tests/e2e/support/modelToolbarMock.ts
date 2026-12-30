import type { Page } from '@playwright/test'
import {
  analysisFlowsFixture,
  analysisTreeFixture,
  pointsFixture,
  POSITION_PROCESSES,
  positionFixture,
  processPointsFixture,
} from '../../fixtures/processModel'
import { conditionsFixture, processConditionsRow, scenariosFixture } from '../../fixtures/scenario'

/**
 * Раздел «Процессная модель» для проверок панели настроек (спринт 55): связи, контрольные точки,
 * условия и сценарии сразу; настройка вида — в памяти. Данные синтетические («Синт-…»).
 */
export async function mockModelToolbar(page: Page, role: 'admin' | 'viewer' = 'admin') {
  const prefs = new Map<string, unknown>()
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const path = decodeURIComponent(new URL(request.url()).pathname.replace('/api/v1', ''))
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me')
      return json({
        login: 'synt',
        full_name: 'Синт-Пользователь Один',
        role,
        is_admin: role === 'admin',
        contours: [
          {
            code: 'developer',
            name: 'Застройщик',
            short_name: 'Застройщик',
            org_name: null,
            role,
          },
        ],
      })
    if (path === '/maturity/levels') return json([])
    if (path === '/me/ui-preferences')
      return json([...prefs].map(([key, value]) => ({ key, value, updated_at: '2026-12-27' })))
    if (path.startsWith('/me/ui-preferences/') && request.method() === 'PUT') {
      const key = path.slice('/me/ui-preferences/'.length)
      prefs.set(key, request.postDataJSON())
      return json({ key, value: prefs.get(key), updated_at: '2026-12-27' })
    }
    if (path === '/processes/tree') return json(analysisTreeFixture())
    if (path === '/process-model')
      return json({
        flows: analysisFlowsFixture(),
        control_points: pointsFixture(),
        process_points: processPointsFixture(),
        conditions: conditionsFixture(),
        process_conditions: [processConditionsRow('2.3', [11]), processConditionsRow('2.8', [12])],
        scenarios: scenariosFixture(),
      })
    const position = /^\/positions\/(.+)$/.exec(path)
    if (position && position[1] in POSITION_PROCESSES) return json(positionFixture(position[1]))
    return json({ detail: 'Не найдено' }, 404)
  })
}
