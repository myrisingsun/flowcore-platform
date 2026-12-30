import { useMemo, useState } from 'react'
import type { TreeBusinessUnit, TreePosition, TreeSubdivision } from '../../api/reference'
import { ControlPanel, Input } from '../../components'
import { useContour } from '../contour/useContour'
import styles from './Structure.module.css'

export interface StructureTreeProps {
  tree: TreeBusinessUnit[]
  selected: Set<string>
  onSelectedChange: (next: Set<string>) => void
  activeKey: string | null
  onOpen: (key: string) => void
  canEdit: boolean
  /** дерево закрыто карточкой должности: своей панели на экране нет */
  covered: boolean
}

function GroupCheckbox({
  label,
  keys,
  selected,
  onChange,
}: {
  label: string
  keys: string[]
  selected: Set<string>
  onChange: (keys: string[], checked: boolean) => void
}) {
  const count = keys.filter((key) => selected.has(key)).length
  const all = keys.length > 0 && count === keys.length
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={all}
      disabled={keys.length === 0}
      ref={(node) => {
        if (node) node.indeterminate = count > 0 && !all
      }}
      onChange={(event) => onChange(keys, event.target.checked)}
    />
  )
}

const keysOfSub = (sub: TreeSubdivision, visible: (p: TreePosition) => boolean) =>
  sub.positions.filter(visible).map((p) => p.key)

export function StructureTree({
  tree,
  selected,
  onSelectedChange,
  activeKey,
  onOpen,
  canEdit,
  covered,
}: StructureTreeProps) {
  const { calcEnabled } = useContour()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(() => {
    // Ветка с открытой должностью раскрыта сразу (переход из отчёта сверки).
    const initial = new Set<string>()
    for (const bu of tree)
      for (const sub of bu.subdivisions)
        if (sub.positions.some((p) => p.key === activeKey)) {
          initial.add(`bu-${bu.business_unit.id}`)
          initial.add(`sub-${sub.id}`)
        }
    return initial
  })
  const needle = query.trim().toLowerCase()

  const matches = useMemo(
    () => (p: TreePosition) =>
      !needle || p.name.toLowerCase().includes(needle) || p.key.toLowerCase().includes(needle),
    [needle],
  )

  const toggleOpen = (id: string) =>
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const setChecked = (keys: string[], checked: boolean) => {
    const next = new Set(selected)
    for (const key of keys) {
      if (checked) next.add(key)
      else next.delete(key)
    }
    onSelectedChange(next)
  }

  return (
    <div className={styles.treeCard}>
      <ControlPanel active={Number(needle !== '')} absent={covered}>
        <Input
          label="Поиск по должности"
          type="search"
          value={query}
          placeholder="Начните вводить название"
          onChange={(event) => setQuery(event.target.value)}
        />
      </ControlPanel>
      <div className={styles.tree} role="tree" aria-label="Функциональная структура">
        {tree.map((bu) => {
          const subs = bu.subdivisions
            .map((sub) => ({ sub, positions: sub.positions.filter(matches) }))
            .filter((item) => !needle || item.positions.length > 0)
          if (needle && subs.length === 0) return null
          const buId = `bu-${bu.business_unit.id}`
          const buOpen = needle ? true : open.has(buId)
          const buKeys = subs.flatMap((item) => item.positions.map((p) => p.key))
          return (
            <div key={buId} role="treeitem" aria-expanded={buOpen} aria-selected={false}>
              <div className={styles.row}>
                {canEdit ? (
                  <GroupCheckbox
                    label={`Выбрать всё: ${bu.business_unit.name}`}
                    keys={buKeys}
                    selected={selected}
                    onChange={setChecked}
                  />
                ) : null}
                <button
                  type="button"
                  className={`${styles.toggle} ${styles.bu}`}
                  onClick={() => toggleOpen(buId)}
                >
                  <span>{bu.business_unit.name}</span>
                  <span className={styles.fact}>{bu.fact_total}</span>
                </button>
              </div>
              {buOpen
                ? subs.map(({ sub, positions }) => {
                    const subId = `sub-${sub.id}`
                    const subOpen = needle ? true : open.has(subId)
                    return (
                      <div key={subId} role="group">
                        <div className={`${styles.row} ${styles.sub}`}>
                          {canEdit ? (
                            <GroupCheckbox
                              label={`Выбрать всё: ${sub.name}`}
                              keys={keysOfSub({ ...sub, positions }, () => true)}
                              selected={selected}
                              onChange={setChecked}
                            />
                          ) : null}
                          <button
                            type="button"
                            className={styles.toggle}
                            onClick={() => toggleOpen(subId)}
                          >
                            <span>{sub.name}</span>
                            <span className={styles.fact}>{sub.fact_total}</span>
                          </button>
                        </div>
                        {subOpen
                          ? positions.map((p) => (
                              <div key={p.key} className={`${styles.row} ${styles.leaf}`}>
                                {canEdit ? (
                                  <input
                                    type="checkbox"
                                    aria-label={`Выбрать: ${p.name}`}
                                    checked={selected.has(p.key)}
                                    onChange={(event) => setChecked([p.key], event.target.checked)}
                                  />
                                ) : null}
                                <button
                                  type="button"
                                  className={[
                                    styles.posButton,
                                    p.key === activeKey ? styles.selected : '',
                                    calcEnabled && !p.is_active ? styles.inactive : '',
                                  ].join(' ')}
                                  aria-current={p.key === activeKey ? 'true' : undefined}
                                  data-position-key={p.key}
                                  onClick={() => onOpen(p.key)}
                                >
                                  <span>{p.name}</span>
                                  {calcEnabled && !p.is_active ? (
                                    <span className={styles.off}>не в расчёте</span>
                                  ) : null}
                                  <span className={styles.fact}>{p.fact}</span>
                                </button>
                              </div>
                            ))
                          : null}
                      </div>
                    )
                  })
                : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
