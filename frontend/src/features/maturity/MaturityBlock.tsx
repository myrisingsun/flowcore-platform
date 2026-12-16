import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { fetchMaturityHistory, MK, saveMaturity, type Assessment } from '../../api/maturity'
import { maturityOf, PK, type Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Select, useToast } from '../../components'
import { cx } from '../../components/cx'
import { useCanWrite } from '../requests/useCanWrite'
import { fmtAssessedAt, LEVEL_HINTS, useMaturityLevels } from './levels'
import { MaturityChip } from './MaturityChip'
import styles from './Maturity.module.css'

const assessmentSchema = z.object({
  level: z.string().regex(/^[0-5]$/, 'Выберите уровень'),
  comment: z.string().max(2000, 'Не более 2000 символов'),
})
type AssessmentValues = z.infer<typeof assessmentSchema>

/** Последняя оценка — первая по времени (порядок ответа сервера не важен). */
const newestFirst = (items: readonly Assessment[]) =>
  [...items].sort((a, b) => b.assessed_at.localeCompare(a.assessed_at))

function Byline({ item }: { item: Assessment }) {
  return (
    <span className={styles.muted}>
      {[item.assessed_by, fmtAssessedAt(item.assessed_at)].filter(Boolean).join(' · ')}
    </span>
  )
}

function AssessmentForm({ number, current }: { number: string; current: Assessment | null }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const commentId = useId()
  const hintId = useId()
  const { levels } = useMaturityLevels()
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isDirty },
  } = useForm<AssessmentValues>({
    resolver: zodResolver(assessmentSchema),
    defaultValues: {
      level: current ? String(current.level) : '',
      comment: current?.comment ?? '',
    },
  })
  const level = useWatch({ control, name: 'level' })

  const save = useMutation({
    mutationFn: (values: AssessmentValues) =>
      saveMaturity(number, {
        level: Number(values.level),
        comment: values.comment.trim() || null,
      }),
    onSuccess: async () => {
      // перечень/дерево (колонка «Зрелость»), история в панели и паутинка раздела «Анализ»
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PK.tree }),
        queryClient.invalidateQueries({ queryKey: MK.all }),
      ])
      toast.show('Оценка сохранена')
    },
  })

  return (
    <form
      className={styles.form}
      aria-label="Оценка зрелости"
      onSubmit={handleSubmit((values) => save.mutate(values))}
      noValidate
    >
      <Select
        label="Уровень зрелости"
        aria-describedby={hintId}
        options={[
          { value: '', label: 'Выберите уровень' },
          ...levels.map((item) => ({
            value: String(item.level),
            label: `${item.level} — ${item.name}`,
          })),
        ]}
        error={errors.level?.message}
        {...register('level')}
      />
      <p id={hintId} className={styles.hint}>
        {level !== ''
          ? LEVEL_HINTS[Number(level)]
          : 'Шкала 0–5: от «не выполняется» до «оптимизируемый».'}
      </p>
      <div className={styles.field}>
        <label htmlFor={commentId} className={styles.fieldLabel}>
          Комментарий
        </label>
        <textarea
          id={commentId}
          rows={3}
          className={styles.textarea}
          placeholder="На чём основана оценка"
          aria-invalid={errors.comment ? true : undefined}
          {...register('comment')}
        />
        {errors.comment ? (
          <span role="alert" className={styles.error}>
            {errors.comment.message}
          </span>
        ) : null}
      </div>
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={!isDirty || save.isPending}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить оценку'}
        </Button>
      </div>
    </form>
  )
}

/** Сколько последних оценок видно в истории, остальные — по «Показать все». */
const HISTORY_SHOWN = 3

function History({ items }: { items: readonly Assessment[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, HISTORY_SHOWN)
  return (
    <section aria-label="История оценок" className={styles.history}>
      <span className="label">История оценок</span>
      {items.length === 0 ? (
        <p className={styles.muted}>Оценок ещё не было</p>
      ) : (
        <ol className={styles.historyList}>
          {shown.map((item) => (
            <li key={`${item.assessed_at}-${item.level}`} className={styles.historyItem}>
              <div className={styles.historyHead}>
                <MaturityChip level={item.level} name={item.level_name} />
                <Byline item={item} />
              </div>
              {item.comment ? <p className={styles.comment}>{item.comment}</p> : null}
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
 * Блок «Зрелость» в карточке процесса: текущая оценка; для admin/calc_user — форма и история.
 * Текущая оценка с историей и форма — рядом (спринт 34), на телефоне — друг под другом.
 */
export function MaturityBlock({
  process,
  editable,
}: {
  process: Process
  /** режим правки карточки (ADR-40): форма оценки */
  editable: boolean
}) {
  const canWrite = useCanWrite()
  const history = useQuery({
    queryKey: MK.history(process.number),
    queryFn: () => fetchMaturityHistory(process.number),
  })
  const items = newestFirst(history.data ?? [])
  const current = items[0] ?? null
  const level = current?.level ?? maturityOf(process)

  return (
    <section className={styles.block} aria-label="Зрелость">
      <div className={cx(styles.assess, !editable && styles.assessRead)}>
        <div className={styles.assessCurrent}>
          <div className={styles.current}>
            <MaturityChip level={level} name={current?.level_name} />
            {current ? <Byline item={current} /> : null}
          </div>
          {current?.comment ? <p className={styles.comment}>{current.comment}</p> : null}
          {history.error ? <p className={styles.error}>{errorText(history.error)}</p> : null}
        </div>
        {/* форма — только в правке; история — admin и пользователю и в просмотре */}
        {editable && !history.isLoading ? (
          <div className={styles.assessForm}>
            {/* key: после сохранения форма подхватывает новую оценку как исходную */}
            <AssessmentForm
              key={current ? `${current.assessed_at}-${current.level}` : 'none'}
              number={process.number}
              current={current}
            />
          </div>
        ) : null}
        {canWrite && !history.isLoading ? (
          <div className={styles.assessHistory}>
            <History items={items} />
          </div>
        ) : null}
      </div>
    </section>
  )
}
