import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  fetchItHistory,
  fetchItSystems,
  IK,
  itLevelOf,
  itSystemsOf,
  saveIt,
  type ItAssessment,
  type ItHistoryItem,
  type ItSystemRef,
  type ProcessIt,
} from '../../api/it'
import { PK, type Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, useToast } from '../../components'
import { cx } from '../../components/cx'
import { fmtAssessedAt } from '../maturity/levels'
import mStyles from '../maturity/Maturity.module.css'
import { useCanWrite } from '../requests/useCanWrite'
import { ItChip } from './ItChip'
import { useItLevels } from './levels'
import { LevelBadge, MethodologyButton } from './Methodology'
import metStyles from './Methodology.module.css'
import { SystemPicker } from './SystemPicker'
import styles from './It.module.css'

const itSchema = z.object({
  automation: z.string().regex(/^[1-5]$/, 'Выберите уровень'),
  comment: z.string().max(2000, 'Не более 2000 символов'),
  systems: z.array(z.number()),
})
type ItValues = z.infer<typeof itSchema>

const newestFirst = <T extends { assessed_at: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => b.assessed_at.localeCompare(a.assessed_at))

function Byline({ item }: { item: Pick<ItAssessment, 'assessed_by' | 'assessed_at'> }) {
  return (
    <span className={mStyles.muted}>
      {[item.assessed_by, fmtAssessedAt(item.assessed_at)].filter(Boolean).join(' · ')}
    </span>
  )
}

export function SystemNames({ systems }: { systems: readonly ItSystemRef[] }) {
  if (systems.length === 0) return <span className={mStyles.muted}>Системы не указаны</span>
  return <span className={styles.systems}>{systems.map((s) => s.name).join(', ')}</span>
}

function ItForm({ number, current }: { number: string; current: ItAssessment | null }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const commentId = useId()
  const legendId = useId()
  const { levels } = useItLevels()
  const systems = useQuery({ queryKey: IK.systems, queryFn: fetchItSystems })
  const currentIds = (current?.systems ?? []).map((s) => s.id)
  // активные системы контура; уже выбранные неактивные остаются в списке, чтобы их можно было снять
  const options = (systems.data ?? []).filter((s) => s.is_active || currentIds.includes(s.id))
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isDirty },
  } = useForm<ItValues>({
    resolver: zodResolver(itSchema),
    defaultValues: {
      automation: current ? String(current.automation) : '',
      comment: current?.comment ?? '',
      systems: currentIds,
    },
  })

  const save = useMutation({
    mutationFn: (values: ItValues) =>
      saveIt(number, {
        automation: Number(values.automation),
        comment: values.comment.trim() || null,
        it_system_ids: values.systems,
      }),
    onSuccess: async () => {
      // колонка «ИТ» перечня, история, паутинка ИТ-зрелости и «где используется» в справочнике
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PK.tree }),
        queryClient.invalidateQueries({ queryKey: IK.all }),
      ])
      toast.show('ИТ-оценка сохранена')
    },
  })

  // уровни — слева, системы и комментарий — справа (на широком экране, спринт 34)
  return (
    <form
      className={styles.itForm}
      aria-label="ИТ-оценка"
      onSubmit={handleSubmit((values) => save.mutate(values))}
      noValidate
    >
      <fieldset
        className={metStyles.options}
        role="radiogroup"
        aria-labelledby={legendId}
        aria-invalid={errors.automation ? true : undefined}
      >
        <div className={metStyles.optionsHead}>
          <span id={legendId} className={metStyles.optionsLabel}>
            Уровень автоматизации
          </span>
          <MethodologyButton variant="text" />
        </div>
        {levels.map((item) => (
          <label key={item.level} className={metStyles.option} data-zone={item.zone}>
            <input
              type="radio"
              className={metStyles.radio}
              value={String(item.level)}
              aria-label={`${item.level} ${item.name}`}
              {...register('automation')}
            />
            <LevelBadge level={item.level} zone={item.zone} />
            <span className={metStyles.optionTitle}>
              {item.name}
              <span className={metStyles.optionZone}>{item.zone_name}</span>
            </span>
            <span className={metStyles.optionText}>{item.description}</span>
            <span className={metStyles.optionSystems}>Наличие систем: {item.systems}</span>
          </label>
        ))}
        {errors.automation ? (
          <span role="alert" className={mStyles.error}>
            {errors.automation.message}
          </span>
        ) : null}
      </fieldset>
      <div className={styles.itFormSide}>
        <Controller
          control={control}
          name="systems"
          render={({ field }) => (
            <SystemPicker options={options} value={field.value} onChange={field.onChange} />
          )}
        />
        <div className={mStyles.field}>
          <label htmlFor={commentId} className={mStyles.fieldLabel}>
            Комментарий к ИТ-оценке
          </label>
          <textarea
            id={commentId}
            rows={2}
            className={mStyles.textarea}
            placeholder="Что автоматизировано и чего не хватает"
            aria-invalid={errors.comment ? true : undefined}
            {...register('comment')}
          />
          {errors.comment ? (
            <span role="alert" className={mStyles.error}>
              {errors.comment.message}
            </span>
          ) : null}
        </div>
        {save.error ? (
          <p role="alert" className={mStyles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
        <div>
          <Button type="submit" disabled={!isDirty || save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить ИТ-оценку'}
          </Button>
        </div>
      </div>
    </form>
  )
}

/** Сколько последних оценок видно в истории, остальные — по «Показать все». */
const HISTORY_SHOWN = 3

function History({ items }: { items: readonly ItHistoryItem[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, HISTORY_SHOWN)
  return (
    <section aria-label="История ИТ-оценок" className={mStyles.history}>
      <span className="label">История ИТ-оценок</span>
      {items.length === 0 ? (
        <p className={mStyles.muted}>ИТ-оценок ещё не было</p>
      ) : (
        <ol className={mStyles.historyList}>
          {shown.map((item) => (
            <li key={`${item.assessed_at}-${item.automation}`} className={mStyles.historyItem}>
              <div className={mStyles.historyHead}>
                <ItChip level={item.automation} name={item.automation_name} />
                <Byline item={item} />
              </div>
              {item.comment ? <p className={mStyles.comment}>{item.comment}</p> : null}
            </li>
          ))}
        </ol>
      )}
      {items.length > HISTORY_SHOWN ? (
        <div>
          <Button variant="text" onClick={() => setAll((v) => !v)} aria-expanded={all}>
            {all ? 'Свернуть' : `Показать все (${items.length})`}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

/**
 * Блок «ИТ-обеспечение» в карточке процесса; для admin/calc_user — форма и история. Текущая
 * оценка с историей и форма — рядом (спринт 34), на телефоне — друг под другом.
 */
export function ItBlock({
  process,
  editable,
}: {
  process: Process & ProcessIt
  /** режим правки карточки (ADR-40): форма ИТ-оценки */
  editable: boolean
}) {
  const canWrite = useCanWrite()
  const history = useQuery({
    queryKey: IK.history(process.number),
    queryFn: () => fetchItHistory(process.number),
  })
  const items = newestFirst(history.data ?? [])
  // Текущий набор систем — только в процессе (в истории его нет).
  const systems = itSystemsOf(process)
  const latest = items[0] ?? null
  const current: ItAssessment | null = latest ? { ...latest, systems } : null
  const level = current?.automation ?? itLevelOf(process)

  return (
    <section className={mStyles.block} aria-label="ИТ-обеспечение">
      <div className={cx(mStyles.assess, editable ? mStyles.assessWide : mStyles.assessRead)}>
        <div className={mStyles.assessCurrent}>
          <div className={mStyles.current}>
            <ItChip level={level} name={current?.automation_name} />
            {current ? <Byline item={current} /> : null}
          </div>
          <SystemNames systems={systems} />
          {current?.comment ? <p className={mStyles.comment}>{current.comment}</p> : null}
          {history.error ? <p className={mStyles.error}>{errorText(history.error)}</p> : null}
        </div>
        {/* форма — только в правке; история — admin и пользователю и в просмотре */}
        {editable && !history.isLoading ? (
          <div className={mStyles.assessForm}>
            <ItForm
              key={current ? `${current.assessed_at}-${current.automation}` : 'none'}
              number={process.number}
              current={current}
            />
          </div>
        ) : null}
        {canWrite && !history.isLoading ? (
          <div className={mStyles.assessHistory}>
            <History items={items} />
          </div>
        ) : null}
      </div>
    </section>
  )
}
