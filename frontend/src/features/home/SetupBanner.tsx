import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { fetchReadiness, HK } from '../../api/home'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { useContour } from '../contour/useContour'
import { STEPS } from '../guide/content'
import { useCanEdit } from '../useCanEdit'
import styles from './Home.module.css'

/**
 * Плашка со ссылкой на «Начало работы», пока не выполнены обязательные шаги (спринт 54).
 * Состояние загружается или не загрузилось — плашки нет.
 */
export function SetupBanner() {
  const { path } = useContour()
  const canEdit = useCanEdit()
  const { data } = useQuery({ queryKey: HK.readiness, queryFn: fetchReadiness })
  const required = data?.steps.filter((step) => step.required) ?? []
  const next = required.find((step) => !step.done)
  if (!next) return null
  const done = required.filter((step) => step.done).length
  return (
    <section className={styles.setup} aria-label="Начало работы">
      <p>
        {canEdit
          ? `Заполнено ${done} из ${required.length}. Следующий шаг: ${STEPS[next.id].title}`
          : 'Коротко о модулях сервиса: зачем каждый нужен и как с ним работать.'}
      </p>
      <Link className={cx(buttonStyles.button, buttonStyles.secondary)} to={path('/guide')}>
        {canEdit ? 'Открыть «Начало работы»' : 'Как устроен сервис'}
      </Link>
    </section>
  )
}
