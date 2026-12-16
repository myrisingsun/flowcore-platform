import { useState } from 'react'
import { Table } from '../../components'
import type { Column } from '../../components/Table'
import { fmtDelta, fmtFte, fmtFteDelta, fmtUnits } from './format'
import type { TreeNode } from './slices'
import styles from './Requests.module.css'

interface FlatRow {
  node: TreeNode
  depth: number
  expandable: boolean
  open: boolean
}

function flatten(nodes: TreeNode[], expanded: Set<string>, depth = 0): FlatRow[] {
  return nodes.flatMap((node) => {
    const expandable = node.children.length > 0
    const open = expanded.has(node.key)
    return [
      { node, depth, expandable, open },
      ...(expandable && open ? flatten(node.children, expanded, depth + 1) : []),
    ]
  })
}

/** Древовидная таблица среза с разворотом: узел раскрывается кнопкой в первой колонке. */
export function SliceTree({
  nodes,
  header,
  emptyText,
}: {
  nodes: TreeNode[]
  header: string
  emptyText: string
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const columns: Column<FlatRow>[] = [
    {
      key: 'name',
      header,
      required: true,
      render: ({ node, depth, expandable, open }) => {
        const pad = depth === 0 ? '' : depth === 1 ? styles.level1 : styles.level2
        return expandable ? (
          <span className={pad}>
            <button
              type="button"
              className={styles.toggle}
              aria-expanded={open}
              onClick={() => toggle(node.key)}
            >
              <span className={styles.caret} aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              {node.name}
            </button>
            {node.hint ? (
              <>
                <br />
                <span className={`${styles.muted} ${styles.level1}`}>{node.hint}</span>
              </>
            ) : null}
          </span>
        ) : (
          <span className={pad}>{node.name}</span>
        )
      },
    },
    { key: 'fact', header: 'Факт', numeric: true, render: (r) => fmtUnits(r.node.fact) },
    { key: 'f0', header: 'FTE база', numeric: true, render: (r) => fmtFte(r.node.fte_s0) },
    { key: 'f1', header: 'FTE с объектом', numeric: true, render: (r) => fmtFte(r.node.fte_s1) },
    { key: 'u0', header: 'Шт. ед. база', numeric: true, render: (r) => fmtUnits(r.node.units_s0) },
    {
      key: 'u1',
      header: 'Шт. ед. с объектом',
      numeric: true,
      render: (r) => fmtUnits(r.node.units_s1),
    },
    {
      key: 'du',
      header: 'Прирост, шт. ед.',
      numeric: true,
      render: (r) => fmtDelta(r.node.delta_units),
    },
    {
      key: 'df',
      header: 'Прирост, FTE',
      numeric: true,
      render: (r) => fmtFteDelta(r.node.delta_fte),
    },
  ]

  return (
    <Table<FlatRow>
      id="requests.result.tree"
      columns={columns}
      rows={flatten(nodes, expanded)}
      rowKey={(row) => row.node.key}
      emptyText={emptyText}
      scroll
      stickyFirst
    />
  )
}
