import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import type { LevelScenario } from '../scenario'
import type { ModelActive } from '../trace'
import { STUB, stubLeader, type SectionStub } from './pages'

/**
 * Заглушки стрелок у края участка (спринт 40, ADR-30): выноска от точки, где стрелка пересекает
 * край колонок, наконечник по направлению связи и коды процессов в поле листа — «→ код» (уходит на
 * лист получателя) или «код →» (пришла с листа источника); стрелка — путём: символа «→» в Open
 * Sans нет. Приглушена, если приглушены
 * (подсветкой) или неактивны (сценарием) все её стрелки — как сами стрелки. Только `path` и
 * `text`: без `<marker>` и `var()`.
 */
export function StubsSvg({
  stubs,
  theme,
  active,
  scenario,
}: {
  stubs: readonly SectionStub[]
  theme: ChartTheme
  active: ModelActive | null
  scenario: LevelScenario | null
}) {
  const c = theme.color
  const dimEdge = (id: string) =>
    (!!active && !active.edges.has(id)) || (!!scenario && scenario.inactiveEdges.has(id))
  return (
    <g data-layer="stubs">
      {stubs.map((st) => {
        const dim = st.edgeIds.every(dimEdge)
        const color = c(dim ? 'grey-400' : 'graphite-700')
        const sign = st.side === 'right' ? 1 : -1
        // наконечник — по направлению связи: «→ код» уходит с листа, «код →» входит на лист
        const outward = st.dir === 'out'
        const near = st.x + sign * STUB.arrowAt
        const far = near + sign * STUB.arrowL
        const [tip, base] = outward ? [far, near] : [near, far]
        // выноска (`stubLeader`) и наконечник — на середине первой строки текста
        const midY = st.textY - 4
        const half = STUB.arrowL / 2
        return (
          <g
            key={`${st.side}|${st.dir}|${st.y}`}
            data-stub={st.dir}
            data-side={st.side}
            data-codes={st.codes.join(',')}
            data-dim={dim ? '' : undefined}
          >
            <path
              data-stub-leader=""
              d={stubLeader(st)
                .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`)
                .join(' ')}
              fill="none"
              stroke={color}
              strokeWidth={1}
            />
            <path
              data-stub-arrow=""
              d={`M${tip} ${midY} L${base} ${midY - half} L${base} ${midY + half} Z`}
              fill={color}
            />
            {st.lines.map((line, i) => (
              <Text
                key={i}
                x={st.x + sign * STUB.lead}
                y={st.textY + i * STUB.lh}
                size={STUB.size}
                fill={c(dim ? 'grey-400' : 'ink-900')}
                theme={theme}
                bold
                anchor={st.side === 'left' ? 'end' : undefined}
              >
                {line}
              </Text>
            ))}
          </g>
        )
      })}
    </g>
  )
}
