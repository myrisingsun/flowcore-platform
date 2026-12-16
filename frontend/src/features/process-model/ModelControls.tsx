import type { ControlPoint, ProcessPoint } from '../../api/processModel'
import { Button, Select } from '../../components'
import type { HighlightOptions } from './highlight'
import { KIND_LABELS } from './points'
import styles from './ProcessModel.module.css'
import type { ViewFieldKey } from './viewFields'
import { ViewSettings } from './ViewSettings'

/**
 * Вид подсветки в списке «Подсветка»; `trace` — трассировка от узла, включается в панели узла;
 * `unused` — неиспользуемые выходы (спринт 43), включается в «Проверке модели» и маркером «⚠ N».
 * Оба в списке — только пока действуют.
 */
export type HighlightMode = 'none' | 'direction' | 'unit' | 'owner' | 'point' | 'unused' | 'trace'

const MODES: Array<{ value: HighlightMode; label: string }> = [
  { value: 'none', label: 'Нет' },
  { value: 'direction', label: 'Направление' },
  { value: 'owner', label: 'Владелец' },
  { value: 'unit', label: 'Подразделение' },
  { value: 'point', label: 'Контрольная точка' },
]

const VALUE_LABELS = { direction: 'Направление', owner: 'Владелец', unit: 'Подразделение' }

/** Значение списка «Владелец» для должности из ссылки, которой нет в полях «Владелец» перечня. */
export const LINKED_OWNER = 'linked'

const counted = (label: string, count: number) => `${label} (${count})`

/**
 * Список «Контрольная точка»: точки, у которых есть привязки к процессам перечня, в скобках — их
 * число («разрывы» не считаются); выбранная точка остаётся в списке, даже если таких привязок нет.
 */
function pointOptions(
  points: readonly ControlPoint[],
  links: readonly ProcessPoint[],
  value: string,
): Array<{ value: string; label: string }> {
  const live = new Map<number, number>()
  for (const l of links)
    if (!l.process_missing) live.set(l.control_point_id, (live.get(l.control_point_id) ?? 0) + 1)
  return points
    .filter((p) => live.has(p.id) || String(p.id) === value)
    .map((p) => ({
      value: String(p.id),
      label: counted(`${p.name} · ${KIND_LABELS[p.kind].toLowerCase()}`, live.get(p.id) ?? 0),
    }))
}

export interface ModelControlsProps {
  options: HighlightOptions
  mode: HighlightMode
  /** справочник контрольных точек — список «Контрольная точка» (спринт 38) */
  points: readonly ControlPoint[]
  /** привязки точек к процессам: в списке — точки с привязками к процессам перечня */
  links: readonly ProcessPoint[]
  /**
   * Значение второго списка: ключ «Направления» или подразделения, у владельца — номер строки
   * списка владельцев или `LINKED_OWNER`, у точки — её id; пустая строка — не выбрано.
   */
  value: string
  onMode: (mode: HighlightMode) => void
  onValue: (value: string) => void
  /** есть подсветка или трассировка */
  canReset: boolean
  onReset: () => void
  /** включённые поля «Показывать на схеме» */
  fields: ReadonlySet<ViewFieldKey>
  onField: (key: ViewFieldKey, on: boolean) => void
  /** «Все» — включить все переключатели расширенного вида */
  onAll: () => void
  /**
   * Название должности, пришедшей по ссылке «Показать на модели»: в полях «Владелец» перечня её
   * нет (роли менеджера, методолога или по функциональной матрице) — в списке она показана
   * текущим значением, пока выбрана.
   */
  linked?: string | null
  /** открыть панель «Контрольные точки» */
  onPointsPanel: () => void
  /** открыть окно «Справочник контрольных точек» */
  onDictionary: () => void
  /** открыть панель «Сценарий» (спринт 39) */
  onScenarioPanel: () => void
  /** действующий сценарий словами рядом с кнопкой; null — выбора нет */
  scenarioStatus?: string | null
  /** открыть окно «Условия» */
  onConditions: () => void
  /** открыть панель «Проверка модели» (спринт 40) */
  onChecksPanel: () => void
}

/**
 * Панель управления схемой (спринт 37, ADR-27): «Подсветка» со списком значений, «Сбросить» и
 * переключатели «Показывать на схеме». Подсветка — одна: трассировка заменяет выбор в списке.
 * Спринт 38 (ADR-28): подсветка по контрольной точке, кнопки панели точек и справочника.
 * Спринт 39 (ADR-29): кнопки панели «Сценарий» и окна «Условия». Спринт 40 (ADR-30): кнопка
 * панели «Проверка модели».
 */
export function ModelControls({
  options,
  points,
  links,
  mode,
  value,
  onMode,
  onValue,
  canReset,
  onReset,
  fields,
  onField,
  onAll,
  linked,
  onPointsPanel,
  onDictionary,
  onScenarioPanel,
  scenarioStatus = null,
  onConditions,
  onChecksPanel,
}: ModelControlsProps) {
  const modes =
    mode === 'trace'
      ? [...MODES, { value: 'trace', label: 'Трассировка' }]
      : mode === 'unused'
        ? [...MODES, { value: 'unused', label: 'Неиспользуемые выходы' }]
        : MODES
  const empty = [{ value: '', label: 'Не выбрано' }]
  const owners = options.owners.map((o, index) => ({
    kind: o.owner.kind,
    value: String(index),
    label: counted(o.label, o.count),
  }))
  return (
    <div className={styles.controls}>
      <Select
        className={styles.mode}
        label="Подсветка"
        options={modes}
        value={mode}
        onChange={(event) => onMode(event.target.value as HighlightMode)}
      />
      {mode === 'direction' || mode === 'unit' ? (
        <Select
          className={styles.value}
          label={VALUE_LABELS[mode]}
          options={[
            ...empty,
            ...(mode === 'direction' ? options.directions : options.units).map((o) => ({
              value: o.value,
              label: counted(o.label, o.count),
            })),
          ]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      {mode === 'owner' ? (
        <Select
          className={styles.value}
          label={VALUE_LABELS.owner}
          options={empty}
          groups={[
            {
              label: 'Должности',
              options: [
                ...(linked ? [{ value: LINKED_OWNER, label: linked }] : []),
                ...owners.filter((o) => o.kind === 'position'),
              ],
            },
            { label: 'Указаны текстом', options: owners.filter((o) => o.kind === 'text') },
          ]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      {mode === 'point' ? (
        <Select
          className={styles.value}
          label="Контрольная точка"
          options={[...empty, ...pointOptions(points, links, value)]}
          value={value}
          onChange={(event) => onValue(event.target.value)}
        />
      ) : null}
      <Button variant="text" disabled={!canReset} onClick={onReset}>
        Сбросить
      </Button>
      <ViewSettings fields={fields} onField={onField} onAll={onAll} />
      <Button variant="text" data-points-panel="" onClick={onPointsPanel}>
        Панель точек
      </Button>
      <Button variant="text" onClick={onDictionary}>
        Справочник точек
      </Button>
      <Button variant="text" data-scenario-panel="" onClick={onScenarioPanel}>
        Сценарий
      </Button>
      {scenarioStatus ? <span className={styles.status}>{scenarioStatus}</span> : null}
      <Button variant="text" onClick={onConditions}>
        Условия
      </Button>
      <Button variant="text" data-checks-panel="" onClick={onChecksPanel}>
        Проверка модели
      </Button>
    </div>
  )
}
