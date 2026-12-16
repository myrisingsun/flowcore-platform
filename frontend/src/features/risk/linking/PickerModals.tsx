import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useMemo, useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { Button, Input, Modal } from '../../../components'
import { ErrorLine, Loading } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { POSITION_HINT, type PositionLike } from './model'
import { ChosenPositions, PositionLine, PositionSearch } from './shared'

/**
 * Выбор должностей (поиск по GET /risk/positions): одна (владелец) или список (контроль,
 * «кто реагирует»). Сохранение — onSave с ключами должностей; пустой список допустим.
 */
export function PositionsModal({
  title,
  initial,
  multiple,
  hint,
  onSave,
  onClose,
}: {
  title: string
  initial: PositionLike[]
  multiple: boolean
  hint?: ReactNode
  onSave: (keys: string[]) => Promise<unknown>
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<PositionLike[]>(initial)
  const save = useMutation({
    mutationFn: () => onSave(chosen.map((p) => p.key)),
    onSuccess: onClose,
  })
  const pick = (p: PositionLike) =>
    setChosen((current) =>
      multiple ? (current.some((c) => c.key === p.key) ? current : [...current, p]) : [p],
    )
  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <div className={matrixStyles.form}>
        <p className={matrixStyles.hint}>{hint ?? POSITION_HINT}</p>
        <div className={matrixStyles.section} aria-label="Выбранные должности" role="group">
          <span className="label">{multiple ? 'Выбранные должности' : 'Выбранная должность'}</span>
          {multiple ? (
            <ChosenPositions
              items={chosen}
              emptyText="Должности не выбраны"
              onRemove={(key) => setChosen((current) => current.filter((p) => p.key !== key))}
            />
          ) : chosen[0] ? (
            <div className={matrixStyles.cardHead}>
              <PositionLine position={chosen[0]} />
              <Button variant="text" onClick={() => setChosen([])}>
                Снять должность
              </Button>
            </div>
          ) : (
            <span className={matrixStyles.meta}>Должность не выбрана</span>
          )}
        </div>
        <PositionSearch onPick={pick} exclude={chosen.map((p) => p.key)} />
        <ErrorLine error={save.error} />
      </div>
    </Modal>
  )
}

const checksSchema = z.object({ values: z.array(z.string()) })
type ChecksValues = z.infer<typeof checksSchema>

export interface CheckOption {
  value: string
  label: string
}

/**
 * Список с отметками (процессы, ВНД, юрлица): отмеченное заменяет текущий список одним
 * запросом. Фильтр по тексту — только для показа, в адрес не попадает.
 */
export function ChecksModal({
  title,
  legend,
  hint,
  options,
  initial,
  loading,
  error,
  onSave,
  onClose,
}: {
  title: string
  legend: string
  hint?: ReactNode
  options: CheckOption[]
  initial: string[]
  loading?: boolean
  error?: unknown
  onSave: (values: string[]) => Promise<unknown>
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const { register, handleSubmit } = useForm<ChecksValues>({
    resolver: zodResolver(checksSchema),
    defaultValues: { values: initial },
  })
  const save = useMutation({
    mutationFn: ({ values }: ChecksValues) => onSave(values),
    onSuccess: onClose,
  })
  const needle = filter.trim().toLowerCase()
  const shown = useMemo(
    () =>
      new Set(options.filter((o) => o.label.toLowerCase().includes(needle)).map((o) => o.value)),
    [options, needle],
  )
  return (
    <Modal
      open
      wide
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form="risk-checks-form" disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id="risk-checks-form"
        className={matrixStyles.form}
        onSubmit={handleSubmit((values) => save.mutate(values))}
        noValidate
      >
        {options.length > 8 ? (
          <Input
            label="Отбор по названию"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        ) : null}
        <fieldset className={matrixStyles.fieldset}>
          <legend className={matrixStyles.legend}>{legend}</legend>
          {hint ? <p className={matrixStyles.hint}>{hint}</p> : null}
          {loading ? <Loading /> : null}
          <ErrorLine error={error} />
          {/* Скрытые фильтром отметки остаются в форме: они не теряются при сохранении. */}
          <div className={matrixStyles.fieldset}>
            {options.map((option) => (
              <label
                key={option.value}
                className={matrixStyles.switch}
                style={shown.has(option.value) ? undefined : { display: 'none' }}
              >
                <input type="checkbox" value={option.value} {...register('values')} />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorLine error={save.error} />
      </form>
    </Modal>
  )
}
