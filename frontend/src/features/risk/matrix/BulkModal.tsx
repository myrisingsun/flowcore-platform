import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../../api/client'
import {
  bulkRisks,
  fetchMeetings,
  fetchRecords,
  RMK,
  type RiskBulk,
  type RiskLegalEntity,
} from '../../../api/riskMatrix'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../../components'
import { dateRu, orNull, ROLE_HINT, statusKindOf } from './model'
import { ErrorLine, Loading } from './shared'
import { useDictionary, useLegalEntities } from './hooks'
import styles from './Risk.module.css'

export type BulkOp = 'owner' | 'status' | 'entities'

const TITLES: Record<BulkOp, string> = {
  owner: 'Смена владельца',
  status: 'Смена статуса',
  entities: 'Применимость к юрлицам',
}

const schema = z.object({
  owner_text: z.string().max(2000, 'Не длиннее 2 000 символов'),
  status_id: z.string(),
  status_reason: z.string().max(2000, 'Не длиннее 2 000 символов'),
  decision: z.string(),
  legal_entity_ids: z.array(z.string()),
})
type BulkValues = z.infer<typeof schema>

/** Массовая операция над выбранными рисками (FR-R-12): одна транзакция, 422 — ошибки по кодам. */
export function BulkModal({
  op,
  codes,
  onClose,
  onDone,
  title,
  entities: known = [],
  entityIds = [],
}: {
  op: BulkOp
  codes: string[]
  onClose: () => void
  onDone: () => void
  /** Заголовок окна (по умолчанию — операция и число выбранных) */
  title?: string
  /** Юрлица, уже известные экрану (карточка риска), и текущие отметки */
  entities?: RiskLegalEntity[]
  entityIds?: number[]
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const statuses = useDictionary('risk_statuses')
  const entities = useLegalEntities(known)
  const meetings = useQuery({
    queryKey: RMK.meetings,
    queryFn: fetchMeetings,
    enabled: op === 'status',
  })
  // Запись K-NNN принадлежит одному риску: выбирать её можно, только если риск один.
  const single = codes.length === 1
  const records = useQuery({
    queryKey: RMK.records,
    queryFn: fetchRecords,
    enabled: op === 'status' && single,
  })
  // Правила зависят от операции: проверяем только её поля.
  const resolver = zodResolver(
    schema.superRefine((values, ctx) => {
      if (op === 'owner' && !values.owner_text.trim())
        ctx.addIssue({ code: 'custom', path: ['owner_text'], message: 'Укажите владельца' })
      if (op === 'status') {
        if (!values.status_id)
          ctx.addIssue({ code: 'custom', path: ['status_id'], message: 'Выберите статус' })
        const name = statuses.data?.find((s) => String(s.id) === values.status_id)?.name
        if (statusKindOf(name) === 'closed' && !values.status_reason.trim())
          ctx.addIssue({
            code: 'custom',
            path: ['status_reason'],
            message: 'Для статуса «Закрыт» укажите причину закрытия',
          })
      }
    }),
  )
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<BulkValues>({
    resolver,
    defaultValues: {
      owner_text: '',
      status_id: '',
      status_reason: '',
      decision: '',
      legal_entity_ids: entityIds.map(String),
    },
  })
  const statusId = useWatch({ control, name: 'status_id' })
  const statusName = statuses.data?.find((s) => String(s.id) === statusId)?.name
  const kind = statusKindOf(statusName)

  const run = useMutation({
    mutationFn: (values: BulkValues) => {
      const body: RiskBulk = { codes }
      if (op === 'owner') body.owner_text = values.owner_text.trim()
      if (op === 'status') {
        body.status_id = Number(values.status_id)
        body.status_reason = orNull(values.status_reason)
        const [type, value] = values.decision.split(':')
        if (type === 'meeting') body.decision_meeting_id = Number(value)
        if (type === 'record' && single) body.decision_record_code = value
      }
      if (op === 'entities') body.legal_entity_ids = values.legal_entity_ids.map(Number)
      return bulkRisks(body)
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(
        `Изменено рисков: ${result.changed} из ${result.risks}, записей журнала: ${result.journal_entries}`,
      )
      onDone()
    },
  })
  const itemErrors = run.error instanceof ApiError ? run.error.itemErrors : []

  return (
    <Modal
      open
      title={title ?? `${TITLES[op]}: выбрано ${codes.length}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-bulk-form" disabled={run.isPending}>
            {run.isPending ? 'Применяем…' : 'Применить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-bulk-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => run.mutate(values))}
        noValidate
      >
        <p className={styles.meta}>Риски: {codes.join(', ')}</p>
        {op === 'owner' ? (
          <Input
            label="Новый владелец (должность)"
            placeholder={ROLE_HINT}
            error={errors.owner_text?.message}
            {...register('owner_text')}
          />
        ) : null}
        {op === 'status' ? (
          <>
            <Select
              label="Статус"
              options={[{ value: '', label: 'Не выбран' }, ...statuses.options]}
              error={errors.status_id?.message}
              {...register('status_id')}
            />
            {kind === 'accepted' ? (
              <Select
                label={single ? 'Решение комитета' : 'Решение комитета (заседание)'}
                options={[
                  { value: '', label: 'Не указано' },
                  ...(single ? (records.data ?? []) : [])
                    .filter((record) => record.risk_code === codes[0])
                    .map((record) => ({
                      value: `record:${record.code}`,
                      label: `Запись ${record.code}${record.event ? ` · ${record.event}` : ''}`,
                    })),
                  ...(meetings.data ?? []).map((m) => ({
                    value: `meeting:${m.id}`,
                    label: `Заседание ${dateRu(m.meeting_date)}${m.protocol_ref ? ` · ${m.protocol_ref}` : ''}`,
                  })),
                ]}
                {...register('decision')}
              />
            ) : null}
            {kind === 'accepted' ? (
              <p className={styles.hint}>
                Риски вне зелёной зоны принимаются только по решению комитета.
                {single
                  ? null
                  : ' Для нескольких рисков решение — только заседание: запись K-NNN относится к одному риску.'}
              </p>
            ) : null}
            <TextArea
              label={kind === 'closed' ? 'Причина закрытия' : 'Комментарий к статусу'}
              error={errors.status_reason?.message}
              {...register('status_reason')}
            />
          </>
        ) : null}
        {op === 'entities' ? (
          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>Юрлица-исключения</legend>
            <p className={styles.hint}>
              Без отметок риск применим ко всем юрлицам; отмеченные заменят текущий список.
            </p>
            {entities.isLoading ? <Loading /> : null}
            <ErrorLine error={entities.error} />
            <div className={styles.checks}>
              {entities.options.map((entity) => (
                <label key={entity.value} className={styles.switch}>
                  <input type="checkbox" value={entity.value} {...register('legal_entity_ids')} />
                  {entity.label}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        {itemErrors.length > 0 ? (
          <>
            <p role="alert" className={styles.error}>
              Операция не выполнена, изменения не сохранены:
            </p>
            <ul className={styles.errorList} aria-label="Ошибки по рискам">
              {itemErrors.map((item) => (
                <li key={`${item.code}-${item.message}`}>
                  {item.code}: {item.message}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <ErrorLine error={run.error} />
        )}
      </form>
    </Modal>
  )
}
