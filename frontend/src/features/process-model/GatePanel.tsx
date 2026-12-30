import { useId } from 'react'
import type { Gate, Stage } from '../../api/processModel'
import { displayCode } from '../processes/model'
import { cx } from '../../components/cx'
import type { GateItem, GateState } from './gates'
import { cleanText } from './highlight'
import { Panel, type PanelEntry } from './ModelPanel'
import styles from './ProcessModel.module.css'

/**
 * Паспорт гейта вида «Этапы и гейты» (спринт 59, ADR-47): кто решает, какие документы нужны при
 * выбранном сценарии и кто их готовит. Названия документов и владельцы могут содержать ФИО
 * (ADR-12, ADR-35): только на экране.
 */

function Item({
  item,
  skipped,
  onSource,
}: {
  item: GateItem
  skipped: boolean
  onSource: (number: string) => void
}) {
  const { artifact, source, stopped, when } = item
  return (
    <li className={cx(styles.io, skipped && styles.gateSkipped)}>
      <span className={styles.ioName}>{artifact.name}</span>
      {when ? <span className={styles.gateWhen}>если {when}</span> : null}
      {source ? (
        <button
          type="button"
          className={styles.gateSource}
          aria-label={`Источник: ${displayCode(source)} ${source.name}`}
          onClick={() => onSource(source.number)}
        >
          Источник:{' '}
          <span className={styles.gateSourceName}>
            {displayCode(source)} {source.name}
          </span>
        </button>
      ) : (
        <span className={styles.ioSide}>
          {artifact.source_number === null
            ? 'Источник не указан'
            : `Источник ${artifact.source_number} — нет в перечне`}
        </span>
      )}
      {stopped && source ? (
        <span className={styles.gateWarning}>
          Документ нужен, но процесс {displayCode(source)} в этом сценарии не действует
        </span>
      ) : null}
    </li>
  )
}

/** Документы гейта: обязательные, затем не нужные в сценарии. Общие у паспорта и окна этапа. */
export function GateItems({
  gate,
  state,
  onSource,
}: {
  gate: Gate
  state: GateState
  onSource: (number: string) => void
}) {
  const id = useId()
  const { required, skipped } = state
  return (
    <>
      <section aria-labelledby={`${id}-required`} className={styles.section}>
        <span className="label" id={`${id}-required`}>
          Обязательные артефакты · {required.length}
        </span>
        {required.length === 0 ? (
          <p className={styles.empty}>{skipped.length > 0 ? 'В этом сценарии нет' : 'Нет'}</p>
        ) : (
          <ul className={styles.list} aria-label={`Артефакты гейта ${gate.code}`}>
            {required.map((item) => (
              <Item key={item.artifact.id} item={item} skipped={false} onSource={onSource} />
            ))}
          </ul>
        )}
      </section>
      {skipped.length > 0 ? (
        <section aria-labelledby={`${id}-skipped`} className={styles.section}>
          <span className="label" id={`${id}-skipped`}>
            Не требуются в этом сценарии · {skipped.length}
          </span>
          <ul className={styles.list}>
            {skipped.map((item) => (
              <Item key={item.artifact.id} item={item} skipped onSource={onSource} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

export function GatePanel({
  gate,
  stage,
  state,
  entry,
  onSource,
  onClose,
}: {
  gate: Gate
  /** этап, который гейт завершает */
  stage: Stage
  state: GateState
  entry?: PanelEntry
  /** выбрать процесс-источник */
  onSource: (number: string) => void
  onClose: () => void
}) {
  return (
    <Panel
      label={`Гейт ${gate.code}`}
      caption={`Гейт ${gate.code}`}
      title={gate.name}
      entry={entry}
      onClose={onClose}
    >
      <section aria-label="Этап" className={styles.section}>
        <span className="label">Завершает этап</span>
        <div className={styles.owner}>
          {stage.number} · {stage.name}
        </div>
        {stage.description ? <p className={styles.empty}>{stage.description}</p> : null}
      </section>
      <section aria-label="Кто решает" className={styles.section}>
        <span className="label">Кто решает</span>
        <div className={styles.owner}>{gate.decided_by?.trim() || 'Не указано'}</div>
      </section>
      <GateItems gate={gate} state={state} onSource={onSource} />
      <section aria-label="Зависит от владельцев" className={styles.section}>
        <span className="label">Зависит от владельцев · {state.owners.length}</span>
        {state.owners.length === 0 ? (
          <p className={styles.empty}>Владельцы источников не указаны</p>
        ) : (
          <ul className={styles.list}>
            {state.owners.map((process) => (
              <li key={process.number} className={styles.io}>
                {cleanText(process.owner)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </Panel>
  )
}
