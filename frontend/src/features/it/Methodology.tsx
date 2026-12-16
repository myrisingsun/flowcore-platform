import { useState } from 'react'
import type { ItLevel, ItMethodology } from '../../api/it'
import { errorText } from '../../api/reference'
import { Button, Modal } from '../../components'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { useItLevels } from './levels'
import styles from './Methodology.module.css'

/** Критерии методологии (строки матрицы) в порядке слайда заказчика. */
const CRITERIA: ReadonlyArray<readonly [keyof ItLevel, string]> = [
  ['description', 'Описание'],
  ['systems', 'Наличие систем'],
  ['business_fit', 'Соответствие потребностям бизнеса'],
  ['process_fit', 'Соответствие бизнес-процессам'],
  ['integration', 'Интеграция между приложениями'],
]

/** Номер уровня в кружке цвета зоны. */
export function LevelBadge({ level, zone }: Pick<ItLevel, 'level' | 'zone'>) {
  return (
    <span className={styles.badge} data-zone={zone} aria-hidden="true">
      {level}
    </span>
  )
}

/** Матрица методологии: уровни 1–5 × критерии, строка зон с пояснениями. */
export function MethodologyMatrix({ methodology }: { methodology: ItMethodology }) {
  const { intro, levels, zones } = methodology
  // телефон: вместо матрицы 760 px — карточки уровней, сгруппированные по зонам
  const narrow = usePhoneLayout()
  if (narrow)
    return (
      <div className={styles.wrap}>
        <p className={styles.intro}>{intro}</p>
        <div className={styles.cards}>
          {zones.map((zone) => (
            <div key={zone.zone} className={styles.zoneGroup}>
              <div className={styles.zone} data-zone={zone.zone}>
                <strong className={styles.zoneName}>{zone.name}</strong>
                <span>{zone.text}</span>
              </div>
              {levels
                .filter((item) => zone.levels.includes(item.level))
                .map((item) => (
                  <article
                    key={item.level}
                    className={styles.levelCard}
                    aria-label={`Уровень ${item.level}: ${item.name}`}
                  >
                    <h4 className={styles.level} data-zone={item.zone}>
                      <span className={styles.levelHead}>
                        <LevelBadge level={item.level} zone={item.zone} />
                        {item.name}
                      </span>
                    </h4>
                    <dl className={styles.criteria}>
                      {CRITERIA.map(([key, label]) => (
                        <div key={key}>
                          <dt>{label}</dt>
                          <dd>{item[key]}</dd>
                        </div>
                      ))}
                    </dl>
                  </article>
                ))}
            </div>
          ))}
        </div>
      </div>
    )
  return (
    <div className={styles.wrap}>
      <p className={styles.intro}>{intro}</p>
      <div className={styles.scroll}>
        <table className={styles.matrix} aria-label="Методология оценки ИТ-зрелости">
          <thead>
            <tr>
              <th scope="col" className={styles.corner}>
                Критерии / уровень
              </th>
              {levels.map((item) => (
                <th key={item.level} scope="col" className={styles.level} data-zone={item.zone}>
                  <span className={styles.levelHead}>
                    <LevelBadge level={item.level} zone={item.zone} />
                    {item.name}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CRITERIA.map(([key, label]) => (
              <tr key={key}>
                <th scope="row" className={styles.criterion}>
                  {label}
                </th>
                {levels.map((item) => (
                  <td key={item.level} className={styles.cell}>
                    {item[key]}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th scope="row" className={styles.criterion}>
                Зона
              </th>
              {zones.map((zone) => (
                <td
                  key={zone.zone}
                  colSpan={zone.levels.length}
                  className={styles.zone}
                  data-zone={zone.zone}
                >
                  <strong className={styles.zoneName}>{zone.name}</strong>
                  <span>{zone.text}</span>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Кнопка «Методология» и модальное окно с полной матрицей критериев. */
export function MethodologyButton({ variant = 'secondary' }: { variant?: 'secondary' | 'text' }) {
  const [open, setOpen] = useState(false)
  const { methodology, isLoading, error } = useItLevels()
  const close = () => setOpen(false)
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        Методология
      </Button>
      <Modal
        open={open}
        wide
        title="Методология оценки ИТ-зрелости"
        onClose={close}
        actions={<Button onClick={close}>Закрыть</Button>}
      >
        {methodology ? <MethodologyMatrix methodology={methodology} /> : null}
        {isLoading ? <p className={styles.intro}>Загрузка…</p> : null}
        {error ? <p className={styles.intro}>{errorText(error)}</p> : null}
      </Modal>
    </>
  )
}
