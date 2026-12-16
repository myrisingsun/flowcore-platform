import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Controller, useForm, useWatch, type FieldErrors } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import {
  createFlow,
  patchFlow,
  type Condition,
  type Flow,
  type FlowCreate,
  type FlowPatch,
} from '../../api/processModel'
import { invalidateProcessData, type Process, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Modal, Select, TextArea, useToast } from '../../components'
import { conditionLookup, orderValueIds } from '../process-model/conditions'
import { ConditionsField } from './ConditionsField'
import { DictionaryPicker } from './DictionaryPicker'
import { useDictionaryOptions } from './dictionaryOptions'
import { displayCode, flowNameText } from './model'
import styles from './Processes.module.css'

/** Вход — процесс карточки получатель, выход — источник. */
export type FlowDirection = 'in' | 'out'

const FORM_ID = 'process-flow-form'
const MORE_ID = 'process-flow-more'
const NAME_MAX = 500
const TEXT_MAX = 300
const NOTE_MAX = 2000
/** Значений условий у связи — не больше (API). */
const CONDITIONS_MAX = 200

const schema = z
  .object({
    /** что передаётся; необязательно (ADR-31) — пустое название хранится пустой строкой */
    name: z.string().refine((v) => v.trim().length <= NAME_MAX, `Не более ${NAME_MAX} символов`),
    /**
     * другая сторона: процесс (передача между процессами — правятся только примечание, запуск и
     * условия), внешняя сторона текстом или не указана
     */
    kind: z.enum(['process', 'external', 'none']),
    number: z.string(),
    text: z.string(),
    note: z.string().refine((v) => v.trim().length <= NOTE_MAX, `Не более ${NOTE_MAX} символов`),
    is_trigger: z.boolean(),
    /** id значений условий (спринт 39); пусто — действует всегда */
    conditions: z
      .array(z.number())
      .max(CONDITIONS_MAX, `Не более ${CONDITIONS_MAX} значений у связи`),
  })
  .superRefine((v, ctx) => {
    if (v.kind !== 'external') return
    const text = v.text.trim()
    if (text === '')
      ctx.addIssue({ code: 'custom', path: ['text'], message: 'Укажите внешнюю сторону' })
    else if (text.length > TEXT_MAX)
      ctx.addIssue({ code: 'custom', path: ['text'], message: `Не более ${TEXT_MAX} символов` })
  })
type Values = z.infer<typeof schema>

/** Источник входа без процесса (спринт 43): внешняя сторона или «не указан». */
const SOURCE_KINDS: Array<{ value: Values['kind']; label: string }> = [
  { value: 'external', label: 'Внешняя сторона' },
  { value: 'none', label: 'Не указан' },
]

/** Сторона связи, которую выбирают в форме: у входа — источник, у выхода — получатель. */
const otherSide = (direction: FlowDirection) => (direction === 'in' ? 'source' : 'target')

function valuesOf(direction: FlowDirection, flow: Flow | undefined): Values {
  if (!flow)
    return {
      name: '',
      kind: 'external',
      number: '',
      text: '',
      note: '',
      is_trigger: false,
      conditions: [],
    }
  const side = otherSide(direction)
  const number = flow[`${side}_number`]
  const text = flow[`${side}_text`]
  return {
    name: flow.name,
    kind: number ? 'process' : text ? 'external' : 'none',
    number: number ?? '',
    text: text ?? '',
    note: flow.note ?? '',
    is_trigger: flow.is_trigger,
    conditions: flow.condition_value_ids ?? [],
  }
}

/** Заполнено что-то из блока «Ещё»: примечание, запуск или условия. */
const hasMore = (v: Values) => v.note.trim() !== '' || v.is_trigger || v.conditions.length > 0

/** Поля блока «Ещё»: ошибка в них раскрывает блок. */
const MORE_FIELDS = ['note', 'is_trigger', 'conditions'] as const
const moreInvalid = (errors: FieldErrors<Values>) => MORE_FIELDS.some((key) => errors[key])

type Draft = Required<FlowCreate>

/**
 * Связь, как её описывает форма: оба конца, название, примечание, признак запуска, условия
 * (`order` — id значений в порядке справочника, неизвестные отброшены).
 */
function draftOf(
  process: Process,
  direction: FlowDirection,
  v: Values,
  order: (ids: readonly number[]) => number[],
): Draft {
  const own = { number: process.number, text: null }
  const other = {
    number: v.kind === 'process' ? v.number : null,
    text: v.kind === 'external' ? v.text.trim() : null,
  }
  const [source, target] = direction === 'in' ? [other, own] : [own, other]
  return {
    source_number: source.number,
    source_text: source.text,
    target_number: target.number,
    target_text: target.text,
    name: v.name.trim(),
    note: v.note.trim() || null,
    // запускать можно только процесс: у входа — процесс карточки, у выхода — получатель
    is_trigger: v.is_trigger && target.number !== null,
    condition_value_ids: order(v.conditions),
  }
}

/** Новая связь: только заполненные поля. */
function createOf(next: Draft): FlowCreate {
  const body: FlowCreate = { name: next.name }
  for (const key of ['source_number', 'source_text', 'target_number', 'target_text'] as const)
    if (next[key]) body[key] = next[key]
  if (next.note) body.note = next.note
  if (next.is_trigger) body.is_trigger = true
  if (next.condition_value_ids.length > 0) body.condition_value_ids = next.condition_value_ids
  return body
}

const sameIds = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',')

/**
 * Правка: только изменённые поля — конец, который не меняли, сервер не перепроверяет. Условия
 * сравниваются по отмеченным в форме id (`picked`, без отбора по справочнику): нетронутое поле
 * не уходит в запрос, даже если справочник ещё не загружен или в нём нет части значений.
 */
function patchOf(flow: Flow, next: Draft, picked: readonly number[]): FlowPatch {
  const body: FlowPatch = {}
  if (next.name !== flow.name) body.name = next.name
  for (const key of ['source_number', 'source_text', 'target_number', 'target_text'] as const)
    if (next[key] !== flow[key]) body[key] = next[key]
  if (next.note !== (flow.note?.trim() || null)) body.note = next.note
  if (next.is_trigger !== flow.is_trigger) body.is_trigger = next.is_trigger
  // условия: `[]` — снять все; не менялись — ключа нет
  if (!sameIds(picked, flow.condition_value_ids ?? []))
    body.condition_value_ids = next.condition_value_ids
  return body
}

const isDuplicate = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409

const TITLES: Record<FlowDirection, { create: string; edit: string; created: string }> = {
  in: {
    create: 'Новый вход от внешней стороны',
    edit: 'Предшественник процесса',
    created: 'Вход добавлен',
  },
  out: {
    create: 'Новый выход внешней стороне',
    edit: 'Последователь процесса',
    created: 'Передача добавлена',
  },
}

/**
 * Окно передачи процесса (спринт 35, ADR-25; спринт 43, ADR-33). Пара «процесс → процесс»
 * здесь не создаётся и концы не меняются (набор связи — `LinkForm`): у передачи между
 * процессами правятся примечание, запуск и условия. Вход от внешней стороны или без источника —
 * сторона («Внешняя сторона» / «Не указан»), что передаётся, под «Ещё» — примечание, запуск,
 * условия. Передача выхода внешней стороне — получатель текстом; название — у выхода
 * (переименование выхода), без выхода — поле «Что передаётся». Ошибки сервера: дубль (409) —
 * под названием, прочие — под формой.
 */
export function FlowForm({
  process,
  direction,
  flow,
  flows,
  processes,
  conditions,
  onSaved,
  onClose,
}: {
  process: Process
  direction: FlowDirection
  /** правка существующей передачи; без неё — новый вход от внешней стороны */
  flow?: Flow
  /** связи контура — чтобы предупредить о замене запускающего входа */
  flows: readonly Flow[]
  /** процессы перечня — подпись процесса другой стороны */
  processes: readonly ProcessNode[]
  /** условия справочника в порядке `sort` (спринт 39) — поле «Условия» */
  conditions: readonly Condition[]
  /** передача сохранена (данные перечитаны) — перед закрытием формы */
  onSaved?: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const dictionaries = useDictionaryOptions()
  const initial = valuesOf(direction, flow)
  // передача между процессами: концы и название — у связи и выхода, не здесь
  const pair = initial.kind === 'process'
  // название передачи выхода — название выхода (переименование — у выхода)
  const named = flow?.output_id != null
  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: initial,
  })
  const [more, setMore] = useState(() => hasMore(initial))
  const lookup = conditionLookup(conditions)
  const order = (ids: readonly number[]) => orderValueIds(ids, lookup)
  const kind = useWatch({ control, name: 'kind' })
  const isTrigger = useWatch({ control, name: 'is_trigger' })
  // запускающий вход у процесса один: отметка заменит другой вход получателя
  const target = direction === 'in' ? process.number : kind === 'process' ? initial.number : ''
  const replaces =
    isTrigger &&
    target !== '' &&
    flows.some((f) => f.is_trigger && f.target_number === target && f.id !== flow?.id)
  const otherNumber = pair ? initial.number : ''
  const other = processes.find((p) => p.number === otherNumber)
  const otherText = other ? `${displayCode(other)} — ${other.name}` : otherNumber

  const save = useMutation({
    mutationFn: ({ next, picked }: { next: Draft; picked: readonly number[] }) =>
      flow ? patchFlow(flow.id, patchOf(flow, next, picked)) : createFlow(createOf(next)),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(flow ? 'Связь сохранена' : TITLES[direction].created)
      onSaved?.()
      onClose()
    },
    onError: (error) => {
      if (isDuplicate(error) && !pair && !named)
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit(
    (v) => {
      const next = draftOf(process, direction, v, order)
      // правка без изменений — запроса нет
      if (flow && Object.keys(patchOf(flow, next, v.conditions)).length === 0) onClose()
      else save.mutate({ next, picked: v.conditions })
    },
    (invalid) => {
      if (moreInvalid(invalid)) setMore(true)
    },
  )
  const nameError = isDuplicate(save.error) && !pair && !named

  const extra = (
    <>
      <TextArea
        label="Примечание"
        rows={2}
        maxLength={NOTE_MAX}
        error={errors.note?.message}
        {...register('note')}
      />
      {direction === 'in' || kind === 'process' ? (
        <div>
          <label className={styles.check}>
            <input type="checkbox" {...register('is_trigger')} />
            {direction === 'in' ? 'Запускает процесс' : 'Запускает получателя'}
          </label>
          {replaces ? (
            <span className={styles.roleNote} role="status">
              У процесса уже есть запускающий вход — он будет заменён
            </span>
          ) : null}
        </div>
      ) : null}
      <Controller
        control={control}
        name="conditions"
        render={({ field, fieldState }) => (
          <div>
            <ConditionsField
              label="Условия"
              conditions={conditions}
              value={field.value}
              onChange={field.onChange}
            />
            {fieldState.error ? (
              <p role="alert" className={styles.error}>
                {fieldState.error.message}
              </p>
            ) : null}
          </div>
        )}
      />
    </>
  )

  return (
    <Modal
      open
      title={`${flow ? TITLES[direction].edit : TITLES[direction].create} · ${process.number}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : flow ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.flowForm}
        aria-label={flow ? 'Правка связи' : 'Новая связь'}
        noValidate
        onSubmit={submit}
      >
        {pair ? (
          <dl className={styles.flowFacts}>
            <div>
              <dt className="label">{direction === 'in' ? 'Источник' : 'Получатель'}</dt>
              <dd>{otherText}</dd>
            </div>
            <div>
              <dt className="label">Что передаётся</dt>
              <dd>{flowNameText(initial.name)}</dd>
            </div>
          </dl>
        ) : (
          <>
            {direction === 'in' ? (
              <Select
                label="Источник"
                options={SOURCE_KINDS}
                error={errors.kind?.message}
                {...register('kind')}
              />
            ) : null}
            {kind === 'external' ? (
              <Controller
                control={control}
                name="text"
                render={({ field }) => (
                  <DictionaryPicker
                    ref={field.ref}
                    label={direction === 'in' ? 'Внешняя сторона' : 'Внешний получатель'}
                    maxLength={TEXT_MAX}
                    onBlur={field.onBlur}
                    options={dictionaries.parties}
                    value={field.value}
                    onChange={field.onChange}
                    error={errors.text?.message}
                  />
                )}
              />
            ) : null}
            {named ? (
              <dl className={styles.flowFacts}>
                <div>
                  <dt className="label">Выход</dt>
                  <dd>{initial.name}</dd>
                </div>
              </dl>
            ) : (
              <Controller
                control={control}
                name="name"
                render={({ field }) => (
                  <DictionaryPicker
                    ref={field.ref}
                    label="Что передаётся (необязательно)"
                    maxLength={NAME_MAX}
                    onBlur={field.onBlur}
                    options={dictionaries.artifacts}
                    value={field.value}
                    onChange={field.onChange}
                    error={errors.name?.message}
                  />
                )}
              />
            )}
          </>
        )}
        {pair ? (
          extra
        ) : (
          <>
            <div>
              <Button
                variant="text"
                aria-expanded={more}
                aria-controls={MORE_ID}
                onClick={() => setMore((v) => !v)}
              >
                Ещё
              </Button>
            </div>
            {more ? (
              <div id={MORE_ID} className={styles.flowForm}>
                {extra}
              </div>
            ) : null}
          </>
        )}
        {save.error && !nameError ? (
          <p role="alert" className={styles.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}
