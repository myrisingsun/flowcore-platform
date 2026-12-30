import { useQuery } from '@tanstack/react-query'
import { useMemo, useRef, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Link } from 'react-router-dom'
import { fetchProcessModel, PMK, type Stage } from '../../api/processModel'
import type { Process } from '../../api/processes'
import { errorText } from '../../api/reference'
import { Button, Select } from '../../components'
import { cx } from '../../components/cx'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useContourPath } from '../contour/useContour'
import {
  intervalErrors,
  spanNote,
  spansOf,
  spanText,
  stageLookup,
  type IntervalRow,
} from '../process-model/stages'
import { focusAfterRemove } from './focusAfterRemove'
import styles from './Processes.module.css'

/** Шапка блока: заголовок и ссылка на справочник; в правке ссылка спрашивает о черновике. */
function StagesBlock({ children }: { children: ReactNode }) {
  const path = useContourPath()
  return (
    <section className={styles.stagesSection} aria-label="Этапы">
      <div className={cx(styles.flowHead, styles.stagesHead)}>
        <h4 className={styles.panelSubtitle}>Этапы</h4>
        <Link className={styles.posLink} to={path('/process-dictionaries?tab=stages')}>
          Справочник этапов
        </Link>
      </div>
      {children}
    </section>
  )
}

/**
 * Этапы процесса в просмотре карточки, вкладка «Этапы и роли» (спринт 56, ADR-45): «Проект — Стройка», у повторов — «1 из
 * 2». Этап, которого нет в справочнике (одновременная правка), пропускается.
 */
export function ProcessStagesView({ process }: { process: Process }) {
  const model = useQuery({ queryKey: PMK.model, queryFn: fetchProcessModel })
  const stages = model.data?.stages ?? []
  const spans = spansOf(process.stages ?? [], stageLookup(stages))
  return (
    <StagesBlock>
      {model.isLoading ? (
        <p className={styles.muted}>Загрузка этапов…</p>
      ) : model.error && !model.data ? (
        <p className={styles.error}>{errorText(model.error)}</p>
      ) : spans.length > 0 ? (
        <ul className={styles.stageList} aria-label="Этапы процесса">
          {spans.map((span) => (
            <li key={span.index}>
              <span>{spanText(span)}</span> <span className={styles.muted}>{spanNote(span)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.muted}>
          {stages.length === 0 ? 'В справочнике пока нет этапов' : 'Этапы не указаны'}
        </p>
      )}
    </StagesBlock>
  )
}

const optionsOf = (stages: readonly Stage[], value: string) => [
  { value: '', label: 'Выберите этап' },
  ...stages.map((s) => ({ value: String(s.id), label: `${s.number}. ${s.name}` })),
  // этап удалили, пока карточка открыта: значение видно, сохранить его нельзя
  ...(value !== '' && !stages.some((s) => String(s.id) === value)
    ? [{ value, label: 'Этап удалён' }]
    : []),
]

/**
 * Правка этапов в форме карточки: строка — «С этапа» и «По этап», «Добавить повтор». Конец раньше
 * начала и пересечение видны сразу; пустые списки — после попытки сохранить (`complete`).
 */
export function StagesField({
  stages,
  loading,
  error,
  rows,
  complete,
  onChange,
}: {
  /** этапы справочника по порядку */
  stages: readonly Stage[]
  loading: boolean
  error: unknown
  rows: readonly IntervalRow[]
  complete: boolean
  onChange: (rows: IntervalRow[]) => void
}) {
  const phone = usePhoneLayout()
  const list = useRef<HTMLDivElement>(null)
  const lookup = useMemo(() => stageLookup(stages), [stages])
  const errors = intervalErrors(rows, lookup, complete)
  const set = (index: number, next: IntervalRow) =>
    onChange(rows.map((row, i) => (i === index ? next : row)))
  const remove = (index: number) => {
    flushSync(() => onChange(rows.filter((_, j) => j !== index)))
    focusAfterRemove(list.current, index)
  }
  if (error)
    return (
      <StagesBlock>
        <p className={styles.error}>{errorText(error)}</p>
      </StagesBlock>
    )
  if (loading || stages.length === 0)
    return (
      <StagesBlock>
        <p className={styles.muted}>
          {loading
            ? 'Загрузка этапов…'
            : 'В справочнике пока нет этапов — добавьте их, чтобы указать, когда идёт процесс.'}
        </p>
      </StagesBlock>
    )
  return (
    <StagesBlock>
      <div ref={list} className={styles.stageRows}>
        {rows.length === 0 ? <p className={styles.muted}>Этапы не указаны</p> : null}
        {rows.map((row, i) => {
          const name = rows.length > 1 ? `Повтор ${i + 1}` : 'Интервал'
          return (
            <div key={i} role="group" aria-label={name} className={styles.stageRow}>
              <Select
                label={rows.length > 1 ? `С этапа · повтор ${i + 1}` : 'С этапа'}
                options={optionsOf(stages, row.from)}
                value={row.from}
                error={errors[i].from}
                onChange={(event) => {
                  const from = event.target.value
                  // чаще всего процесс идёт на одном этапе: конец подставляется, пока не выбран
                  set(i, { from, to: row.to || from })
                }}
              />
              <Select
                label="По этап"
                options={optionsOf(stages, row.to)}
                value={row.to}
                error={errors[i].to}
                onChange={(event) => set(i, { ...row, to: event.target.value })}
              />
              <Button
                variant="text"
                className={phone ? undefined : 'field-row-action'}
                aria-label={`Удалить: ${name.toLowerCase()}`}
                data-remove
                onClick={() => remove(i)}
              >
                Удалить
              </Button>
            </div>
          )
        })}
        <div className={styles.pointActions}>
          <Button
            variant="secondary"
            data-add
            disabled={rows.length >= stages.length}
            onClick={() => onChange([...rows, { from: '', to: '' }])}
          >
            {rows.length === 0 ? 'Указать этапы' : 'Добавить повтор'}
          </Button>
        </div>
      </div>
    </StagesBlock>
  )
}
