import type { Gate } from '../../api/processModel'
import type { ProcessNode } from '../../api/processes'
import { Chip } from '../../components'
import { displayCode } from '../processes/model'
import type { OwnerGroupKey, OwnerProcessItem } from '../structure/positionProcesses'
import { NO_OWNER } from './gridLayout'
import type { GateState } from './gates'
import { cleanText } from './highlight'
import { Panel, type PanelEntry } from './ModelPanel'
import styles from './ProcessModel.module.css'
import { spanText, spansOf, type Interval, type StageLookup } from './stages'
import { positionGates, positionGroups, type StructurePosition } from './structure'

/**
 * Паспорт должности разреза «По структуре» (спринт 60, ADR-48): место в структуре, процессы по ролям из
 * карточки процесса (роли функциональной матрицы — в окне должности) и гейты, для которых готовят
 * документы процессы, которыми она владеет или которые исполняет. ФИО — только на экране (ADR-07).
 */

/** Блоки по ролям (ADR-46): слова — как в подписях строк сетки. */
const GROUPS: ReadonlyArray<{ key: OwnerGroupKey; title: string }> = [
  { key: 'result', title: 'Владеет' },
  { key: 'executor', title: 'Исполняет' },
  { key: 'participant', title: 'Участвует' },
  { key: 'informed', title: 'Информируется' },
]

function ProcessItem({
  item,
  process,
  place,
  off,
  onSelect,
}: {
  item: OwnerProcessItem
  process: ProcessNode
  /** этапы словами */
  place: string
  off: boolean
  onSelect: (number: string) => void
}) {
  const body = (
    <>
      <span className={styles.rowCode}>{displayCode(process)}</span>
      <span className={styles.rowText}>
        <span className={styles.ioName}>{process.name}</span>
        <span className={styles.ioSide}>{place}</span>
        <span className={styles.ioSide}>
          {cleanText(process.owner) ? `Владелец: ${cleanText(process.owner)}` : NO_OWNER}
        </span>
        {item.roles.length > 1 ? (
          <span className={styles.ioSide}>Роли: {item.caption.toLowerCase()}</span>
        ) : null}
        {off ? (
          <span className={styles.marks}>
            <Chip>не действует в сценарии</Chip>
          </span>
        ) : null}
      </span>
    </>
  )
  // у типа процессов своей карточки на сетке нет
  return (
    <li>
      {process.number.includes('.') ? (
        <button
          type="button"
          className={`${styles.rowButton} ${styles.ownerRow}`}
          onClick={() => onSelect(process.number)}
        >
          {body}
        </button>
      ) : (
        <div className={styles.ownerRow}>{body}</div>
      )}
    </li>
  )
}

export function PositionPanel({
  position,
  index,
  intervals,
  stages,
  gates,
  states,
  inactive,
  matrixNote,
  entry,
  onSelect,
  onGate,
  onClose,
}: {
  position: StructurePosition
  index: ReadonlyMap<string, ProcessNode>
  /** этапы процессов по номеру */
  intervals: ReadonlyMap<string, readonly Interval[]>
  stages: StageLookup
  gates: readonly Gate[]
  states: ReadonlyMap<number, GateState>
  inactive: ReadonlySet<string>
  /** в контуре есть функциональная матрица: сказать, что её ролей здесь нет */
  matrixNote: boolean
  entry?: PanelEntry
  /** выбрать процесс */
  onSelect: (number: string) => void
  /** выбрать гейт; нет — в матрице RACI гейтов нет, строки не нажимаются */
  onGate?: (id: number) => void
  onClose: () => void
}) {
  const groups = positionGroups(position, index)
  const influence = positionGates(position, gates, states)
  const none = GROUPS.filter(({ key }) => groups[key].length === 0)
  const place = (process: ProcessNode) => {
    if (!process.number.includes('.'))
      return `Группа процессов — ${onGate ? 'отдельно не показана' : 'в матрицу не входит'}`
    const spans = spansOf(intervals.get(process.number) ?? [], stages)
    return spans.length > 0
      ? `${spans.length > 1 || spans[0].from.id !== spans[0].to.id ? 'Этапы' : 'Этап'}: ${spans.map(spanText).join('; ')}`
      : 'Этапы не указаны'
  }
  return (
    <Panel
      label="Паспорт должности"
      caption="Должность"
      title={position.name}
      entry={entry}
      onClose={onClose}
    >
      <section aria-label="Кто на должности" className={styles.section}>
        <span className="label">Кто на должности</span>
        {position.employees.length > 0 ? (
          position.employees.map((fio, i) => (
            <div key={i} className={styles.owner}>
              {fio}
            </div>
          ))
        ) : (
          <div className={styles.owner}>Вакансия</div>
        )}
      </section>
      <section aria-label="Место в структуре" className={styles.section}>
        <span className="label">Место в структуре</span>
        <div className={styles.owner}>{position.path.join(' → ')}</div>
      </section>
      {GROUPS.map(({ key, title }) => {
        const items = groups[key]
        if (items.length === 0) return null
        const off = items.filter((i) => inactive.has(i.number)).length
        return (
          <section key={key} aria-label={title} className={styles.section}>
            <span className="label">
              {title} · {items.length}
            </span>
            {off > 0 ? <p className={styles.empty}>Из них не действуют в сценарии: {off}</p> : null}
            <ul className={styles.list}>
              {items.map((item) => {
                const process = index.get(item.number)!
                return (
                  <ProcessItem
                    key={item.number}
                    item={item}
                    process={process}
                    place={place(process)}
                    off={inactive.has(item.number)}
                    onSelect={onSelect}
                  />
                )
              })}
            </ul>
          </section>
        )
      })}
      {none.length > 0 ? (
        <p className={styles.empty}>
          Нет процессов: {none.map(({ title }) => title.toLowerCase()).join(', ')}
        </p>
      ) : null}
      {matrixNote ? (
        <p className={styles.empty}>
          Здесь роли из карточек процессов. Роли из функциональной матрицы — в окне должности на
          органиграмме.
        </p>
      ) : null}
      <section aria-label="Гейты, на которые влияет" className={styles.section}>
        <span className="label">
          Гейты, на которые влияет{influence.length > 0 ? ` · ${influence.length}` : ''}
        </span>
        {influence.length === 0 ? (
          <p className={styles.empty}>Нет</p>
        ) : (
          <ul className={styles.list}>
            {influence.map(({ gate, items }) => {
              const body = (
                <>
                  <span className={styles.ioName}>
                    {gate.code} · {gate.name}
                  </span>
                  {items.map((item) => (
                    <span key={item.artifact.id} className={styles.ioSide}>
                      {item.artifact.name} — готовит {displayCode(item.source!)}
                      {item.stopped ? ', процесс в сценарии не действует' : ''}
                    </span>
                  ))}
                </>
              )
              return (
                <li key={gate.id}>
                  {onGate ? (
                    <button
                      type="button"
                      className={styles.rowButton}
                      aria-label={`Гейт ${gate.code} · ${gate.name}`}
                      onClick={() => onGate(gate.id)}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className={styles.gatePlain}>{body}</div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </Panel>
  )
}
