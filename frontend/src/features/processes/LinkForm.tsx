import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import { createOutput, setLink, type Flow, type Output } from '../../api/processModel'
import { invalidateProcessData, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, useToast } from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import type { FlowDirection } from './FlowForm'
import { levelOf, processChoice, sameBranch } from './model'
import { orderedIds, ownOutputs, pairFlows, removedBy, sameSet, triggerWarning } from './outputs'
import { ProcessPicker } from './ProcessPicker'
import styles from './Processes.module.css'

const FORM_ID = 'process-link-form'
const NAME_MAX = 500

const schema = z.object({
  /** процесс другой стороны связи */
  number: z.string().min(1, 'Выберите процесс'),
  /** набор связи — id выходов источника */
  ids: z.array(z.number()),
})
type Values = z.infer<typeof schema>

/** 422 о процессе-конце связи: нет в перечне, тип, подпроцесс, петля, предел связей. */
const END_ERROR = /^(Процесс |Тип процессов|Связь процесса|У процесса |Источник и получатель)/
const isEndError = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 422 && END_ERROR.test(error.message)

const TITLES: Record<FlowDirection, { create: string; created: string; picker: string }> = {
  in: {
    create: 'Новый предшественник',
    created: 'Предшественник добавлен',
    picker: 'Процесс-источник',
  },
  out: {
    create: 'Новый последователь',
    created: 'Последователь добавлен',
    picker: 'Процесс-получатель',
  },
}

/**
 * Окно связи «процесс → процесс» (спринт 43, ADR-33): набор связи — какие выходы источника
 * получает последователь. Пара не задана — первое поле выбора процесса (`ProcessPicker`: не тип,
 * не сам процесс, не предок и не потомок). Галочки — выходы источника: у новой связи отмечены
 * все, у существующей — её набор. Поле «Новый выход» сразу добавляет выход источнику и отмечает
 * его. Выходов нет — подсказка «Добавьте выходы»: связь сохранится без названия. Снимаемая
 * передача запускает получателя — предупреждение о снятии триггера. Сохранение — один
 * `PUT …/links/{источник}/{получатель}`.
 */
export function LinkForm({
  process,
  direction,
  other,
  flows,
  outputs,
  processes,
  onSaved,
  onClose,
}: {
  /** процесс карточки или панели схемы */
  process: { number: string }
  /** in — процесс получатель (выбирается предшественник), out — источник */
  direction: FlowDirection
  /** другая сторона уже выбрана («Изменить набор») — поля выбора процесса нет */
  other?: string
  /** связи контура */
  flows: readonly Flow[]
  /** выходы процессов контура */
  outputs: readonly Output[]
  /** процессы перечня в порядке дерева */
  processes: readonly ProcessNode[]
  /** связь сохранена (данные перечитаны) — перед закрытием окна; схема выбирает процесс */
  onSaved?: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const narrow = usePhoneLayout()
  const ends = (number: string) =>
    direction === 'in'
      ? { source: number, target: process.number }
      : { source: process.number, target: number }
  /** Набор по умолчанию: у существующей связи — её выходы, у новой — все выходы источника. */
  const defaultIds = (number: string): number[] => {
    // последователь ещё не выбран — источник известен, связь новая
    if (!number)
      return direction === 'out' ? ownOutputs(outputs, process.number).map((o) => o.id) : []
    const { source, target } = ends(number)
    const pair = pairFlows(flows, source, target)
    const own = ownOutputs(outputs, source)
    return pair.length > 0
      ? orderedIds(
          pair.flatMap((f) => (f.output_id !== null ? [f.output_id] : [])),
          own,
        )
      : own.map((o) => o.id)
  }
  const {
    control,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { number: other ?? '', ids: defaultIds(other ?? '') },
  })
  const number = useWatch({ control, name: 'number' })
  const ids = useWatch({ control, name: 'ids' })
  const { source, target } = ends(number)
  const pair = number ? pairFlows(flows, source, target) : []
  const existing = pair.length > 0
  const own = number || direction === 'out' ? ownOutputs(outputs, source) : []
  const checked = new Set(ids)
  const losesTrigger = removedBy(pair, checked).some((f) => f.is_trigger)

  const options = processes
    .filter((p) => levelOf(p) > 0 && !sameBranch(p.number, process.number))
    .map(processChoice)

  // новый выход источника — сразу в справочник; отмечается в наборе
  const [newName, setNewName] = useState('')
  const [newError, setNewError] = useState<string | null>(null)
  const add = useMutation({
    mutationFn: (name: string) => createOutput({ process_number: source, name }),
    onSuccess: async (created) => {
      await invalidateProcessData(queryClient)
      setValue('ids', [...getValues('ids'), created.id])
      setNewName('')
    },
    onError: (error) => setNewError(errorText(error)),
  })
  const addOutput = () => {
    const name = newName.trim()
    if (name === '') setNewError('Укажите название выхода')
    else if (name.length > NAME_MAX) setNewError(`Не более ${NAME_MAX} символов`)
    else {
      setNewError(null)
      add.mutate(name)
    }
  }

  const save = useMutation({
    mutationFn: (next: number[]) => setLink(source, target, next),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(existing ? 'Набор связи сохранён' : TITLES[direction].created)
      onSaved?.()
      onClose()
    },
  })
  const submit = handleSubmit((v) => {
    const next = orderedIds(v.ids, own)
    const current = new Set(pair.flatMap((f) => (f.output_id !== null ? [f.output_id] : [])))
    // набор не изменился — запроса нет
    if (existing && sameSet(new Set(next), current)) onClose()
    else save.mutate(next)
  })
  const pickerError =
    errors.number?.message ?? (!other && isEndError(save.error) ? save.error.message : undefined)

  const title = other
    ? `Набор связи · ${source} → ${target}`
    : `${TITLES[direction].create} · ${process.number}`
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending || add.isPending}>
            {save.isPending ? 'Сохраняем…' : existing ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.flowForm}
        aria-label="Связь процессов"
        noValidate
        onSubmit={submit}
      >
        {other ? null : (
          <Controller
            control={control}
            name="number"
            render={({ field }) => (
              <ProcessPicker
                ref={field.ref}
                name={field.name}
                label={TITLES[direction].picker}
                options={options}
                value={field.value}
                onChange={(value) => {
                  field.onChange(value)
                  // другой процесс — другой набор: у новой связи все выходы, у существующей — её
                  setValue('ids', defaultIds(value))
                  save.reset()
                }}
                onBlur={field.onBlur}
                error={pickerError}
              />
            )}
          />
        )}
        {!other && existing ? (
          <p className={styles.muted} role="status">
            Связь уже есть — отмечен её набор
          </p>
        ) : null}
        {source ? (
          <>
            <Controller
              control={control}
              name="ids"
              render={({ field }) => (
                <fieldset className={styles.conditionsField}>
                  <legend className="label">
                    {direction === 'in' ? 'Выходы предшественника' : 'Выходы процесса'}
                  </legend>
                  {own.length === 0 ? (
                    <p className={styles.muted} role="status">
                      Добавьте выходы: пока их нет, связь сохранится без названия
                    </p>
                  ) : (
                    <div className={styles.checkList}>
                      {own.map((o) => (
                        <label key={o.id} className={styles.check}>
                          <input
                            type="checkbox"
                            checked={field.value.includes(o.id)}
                            onChange={(event) =>
                              field.onChange(
                                event.target.checked
                                  ? [...field.value, o.id]
                                  : field.value.filter((id) => id !== o.id),
                              )
                            }
                          />
                          {o.name}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              )}
            />
            <div className={styles.addField}>
              <Input
                label={direction === 'in' ? 'Новый выход предшественника' : 'Новый выход'}
                maxLength={NAME_MAX}
                value={newName}
                error={newError ?? undefined}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  // Enter — добавить выход, а не сохранить связь
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addOutput()
                  }
                }}
              />
              <Button
                className={narrow ? undefined : 'field-row-action'}
                variant="secondary"
                disabled={add.isPending}
                onClick={addOutput}
              >
                {add.isPending ? 'Создаём…' : 'Создать выход'}
              </Button>
            </div>
          </>
        ) : null}
        {losesTrigger ? (
          <p className={styles.roleNote} role="status">
            {triggerWarning(
              target,
              processes.find((p) => p.number === target),
            )}
          </p>
        ) : null}
        {save.error && !(isEndError(save.error) && !other) ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
