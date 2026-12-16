import { Fragment, type ReactNode } from 'react'
import type { PositionTarget } from '../structure/positionModel'
import { fmtDelta, fmtUnits } from '../requests/format'
import {
  blockNameLines,
  CONTACT_SEP,
  POSITION,
  SIZE,
  STAFF,
  type ContactLine,
  type Layout,
  type LNode,
  type StaffRow,
} from './layout'
import type { MatrixPath } from './matrix'
import type { Counts, Mode } from './model'
import type { ChartTheme } from './theme'
import { FS, textWidth, wrap } from './text'

export interface ChartProps {
  layout: Layout
  theme: ChartTheme
  mode: Mode
  showNames: boolean
  /** почта и телефон — ссылки mailto: / tel: (экран); в PDF — текст */
  contactLinks?: boolean
  /** есть активный поиск: узлы вне пути приглушаются */
  searching?: boolean
  /** переключатели свёртки; без него узлы статичны (PDF) */
  onToggle?: (id: string) => void
  /** «ещё N» / «свернуть» в списке сотрудников прямоугольника должности (ключ — его id) */
  onToggleStaff?: (key: string) => void
  /** окно должности (процессы и риски); без него должности — просто текст (PDF) */
  onOpenPosition?: (target: PositionTarget) => void
  /** пунктир матричного подчинения поверх карточек (переключатель включён) */
  matrix?: MatrixPath[]
}

const PAD = 12
/** Стрелка «база → с объектом» в подписи численности: длина, зазоры до чисел, подъём над базовой линией. */
const COUNT_ARROW = { w: 10, gap: 5, lift: 4 }
const positionLabel = (name: string) => `Должность ${name}: процессы и риски`
/** Кнопка руководителя в шапке карточки — имя отличается от названия его прямоугольника. */
const headLabel = (name: string) => `Руководитель блока, должность ${name}: процессы и риски`
/** Внутри прямоугольника своё действие у кнопок («ещё N», название) и ссылок контактов. */
const OWN_ACTION = '[role="button"], a'

function Text({
  x,
  y,
  size,
  fill,
  theme,
  bold = false,
  anchor,
  children,
}: {
  x: number
  y: number
  size: number
  fill: string
  theme: ChartTheme
  bold?: boolean
  anchor?: 'end' | 'middle'
  children: string
}) {
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fontFamily={theme.font}
      fontWeight={bold ? theme.bold : 400}
      textAnchor={anchor}
      fill={fill}
    >
      {children}
    </text>
  )
}

function Lines({
  lines,
  x,
  y,
  size,
  lh,
  ...rest
}: {
  lines: string[]
  x: number
  y: number
  size: number
  lh: number
  fill: string
  theme: ChartTheme
  bold?: boolean
  anchor?: 'end' | 'middle'
}) {
  return (
    <>
      {lines.map((line, i) => (
        <Text key={i} x={x} y={y + i * lh} size={size} {...rest}>
          {line}
        </Text>
      ))}
    </>
  )
}

function Count({
  counts,
  mode,
  x,
  y,
  w,
  pad = PAD,
  theme,
  onDark,
}: {
  counts: Counts
  mode: Mode
  x: number
  y: number
  w: number
  /** поле слева и справа (у прямоугольника должности — POSITION.pad) */
  pad?: number
  theme: ChartTheme
  onDark: boolean
}) {
  const c = theme.color
  const fill = onDark ? c('white') : c('ink-900')
  if (mode === 'fact') {
    return (
      <Text x={x + pad} y={y} size={FS.caption} fill={fill} theme={theme}>
        {staffLabel(counts)}
      </Text>
    )
  }
  const pill = counts.delta !== 0 ? fmtDelta(counts.delta) : ''
  const pillW = pill ? textWidth(pill, FS.caption, true) + PAD * 2 : 0
  // «база → с объектом»: стрелка — путём, символа «→» в шрифте PDF (Open Sans) нет
  const base = fmtUnits(counts.base)
  const withObject = fmtUnits(counts.withObject)
  const arrowX = x + pad + textWidth(base, FS.caption) + COUNT_ARROW.gap
  const midY = y - COUNT_ARROW.lift
  const tipX = arrowX + COUNT_ARROW.w
  return (
    <>
      <g role="img" aria-label={`${base} → ${withObject}`}>
        <Text x={x + pad} y={y} size={FS.caption} fill={fill} theme={theme}>
          {base}
        </Text>
        <path
          data-count-arrow=""
          d={`M${arrowX} ${midY} H${tipX - 3} M${tipX} ${midY} L${tipX - 4} ${midY - 3} L${tipX - 4} ${midY + 3} Z`}
          stroke={fill}
          strokeWidth={1.2}
          fill={fill}
        />
        <Text x={tipX + COUNT_ARROW.gap} y={y} size={FS.caption} fill={fill} theme={theme}>
          {withObject}
        </Text>
      </g>
      {pill ? (
        <g>
          <rect
            x={x + w - pad - pillW}
            y={y - 14}
            width={pillW}
            height={20}
            rx={10}
            fill={c('sand-400')}
          />
          <Text
            x={x + w - pad - pillW / 2}
            y={y}
            size={FS.caption}
            fill={c('ink-900')}
            theme={theme}
            bold
            anchor="middle"
          >
            {pill}
          </Text>
        </g>
      ) : null}
    </>
  )
}

/** Подпись карточки в режиме «Факт»: «Штат N · ваканс. K», без вакансий — «Штат N». */
const staffLabel = (counts: Counts) =>
  counts.vacancies > 0
    ? `Штат ${fmtUnits(counts.staff)} · ваканс. ${fmtUnits(counts.vacancies)}`
    : `Штат ${fmtUnits(counts.staff)}`

/** Почта для mailto: — только простой адрес; иначе (параметры ?, &, # из файла) — без ссылки. */
const MAILTO_SAFE = /^[\w.%+-]+@[\w-]+(\.[\w-]+)+$/

const mailHref = (email: string) => (MAILTO_SAFE.test(email) ? `mailto:${email}` : null)
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`

/**
 * Значение контакта в несколько строк — одна ссылка, её рисует первая строка значения:
 * сколько строк взять с неё; null — продолжение значения (уже нарисовано).
 */
const valueSpan = (line: ContactLine) =>
  !line.part ? 1 : line.part.line > 0 ? null : line.part.lines

/**
 * Контакт сотрудника: на экране почта — mailto:, телефон — tel:; в PDF — текст (ADR-16).
 * `lines` — строки одного значения (его части; одна строка — значение целиком, почта и/или
 * телефон): все части рисуются внутри одной ссылки с шагом `lh`. Переносы уже сделаны в
 * `contactLines`, здесь текст не режется.
 */
function Contact({
  lines,
  x,
  y,
  lh,
  theme,
  links,
}: {
  lines: ContactLine[]
  x: number
  y: number
  lh: number
  theme: ChartTheme
  links: boolean
}) {
  const fill = theme.color('graphite-700')
  const { email, phone, part } = lines[0]
  const parts = part ? lines.flatMap((l) => (l.part ? [l.part.text] : [])) : null
  const value = (full: string, at: number, href: string | null, label: string) => {
    const node = (
      <Lines
        lines={parts ?? [full]}
        x={at}
        y={y}
        size={FS.label}
        lh={lh}
        fill={fill}
        theme={theme}
      />
    )
    return links && href ? (
      <a href={href} aria-label={label}>
        {node}
      </a>
    ) : (
      node
    )
  }
  const emailW = email && phone ? textWidth(`${email}${CONTACT_SEP}`, FS.label) : 0
  return (
    <g data-contact="">
      {email ? value(email, x, mailHref(email), `Написать: ${email}`) : null}
      {email && phone ? (
        <Text
          x={x + textWidth(email, FS.label)}
          y={y}
          size={FS.label}
          fill={theme.color('grey-500')}
          theme={theme}
        >
          {CONTACT_SEP}
        </Text>
      ) : null}
      {phone ? value(phone, x + emailW, telHref(phone), `Позвонить: ${phone}`) : null}
    </g>
  )
}

function Toggle({
  node,
  theme,
  onToggle,
}: {
  node: LNode
  theme: ChartTheme
  onToggle: (id: string) => void
}) {
  const c = theme.color
  const cx = node.x + node.w / 2
  const cy = node.y + node.h
  const label = `${node.collapsed ? 'Развернуть' : 'Свернуть'}: ${node.dept?.name ?? node.root?.name ?? ''}`
  const act = () => onToggle(node.id)
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-expanded={!node.collapsed}
      style={{ cursor: 'pointer' }}
      onClick={act}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          act()
        }
      }}
    >
      <circle cx={cx} cy={cy} r={11} fill={c('white')} stroke={c('grey-400')} strokeWidth={1} />
      <Text x={cx} y={cy + 5} size={FS.body} fill={c('ink-900')} theme={theme} anchor="middle" bold>
        {node.collapsed ? '+' : '−'}
      </Text>
    </g>
  )
}

/** Кликабельная строка SVG: «ещё N» / «свернуть», должность (открывает окно должности). */
function SvgButton({
  label,
  expanded,
  dialog = false,
  onAct,
  children,
}: {
  label: string
  expanded?: boolean
  /** открывает модальное окно */
  dialog?: boolean
  onAct: () => void
  children: ReactNode
}) {
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={dialog ? 'dialog' : undefined}
      style={{ cursor: 'pointer' }}
      onClick={onAct}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onAct()
        }
      }}
    >
      {children}
    </g>
  )
}

const isContact = (row: StaffRow): row is Extract<StaffRow, { kind: 'contact' }> =>
  row.kind === 'contact'

/** Сотрудники прямоугольника должности: ФИО, под ним контакты; длинный список — «ещё N». */
function StaffList({
  rows,
  x,
  y,
  theme,
  contactLinks,
  onToggleStaff,
}: {
  rows: StaffRow[]
  x: number
  /** базовая линия первой строки */
  y: number
  theme: ChartTheme
  contactLinks: boolean
  onToggleStaff?: (key: string) => void
}) {
  const c = theme.color
  return (
    <g data-staff="">
      {rows.map((row, i) => {
        const ry = y + i * STAFF.lh
        if (row.kind === 'employee')
          return (
            <Text key={i} x={x} y={ry} size={FS.caption} fill={c('ink-900')} theme={theme}>
              {row.text}
            </Text>
          )
        if (row.kind === 'contact') {
          const span = valueSpan(row)
          if (span === null) return null
          return (
            <Contact
              key={i}
              lines={rows.slice(i, i + span).filter(isContact)}
              x={x}
              y={ry}
              lh={STAFF.lh}
              theme={theme}
              links={contactLinks}
            />
          )
        }
        const more = row.kind === 'more'
        const text = more ? `ещё ${row.hidden}` : 'свернуть'
        const link = (
          <Text x={x} y={ry} size={FS.caption} fill={c('graphite-700')} theme={theme} bold>
            {text}
          </Text>
        )
        if (!onToggleStaff) return <g key={i}>{link}</g>
        return (
          <SvgButton
            key={i}
            label={more ? `Показать всех: ${row.position}` : `Свернуть список: ${row.position}`}
            expanded={!more}
            onAct={() => onToggleStaff(row.key)}
          >
            {link}
          </SvgButton>
        )
      })}
    </g>
  )
}

/**
 * Прямоугольник должности под карточкой блока: название (до 2 строк) — кнопка окна должности,
 * подпись матричного подчинения, сотрудники (при ФИО) и численность внизу; найденная
 * должность — обводкой. Клик мышью по любому месту прямоугольника тоже открывает окно, кроме
 * «ещё N» / «свернуть» и ссылок контактов; с клавиатуры — кнопка названия.
 */
function PositionBox({
  node,
  place,
  mode,
  contactLinks,
  searching,
  theme,
  onToggleStaff,
  onOpenPosition,
}: {
  node: LNode
  /** «Департамент · блок» для подзаголовка окна должности */
  place: string
  mode: Mode
  contactLinks: boolean
  searching: boolean
  theme: ChartTheme
  onToggleStaff?: (key: string) => void
  onOpenPosition?: (target: PositionTarget) => void
}) {
  const c = theme.color
  const { x, y, w, h } = node
  const p = node.position
  if (!p) return null
  const title = node.title ?? []
  const caption = node.caption ?? []
  const inner = w - POSITION.pad * 2
  // базовая линия первой строки названия: строка POSITION.titleLh, шрифт FS.caption
  const titleY = y + POSITION.pad + 12
  const titleText = (
    <Lines
      lines={title}
      x={x + POSITION.pad}
      y={titleY}
      size={FS.caption}
      lh={POSITION.titleLh}
      fill={c('ink-900')}
      theme={theme}
      bold
    />
  )
  const found = searching && node.onPath
  const open =
    onOpenPosition && p.keys.length > 0
      ? () => onOpenPosition({ keys: p.keys, name: p.position, place })
      : undefined
  return (
    <g
      role="group"
      aria-label={`Должность «${p.position}»`}
      data-position={node.id}
      style={open ? { cursor: 'pointer' } : undefined}
      onClick={
        open
          ? (event) => {
              const own = (event.target as Element).closest(OWN_ACTION)
              if (!own || !event.currentTarget.contains(own)) open()
            }
          : undefined
      }
    >
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={8}
        fill={c('white')}
        stroke={found ? c('ink-900') : c('grey-300')}
        strokeWidth={found ? 2 : 1}
      />
      {open ? (
        <SvgButton label={positionLabel(p.position)} dialog onAct={open}>
          <rect
            x={x + POSITION.pad - 4}
            y={titleY - 12}
            width={inner + 8}
            height={title.length * POSITION.titleLh}
            rx={4}
            fill="transparent"
          />
          {titleText}
        </SvgButton>
      ) : (
        titleText
      )}
      {caption.length ? (
        <Lines
          lines={caption}
          x={x + POSITION.pad}
          y={titleY + title.length * POSITION.titleLh}
          size={FS.label}
          lh={STAFF.lh}
          fill={c('graphite-700')}
          theme={theme}
        />
      ) : null}
      {node.staff.length ? (
        <StaffList
          rows={node.staff}
          x={x + POSITION.pad}
          y={titleY + title.length * POSITION.titleLh + caption.length * STAFF.lh + STAFF.gap}
          theme={theme}
          contactLinks={contactLinks}
          onToggleStaff={onToggleStaff}
        />
      ) : null}
      <Count
        counts={node.counts}
        mode={mode}
        x={x}
        y={y + h - POSITION.pad - 6}
        w={w}
        pad={POSITION.pad}
        theme={theme}
        onDark={false}
      />
    </g>
  )
}

function Card({
  node,
  boxes = [],
  mode,
  showNames,
  contactLinks,
  searching,
  theme,
  onToggle,
  onToggleStaff,
  onOpenPosition,
}: {
  node: LNode
  /** прямоугольники должностей блока — внутри его группы */
  boxes?: LNode[]
  mode: Mode
  showNames: boolean
  contactLinks: boolean
  searching: boolean
  theme: ChartTheme
  onToggle?: (id: string) => void
  onToggleStaff?: (key: string) => void
  onOpenPosition?: (target: PositionTarget) => void
}) {
  const c = theme.color
  const { x, y, w, h } = node
  const inner = w - PAD * 2
  const dim = searching && !node.onPath
  let body: ReactNode
  let fill = c('white')
  let stroke = c('grey-300')
  let label = ''
  let place = ''

  if (node.kind === 'block' && node.block) {
    const b = node.block
    const head = b.head
    label = `Блок «${b.name}»`
    place = [node.dept?.name, b.name].filter(Boolean).join(' · ')
    const nameLines = blockNameLines(b.name, inner)
    const headLines = head
      ? wrap(head.position, inner, FS.caption, false, 2)
      : ['Руководитель не указан']
    const headText = (
      <Lines
        lines={headLines}
        x={x + PAD}
        y={y + 60}
        size={FS.caption}
        lh={16}
        fill={c('grey-500')}
        theme={theme}
      />
    )
    // строки шапки после должности руководителя: ФИО, контакты, подпись матричного
    // подчинения, «Найдено» — по SIZE.lineH
    const extra: ReactNode[] = []
    const lineY = () => y + 94 + extra.length * SIZE.lineH
    const fio = showNames ? head?.fio : null
    if (fio) {
      extra.push(
        <Text
          key="fio"
          x={x + PAD}
          y={y + 94}
          size={FS.caption}
          fill={c('ink-900')}
          theme={theme}
          bold
        >
          {wrap(fio, inner, FS.caption, true, 1)[0]}
        </Text>,
      )
      const contacts = node.headContacts ?? []
      for (const [i, line] of contacts.entries()) {
        // продолжение значения рисует его первая строка; пустой слот держит строку (`lineY`)
        const span = valueSpan(line)
        extra.push(
          span === null ? null : (
            <Contact
              key={`contact-${i}`}
              lines={contacts.slice(i, i + span)}
              x={x + PAD}
              y={lineY()}
              lh={SIZE.lineH}
              theme={theme}
              links={contactLinks}
            />
          ),
        )
      }
    }
    for (const [i, line] of (node.headCaption ?? []).entries())
      extra.push(
        <Text
          key={`caption-${i}`}
          x={x + PAD}
          y={lineY()}
          size={FS.label}
          fill={c('graphite-700')}
          theme={theme}
        >
          {line}
        </Text>,
      )
    if (node.matched?.length) {
      const text = `Найдено: ${node.matched[0]}${node.matched.length > 1 ? ` (+${node.matched.length - 1})` : ''}`
      const base = lineY()
      extra.push(
        <g key="match">
          <rect
            x={x + PAD - 4}
            y={base - 13}
            width={inner + 8}
            height={18}
            rx={4}
            fill={c('sky-300')}
          />
          <Text x={x + PAD} y={base} size={FS.label} fill={c('ink-900')} theme={theme}>
            {wrap(text, inner, FS.label, false, 1)[0]}
          </Text>
        </g>,
      )
    }
    body = (
      <>
        <Lines
          lines={nameLines}
          x={x + PAD}
          y={y + 22}
          size={FS.table}
          lh={17}
          fill={c('ink-900')}
          theme={theme}
          bold
        />
        {head?.key && onOpenPosition ? (
          <SvgButton
            label={headLabel(head.position)}
            dialog
            onAct={() => onOpenPosition({ keys: head.keys, name: head.position, place })}
          >
            <rect
              x={x + PAD - 4}
              y={y + 48}
              width={inner + 8}
              height={headLines.length * 16}
              rx={4}
              fill="transparent"
            />
            {headText}
          </SvgButton>
        ) : (
          headText
        )}
        {extra}
        <Count
          counts={node.counts}
          mode={mode}
          x={x}
          y={y + h - 14}
          w={w}
          theme={theme}
          onDark={false}
        />
      </>
    )
    if (node.matched) stroke = c('ink-900')
  } else if (node.kind === 'dept' && node.dept) {
    const d = node.dept
    label = `Департамент «${d.name}»`
    fill = c('graphite-700')
    stroke = fill
    body = (
      <>
        <Lines
          lines={wrap(d.name, inner, FS.table, true, 2)}
          x={x + PAD}
          y={y + 24}
          size={FS.table}
          lh={17}
          fill={c('white')}
          theme={theme}
          bold
        />
        <Count counts={node.counts} mode={mode} x={x} y={y + h - 16} w={w} theme={theme} onDark />
      </>
    )
  } else if (node.root) {
    label = `Корень «${node.root.name}»`
    fill = c('ink-900')
    stroke = fill
    body = (
      <>
        <Lines
          lines={wrap(node.root.name, inner, FS.body, true, 1)}
          x={x + PAD}
          y={y + 28}
          size={FS.body}
          lh={18}
          fill={c('white')}
          theme={theme}
          bold
        />
        <Count counts={node.counts} mode={mode} x={x} y={y + h - 18} w={w} theme={theme} onDark />
      </>
    )
  }

  return (
    <g role="group" aria-label={label} opacity={dim ? 0.4 : 1} data-node={node.id}>
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={12}
        fill={fill}
        stroke={node.onPath && searching ? c('sky-300') : stroke}
        strokeWidth={node.onPath && searching ? 3 : 1}
      />
      {body}
      {boxes.map((box) => (
        <PositionBox
          key={box.id}
          node={box}
          place={place}
          mode={mode}
          contactLinks={contactLinks}
          searching={searching}
          theme={theme}
          onToggleStaff={onToggleStaff}
          onOpenPosition={onOpenPosition}
        />
      ))}
      {onToggle && node.expandable && node.kind !== 'block' ? (
        <Toggle node={node} theme={theme} onToggle={onToggle} />
      ) : null}
    </g>
  )
}

/** Содержимое SVG (без внешнего <svg>): используется на экране и при генерации PDF. */
export function ChartContent({
  layout,
  theme,
  mode,
  showNames,
  contactLinks = false,
  searching = false,
  onToggle,
  onToggleStaff,
  onOpenPosition,
  matrix,
}: ChartProps) {
  const c = theme.color
  // прямоугольники должностей рисует карточка их блока — внутри её группы
  const boxes = new Map<string, LNode[]>()
  for (const n of layout.nodes)
    if (n.ownerId) {
      const list = boxes.get(n.ownerId)
      if (list) list.push(n)
      else boxes.set(n.ownerId, [n])
    }
  return (
    <>
      {layout.links.map((l) => (
        <path
          key={l.id}
          d={l.d}
          fill="none"
          stroke={searching && l.hot ? c('sand-400') : c('grey-400')}
          strokeWidth={searching && l.hot ? 3 : 1.5}
          opacity={searching && !l.hot ? 0.4 : 1}
        />
      ))}
      {layout.nodes.map((n) =>
        n.kind === 'position' ? null : (
          <Card
            key={n.id}
            node={n}
            boxes={boxes.get(n.id)}
            mode={mode}
            showNames={showNames}
            contactLinks={contactLinks}
            searching={searching}
            theme={theme}
            onToggle={onToggle}
            onToggleStaff={onToggleStaff}
            onOpenPosition={onOpenPosition}
          />
        ),
      )}
      {matrix ? (
        // поверх карточек и без событий указателя: клики проходят к прямоугольникам под линией
        <g data-matrix="" pointerEvents="none">
          {matrix.map((m) => (
            <Fragment key={m.id}>
              <path
                d={m.d}
                fill="none"
                stroke={c('graphite-700')}
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <path d={m.arrow} fill={c('graphite-700')} />
            </Fragment>
          ))}
        </g>
      ) : null}
    </>
  )
}
