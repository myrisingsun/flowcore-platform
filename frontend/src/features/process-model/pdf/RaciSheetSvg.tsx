import { FS } from '../../orgchart/text'
import type { ChartTheme } from '../../orgchart/theme'
import { Text } from '../../processes/MapSvg'
import { lineCells, RACI, type RaciMatrix } from '../raci'
import { diamond } from './looks'
import { LetterSvg, MarkRow } from './MarksSvg'
import { RACI_SHEET, type RaciPlan } from './raciPages'
import { MARK } from './viewSheets'

/** Лист матрицы RACI: полосы и должности, строки страницы, на последней — итоги набора столбцов. */
export function RaciSheetSvg({
  matrix,
  plan,
  set,
  page,
  theme,
}: {
  matrix: RaciMatrix
  plan: RaciPlan
  set: number
  page: number
  theme: ChartTheme
}) {
  const c = theme.color
  const { padX, padY, lh } = RACI_SHEET
  const { label, column, bandH, headH } = plan
  const { from, to } = plan.sets[set]
  const count = to - from + 1
  const head = plan.heads[set]
  const sheet = plan.pages[page]
  const last = page === plan.pages.length - 1
  const width = label + count * column
  const bottom = headH + sheet.h
  const total = bottom + (last ? RACI_SHEET.totals : 0)
  const xOf = (i: number) => label + i * column
  const lines = (texts: readonly string[], x: number, y: number, color: string, bold: boolean) =>
    texts.map((text, i) => (
      <Text
        key={`${y}-${i}`}
        x={x}
        y={y + i * lh + 12}
        size={FS.caption}
        fill={color}
        theme={theme}
        bold={bold}
      >
        {text}
      </Text>
    ))
  /** Повёрнутый на 90° текст снизу вверх: строки — слева направо, посередине ширины. */
  const turned = (
    list: readonly { text: string; bold: boolean; color: string }[],
    x: number,
    end: number,
    w: number,
  ) => (
    <g data-turned="" transform={`translate(${x} ${end}) rotate(-90)`}>
      {list.map(({ text, bold, color }, i) => (
        <Text
          key={i}
          x={RACI_SHEET.turnedPad}
          y={(w - list.length * RACI_SHEET.turnedLh) / 2 + i * RACI_SHEET.turnedLh + 11}
          size={FS.caption}
          fill={color}
          theme={theme}
          bold={bold}
        >
          {text}
        </Text>
      ))}
    </g>
  )
  /** где видны границы столбцов: через заголовок этапа и гейт они не идут */
  const open: [number, number][] = []
  for (const { line, y, h } of sheet.rows) {
    if (line.kind !== 'process' && line.kind !== 'document') continue
    const prev = open[open.length - 1]
    if (prev?.[1] === headH + y) prev[1] += h
    else open.push([headH + y, headH + y + h])
  }
  if (last) open.push([bottom, total])
  const topAt = (i: number) => head.columns[i]?.top ?? headH
  /** граница блока или направления: начало полосы или столбцы разной глубины рядом */
  const starts = new Set([
    ...head.bands.flatMap((band) => band.map((b) => b.from)),
    ...head.columns.flatMap(({ top }, i) => (i > 0 && top !== topAt(i - 1) ? [i] : [])),
  ])
  return (
    <g data-raci-sheet="">
      <rect width={width} height={headH} fill={c('grey-200')} />
      {lines(['Процессы'], padX, headH - lh - padY, c('graphite-700'), false)}
      {head.bands.map((band, depth) => {
        const y = bandH.slice(0, depth).reduce((a, b) => a + b, 0)
        return band.map((b) => (
          <g key={`${depth}-${b.from}`} data-band={depth}>
            <rect
              x={xOf(b.from)}
              y={y}
              width={b.span * column}
              height={bandH[depth]}
              fill={c(depth === 0 ? 'graphite-700' : 'grey-300')}
              stroke={c(depth === 0 ? 'grey-500' : 'grey-400')}
              strokeWidth={0.75}
            />
            {b.turned
              ? turned(
                  b.lines.map((text) => ({
                    text,
                    bold: true,
                    color: c(depth === 0 ? 'white' : 'ink-900'),
                  })),
                  xOf(b.from),
                  y + bandH[depth],
                  b.span * column,
                )
              : lines(
                  b.lines,
                  xOf(b.from) + padX,
                  y + padY,
                  c(depth === 0 ? 'white' : 'ink-900'),
                  true,
                )}
          </g>
        ))
      })}
      {head.columns.map(({ name, person, top }, i) => {
        const y = top + padY
        return (
          <g key={i} data-column={from + i}>
            {plan.turned ? (
              turned(
                [
                  ...name.map((text) => ({ text, bold: true, color: c('ink-900') })),
                  ...person.map((text) => ({ text, bold: false, color: c('graphite-700') })),
                ],
                xOf(i),
                headH,
                column,
              )
            ) : (
              <>
                {lines(name, xOf(i) + padX, y, c('ink-900'), true)}
                {lines(person, xOf(i) + padX, y + name.length * lh, c('graphite-700'), false)}
              </>
            )}
          </g>
        )
      })}
      {sheet.rows.map((row) => {
        const y = headH + row.y
        const { kind } = row.line
        const fill =
          kind === 'stage'
            ? 'grey-300'
            : (kind === 'process' || kind === 'document') && row.index % 2 === 1
              ? 'grey-100'
              : null
        return (
          <g
            key={`${row.index} ${row.continued}`}
            data-row={row.index}
            data-kind={kind}
            data-continued={row.continued || undefined}
          >
            {fill ? <rect y={y} width={width} height={row.h} fill={c(fill)} /> : null}
            {kind === 'gate' ? (
              <path d={diamond(padX + 5, y + padY + 8, 10)} fill={c('sand-400')} />
            ) : null}
            {lines(
              row.name,
              padX + row.indent,
              y + padY,
              c(kind === 'none' ? 'graphite-700' : 'ink-900'),
              kind !== 'none',
            )}
            {row.notes.map((marks, i) => (
              <MarkRow
                key={i}
                marks={marks}
                x={padX + row.indent}
                y={
                  row.inline
                    ? y + padY + (row.name.length - 1) * lh - 1
                    : y + padY + row.name.length * lh + i * MARK.lh
                }
                ink={c('graphite-700')}
                theme={theme}
              />
            ))}
            {lineCells(row.line)
              .slice(from, to + 1)
              .map((cell, i) =>
                cell ? (
                  <LetterSvg
                    key={i}
                    role={cell.role}
                    x={xOf(i) + column / 2}
                    y={y + row.h / 2}
                    size={RACI_SHEET.letter}
                    theme={theme}
                  />
                ) : null,
              )}
            <line
              x1={0}
              x2={width}
              y1={y + row.h}
              y2={y + row.h}
              stroke={c('grey-300')}
              strokeWidth={0.75}
            />
          </g>
        )
      })}
      {last ? (
        <g data-totals="">
          <rect y={bottom} width={width} height={RACI_SHEET.totals} fill={c('sand-100')} />
          <line x1={0} x2={width} y1={bottom} y2={bottom} stroke={c('grey-400')} />
          {lines(
            [`Итого · процессов: ${matrix.rows.length}`],
            padX,
            bottom + padY,
            c('ink-900'),
            true,
          )}
          {RACI.map((letter, k) => {
            const y = bottom + padY + k * lh + 12
            const cell = (n: number | string, x: number, anchor: 'end' | 'middle') => (
              <Text
                x={x}
                y={y}
                size={FS.caption}
                fill={c(n === 0 ? 'graphite-700' : 'ink-900')}
                theme={theme}
                bold={n !== 0}
                anchor={anchor}
              >
                {n}
              </Text>
            )
            return (
              <g key={letter} data-total={letter}>
                {count > 0 ? cell(letter, label - padX, 'end') : null}
                {matrix.totals[letter].slice(from, to + 1).map((n, i) => (
                  <g key={i} data-total-column={from + i}>
                    {cell(n, xOf(i) + column / 2, 'middle')}
                  </g>
                ))}
              </g>
            )
          })}
        </g>
      ) : null}
      {Array.from({ length: count }, (_, i) => (
        <path
          key={i}
          d={[[Math.min(topAt(i), topAt(i - 1)), headH], ...open]
            .map(([a, b]) => `M${xOf(i)} ${a}V${b}`)
            .join('')}
          // граница блока или направления заметнее границы столбца
          stroke={c(starts.has(i) ? 'grey-500' : 'grey-300')}
          strokeWidth={0.75}
        />
      ))}
      <line x1={0} x2={width} y1={headH} y2={headH} stroke={c('grey-400')} strokeWidth={0.75} />
      <rect width={width} height={total} fill="none" stroke={c('grey-400')} strokeWidth={0.75} />
    </g>
  )
}
