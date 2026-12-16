import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  fetchNotifications,
  fetchNotificationSettings,
  putNotificationSettings,
  RAK,
  runNotifications,
  type RiskNotificationRun,
  type RiskNotificationSettings,
} from '../../../api/riskActions'
import { Button, Card, Input, Select, useToast } from '../../../components'
import { dateRu, dateTimeRu } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { WEEKDAYS } from './model'
import { FeedPanel } from './NotificationBell'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Уведомления'

/** Уведомления модуля рисков (FR-A-09): лента, настройки, «Сформировать сейчас». */
export function NotificationsPage() {
  return (
    <RiskGate title={TITLE}>
      <Notifications />
    </RiskGate>
  )
}

function Notifications() {
  const canEdit = useCanEdit()
  const settings = useQuery({ queryKey: RAK.settings, queryFn: fetchNotificationSettings })
  const feed = useQuery({ queryKey: RAK.feed, queryFn: fetchNotifications })
  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE} />
      <p className={matrixStyles.hint}>
        Уведомления — в сервисе: лента и журнал. По расписанию дайджест формируется раз в неделю,
        напоминания — за заданное число дней до срока.
      </p>
      <Card>
        <section className={matrixStyles.section} aria-label="Настройки уведомлений">
          <h3 className={matrixStyles.sectionTitle}>Настройки</h3>
          <ErrorLine error={settings.error} />
          {settings.isLoading ? <Loading /> : null}
          {settings.data ? <SettingsForm settings={settings.data} /> : null}
        </section>
      </Card>
      {canEdit ? <RunCard /> : null}
      <Card>
        <section className={matrixStyles.section} aria-label="Лента">
          <h3 className={matrixStyles.sectionTitle}>Лента</h3>
          {feed.isLoading ? <Loading /> : null}
          <FeedPanel
            items={feed.data?.items ?? []}
            unread={feed.data?.unread ?? 0}
            error={feed.error}
          />
        </section>
      </Card>
    </div>
  )
}

const settingsSchema = z.object({
  reminder_days: z
    .string()
    .regex(/^\d+$/, 'Целое число дней')
    .refine((raw) => Number(raw) >= 1 && Number(raw) <= 60, 'От 1 до 60 дней'),
  digest_weekday: z.string().regex(/^[1-7]$/, 'Выберите день недели'),
})
type SettingsValues = z.infer<typeof settingsSchema>

function SettingsForm({ settings }: { settings: RiskNotificationSettings }) {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const toast = useToast()
  const initial: SettingsValues = {
    reminder_days: String(settings.reminder_days),
    digest_weekday: String(settings.digest_weekday),
  }
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<SettingsValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: initial,
    values: initial,
  })
  const save = useMutation({
    mutationFn: (values: SettingsValues) =>
      putNotificationSettings({
        reminder_days: Number(values.reminder_days),
        digest_weekday: Number(values.digest_weekday),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(RAK.settings, saved)
      toast.show('Настройки уведомлений сохранены')
    },
  })
  return (
    <form
      className={matrixStyles.form}
      onSubmit={handleSubmit((values) => save.mutate(values))}
      noValidate
    >
      <div className={matrixStyles.grid}>
        <Input
          label="Напоминание за, дней до срока"
          inputMode="numeric"
          unit="дн."
          error={errors.reminder_days?.message}
          disabled={!canEdit}
          {...register('reminder_days')}
        />
        <Select
          label="День еженедельного дайджеста"
          options={WEEKDAYS.map((label, i) => ({ value: String(i + 1), label }))}
          error={errors.digest_weekday?.message}
          disabled={!canEdit}
          {...register('digest_weekday')}
        />
      </div>
      {settings.updated_at ? (
        <p className={matrixStyles.meta}>Изменены {dateTimeRu(settings.updated_at)}</p>
      ) : null}
      {canEdit ? (
        <div className={matrixStyles.toolbar}>
          <Button type="submit" disabled={!isDirty || save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </div>
      ) : null}
      <ErrorLine error={save.error} />
    </form>
  )
}

function RunCard() {
  const queryClient = useQueryClient()
  const [digest, setDigest] = useState(true)
  const [result, setResult] = useState<RiskNotificationRun | null>(null)
  const run = useMutation({
    mutationFn: () => runNotifications(digest),
    onSuccess: async (data) => {
      setResult(data)
      await queryClient.invalidateQueries({ queryKey: RAK.notifications })
    },
  })
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Сформировать сейчас">
        <h3 className={matrixStyles.sectionTitle}>Сформировать сейчас</h3>
        <p className={matrixStyles.hint}>
          Напоминания по мерам со сроком в ближайшие дни и (по отметке) дайджест недели: просрочено,
          срок в течение 7 дней, ждёт подтверждения. Дайджест — один на неделю, повторное
          формирование его обновляет.
        </p>
        <div className={matrixStyles.toolbar}>
          <label className={matrixStyles.switch}>
            <input
              type="checkbox"
              checked={digest}
              onChange={(event) => setDigest(event.target.checked)}
            />
            Включая дайджест недели
          </label>
          <Button variant="secondary" disabled={run.isPending} onClick={() => run.mutate()}>
            {run.isPending ? 'Формируем…' : 'Сформировать сейчас'}
          </Button>
        </div>
        <ErrorLine error={run.error} />
        {result ? (
          <p className={matrixStyles.text} role="status">
            На {dateRu(result.on)}: напоминаний создано {result.reminders_created}
            {result.digest
              ? `; дайджест ${result.digest.created ? 'создан' : 'обновлён'} — просрочено ${result.digest.overdue}, срок скоро ${result.digest.due_soon}, ждут подтверждения ${result.digest.awaiting_confirmation}`
              : ''}
            .
          </p>
        ) : null}
      </section>
    </Card>
  )
}
