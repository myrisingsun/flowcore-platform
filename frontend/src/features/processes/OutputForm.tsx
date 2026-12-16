import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from '../../api/client'
import {
  createFlow,
  createOutput,
  deleteFlow,
  renameOutput,
  setDistribution,
  type DistributionLink,
  type Flow,
  type Output,
  type OutputCreate,
} from '../../api/processModel'
import { invalidateProcessData, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Modal, useToast } from '../../components'
import { displayCode, levelOf, processChoice, sameBranch } from './model'
import {
  defaultTargets,
  lostTriggers,
  orderedIds,
  ownOutputs,
  pairSet,
  successorsOf,
  transfersOf,
  triggerWarning,
} from './outputs'
import { DictionaryPicker } from './DictionaryPicker'
import { useDictionaryOptions } from './dictionaryOptions'
import { ProcessPicker } from './ProcessPicker'
import styles from './Processes.module.css'

const FORM_ID = 'process-output-form'
const NAME_MAX = 500
const TEXT_MAX = 300

/** Окно выхода: новый (название и получатели), «Передать…» (получатели), переименование. */
export type OutputFormMode = 'create' | 'transfer' | 'rename'

const schema = z.object({
  name: z.string(),
  /** последователи, которым передаётся выход */
  targets: z.array(z.string()),
  /** другой процесс-получатель (не последователь) */
  other: z.string(),
  /** внешний получатель текстом */
  external: z.string().refine((v) => v.trim().length <= TEXT_MAX, `Не более ${TEXT_MAX} символов`),
  /** id передач выхода внешним сторонам, которые остаются */
  keep: z.array(z.number()),
})
type Values = z.infer<typeof schema>

const named = (mode: OutputFormMode) =>
  schema.superRefine((v, ctx) => {
    if (mode === 'transfer') return
    const name = v.name.trim()
    if (name === '')
      ctx.addIssue({ code: 'custom', path: ['name'], message: 'Укажите название выхода' })
    else if (name.length > NAME_MAX)
      ctx.addIssue({ code: 'custom', path: ['name'], message: `Не более ${NAME_MAX} символов` })
  })

const isDuplicate = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status === 409

const TITLES: Record<OutputFormMode, { title: string; done: string }> = {
  create: { title: 'Новый выход', done: 'Выход добавлен' },
  transfer: { title: 'Передать выход', done: 'Передачи выхода сохранены' },
  rename: { title: 'Переименовать выход', done: 'Выход переименован' },
}

/** Процесс текстом: «код — название»; нет в перечне — номер. */
const processText = (number: string, byNumber: ReadonlyMap<string, ProcessNode>) => {
  const p = byNumber.get(number)
  return p ? `${displayCode(p)} — ${p.name}` : number
}

/** Запросы «Передать…»: распределение по процессам, снятые и новые внешние передачи. */
interface TransferPlan {
  links: DistributionLink[]
  removed: number[]
  external: string | null
}

/**
 * Окно выхода процесса (спринт 43, ADR-33). Новый выход — название и получатели: галочки
 * последователей (один последователь — отмечен, несколько — ни одной), другой процесс
 * (`ProcessPicker`) и внешняя сторона; без получателей выход сразу «Не используется».
 * «Передать…» — те же получатели для существующего выхода: изменения по процессам — один
 * `PUT …/distribution`, снятая внешняя сторона — удаление передачи, новая — передача выхода;
 * снимаемая передача запускает последователя — предупреждение о снятии триггера.
 * Переименование — только название (передачи выхода переименовываются сервером).
 */
export function OutputForm({
  process,
  mode,
  output,
  flows,
  outputs,
  processes,
  onClose,
}: {
  process: { number: string }
  mode: OutputFormMode
  /** выход для «Передать…» и переименования */
  output?: Output
  flows: readonly Flow[]
  outputs: readonly Output[]
  /** процессы перечня в порядке дерева */
  processes: readonly ProcessNode[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const dictionaries = useDictionaryOptions()
  const byNumber = new Map(processes.map((p) => [p.number, p]))
  const successors = successorsOf(flows, process.number)
  const externals = output
    ? transfersOf(flows, output.id).filter((f) => f.target_text !== null)
    : []
  const initialTargets =
    mode === 'create'
      ? defaultTargets(successors)
      : output
        ? successors.filter((s) => pairSet(flows, process.number, s).has(output.id))
        : []
  const {
    control,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(named(mode)),
    defaultValues: {
      name: output?.name ?? '',
      targets: initialTargets,
      other: '',
      external: '',
      keep: externals.map((f) => f.id),
    },
  })
  const targets = useWatch({ control, name: 'targets' })
  const other = useWatch({ control, name: 'other' })
  const external = useWatch({ control, name: 'external' })
  const keep = useWatch({ control, name: 'keep' })
  const unused =
    mode !== 'rename' &&
    targets.length === 0 &&
    other === '' &&
    external.trim() === '' &&
    keep.length === 0
  const options = processes
    .filter(
      (p) =>
        levelOf(p) > 0 && !sameBranch(p.number, process.number) && !successors.includes(p.number),
    )
    .map(processChoice)
  const own = ownOutputs(outputs, process.number)

  /** «Передать…»: только изменённые получатели. */
  const planOf = (v: Values): TransferPlan => {
    const id = output?.id as number
    const links: DistributionLink[] = []
    const picked = new Set(v.targets)
    for (const s of successors) {
      const set = pairSet(flows, process.number, s)
      if (set.has(id) === picked.has(s)) continue
      if (picked.has(s)) set.add(id)
      else set.delete(id)
      links.push({ target: s, output_ids: orderedIds(set, own) })
    }
    if (v.other) {
      const set = pairSet(flows, process.number, v.other)
      set.add(id)
      links.push({ target: v.other, output_ids: orderedIds(set, own) })
    }
    const kept = new Set(v.keep)
    return {
      links,
      removed: externals.filter((f) => !kept.has(f.id)).map((f) => f.id),
      external: v.external.trim() || null,
    }
  }

  // «Передать…»: снимаемые передачи-триггеры по текущему выбору
  const lost =
    mode === 'transfer'
      ? lostTriggers(
          flows,
          process.number,
          planOf({ name: '', targets, other, external, keep }).links,
        )
      : []

  const save = useMutation({
    mutationFn: async (v: Values) => {
      const name = v.name.trim()
      if (mode === 'rename') return renameOutput(output?.id as number, name)
      if (mode === 'create') {
        const body: OutputCreate = { process_number: process.number, name }
        const to = v.other ? [...v.targets, v.other] : v.targets
        if (to.length > 0) body.targets = to
        if (v.external.trim()) body.external = [v.external.trim()]
        return createOutput(body)
      }
      const plan = planOf(v)
      if (plan.links.length > 0) await setDistribution(process.number, plan.links)
      for (const id of plan.removed) await deleteFlow(id)
      if (plan.external)
        await createFlow({
          source_number: process.number,
          target_text: plan.external,
          name: output?.name ?? '',
        })
      return null
    },
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(TITLES[mode].done)
      onClose()
    },
    onError: async (error) => {
      // «Передать…» — запросы по очереди: часть могла записаться
      if (mode === 'transfer') await invalidateProcessData(queryClient)
      if (isDuplicate(error) && mode !== 'transfer')
        setError('name', { type: 'server', message: error.message }, { shouldFocus: true })
    },
  })
  const submit = handleSubmit((v) => {
    if (mode === 'rename' && v.name.trim() === output?.name) return onClose()
    if (mode === 'transfer') {
      const plan = planOf(v)
      if (plan.links.length === 0 && plan.removed.length === 0 && !plan.external) return onClose()
    }
    save.mutate(v)
  })
  const nameError = isDuplicate(save.error) && mode !== 'transfer'

  return (
    <Modal
      open
      title={`${TITLES[mode].title} · ${process.number}`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" form={FORM_ID} disabled={save.isPending}>
            {save.isPending ? 'Сохраняем…' : mode === 'create' ? 'Добавить' : 'Сохранить'}
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        className={styles.flowForm}
        aria-label={TITLES[mode].title}
        noValidate
        onSubmit={submit}
      >
        {mode === 'transfer' ? (
          <dl className={styles.flowFacts}>
            <div>
              <dt className="label">Выход</dt>
              <dd>{output?.name}</dd>
            </div>
          </dl>
        ) : (
          <Controller
            control={control}
            name="name"
            render={({ field }) => (
              <DictionaryPicker
                ref={field.ref}
                label="Название"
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
        {mode === 'rename' ? null : (
          <fieldset className={styles.conditionsField}>
            <legend className="label">Получатели</legend>
            {successors.length > 0 ? (
              <Controller
                control={control}
                name="targets"
                render={({ field }) => (
                  <div className={styles.checkList} role="group" aria-label="Последователи">
                    {successors.map((s) => (
                      <label key={s} className={styles.check}>
                        <input
                          type="checkbox"
                          checked={field.value.includes(s)}
                          onChange={(event) =>
                            field.onChange(
                              event.target.checked
                                ? [...field.value, s]
                                : field.value.filter((x) => x !== s),
                            )
                          }
                        />
                        {processText(s, byNumber)}
                      </label>
                    ))}
                  </div>
                )}
              />
            ) : (
              <p className={styles.muted}>Последователей нет</p>
            )}
            {externals.length > 0 ? (
              <Controller
                control={control}
                name="keep"
                render={({ field }) => (
                  <div className={styles.checkList} role="group" aria-label="Внешние получатели">
                    {externals.map((f) => (
                      <label key={f.id} className={styles.check}>
                        <input
                          type="checkbox"
                          checked={field.value.includes(f.id)}
                          onChange={(event) =>
                            field.onChange(
                              event.target.checked
                                ? [...field.value, f.id]
                                : field.value.filter((x) => x !== f.id),
                            )
                          }
                        />
                        {f.target_text}
                      </label>
                    ))}
                  </div>
                )}
              />
            ) : null}
            <Controller
              control={control}
              name="other"
              render={({ field }) => (
                <ProcessPicker
                  ref={field.ref}
                  name={field.name}
                  label="Другой процесс (необязательно)"
                  options={options}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                />
              )}
            />
            <Controller
              control={control}
              name="external"
              render={({ field }) => (
                <DictionaryPicker
                  ref={field.ref}
                  label="Внешняя сторона (необязательно)"
                  maxLength={TEXT_MAX}
                  onBlur={field.onBlur}
                  options={dictionaries.parties}
                  value={field.value}
                  onChange={field.onChange}
                  error={errors.external?.message}
                />
              )}
            />
            {unused ? (
              <p className={styles.roleNote} role="status">
                Без получателей выход будет «Не используется»
              </p>
            ) : null}
            {lost.map((f) => (
              <p key={f.id} className={styles.roleNote} role="status">
                {triggerWarning(f.target_number ?? '', byNumber.get(f.target_number ?? ''))}
              </p>
            ))}
          </fieldset>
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
