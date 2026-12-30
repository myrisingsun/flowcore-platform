import { FS } from '../../orgchart/text'
import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import type { StageGridModel } from '../gridLayout'
import type { GridLink } from '../gridLinks'
import { arrowOf, pathOf } from '../gridRoutes'
import { INACTIVE_DASH } from '../scenario'
import { GRID, type GridPlan, type SheetCard } from './gridPages'
import { diamond, roleLook } from './looks'
import { MarkRow } from './MarksSvg'
import { measureText } from './measure'
import { MARK } from './viewSheets'

export interface GridLook {
  /** не действуют в сценарии */
  inactive: ReadonlySet<string>
  inactiveEdges: ReadonlySet<string> | null
  /** подсвеченное; null — подсветки нет */
  lit: ReadonlySet<string> | null
  litEdges: ReadonlySet<string> | null
}

const RADIUS = 10

/** Контур карточки: у края листа, за которым она продолжается, — без скругления и без рамки. */
function outline({ x, y, w, h, left, right }: SheetCard) {
  const [l, r] = [left ? 0 : RADIUS, right ? 0 : RADIUS]
  const top = `M${x} ${y + l}${l ? `Q${x} ${y} ${x + l} ${y}` : ''}H${x + w - r}${r ? `Q${x + w} ${y} ${x + w} ${y + r}` : ''}`
  const low = `${r ? `Q${x + w} ${y + h} ${x + w - r} ${y + h}` : ''}H${x + l}${l ? `Q${x} ${y + h} ${x} ${y + h - l}` : ''}`
  return {
    fill: `${top}V${y + h - r}${low}Z`,
    stroke: `${top}${right ? 'M' : 'L'}${x + w} ${y + h - r}${low}${left ? '' : `V${y + l}`}`,
  }
}

function CardSvg({ card, look, theme }: { card: SheetCard; look: GridLook; theme: ChartTheme }) {
  const c = theme.color
  const { number } = card.card.process
  const off = look.inactive.has(number)
  const dim = off || (look.lit !== null && !look.lit.has(number))
  const role = roleLook(card.card.role, theme)
  const { fill, stroke, ink, dash } = dim
    ? { fill: c('grey-100'), stroke: c('grey-300'), ink: c('graphite-700'), dash: undefined }
    : { dash: undefined, ...role }
  const shape = outline(card)
  const x = card.x + GRID.padX
  const textH = card.marks.length * MARK.lh + (card.name.length + card.far.length) * GRID.lh
  const top = card.y + (card.h - textH) / 2
  const nameY = top + card.marks.length * MARK.lh
  return (
    <g data-card={card.card.id} data-dim={dim || undefined}>
      {card.card.below && !dim ? (
        <path d={shape.fill} transform="translate(3 3)" fill={c('grey-500')} />
      ) : null}
      <path d={shape.fill} fill={fill} />
      <path d={shape.stroke} fill="none" stroke={stroke} strokeDasharray={dash} />
      {card.marks.map((marks, i) => (
        <MarkRow key={i} marks={marks} x={x} y={top + i * MARK.lh} ink={ink} theme={theme} />
      ))}
      {card.name.map((line, i) => (
        <g key={i}>
          <Text x={x} y={nameY + i * GRID.lh + 12} size={FS.caption} fill={ink} theme={theme} bold>
            {line}
          </Text>
          {off ? (
            <line
              x1={x}
              x2={x + measureText(line, FS.caption, true)}
              y1={nameY + i * GRID.lh + 8}
              y2={nameY + i * GRID.lh + 8}
              stroke={ink}
              strokeWidth={0.75}
            />
          ) : null}
        </g>
      ))}
      {card.far.map((line, i) => (
        <g key={i} data-far="">
          <Text
            x={x}
            y={nameY + (card.name.length + i) * GRID.lh + 12}
            size={FS.caption}
            fill={ink}
            theme={theme}
          >
            {line}
          </Text>
        </g>
      ))}
    </g>
  )
}

/** Лист сетки: шапка этапов и гейтов, строки страницы, линии и карточки набора столбцов. */
export function GridSheetSvg({
  model,
  plan,
  set,
  page,
  look,
  theme,
}: {
  model: StageGridModel
  plan: GridPlan
  set: number
  page: number
  look: GridLook
  theme: ChartTheme
}) {
  const c = theme.color
  const { head, column } = plan
  const { from, to } = plan.sets[set]
  const columns = model.columns.slice(from, to + 1)
  const sheet = plan.pages[page]
  const width = GRID.label + columns.length * column + GRID.gutter
  const cards = plan.cardsOf(set, page)
  const off = (link: GridLink) => look.inactiveEdges?.has(link.edge) ?? false
  const pale = (link: GridLink) => look.litEdges !== null && !look.litEdges.has(link.edge)
  const rank = (link: GridLink) => (pale(link) ? 0 : off(link) ? 1 : link.transfer ? 3 : 2)
  const routes = plan.routesOf(set, page).sort((a, b) => rank(a.link) - rank(b.link))
  const colorOf = (link: GridLink) =>
    c(
      pale(link)
        ? 'grey-300'
        : off(link)
          ? 'grey-400'
          : link.transfer
            ? 'graphite-700'
            : 'grey-500',
    )
  const gateY = 10 + head.stageH + 8
  const total = head.h + sheet.h
  return (
    <g data-grid-sheet="">
      {/* шапка */}
      <rect width={width} height={head.h} fill={c('grey-200')} />
      <Text
        x={GRID.labelPad}
        y={10 + head.stageH / 2 + 4}
        size={FS.caption}
        fill={c('graphite-700')}
        theme={theme}
      >
        Этапы
      </Text>
      {head.gateH > 0 ? (
        <Text
          x={GRID.labelPad}
          y={gateY + head.gateH / 2 + 4}
          size={FS.caption}
          fill={c('graphite-700')}
          theme={theme}
        >
          Гейты
        </Text>
      ) : null}
      {/* строки */}
      {sheet.rows.map((row) => {
        const tone =
          row.tone === 'block'
            ? 'grey-300'
            : row.tone === 'node' || row.index % 2 === 1
              ? 'grey-200'
              : 'grey-100'
        const y = head.h + row.y
        const top = y + (row.h - row.label.length * GRID.lh) / 2
        return (
          <g
            key={row.index}
            data-row={row.index}
            data-part={row.part ? `${row.part.n}/${row.part.of}` : undefined}
          >
            <rect y={y} width={width} height={row.h} fill={c(tone)} />
            {row.tone === 'owner' ? null : (
              <line x1={0} x2={width} y1={y} y2={y} stroke={c('grey-400')} strokeWidth={0.75} />
            )}
            {row.label.map((line, i) => (
              <Text
                key={i}
                x={GRID.labelPad + row.depth * GRID.indent}
                y={top + i * GRID.lh + 12}
                size={FS.caption}
                fill={c(line.bold ? 'ink-900' : 'graphite-700')}
                theme={theme}
                bold={line.bold}
              >
                {line.text}
              </Text>
            ))}
          </g>
        )
      })}
      <line
        x1={GRID.label}
        x2={GRID.label}
        y1={0}
        y2={total}
        stroke={c('grey-400')}
        strokeWidth={0.75}
      />
      {/* этапы, гейты и их границы */}
      {columns.map(({ stage, gate }, i) => {
        const x = GRID.label + i * column
        const end = x + column
        const name = head.stages[from + i]
        const lines = head.gates[from + i]
        const pin = gateY + head.gateH / 2
        return (
          <g key={stage.id} data-stage={stage.number}>
            <line
              x1={end}
              x2={end}
              y1={gate ? pin : head.h}
              y2={total}
              stroke={c(gate ? 'sand-400' : 'grey-300')}
              strokeDasharray={gate ? '4 3' : undefined}
            />
            <rect
              x={x + GRID.gutter}
              y={10}
              width={column - 2 * GRID.gutter}
              height={head.stageH}
              rx={6}
              fill={c('graphite-700')}
            />
            {name.map((line, k) => (
              <Text
                key={k}
                x={x + GRID.gutter + GRID.padX}
                y={10 + (head.stageH - name.length * GRID.lh) / 2 + k * GRID.lh + 12}
                size={FS.table}
                fill={c('white')}
                theme={theme}
                bold
              >
                {line}
              </Text>
            ))}
            {gate && lines ? (
              <g data-gate={gate.code}>
                <rect
                  x={x + GRID.gutter}
                  y={gateY}
                  width={column - 2 * GRID.gutter}
                  height={head.gateH}
                  rx={6}
                  fill={c('white')}
                  stroke={c('sand-400')}
                />
                {lines.map((line, k) => (
                  <Text
                    key={k}
                    x={x + GRID.gutter + GRID.padX}
                    y={gateY + 5 + k * GRID.lh + 12}
                    size={FS.caption}
                    fill={c('ink-900')}
                    theme={theme}
                    bold={k < head.gateCodes[from + i]}
                  >
                    {line}
                  </Text>
                ))}
                <path d={diamond(end, pin, 14)} fill={c('sand-400')} />
              </g>
            ) : null}
          </g>
        )
      })}
      {/* продолжение узла — поверх границ этапов: текст идёт через весь лист */}
      {sheet.context.length > 0 ? (
        <g data-context="">
          <rect
            y={head.h}
            width={width}
            height={sheet.context.length * GRID.lh + 8}
            fill={c('grey-300')}
          />
          {sheet.context.map((line, i) => (
            <Text
              key={i}
              x={GRID.labelPad}
              y={head.h + 4 + i * GRID.lh + 12}
              size={FS.caption}
              fill={c('ink-900')}
              theme={theme}
            >
              {line}
            </Text>
          ))}
        </g>
      ) : null}
      {/* линии — под карточками */}
      <g transform={`translate(0 ${head.h})`}>
        {routes.map(({ link, route }) => (
          <g key={link.id} data-link={link.edge}>
            <path
              d={pathOf(route.points)}
              fill="none"
              stroke={colorOf(link)}
              strokeDasharray={off(link) ? INACTIVE_DASH.edge : undefined}
            />
            <path d={arrowOf(route.points)} fill={colorOf(link)} />
          </g>
        ))}
        {routes.map(({ link, route }) =>
          route.tag && link.condition && !pale(link) ? (
            <g key={link.id} data-link-tag={link.edge}>
              <rect
                x={route.tag.x}
                y={route.tag.y}
                width={route.tag.w}
                height={route.tag.h}
                rx={4}
                fill={c('white')}
                stroke={c('grey-400')}
                strokeWidth={0.75}
              />
              <Text
                x={route.tag.x + route.tag.w / 2}
                y={route.tag.y + route.tag.h / 2 + 4}
                size={FS.label}
                fill={c('ink-900')}
                theme={theme}
                anchor="middle"
              >
                {link.condition.short}
              </Text>
            </g>
          ) : null,
        )}
        {cards.map((card) => (
          <CardSvg key={card.card.id} card={card} look={look} theme={theme} />
        ))}
      </g>
      <rect width={width} height={total} fill="none" stroke={c('grey-400')} strokeWidth={0.75} />
    </g>
  )
}
