import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { setDistribution, type Flow, type Output } from '../../api/processModel'
import { invalidateProcessData, type ProcessNode } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Chip, Modal, TableScroll, useToast } from '../../components'
import { useMediaQuery } from '../../hooks/useBreakpoint'
import { displayCode } from './model'
import { distributionLinks, lostTriggers, pairSet, transfersOf, triggerWarning } from './outputs'
import styles from './Processes.module.css'

/** Уже 640 px — список «выход → последователи галочками» вместо таблицы. */
const NARROW = '(max-width: 639px)'

type Sets = Map<string, Set<number>>

/**
 * Распределение выходов процесса по последователям (спринт 43, ADR-33): строки — выходы,
 * столбцы — последователи-процессы (код), в ячейках — галочки; внешние получатели — колонка
 * «Внешние» только для чтения. Строка без передач — «Не используется». «Сохранить» отправляет
 * один `PUT …/distribution` — только последователи, чей набор изменился; снимаемая передача
 * запускает последователя — сначала подтверждение о снятии триггера. «Отменить» возвращает
 * сохранённое. Гость видит таблицу без правки.
 */
export function OutputsMatrix({
  process,
  outputs,
  successors,
  flows,
  byNumber,
  canEdit,
}: {
  process: { number: string }
  /** выходы процесса по порядку */
  outputs: readonly Output[]
  /** последователи-процессы (есть в перечне) */
  successors: readonly string[]
  flows: readonly Flow[]
  byNumber: ReadonlyMap<string, ProcessNode>
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const narrow = useMediaQuery(NARROW)
  const initial: Sets = new Map(successors.map((s) => [s, pairSet(flows, process.number, s)]))
  // изменённые наборы поверх сохранённых; null — правок нет (после сохранения данные перечитаны)
  const [draft, setDraft] = useState<Sets | null>(null)
  const current: Sets = new Map(
    successors.map((s) => [s, draft?.get(s) ?? (initial.get(s) as Set<number>)]),
  )
  const links = distributionLinks(initial, current, outputs)
  const dirty = links.length > 0
  // снимаемые передачи-триггеры: сохранение — после подтверждения
  const lost = lostTriggers(flows, process.number, links)
  const [confirming, setConfirming] = useState(false)
  const save = useMutation({
    mutationFn: () => setDistribution(process.number, links),
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      setDraft(null)
      toast.show('Распределение сохранено')
    },
  })
  const toggle = (target: string, id: number, on: boolean) => {
    const next: Sets = new Map(draft ?? [])
    const set = new Set(current.get(target))
    if (on) set.add(id)
    else set.delete(id)
    next.set(target, set)
    setDraft(next)
    save.reset()
  }
  const code = (number: string) => {
    const p = byNumber.get(number)
    return p ? displayCode(p) : number
  }
  const fullName = (number: string) => {
    const p = byNumber.get(number)
    return p ? `${displayCode(p)} — ${p.name}` : number
  }
  const rows = outputs.map((o) => {
    const external = transfersOf(flows, o.id)
      .map((f) => f.target_text)
      .filter((t): t is string => t !== null)
    const unused = external.length === 0 && successors.every((s) => !current.get(s)?.has(o.id))
    return { output: o, external, unused }
  })
  const box = (o: Output, target: string) => (
    <input
      type="checkbox"
      aria-label={`${o.name} → ${code(target)}`}
      checked={current.get(target)?.has(o.id) ?? false}
      disabled={!canEdit || save.isPending}
      onChange={(event) => toggle(target, o.id, event.target.checked)}
    />
  )
  const unusedChip = <Chip tone="undefined">Не используется</Chip>

  return (
    <section className={styles.matrixSection} aria-label="Распределение выходов">
      <h4 className="label">Распределение выходов</h4>
      {narrow ? (
        <ul className={styles.matrixList} aria-label="Выходы и последователи">
          {rows.map(({ output, external, unused }) => (
            <li key={output.id} className={styles.matrixItem}>
              <span className={styles.flowTitle}>
                <span className={styles.flowName}>{output.name}</span>
                {unused ? unusedChip : null}
              </span>
              <div className={styles.checkList}>
                {successors.map((s) => (
                  <label key={s} className={styles.check}>
                    {box(output, s)}
                    <span aria-hidden="true">{fullName(s)}</span>
                  </label>
                ))}
              </div>
              {external.length > 0 ? (
                <span className={styles.roleNote}>Внешние: {external.join(', ')}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <TableScroll stickyFirst>
          <table className={styles.matrix} aria-label="Выходы и последователи">
            <thead>
              <tr>
                <th scope="col">Выход</th>
                {successors.map((s) => (
                  <th key={s} scope="col" className={styles.matrixCell} title={fullName(s)}>
                    {code(s)}
                  </th>
                ))}
                <th scope="col">Внешние</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ output, external, unused }) => (
                <tr key={output.id} data-unused={unused ? '' : undefined}>
                  <th scope="row">
                    <span className={styles.flowTitle}>
                      <span className={styles.flowName}>{output.name}</span>
                      {unused ? unusedChip : null}
                    </span>
                  </th>
                  {successors.map((s) => (
                    <td key={s} className={styles.matrixCell}>
                      {box(output, s)}
                    </td>
                  ))}
                  <td className={styles.muted}>
                    {external.length > 0 ? external.join(', ') : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
      {canEdit ? (
        <div className={styles.pointActions}>
          <Button
            variant="secondary"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setDraft(null)
              save.reset()
            }}
          >
            Отменить
          </Button>
          <Button
            disabled={!dirty || save.isPending}
            onClick={() => (lost.length > 0 ? setConfirming(true) : save.mutate())}
          >
            {save.isPending ? 'Сохраняем…' : 'Сохранить'}
          </Button>
        </div>
      ) : null}
      {confirming ? (
        <Modal
          open
          title="Снять триггер?"
          onClose={() => setConfirming(false)}
          actions={
            <>
              <Button variant="text" onClick={() => setConfirming(false)}>
                Отмена
              </Button>
              <Button
                onClick={() => {
                  setConfirming(false)
                  save.mutate()
                }}
              >
                Сохранить
              </Button>
            </>
          }
        >
          {lost.map((f) => (
            <p key={f.id} className={styles.roleNote}>
              {triggerWarning(f.target_number ?? '', byNumber.get(f.target_number ?? ''))}
            </p>
          ))}
        </Modal>
      ) : null}
      {save.error ? (
        <p role="alert" className={styles.error}>
          {errorText(save.error)}
        </p>
      ) : null}
    </section>
  )
}
