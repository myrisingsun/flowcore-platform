import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError } from '../../api/client'
import {
  deleteProcess,
  fetchProcessImpact,
  invalidateProcessData,
  PK,
  type Process,
  type ProcessImpact,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Modal, useToast } from '../../components'
import { plural } from '../home/format'
import styles from './Processes.module.css'

/**
 * Записи, которые остаются по номерам удалённой ветки (риски, связи, контрольные точки, условия
 * применимости, этапы, роли и артефакты гейтов — отдельными строками).
 */
const KEPT: Array<
  [
    Exclude<
      keyof ProcessImpact,
      | 'number'
      | 'risks'
      | 'flows'
      | 'control_points'
      | 'conditions'
      | 'stages'
      | 'roles'
      | 'gate_artifacts'
      | 'fingerprint'
    >,
    string,
  ]
> = [
  ['maturity_assessments', 'оценки зрелости'],
  ['it_assessments', 'ИТ-оценки'],
  ['it_systems', 'связи с ИТ-системами'],
  ['documents', 'ссылки на документы'],
  ['edits', 'версии правок'],
  ['fm_rows', 'строки функциональной матрицы'],
  ['diagrams', 'схемы процессов'],
]

const CHANGED = 'Ветка изменилась, числа обновлены — проверьте и повторите удаление.'

function ImpactText({ impact }: { impact: ProcessImpact }) {
  const kept = KEPT.filter(([key]) => impact[key] > 0)
  const n = impact.subprocesses
  const flows = impact.flows
  const points = impact.control_points
  const conditions = impact.conditions ?? 0
  const stages = impact.stages ?? 0
  const roles = impact.roles ?? 0
  const gateArtifacts = impact.gate_artifacts ?? 0
  return (
    <>
      <p>
        {n > 0
          ? `Будут удалены: процесс и ${n} ${plural(n, ['подпроцесс', 'подпроцесса', 'подпроцессов'])}.`
          : 'Будет удалён процесс (подпроцессов нет).'}
      </p>
      {kept.length > 0 ? (
        <>
          <p>Останутся по номеру:</p>
          <ul className={styles.impactList} aria-label="Останутся по номеру">
            {kept.map(([key, label]) => (
              <li key={key}>
                {label} — {impact[key]}
              </li>
            ))}
          </ul>
        </>
      ) : flows > 0 ||
        points > 0 ||
        conditions > 0 ||
        stages > 0 ||
        roles > 0 ||
        gateArtifacts > 0 ? null : (
        <p className={styles.muted}>Связанных записей нет.</p>
      )}
      {impact.risks > 0 ? <p>Риски получат флаг «разрыв» — {impact.risks}.</p> : null}
      {flows > 0 ? <p>Связи: {flows} — останутся, конец будет помечен «нет в перечне».</p> : null}
      {points > 0 ? <p>Контрольные точки: {points} — привязки останутся «разрывом».</p> : null}
      {conditions > 0 ? (
        <p>Условия применимости: {conditions} — останутся у номера «разрывом».</p>
      ) : null}
      {stages > 0 ? <p>Этапы: {stages} — останутся у номера «разрывом».</p> : null}
      {roles > 0 ? <p>Роли процесса: {roles} — останутся у номера «разрывом».</p> : null}
      {gateArtifacts > 0 ? (
        <p>Артефакты гейтов: {gateArtifacts} — их источник будет помечен «нет в перечне».</p>
      ) : null}
      <p className={styles.muted}>
        Если снова создать процесс с этим номером, записи снова будут связаны с ним.
      </p>
    </>
  )
}

/**
 * Удаление ветки (спринт 33, ADR-23): процесс и все процессы с номером «N.…». Числа связанных
 * записей — из `/impact`; удаление передаёт отпечаток состава ветки (`expected`) — если ветка
 * изменилась, сервер отвечает 409, числа перечитываются, удаление подтверждают снова.
 */
export function DeleteProcessDialog({
  process,
  onClose,
  onDeleted,
}: {
  process: Process
  onClose: () => void
  onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [changed, setChanged] = useState(false)
  const impact = useQuery({
    queryKey: PK.impact(process.number),
    queryFn: () => fetchProcessImpact(process.number),
    gcTime: 0,
  })
  const remove = useMutation({
    mutationFn: (confirmed: ProcessImpact) => deleteProcess(process.number, confirmed.fingerprint),
    onMutate: () => setChanged(false),
    onSuccess: async (_, { processes }) => {
      toast.show(
        processes > 1 ? `Удалено процессов: ${processes}` : `Процесс ${process.number} удалён`,
      )
      onDeleted()
      await invalidateProcessData(queryClient)
    },
    onError: async (error) => {
      if (!(error instanceof ApiError && error.status === 409)) return
      setChanged(true)
      // числа окна (impact) и дерево — заново
      await invalidateProcessData(queryClient)
    },
  })
  const error = remove.error && !changed ? errorText(remove.error) : changed ? CHANGED : null

  return (
    <Modal
      open
      title="Удалить процесс?"
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!impact.data || impact.isFetching || remove.isPending}
            onClick={() => impact.data && remove.mutate(impact.data)}
          >
            {remove.isPending ? 'Удаляем…' : 'Удалить'}
          </Button>
        </>
      }
    >
      <p className={styles.roleValue}>
        {process.number} «{process.name}»
      </p>
      {impact.isLoading ? (
        <p className={styles.muted}>Считаем связанные записи…</p>
      ) : impact.data ? (
        <ImpactText impact={impact.data} />
      ) : (
        <p role="alert" className={styles.error}>
          {errorText(impact.error)}
        </p>
      )}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </Modal>
  )
}
