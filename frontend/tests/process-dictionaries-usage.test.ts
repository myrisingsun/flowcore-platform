import { describe, expect, it } from 'vitest'
import type { ProcessModel } from '../src/api/processModel'
import {
  artifactUsage,
  conditionUsage,
  impact,
  partyUsage,
  pointUsage,
} from '../src/features/process-dictionaries/usage'
import { artifact, flow, output, party } from './fixtures/processes'

/** Синтетическая модель: документ 1 и сторона 1 используются по-разному. */
function model(extra: Partial<ProcessModel> = {}): ProcessModel {
  return {
    flows: [],
    outputs: [],
    artifacts: [],
    parties: [],
    control_points: [],
    process_points: [],
    conditions: [],
    process_conditions: [],
    scenarios: [],
    stages: [],
    gates: [],
    process_stages: [],
    process_roles: [],
    owners_missing: [],
    ...extra,
  }
}

const BUYER = 'Синт-Покупатель'

const base = model({
  artifacts: [artifact(1, 'Синт-Договор'), artifact(2, 'Синт-Акт'), artifact(3, 'Синт-Счёт')],
  parties: [party(1, BUYER)],
  outputs: [
    { ...output(11, '1.10', 'Синт-Договор'), artifact_id: 1 },
    { ...output(12, '1.1', 'Синт-Договор'), artifact_id: 1 },
    { ...output(13, '1.1', 'Синт-Акт'), artifact_id: 2 },
  ],
  flows: [
    // процесс → процесс
    flow(1, 'Синт-Договор', { artifact_id: 1, source_number: '1.1', target_number: '1.2' }),
    // внешняя сторона → процесс
    flow(2, 'Синт-Договор', {
      artifact_id: 1,
      source_text: BUYER,
      source_party_id: 1,
      target_number: '1.2',
    }),
    // источник «Не указан» → процесс
    flow(3, 'Синт-Договор', { artifact_id: 1, target_number: '1.3' }),
    // процесс → внешняя сторона
    flow(4, 'Синт-Договор', {
      artifact_id: 1,
      source_number: '1.1',
      target_text: BUYER,
      target_party_id: 1,
    }),
    // R4: у документа 2 получатель-процесс не считается, источник уже создаёт документ
    flow(5, 'Синт-Акт', { artifact_id: 2, source_number: '1.1', target_number: '1.5' }),
    // R4: у документа 3 нет создателей — считается получатель от внешней стороны
    flow(6, 'Синт-Счёт', {
      artifact_id: 3,
      source_text: BUYER,
      source_party_id: 1,
      target_number: '1.6',
    }),
  ],
})

describe('artifactUsage', () => {
  const usage = artifactUsage(base)

  it('lists creators without repeats in number order', () => {
    expect(usage.get(1)?.creators).toEqual(['1.1', '1.10'])
  })

  it('lists receivers: processes, parties, party source and unknown source', () => {
    expect(usage.get(1)?.receivers).toEqual([
      { number: '1.2' },
      { number: '1.2', fromParty: BUYER },
      { number: '1.3' },
      { party: BUYER },
    ])
  })

  it('counts flows', () => {
    expect(usage.get(1)?.flows).toBe(4)
    expect(usage.get(2)?.flows).toBe(1)
  })

  it('has no entry for an unused artifact', () => {
    expect(usage.has(99)).toBe(false)
  })
})

describe('partyUsage', () => {
  const usage = partyUsage(base)

  it('splits «send to her» and «receive from her»', () => {
    expect(usage.get(1)?.sendTo).toEqual(['1.1'])
    expect(usage.get(1)?.receiveFrom).toEqual(['1.2', '1.6'])
    expect(usage.get(1)?.flows).toBe(3)
  })
})

describe('pointUsage and conditionUsage', () => {
  const m = model({
    process_points: [
      { id: 1, process_number: '2.10', control_point_id: 5 },
      { id: 2, process_number: '2.1', control_point_id: 5 },
      { id: 3, process_number: '2.1', control_point_id: 5 },
      { id: 4, process_number: '3.1', control_point_id: 6 },
    ] as ProcessModel['process_points'],
    conditions: [
      {
        id: 7,
        name: 'Синт-Условие',
        description: null,
        sort: 1,
        values: [
          {
            id: 71,
            condition_id: 7,
            name: 'А',
            sort: 1,
            uses: { processes: 0, flows: 0, scenarios: 0, gate_artifacts: 0 },
          },
          {
            id: 72,
            condition_id: 7,
            name: 'Б',
            sort: 2,
            uses: { processes: 0, flows: 0, scenarios: 0, gate_artifacts: 0 },
          },
        ],
      },
    ],
    process_conditions: [
      { process_number: '1.2', value_ids: [71, 72], process_missing: false },
      { process_number: '1.1', value_ids: [71], process_missing: false },
    ],
    flows: [
      flow(1, '', { condition_value_ids: [72] }),
      flow(2, '', { condition_value_ids: [71, 72] }),
      flow(3, '', {}),
    ],
  })

  it('lists processes of a point in number order', () => {
    const usage = pointUsage(m)
    expect(usage.get(5)).toEqual(['2.1', '2.10'])
    expect(usage.get(6)).toEqual(['3.1'])
  })

  it('counts processes and flows of any condition value', () => {
    expect(conditionUsage(m).get(7)).toEqual({ processes: ['1.1', '1.2'], flows: 2 })
  })
})

describe('impact', () => {
  it('counts the processes the way the server does', () => {
    const usage = artifactUsage(base)
    // 1.1, 1.10 — создатели; 1.2, 1.3 — передачи от внешней стороны и без источника
    expect(impact(usage.get(1)!)).toEqual({ processes: 4, flows: 4 })
  })

  it('does not count the receiver of a process-to-process flow', () => {
    // получатель 1.5 в списке есть, в затронутых процессах — нет
    expect(artifactUsage(base).get(2)?.receivers).toEqual([{ number: '1.5' }])
    expect(impact(artifactUsage(base).get(2)!)).toEqual({ processes: 1, flows: 1 })
  })

  it('counts the receiver of a party-to-process flow', () => {
    expect(impact(artifactUsage(base).get(3)!)).toEqual({ processes: 1, flows: 1 })
    expect(artifactUsage(base).get(3)?.processes).toEqual(['1.6'])
  })

  it('counts party processes from both ends', () => {
    expect(impact(partyUsage(base).get(1)!)).toEqual({ processes: 3, flows: 3 })
  })
})
