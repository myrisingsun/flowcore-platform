import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { errorText, patchPositionsBulk, QK, type Driver } from '../../api/reference'
import { Button, Card, Input, Select, useToast } from '../../components'
import { useContour } from '../contour/useContour'
import { driverOptions } from './driverOptions'
import { bulkFormSchema, toBulkFields, type BulkFormValues } from './schemas'
import styles from './Structure.module.css'

const CALC_OPTIONS = [
  { value: '', label: '— не менять —' },
  { value: 'fixed', label: 'Фиксированная' },
  { value: 'driver', label: 'По драйверу' },
]

const PARTICIPATION_OPTIONS = [
  { value: '', label: '— не менять —' },
  { value: 'yes', label: 'Участвует' },
  { value: 'no', label: 'Не участвует' },
]

export function BulkPanel({
  keys,
  drivers,
  onDone,
}: {
  keys: string[]
  drivers: Driver[]
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const { calcEnabled } = useContour()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<BulkFormValues>({
    resolver: zodResolver(bulkFormSchema),
    defaultValues: {
      is_active: '',
      calc_type: '',
      driver_code: '',
      norm_input: '',
      norm_source: '',
      base_min: '',
    },
  })

  const save = useMutation({
    mutationFn: (values: BulkFormValues) => patchPositionsBulk(keys, toBulkFields(values)),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: QK.tree }),
        queryClient.invalidateQueries({ queryKey: QK.positions }),
        queryClient.invalidateQueries({ queryKey: QK.drivers }),
        queryClient.invalidateQueries({ queryKey: QK.audit }),
      ])
      toast.show(`Изменения сохранены для должностей: ${keys.length}`)
      reset()
      onDone()
    },
  })

  return (
    <Card tone="light">
      <form
        className={styles.cardStack}
        aria-label="Изменить для выбранных"
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        <div className={styles.subhead}>
          <h3 className={styles.cardTitle}>Изменить для выбранных</h3>
          <span className={styles.meta}>Выбрано должностей: {keys.length}</span>
        </div>
        <p className={styles.meta}>Пустые поля не изменяются.</p>
        <div className={styles.grid}>
          {calcEnabled ? (
            <Select
              label="Участие в расчёте"
              options={PARTICIPATION_OPTIONS}
              {...register('is_active')}
            />
          ) : null}
          <Select
            label="Тип расчёта"
            options={CALC_OPTIONS}
            error={errors.calc_type?.message}
            {...register('calc_type')}
          />
          <Select
            label="Драйвер"
            options={driverOptions(drivers, '— не менять —')}
            {...register('driver_code')}
          />
          <Input
            label="Норматив"
            inputMode="decimal"
            error={errors.norm_input?.message}
            {...register('norm_input')}
          />
          <Input label="Источник норматива" {...register('norm_source')} />
          <Input
            label="Базовая численность"
            inputMode="numeric"
            error={errors.base_min?.message}
            {...register('base_min')}
          />
        </div>
        {save.error ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button variant="text" onClick={onDone}>
            Снять выбор
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Применить к выбранным'}
          </Button>
        </div>
      </form>
    </Card>
  )
}
