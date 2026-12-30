import type { Gate, GateArtifact, ProcessStages, Stage } from '../../src/api/processModel'

/** Этапы и гейты (спринт 56, ADR-45): синтетика «Синт-…». */

export const stage = (id: number, number: number, name: string, description?: string): Stage => ({
  id,
  number,
  name,
  description: description ?? null,
})

/** id этапов не совпадают с номерами: перепутать их в коде — уронить тест. */
export const STAGES: Stage[] = [
  stage(71, 1, 'Синт-Участок', 'Синт-описание участка'),
  stage(72, 2, 'Синт-Проект'),
  stage(73, 3, 'Синт-Стройка'),
  stage(74, 4, 'Синт-Гарантия'),
]

export const gateArtifact = (
  id: number,
  name: string,
  source: string | null,
  extra: Partial<GateArtifact> = {},
): GateArtifact => ({
  id,
  artifact_id: id,
  name,
  source_number: source,
  source_missing: false,
  condition_value_ids: [],
  ...extra,
})

export const gate = (
  id: number,
  stageId: number,
  code: string,
  artifacts: GateArtifact[] = [],
): Gate => ({
  id,
  stage_id: stageId,
  code,
  name: `Синт-Решение ${code}`,
  decided_by: 'Синт-Комитет',
  artifacts,
})

/** Интервалы процесса парами id этапов. */
export const intervals = (pairs: [number, number][]) =>
  pairs.map(([from, to], i) => ({
    from_stage_id: from,
    to_stage_id: to,
    index: i + 1,
    total: pairs.length,
  }))

export const processStages = (
  number: string,
  pairs: [number, number][],
  missing = false,
): ProcessStages => ({
  process_number: number,
  intervals: intervals(pairs),
  process_missing: missing,
})
