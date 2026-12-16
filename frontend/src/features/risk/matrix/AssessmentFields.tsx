import { useQuery } from '@tanstack/react-query'
import { useWatch, type UseFormReturn } from 'react-hook-form'
import { fetchHints, RMK } from '../../../api/riskMatrix'
import { Select, TextArea } from '../../../components'
import { formatRub } from '../methodology/model'
import { ErrorLine, Loading, ZoneChip } from './shared'
import type { AssessmentValues } from './forms'
import styles from './Risk.module.css'

/**
 * Типы последствий, уровень с подсказкой критериев по отмеченным типам, вероятность с
 * определением; код, балл и зона — на лету по активной методологии (GET /assessment-hints).
 * Форма родителя содержит поля AssessmentValues на верхнем уровне.
 */
export function AssessmentFields({ form }: { form: UseFormReturn<AssessmentValues> }) {
  const {
    register,
    control,
    formState: { errors },
  } = form
  const types = useWatch({ control, name: 'consequence_types' })
  const levelRaw = useWatch({ control, name: 'level' })
  const probability = useWatch({ control, name: 'probability_code' })
  const level = /^[1-5]$/.test(levelRaw) ? Number(levelRaw) : null
  const prob = /^[A-E]$/.test(probability) ? probability : null

  const hints = useQuery({
    queryKey: RMK.hints(null, null),
    queryFn: () => fetchHints(null, null),
    staleTime: 60_000,
  })
  const preview = useQuery({
    queryKey: RMK.hints(level, prob),
    queryFn: () => fetchHints(level, prob),
    enabled: level !== null && prob !== null,
    staleTime: 60_000,
  })

  if (hints.isLoading) return <Loading text="Загружаем методологию…" />
  if (hints.error || !hints.data) return <ErrorLine error={hints.error} />
  const data = hints.data
  const levelHint = data.levels.find((item) => item.level === level)
  const criteria = (levelHint?.criteria ?? []).filter((c) => types.includes(c.type_code))
  const fin = data.fin_thresholds.find((item) => item.level === level)
  const probHint = data.probability.find((item) => item.code === prob)
  const result = level !== null && prob !== null ? preview.data?.preview : null
  const typeName = (code: string) => data.types.find((t) => t.code === code)?.name ?? code

  return (
    <div className={styles.form}>
      <p className={styles.meta}>Оценка по методологии версии {data.version_number}</p>
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Типы последствий</legend>
        <div className={styles.checks}>
          {data.types.map((type) => (
            <label key={type.code} className={styles.switch}>
              <input type="checkbox" value={type.code} {...register('consequence_types')} />
              {type.name}
            </label>
          ))}
        </div>
        {errors.consequence_types ? (
          <span role="alert" className={styles.error}>
            {errors.consequence_types.message}
          </span>
        ) : null}
      </fieldset>

      <div className={styles.grid}>
        <Select
          label="Уровень последствий"
          options={[
            { value: '', label: 'Не выбран' },
            ...data.levels.map((item) => ({
              value: String(item.level),
              label: `${item.level} — ${item.name}`,
            })),
          ]}
          error={errors.level?.message}
          {...register('level')}
        />
        <Select
          label="Вероятность"
          options={[
            { value: '', label: 'Не выбрана' },
            ...data.probability.map((item) => ({
              value: item.code,
              label: `${item.code} — ранг ${item.rank}`,
            })),
          ]}
          error={errors.probability_code?.message}
          {...register('probability_code')}
        />
      </div>

      {level !== null ? (
        <div className={styles.hintBox} aria-label="Критерии уровня">
          <strong>Критерии уровня {level}</strong>
          {criteria.length > 0 ? (
            <ul>
              {criteria.map((item) => (
                <li key={item.type_code}>
                  {typeName(item.type_code)}: {item.text}
                </li>
              ))}
            </ul>
          ) : (
            <span className={styles.meta}>Отметьте типы последствий — покажем их критерии.</span>
          )}
          {fin && types.includes('ФИН') ? (
            <span>
              Порог ФИН: {fin.text ?? `от ${formatRub(fin.min_rub)} до ${formatRub(fin.max_rub)}`}
            </span>
          ) : null}
        </div>
      ) : null}

      {probHint ? (
        <div className={styles.hintBox} aria-label="Определение вероятности">
          <strong>
            Вероятность {probHint.code} (ранг {probHint.rank})
          </strong>
          <span>{probHint.definition ?? 'Определение не задано'}</span>
          {probHint.application_rule ? (
            <span className={styles.meta}>{probHint.application_rule}</span>
          ) : null}
        </div>
      ) : null}

      <div className={styles.preview} role="status" aria-label="Результат оценки">
        <span className={styles.fieldLabel}>Результат</span>
        {result ? (
          <>
            <ZoneChip code={result.priority_code} zone={result.zone_code} />
            <span>балл {result.score}</span>
          </>
        ) : level !== null && prob !== null && preview.isFetching ? (
          <span className={styles.meta}>Считаем…</span>
        ) : (
          <span className={styles.meta}>Выберите уровень и вероятность</span>
        )}
      </div>
      <ErrorLine error={preview.error} />

      <TextArea
        label="Обоснование"
        error={errors.justification?.message}
        {...register('justification')}
      />
    </div>
  )
}
