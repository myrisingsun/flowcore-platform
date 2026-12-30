import { Link } from 'react-router-dom'
import { Card } from '../../components'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { useContourPath } from '../contour/useContour'
import { useCanEdit } from '../useCanEdit'
import styles from './StageGrid.module.css'
import { ROLE_WORDS, type ModelRole, type StructureLevel } from './structure'
import { NO_EXECUTOR_KEY, structureRowText, type StructureRow } from './structureGrid'
import { Tip } from './Tip'

/**
 * Дерево структуры в первом столбце сетки (спринт 60, ADR-48): узел раскрывается, должность открывает
 * паспорт. ФИО — только на экране (ADR-07).
 */

export interface StructureActions {
  level: StructureLevel
  /** ключ выбранной должности */
  position: string | null
  onPosition: (key: string, keyboard: boolean, opener: HTMLElement) => void
  onToggle: (id: string, open: boolean) => void
}

/** Метка роли: буква — значок (рисует стиль), слово — в доступном имени карточки и в «Как читать». */
export function RoleMark({ role }: { role: ModelRole }) {
  return (
    <span
      className={cx(styles.role, styles.glyph)}
      aria-hidden="true"
      data-glyph={ROLE_WORDS[role].mark}
    />
  )
}

export function StructureLabel({
  row,
  actions,
  plain = false,
}: {
  row: StructureRow
  actions: StructureActions
  /** список телефона: узлы не раскрываются — уровень выбран над списком */
  plain?: boolean
}) {
  const { position, open, title, person, caption } = row
  // число — на одной строке со своим словом
  const solid = (text: string) => text.replace(/ (?=\d)/g, '\u00a0')
  // в списке телефона строка одна без дерева над ней: её место — в подписи
  const path = plain ? row.path.join(' → ') : ''
  /** имя кнопки начинается с того, что на ней видно, — в том же порядке */
  const text = [structureRowText(row), path].filter(Boolean).join('; ')
  const chosen = position?.key != null && position.key === actions.position
  /** выбранная должность — внутри свёрнутого узла */
  const holds = actions.position !== null && row.holds.has(actions.position)
  const content = (
    <span
      className={styles.nodeText}
      data-size={[title, person, solid(row.base)].filter(Boolean).join('\n')}
    >
      <span className={styles.nodeLines}>
        <span className={styles.ownerName}>
          {title}
          {row.key === NO_EXECUTOR_KEY ? ` · ${row.count}` : null}
        </span>{' '}
        {person ? <span className={styles.ownerNote}>{person}</span> : null}{' '}
        {path ? <span className={styles.nodeCaption}>{path}</span> : null}{' '}
        {caption ? <span className={styles.nodeCaption}>{solid(caption)}</span> : null}
      </span>
    </span>
  )
  if (open !== null && !plain)
    return (
      <button
        type="button"
        className={cx(styles.node, holds && styles.nodeChosen)}
        aria-expanded={open}
        aria-label={[title, caption, holds ? 'здесь выбранная должность' : null]
          .filter(Boolean)
          .join('; ')}
        data-node={row.key}
        data-holds={holds || undefined}
        onClick={() => actions.onToggle(row.key, !open)}
      >
        <span className={cx(styles.chevron, !open && styles.chevronClosed)}>
          <IconChevron />
        </span>
        {content}
      </button>
    )
  if (position && !position.unmatched)
    return (
      <button
        type="button"
        className={cx(styles.node, chosen && styles.nodeChosen)}
        aria-pressed={chosen}
        aria-label={[text, caption].filter(Boolean).join('; ')}
        data-position={position.key}
        onClick={(event) =>
          actions.onPosition(position.key!, event.detail === 0, event.currentTarget)
        }
      >
        {content}
        <Tip text={[title, ...position.employees].join('\n')} />
      </button>
    )
  return (
    <div className={cx(styles.node, styles.nodePlain, holds && styles.nodeChosen)}>{content}</div>
  )
}

/** Оргструктура контура ещё не загружена. */
export function StructureEmpty({ matrix = false }: { matrix?: boolean }) {
  const path = useContourPath()
  const canEdit = useCanEdit()
  return (
    <Card className={styles.empty}>
      <h3>Оргструктура ещё не загружена</h3>
      <p>
        Здесь {matrix ? 'столбцами' : 'строками'} станут блоки, направления и должности с ФИО.
        {canEdit
          ? ' Загрузите оргструктуру в разделе «Загрузки».'
          : ` ${matrix ? 'Столбцы' : 'Строки'} появятся, когда оргструктуру загрузят.`}{' '}
        Пока процессы можно смотреть{' '}
        {matrix ? 'в разделе «Процессная модель»' : 'в разрезе «По владельцам»'}.
      </p>
      {canEdit ? (
        <Link className={cx(buttonStyles.button, buttonStyles.secondary)} to={path('/imports')}>
          Открыть загрузки
        </Link>
      ) : null}
    </Card>
  )
}
