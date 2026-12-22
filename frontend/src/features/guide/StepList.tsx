import { Link } from 'react-router-dom'
import type { ReadinessStep } from '../../api/home'
import { Chip } from '../../components'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { useContour } from '../contour/useContour'
import { TemplateButtons } from '../imports/TemplateButtons'
import { fmtDate } from '../requests/format'
import { useCanEdit } from '../useCanEdit'
import { STEPS, type StepId } from './content'
import styles from './Guide.module.css'

/** У остальных шагов дата может быть датой ручной правки, а не загрузки. */
const UPLOAD_ONLY: StepId[] = ['org', 'fm']

/** Состояние шага словами: цвет метки его только повторяет. */
function stateText({ id, done, updated_at, missing }: ReadinessStep): string {
  const date = updated_at ? ` ${fmtDate(updated_at)}` : ''
  // дата параметров может быть датой начального набора данных — её не показываем
  if (id === 'settings')
    return done ? 'Параметры G01–G09 заданы' : `Не заданы параметры: ${missing.join(', ')}`
  if (id === 'request') return done ? `Расчёт выполнен${date}` : 'Расчёта ещё нет'
  if (!done) return 'Не загружено'
  return `${UPLOAD_ONLY.includes(id) ? 'Загружено' : 'Обновлено'}${date}`
}

/** Шаги заполнения контура; `steps` нет — состояние загружается или не загрузилось. */
export function StepList({ steps }: { steps?: ReadinessStep[] }) {
  const { path, calcEnabled } = useContour()
  const canEdit = useCanEdit()
  const ids =
    steps?.map((step) => step.id) ??
    (Object.keys(STEPS) as StepId[]).filter((id) => calcEnabled || !STEPS[id].calc)
  // гость шаги не выполняет — следующий ему не выделяется
  const next = canEdit ? steps?.find((step) => step.required && !step.done)?.id : undefined

  return (
    <ol className={styles.steps} aria-label="Порядок заполнения">
      {ids.map((id, index) => {
        const { title, required, why, before, tip, to, template, example } = STEPS[id]
        const state = steps?.find((step) => step.id === id)
        const titleId = `guide-step-${id}`
        return (
          <li
            key={id}
            className={cx(styles.step, id === next && styles.next)}
            aria-current={id === next ? 'step' : undefined}
          >
            <span className={cx(styles.number, state?.done && styles.numberDone)}>{index + 1}</span>
            <div className={styles.stepBody}>
              {id === next ? <span className="label">Следующий шаг</span> : null}
              <h4 id={titleId} className={styles.stepTitle}>
                {title}
              </h4>
              <div className={styles.chips}>
                {state ? (
                  <Chip tone={state.done ? 'from_fact' : 'neutral'} className={styles.state}>
                    {stateText(state)}
                  </Chip>
                ) : null}
                <span className={styles.meta}>
                  {(state?.required ?? required) ? 'Обязательно' : 'Необязательно'}
                </span>
              </div>
              <p>{why}</p>
              {before ? (
                <p>
                  <strong>Сначала:</strong> {before}
                </p>
              ) : null}
              {id === 'settings' && canEdit ? (
                <p>
                  Проверьте и базовые значения драйверов: если значение не задано или равно нулю,
                  прирост по должностям этого драйвера может не посчитаться. D17, D19, D20 и D25
                  сервис считает сам, их заполнять не нужно.
                </p>
              ) : null}
              {tip && canEdit ? <p className={styles.meta}>{tip}</p> : null}
              {id === 'settings' && state && !state.done ? (
                <p className={styles.warning}>
                  Расчёт запустится и без этих параметров, но незаданный параметр считается нулём, и
                  результат будет неверным. Без G02 и G03 численность занижена.
                </p>
              ) : null}
            </div>
            <div className={styles.stepActions}>
              <TemplateButtons
                template={template}
                example={example}
                note={false}
                describedBy={titleId}
              />
              <Link
                className={cx(
                  buttonStyles.button,
                  id === next ? buttonStyles.primary : buttonStyles.secondary,
                )}
                to={path(to)}
              >
                Перейти <span className="visually-hidden">к шагу «{title}»</span>
              </Link>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
