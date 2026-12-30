import { useId } from 'react'
import { Popover, Tabs } from '../../components'
import { IconChevron } from '../../components/icons'
import styles from './ProcessModel.module.css'
import { STRUCTURE_LEVELS, type StructureLevel } from './structure'
import type { GridCut } from './viewFields'

/**
 * Второй ряд панели настроек в «Этапах и гейтах» (спринт 60, ADR-48): что стоит в строках сетки и до
 * какого уровня раскрыта структура. Разрез и уровень хранятся в учётной записи и адресе — кодами.
 */

export interface GridControlsProps {
  cut: GridCut
  onCut: (cut: GridCut) => void
  level: StructureLevel
  onLevel: (level: StructureLevel) => void
  /** строк без ролей на показанном уровне */
  hidden: Record<StructureLevel, number>
  /** показывать строки без ролей; в списке телефона таких строк нет — null */
  empty: boolean | null
  onEmpty: (on: boolean) => void
}

const CUTS: { id: GridCut; label: string }[] = [
  { id: 'owners', label: 'По владельцам' },
  { id: 'structure', label: 'По структуре' },
]

/** «Раскрыть до» — один уровень на сетку по структуре и матрицу RACI. */
export function LevelTabs({
  level,
  onLevel,
}: {
  level: StructureLevel
  onLevel: (level: StructureLevel) => void
}) {
  return (
    <div className={styles.cut}>
      <span className={styles.levelName} aria-hidden="true">
        Раскрыть до
      </span>
      <Tabs
        label="Раскрыть до"
        items={[...STRUCTURE_LEVELS]}
        value={level}
        onChange={(next) => onLevel(next as StructureLevel)}
      />
    </div>
  )
}

/** Кнопка с числом скрытых строк или столбцов без ролей; в окне — флажок, который их показывает. */
export function HiddenToggle({
  label,
  title,
  option,
  note,
  checked,
  onChange,
}: {
  label: string
  title: string
  option: string
  note: string
  checked: boolean
  onChange: (on: boolean) => void
}) {
  const id = useId()
  return (
    <Popover
      data-rows-toggle=""
      className={styles.cutRows}
      align="start"
      label={
        <>
          {label}
          <span className={styles.chevronDown}>
            <IconChevron />
          </span>
        </>
      }
      title={title}
    >
      {() => (
        <div className={styles.settings}>
          <label className={styles.option}>
            <input
              type="checkbox"
              aria-label={option}
              aria-describedby={id}
              checked={checked}
              onChange={(event) => onChange(event.target.checked)}
            />
            <span className={styles.optionText}>
              {option}
              <span id={id} className={styles.ioSide}>
                {note}
              </span>
            </span>
          </label>
        </div>
      )}
    </Popover>
  )
}

export function GridControls({
  cut,
  onCut,
  level,
  onLevel,
  hidden,
  empty,
  onEmpty,
}: GridControlsProps) {
  const count = [
    hidden.block > 0 ? `блоков ${hidden.block}` : null,
    hidden.direction > 0 ? `направлений ${hidden.direction}` : null,
    hidden.position > 0 ? `должностей ${hidden.position}` : null,
  ]
    .filter(Boolean)
    .join(', ')
  const total = hidden.block + hidden.direction + hidden.position
  return (
    <div className={styles.cuts} role="group" aria-label="Строки сетки">
      <div className={styles.cut}>
        <span className={styles.cutName} aria-hidden="true">
          Строки
        </span>
        <Tabs label="Строки" items={CUTS} value={cut} onChange={(next) => onCut(next as GridCut)} />
      </div>
      {cut === 'structure' ? (
        <>
          <LevelTabs level={level} onLevel={onLevel} />
          {empty !== null && (total > 0 || empty) ? (
            <HiddenToggle
              label={`${empty ? 'Показано' : 'Скрыто'} без ролей: ${total}`}
              title="Строки без ролей"
              option="Показывать строки без ролей"
              note={
                count
                  ? `Не владеют, не исполняют, не участвуют и не информируются: ${count}`
                  : 'У всех показанных строк есть роли'
              }
              checked={empty}
              onChange={onEmpty}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}
