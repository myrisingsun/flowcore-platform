import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { z } from 'zod'
import {
  fetchProcessModel,
  PMK,
  putProcessConditions,
  type Condition,
} from '../../api/processModel'
import { invalidateProcessData, type Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, useToast } from '../../components'
import {
  conditionGroups,
  conditionLookup,
  groupText,
  orderValueIds,
  sortedConditions,
  type ConditionLookup,
} from '../process-model/conditions'
import { ConditionsDialog } from '../process-model/ConditionsDialog'
import { ConditionsField } from './ConditionsField'
import styles from './Processes.module.css'

const FORM_ID = 'process-conditions-form'
/** Значений у процесса — не больше (API). */
const IDS_MAX = 200

const schema = z.object({
  value_ids: z.array(z.number()).max(IDS_MAX, `Не более ${IDS_MAX} значений у процесса`),
})
type Values = z.infer<typeof schema>

/** Правка условий процесса: отметки по условиям; сохранение — один `PUT` в порядке справочника. */
function ConditionsForm({
  process,
  conditions,
  lookup,
  current,
  onDone,
}: {
  process: Process
  conditions: readonly Condition[]
  lookup: ConditionLookup
  current: number[]
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const {
    control,
    handleSubmit,
    formState: { isDirty },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { value_ids: current },
  })
  const save = useMutation({
    mutationFn: (v: Values) =>
      putProcessConditions(process.number, orderValueIds(v.value_ids, lookup)),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show('Условия применимости сохранены')
      onDone()
    },
  })
  const submit = handleSubmit((v) => (isDirty ? save.mutate(v) : onDone()))
  return (
    <form
      id={FORM_ID}
      className={styles.flowForm}
      aria-label="Правка условий применимости"
      noValidate
      onSubmit={submit}
    >
      <Controller
        control={control}
        name="value_ids"
        render={({ field, fieldState }) => (
          <>
            <ConditionsField
              label="Действует при"
              conditions={conditions}
              value={field.value}
              onChange={field.onChange}
            />
            {fieldState.error ? (
              <p role="alert" className={styles.error}>
                {fieldState.error.message}
              </p>
            ) : null}
          </>
        )}
      />
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
      <div className={styles.pointActions}>
        <span className={styles.pointSpacer} />
        <Button variant="text" onClick={onDone}>
          Отмена
        </Button>
        <Button type="submit" form={FORM_ID} disabled={save.isPending}>
          {save.isPending ? 'Сохраняем…' : 'Сохранить'}
        </Button>
      </div>
    </form>
  )
}

/**
 * Раздел «Условия применимости» вкладки «Входы и выходы» карточки процесса (спринт 39, ADR-29):
 * по каждому условию — значения, при которых процесс действует; ничего не отмечено — действует
 * всегда. Admin и пользователь правят условия (сохранение — один `PUT`), гость — только
 * просмотр. У типов вкладки «Входы и выходы» нет — условий у них не бывает.
 */
export function ProcessConditions({
  process,
  editable,
}: {
  process: Process
  /** режим правки карточки (ADR-40): «Изменить условия» */
  editable: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [dictionary, setDictionary] = useState(false)
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const conditions = useMemo(() => sortedConditions(model.data?.conditions ?? []), [model.data])
  const lookup = useMemo(() => conditionLookup(conditions), [conditions])
  const current = useMemo(
    () =>
      orderValueIds(
        (model.data?.process_conditions ?? [])
          .filter((row) => row.process_number === process.number)
          .flatMap((row) => row.value_ids),
        lookup,
      ),
    [model.data, process.number, lookup],
  )
  const groups = conditionGroups(current, lookup)

  return (
    <section className={styles.pointsSection} aria-label="Условия применимости">
      <div className={styles.flowHead}>
        <h4 className={styles.panelSubtitle}>Условия применимости</h4>
        <div className={styles.flowHeadActions}>
          <Button variant="text" className={styles.flowButton} onClick={() => setDictionary(true)}>
            Условия
          </Button>
          {editable && !editing && model.data ? (
            <Button
              variant="secondary"
              className={styles.flowButton}
              onClick={() => setEditing(true)}
            >
              Изменить условия
            </Button>
          ) : null}
        </div>
      </div>
      {model.isLoading ? (
        <p className={styles.muted}>Загрузка условий…</p>
      ) : model.error ? (
        <p className={styles.error}>{errorText(model.error)}</p>
      ) : editable && editing ? (
        <ConditionsForm
          process={process}
          conditions={conditions}
          lookup={lookup}
          current={current}
          onDone={() => setEditing(false)}
        />
      ) : groups.length === 0 ? (
        <p className={styles.muted}>Действует всегда</p>
      ) : (
        <ul className={styles.linkList} aria-label="Условия применимости процесса">
          {groups.map((group) => (
            <li key={group.condition.id} className={styles.flowItem}>
              {groupText(group)}
            </li>
          ))}
        </ul>
      )}
      {dictionary ? <ConditionsDialog onClose={() => setDictionary(false)} /> : null}
    </section>
  )
}
