import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { errorText } from '../../../api/reference'
import {
  fetchRiskImpact,
  publishRiskDraft,
  RK,
  type RiskImpact,
  type RiskVersion,
} from '../../../api/risk'
import { Button, Chip, Input, Metric, Modal, Table, useToast } from '../../../components'
import { orNull, zoneLabel, zoneTone } from './model'
import { NOTE_MAX, required, text } from './limits'
import styles from './Methodology.module.css'

function useImpact(version: RiskVersion) {
  return useQuery({ queryKey: RK.impact(version.id), queryFn: () => fetchRiskImpact(version.id) })
}

function Counters({ impact }: { impact: RiskImpact }) {
  return (
    <div className={styles.counters} role="group" aria-label="Итоги анализа влияния">
      <Metric label="Оценок рисков" value={impact.total} />
      <Metric label="Меняются" value={impact.changed} />
      <Metric label="Меняют зону" value={impact.zone_changed} />
    </div>
  )
}

const zoneChip = (zone: string | null) => <Chip tone={zoneTone(zone)}>{zoneLabel(zone)}</Chip>

/** Анализ влияния черновика (FR-M-09): «было / стало» по коду, баллу и зоне. */
export function ImpactModal({ version, onClose }: { version: RiskVersion; onClose: () => void }) {
  const impact = useImpact(version)
  return (
    <Modal
      open
      wide
      title={`Анализ влияния: черновик ${version.number}`}
      onClose={onClose}
      actions={<Button onClick={onClose}>Закрыть</Button>}
    >
      {impact.error ? (
        <p role="alert" className={styles.error}>
          {errorText(impact.error)}
        </p>
      ) : null}
      {impact.data ? (
        <div className={styles.section}>
          <Counters impact={impact.data} />
          <Table
            id="risk.methodology.impact"
            scroll
            rowKey={(row) => String(row.risk_id)}
            rows={impact.data.rows}
            emptyText="Оценки рисков не меняются"
            columns={[
              { key: 'risk', header: 'Риск', required: true, render: (row) => row.risk },
              {
                key: 'name',
                header: 'Наименование',
                required: true,
                render: (row) => row.name,
              },
              {
                key: 'code',
                header: 'Код: было → стало',
                render: (row) => `${row.old_code} → ${row.new_code}`,
              },
              {
                key: 'score',
                header: 'Балл',
                numeric: true,
                render: (row) => `${row.old_score} → ${row.new_score}`,
              },
              {
                key: 'zone',
                header: 'Зона: было → стало',
                render: (row) => (
                  <span className={styles.arrow}>
                    {zoneChip(row.old_zone)}→{zoneChip(row.new_zone)}
                  </span>
                ),
              },
            ]}
          />
        </div>
      ) : impact.isLoading ? (
        <p className={styles.meta}>Пересчитываем оценки по черновику…</p>
      ) : null}
    </Modal>
  )
}

const publishSchema = z.object({
  comment: required('Укажите комментарий к публикации', NOTE_MAX),
  protocol_ref: text(NOTE_MAX),
  number: z
    .string()
    .max(20, 'Номер — не длиннее 20 символов')
    .regex(/^\s*(\d+\.\d+)?\s*$/, 'Номер в формате «1.1»'),
})
type PublishValues = z.infer<typeof publishSchema>

/** Публикация черновика: комментарий обязателен, протокол и номер — по желанию (FR-M-10). */
export function PublishModal({
  version,
  onClose,
  onPublished,
}: {
  version: RiskVersion
  onClose: () => void
  onPublished: (published: RiskVersion) => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const impact = useImpact(version)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<PublishValues>({
    resolver: zodResolver(publishSchema),
    defaultValues: { comment: '', protocol_ref: '', number: '' },
  })
  const publish = useMutation({
    mutationFn: (values: PublishValues) =>
      publishRiskDraft(version.id, {
        comment: values.comment.trim(),
        protocol_ref: orNull(values.protocol_ref),
        number: orNull(values.number),
      }),
    onSuccess: async (published) => {
      queryClient.setQueryData(RK.version(published.id), published)
      // Прежняя опубликованная версия ушла в архив — перечитываем всё по методологии.
      await queryClient.invalidateQueries({ queryKey: RK.methodology })
      toast.show(`Версия ${published.number} опубликована`)
      onPublished(published)
    },
  })
  return (
    <Modal
      open
      title={`Публикация черновика ${version.number}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-publish-form" disabled={publish.isPending}>
            {publish.isPending ? 'Публикуем…' : 'Опубликовать'}
          </Button>
        </>
      }
    >
      <form
        id="risk-publish-form"
        className={styles.form}
        onSubmit={handleSubmit((values) => publish.mutate(values))}
        noValidate
      >
        <p className={styles.hint}>
          Активная версия уйдёт в архив. Рискам, у которых меняется балл или зона, добавится оценка
          «пересчёт по методологии»; прежние оценки не меняются.
        </p>
        {impact.data ? (
          <p className={styles.text} role="status">
            Анализ влияния: оценок {impact.data.total}, меняются {impact.data.changed}, меняют зону{' '}
            {impact.data.zone_changed}.
          </p>
        ) : impact.error ? (
          <p role="alert" className={styles.error}>
            {errorText(impact.error)}
          </p>
        ) : (
          <p className={styles.meta}>Считаем влияние…</p>
        )}
        <Input label="Комментарий" error={errors.comment?.message} {...register('comment')} />
        <Input
          label="Ссылка на протокол комитета"
          error={errors.protocol_ref?.message}
          {...register('protocol_ref')}
        />
        <Input
          label="Номер версии"
          placeholder="по умолчанию — следующий минорный"
          error={errors.number?.message}
          {...register('number')}
        />
        {publish.error ? (
          <p role="alert" className={styles.error}>
            {errorText(publish.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
