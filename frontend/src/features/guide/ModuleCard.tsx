import { Link } from 'react-router-dom'
import { Button, Card } from '../../components'
import buttonStyles from '../../components/Button.module.css'
import { cx } from '../../components/cx'
import { IconChevron } from '../../components/icons'
import { useContour } from '../contour/useContour'
import type { Module } from './content'
import styles from './Guide.module.css'

/** Карточка модуля; `id` — якорь адреса, «Подробнее» раскрывает все разделы модуля. */
export function ModuleCard({
  module,
  canEdit,
  open,
  onToggle,
}: {
  module: Module
  canEdit: boolean
  open: boolean
  onToggle: () => void
}) {
  const { path } = useContour()
  const { id, title, purpose, result, who, to, sections } = module
  const steps = canEdit ? module.steps : module.guestSteps
  const before = canEdit ? module.before : (module.guestBefore ?? module.before)
  const panelId = `${id}-sections`
  const main = sections.find((section) => section.to === to)

  return (
    <Card id={id} className={styles.module}>
      <div className={styles.moduleHead}>
        <h4 className={styles.moduleTitle}>{title}</h4>
        <p>{purpose}</p>
      </div>
      {steps.length > 0 ? (
        <div className={styles.columns}>
          <div className={styles.column}>
            <div className={styles.block}>
              <h5 className="label">Что нужно до начала</h5>
              {before.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </div>
            <div className={styles.block}>
              <h5 className="label">Как работать</h5>
              <ol className={styles.howTo}>
                {steps.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ol>
            </div>
          </div>
          <div className={styles.column}>
            <div className={styles.block}>
              <h5 className="label">Что получите</h5>
              <p>{result}</p>
            </div>
            <div className={styles.block}>
              <h5 className="label">Кто может</h5>
              <p>{who}</p>
            </div>
          </div>
        </div>
      ) : null}
      <div className={styles.moduleActions}>
        <Link className={cx(buttonStyles.button, buttonStyles.secondary)} to={path(to)}>
          {`Открыть «${main?.label ?? title}»`}
        </Link>
        <Button variant="text" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <span>
            Подробнее <span className="visually-hidden">о модуле «{title}»</span>
          </span>
          <span className={cx(styles.chevron, open && styles.chevronOpen)}>
            <IconChevron />
          </span>
        </Button>
      </div>
      <div id={panelId} hidden={!open}>
        {open ? (
          <div className={styles.block}>
            <h5 className="label">Разделы модуля</h5>
            <ul className={styles.sections}>
              {sections.map((section) => (
                <li key={section.to}>
                  <Link to={path(section.to)}>{section.label}</Link>
                  <span>{section.text}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Card>
  )
}
