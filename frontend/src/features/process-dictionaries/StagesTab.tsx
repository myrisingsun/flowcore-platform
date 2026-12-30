import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { putStageOrder, type Gate, type ProcessModel, type Stage } from '../../api/processModel'
import { invalidateProcessData } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Card } from '../../components'
import { cx } from '../../components/cx'
import { conditionLookup, type ConditionLookup } from '../process-model/conditions'
import { useCanEdit } from '../useCanEdit'
import { GateSummary, StageDialog } from './StageDialog'
import styles from './ProcessDictionaries.module.css'

type Step = -1 | 1

/** Строка этапа: номер, название и описание, гейт с артефактами, порядок. */
function StageRow({
  stage,
  gate,
  first,
  last,
  lookup,
  canEdit,
  busy,
  onOpen,
  onMove,
}: {
  stage: Stage
  gate: Gate | undefined
  first: boolean
  last: boolean
  lookup: ConditionLookup
  canEdit: boolean
  /** порядок сохраняется */
  busy: boolean
  onOpen: () => void
  onMove: (step: Step) => void
}) {
  const move = (step: Step, label: string, edge: boolean) => (
    <Button
      variant="secondary"
      data-move={step}
      aria-label={`Этап ${stage.number} «${stage.name}»: ${label.toLowerCase()}`}
      disabled={edge}
      // при сохранении не `disabled`: кнопка потеряла бы фокус
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onMove(step)
      }}
    >
      {label}
    </Button>
  )
  return (
    <li className={styles.stage} data-stage={stage.id}>
      <span className={styles.stageNumber}>{stage.number}</span>
      <div className={styles.stageAbout}>
        <button
          type="button"
          data-stage-name
          className={cx(styles.linkButton, styles.stageName)}
          onClick={onOpen}
        >
          {stage.name}
        </button>
        {stage.description ? <p className={styles.stageText}>{stage.description}</p> : null}
      </div>
      <div className={styles.stageGate}>
        {gate ? (
          <GateSummary gate={gate} lookup={lookup} limit={3} onMore={onOpen} />
        ) : (
          <p className={styles.muted}>Гейта нет</p>
        )}
      </div>
      {canEdit ? (
        <div className={styles.stageMoves}>
          {move(-1, 'Выше', first)}
          {move(1, 'Ниже', last)}
        </div>
      ) : null}
    </li>
  )
}

/**
 * Вкладка «Этапы и гейты» (спринт 56, ADR-45): этапы проекта по порядку, у каждого — гейт, который
 * его завершает, и артефакты гейта. Порядок — кнопками «Выше» и «Ниже», отказ сервера (порядок
 * нарушит этапы процессов) — его текстом. В адресе — только id этапа открытого окна.
 */
export function StagesTab({
  model,
  openId,
  onOpen,
}: {
  model: ProcessModel
  /** id этапа из адреса страницы */
  openId: number | null
  onOpen: (id: number | null) => void
}) {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [status, setStatus] = useState('')
  const list = useRef<HTMLOListElement>(null)
  const stages = useMemo(
    () => [...(model.stages ?? [])].sort((a, b) => a.number - b.number),
    [model.stages],
  )
  const gates = new Map((model.gates ?? []).map((g) => [g.stage_id, g]))
  const lookup = useMemo(() => conditionLookup(model.conditions ?? []), [model.conditions])
  /**
   * Окно этого этапа закрыто здесь, а адрес ещё прежний: он обновляется позже и может отстать от
   * перечитанного справочника. Без отметки свой удалённый этап принимался за удалённый другим.
   */
  const [closedId, setClosedId] = useState<number | null>(null)
  if (closedId !== null && closedId !== openId) setClosedId(null)
  const wantedId = openId === closedId ? null : openId
  const opened = wantedId === null ? undefined : stages.find((s) => s.id === wantedId)

  /**
   * Этап адреса пропал из справочника: открытое окно остаётся (введённое не теряется) с
   * сообщением, id убирается из адреса. Этапа не было и раньше (старая ссылка) — сообщение на вкладке.
   */
  const [last, setLast] = useState<Stage | null>(null)
  const [gone, setGone] = useState<Stage | 'unknown' | null>(null)
  if (opened && opened !== last) {
    setLast(opened)
    setGone(null)
  }
  const missing = wantedId !== null && !opened
  if (missing && gone === null) setGone(last?.id === openId ? last : 'unknown')
  useEffect(() => {
    if (missing) onOpen(null)
  }, [missing, onOpen])
  const shown = opened ?? (gone !== 'unknown' ? gone : null)
  const close = () => {
    setGone(null)
    setLast(null)
    setClosedId(openId)
    if (openId !== null) onOpen(null)
  }

  /** сдвинутый этап: когда список перерисован в новом порядке, фокус — на его кнопке */
  const moved = useRef<{ id: number; step: Step } | null>(null)
  /** удалённый этап: после перечитывания списка фокус — на этап, вставший на его место */
  const removed = useRef<{ id: number; index: number } | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  const order = useMutation({
    mutationFn: ({ ids }: { ids: number[]; id: number; step: Step; place: number }) =>
      putStageOrder(ids),
    onSuccess: async (_, { id, step, place }) => {
      moved.current = { id, step }
      await invalidateProcessData(queryClient)
      setStatus(`Этап теперь ${place}-й из ${stages.length}`)
    },
    // состав этапов мог измениться — список перечитывается, отказ остаётся на экране
    onError: () => invalidateProcessData(queryClient),
  })
  useEffect(() => {
    if (removed.current && !stages.some((s) => s.id === removed.current?.id)) {
      const { index } = removed.current
      removed.current = null
      const names = list.current?.querySelectorAll<HTMLElement>('[data-stage-name]')
      ;(names?.[index] ?? names?.[index - 1] ?? add.current)?.focus()
    }
    if (!moved.current) return
    const { id, step } = moved.current
    moved.current = null
    const row = list.current?.querySelector(`[data-stage="${id}"]`)
    const same = row?.querySelector<HTMLButtonElement>(`[data-move="${step}"]`)
    // этап дошёл до края: его кнопка недоступна — фокус на соседнюю
    const target = same?.disabled
      ? row?.querySelector<HTMLButtonElement>(`[data-move="${-step}"]`)
      : same
    target?.focus()
  }, [stages])

  const move = (index: number, step: Step) => {
    const ids = stages.map((s) => s.id)
    const [id] = ids.splice(index, 1)
    ids.splice(index + step, 0, id)
    setStatus('')
    order.mutate({ ids, id, step, place: index + step + 1 })
  }

  const gateCount = stages.filter((s) => gates.has(s.id)).length
  return (
    <>
      <Card className={styles.stageToolbar}>
        <p className={styles.state}>
          {stages.length === 0
            ? 'Этапы проекта и гейты — решения, которые их завершают.'
            : `Этапов — ${stages.length}, гейтов — ${gateCount}. Гейт завершает этап; у этапа не больше одного гейта.`}
        </p>
        {canEdit ? (
          <Button ref={add} onClick={() => setCreating(true)}>
            + Этап
          </Button>
        ) : null}
      </Card>
      {order.error ? (
        <p role="alert" className={styles.error}>
          {errorText(order.error)}
        </p>
      ) : null}
      {gone === 'unknown' ? (
        <p role="alert" className={styles.error}>
          Этапа из ссылки нет в справочнике: возможно, его удалили.
        </p>
      ) : null}
      <p role="status" className="visually-hidden">
        {status}
      </p>
      <Card>
        {stages.length === 0 ? (
          <p className={styles.state}>
            Этапов пока нет.
            {canEdit
              ? ' Добавьте первый кнопкой «+ Этап» или загрузите список из Excel.'
              : ' Их добавляют администратор и пользователь.'}
          </p>
        ) : (
          <ol ref={list} className={styles.stages} aria-label="Этапы и гейты">
            {stages.map((stage, index) => (
              <StageRow
                key={stage.id}
                stage={stage}
                gate={gates.get(stage.id)}
                first={index === 0}
                last={index === stages.length - 1}
                lookup={lookup}
                canEdit={canEdit}
                busy={order.isPending}
                onOpen={() => {
                  // адрес после закрытия мог ещё не обновиться
                  setClosedId(null)
                  onOpen(stage.id)
                }}
                onMove={(step) => move(index, step)}
              />
            ))}
          </ol>
        )}
      </Card>
      {shown ? (
        <StageDialog
          key={shown.id}
          stage={shown}
          gate={gates.get(shown.id)}
          model={model}
          lookup={lookup}
          gone={!opened}
          onClose={close}
          onDeleted={() => {
            removed.current = { id: shown.id, index: stages.findIndex((s) => s.id === shown.id) }
            close()
          }}
        />
      ) : null}
      {creating ? (
        <StageDialog model={model} lookup={lookup} onClose={() => setCreating(false)} />
      ) : null}
    </>
  )
}
