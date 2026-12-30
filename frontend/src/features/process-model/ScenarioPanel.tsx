import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import {
  createScenario,
  deleteScenario,
  patchScenario,
  type Condition,
  type Scenario,
  type ScenarioPatch,
} from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Input, Modal, Select, TextArea, useToast } from '../../components'
import { cx } from '../../components/cx'
import page from '../processes/Processes.module.css'
import { scenarioValues, selectionText, type ConditionLookup, type Selection } from './conditions'
import { Panel, type PanelEntry } from './ModelPanel'
import styles from './ProcessModel.module.css'

const FORM_ID = 'scenario-form'
const NAME_MAX = 200
const DESCRIPTION_MAX = 2000

const schema = z.object({
  name: z
    .string()
    .refine((v) => v.trim() !== '', 'Укажите название')
    .refine((v) => v.trim().length <= NAME_MAX, `Не более ${NAME_MAX} символов`),
  description: z
    .string()
    .refine((v) => v.trim().length <= DESCRIPTION_MAX, `Не более ${DESCRIPTION_MAX} символов`),
  /** правка: записать в сценарий текущий выбор условий */
  values: z.boolean(),
})
type Values = z.infer<typeof schema>

const isDuplicate = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409

/**
 * Окно сценария: новый — название, описание и текущий выбор; правка — название, описание и
 * (по отметке) текущий выбор вместо сохранённого. 409 (название занято) — под «Название».
 */
function ScenarioForm({
  scenario,
  selection,
  lookup,
  onSaved,
  onClose,
}: {
  scenario?: Scenario
  selection: Selection
  lookup: ConditionLookup
  /** сохранён сценарий; `withValues` — новый или с записанным текущим выбором */
  onSaved: (id: number, withValues: boolean) => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: scenario?.name ?? '',
      description: scenario?.description ?? '',
      values: false,
    },
  })
  const chosen = selectionText(selection, lookup)
  const patchOf = (s: Scenario, v: Values): ScenarioPatch => {
    const body: ScenarioPatch = {}
    const name = v.name.trim()
    const description = v.description.trim() || null
    if (name !== s.name) body.name = name
    if (description !== (s.description?.trim() || null)) body.description = description
    if (v.values) body.values = scenarioValues(selection, lookup)
    return body
  }
  const save = useMutation({
    mutationFn: (v: Values) =>
      scenario
        ? patchScenario(scenario.id, patchOf(scenario, v))
        : createScenario({
            name: v.name.trim(),
            description: v.description.trim() || null,
            values: scenarioValues(selection, lookup),
          }),
    onSuccess: async (saved, v) => {
      await invalidateProcessData(queryClient)
      toast.show(scenario ? 'Сценарий сохранён' : 'Сценарий добавлен')
      onSaved(saved.id, !scenario || v.values)
      onClose()
    },
    onError: (error) => {
      if (isDuplicate(error))
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit((v) => {
    if (scenario && Object.keys(patchOf(scenario, v)).length === 0) onClose()
    else save.mutate(v)
  })
  return (
    <Modal
      open
      title={scenario ? 'Сценарий' : 'Новый сценарий'}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : scenario ? 'Сохранить' : 'Добавить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={page.flowForm}
        aria-label={scenario ? 'Правка сценария' : 'Новый сценарий'}
        noValidate
        onSubmit={submit}
      >
        <Input
          label="Название"
          maxLength={NAME_MAX}
          placeholder="Например, генподряд собственный"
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
        {scenario ? (
          <label className={page.check}>
            <input type="checkbox" {...register('values')} />
            Записать текущий выбор условий
          </label>
        ) : null}
        <p className={page.muted}>
          {scenario ? 'Текущий выбор: ' : 'Выбор условий: '}
          {chosen ?? 'ничего не выбрано — все ветви'}
        </p>
        {save.error && !isDuplicate(save.error) ? (
          <p role="alert" className={page.error}>
            {errorText(save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  )
}

function DeleteScenarioModal({
  scenario,
  onDeleted,
  onClose,
}: {
  scenario: Scenario
  onDeleted: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: () => deleteScenario(scenario.id),
    onSuccess: async () => {
      onDeleted()
      await invalidateProcessData(queryClient)
      toast.show('Сценарий удалён')
      onClose()
    },
  })
  return (
    <Modal
      open
      title="Удалить сценарий?"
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
      <p className={page.roleValue}>«{scenario.name}»</p>
      <p className={page.muted}>Условия процессов и связей не изменятся.</p>
      {remove.error ? (
        <p role="alert" className={page.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

export interface ScenarioPanelProps {
  /** условия справочника в порядке `sort`, значения — тоже */
  conditions: readonly Condition[]
  /** сохранённые сценарии в порядке `sort` */
  scenarios: readonly Scenario[]
  lookup: ConditionLookup
  /** текущий выбор */
  selection: Selection
  /** id применённого сохранённого сценария (`sc`) */
  applied: number | null
  /** «Скрыть неактивные»; null — в матрице RACI: неприменимых процессов там и так нет */
  hide: boolean | null
  /** admin и пользователь: сохранение, правка и удаление сценариев */
  canEdit: boolean
  /** раздел — над заголовком */
  caption: string
  entry?: PanelEntry
  /** применить сохранённый сценарий */
  onApply: (id: number) => void
  /** значение условия; null — «Любое» */
  onChoose: (conditionId: number, valueId: number | null) => void
  onHide: (on: boolean) => void
  /** применённый сценарий удалён: его выбор остаётся своим выбором (`cond`) */
  onDetach: () => void
  onReset: () => void
  onDictionary: () => void
  onClose: () => void
}

/**
 * Панель «Сценарий» (спринт 39, ADR-29): сохранённые сценарии (применяются нажатием), свой выбор
 * — по каждому условию одно значение или «Любое», «Скрыть неактивные» и «Сбросить». Гость
 * применяет и меняет выбор, но не сохраняет. Названия условий, значений и сценариев — только на
 * экране; в адрес идут id (`sc`, `cond`).
 */
export function ScenarioPanel({
  conditions,
  scenarios,
  lookup,
  selection,
  applied,
  hide,
  canEdit,
  caption,
  entry,
  onApply,
  onChoose,
  onHide,
  onDetach,
  onReset,
  onDictionary,
  onClose,
}: ScenarioPanelProps) {
  const [form, setForm] = useState<{ scenario?: Scenario } | null>(null)
  const [deleting, setDeleting] = useState<Scenario | null>(null)
  const current = applied !== null ? scenarios.find((s) => s.id === applied) : undefined
  const status = current
    ? `Применён сценарий «${current.name}»`
    : selection.size > 0
      ? 'Свой выбор условий'
      : 'Условие не выбрано — показаны все ветви'
  return (
    <Panel label="Сценарий" caption={caption} title="Сценарий" entry={entry} onClose={onClose}>
      <p className={styles.scenarioState} role="status">
        {status}
      </p>
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onDictionary}>
          Условия
        </Button>
        <Button
          variant="text"
          disabled={selection.size === 0 && applied === null && !hide}
          onClick={onReset}
        >
          Сбросить
        </Button>
      </div>
      {conditions.length === 0 ? (
        <p className={styles.empty}>
          Условий пока нет — добавьте их в справочнике «Условия» и отметьте у процессов и связей.
        </p>
      ) : (
        <>
          <section aria-label="Сохранённые сценарии" className={styles.section}>
            <span className="label">Сохранённые сценарии · {scenarios.length}</span>
            {scenarios.length === 0 ? (
              <p className={styles.empty}>Сценариев пока нет</p>
            ) : (
              <ul className={styles.list}>
                {scenarios.map((s) => (
                  <li key={s.id} className={styles.scenarioRow}>
                    <button
                      type="button"
                      className={cx(styles.rowButton, s.id === applied && styles.rowCurrent)}
                      aria-pressed={s.id === applied}
                      onClick={() => onApply(s.id)}
                    >
                      <span className={styles.ioName}>{s.name}</span>
                      {s.description ? (
                        <span className={styles.ioSide}>{s.description}</span>
                      ) : null}
                    </button>
                    {canEdit ? (
                      <div className={styles.actions}>
                        <Button
                          variant="text"
                          className={styles.pointButton}
                          aria-label={`Изменить сценарий «${s.name}»`}
                          onClick={() => setForm({ scenario: s })}
                        >
                          Изменить
                        </Button>
                        <Button
                          variant="text"
                          className={styles.pointButton}
                          aria-label={`Удалить сценарий «${s.name}»`}
                          onClick={() => setDeleting(s)}
                        >
                          Удалить
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-label="Выбор условий" className={styles.trace}>
            {conditions.map((condition) => (
              <Select
                key={condition.id}
                label={condition.name}
                options={[
                  { value: '', label: 'Любое' },
                  ...condition.values.map((v) => ({ value: String(v.id), label: v.name })),
                ]}
                value={String(selection.get(condition.id) ?? '')}
                onChange={(event) =>
                  onChoose(condition.id, event.target.value ? Number(event.target.value) : null)
                }
              />
            ))}
            {hide === null ? null : (
              <label className={page.check}>
                <input
                  type="checkbox"
                  checked={hide}
                  onChange={(event) => onHide(event.target.checked)}
                />
                Скрыть неактивные
              </label>
            )}
            {canEdit ? (
              <Button
                variant="secondary"
                disabled={selection.size === 0}
                onClick={() => setForm({})}
              >
                Сохранить как сценарий
              </Button>
            ) : null}
          </section>
        </>
      )}
      {form ? (
        <ScenarioForm
          scenario={form.scenario}
          selection={selection}
          lookup={lookup}
          onSaved={(id, withValues) => {
            // новый сценарий и сценарий с записанным выбором — применены
            if (withValues) onApply(id)
          }}
          onClose={() => setForm(null)}
        />
      ) : null}
      {deleting ? (
        <DeleteScenarioModal
          scenario={deleting}
          onDeleted={() => {
            if (deleting.id === applied) onDetach()
          }}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </Panel>
  )
}
