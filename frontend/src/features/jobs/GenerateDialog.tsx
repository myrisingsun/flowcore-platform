import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { z } from 'zod'
import { createJob, JK, type JobScope } from '../../api/jobs'
import { errorText } from '../../api/reference'
import { Button, Modal, useToast } from '../../components'
import { useContourPath } from '../contour/useContour'
import { FORMAT_LABELS } from './model'
import styles from './Jobs.module.css'

const FORMATS = ['docx', 'pdf'] as const

const schema = z.object({ format: z.enum(FORMATS) })
type Values = z.infer<typeof schema>

const FORM_ID = 'jobs-generate'

/**
 * Формирование должностных инструкций: область (одна должность, подразделение юрлица, юрлицо
 * или все), формат DOCX / PDF, «Сформировать» — задание в очередь (POST /jobs). Ответ сервера
 * с ошибкой (не больше 3 заданий — 409, пустая выборка — 422) — текстом в окне.
 */
export function GenerateDialog({
  scope,
  label,
  count,
  note,
  onClose,
}: {
  scope: JobScope
  /** Подпись области: «ООО «Синт-1» · Синт-отдел» */
  label: string
  /** Активных должностей в области; 0 — формировать нечего */
  count?: number
  /** Предупреждение над выбором формата (несохранённая правка карточки) */
  note?: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const path = useContourPath()
  const { register, handleSubmit } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { format: 'docx' },
  })
  const create = useMutation({
    mutationFn: (values: Values) => createJob({ kind: 'jd', scope, format: values.format }),
    onSuccess: async () => {
      onClose()
      const jobs = path('/jobs')
      toast.show('Задание поставлено в очередь', {
        label: 'Задания',
        href: jobs,
        onNavigate: () => navigate(jobs),
      })
      // колокольчик сразу видит новое задание и переходит на частый опрос
      await queryClient.invalidateQueries({ queryKey: JK.all })
    },
  })
  const empty = count === 0
  return (
    <Modal
      open
      title="Сформировать ДИ"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={empty || create.isPending}>
            {create.isPending ? 'Ставим в очередь…' : 'Сформировать'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.form}
        aria-label="Формирование должностных инструкций"
        noValidate
        onSubmit={handleSubmit((values) => create.mutate(values))}
      >
        <div className={styles.scope}>
          <span className="label">Область</span>
          <span className={styles.scopeLabel}>{label}</span>
          {count !== undefined ? <span className={styles.meta}>Должностей: {count}</span> : null}
        </div>
        {empty ? (
          <p className={styles.hint}>Нет активных юридических должностей для формирования.</p>
        ) : null}
        {note ? <p className={styles.hint}>{note}</p> : null}
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Формат</legend>
          <div className={styles.radios}>
            {FORMATS.map((format) => (
              <label key={format} className={styles.radio}>
                <input type="radio" value={format} {...register('format')} />
                {FORMAT_LABELS[format]}
              </label>
            ))}
          </div>
        </fieldset>
        <p className={styles.hint}>
          Пакет из нескольких ДИ скачивается архивом ZIP. Результат хранится 7 дней на странице
          «Задания»; о готовности сообщит колокольчик.
        </p>
        {create.error ? (
          <p role="alert" className={styles.error}>
            {errorText(create.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
