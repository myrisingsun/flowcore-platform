import { useQuery } from '@tanstack/react-query'
import {
  memo,
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { fetchHints, RMK, type RiskListParam } from '../../../api/riskMatrix'
import { Button, Card, Chip, Input, Select } from '../../../components'
import { MultiFilter } from './MultiFilter'
import { FilterSheet } from '../shared/FilterSheet'
import { useFlushOnApply } from '../shared/flushOnApply'
import { activeFilters } from '../shared/model'
import {
  FLAG_KINDS,
  FLAG_LABELS,
  LEVELS,
  NO_TEXT,
  PROBABILITIES,
  STATUS_KIND_LABELS,
  STATUS_KINDS,
  toggleParam,
  withParam,
  ZONE_ORDER,
  zoneLabel,
  zoneTone,
  type TextFilters,
} from './model'
import {
  useDictionary,
  useLegalEntities,
  usePositionOptions,
  useProcessOptions,
  useSubdivisionOptions,
} from './hooks'
import styles from './Risk.module.css'

/** Фильтры реестра рисков (FR-R-01); переиспользуются срезами аналитики (S21). */

function Toggle({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button type="button" className={styles.toggle} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  )
}

/** Фильтры реестра; переиспользуются срезами аналитики (S21) — тот же набор параметров. */
export const Filters = memo(function Filters({
  params,
  onChange,
  text,
  onText,
  label = 'Фильтры реестра',
}: {
  params: URLSearchParams
  onChange: (next: URLSearchParams) => void
  text: TextFilters
  onText: Dispatch<SetStateAction<TextFilters>>
  label?: string
}) {
  const sources = useDictionary('sources')
  const categories = useDictionary('categories')
  const statuses = useDictionary('risk_statuses')
  const origins = useDictionary('origins')
  const entities = useLegalEntities()
  const subdivisions = useSubdivisionOptions()
  const processes = useProcessOptions()
  const hints = useQuery({
    queryKey: RMK.hints(null, null),
    queryFn: () => fetchHints(null, null),
    staleTime: 60_000,
  })

  const single = (key: RiskListParam) => ({
    value: params.get(key) ?? '',
    onChange: (event: { target: { value: string } }) =>
      onChange(withParam(params, key, [event.target.value])),
  })
  const multi = (key: RiskListParam) => ({
    value: params.getAll(key),
    onChange: (values: string[]) => onChange(withParam(params, key, values)),
  })
  const any = { value: '', label: 'Все' }
  const has = (key: RiskListParam, value: string) => params.getAll(key).includes(value)
  const toggle = (key: RiskListParam, value: string) => onChange(toggleParam(params, key, value))
  const filtered = [...params.keys()].some((key) => key !== 'sort') || Boolean(text.q || text.owner)

  return (
    <Card>
      <div className={styles.section} role="search" aria-label={label}>
        <div className={styles.grid}>
          <TextFilter
            label="Поиск по тексту"
            value={text.q}
            onCommit={(value) => onText((current) => ({ ...current, q: value }))}
          />
          <TextFilter
            label="Владелец содержит"
            value={text.owner}
            onCommit={(value) => onText((current) => ({ ...current, owner: value }))}
          />
          <MultiFilter label="Источник" options={sources.options} {...multi('source_id')} />
          <MultiFilter label="Категория" options={categories.options} {...multi('category_id')} />
          <MultiFilter label="Статус" options={statuses.options} {...multi('status_id')} />
          <MultiFilter label="Происхождение" options={origins.options} {...multi('origin_id')} />
          <MultiFilter label="Юрлицо" options={entities.options} {...multi('legal_entity_id')} />
          <MultiFilter
            label="Подразделение владельца"
            options={subdivisions.options}
            {...multi('owner_subdivision_id')}
          />
          <MultiFilter label="Процесс" options={processes.options} {...multi('process')} />
          <Select
            label="Тип последствий"
            options={[
              any,
              ...(hints.data?.types ?? []).map((t) => ({ value: t.code, label: t.name })),
            ]}
            {...single('consequence')}
          />
          <Select
            label="Уровень"
            options={[any, ...LEVELS.map((l) => ({ value: String(l), label: String(l) }))]}
            {...single('level')}
          />
          <Select
            label="Вероятность"
            options={[any, ...PROBABILITIES.map((p) => ({ value: p, label: p }))]}
            {...single('probability')}
          />
        </div>
        <p className={styles.hint}>
          Текстовые фильтры не сохраняются в ссылке: в них могут быть ФИО.
        </p>
        <HiddenFilters params={params} onChange={onChange} />
        <div className={styles.toggles} role="group" aria-label="Зона">
          <span className={styles.toggleLabel}>Зона</span>
          {ZONE_ORDER.map((zone) => (
            <Toggle key={zone} pressed={has('zone', zone)} onClick={() => toggle('zone', zone)}>
              <Chip tone={has('zone', zone) ? zoneTone(zone) : 'neutral'}>{zoneLabel(zone)}</Chip>
            </Toggle>
          ))}
        </div>
        <div className={styles.toggles} role="group" aria-label="Целевая зона">
          <span className={styles.toggleLabel}>Целевая зона</span>
          {ZONE_ORDER.map((zone) => (
            <Toggle
              key={zone}
              pressed={has('target_zone', zone)}
              onClick={() => toggle('target_zone', zone)}
            >
              <Chip tone={has('target_zone', zone) ? zoneTone(zone) : 'neutral'}>
                {zoneLabel(zone)}
              </Chip>
            </Toggle>
          ))}
        </div>
        <div className={styles.toggles} role="group" aria-label="Смысл статуса">
          <span className={styles.toggleLabel}>Статус</span>
          {STATUS_KINDS.map((kind) => (
            <Toggle
              key={kind}
              pressed={has('status_kind', kind)}
              onClick={() => toggle('status_kind', kind)}
            >
              <Chip tone={has('status_kind', kind) ? 'input' : 'neutral'}>
                {STATUS_KIND_LABELS[kind]}
              </Chip>
            </Toggle>
          ))}
        </div>
        <div className={styles.toggles} role="group" aria-label="Флаги качества">
          <span className={styles.toggleLabel}>Флаги</span>
          {FLAG_KINDS.map((kind) => (
            <Toggle key={kind} pressed={has('flag', kind)} onClick={() => toggle('flag', kind)}>
              <Chip tone={has('flag', kind) ? 'input' : 'neutral'}>{FLAG_LABELS[kind]}</Chip>
            </Toggle>
          ))}
          <Toggle
            pressed={params.get('has_flags') === 'true'}
            onClick={() =>
              onChange(
                withParam(params, 'has_flags', params.get('has_flags') === 'true' ? [] : ['true']),
              )
            }
          >
            <Chip tone={params.get('has_flags') === 'true' ? 'input' : 'neutral'}>Есть флаги</Chip>
          </Toggle>
          <Toggle
            pressed={params.get('no_plan') === 'true'}
            onClick={() =>
              onChange(
                withParam(params, 'no_plan', params.get('no_plan') === 'true' ? [] : ['true']),
              )
            }
          >
            <Chip tone={params.get('no_plan') === 'true' ? 'input' : 'neutral'}>Нет плана</Chip>
          </Toggle>
        </div>
        <div className={styles.toggles} role="group" aria-label="Владелец">
          <span className={styles.toggleLabel}>Владелец</span>
          <Toggle
            pressed={params.get('owner_vacant') === 'true'}
            onClick={() =>
              onChange(
                withParam(
                  params,
                  'owner_vacant',
                  params.get('owner_vacant') === 'true' ? [] : ['true'],
                ),
              )
            }
          >
            <Chip tone={params.get('owner_vacant') === 'true' ? 'input' : 'neutral'}>
              Владелец не назначен
            </Chip>
          </Toggle>
        </div>
        {filtered ? (
          <div className={styles.toolbar}>
            <Button
              variant="text"
              onClick={() => {
                const sortValue = params.get('sort')
                onText(NO_TEXT)
                onChange(new URLSearchParams(sortValue ? { sort: sortValue } : {}))
              }}
            >
              Сбросить фильтры
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  )
})

interface FilterDraft {
  params: URLSearchParams
  text: TextFilters
}

/**
 * Фильтры реестра на телефоне: кнопка «Фильтры (N)» и выдвижная панель с теми же контролами
 * по черновику; «Применить» — в адрес (`onChange`) и в текстовое состояние (`onText`).
 */
export function FiltersSheet({
  params,
  onChange,
  text,
  onText,
  label,
}: {
  params: URLSearchParams
  onChange: (next: URLSearchParams) => void
  text: TextFilters
  onText: (next: TextFilters) => void
  label?: string
}) {
  return (
    <FilterSheet<FilterDraft>
      count={activeFilters(params, Number(Boolean(text.q)) + Number(Boolean(text.owner)))}
      value={{ params, text }}
      onApply={(next) => {
        onText(next.text)
        onChange(next.params)
      }}
      reset={(draft) => {
        const sortValue = draft.params.get('sort')
        return { params: new URLSearchParams(sortValue ? { sort: sortValue } : {}), text: NO_TEXT }
      }}
    >
      {(draft, setDraft) => (
        <Filters
          label={label}
          params={draft.params}
          onChange={(next) => setDraft((current) => ({ ...current, params: next }))}
          text={draft.text}
          onText={(action) =>
            setDraft((current) => ({
              ...current,
              text: typeof action === 'function' ? action(current.text) : action,
            }))
          }
        />
      )}
    </FilterSheet>
  )
}

/** Текстовый фильтр: в запрос — после паузы ввода, чтобы не дёргать сервер на каждую букву. */
function TextFilter({
  label,
  value,
  onCommit,
}: {
  label: string
  value: string
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [synced, setSynced] = useState(value)
  // Значение сменилось извне (сброс фильтров) — показываем его.
  if (value !== synced) {
    setSynced(value)
    setDraft(value)
  }
  useEffect(() => {
    if (draft.trim() === value) return
    const timer = window.setTimeout(() => onCommit(draft.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [draft, value, onCommit])
  // «Применить» в панели фильтров — без ожидания паузы ввода.
  useFlushOnApply(() => {
    if (draft.trim() !== value) onCommit(draft.trim())
  })
  return (
    <Input
      label={label}
      type="search"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
    />
  )
}

/** Фильтры без контролов на экране (приходят из ссылок срезов и сводок): ключ → подпись. */
const HIDDEN_FILTERS: Array<[RiskListParam, string]> = [
  ['priority', 'приоритет'],
  ['target_priority', 'целевой приоритет'],
  ['owner_position_key', 'должность владельца'],
]

/** Активные фильтры без контролов — чипами «Фильтр: …» со сбросом (FR-R-01). */
function HiddenFilters({
  params,
  onChange,
}: {
  params: URLSearchParams
  onChange: (next: URLSearchParams) => void
}) {
  const positions = usePositionOptions()
  const active = HIDDEN_FILTERS.filter(([key]) => params.getAll(key).some(Boolean))
  if (active.length === 0) return null
  const valueLabel = (key: RiskListParam, value: string) =>
    key === 'owner_position_key'
      ? (positions.options.find((p) => p.value === value)?.label ?? value)
      : value
  return (
    <div className={styles.toggles} role="group" aria-label="Другие фильтры">
      {active.map(([key, label]) => {
        const text = `Фильтр: ${label} — ${params
          .getAll(key)
          .map((v) => valueLabel(key, v))
          .join(', ')}`
        return (
          <span key={key} className={styles.hiddenFilter}>
            <Chip tone="input">{text}</Chip>
            <button
              type="button"
              className={styles.hiddenFilterClear}
              aria-label={`Сбросить: ${text}`}
              onClick={() => onChange(withParam(params, key, []))}
            >
              ×
            </button>
          </span>
        )
      })}
    </div>
  )
}
