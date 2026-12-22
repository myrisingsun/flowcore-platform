import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { fetchHomeSummary, HK, type HomeSummary } from '../../api/home'
import type { Role } from '../../api/auth'
import type { ContourCode } from '../../api/contour'
import { Button, Card } from '../../components'
import { cx } from '../../components/cx'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import type { Breakpoint } from '../../styles/breakpoints'
import { useContour } from '../contour/useContour'
import { AuditBlock, ItSystemsBlock, ProcessesBlock, RequestsBlock, StructureBlock } from './blocks'
import { fmtDateTime } from './format'
import {
  arrange,
  layoutOf,
  mergeLayout,
  move,
  packRows,
  readLayout,
  sameLayout,
  writeLayout,
  type BlockWeight,
  type HomeLayout,
  type SectionSpec,
} from './layout'
import { MotionContext, useHomeMotion } from './motion'
import {
  CommitteeBlock,
  ExecutionBlock,
  FlagsBlock,
  HeatmapBlock,
  LinkingBlock,
  MyTasksBlock,
  NoPlanBlock,
  NotificationsBlock,
  RisksBlock,
  RisksFailed,
  RisksNotLoaded,
} from './riskBlocks'
import { HomeDnd, SortableBlock, SortableBlocks, SortableSection } from './sortable'
import { SetupBanner } from './SetupBanner'
import styles from './Home.module.css'

/** Колонки сетки: 1 (< 480) · 2 (480–1023) · 3 (1024–1279) · 4 (≥ 1280). */
const COLUMNS: Record<Breakpoint, 1 | 2 | 3 | 4> = { xs: 1, sm: 2, md: 2, lg: 3, xl: 4 }

/** Скелетон появляется только при долгом ответе — быстрый ответ без мигания. */
const SKELETON_DELAY_MS = 200

const ROLE_TEXT: Record<Role, string> = {
  admin: 'администратор',
  calc_user: 'пользователь',
  viewer: 'гость',
}

/** Главная контура (S23–S24): сводка блоками по смысловым секциям, блоки переставляются. */
export function HomePage() {
  const { code, name, role } = useContour()
  const columns = COLUMNS[useBreakpoint()]
  const motion = useHomeMotion()
  const summary = useQuery({ queryKey: HK.summary, queryFn: fetchHomeSummary })

  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <span className="label">
          {summary.data ? `Данные на ${fmtDateTime(summary.data.generated_at)}` : 'Сводка контура'}
        </span>
        <h2 className={styles.title}>{`Главная · ${name}`}</h2>
        {role ? (
          <p className={styles.lead}>
            {`Вы вошли как ${ROLE_TEXT[role]}. Нажмите на блок, чтобы открыть раздел.`}
          </p>
        ) : null}
      </header>

      <SetupBanner />

      {summary.data ? (
        <MotionContext.Provider value={motion}>
          <Arranged
            key={code}
            contour={code}
            data={summary.data}
            columns={columns}
            motion={motion}
          />
        </MotionContext.Provider>
      ) : summary.isError ? (
        <Card>
          <div className={styles.failed}>
            <p role="alert">
              {summary.error instanceof Error
                ? summary.error.message
                : 'Не удалось загрузить сводку.'}
            </p>
            <Button variant="secondary" onClick={() => void summary.refetch()}>
              Повторить
            </Button>
          </div>
        </Card>
      ) : (
        <Skeleton contour={code} columns={columns} />
      )}
    </div>
  )
}

function Grid({
  columns,
  motion,
  intro,
  children,
}: {
  columns: number
  motion: boolean
  /** Первый показ: появление карточек и полос (после перестановки не повторяется) */
  intro: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cx(styles.grid, styles[`cols${columns}`])}
      data-columns={columns}
      data-motion={motion ? 'on' : 'off'}
      data-intro={motion && intro ? 'on' : 'off'}
    >
      {children}
    </div>
  )
}

interface Block {
  title: string
  node: ReactNode
}

type Section = SectionSpec<Block>

const block = (id: string, title: string, node: ReactNode) => ({ id, item: { title, node } })

/**
 * Смысловые группы главной (порядок по умолчанию). Блоки, которых нет у пользователя
 * (риски не admin, книга не загружена), не попадают в секции; пустая секция не показывается.
 */
function sectionsOf(data: HomeSummary): Section[] {
  const structure = block('structure', 'Оргструктура', <StructureBlock data={data.structure} />)
  const processes = block('processes', 'Процессы', <ProcessesBlock data={data.processes} />)
  const itSystems = block('it-systems', 'ИТ-системы', <ItSystemsBlock data={data.it_systems} />)
  const audit = block('audit', 'Последние изменения', <AuditBlock data={data.audit} wide />)
  const changes: Section = { id: 'changes', title: 'Изменения', blocks: [audit] }

  const risks = data.risks
  const loaded = risks && !risks.error && risks.loaded ? risks : null
  // Книга не загружена — backend отдаёт available=false, loaded=false без error: это пустое
  // состояние, а не ошибка.
  const riskBlocks = !risks
    ? []
    : risks.error
      ? [block('risks', 'Риски', <RisksFailed error={risks.error} />)]
      : !loaded
        ? [block('risks', 'Книга рисков не загружена', <RisksNotLoaded />)]
        : [
            block('risks', 'Риски', <RisksBlock data={loaded.registry} />),
            block('heatmap', 'Тепловая карта', <HeatmapBlock data={loaded.registry} />),
            block('no-plan', 'Без плана', <NoPlanBlock data={loaded.registry} />),
            block('flags', 'Флаги и вопросы', <FlagsBlock data={loaded.registry} />),
          ]
  const control = loaded
    ? [
        block('execution', 'Исполнение', <ExecutionBlock data={loaded.execution} />),
        block('my-tasks', 'Мои задачи', <MyTasksBlock data={loaded.my_tasks} />),
        block('committee', 'Комитет', <CommitteeBlock data={loaded.committee} />),
        block('notifications', 'Уведомления', <NotificationsBlock data={loaded.notifications} />),
      ]
    : []
  const linking = loaded
    ? [block('linking', 'Досопоставление', <LinkingBlock data={loaded.linking} />)]
    : []
  const riskSection: Section = { id: 'risks', title: 'Риски', blocks: riskBlocks }
  const controlSection: Section = { id: 'control', title: 'Исполнение и контроль', blocks: control }

  // Застройщик: расчёт, затем риски — как в УК (ADR-39); досопоставление — в «Организации»
  if (data.requests) {
    return [
      {
        id: 'calc',
        title: 'Расчёт численности',
        blocks: [block('requests', 'Расчёт численности', <RequestsBlock data={data.requests} />)],
      },
      riskSection,
      controlSection,
      { id: 'org', title: 'Организация', blocks: [structure, ...linking] },
      { id: 'processes', title: 'Процессы и ИТ', blocks: [processes, itSystems] },
      changes,
    ].filter((section) => section.blocks.length > 0)
  }

  return [
    riskSection,
    controlSection,
    {
      id: 'org',
      title: 'Организация и процессы',
      blocks: [structure, processes, itSystems, ...linking],
    },
    changes,
  ].filter((section) => section.blocks.length > 0)
}

/** Вес блока в сетке секции; остальные — одна колонка. */
const WEIGHTS: Record<string, BlockWeight> = {
  requests: 2,
  processes: 2,
  risks: 2,
  heatmap: 2,
  audit: 'full',
}

/** Ширины блоков в колонках: каждая строка секции заполнена (packRows). */
const spansOf = (ids: string[], columns: number) =>
  packRows(
    ids.map((id) => WEIGHTS[id] ?? 1),
    columns,
  )

/**
 * Полный смысловой порядок контура, включая блоки, которых может не быть на экране (риски
 * для не admin, книга не загружена): при сохранении скрытые id остаются на своих местах.
 */
const DEFAULT_LAYOUT: Record<ContourCode, HomeLayout> = {
  developer: {
    sections: ['calc', 'risks', 'control', 'org', 'processes', 'changes'],
    blocks: {
      calc: ['requests'],
      risks: ['risks', 'heatmap', 'no-plan', 'flags'],
      control: ['execution', 'my-tasks', 'committee', 'notifications'],
      org: ['structure', 'linking'],
      processes: ['processes', 'it-systems'],
      changes: ['audit'],
    },
  },
  mc: {
    sections: ['risks', 'control', 'org', 'changes'],
    blocks: {
      risks: ['risks', 'heatmap', 'no-plan', 'flags'],
      control: ['execution', 'my-tasks', 'committee', 'notifications'],
      org: ['structure', 'processes', 'it-systems', 'linking'],
      changes: ['audit'],
    },
  },
}

/** Появление карточек и полос — только при первом показе: дольше этого — уже показано. */
const INTRO_MS = 1600

interface Preview {
  section: string
  order: string[]
}

/**
 * Секции главной с перестановкой блоков (внутри секции) и секций (за заголовок). Порядок —
 * в localStorage по контуру (только id); «Сбросить расположение» — смысловой порядок.
 */
function Arranged({
  contour,
  data,
  columns,
  motion,
}: {
  contour: ContourCode
  data: HomeSummary
  columns: number
  motion: boolean
}) {
  const [saved, setSaved] = useState<HomeLayout | null>(() => readLayout(contour))
  const [preview, setPreview] = useState<Preview | null>(null)
  const [intro, setIntro] = useState(true)
  const [status, setStatus] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setIntro(false), INTRO_MS)
    return () => window.clearTimeout(timer)
  }, [])

  const specs = sectionsOf(data)
  const arranged = arrange(specs, saved)
  const isDefault = sameLayout(layoutOf(arranged), layoutOf(arrange(specs, null)))
  // Во время перетаскивания блока секция показывается в порядке предпросмотра.
  const sections = arranged.map((section) =>
    preview?.section === section.id
      ? {
          ...section,
          blocks: preview.order.flatMap((id) => section.blocks.filter((b) => b.id === id)),
        }
      : section,
  )

  const save = (next: Section[]) => {
    const layout = mergeLayout(saved ?? DEFAULT_LAYOUT[contour], layoutOf(next))
    setSaved(layout)
    writeLayout(contour, layout)
    setStatus('')
  }
  const reset = () => {
    if (isDefault) return
    setSaved(null)
    writeLayout(contour, null)
    setIntro(false)
    setStatus('Расположение сброшено')
  }
  const orderOf = (id: string) =>
    arranged.find((section) => section.id === id)?.blocks.map((b) => b.id) ?? []

  return (
    <>
      <Toolbar inactive={isDefault} onReset={reset} />
      <span className="visually-hidden" role="status">
        {status}
      </span>
      <HomeDnd
        sections={sections.map((section) => ({
          id: section.id,
          title: section.title,
          blocks: section.blocks.map((b) => ({ id: b.id, title: b.item.title })),
        }))}
        onStart={() => {
          setIntro(false)
          setStatus('')
        }}
        onBlockStart={(section) => setPreview({ section, order: orderOf(section) })}
        onBlockOver={(section, active, over) =>
          setPreview((current) => {
            const order = current?.section === section ? current.order : orderOf(section)
            return { section, order: move(order, order.indexOf(active), order.indexOf(over)) }
          })
        }
        onBlockEnd={() => {
          if (preview) save(sections)
          setPreview(null)
        }}
        onBlockCancel={() => setPreview(null)}
        onSectionMove={(from, to) => save(move(sections, from, to))}
        overlay={(id) =>
          sections.flatMap((section) => section.blocks).find((b) => b.id === id)?.item.node
        }
      >
        <div className={styles.sections}>
          {sections.map((section) => {
            const ids = section.blocks.map((b) => b.id)
            const spans = spansOf(ids, columns)
            return (
              <SortableSection key={section.id} id={section.id} title={section.title}>
                <SortableBlocks ids={ids}>
                  <Grid columns={columns} motion={motion} intro={intro}>
                    {section.blocks.map((b, index) => (
                      <SortableBlock
                        key={b.id}
                        id={b.id}
                        section={section.id}
                        title={b.item.title}
                        span={spans[index]}
                      >
                        {b.item.node}
                      </SortableBlock>
                    ))}
                  </Grid>
                </SortableBlocks>
              </SortableSection>
            )
          })}
        </div>
      </HomeDnd>
    </>
  )
}

/**
 * Подсказка и «Сбросить расположение». Неактивная кнопка — aria-disabled (не disabled): фокус
 * после сброса остаётся на ней.
 */
function Toolbar({ inactive, onReset }: { inactive: boolean; onReset?: () => void }) {
  return (
    <div className={styles.toolbar}>
      <span className={styles.caption}>
        Блоки и разделы можно переставлять — перетащите за ручку справа от заголовка (на телефоне —
        после долгого нажатия).
      </span>
      <Button
        variant="text"
        onClick={onReset}
        aria-disabled={inactive}
        className={cx(inactive && styles.inactive)}
      >
        Сбросить расположение
      </Button>
    </div>
  )
}

/** Скелетон по секциям смыслового порядка — без сдвига при появлении данных. */
function Skeleton({ contour, columns }: { contour: ContourCode; columns: number }) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), SKELETON_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])
  const layout = DEFAULT_LAYOUT[contour]
  // Риски и контроль — всем ролям контура, гостю для чтения (как в сводке, ADR-22).
  const sections = layout.sections
  return (
    <div role="status" aria-label="Сводка загружается" aria-busy="true">
      {visible ? (
        <>
          <Toolbar inactive />
          <div className={styles.sections}>
            {sections.map((id) => {
              const ids = layout.blocks[id] ?? []
              const spans = spansOf(ids, columns)
              return (
                <div key={id} className={styles.section}>
                  <div className={styles.sectionHead}>
                    <span className={cx(styles.skLine, styles.skLabel)} />
                  </div>
                  <div className={cx(styles.grid, styles[`cols${columns}`])}>
                    {ids.map((block, index) => (
                      <div
                        key={block}
                        className={styles.skeleton}
                        style={{ gridColumn: `span ${spans[index]}` }}
                        data-testid="home-skeleton"
                      >
                        <span className={styles.skLine} />
                        <span className={cx(styles.skLine, styles.skNumber)} />
                        <span className={cx(styles.skLine, styles.skShort)} />
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      ) : null}
    </div>
  )
}

export default HomePage
