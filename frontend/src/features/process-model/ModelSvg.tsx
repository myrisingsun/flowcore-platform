import { Fragment, type ReactNode } from 'react'
import type { ProcessNode } from '../../api/processes'
import type { ChartTheme } from '../orgchart/theme'
import { FS, textWidth } from '../orgchart/text'
import { BAND_COLORS } from '../processes/layout'
import { Text } from '../processes/MapSvg'
import { displayCode } from '../processes/model'
import { EDGE, type LModelEdge, type Point } from './edges'
import {
  markerWidth,
  MODEL,
  stripePath,
  type IoSection,
  type LModelNode,
  type LModelText,
  type LModelUnused,
  type ModelLayout,
} from './layout'
import { MARKER } from './points'
import { MarkerShape } from './PointMarker'
import { INACTIVE_DASH, type LevelScenario } from './scenario'
import type { ModelActive } from './trace'
import { unusedLabel } from './unused'
import { UnusedShape } from './UnusedMarker'

export interface ModelProps {
  layout: ModelLayout
  theme: ChartTheme
  /** номера узлов, совпавших с поиском; null — поиск не активен */
  matched?: ReadonlySet<string> | null
  /**
   * Активные узлы и стрелки (подсветка, трассировка — `highlightOf`); остальные приглушены
   * светлыми цветами темы. null — приглушения нет. Координаты от подсветки не зависят.
   */
  active?: ModelActive | null
  /**
   * Сценарий (спринт 39, ADR-29): неактивные узлы и стрелки — пунктиром и приглушены (вместе с
   * подсветкой — оба приглушения), «активных / всего» у стрелки со смешанной активностью,
   * «активных подпроцессов N из M» у узла. null — сценария нет. Координаты от сценария не
   * зависят.
   */
  scenario?: LevelScenario | null
  /** номер выбранного узла */
  selectedNode?: string | null
  /** id выбранной стрелки */
  selectedEdge?: string | null
  /**
   * Без обработчика узлы статичны (PDF): нет кнопок и `tabindex`. `keyboard` — выбор с
   * клавиатуры (Enter, пробел), а не нажатием.
   */
  onSelect?: (p: ProcessNode, keyboard: boolean) => void
  /** без обработчика стрелки статичны (PDF): нет областей нажатия */
  onSelectEdge?: (edge: LModelEdge, keyboard: boolean) => void
  /**
   * Нажатие на маркер «⚠ N» неиспользуемых выходов (спринт 43): подсветка «Неиспользуемые выходы»
   * и выбор узла. Без обработчика маркер статичен (PDF).
   */
  onUnused?: (p: ProcessNode) => void
  /**
   * Нажатие на «ещё N» раздела узла (спринт 44): выбор узла и переход к разделу панели. Без
   * обработчика (PDF) «ещё N» — обычный текст.
   */
  onMore?: (number: string, section: IoSection) => void
  /**
   * Коды узлов для подписей стрелок; по умолчанию — узлы раскладки. Лист участка PDF (спринт 40):
   * у стрелки между участками второго узла на листе нет — коды всей схемы.
   */
  codes?: ReadonlyMap<string, string>
}

/** Цвет строки узла по виду (без приглушения). */
const TEXT_TOKEN: Record<LModelText['kind'], string> = {
  code: 'ink-900',
  name: 'ink-900',
  parent: 'graphite-700',
  owner: 'graphite-700',
  io: 'graphite-700',
  section: 'grey-500',
  blank: 'grey-500',
  unused: 'error-600',
  more: 'graphite-700',
}

const SECTION_ALL = {
  inputs: 'Все входы',
  outputs: 'Все выходы',
  unused: 'Все неиспользуемые выходы',
} as const

/** Радиус углов узла. */
const NODE_R = 10
/** Ширина невидимой области нажатия вдоль стрелки: шаг дорожек — области соседних не пересекаются. */
const HIT_W = EDGE.step

/** Вид стрелки: приглушена, обычная или выбрана — меняются только цвет и толщина линии. */
type EdgeLook = 'dim' | 'plain' | 'selected'

const EDGE_STROKE: Record<EdgeLook, { token: string; width: number }> = {
  dim: { token: 'grey-400', width: 1 },
  plain: { token: 'graphite-700', width: 1.5 },
  selected: { token: 'ink-900', width: 3 },
}

function Edge({
  edge,
  label,
  look,
  inactive,
  theme,
}: {
  edge: LModelEdge
  /** подпись для статичной схемы; на экране подпись несёт область нажатия */
  label: string | null
  look: EdgeLook
  /** неактивна по сценарию: пунктир и светлый цвет (выбранная — пунктир своего цвета) */
  inactive: boolean
  theme: ChartTheme
}) {
  const { token, width } = inactive && look === 'plain' ? EDGE_STROKE.dim : EDGE_STROKE[look]
  const color = theme.color(token)
  const naming = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }
  return (
    <g
      {...naming}
      data-edge={edge.id}
      data-count={edge.count}
      data-dim={look === 'dim' ? '' : undefined}
      data-inactive={inactive ? '' : undefined}
      data-selected={look === 'selected' ? '' : undefined}
    >
      <path
        d={edge.path}
        fill="none"
        stroke={color}
        strokeWidth={width}
        strokeLinejoin="round"
        strokeDasharray={inactive ? INACTIVE_DASH.edge : undefined}
      />
      {/* без наконечника — стрелка обрывается у края листа участка (PDF, спринт 40) */}
      {edge.arrow ? <path d={edge.arrow} fill={color} /> : null}
    </g>
  )
}

/** Узел: группа с номером процесса; с обработчиком — кнопка (мышь, Enter, пробел). */
function NodeGroup({
  node,
  faded,
  dim,
  inactive,
  selected,
  onSelect,
  children,
}: {
  node: LModelNode
  /** не совпал с поиском — полупрозрачный */
  faded: boolean
  dim: boolean
  /** неактивен по сценарию */
  inactive: boolean
  selected: boolean
  onSelect?: (p: ProcessNode, keyboard: boolean) => void
  children: ReactNode
}) {
  const common = {
    opacity: faded ? 0.35 : 1,
    'data-process': node.number,
    'data-dim': dim ? '' : undefined,
    'data-inactive': inactive ? '' : undefined,
    'data-selected': selected ? '' : undefined,
  }
  if (!onSelect) return <g {...common}>{children}</g>
  return (
    <g
      {...common}
      role="button"
      tabIndex={0}
      aria-label={`Процесс ${node.process.number} «${node.process.name}»${inactive ? ' — неактивен' : ''}${node.unused ? ` — ${unusedLabel(node.unused.count).toLowerCase()}` : ''}`}
      aria-pressed={selected}
      style={{ cursor: 'pointer' }}
      onClick={() => onSelect(node.process, false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(node.process, true)
        }
      }}
    >
      {children}
    </g>
  )
}

/** Высота счётчика «активных подпроцессов N из M» — как у счётчика стрелки. */
const SUB_H = EDGE.badgeH

/** Счётчик подпроцессов узла: по центру нижней рамки узла, высоту и координаты не меняет. */
function SubCounter({
  node,
  count,
  dim,
  theme,
}: {
  node: LModelNode
  count: { active: number; total: number }
  dim: boolean
  theme: ChartTheme
}) {
  const c = theme.color
  const text = `активных подпроцессов ${count.active} из ${count.total}`
  const w = Math.min(node.w - 8, Math.ceil(textWidth(text, FS.label)) + EDGE.badgePad * 2)
  const x = node.x + (node.w - w) / 2
  const y = node.y + node.h - SUB_H / 2
  return (
    <g data-subprocesses={`${count.active}/${count.total}`}>
      <rect
        x={x}
        y={y}
        width={w}
        height={SUB_H}
        rx={SUB_H / 2}
        fill={c('white')}
        stroke={c(dim ? 'grey-400' : 'graphite-700')}
      />
      <Text
        x={x + w / 2}
        y={y + SUB_H - 2.5}
        size={FS.label}
        fill={c(dim ? 'grey-400' : 'ink-900')}
        theme={theme}
        anchor="middle"
      >
        {text}
      </Text>
    </g>
  )
}

/** Поля вокруг маркера «⚠ N» — область нажатия на экране. */
const UNUSED_HIT = 3

/**
 * Маркер «⚠ N» неиспользуемых выходов (спринт 43): треугольник и число справа от него; в разметке
 * — только число. С обработчиком — нажатие (подсветка и выбор узла) не доходит до узла.
 */
function UnusedBadge({
  unused,
  process,
  dim,
  textColor,
  theme,
  onUnused,
}: {
  unused: LModelUnused
  process: ProcessNode
  dim: boolean
  textColor: string
  theme: ChartTheme
  onUnused?: (p: ProcessNode) => void
}) {
  const { x, y, count } = unused
  const w = markerWidth(count, true)
  return (
    <g
      data-unused={count}
      role="img"
      aria-label={unusedLabel(count)}
      style={onUnused ? { cursor: 'pointer' } : undefined}
      onClick={
        onUnused
          ? (event) => {
              event.stopPropagation()
              onUnused(process)
            }
          : undefined
      }
    >
      {onUnused ? (
        <rect
          x={x - UNUSED_HIT}
          y={y - UNUSED_HIT}
          width={w + UNUSED_HIT * 2}
          height={MARKER + UNUSED_HIT * 2}
          fill="none"
          pointerEvents="all"
        />
      ) : null}
      <UnusedShape x={x} y={y} theme={theme} dim={dim} />
      <Text
        x={x + MARKER + 3}
        y={y + MARKER - 2}
        size={FS.caption}
        fill={theme.color(textColor)}
        theme={theme}
        bold
      >
        {String(count)}
      </Text>
    </g>
  )
}

/**
 * Цвета узла: подсветка приглушает (светлая заливка и рамка, серый текст), сценарий делает
 * рамку пунктирной и заливку серой; вместе — оба признака.
 */
function nodeColors(dim: boolean, inactive: boolean) {
  if (dim)
    return { fill: 'grey-100', stroke: 'grey-300', code: 'grey-400', text: 'grey-400' } as const
  if (inactive)
    return { fill: 'grey-200', stroke: 'grey-400', code: 'grey-500', text: 'grey-500' } as const
  return null
}

function Node({ node, props }: { node: LModelNode; props: ModelProps }) {
  const { theme, matched, active, scenario, selectedNode, onSelect, onUnused, onMore } = props
  const c = theme.color
  const hit = !!matched && matched.has(node.number)
  const selected = selectedNode === node.number
  const dim = !!active && !active.nodes.has(node.number)
  const inactive = !!scenario && scenario.inactiveNodes.has(node.number)
  const muted = nodeColors(dim, inactive)
  const text = (kind: string) =>
    muted ? (kind === 'code' ? muted.code : muted.text) : TEXT_TOKEN[kind as LModelText['kind']]
  const sub = scenario?.subprocesses.get(node.number)
  const frameW = selected ? 2.5 : 1.5
  // полоса — внутри обычной рамки 1,5 px, по её внутреннему скруглению; от выбора не зависит:
  // выбор меняет только цвета и толщину
  const inset = 0.75
  const tone = muted?.stroke ?? BAND_COLORS[node.tone].head
  return (
    <NodeGroup
      node={node}
      faded={!!matched && !hit}
      dim={dim}
      inactive={inactive}
      selected={selected}
      onSelect={onSelect}
    >
      <rect
        x={node.x}
        y={node.y}
        width={node.w}
        height={node.h}
        rx={NODE_R}
        fill={c(hit ? 'sky-300' : (muted?.fill ?? 'white'))}
        // рамка и полоса слева — цветом типа процесса, как полоса карты процессов (ADR-31)
        stroke={c(selected || hit ? 'ink-900' : tone)}
        strokeWidth={frameW}
        strokeDasharray={inactive ? INACTIVE_DASH.node : undefined}
      />
      <path
        data-type-stripe={node.tone}
        d={stripePath(
          node.x + inset,
          node.y + inset,
          node.h - inset * 2,
          NODE_R - inset,
          MODEL.stripeW,
        )}
        fill={c(tone)}
      />
      <rect
        data-code-plate=""
        x={node.plate.x}
        y={node.plate.y}
        width={node.plate.w}
        height={node.plate.h}
        rx={4}
        fill={c('grey-100')}
        stroke={c('grey-300')}
      />
      {node.lines.map((line, i) => {
        const label = (
          <Text
            x={line.x}
            y={line.y}
            size={line.size}
            fill={c(text(line.kind))}
            theme={theme}
            bold={line.bold}
          >
            {line.text}
          </Text>
        )
        if (line.kind !== 'more' || !onMore || !line.section)
          return <Fragment key={i}>{label}</Fragment>
        const { section } = line
        const open = () => onMore(node.number, section)
        return (
          <g
            key={i}
            role="button"
            tabIndex={0}
            aria-label={`${SECTION_ALL[section]}: ${displayCode(node.process)}`}
            style={{ cursor: 'pointer' }}
            onClick={(event) => {
              event.stopPropagation()
              open()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                open()
              }
            }}
          >
            <rect
              x={line.x - 2}
              y={line.y - line.size - 1}
              width={textWidth(line.text, line.size) + 4}
              height={line.size + 6}
              fill="none"
              pointerEvents="all"
            />
            {label}
          </g>
        )
      })}
      {node.markers.map((m) => (
        <g key={m.kind} data-points={m.kind} data-count={m.count}>
          <MarkerShape kind={m.kind} x={m.x} y={m.y} theme={theme} dim={dim || inactive} />
          {m.numbered ? (
            <Text
              x={m.x + MARKER + 3}
              y={m.y + MARKER - 2}
              size={FS.caption}
              fill={c(muted ? muted.text : 'ink-900')}
              theme={theme}
              bold
            >
              {String(m.count)}
            </Text>
          ) : null}
        </g>
      ))}
      {node.unused ? (
        <UnusedBadge
          unused={node.unused}
          process={node.process}
          dim={dim || inactive}
          textColor={muted ? muted.text : 'error-600'}
          theme={theme}
          onUnused={onSelect ? onUnused : undefined}
        />
      ) : null}
      {sub ? <SubCounter node={node} count={sub} dim={dim} theme={theme} /> : null}
    </NodeGroup>
  )
}

/** Точка лежит на ломаной стрелки. */
function onPath(edge: LModelEdge, p: Point): boolean {
  return edge.points.some((b, i) => {
    if (i === 0) return false
    const a = edge.points[i - 1]
    return (
      Math.min(a.x, b.x) <= p.x &&
      p.x <= Math.max(a.x, b.x) &&
      Math.min(a.y, b.y) <= p.y &&
      p.y <= Math.max(a.y, b.y)
    )
  })
}

/**
 * Содержимое SVG схемы процессной модели (без внешнего <svg>): экран и PDF. Полос карты нет — тип
 * процесса передают полоса у левого края узла и рамка его цвета (спринт 42, ADR-31). Цвета — из
 * темы, наконечники — путём; стрелки непрозрачны (общий ствол сети рисуется несколько раз). Подсветка
 * и выбор меняют только цвета, толщину линий и порядок рисования стрелок: приглушённые — снизу,
 * активные — поверх, выбранная — последней. Области нажатия стрелок — отдельным слоем после
 * узлов и только на экране (с `onSelectEdge`).
 */
export function ModelContent(props: ModelProps) {
  const { layout, theme, active, scenario, selectedEdge, onSelectEdge } = props
  const c = theme.color
  const codes = props.codes ?? new Map(layout.nodes.map((n) => [n.number, displayCode(n.process)]))
  const inactiveEdge = (id: string) => !!scenario && scenario.inactiveEdges.has(id)
  const labelOf = (edge: LModelEdge) => {
    const mixed = scenario?.mixedEdges.get(edge.id)
    const state = mixed
      ? ` (активных ${mixed.active} из ${mixed.total})`
      : inactiveEdge(edge.id)
        ? ' (неактивны)'
        : ''
    return `Связи ${codes.get(edge.source)} → ${codes.get(edge.target)}: ${edge.count}${state}`
  }
  const lookOf = (edge: LModelEdge): EdgeLook =>
    edge.id === selectedEdge ? 'selected' : active && !active.edges.has(edge.id) ? 'dim' : 'plain'
  // снизу вверх: приглушённые подсветкой, неактивные по сценарию, обычные, выбранная
  const rank = (look: EdgeLook, inactive: boolean) =>
    look === 'selected' ? 3 : look === 'dim' ? 0 : inactive ? 1 : 2
  const painted = layout.edges
    .map((edge) => ({ edge, look: lookOf(edge), inactive: inactiveEdge(edge.id) }))
    .sort((a, b) => rank(a.look, a.inactive) - rank(b.look, b.inactive))
  const lit =
    active || scenario
      ? painted
          .filter((p) => p.look === 'selected' || rank(p.look, p.inactive) === 2)
          .map((p) => p.edge)
      : null
  const dimEdge = (id: string) =>
    ((!!active && !active.edges.has(id)) || inactiveEdge(id)) && id !== selectedEdge
  /** Счётчик стрелки: «активных/всего» при смешанной активности, иначе число связей. */
  const badgeOf = (edge: LModelEdge) => {
    const { badge } = edge
    const mixed = scenario?.mixedEdges.get(edge.id)
    if (!badge || !mixed) return badge
    const text = `${mixed.active}/${mixed.total}`
    const w = Math.max(EDGE.badgeH, Math.ceil(textWidth(text, FS.label)) + EDGE.badgePad * 2)
    // правый край — у наконечника, как у обычного счётчика
    return { ...badge, x: badge.x + badge.w - w, w, text }
  }
  return (
    <>
      <g data-layer="edges">
        {painted.map(({ edge, look, inactive }) => (
          <Edge
            key={edge.id}
            edge={edge}
            label={onSelectEdge ? null : labelOf(edge)}
            look={look}
            inactive={inactive}
            theme={theme}
          />
        ))}
        {layout.junctions.map((p, i) => {
          const dim = !!lit && !lit.some((edge) => onPath(edge, p))
          return (
            <circle
              key={i}
              data-junction=""
              data-dim={dim ? '' : undefined}
              cx={p.x}
              cy={p.y}
              r={EDGE.dotR}
              fill={c(dim ? 'grey-400' : 'graphite-700')}
            />
          )
        })}
        {layout.edges.map((edge) => {
          const { id } = edge
          const badge = badgeOf(edge)
          return badge ? (
            <g
              key={id}
              data-badge={id}
              data-dim={dimEdge(id) ? '' : undefined}
              data-mixed={scenario?.mixedEdges.has(id) ? '' : undefined}
            >
              <rect
                x={badge.x}
                y={badge.y}
                width={badge.w}
                height={badge.h}
                rx={badge.h / 2}
                fill={c('white')}
                stroke={c(dimEdge(id) ? 'grey-400' : 'graphite-700')}
              />
              <Text
                x={badge.x + badge.w / 2}
                y={badge.y + badge.h - 2.5}
                size={FS.label}
                fill={c(dimEdge(id) ? 'grey-400' : 'ink-900')}
                theme={theme}
                anchor="middle"
              >
                {badge.text}
              </Text>
            </g>
          ) : null
        })}
      </g>
      {layout.nodes.map((node) => (
        <Node key={node.number} node={node} props={props} />
      ))}
      {onSelectEdge ? (
        <g data-layer="edge-hits">
          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              data-edge-hit={edge.id}
              d={edge.path}
              role="button"
              // не остановка Tab: стрелок сотни, их связи — в строках «Входы» и «Выходы» панели узла
              tabIndex={-1}
              aria-label={labelOf(edge)}
              aria-pressed={edge.id === selectedEdge}
              fill="none"
              stroke="transparent"
              strokeWidth={HIT_W}
              pointerEvents="stroke"
              style={{ cursor: 'pointer' }}
              onClick={() => onSelectEdge(edge, false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelectEdge(edge, true)
                }
              }}
            />
          ))}
        </g>
      ) : null}
    </>
  )
}
