import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  addAssessment,
  patchRisk,
  RMK,
  type RiskAssessment,
  type RiskCard,
} from '../../../api/riskMatrix'
import { Button, Card, Input, Modal, Select, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { AssessmentFields } from './AssessmentFields'
import { assessmentSchema, toAssessmentIn, type AssessmentValues } from './forms'
import { CHANNEL_LABELS, dash, dateRu, dateTimeRu, LEVELS, PROBABILITIES } from './model'
import { useRiskReadOnly } from './readOnly'
import { ErrorLine, ZoneChip } from './shared'
import styles from './Risk.module.css'

/** Вкладка «Оценка и история» (FR-R-04, FR-R-05). */
export function AssessmentTab({
  card,
  reassessing,
  onReassess,
}: {
  card: RiskCard
  reassessing: boolean
  onReassess: (open: boolean) => void
}) {
  const locked = useRiskReadOnly(card)
  const current = card.current
  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Текущая и целевая оценка">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Текущая оценка</h3>
            {locked ? null : (
              <Button variant="secondary" onClick={() => onReassess(true)}>
                Переоценить
              </Button>
            )}
          </div>
          <div className={styles.assess}>
            <span>текущая</span>
            <ZoneChip code={current?.priority_code} zone={current?.zone_code} />
            <span aria-hidden="true">→</span>
            <span>целевая</span>
            <ZoneChip code={card.target.priority_code} zone={card.target.zone_code} />
            {card.target.due ? <span>до {dateRu(card.target.due)}</span> : null}
          </div>
          {current ? (
            <p className={styles.meta}>
              Балл {current.score} · уровень {current.level} · вероятность{' '}
              {current.probability_code} · оценка от {dateRu(current.assessed_at)} по методологии
              версии {dash(current.version_number)}
            </p>
          ) : (
            <p className={styles.meta}>Оценки ещё нет.</p>
          )}
        </section>
      </Card>
      <TargetForm card={card} />
      <Card>
        <section className={styles.section} aria-label="История оценок">
          <h3 className={styles.sectionTitle}>История оценок</h3>
          <div className={styles.scroll}>
            <ResponsiveTable<RiskAssessment>
              id="risk.card.assessments"
              card={{ title: ['date'], summary: ['code', 'score', 'author'] }}
              rows={card.history}
              rowKey={(row) => String(row.id)}
              emptyText="Оценок нет"
              columns={[
                {
                  key: 'date',
                  header: 'Дата',
                  required: true,
                  render: (row) => dateTimeRu(row.assessed_at),
                },
                { key: 'author', header: 'Автор', render: (row) => dash(row.assessed_by) },
                {
                  key: 'version',
                  header: 'Версия методологии',
                  render: (row) => dash(row.version_number),
                },
                { key: 'channel', header: 'Канал', render: (row) => CHANNEL_LABELS[row.channel] },
                {
                  key: 'types',
                  header: 'Последствия',
                  render: (row) => dash(row.consequence_codes.join(', ')),
                },
                {
                  key: 'code',
                  header: 'Код',
                  render: (row) => <ZoneChip code={row.priority_code} zone={row.zone_code} />,
                },
                { key: 'score', header: 'Балл', numeric: true, render: (row) => row.score },
                {
                  key: 'justification',
                  header: 'Обоснование',
                  render: (row) => <span className={styles.clamp}>{dash(row.justification)}</span>,
                },
              ]}
            />
          </div>
        </section>
      </Card>
      {reassessing && !locked ? (
        <ReassessModal card={card} onClose={() => onReassess(false)} />
      ) : null}
    </div>
  )
}

const targetSchema = z.object({
  level: z.string(),
  probability: z.string(),
  due: z
    .string()
    .refine((raw) => raw === '' || /^\d{4}-\d{2}-\d{2}$/.test(raw), 'Дата — ДД.ММ.ГГГГ'),
})
type TargetValues = z.infer<typeof targetSchema>

/** Целевая оценка и срок (FR-R-05): уровень и вероятность после мероприятий. */
function TargetForm({ card }: { card: RiskCard }) {
  const locked = useRiskReadOnly(card)
  const queryClient = useQueryClient()
  const toast = useToast()
  const initial: TargetValues = {
    level: card.target.level ? String(card.target.level) : '',
    probability: card.target.probability_code ?? '',
    due: card.target.due ?? '',
  }
  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<TargetValues>({
    resolver: zodResolver(targetSchema),
    defaultValues: initial,
    values: initial,
  })
  const save = useMutation({
    mutationFn: (values: TargetValues) =>
      patchRisk(card.code, {
        target_level: values.level ? Number(values.level) : null,
        target_probability_code: values.probability || null,
        target_due: values.due || null,
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(RMK.card(card.code), updated)
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show('Целевая оценка сохранена')
    },
  })
  return (
    <Card>
      <form
        className={styles.section}
        aria-label="Целевая оценка"
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <h3 className={styles.sectionTitle}>Целевая оценка</h3>
        <p className={styles.hint}>
          Уровень и вероятность, которых владелец ждёт после мероприятий.
        </p>
        <div className={styles.grid}>
          <Select
            label="Целевой уровень"
            options={[
              { value: '', label: 'Не задан' },
              ...LEVELS.map((l) => ({ value: String(l), label: String(l) })),
            ]}
            disabled={locked}
            {...register('level')}
          />
          <Select
            label="Целевая вероятность"
            options={[
              { value: '', label: 'Не задана' },
              ...PROBABILITIES.map((p) => ({ value: p, label: p })),
            ]}
            disabled={locked}
            {...register('probability')}
          />
          <Input
            label="Срок"
            type="date"
            error={errors.due?.message}
            disabled={locked}
            {...register('due')}
          />
        </div>
        {locked ? null : (
          <div className={styles.toolbar}>
            <Button type="submit" disabled={!isDirty || save.isPending}>
              {save.isPending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
          </div>
        )}
        <ErrorLine error={save.error} />
      </form>
    </Card>
  )
}

/** Переоценка: новая запись истории по активной версии методологии; прежние не меняются. */
function ReassessModal({ card, onClose }: { card: RiskCard; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const form = useForm<AssessmentValues>({
    resolver: zodResolver(assessmentSchema),
    defaultValues: {
      consequence_types: card.consequence_codes,
      level: card.current ? String(card.current.level) : '',
      probability_code: card.current?.probability_code ?? '',
      justification: '',
    },
  })
  const save = useMutation({
    mutationFn: (values: AssessmentValues) => addAssessment(card.code, toAssessmentIn(values)),
    onSuccess: async (assessment) => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show(`Оценка ${card.code}: ${assessment.priority_code}, балл ${assessment.score}`)
      onClose()
    },
  })
  return (
    <Modal
      open
      wide
      title={`Переоценка ${card.code}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-reassess-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить оценку'}
          </Button>
        </>
      }
    >
      <form
        id="risk-reassess-form"
        className={styles.form}
        onSubmit={form.handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <AssessmentFields form={form} />
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}
