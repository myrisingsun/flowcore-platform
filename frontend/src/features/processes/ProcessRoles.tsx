import { useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { Process } from '../../api/processes'
import { Button, Chip } from '../../components'
import { cx } from '../../components/cx'
import { PositionLink } from '../structure/PositionDialog'
import { focusAfterRemove } from './focusAfterRemove'
import { Marked } from './Marked'
import { PositionPickerModal } from './PositionPickerModal'
import { ProcessRoleValue } from './ProcessRoleValue'
import {
  repeatedRole,
  ROLE_CODES,
  ROLE_LABELS,
  roleRow,
  roleRowName,
  type RoleCode,
  type RoleRow,
  withoutVacancy,
} from './roles'
import styles from './Processes.module.css'

/** Должность строки: ссылка на окно должности, пометка — как у владельца, место — под ней. */
function RoleText({ row }: { row: RoleRow }) {
  const chip = !row.inOrgchart ? 'Нет в оргструктуре' : row.vacant ? 'Вакансия' : null
  return (
    <div className={styles.raciText}>
      <PositionLink positionKey={row.key} positionKeys={row.keys} name={row.position}>
        <Marked text={chip === 'Вакансия' ? withoutVacancy(row.text) : row.text} />
      </PositionLink>{' '}
      {chip ? (
        <span className={styles.roleChips}>
          <Chip>{chip}</Chip>
        </span>
      ) : null}
      {row.place ? <span className={styles.roleNote}>{row.place}</span> : null}
    </div>
  )
}

/** Блок «Роли процесса»: владелец строкой только для чтения, ниже — группы ролей. */
function RolesBlock({
  owner,
  ownerNote,
  children,
}: {
  owner: ReactNode
  ownerNote?: string
  children: ReactNode
}) {
  return (
    <section className={styles.raciSection} aria-label="Роли процесса">
      <h4 className={styles.panelSubtitle}>Роли процесса</h4>
      <div className={cx(styles.raciGroup, styles.raciGroupView)} role="group" aria-label="Владеет">
        <div className={styles.raciHead}>
          <h5 className={styles.mainSubTitle}>Владеет</h5>
        </div>
        <div className={styles.raciRow}>
          <div className={styles.raciText}>
            {owner}
            {ownerNote ? <span className={styles.roleNote}>{ownerNote}</span> : null}
          </div>
        </div>
      </div>
      {children}
    </section>
  )
}

/** Роли в просмотре карточки, вкладка «Этапы и роли» (спринт 57, ADR-46). */
export function ProcessRolesView({ process }: { process: Process }) {
  const rows = (process.roles ?? []).map(roleRow)
  return (
    <RolesBlock owner={<ProcessRoleValue process={process} role="owner" vacancyChipOnly />}>
      {ROLE_CODES.map((role) => {
        const own = rows.filter((row) => row.role === role)
        return (
          <div
            key={role}
            className={cx(styles.raciGroup, styles.raciGroupView)}
            role="group"
            aria-label={ROLE_LABELS[role]}
          >
            <div className={styles.raciHead}>
              <h5 className={styles.mainSubTitle}>{ROLE_LABELS[role]}</h5>
            </div>
            {own.length > 0 ? (
              <ul className={styles.raciList} aria-label={ROLE_LABELS[role]}>
                {own.map((row) => (
                  <li key={row.key} className={styles.raciRow}>
                    <RoleText row={row} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.raciEmpty}>Не указано</p>
            )}
          </div>
        )
      })}
    </RolesBlock>
  )
}

/** Группа роли в правке: должности с «Удалить» и «Добавить должность». */
function RoleGroup({
  role,
  rows,
  onAdd,
  onRemove,
}: {
  role: RoleCode
  rows: readonly RoleRow[]
  onAdd: () => void
  onRemove: (row: RoleRow) => void
}) {
  const label = ROLE_LABELS[role]
  const root = useRef<HTMLDivElement>(null)
  return (
    <div ref={root} className={styles.raciGroup} role="group" aria-label={label}>
      <div className={styles.raciHead}>
        {/* пустая группа — одной строкой: вкладка на 1440 × 900 помещается без прокрутки */}
        <div className={styles.raciLabel}>
          <h5 className={styles.mainSubTitle}>{label}</h5>
          {rows.length === 0 ? <p className={styles.raciEmpty}>Не указано</p> : null}
        </div>
        <Button
          variant="secondary"
          data-add
          aria-label={`Добавить должность: ${label}`}
          onClick={onAdd}
        >
          Добавить должность
        </Button>
      </div>
      {rows.length > 0 ? (
        <ul className={styles.raciList} aria-label={label}>
          {rows.map((row, i) => (
            <li key={row.key} className={cx(styles.raciRow, styles.raciRowEdit)}>
              <RoleText row={row} />
              <Button
                variant="text"
                data-remove
                aria-label={`Удалить: ${label} — ${roleRowName(row)}`}
                onClick={() => {
                  flushSync(() => onRemove(row))
                  focusAfterRemove(root.current, i)
                }}
              >
                Удалить
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * Правка ролей в форме карточки: добавление — существующим окном выбора должности, повтор той же
 * должности в роли отклоняется в окне. Владелец — поле «Основного» (второго владельца нет).
 */
export function RolesField({
  owner,
  rows,
  onChange,
}: {
  owner: ReactNode
  rows: readonly RoleRow[]
  onChange: (rows: RoleRow[]) => void
}) {
  const [adding, setAdding] = useState<RoleCode | null>(null)
  return (
    <RolesBlock owner={owner} ownerNote="Владелец меняется на вкладке «Основное»">
      {ROLE_CODES.map((role) => (
        <RoleGroup
          key={role}
          role={role}
          rows={rows.filter((row) => row.role === role)}
          onAdd={() => setAdding(role)}
          onRemove={(row) => onChange(rows.filter((r) => r !== row))}
        />
      ))}
      {adding ? (
        <PositionPickerModal
          role={ROLE_LABELS[adding]}
          currentKey={null}
          canClear={false}
          refuse={(pick) => repeatedRole(rows, adding, pick.keys)}
          onPick={(pick) => {
            if (!pick) return
            const { key, keys, label, position, place, vacant } = pick
            onChange([
              ...rows,
              { role: adding, key, keys, text: label, position, place, vacant, inOrgchart: true },
            ])
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </RolesBlock>
  )
}
