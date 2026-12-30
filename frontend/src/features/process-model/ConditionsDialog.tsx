import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError, type ApiUseCounts } from '../../api/client'
import {
  addConditionValue,
  createCondition,
  deleteCondition,
  deleteConditionValue,
  fetchConditionImpact,
  fetchProcessModel,
  patchCondition,
  PMK,
  renameConditionValue,
  type Condition,
  type ConditionPatch,
  type ConditionValue,
} from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, TextArea, useToast } from '../../components'
import { nameKey } from '../processes/nameKey'
import styles from '../processes/Processes.module.css'
import { useCanEdit } from '../useCanEdit'
import { SEPARATORS_ERROR, SEPARATORS_RE, sortedConditions, usesText } from './conditions'

const FORM_ID = 'condition-form'
const VALUE_FORM_ID = 'condition-value-form'
const NAME_MAX = 100
const DESCRIPTION_MAX = 2000
const VALUES_MAX = 50

const name = z
  .string()
  .refine((v) => v.trim() !== '', 'Укажите название')
  .refine((v) => v.trim().length <= NAME_MAX, `Не более ${NAME_MAX} символов`)
  .refine((v) => !SEPARATORS_RE.test(v), SEPARATORS_ERROR)

const description = z
  .string()
  .refine((v) => v.trim().length <= DESCRIPTION_MAX, `Не более ${DESCRIPTION_MAX} символов`)

/** Значения нового условия — по одному в строке. */
const valueLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

/** Новое условие — со значениями; у правки значения меняются в списке справочника. */
const conditionSchema = (editing: boolean) =>
  z.object({
    name,
    description,
    values: z.string().superRefine((text, ctx) => {
      if (editing) return
      const lines = valueLines(text)
      const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
      if (lines.length === 0) return fail('Укажите хотя бы одно значение')
      if (lines.length > VALUES_MAX) return fail(`У условия не больше ${VALUES_MAX} значений`)
      if (lines.some((line) => line.length > NAME_MAX))
        return fail(`Значение — не более ${NAME_MAX} символов`)
      if (lines.some((line) => SEPARATORS_RE.test(line))) return fail(SEPARATORS_ERROR)
      if (new Set(lines.map(nameKey)).size !== lines.length) fail('Значение указано дважды')
    }),
  })
type ConditionValues = z.infer<ReturnType<typeof conditionSchema>>

const isConflict = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409
/** 422 о названии (разделители) — под полем «Название». */
const isNameError = (error: unknown): error is ApiError =>
  isConflict(error) ||
  (error instanceof ApiError && error.status === 422 && error.message === SEPARATORS_ERROR)

/** Окно условия: новое — название, описание и значения; правка — название и описание. */
function ConditionForm({ condition, onClose }: { condition?: Condition; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<ConditionValues>({
    resolver: zodResolver(conditionSchema(condition !== undefined)),
    defaultValues: {
      name: condition?.name ?? '',
      description: condition?.description ?? '',
      values: '',
    },
  })
  const patchOf = (c: Condition, v: ConditionValues): ConditionPatch => {
    const body: ConditionPatch = {}
    const next = v.name.trim()
    const text = v.description.trim() || null
    if (next !== c.name) body.name = next
    if (text !== (c.description?.trim() || null)) body.description = text
    return body
  }
  const save = useMutation({
    mutationFn: (v: ConditionValues) =>
      condition
        ? patchCondition(condition.id, patchOf(condition, v))
        : createCondition({
            name: v.name.trim(),
            description: v.description.trim() || null,
            values: valueLines(v.values),
          }),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(condition ? 'Условие сохранено' : 'Условие добавлено')
      onClose()
    },
    onError: (error) => {
      if (isNameError(error))
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit((v) => {
    if (condition && Object.keys(patchOf(condition, v)).length === 0) onClose()
    else save.mutate(v)
  })
  return (
    <Modal
      open
      title={condition ? 'Условие' : 'Новое условие'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : condition ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.flowForm}
        aria-label={condition ? 'Правка условия' : 'Новое условие'}
        noValidate
        onSubmit={submit}
      >
        <Input
          label="Название"
          maxLength={NAME_MAX}
          placeholder="Например, генподряд"
          error={errors.name?.message}
          {...register('name')}
        />
        <TextArea
          label="Описание"
          rows={2}
          maxLength={DESCRIPTION_MAX}
          error={errors.description?.message}
          {...register('description')}
        />
        {condition ? null : (
          <TextArea
            label="Значения — по одному в строке"
            rows={3}
            placeholder={'собственный\nвнешний'}
            error={errors.values?.message}
            {...register('values')}
          />
        )}
        <p className={styles.muted}>В названиях нельзя использовать «:», «;» и «|».</p>
        {save.error && !isNameError(save.error) ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

const valueSchema = z.object({ name })
type ValueValues = z.infer<typeof valueSchema>

/** Окно значения: новое значение условия или новое название значения. */
function ValueForm({
  condition,
  value,
  onClose,
}: {
  condition: Condition
  value?: ConditionValue
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<ValueValues>({
    resolver: zodResolver(valueSchema),
    defaultValues: { name: value?.name ?? '' },
  })
  const save = useMutation({
    mutationFn: (v: ValueValues) =>
      value
        ? renameConditionValue(value.id, v.name.trim())
        : addConditionValue(condition.id, v.name.trim()),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(value ? 'Значение сохранено' : 'Значение добавлено')
      onClose()
    },
    onError: (error) => {
      if (isNameError(error))
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit((v) =>
    value && v.name.trim() === value.name ? onClose() : save.mutate(v),
  )
  return (
    <Modal
      open
      title={value ? 'Значение условия' : `Новое значение · ${condition.name}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={VALUE_FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : value ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={VALUE_FORM_ID}
        className={styles.flowForm}
        aria-label={value ? 'Правка значения' : 'Новое значение'}
        noValidate
        onSubmit={submit}
      >
        <Input
          label="Значение"
          maxLength={NAME_MAX}
          error={errors.name?.message}
          {...register('name')}
        />
        {save.error && !isNameError(save.error) ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

/** Удаление значения: используемое или последнее значение не удаляется — текст сервера (409). */
function DeleteValueModal({ value, onClose }: { value: ConditionValue; onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: () => deleteConditionValue(value.id),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show('Значение удалено')
      onClose()
    },
  })
  return (
    <Modal
      open
      title="Удалить значение?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={styles.roleValue}>«{value.name}»</p>
      {remove.error ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

const used = (counts: ApiUseCounts) =>
  counts.processes + counts.flows + counts.scenarios + (counts.gate_artifacts ?? 0) > 0

/**
 * Удаление условия: сводка — процессов, связей и сценариев с его значениями (`/impact`);
 * используется — удаление с подтверждением (`?confirm=true`): условия процессов и связей и
 * значения сценариев удаляются вместе с ним. Сводка изменилась (409) — числа обновляются,
 * удаление подтверждают снова.
 */
function DeleteConditionModal({
  condition,
  onClose,
}: {
  condition: Condition
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const impact = useQuery({
    queryKey: PMK.conditionImpact(condition.id),
    queryFn: () => fetchConditionImpact(condition.id),
    gcTime: 0,
  })
  const [fresh, setFresh] = useState<ApiUseCounts | null>(null)
  const counts = fresh ?? impact.data ?? null
  const remove = useMutation({
    mutationFn: (confirm: boolean) => deleteCondition(condition.id, confirm),
    onSuccess: async () => {
      await invalidateProcessData(queryClient, PMK.conditionImpact(condition.id))
      toast.show('Условие удалено')
      onClose()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409 && error.counts) setFresh(error.counts)
    },
  })
  const stale = remove.error instanceof ApiError && remove.error.counts !== null
  const confirm = counts !== null && used(counts)
  return (
    <Modal
      open
      title="Удалить условие?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={counts === null || impact.isFetching || remove.isPending}
            onClick={() => remove.mutate(confirm)}
          >
            {remove.isPending ? 'Удаляем…' : confirm ? 'Удалить вместе с условиями' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={styles.roleValue}>«{condition.name}»</p>
      {counts === null ? (
        impact.error ? (
          <p role="alert" className={styles.error}>
            {errorText(impact.error)}
          </p>
        ) : (
          <p className={styles.muted}>Считаем, где используется условие…</p>
        )
      ) : confirm ? (
        <p role={stale ? 'alert' : undefined}>
          Условие используется: {usesText(counts)}. У них условие будет снято; сценарии останутся,
          по этому условию — «Любое».
        </p>
      ) : (
        <p className={styles.muted}>
          Условие не используется у процессов, связей, артефактов гейтов и в сценариях.
        </p>
      )}
      {remove.error && !stale ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

/**
 * Окно «Условия» (спринт 39, ADR-29): справочник условий контура со значениями и тем, где они
 * используются. Admin и пользователь добавляют, переименовывают и удаляют условия и значения,
 * гость — только просмотр. Названия и описания — свободные тексты: только в окне.
 */
export function ConditionsDialog({ onClose }: { onClose: () => void }) {
  const canEdit = useCanEdit()
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const [form, setForm] = useState<{ condition?: Condition } | null>(null)
  const [valueForm, setValueForm] = useState<{
    condition: Condition
    value?: ConditionValue
  } | null>(null)
  const [deletingValue, setDeletingValue] = useState<ConditionValue | null>(null)
  const [deleting, setDeleting] = useState<Condition | null>(null)
  const conditions = useMemo(() => sortedConditions(model.data?.conditions ?? []), [model.data])
  return (
    <>
      <Modal
        open
        wide
        title="Условия"
        onClose={onClose}
        actions={
          <>
            {canEdit ? (
              <Button variant="secondary" onClick={() => setForm({})}>
                Новое условие
              </Button>
            ) : null}
            <Button variant="text" onClick={onClose}>
              Закрыть
            </Button>
          </>
        }
      >
        {model.isLoading ? (
          <p className={styles.muted}>Загрузка справочника…</p>
        ) : model.error ? (
          <p role="alert" className={styles.error}>
            {errorText(model.error)}
          </p>
        ) : conditions.length === 0 ? (
          <p className={styles.muted}>
            Условий пока нет.{canEdit ? ' Добавьте первое — кнопкой «Новое условие».' : ''}
          </p>
        ) : (
          <ul className={styles.linkList} aria-label="Условия">
            {conditions.map((condition) => (
              <li key={condition.id} className={`${styles.flowItem} ${styles.conditionItem}`}>
                <section className={styles.flowMain} aria-label={condition.name}>
                  <span className={styles.flowTitle}>
                    <span className={styles.flowName}>{condition.name}</span>
                  </span>
                  {condition.description ? (
                    <span className={styles.roleNote}>{condition.description}</span>
                  ) : null}
                  <ul className={styles.linkList} aria-label={`Значения условия ${condition.name}`}>
                    {condition.values.map((value) => (
                      <li key={value.id} className={styles.valueItem}>
                        <span className={styles.flowSide}>
                          <span>{value.name}</span>
                          <span className={styles.muted}>{usesText(value.uses)}</span>
                        </span>
                        {canEdit ? (
                          <span className={styles.flowActions}>
                            <Button
                              variant="text"
                              className={styles.flowButton}
                              aria-label={`Переименовать значение «${value.name}»`}
                              onClick={() => setValueForm({ condition, value })}
                            >
                              Переименовать
                            </Button>
                            <Button
                              variant="text"
                              className={styles.flowButton}
                              aria-label={`Удалить значение «${value.name}»`}
                              onClick={() => setDeletingValue(value)}
                            >
                              Удалить
                            </Button>
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
                {canEdit ? (
                  <div className={styles.flowActions}>
                    <Button
                      variant="text"
                      className={styles.flowButton}
                      aria-label={`Добавить значение условия «${condition.name}»`}
                      onClick={() => setValueForm({ condition })}
                    >
                      Добавить значение
                    </Button>
                    <Button
                      variant="text"
                      className={styles.flowButton}
                      aria-label={`Изменить условие «${condition.name}»`}
                      onClick={() => setForm({ condition })}
                    >
                      Изменить
                    </Button>
                    <Button
                      variant="text"
                      className={styles.flowButton}
                      aria-label={`Удалить условие «${condition.name}»`}
                      onClick={() => setDeleting(condition)}
                    >
                      Удалить
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Modal>
      {form ? <ConditionForm condition={form.condition} onClose={() => setForm(null)} /> : null}
      {valueForm ? (
        <ValueForm
          condition={valueForm.condition}
          value={valueForm.value}
          onClose={() => setValueForm(null)}
        />
      ) : null}
      {deletingValue ? (
        <DeleteValueModal value={deletingValue} onClose={() => setDeletingValue(null)} />
      ) : null}
      {deleting ? (
        <DeleteConditionModal condition={deleting} onClose={() => setDeleting(null)} />
      ) : null}
    </>
  )
}
