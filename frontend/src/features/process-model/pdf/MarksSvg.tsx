import { FS } from '../../orgchart/text'
import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import { INACTIVE_DASH } from '../scenario'
import { ROLE_WORDS, type ModelRole } from '../structure'
import { diamond, roleLook } from './looks'
import { LETTERS } from '../raci'
import { measureText } from './measure'
import { KEY_TEXT, MARK, markSize, type PlacedKey, type PlacedMark } from './viewSheets'

/** Общие рисунки листов сетки и матрицы (спринт 62): только `rect`, `path`, `line`, `text`. */

/** Строка отметок; `y` — верх строки. */
export function MarkRow({
  marks,
  x,
  y,
  ink,
  theme,
}: {
  marks: readonly PlacedMark[]
  x: number
  y: number
  ink: string
  theme: ChartTheme
}) {
  const c = theme.color
  return (
    <>
      {marks.map((m, i) => {
        const at = x + m.x
        const size = markSize(m.kind)
        const boxed = m.kind !== 'text' && m.kind !== 'gate'
        const inset = m.kind === 'gate' ? MARK.diamond + 3 : boxed ? MARK.pad : 0
        return (
          <g key={i} data-mark={m.kind}>
            {boxed ? (
              <rect
                x={at}
                y={y + 1}
                width={m.w}
                height={16}
                rx={4}
                fill={m.kind === 'chip' ? c('grey-200') : 'none'}
                stroke={m.kind === 'chip' ? 'none' : ink}
                strokeWidth={0.75}
              />
            ) : null}
            {m.kind === 'gate' ? (
              <path d={diamond(at + MARK.diamond / 2, y + 9, MARK.diamond)} fill={c('sand-400')} />
            ) : null}
            <Text
              x={at + inset}
              y={y + 13}
              size={size}
              fill={m.kind === 'chip' ? c('ink-900') : ink}
              theme={theme}
            >
              {m.text}
            </Text>
            {m.struck ? (
              <line
                x1={at}
                x2={at + measureText(m.text, size)}
                y1={y + 9}
                y2={y + 9}
                stroke={ink}
                strokeWidth={0.75}
              />
            ) : null}
          </g>
        )
      })}
    </>
  )
}

export function LetterSvg({
  role,
  x,
  y,
  size,
  theme,
}: {
  role: ModelRole
  /** середина */
  x: number
  y: number
  size: number
  theme: ChartTheme
}) {
  const look = roleLook(role, theme)
  return (
    <g data-letter={LETTERS[role]}>
      <rect
        x={x - size / 2}
        y={y - size / 2}
        width={size}
        height={size}
        rx={size / 4}
        fill={look.fill}
        stroke={look.stroke}
        strokeDasharray={look.dash}
      />
      <Text x={x} y={y + 4} size={FS.caption} fill={look.ink} theme={theme} bold anchor="middle">
        {LETTERS[role]}
      </Text>
    </g>
  )
}

function Sample({ item, theme }: { item: PlacedKey; theme: ChartTheme }) {
  const c = theme.color
  const { sample, w } = item
  const mid = KEY_TEXT.row / 2
  switch (sample.kind) {
    case 'role': {
      const look = roleLook(sample.role, theme)
      return (
        <>
          <rect
            y={mid - 9}
            width={w}
            height={18}
            rx={5}
            fill={look.fill}
            stroke={look.stroke}
            strokeDasharray={look.dash}
          />
          <Text x={w / 2} y={mid + 4} size={FS.label} fill={look.ink} theme={theme} anchor="middle">
            {ROLE_WORDS[sample.role].mark}
          </Text>
        </>
      )
    }
    case 'letter':
      return <LetterSvg role={sample.role} x={w / 2} y={mid} size={w} theme={theme} />
    case 'line': {
      const color = c({ transfer: 'graphite-700', own: 'grey-500', off: 'grey-400' }[sample.tone])
      return (
        <>
          <path
            d={`M0 ${mid}H${w - 7}`}
            fill="none"
            stroke={color}
            strokeDasharray={sample.tone === 'off' ? INACTIVE_DASH.edge : undefined}
          />
          <path d={`M${w} ${mid}L${w - 7} ${mid - 3.5}V${mid + 3.5}Z`} fill={color} />
        </>
      )
    }
    case 'mark':
      return (
        <MarkRow
          marks={[{ ...sample.mark, x: 0, w }]}
          x={0}
          y={mid - 9}
          ink={c('ink-900')}
          theme={theme}
        />
      )
    case 'below':
      return (
        <>
          <rect x={3} y={mid - 5} width={w - 3} height={14} rx={4} fill={c('grey-500')} />
          <rect
            y={mid - 8}
            width={w - 3}
            height={14}
            rx={4}
            fill={c('white')}
            stroke={c('grey-500')}
          />
        </>
      )
    case 'dim':
      return (
        <rect
          y={mid - 7}
          width={w}
          height={14}
          rx={4}
          fill={c('grey-100')}
          stroke={c('grey-300')}
        />
      )
    case 'struck':
      return (
        <>
          <rect
            y={mid - 7}
            width={w}
            height={14}
            rx={4}
            fill={c('grey-100')}
            stroke={c('grey-300')}
          />
          <line x1={4} x2={w - 4} y1={mid} y2={mid} stroke={c('graphite-700')} />
        </>
      )
  }
}

/** «Как читать»: образец и пояснение. */
export function KeySvg({ items, theme }: { items: readonly PlacedKey[]; theme: ChartTheme }) {
  return (
    <g data-key="">
      {items.map((item) => (
        <g key={item.text} transform={`translate(${item.x} ${item.y})`}>
          <Sample item={item} theme={theme} />
          <Text
            x={item.w + KEY_TEXT.gap}
            y={KEY_TEXT.row / 2 + 4}
            size={FS.caption}
            fill={theme.color('graphite-700')}
            theme={theme}
          >
            {item.text}
          </Text>
        </g>
      ))}
    </g>
  )
}
