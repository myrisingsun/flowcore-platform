import { expect, test, type Page } from '@playwright/test'
import type { RiskActionCard, RiskActionStatus } from '../../src/api/riskActions'
import { actionCardFixture, actionListFixture, feedFixture } from '../fixtures/riskActions'
import { GD } from '../fixtures/riskLinking'
import { LEGAL_ENTITIES } from '../fixtures/riskMatrix'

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

const LABELS: Record<RiskActionStatus, string> = {
  unassigned: 'Не назначено',
  planned: 'Запланировано',
  in_progress: 'В работе',
  done: 'Выполнено',
  confirmed: 'Подтверждено',
  cancelled: 'Отменено',
}

const NEXT: Record<RiskActionStatus, RiskActionStatus[]> = {
  unassigned: ['planned', 'cancelled'],
  planned: ['unassigned', 'in_progress', 'cancelled'],
  in_progress: ['planned', 'done', 'cancelled'],
  done: ['confirmed', 'in_progress'],
  confirmed: ['in_progress'],
  cancelled: ['unassigned', 'planned'],
}

/**
 * Сервер мероприятий в памяти: M-0001 оранжевого риска «В работе»; перенос срока пишет
 * историю и счётчик; «Подтверждено» без должности контроля — 422 (как на сервере).
 */
async function mockApi(page: Page) {
  const sent: Array<{ method: string; path: string; body: unknown }> = []
  let card: RiskActionCard = actionCardFixture({
    status: 'in_progress',
    status_label: 'В работе',
    allowed_transitions: NEXT.in_progress,
    result_comment: 'Регламент утверждён',
  })
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const contour = request.headers()['x-contour']
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (path === '/auth/me') return json(USER)
    if (path.startsWith('/risk/') && contour !== 'mc') return json({ detail: 'Не найдено' }, 404)
    const body = method === 'GET' || method === 'DELETE' ? null : request.postDataJSON()
    sent.push({ method, path, body })

    if (path === '/risk/actions') return json(actionListFixture([card]))
    if (path === '/risk/actions/M-0001') return json(card)
    if (path === '/risk/actions/M-0001/journal') return json([])
    if (path === '/risk/actions/M-0001/reschedule' && method === 'POST') {
      const { due_plan, reason } = body as { due_plan: string; reason: string }
      const transfers = card.transfers + 1
      card = {
        ...card,
        due_changes: [
          ...card.due_changes,
          {
            number: transfers,
            old_due: card.due_plan,
            new_due: due_plan,
            reason,
            changed_at: '2026-10-17T09:00:00Z',
            changed_by: 'hr',
          },
        ],
        due_plan,
        transfers,
        frequent_transfers: transfers >= 3,
      }
      return json(card)
    }
    if (path === '/risk/actions/M-0001/status' && method === 'POST') {
      const { status, control_position_key } = body as {
        status: RiskActionStatus
        control_position_key?: string
      }
      if (status === 'confirmed' && card.requires_confirmation && !control_position_key)
        return json({ detail: 'Подтверждение обязательно: укажите должность контроля' }, 422)
      card = {
        ...card,
        status,
        status_label: LABELS[status],
        allowed_transitions: NEXT[status],
        confirmation:
          status === 'confirmed'
            ? {
                position_key: GD.key,
                position: GD,
                confirmed_at: '2026-10-17T10:00:00Z',
                comment: null,
              }
            : null,
      }
      return json(card)
    }
    if (path === '/risk/notifications') return json(feedFixture([]))
    if (path === '/risk/dictionaries/action_types') return json([])
    if (path === '/risk/legal-entities') return json(LEGAL_ENTITIES)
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

test('реестр исполнения → карточка → перенос срока → подтверждение с должностью контроля', async ({
  page,
}) => {
  const sent = await mockApi(page)
  await page.goto('/mc/requests')
  await page
    .getByRole('navigation', { name: 'Основное меню' })
    .getByRole('link', { name: 'Реестр исполнения' })
    .click()
  await expect(page).toHaveURL(/\/mc\/risk-actions$/)
  await expect(page.getByRole('region', { name: 'Показатели исполнения' })).toContainText('75')
  await page
    .getByRole('table', { name: 'Реестр исполнения' })
    .getByRole('link', { name: 'M-0001' })
    .click()
  await expect(page).toHaveURL(/\/mc\/risk-actions\/M-0001$/)

  // Перенос срока — с причиной.
  await page.getByRole('button', { name: 'Перенести срок' }).click()
  const reschedule = page.getByRole('dialog', { name: 'Перенос срока M-0001' })
  await reschedule.getByLabel('Новый срок').fill('2026-12-15')
  await reschedule.getByLabel('Причина переноса').fill('Поставка оборудования')
  await reschedule.getByRole('button', { name: 'Перенести' }).click()
  await expect(reschedule).toBeHidden()
  const due = page.getByRole('region', { name: 'Сроки и переносы' })
  await expect(due).toContainText('Поставка оборудования')
  await expect(due).toContainText('15.12.2026')

  // «Выполнено», затем «Подтверждено» — только с должностью контроля.
  const statusGroup = page.getByRole('group', { name: 'Сменить статус' })
  await statusGroup.getByRole('button', { name: 'Выполнено' }).click()
  const done = page.getByRole('dialog', { name: 'M-0001: «В работе» → «Выполнено»' })
  await done.getByRole('button', { name: 'Перевести' }).click()
  await expect(done).toBeHidden()

  await statusGroup.getByRole('button', { name: 'Подтверждено' }).click()
  const confirm = page.getByRole('dialog', { name: 'M-0001: «Выполнено» → «Подтверждено»' })
  await confirm.getByRole('button', { name: 'Перевести' }).click()
  await expect(
    confirm.getByText('Выберите должность контроля: подтверждение обязательно'),
  ).toBeVisible()
  await confirm.getByLabel('Должность контроля').selectOption(GD.key)
  await confirm.getByRole('button', { name: 'Перевести' }).click()
  await expect(confirm).toBeHidden()
  await expect(page.getByText(/Подтверждено .* контролем/)).toBeVisible()

  const statusCalls = sent.filter((s) => s.path === '/risk/actions/M-0001/status')
  expect(statusCalls.map((s) => s.body)).toEqual([
    { status: 'done', due_fact: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
    { status: 'confirmed', control_position_key: GD.key },
  ])
  expect(sent.find((s) => s.path === '/risk/actions/M-0001/reschedule')?.body).toEqual({
    due_plan: '2026-12-15',
    reason: 'Поставка оборудования',
  })
})
