import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
  deleteFlow,
  deleteLink,
  deleteOutput,
  fetchProcessModel,
  PMK,
  type Flow,
  type Output,
} from '../../api/processModel'
import {
  fetchProcessTree,
  invalidateProcessData,
  PK,
  type Process,
  type ProcessNode,
} from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Chip, Modal, useToast } from '../../components'
import {
  conditionLookup,
  conditionsText,
  sortedConditions,
  type ConditionLookup,
} from '../process-model/conditions'
import { FlowForm, type FlowDirection } from './FlowForm'
import { LinkForm } from './LinkForm'
import { ARTIFACT_KIND_LABELS } from './dictionaryOptions'
import { displayCode, flatten, flowNameText } from './model'
import { OutputForm, type OutputFormMode } from './OutputForm'
import { ownOutputs, processName, recipientsWord, successorsOf, transfersOf } from './outputs'
import { OutputsMatrix } from './OutputsMatrix'
import styles from './Processes.module.css'

const processText = (p: ProcessNode) => `${displayCode(p)} — ${p.name}`

type ByNumber = ReadonlyMap<string, ProcessNode>

/** Сторона передачи словами: процесс «код — название», номер разрыва, внешняя сторона. */
function sideText(
  number: string | null,
  text: string | null,
  missing: boolean,
  byNumber: ByNumber,
): string | null {
  if (number) {
    const other = missing ? undefined : byNumber.get(number)
    return other ? processText(other) : number
  }
  return text?.trim() || null
}

/** Другая сторона связи: процесс — кнопкой, разрыв, внешняя сторона или «не указан». */
function Side({
  number,
  text,
  missing,
  byNumber,
  onOpen,
}: {
  number: string | null
  text: string | null
  missing: boolean
  byNumber: ByNumber
  onOpen: (number: string) => void
}) {
  if (number) {
    const other = missing ? undefined : byNumber.get(number)
    if (other)
      return (
        <button type="button" className={styles.nameButton} onClick={() => onOpen(number)}>
          {processText(other)}
        </button>
      )
    return (
      <>
        {number}
        {missing ? <Chip tone="undefined">нет в перечне</Chip> : null}
      </>
    )
  }
  if (text)
    return (
      <>
        {text} <span className={styles.muted}>внешняя сторона</span>
      </>
    )
  return <span className={styles.muted}>не указан</span>
}

/** Получатель передачи выхода чипом: «→ код — название» (процесс — кнопкой), «→ Покупатель». */
function Recipient({
  flow,
  byNumber,
  onOpen,
}: {
  flow: Flow
  byNumber: ByNumber
  onOpen: (number: string) => void
}) {
  const number = flow.target_number
  const other = number && !flow.target_missing ? byNumber.get(number) : undefined
  return (
    <Chip className={styles.recipientChip}>
      <span aria-hidden="true">→&nbsp;</span>
      {other ? (
        <button
          type="button"
          className={styles.nameButton}
          onClick={() => onOpen(number as string)}
        >
          {processText(other)}
        </button>
      ) : number ? (
        <>
          {number}
          {flow.target_missing ? <>&nbsp;· нет в перечне</> : null}
        </>
      ) : (
        flow.target_text?.trim() || 'не указан'
      )}
    </Chip>
  )
}

/** Подробности передачи: примечание и условия. */
function FlowNotes({ flow, lookup }: { flow: Flow; lookup: ConditionLookup }) {
  const when = conditionsText(flow.condition_value_ids ?? [], lookup)
  return (
    <>
      {flow.note ? <span className={styles.roleNote}>{flow.note}</span> : null}
      {when ? <span className={styles.roleNote}>Условия: {when}</span> : null}
    </>
  )
}

/** Входы процесса одной стороны: предшественник, внешняя сторона или «не указан». */
interface InputGroup {
  key: string
  kind: 'process' | 'external' | 'none'
  number: string | null
  text: string | null
  missing: boolean
  flows: Flow[]
}

const GROUP_ORDER: InputGroup['kind'][] = ['process', 'external', 'none']

/** Входы по источникам: предшественники, внешние стороны, без источника — по первой передаче. */
function inputGroups(flows: readonly Flow[]): InputGroup[] {
  const groups = new Map<string, InputGroup>()
  for (const f of flows) {
    const text = f.source_text?.trim() || null
    const kind = f.source_number ? 'process' : text ? 'external' : 'none'
    const key =
      kind === 'process' ? `p:${f.source_number}` : kind === 'external' ? `e:${text}` : 'none'
    const group = groups.get(key) ?? {
      key,
      kind,
      number: f.source_number,
      text,
      missing: f.source_missing,
      flows: [],
    }
    group.flows.push(f)
    groups.set(key, group)
  }
  return GROUP_ORDER.flatMap((kind) => [...groups.values()].filter((g) => g.kind === kind))
}

/** Строка колонки «Выходы»: выход справочника или передачи без выхода (по названию). */
interface OutputRow {
  key: string
  title: string
  output: Output | null
  transfers: Flow[]
}

function outputRows(own: readonly Output[], flows: readonly Flow[]): OutputRow[] {
  const ids = new Set(own.map((o) => o.id))
  const rows: OutputRow[] = own.map((o) => ({
    key: `o:${o.id}`,
    title: o.name,
    output: o,
    transfers: transfersOf(flows, o.id),
  }))
  // без выхода: связь без названия, внешняя сторона без названия (ADR-31)
  const loose = new Map<string, OutputRow>()
  for (const f of flows) {
    if (f.output_id !== null && ids.has(f.output_id)) continue
    const title = flowNameText(f.name)
    const row = loose.get(title) ?? { key: `n:${title}`, title, output: null, transfers: [] }
    row.transfers.push(f)
    loose.set(title, row)
  }
  return [...rows, ...loose.values()]
}

type Dialog =
  | { kind: 'flow'; direction: FlowDirection; flow?: Flow }
  | { kind: 'link'; direction: FlowDirection; other?: string }
  | { kind: 'output'; mode: OutputFormMode; output?: Output }
  | {
      kind: 'confirm'
      title: string
      label: string
      text: string
      done: string
      run: () => Promise<void>
    }

/** Подтверждение удаления: название, пояснение, «Удалить». */
function ConfirmDelete({
  dialog,
  onClose,
}: {
  dialog: Extract<Dialog, { kind: 'confirm' }>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const remove = useMutation({
    mutationFn: dialog.run,
    onSuccess: async () => {
      await invalidateProcessData(queryClient)
      toast.show(dialog.done)
      onClose()
    },
  })
  return (
    <Modal
      open
      title={dialog.title}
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
      <p className={styles.roleValue}>«{dialog.label}»</p>
      <p className={styles.muted}>{dialog.text}</p>
      {remove.error ? (
        <p role="alert" className={styles.error}>
          {errorText(remove.error)}
        </p>
      ) : null}
    </Modal>
  )
}

/**
 * Вкладка «Входы и выходы» карточки процесса (спринт 35, ADR-25; спринт 43, ADR-33): входы
 * слева, выходы справа (на телефоне — столбцом). Колонка «Выходы» — справочник выходов процесса: название, получатели чипами («→ код — название»,
 * «→ внешняя сторона»), у выхода без передач — «Не используется»; передачи без выхода (связь
 * без названия) — строкой «Без названия». Колонка «Входы» — по источникам: предшественник и
 * полученные от него выходы («Изменить набор» — `LinkForm` этой пары), внешние стороны, входы
 * без источника. Под колонками — «Распределение выходов» (`OutputsMatrix`), если у процесса
 * есть выход и последователь-процесс. Admin и пользователь правят (удаление — с
 * подтверждением), гость — только просмотр.
 *
 * Вёрстка (спринт 51): шапка колонки — заголовок со счётчиком, в правке справа кнопки колонки.
 * Элемент входа — источник, под ним выходы приглушённо («Без названия», если пусто); в правке
 * последней идёт строка действий. У элемента с одной передачей её «Изменить» — в той же строке,
 * у нескольких передач — строка действий под каждой.
 */
export function ProcessFlows({
  process,
  onOpen,
  editable,
}: {
  process: Process
  /** открыть карточку процесса на другой стороне связи */
  onOpen: (number: string) => void
  /** режим правки карточки (ADR-40): кнопки ввода и правки связей и выходов */
  editable: boolean
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  // названия и коды процессов на другой стороне — из перечня (кэш страницы)
  const tree = useQuery({ queryKey: PK.tree, queryFn: fetchProcessTree, staleTime: 60_000 })
  const processes = useMemo(() => flatten(tree.data ?? []), [tree.data])
  const byNumber = useMemo(() => new Map(processes.map((p) => [p.number, p])), [processes])
  // условия связей (спринт 39): справочник — в том же ответе
  const conditions = useMemo(() => sortedConditions(model.data?.conditions ?? []), [model.data])
  const lookup = useMemo(() => conditionLookup(conditions), [conditions])

  if (model.isLoading) return <p className={styles.muted}>Загрузка связей…</p>
  if (model.error || !model.data) return <p className={styles.error}>{errorText(model.error)}</p>
  const flows = model.data.flows
  const outputs = model.data.outputs ?? []
  const number = process.number
  const own = ownOutputs(outputs, number)
  const inputs = flows.filter((f) => f.target_number === number)
  const groups = inputGroups(inputs)
  const rows = outputRows(
    own,
    flows.filter((f) => f.source_number === number),
  )
  // вид записи справочника у выхода (ADR-35); не указан — подписи нет
  const kindOf = new Map(
    (model.data.artifacts ?? []).flatMap((a) =>
      a.kind ? [[a.id, ARTIFACT_KIND_LABELS[a.kind]]] : [],
    ),
  )
  const successors = successorsOf(flows, number).filter((s) => byNumber.has(s))
  const close = () => setDialog(null)

  /** Подтверждение удаления выхода: число получателей и процессы, которые выход запускает. */
  const deleteOutputDialog = (output: Output, transfers: readonly Flow[]): Dialog => {
    const used = transfers.length
    const started = transfers
      .filter((f) => f.is_trigger && f.target_number)
      .map((f) => processName(f.target_number as string, byNumber.get(f.target_number as string)))
    const trigger =
      started.length === 0
        ? ''
        : started.length === 1
          ? `. Выход запускает процесс ${started[0]} — триггер будет снят`
          : `. Выход запускает процессы ${started.join(', ')} — триггеры будут сняты`
    return {
      kind: 'confirm',
      title: 'Удалить выход?',
      label: output.name,
      text:
        used > 0
          ? `Выход передаётся ${used} ${recipientsWord(used)} — передачи будут удалены${trigger}`
          : 'Выход не используется — передач нет',
      done: 'Выход удалён',
      run: () => deleteOutput(output.id),
    }
  }
  const deleteFlowDialog = (flow: Flow, label: string): Dialog => ({
    kind: 'confirm',
    title: 'Удалить связь?',
    label,
    text: 'Связь исчезнет у источника и у получателя.',
    done: 'Связь удалена',
    run: () => deleteFlow(flow.id),
  })
  const deleteLinkDialog = (source: string, label: string): Dialog => ({
    kind: 'confirm',
    title: 'Удалить связь?',
    label,
    text: 'Все передачи связи исчезнут у источника и у получателя; выходы останутся у источника.',
    done: 'Связь удалена',
    run: () => deleteLink(source, number),
  })

  /** Кнопки входа: «Изменить» (`FlowForm`), у внешней стороны и входа без источника — «Удалить». */
  const inputButtons = (flow: Flow, group: InputGroup, from: string) => {
    const title = flowNameText(flow.name)
    return [
      <Button
        key={`edit-${flow.id}`}
        variant="text"
        className={styles.flowButton}
        aria-label={`Изменить вход «${title}»${from}`}
        onClick={() => setDialog({ kind: 'flow', direction: 'in', flow })}
      >
        Изменить
      </Button>,
      group.kind === 'process' ? null : (
        <Button
          key={`delete-${flow.id}`}
          variant="text"
          className={styles.flowButton}
          aria-label={`Удалить вход «${title}»${from}`}
          onClick={() => setDialog(deleteFlowDialog(flow, `${title}${from}`))}
        >
          Удалить
        </Button>
      ),
    ]
  }
  /** Кнопки связи с предшественником: «Изменить набор» (`LinkForm`) и «Удалить связь». */
  const linkButtons = (group: InputGroup, source: string | null) =>
    group.kind === 'process' && group.number
      ? [
          group.missing ? null : (
            <Button
              key="set"
              variant="text"
              className={styles.flowButton}
              aria-label={`Изменить набор связи с ${source}`}
              onClick={() =>
                setDialog({ kind: 'link', direction: 'in', other: group.number as string })
              }
            >
              Изменить набор
            </Button>
          ),
          <Button
            key="unlink"
            variant="text"
            className={styles.flowButton}
            aria-label={`Удалить связь с ${source}`}
            onClick={() => setDialog(deleteLinkDialog(group.number as string, source as string))}
          >
            Удалить связь
          </Button>,
        ]
      : []
  /** Кнопки передачи выхода: «Изменить», у передачи без выхода — «Удалить». */
  const transferButtons = (flow: Flow, title: string, output: Output | null) => {
    const label =
      sideText(flow.target_number, flow.target_text, flow.target_missing, byNumber) ?? 'не указан'
    return [
      <Button
        key={`edit-${flow.id}`}
        variant="text"
        className={styles.flowButton}
        aria-label={`Изменить передачу «${title}» → ${label}`}
        onClick={() => setDialog({ kind: 'flow', direction: 'out', flow })}
      >
        Изменить
      </Button>,
      output ? null : (
        <Button
          key={`delete-${flow.id}`}
          variant="text"
          className={styles.flowButton}
          aria-label={`Удалить передачу «${title}» → ${label}`}
          onClick={() => setDialog(deleteFlowDialog(flow, label))}
        >
          Удалить
        </Button>
      ),
    ]
  }
  /** Кнопки выхода: «Передать…», «Переименовать», «Удалить». */
  const outputButtons = (output: Output | null, title: string, transfers: readonly Flow[]) =>
    output
      ? [
          <Button
            key="transfer"
            variant="text"
            className={styles.flowButton}
            aria-label={`Передать выход «${title}»`}
            onClick={() => setDialog({ kind: 'output', mode: 'transfer', output })}
          >
            Передать…
          </Button>,
          <Button
            key="rename"
            variant="text"
            className={styles.flowButton}
            aria-label={`Переименовать выход «${title}»`}
            onClick={() => setDialog({ kind: 'output', mode: 'rename', output })}
          >
            Переименовать
          </Button>,
          <Button
            key="delete"
            variant="text"
            className={styles.flowButton}
            aria-label={`Удалить выход «${title}»`}
            onClick={() => setDialog(deleteOutputDialog(output, transfers))}
          >
            Удалить
          </Button>,
        ]
      : []

  return (
    <>
      <section className={styles.flowColumns} aria-label="Входы и выходы">
        <div className={styles.flowColumn}>
          <div className={styles.flowHead}>
            <h4 className={styles.panelSubtitle}>Входы · {inputs.length}</h4>
            {editable ? (
              <div className={styles.flowHeadActions}>
                <Button
                  variant="secondary"
                  className={styles.flowButton}
                  onClick={() => setDialog({ kind: 'link', direction: 'in' })}
                >
                  + Предшественник
                </Button>
                <Button
                  variant="secondary"
                  className={styles.flowButton}
                  onClick={() => setDialog({ kind: 'flow', direction: 'in' })}
                >
                  + От внешней стороны
                </Button>
              </div>
            ) : null}
          </div>
          {groups.length === 0 ? (
            <p className={styles.muted}>Входов нет</p>
          ) : (
            <ul className={styles.linkList} aria-label="Входы">
              {groups.map((group) => {
                const source = sideText(group.number, group.text, group.missing, byNumber)
                const from = source ? ` от ${source}` : ''
                // одна передача — её кнопки в общей строке действий элемента
                const single = group.flows.length === 1
                const actions = editable
                  ? [
                      ...(single ? inputButtons(group.flows[0], group, from) : []),
                      ...linkButtons(group, source),
                    ].filter(Boolean)
                  : []
                return (
                  <li key={group.key} className={styles.ioItem}>
                    <span className={styles.flowTitle}>
                      <span className={styles.flowName}>
                        <Side
                          number={group.number}
                          text={group.text}
                          missing={group.missing}
                          byNumber={byNumber}
                          onOpen={onOpen}
                        />
                      </span>
                    </span>
                    <ul
                      className={styles.recipients}
                      aria-label={source ? `Входы от ${source}` : 'Входы без источника'}
                    >
                      {group.flows.map((flow) => (
                        <li key={flow.id} className={styles.recipient}>
                          <span className={styles.flowTitle}>
                            <span className={styles.muted}>{flowNameText(flow.name)}</span>
                            {flow.is_trigger ? <Chip>Запускает процесс</Chip> : null}
                          </span>
                          <FlowNotes flow={flow} lookup={lookup} />
                          {editable && !single ? (
                            <div className={styles.ioActions}>
                              {inputButtons(flow, group, from)}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    {actions.length > 0 ? <div className={styles.ioActions}>{actions}</div> : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className={styles.flowColumn}>
          <div className={styles.flowHead}>
            <h4 className={styles.panelSubtitle}>Выходы · {own.length}</h4>
            {editable ? (
              <div className={styles.flowHeadActions}>
                <Button
                  variant="secondary"
                  className={styles.flowButton}
                  onClick={() => setDialog({ kind: 'output', mode: 'create' })}
                >
                  + Выход
                </Button>
                <Button
                  variant="secondary"
                  className={styles.flowButton}
                  onClick={() => setDialog({ kind: 'link', direction: 'out' })}
                >
                  + Последователь
                </Button>
              </div>
            ) : null}
          </div>
          {rows.length === 0 ? (
            <p className={styles.muted}>Выходов нет</p>
          ) : (
            <ul className={styles.linkList} aria-label="Выходы">
              {rows.map(({ key, title, output, transfers }) => {
                // одна передача — её кнопки в общей строке действий выхода
                const single = transfers.length === 1
                const actions = editable
                  ? [
                      ...(single ? transferButtons(transfers[0], title, output) : []),
                      ...outputButtons(output, title, transfers),
                    ].filter(Boolean)
                  : []
                return (
                  <li key={key} className={styles.ioItem}>
                    <span className={styles.flowTitle}>
                      <span className={output ? styles.flowName : styles.muted}>{title}</span>
                      {output && kindOf.get(output.artifact_id) ? (
                        <span className={styles.muted}>{kindOf.get(output.artifact_id)}</span>
                      ) : null}
                      {output && transfers.length === 0 ? (
                        <Chip tone="undefined">Не используется</Chip>
                      ) : null}
                    </span>
                    {transfers.length > 0 ? (
                      <ul className={styles.recipients} aria-label={`Получатели «${title}»`}>
                        {transfers.map((flow) => (
                          <li key={flow.id} className={styles.recipient}>
                            <span className={styles.flowTitle}>
                              <Recipient flow={flow} byNumber={byNumber} onOpen={onOpen} />
                              {flow.is_trigger ? <Chip>Запускает получателя</Chip> : null}
                            </span>
                            <FlowNotes flow={flow} lookup={lookup} />
                            {editable && !single ? (
                              <div className={styles.ioActions}>
                                {transferButtons(flow, title, output)}
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {actions.length > 0 ? <div className={styles.ioActions}>{actions}</div> : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
      {own.length > 0 && successors.length > 0 ? (
        <OutputsMatrix
          process={process}
          outputs={own}
          successors={successors}
          flows={flows}
          byNumber={byNumber}
          canEdit={editable}
        />
      ) : null}
      {dialog?.kind === 'flow' ? (
        <FlowForm
          process={process}
          direction={dialog.direction}
          flow={dialog.flow}
          flows={flows}
          processes={processes}
          conditions={conditions}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === 'link' ? (
        <LinkForm
          process={process}
          direction={dialog.direction}
          other={dialog.other}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === 'output' ? (
        <OutputForm
          process={process}
          mode={dialog.mode}
          output={dialog.output}
          flows={flows}
          outputs={outputs}
          processes={processes}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === 'confirm' ? <ConfirmDelete dialog={dialog} onClose={close} /> : null}
    </>
  )
}
