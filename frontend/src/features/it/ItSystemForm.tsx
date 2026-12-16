import { zodResolver } from '@hookform/resolvers/zod'
import { useId } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import type { ItSystem, ItSystemIn } from '../../api/it'
import { errorText } from '../../api/reference'
import { Button, Input } from '../../components'
import mStyles from '../maturity/Maturity.module.css'
import styles from './It.module.css'

const text = (max: number) => z.string().max(max, `Не более ${max} символов`)

const systemSchema = z.object({
  name: z.string().trim().min(1, 'Укажите название').max(200, 'Не более 200 символов'),
  vendor: text(200),
  kind: text(200),
  owner: text(200),
  description: text(2000),
})
type SystemValues = z.infer<typeof systemSchema>

const orNull = (value: string) => value.trim() || null

export interface ItSystemFormProps {
  system?: ItSystem
  pending: boolean
  error: unknown
  onSubmit: (body: ItSystemIn) => void
  onCancel: () => void
}

/** Создание и редактирование ИТ-системы (admin). */
export function ItSystemForm({ system, pending, error, onSubmit, onCancel }: ItSystemFormProps) {
  const descriptionId = useId()
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SystemValues>({
    resolver: zodResolver(systemSchema),
    defaultValues: {
      name: system?.name ?? '',
      vendor: system?.vendor ?? '',
      kind: system?.kind ?? '',
      owner: system?.owner ?? '',
      description: system?.description ?? '',
    },
  })

  return (
    <form
      className={styles.form}
      aria-label={system ? 'Редактирование ИТ-системы' : 'Новая ИТ-система'}
      noValidate
      onSubmit={handleSubmit((v) =>
        onSubmit({
          name: v.name.trim(),
          vendor: orNull(v.vendor),
          kind: orNull(v.kind),
          owner: orNull(v.owner),
          description: orNull(v.description),
        }),
      )}
    >
      <Input label="Название" error={errors.name?.message} {...register('name')} />
      <div className={styles.row}>
        <Input
          className={styles.grow}
          label="Вендор"
          error={errors.vendor?.message}
          {...register('vendor')}
        />
        <Input
          className={styles.grow}
          label="Тип"
          placeholder="ERP, CRM, СЭД…"
          error={errors.kind?.message}
          {...register('kind')}
        />
      </div>
      <Input
        label="Владелец"
        placeholder="Подразделение или должность"
        error={errors.owner?.message}
        {...register('owner')}
      />
      <div className={mStyles.field}>
        <label htmlFor={descriptionId} className={mStyles.fieldLabel}>
          Описание
        </label>
        <textarea
          id={descriptionId}
          rows={3}
          className={mStyles.textarea}
          aria-invalid={errors.description ? true : undefined}
          {...register('description')}
        />
        {errors.description ? (
          <span role="alert" className={mStyles.error}>
            {errors.description.message}
          </span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {errorText(error)}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Сохраняем…' : system ? 'Сохранить' : 'Создать систему'}
        </Button>
        <Button variant="text" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  )
}
