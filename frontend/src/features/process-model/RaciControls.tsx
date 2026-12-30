import type { Stage } from '../../api/processModel'
import { Button, Select, Tabs } from '../../components'
import { cx } from '../../components/cx'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { HiddenToggle, LevelTabs } from './GridControls'
import styles from './ProcessModel.module.css'
import {
  hiddenText,
  ROWS_MODES,
  WITHOUT_STAGE,
  type RaciMatrix,
  type RowsMode,
  type StageChoice,
} from './raci'
import type { StructureLevel } from './structure'

/**
 * Второй ряд панели настроек в «Матрице RACI» (спринт 61, ADR-48; спринты 64 и 65, ADR-49): участники,
 * уровень, вид строк и этап, пустые столбцы и процессы без участия.
 */

export interface RaciControlsProps {
  level: StructureLevel
  onLevel: (level: StructureLevel) => void
  /** столбцов без ролей при этом уровне и сценарии */
  hidden: number
  /** показывать столбцы без ролей; в списке телефона столбцов нет — null */
  empty: boolean | null
  onEmpty: (on: boolean) => void
  /** выбрано участников; 0 — вся структура */
  participants: number
  /** открыть окно «Участники»; нет — оргструктуры нет */
  onParticipants?: () => void
  /** процессов и документов без роли у участников; матрицы ещё нет — null */
  outside: Pick<RaciMatrix, 'hiddenRows' | 'hiddenDocuments'> | null
  /** показывать все процессы */
  all: boolean
  onAllRows: (on: boolean) => void
  rows: RowsMode
  onRows: (rows: RowsMode) => void
  /** справочник этапов: пуст — выбирать не из чего */
  stages: readonly Stage[]
  stage: StageChoice
  onStage: (stage: StageChoice) => void
}

/** «Выгрузить в Excel» — в первом ряду панели настроек. */
export interface RaciExportProps {
  /** нет — выгружать нечего */
  onExport?: () => void
  file: RaciFile
}

/** Файл Excel: готовится, готов; ещё не просили или ошибка (о ней — уведомление) — null. */
export type RaciFile = 'busy' | 'ready' | null

export function RaciControls({
  level,
  onLevel,
  hidden,
  empty,
  onEmpty,
  participants,
  onParticipants,
  outside,
  all,
  onAllRows,
  rows,
  onRows,
  stages,
  stage,
  onStage,
}: RaciControlsProps) {
  const phone = usePhoneLayout()
  const withDocuments = rows === 'gates'
  return (
    <div className={styles.cuts} role="group" aria-label="Настройки матрицы">
      <Button
        className={styles.cutRows}
        data-participants=""
        variant="secondary"
        disabled={!onParticipants}
        aria-haspopup="dialog"
        onClick={onParticipants}
      >
        {participants > 0 ? `Участники · ${participants}` : 'Участники'}
      </Button>
      <LevelTabs level={level} onLevel={onLevel} />
      {phone ? (
        <Select
          className={styles.rowsSelect}
          label="Строки"
          options={ROWS_MODES.map(({ id, label }) => ({ value: id, label }))}
          value={rows}
          onChange={(event) => onRows(event.target.value as RowsMode)}
        />
      ) : (
        <div className={styles.cut}>
          <span className={styles.cutName} aria-hidden="true">
            Строки
          </span>
          <Tabs
            label="Строки"
            items={ROWS_MODES}
            value={rows}
            onChange={(next) => onRows(next as RowsMode)}
          />
        </div>
      )}
      {rows !== 'processes' && stages.length > 0 ? (
        <Select
          className={cx(styles.rowsSelect, !phone && styles.stageSelect)}
          data-stage-select=""
          label="Этап"
          options={[
            { value: '', label: 'Все этапы' },
            ...stages.map((s) => ({ value: String(s.id), label: `${s.number} · ${s.name}` })),
            { value: 'none', label: WITHOUT_STAGE },
          ]}
          value={stage ?? ''}
          onChange={({ target: { value } }) =>
            onStage(value === '' ? null : value === 'none' ? value : Number(value))
          }
        />
      ) : null}
      {empty !== null && (hidden > 0 || empty) ? (
        <HiddenToggle
          label={`${empty ? 'Показано' : 'Скрыто'} пустых столбцов: ${hidden}`}
          title="Пустые столбцы"
          option="Показывать пустые столбцы"
          note="Столбцы, у которых нет ролей ни в одном процессе матрицы. В файлах Excel и PDF — так же"
          checked={empty}
          onChange={onEmpty}
        />
      ) : null}
      {participants > 0 &&
      outside &&
      (outside.hiddenRows > 0 || outside.hiddenDocuments > 0 || all) ? (
        <HiddenToggle
          label={hiddenText(outside, rows, all ? 'Показано' : 'Скрыто')}
          title={withDocuments ? 'Процессы и документы без участия' : 'Процессы без участия'}
          option="Показывать все процессы"
          note={`Процессы${withDocuments ? ' и документы' : ''}, в которых у выбранных участников нет роли. В файлах Excel и PDF — так же`}
          checked={all}
          onChange={onAllRows}
        />
      ) : null}
    </div>
  )
}

export function RaciExport({ onExport, file }: RaciExportProps) {
  const busy = file === 'busy'
  return (
    <>
      <span className="visually-hidden" role="status">
        {busy ? 'Формируем файл Excel' : file === 'ready' ? 'Файл Excel готов' : ''}
      </span>
      <Button
        className={cx(styles.barButton, styles.raciExport)}
        disabled={!onExport}
        // занята — не `disabled`: фокус остаётся на кнопке
        aria-disabled={busy || undefined}
        onClick={busy ? undefined : onExport}
      >
        {busy ? 'Формируем Excel…' : 'Выгрузить в Excel'}
      </Button>
    </>
  )
}
