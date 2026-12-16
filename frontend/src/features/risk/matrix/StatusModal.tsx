import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import {
  fetchMeetings,
  patchRisk,
  RMK,
  type RiskCard,
  type RiskPatch,
} from '../../../api/riskMatrix'
import { Button, Modal, Select, TextArea, useToast } from '../../../components'
import { acceptanceNeedsDecision, dateRu, orNull, statusKindOf, zoneLabel } from './model'
import { ErrorLine, Loading } from './shared'
import { useDictionary } from './hooks'
import styles from './Risk.module.css'

export const DECISION_REQUIRED =
  'Для статуса «Принят» вне зелёной зоны укажите решение комитета — запись K-NNN или заседание'
export const CLOSE_REASON_REQUIRED = 'Для статуса «Закрыт» укажите причину закрытия'

const schema = z.object({
  status_id: z.string().min(1, 'Выберите статус'),
  decision: z.string(),
  status_reason: z.string().max(2000, 'Не длиннее 2 000 символов'),
})
type StatusValues = z.infer<typeof schema>

/**
 * Смена статуса (FR-R-06): «Принят» вне зелёной зоны — со ссылкой на решение комитета (запись
 * K-NNN этого риска или заседание), «Закрыт» — с причиной. Отказ сервера (422) — текстом.
 */
export function StatusModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const statuses = useDictionary('risk_statuses')
  // Форма — после загрузки справочника: иначе выпадающий список не покажет текущий статус.
  if (!statuses.data)
    return (
      <Modal open title={`Статус риска ${card.code}`} onClose={onClose}>
        {statuses.error ? <ErrorLine error={statuses.error} /> : <Loading />}
      </Modal>
    )
  return <StatusDialog card={card} onClose={onClose} statuses={statuses} />
}

function StatusDialog({
  card,
  onClose,
  statuses,
}: {
  card: RiskCard
  onClose: () => void
  statuses: ReturnType<typeof useDictionary>
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const meetings = useQuery({ queryKey: RMK.meetings, queryFn: fetchMeetings })
  const zone = card.current?.zone_code ?? null
  const hasDecision = card.decision_record !== null || card.decision_meeting !== null
  const kindOf = (id: string) =>
    statusKindOf(statuses.data?.find((item) => String(item.id) === id)?.name)

  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<StatusValues>({
    resolver: zodResolver(
      schema.superRefine((values, ctx) => {
        const kind = kindOf(values.status_id)
        if (
          kind === 'accepted' &&
          acceptanceNeedsDecision(zone) &&
          !values.decision &&
          !hasDecision
        )
          ctx.addIssue({ code: 'custom', path: ['decision'], message: DECISION_REQUIRED })
        if (kind === 'closed' && !values.status_reason.trim())
          ctx.addIssue({ code: 'custom', path: ['status_reason'], message: CLOSE_REASON_REQUIRED })
      }),
    ),
    defaultValues: {
      status_id: card.status ? String(card.status.id) : '',
      decision: '',
      status_reason: card.status_reason ?? '',
    },
  })
  const kind = kindOf(useWatch({ control, name: 'status_id' }))

  const save = useMutation({
    mutationFn: (values: StatusValues) => {
      const body: RiskPatch = {
        status_id: Number(values.status_id),
        status_reason: orNull(values.status_reason),
      }
      if (kindOf(values.status_id) === 'accepted' && values.decision) {
        const [type, value] = values.decision.split(':')
        if (type === 'record') body.decision_record_code = value
        else body.decision_meeting_id = Number(value)
      }
      return patchRisk(card.code, body)
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(RMK.card(card.code), updated)
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Статус ${updated.code}: ${updated.status?.name ?? '—'}`)
      onClose()
    },
  })

  const decisions = [
    { value: '', label: hasDecision ? 'Оставить текущее решение' : 'Не указано' },
    ...card.committee_records.map((record) => ({
      value: `record:${record.code}`,
      label: `Запись ${record.code}${record.event ? ` · ${record.event}` : ''}`,
    })),
    ...(meetings.data ?? []).map((meeting) => ({
      value: `meeting:${meeting.id}`,
      label: `Заседание ${dateRu(meeting.meeting_date)}${
        meeting.protocol_ref ? ` · ${meeting.protocol_ref}` : ''
      }`,
    })),
  ]

  return (
    <Modal
      open
      title={`Статус риска ${card.code}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-status-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-status-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <p className={styles.meta}>Текущая зона: {card.current ? zoneLabel(zone) : 'нет оценки'}</p>
        <Select
          label="Статус"
          options={[{ value: '', label: 'Не выбран' }, ...statuses.options]}
          error={errors.status_id?.message}
          {...register('status_id')}
        />
        {kind === 'accepted' ? (
          <>
            {acceptanceNeedsDecision(zone) ? (
              <p className={styles.hint}>
                Риск вне зелёной зоны принимается только по решению комитета.
              </p>
            ) : null}
            <Select
              label="Решение комитета"
              options={decisions}
              error={errors.decision?.message}
              {...register('decision')}
            />
          </>
        ) : null}
        <TextArea
          label={kind === 'closed' ? 'Причина закрытия' : 'Комментарий к статусу'}
          error={errors.status_reason?.message}
          {...register('status_reason')}
        />
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}
