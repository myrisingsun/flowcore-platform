import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ProcessNode } from '../src/api/processes'
import { modelChecks, type CheckKind } from '../src/features/process-model/checks'
import { conditionLookup } from '../src/features/process-model/conditions'
import {
  buildStageGrid,
  layoutGrid,
  ownerRowText,
  type GridRowInput,
  type GridSpan,
  type PlacedRow,
  type StageGridInput,
} from '../src/features/process-model/gridLayout'
import { modelNode } from './fixtures/processModel'
import { toTree } from './fixtures/processes'
import { conditionsFixture, mulberry32 } from './fixtures/scenario'
import { developerGrid, gridOwner, mcGrid, ownerRow } from './fixtures/stageGrid'
import { gate, gateArtifact, processStages, STAGES } from './fixtures/stages'
import { gridRoles } from './fixtures/structure'

/** Раскладка вида «Этапы и гейты» (спринт 58, ADR-47). Данные — «Синт-…». */

const build = (input: Partial<StageGridInput>) =>
  buildStageGrid({
    processes: [],
    stages: STAGES,
    gates: [],
    processStages: [],
    conditions: new Map(),
    lookup: conditionLookup(conditionsFixture()),
    owners: [],
    ...input,
  })

const total = (rows: readonly { items: readonly unknown[] }[]) =>
  rows.reduce((sum, row) => sum + row.items.length, 0)

function expectNoOverlap<T extends GridSpan>(rows: PlacedRow<T>[]) {
  for (const row of rows)
    row.cards.forEach((a, i) => {
      expect(a.from).toBeLessThanOrEqual(a.to)
      expect(a.line).toBeLessThan(row.lines)
      for (const b of row.cards.slice(i + 1))
        if (a.line === b.line) expect(a.to < b.from || b.to < a.from).toBe(true)
    })
}

/** Больше всего карточек на одном столбце — меньше линий не бывает. */
const densest = (items: readonly GridSpan[], columns: number) =>
  Math.max(
    0,
    ...Array.from(
      { length: columns },
      (_, c) => items.filter((s) => s.from <= c && c <= s.to).length,
    ),
  )

describe('раскладка', () => {
  for (const [name, fixture] of [
    ['Застройщик', developerGrid()],
    ['УК', mcGrid()],
  ] as const)
    it(`демо-набор «${name}»: карточек столько же, сколько интервалов, строка и этапы свои`, () => {
      const model = build(fixture)
      const placed = layoutGrid(model.rows)
      const listed = fixture.processStages.filter((p) => p.process_number.includes('.'))
      const cards = placed.flatMap((r) => r.cards)
      expect(cards).toHaveLength(listed.reduce((sum, p) => sum + p.intervals.length, 0))
      expect(cards.length).toBeGreaterThan(14)
      expect(model.unstaged).toEqual([])
      expectNoOverlap(placed)
      for (const { process_number, intervals } of listed) {
        const process = fixture.processes.find((p) => p.number === process_number)!
        const own = cards.filter((c) => c.item.process.number === process_number)
        expect(own.map((c) => [70 + c.from, 70 + c.to])).toEqual(
          intervals.map((i) => [i.from_stage_id, i.to_stage_id]),
        )
        for (const card of own) expect(ownerRowText(model.rows[card.row])).toBe(process.owner)
      }
      // строки — в порядке оргструктуры, а не номеров процессов
      const order = fixture.owners.map((o) => o.position)
      const shown = model.rows.map((r) => r.title)
      expect(shown).toEqual(order.filter((p) => shown.includes(p)))
    })

  it.each([
    ['Застройщик', developerGrid(), ['1.1.1', '2.2', '5.3']],
    ['УК', mcGrid(), ['1.1.1', '2.2']],
  ] as const)(
    'демо-набор «%s»: «Проверка модели» замечаний по этапам, гейтам и ролям не находит',
    (_, fixture, noExecutor) => {
      const checks = modelChecks({
        tree: toTree(fixture.processes),
        flows: fixture.flows,
        outputs: [],
        points: [],
        links: [],
        stages: fixture.stages,
        gates: fixture.gates,
        processStages: fixture.processStages,
        processRoles: gridRoles(fixture.processes),
        ownersMissing: [],
      })
      const found = (kind: CheckKind) =>
        checks.warnings.find((g) => g.kind === kind)?.items.map((i) => i.number) ?? []
      for (const kind of [
        'no-stage',
        'no-gate-source',
        'late-source',
        'back-stage',
        'role-missing',
        'owner-missing',
      ] as const)
        expect(found(kind), kind).toEqual([])
      // процессы, которым фикстура нарочно не даёт исполнителя
      expect(found('no-executor')).toEqual(noExecutor)
    },
  )

  // порядок владельцев так не сверить: его даёт оргструктура демо-набора, загруженная в БД
  it('фикстуры совпадают с демо-набором сервера: интервалы и источники артефактов', () => {
    const source = readFileSync('../backend/app/demo/stages.py', 'utf-8')
    const dict = (name: string, contour: string) => {
      const body = source.slice(source.indexOf(`\n${name}`))
      const start = body.indexOf(`\n    ${contour}: `)
      return body.slice(start, body.slice(start + 1).search(/\n {4}[\]}],/) + start)
    }
    for (const [contour, fixture] of [
      ['DEVELOPER', developerGrid()],
      ['MC', mcGrid()],
    ] as const) {
      const demo = [...dict('PROCESS_STAGES', contour).matchAll(/"([\d.]+)": "([^"]+)"/g)]
      expect(demo.length).toBeGreaterThan(10)
      const own = fixture.processStages.map((p) => [
        p.process_number,
        p.intervals
          .map((i) => [...new Set([i.from_stage_id - 69, i.to_stage_id - 69])].join('–'))
          .join('; '),
      ])
      expect(Object.fromEntries(own)).toEqual(Object.fromEntries(demo.map((m) => [m[1], m[2]])))
      const artifacts = [...dict('ARTIFACTS', contour).matchAll(/\("(G\d+)", "[^"]+", "([\d.]+)"/g)]
      expect(
        fixture.gates.flatMap((g) => g.artifacts.map((a) => [g.code, a.source_number])),
      ).toEqual(artifacts.map((m) => [m[1], m[2]]))
    }
  })

  it('случайные данные: нет наложений, все карточки на месте, линий — наименьшее число', () => {
    const random = mulberry32(58)
    const int = (n: number) => Math.floor(random() * n)
    for (let run = 0; run < 300; run++) {
      const columns = 1 + int(12)
      const rows: GridRowInput<GridSpan & { id: number }>[] = Array.from(
        { length: int(8) },
        (_, r) => ({
          key: `r${r}`,
          items: Array.from({ length: int(15) }, (_, id) => {
            const from = int(columns)
            return { id, from, to: from + int(columns - from) }
          }),
        }),
      )
      const placed = layoutGrid(rows)
      expect(placed.map((r) => r.key)).toEqual(rows.map((r) => r.key))
      expectNoOverlap(placed)
      placed.forEach((row, i) => {
        expect(row.cards.map((c) => c.item.id).sort((a, b) => a - b)).toEqual(
          rows[i].items.map((item) => item.id),
        )
        for (const c of row.cards)
          expect([c.row, c.from, c.to]).toEqual([i, c.item.from, c.item.to])
        expect(row.lines).toBe(densest(rows[i].items, columns))
      })
    }
  })
})

describe('строки владельцев', () => {
  const staged = (...numbers: string[]) => numbers.map((n) => processStages(n, [[71, 71]]))

  it('оргструктура, вне оргструктуры, тексты, «Без владельца»; типы процессов не попадают', () => {
    const gone = gridOwner(9)
    const model = build({
      processes: [
        modelNode('1', 'Синт-Тип', gridOwner(1)),
        modelNode('1.1', 'Синт-А', { owner: null }),
        modelNode('1.2', 'Синт-Б', { owner: 'Синт-Подрядчик [уточнить]' }),
        modelNode('1.3', 'Синт-В', {
          ...gone,
          roles_meta: gone.roles_meta!.map((m) => ({ ...m, in_orgchart: false })),
        }),
        modelNode('1.4', 'Синт-Г', gridOwner(2)),
        modelNode('1.5', 'Синт-Д', gridOwner(1)),
        modelNode('1.6', 'Синт-Е', { owner: '  ' }),
      ],
      processStages: staged('1', '1.1', '1.2', '1.3', '1.4', '1.5', '1.6'),
      owners: [ownerRow(1), ownerRow(2)],
    })
    expect(model.rows.map(ownerRowText)).toEqual([
      'Синт-Должность 1 — Синт-Иванов И.И.',
      'Синт-Должность 2 — Синт-Иванов И.И.',
      'Синт-Должность 9 — Синт-Иванов И.И.',
      'Синт-Подрядчик',
      'Без владельца',
    ])
    expect(model.rows.map((r) => r.missing)).toEqual([false, false, true, false, false])
    expect(model.rows.at(-1)).toMatchObject({ title: null, processes: 2 })
    expect(total(model.rows)).toBe(6)
  })

  it('слитая должность — одна строка, место — по любому из её ключей', () => {
    const keys = ['Синт-Деп|Синт-А|синт-должность 5', 'Синт-Деп|Синт-Б|синт-должность 5']
    const model = build({
      processes: [
        modelNode('1.1', 'Синт-А', gridOwner(7)),
        modelNode('1.2', 'Синт-Б', gridOwner(5, keys)),
        modelNode('1.3', 'Синт-В', gridOwner(5, [keys[1], keys[0]])),
      ],
      processStages: staged('1.1', '1.2', '1.3'),
      owners: [ownerRow(5, [keys[1]]), ownerRow(7)],
    })
    expect(model.rows.map((r) => [r.title, r.processes])).toEqual([
      ['Синт-Должность 5', 2],
      ['Синт-Должность 7', 1],
    ])
  })

  it('одноимённые должности: подразделение — у обеих, у остальных его нет', () => {
    const named = (key: string, inOrg = true): Partial<ProcessNode> => ({
      owner: 'Синт-Начальник — Синт-Иванов И.И.',
      owner_key: key,
      roles_meta: gridOwner(1, [key]).roles_meta!.map((m) => ({
        ...m,
        position: 'Синт-Начальник',
        in_orgchart: inOrg,
      })),
    })
    const keys = ['Синт-Деп-А|Синт-Блок|синт-начальник', 'Синт-Деп-Б||синт-начальник']
    const { rows } = build({
      processes: [
        modelNode('1.1', 'Синт-А', named(keys[0])),
        modelNode('1.2', 'Синт-Б', named(keys[1], false)),
        modelNode('1.3', 'Синт-В', gridOwner(3)),
      ],
      processStages: staged('1.1', '1.2', '1.3'),
      owners: [{ ...ownerRow(1, [keys[0]]), department: 'Синт-Деп-А', block: 'Синт-Блок' }],
    })
    expect(rows.map(ownerRowText)).toEqual([
      'Синт-Начальник (Синт-Деп-А · Синт-Блок) — Синт-Иванов И.И.',
      'Синт-Должность 3 — Синт-Иванов И.И.',
      'Синт-Начальник (Синт-Деп-Б) — Синт-Иванов И.И.',
    ])
    // ключ карточки включает строку: процесс сможет стоять в нескольких строках
    expect(rows[0].items[0].id).toBe(`position:${keys[0]}/1.1:1`)
  })

  it('порядок оргструктуры неизвестен — строки по порядку перечня', () => {
    const { rows } = build({
      processes: [2, 1, 3].map((n, i) => modelNode(`1.${i + 1}`, 'Синт', gridOwner(n))),
      processStages: staged('1.1', '1.2', '1.3'),
    })
    expect(rows.map((r) => r.title)).toEqual([
      'Синт-Должность 2',
      'Синт-Должность 1',
      'Синт-Должность 3',
    ])
  })
})

describe('этапы и отметки', () => {
  it('без этапа, с исчезнувшим этапом и «разрывом» — в списке «Без этапа»', () => {
    const model = build({
      processes: ['1', '1.1', '1.2', '1.3', '1.4'].map((n) => modelNode(n, 'Синт')),
      processStages: [
        processStages('1.2', [[999, 72]]),
        processStages('1.3', [[72, 72]], true),
        processStages('1.4', [
          [71, 999],
          [73, 74],
        ]),
      ],
      gates: [gate(1, 999, 'G9')],
    })
    expect(model.unstaged.map((p) => p.number)).toEqual(['1.1', '1.2', '1.3'])
    expect(model.columns.map((c) => c.gate)).toEqual([null, null, null, null])
    // уцелевший интервал — единственный: «1 из 2» без второй карточки не бывает
    expect(model.rows[0].items).toHaveLength(1)
    expect(model.rows[0].items[0]).toMatchObject({ from: 2, to: 3, span: { index: 1, total: 1 } })
  })

  it('гейт — у ближайшего повтора, один раз; условия — словами', () => {
    const model = build({
      processes: [modelNode('1.1', 'Синт-А'), modelNode('1.2', 'Синт-Б')],
      processStages: [
        processStages('1.1', [
          [72, 72],
          [74, 74],
        ]),
        processStages('1.2', [[71, 71]]),
      ],
      gates: [
        gate(4, 74, 'G4', [gateArtifact(4, 'Синт-4', '1.1')]),
        gate(1, 71, 'G1', [
          gateArtifact(1, 'Синт-1', '1.1'),
          gateArtifact(5, 'Синт-5', '1.2', { source_missing: true }),
        ]),
        gate(3, 73, 'G3', [gateArtifact(3, 'Синт-3', '1.1')]),
      ],
      conditions: new Map([['1.2', [11]]]),
    })
    const cards = model.rows.flatMap((r) => r.items)
    expect(
      cards.map((c) => [`${c.process.number}:${c.span.index}`, c.gates.map((g) => g.code)]),
    ).toEqual([
      ['1.1:1', ['G1', 'G3']],
      ['1.1:2', ['G4']],
      ['1.2:1', []],
    ])
    expect(cards.map((c) => c.conditions !== null)).toEqual([false, false, true])
    expect(model.columns.map((c) => c.gate?.code)).toEqual(['G1', undefined, 'G3', 'G4'])
  })
})
