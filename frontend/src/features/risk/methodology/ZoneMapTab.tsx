import { Fragment } from 'react'
import { errorText } from '../../../api/reference'
import { putRiskZoneCell, type RiskVersion } from '../../../api/risk'
import { Card, Chip } from '../../../components'
import { useDraftSave } from './draft'
import { isZone, nextZone, rankOf, ZONE_ORDER, zoneLabel, zoneTone } from './model'
import styles from './Methodology.module.css'

const LEVELS = [1, 2, 3, 4, 5]

/**
 * Карта зон 5×5 — как лист 2 книги v3: строки — уровни последствий 1→5 сверху вниз,
 * колонки — вероятность A→E слева направо (E5 — правый нижний угол). В ячейке — код
 * и балл (уровень × ранг). В черновике клик по ячейке меняет зону по кругу и сразу сохраняет её.
 */
export function ZoneMapTab({ version, editable }: { version: RiskVersion; editable: boolean }) {
  const ranks = rankOf(version)
  const columns = [...version.probability].sort((a, b) => a.code.localeCompare(b.code))
  const cells = new Map(version.zone_map.map((cell) => [cell.code, cell]))
  const save = useDraftSave<{ code: string; zone: string }>(
    version,
    (id, body) => putRiskZoneCell(id, body.code, body.zone),
    '',
  )

  return (
    <div className={styles.stack}>
      <Card>
        <section className={styles.section} aria-label="Карта зон">
          <div className={styles.sectionHead}>
            <h3 className={styles.sectionTitle}>Карта зон</h3>
            <div className={styles.legend} role="group" aria-label="Зоны">
              {ZONE_ORDER.map((zone) => (
                <Chip key={zone} tone={zoneTone(zone)}>
                  {zoneLabel(zone)}
                </Chip>
              ))}
            </div>
          </div>
          <p className={styles.hint}>
            {editable
              ? 'Клик по ячейке меняет зону: зелёная → жёлтая → оранжевая → красная. Изменение сохраняется сразу.'
              : 'Зона риска определяется только картой; балл (уровень × ранг вероятности) служит для сортировки.'}
          </p>
          <div className={styles.scroll}>
            <div className={styles.map} role="group" aria-label="Карта зон 5×5">
              <span className={styles.axis}>
                <span className={styles.corner}>Последствия ↓ / Вероятность →</span>
              </span>
              {columns.map((p) => (
                <span key={p.code} className={styles.axis}>
                  {p.code}
                </span>
              ))}
              {LEVELS.map((level) => (
                <Fragment key={level}>
                  <span className={styles.axis}>{level}</span>
                  {columns.map((p) => {
                    const code = `${p.code}${level}`
                    const zone = cells.get(code)?.zone_code ?? null
                    const score = level * (ranks[p.code] ?? 0)
                    const label = `${code}, балл ${score}, зона: ${zoneLabel(zone)}`
                    const content = (
                      <>
                        <span className={styles.cellCode}>{code}</span>
                        <span className={styles.cellScore}>
                          <span className={styles.wideOnly}>балл </span>
                          {score}
                        </span>
                        <span className={styles.cellZone}>{zoneLabel(zone)}</span>
                      </>
                    )
                    return editable ? (
                      <button
                        key={code}
                        type="button"
                        className={styles.cell}
                        data-zone={isZone(zone) ? zone : undefined}
                        aria-label={`${label}. Сменить зону`}
                        disabled={save.isPending}
                        onClick={() => save.mutate({ code, zone: nextZone(zone) })}
                      >
                        {content}
                      </button>
                    ) : (
                      <div
                        key={code}
                        className={styles.cell}
                        data-zone={isZone(zone) ? zone : undefined}
                        title={label}
                      >
                        {content}
                      </div>
                    )
                  })}
                </Fragment>
              ))}
            </div>
          </div>
          <p className={styles.meta}>
            Строки — уровень последствий, колонки — вероятность; ячейка E5 — правый нижний угол.
            <span className={styles.narrowOnly}> Число в ячейке — балл, цвет — зона.</span>
          </p>
          {save.error ? (
            <p role="alert" className={styles.error}>
              {errorText(save.error)}
            </p>
          ) : null}
        </section>
      </Card>

      <Card>
        <section className={styles.section} aria-label="Предупреждения карты">
          <h3 className={styles.sectionTitle}>Проверка карты</h3>
          {version.warnings.length === 0 ? (
            <p className={styles.meta}>
              Предупреждений нет: всем 25 ячейкам назначена зона, зона не понижается с ростом уровня
              и вероятности.
            </p>
          ) : (
            <>
              <p className={styles.hint}>
                Предупреждения не запрещают публикацию — проверьте карту перед ней.
              </p>
              <ul className={styles.list}>
                {version.warnings.map((w, i) => (
                  <li key={`${w.kind}-${w.cell}-${i}`} className={styles.error}>
                    {w.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </Card>
    </div>
  )
}
