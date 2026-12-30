import type { Process, ProcessNode, ProcessRole } from '../../api/processes'
import { Chip } from '../../components'
import { fmtAssessedAt } from '../maturity/levels'
import { PositionLink } from '../structure/PositionDialog'
import { Marked } from './Marked'
import { withoutVacancy } from './roles'
import styles from './Processes.module.css'

/** Дата без времени: «23.10.2026». */
const dateOf = (iso: string) => fmtAssessedAt(iso).split(' ')[0]

/**
 * Значение роли процесса (владелец, менеджер, методолог) в просмотре карточки: текст
 * «Должность — Фамилия И.О.» от сервера, пометки «Вакансия» / «Нет в оргструктуре» и подпись
 * «выбрано через Фамилия И.О., дата», если должность выбрана через сотрудника (ADR-15).
 * Текст из Excel без ссылки на должность (`*_key` пуст) выводится как есть; со ссылкой — открывает
 * окно должности (процессы и риски).
 */
export function ProcessRoleValue({
  process,
  role,
  vacancyChipOnly = false,
}: {
  process: Process | ProcessNode
  role: ProcessRole
  /** вакансия — только меткой, без «— вакансия» в тексте (блок «Роли процесса») */
  vacancyChipOnly?: boolean
}) {
  const meta = process.roles_meta.find((m) => m.role === role)
  const chip = !meta
    ? null
    : !meta.in_orgchart
      ? 'Нет в оргструктуре'
      : meta.vacant
        ? 'Вакансия'
        : null
  const value = process[role]
  const text = vacancyChipOnly && chip === 'Вакансия' && value ? withoutVacancy(value) : value
  return (
    <>
      {meta?.key ? (
        <PositionLink
          positionKey={meta.key}
          positionKeys={meta.keys}
          name={meta.position ?? undefined}
        >
          <Marked text={text} />
        </PositionLink>
      ) : (
        <Marked text={text} />
      )}
      {/* в блоке ролей у метки нет отступа: он сдвигал бы её после переноса */}
      {vacancyChipOnly ? ' ' : null}
      {chip ? (
        <span className={styles.roleChips}>
          <Chip>{chip}</Chip>
        </span>
      ) : null}
      {meta?.via_person ? (
        <span className={styles.roleNote}>
          выбрано через {meta.via_person}
          {meta.via_at ? `, ${dateOf(meta.via_at)}` : ''}
        </span>
      ) : null}
    </>
  )
}
