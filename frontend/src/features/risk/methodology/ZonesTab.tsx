import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { putRiskDraftSection, type RiskVersion, type RiskZoneIn } from '../../../api/risk'
import { Chip, Input } from '../../../components'
import { rowsOf, show, useDraftSave } from './draft'
import { orNull, ROLE_HINT, zoneLabel, zoneTone } from './model'
import { FieldErrors, SectionForm } from './shared'
import { list, NAME_MAX, required, text } from './limits'
import styles from './Methodology.module.css'

const TEXTS = [
  ['strategy', 'Стратегия'],
  ['owner_actions', 'Действия владельца'],
] as const

const LINES = [
  ['report_period', 'Периодичность отчёта'],
  ['escalation_to', 'Эскалация — кому'],
  ['escalation_term', 'Эскалация — срок'],
] as const

const FLAGS = [
  ['requires_plan', 'Обязателен план мероприятий'],
  ['requires_deadline', 'Обязателен срок'],
  ['requires_control_confirmation', 'Подтверждение контролем'],
] as const

const schema = z.object({
  items: list(
    z.object({
      name: required('Укажите название зоны'),
      strategy: text(),
      owner_actions: text(),
      report_period: text(),
      escalation_to: text(NAME_MAX),
      escalation_term: text(NAME_MAX),
      requires_plan: z.boolean(),
      requires_deadline: z.boolean(),
      requires_control_confirmation: z.boolean(),
    }),
  ),
})
type Values = z.infer<typeof schema>

/** Зоны: стратегия, действия, периодичность, эскалация, требования к мероприятиям (FR-M-05). */
export function ZonesTab({ version, editable }: { version: RiskVersion; editable: boolean }) {
  const zones = [...version.zones].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    values: {
      items: zones.map((zone) => ({
        name: zone.name,
        strategy: zone.strategy ?? '',
        owner_actions: zone.owner_actions ?? '',
        report_period: zone.report_period ?? '',
        escalation_to: zone.escalation_to ?? '',
        escalation_term: zone.escalation_term ?? '',
        requires_plan: zone.requires_plan ?? false,
        requires_deadline: zone.requires_deadline ?? false,
        requires_control_confirmation: zone.requires_control_confirmation ?? false,
      })),
    },
  })
  const save = useDraftSave<RiskZoneIn[]>(
    version,
    (id, body) => putRiskDraftSection(id, 'zones', body),
    'Зоны сохранены',
  )
  const submit = handleSubmit((values) =>
    save.mutate(
      zones.map((zone, i) => {
        const v = values.items[i]
        return {
          code: zone.code,
          color: zone.color ?? null,
          sort: zone.sort ?? i,
          name: v.name.trim(),
          strategy: orNull(v.strategy),
          owner_actions: orNull(v.owner_actions),
          report_period: orNull(v.report_period),
          escalation_to: orNull(v.escalation_to),
          escalation_term: orNull(v.escalation_term),
          requires_plan: v.requires_plan,
          requires_deadline: v.requires_deadline,
          requires_control_confirmation: v.requires_control_confirmation,
        }
      }),
    ),
  )
  const rowErrors = rowsOf(errors.items)

  return (
    <SectionForm
      title="Зоны"
      hint="Цвет зоны задан дизайн-кодом; зона риска определяется только картой."
      editable={editable}
      onSubmit={submit}
      pending={save.isPending}
      error={save.error}
    >
      <div className={styles.zones}>
        {zones.map((zone, i) => (
          <div key={zone.code} className={styles.zoneBox}>
            <div
              className={styles.zoneCard}
              role="group"
              aria-label={`Зона ${zoneLabel(zone.code)}`}
            >
              <div>
                <Chip tone={zoneTone(zone.code)}>{zoneLabel(zone.code)}</Chip>
              </div>
              {editable ? (
                <>
                  <Input
                    label="Название"
                    error={rowErrors[i]?.name?.message}
                    {...register(`items.${i}.name`)}
                  />
                  {TEXTS.map(([field, label]) => (
                    <label key={field} className={styles.field}>
                      <span className={styles.fieldLabel}>{label}</span>
                      <textarea className={styles.textarea} {...register(`items.${i}.${field}`)} />
                    </label>
                  ))}
                  {LINES.map(([field, label]) => (
                    <Input
                      key={field}
                      label={label}
                      placeholder={field === 'escalation_to' ? ROLE_HINT : undefined}
                      title={field === 'escalation_to' ? ROLE_HINT : undefined}
                      {...register(`items.${i}.${field}`)}
                    />
                  ))}
                  <div className={styles.flags}>
                    {FLAGS.map(([field, label]) => (
                      <label key={field} className={styles.switch}>
                        <input type="checkbox" {...register(`items.${i}.${field}`)} />
                        {label}
                      </label>
                    ))}
                  </div>
                </>
              ) : (
                <dl className={styles.fields}>
                  <dt>Название</dt>
                  <dd>{zone.name}</dd>
                  {[...TEXTS, ...LINES].map(([field, label]) => (
                    <FieldRow key={field} label={label} value={zone[field]} />
                  ))}
                  <dt>Требования</dt>
                  <dd>
                    {FLAGS.filter(([field]) => zone[field])
                      .map(([, label]) => label)
                      .join('; ') || 'Нет'}
                  </dd>
                </dl>
              )}
            </div>
          </div>
        ))}
      </div>
      <FieldErrors messages={rowErrors.map((e) => e?.name?.message)} />
    </SectionForm>
  )
}

function FieldRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{show(value)}</dd>
    </>
  )
}
