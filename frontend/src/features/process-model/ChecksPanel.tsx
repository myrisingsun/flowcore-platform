import { Button } from '../../components'
import type { CheckGroup, CheckItem, ModelChecks } from './checks'
import { Panel, type PanelEntry } from './ModelPanel'
import styles from './ProcessModel.module.css'

/** Переход к процессу строки; `tab` — открыть и его карточку на этой вкладке. */
type SelectCheck = (number: string, tab?: CheckItem['tab']) => void

function CheckRow({ item, onSelect }: { item: CheckItem; onSelect: SelectCheck }) {
  if (item.number === null)
    return (
      <li>
        <div className={styles.ownerRow}>
          <span className={styles.rowCode}>{item.code}</span>
          <span className={styles.rowText}>
            <span className={styles.ioSide}>{item.text}</span>
          </span>
        </div>
      </li>
    )
  const number = item.number
  return (
    <li>
      <button
        type="button"
        className={`${styles.rowButton} ${styles.ownerRow}`}
        onClick={() => onSelect(number, item.tab)}
      >
        <span className={styles.rowCode}>{item.code}</span>
        <span className={styles.rowText}>
          {item.title !== null ? <span className={styles.ioName}>{item.title}</span> : null}
          <span className={styles.ioSide}>{item.text}</span>
        </span>
      </button>
    </li>
  )
}

const countOf = (groups: readonly CheckGroup[]) =>
  groups.reduce((sum, group) => sum + group.items.length, 0)

/**
 * Панель «Проверка модели» (спринт 40, ADR-30): замечания и сведения по видам с числом в каждом;
 * пустой вид не показывается, без замечаний — «Замечаний нет». Строка с процессом — кнопка:
 * выбирает его узел на схеме или строку списка «Не связаны» и открывает панель процесса, строка
 * неиспользуемого выхода — ещё и карточку процесса на вкладке «Входы и выходы» (спринт 43);
 * «разрыв» удалённого процесса — строка без перехода с номером. У группы «Неиспользуемые выходы»
 * — «Подсветить» (подсветка «Неиспользуемые выходы» на схеме).
 */
export function ChecksPanel({
  checks,
  entry,
  unusedLit = false,
  onUnused,
  onSelect,
  onClose,
}: {
  checks: ModelChecks
  entry?: PanelEntry
  /** действует подсветка «Неиспользуемые выходы» */
  unusedLit?: boolean
  /** включить (true) или снять подсветку «Неиспользуемые выходы» */
  onUnused?: (on: boolean) => void
  /** перейти к процессу: узел схемы или строка списка «Не связаны» и панель процесса */
  onSelect: SelectCheck
  onClose: () => void
}) {
  const levels = [
    { title: 'Замечания', groups: checks.warnings },
    { title: 'Сведения', groups: checks.info },
  ]
  return (
    <Panel
      label="Проверка модели"
      caption="Процессная модель"
      title="Проверка модели"
      entry={entry}
      onClose={onClose}
    >
      {checks.total === 0 ? (
        <p className={styles.empty} role="status">
          Замечаний нет
        </p>
      ) : (
        levels.map(({ title, groups }) =>
          groups.length > 0 ? (
            <section key={title} aria-label={title} className={styles.section}>
              <span className="label">
                {title} · {countOf(groups)}
              </span>
              {groups.map((group) => (
                <section key={group.kind} aria-label={group.label} className={styles.section}>
                  {group.kind === 'unused-output' && onUnused ? (
                    <div className={styles.checkHead}>
                      <h4 className={styles.checkTitle}>
                        {group.label} · {group.items.length}
                      </h4>
                      <Button
                        variant="text"
                        className={styles.pointButton}
                        aria-pressed={unusedLit}
                        onClick={() => onUnused(!unusedLit)}
                      >
                        {unusedLit ? 'Снять подсветку' : 'Подсветить'}
                      </Button>
                    </div>
                  ) : (
                    <h4 className={styles.checkTitle}>
                      {group.label} · {group.items.length}
                    </h4>
                  )}
                  <ul className={styles.list}>
                    {group.items.map((item) => (
                      <CheckRow key={item.key} item={item} onSelect={onSelect} />
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          ) : null,
        )
      )}
    </Panel>
  )
}
