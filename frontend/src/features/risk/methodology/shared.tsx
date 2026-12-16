import type { FormEventHandler, ReactNode } from 'react'
import { errorText } from '../../../api/reference'
import { Button, Card } from '../../../components'
import styles from './Methodology.module.css'

export interface SectionFormProps {
  title: string
  hint?: ReactNode
  editable: boolean
  onSubmit: FormEventHandler<HTMLFormElement>
  pending: boolean
  error: unknown
  children: ReactNode
  /** Доп. кнопки в шапке раздела (например, «Добавить») */
  actions?: ReactNode
}

/** Раздел методологии в карточке; в черновике — форма с кнопкой «Сохранить». */
export function SectionForm({
  title,
  hint,
  editable,
  onSubmit,
  pending,
  error,
  children,
  actions,
}: SectionFormProps) {
  const body = (
    <>
      <div className={styles.sectionHead}>
        <h3 className={styles.sectionTitle}>{title}</h3>
        {editable ? actions : null}
      </div>
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      {children}
    </>
  )
  return (
    <Card>
      {editable ? (
        <form className={styles.section} aria-label={title} onSubmit={onSubmit} noValidate>
          {body}
          <div className={styles.formFooter}>
            <Button type="submit" disabled={pending}>
              {pending ? 'Сохраняем…' : 'Сохранить'}
            </Button>
            {error ? (
              <p role="alert" className={styles.error}>
                {errorText(error)}
              </p>
            ) : null}
          </div>
        </form>
      ) : (
        <section className={styles.section} aria-label={title}>
          {body}
        </section>
      )}
    </Card>
  )
}

/** Первая ошибка массива полей формы — под таблицей. */
export function FieldErrors({ messages }: { messages: Array<string | undefined> }) {
  const list = [...new Set(messages.filter((m): m is string => Boolean(m)))]
  if (list.length === 0) return null
  return (
    <p role="alert" className={styles.error}>
      {list.join('. ')}
    </p>
  )
}
