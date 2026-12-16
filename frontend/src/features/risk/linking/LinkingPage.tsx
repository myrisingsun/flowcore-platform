import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  deleteAlias,
  fetchAliases,
  fetchLinkingReport,
  matchLegalEntity,
  matchPosition,
  relinkAll,
  RLK,
  type RiskAlias,
  type RiskRelinkResult,
  type RiskUnmatchedEntity,
  type RiskUnmatchedGroup,
} from '../../../api/riskLinking'
import { RMK } from '../../../api/riskMatrix'
import { Button, Card, Chip, Metric, Modal, Select, Tabs, useToast } from '../../../components'
import { ResponsiveTable } from '../../../components/ResponsiveTable'
import { useLegalEntities } from '../matrix/hooks'
import { dateTimeRu } from '../matrix/model'
import { ErrorLine, Loading, PageHead, RiskGate } from '../matrix/shared'
import matrixStyles from '../matrix/Risk.module.css'
import { POSITION_HINT, positionName, positionPlace, type PositionLike } from './model'
import { PersonNameNote, PositionSearch, RiskCodes } from './shared'
import styles from './Linking.module.css'
import { useCanEdit } from '../../useCanEdit'

const TITLE = 'Досопоставление'

type GroupId = 'owners' | 'controls' | 'responders' | 'external' | 'processes' | 'legal_entities'

const GROUP_LABELS: Record<GroupId, string> = {
  owners: 'Владельцы',
  controls: 'Контроль',
  responders: 'Кто реагирует',
  external: 'Внешние роли',
  processes: 'Процессы',
  legal_entities: 'Юрлица',
}
const GROUPS = Object.keys(GROUP_LABELS) as GroupId[]

/** «Риски → Досопоставление» (S19): несопоставленный текст книги → должности и юрлица контура. */
export function LinkingPage() {
  return (
    <RiskGate title={TITLE}>
      <Linking />
    </RiskGate>
  )
}

/** Сводка ответа сопоставления для уведомления. */
function resultText(result: RiskRelinkResult): string {
  const u = result.unmatched
  const left = u.owners + u.controls + u.responders + u.processes + u.legal_entities
  return (
    `Сопоставлено: владельцев ${result.owners}, контроля ${result.controls}, ` +
    `правил ${result.rules}, юрлиц ${result.legal_entities}. ` +
    (left === 0 ? 'Несопоставленного не осталось.' : `Осталось в отчёте: ${left}.`)
  )
}

function useRefresh() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: RMK.all }),
      queryClient.invalidateQueries({ queryKey: RMK.legalEntities }),
    ])
}

function Linking() {
  const canEdit = useCanEdit()
  const [params, setParams] = useSearchParams()
  const group = GROUPS.find((id) => id === params.get('group')) ?? 'owners'
  const toast = useToast()
  const refresh = useRefresh()
  const report = useQuery({ queryKey: RLK.report, queryFn: fetchLinkingReport })
  const relink = useMutation({
    mutationFn: relinkAll,
    onSuccess: async (result) => {
      await refresh()
      toast.show(resultText(result))
    },
  })
  const data = report.data
  const counts: Record<GroupId, number> = {
    owners: data?.owners.length ?? 0,
    controls: data?.controls.length ?? 0,
    responders: data?.responders.length ?? 0,
    external: data?.external.length ?? 0,
    processes: data?.processes.length ?? 0,
    legal_entities: data?.legal_entities.length ?? 0,
  }

  return (
    <div className={matrixStyles.page}>
      <PageHead title={TITLE}>
        {canEdit ? (
          <Button variant="secondary" disabled={relink.isPending} onClick={() => relink.mutate()}>
            {relink.isPending ? 'Пересопоставляем…' : 'Пересопоставить всё'}
          </Button>
        ) : null}
      </PageHead>
      <ErrorLine error={relink.error} />
      <ErrorLine error={report.error} />
      {report.isLoading ? <Loading text="Загружаем отчёт досопоставления…" /> : null}
      {data ? (
        <>
          <Card>
            <section className={matrixStyles.section} aria-label="Сводка увязки">
              <div className={styles.metrics}>
                <Metric label="Рисков" value={data.summary.risks} />
                <Metric
                  label="Владелец — должность"
                  value={data.summary.owners_linked}
                  delta={`из ${data.summary.risks}`}
                />
                <Metric label="Владелец не назначен" value={data.summary.owners_vacant} />
                <Metric
                  label="Правила с должностями"
                  value={data.summary.rules_linked}
                  delta={`из ${data.summary.rules}`}
                />
                <Metric
                  label="Ссылки на ВНД и процессы"
                  value={data.summary.references.mentions}
                  delta={`кодов: ${data.summary.references.codes}`}
                />
              </div>
              <p className={matrixStyles.hint}>
                {POSITION_HINT}. Сопоставление запоминается и применяется ко всем рискам и правилам
                с этим текстом, а также к следующим загрузкам книги.
              </p>
            </section>
          </Card>
          <Tabs
            items={GROUPS.map((id) => ({ id, label: `${GROUP_LABELS[id]}: ${counts[id]}` }))}
            value={group}
            onChange={(id) => setParams({ group: id }, { replace: true })}
            label="Группы досопоставления"
          />
          <Card>
            <section className={matrixStyles.section} aria-label={GROUP_LABELS[group]}>
              {group === 'processes' ? (
                <ProcessGaps gaps={data.processes} />
              ) : group === 'legal_entities' ? (
                <EntityGroups groups={data.legal_entities} />
              ) : (
                <PositionGroups groups={data[group]} external={group === 'external'} />
              )}
            </section>
          </Card>
        </>
      ) : null}
      <Aliases />
    </div>
  )
}

function PositionGroups({ groups, external }: { groups: RiskUnmatchedGroup[]; external: boolean }) {
  const canEdit = useCanEdit()
  const [matching, setMatching] = useState<RiskUnmatchedGroup | null>(null)
  if (groups.length === 0)
    return (
      <p className={matrixStyles.text}>
        {external ? 'Внешних ролей нет.' : 'Весь текст сопоставлен с должностями.'}
      </p>
    )
  return (
    <>
      {external ? (
        <p className={matrixStyles.hint}>
          Роли вне штата (например, сотрудник внешней организации): в отчёт несопоставленного не
          попадают. Можно сопоставить с должностью.
        </p>
      ) : null}
      <ul className={styles.groups} aria-label="Тексты">
        {groups.map((group) => (
          <li key={group.id} className={styles.group}>
            <div className={styles.groupHead}>
              <span className={styles.groupText}>{group.text}</span>
              <span className={matrixStyles.cardHead}>
                {group.ambiguous ? <Chip tone="undefined">Неоднозначно</Chip> : null}
                {external ? <Chip tone="fixed">Внешняя роль</Chip> : null}
                {canEdit ? (
                  <Button
                    variant="secondary"
                    aria-label={`Сопоставить «${group.text}»`}
                    onClick={() => setMatching(group)}
                  >
                    Сопоставить
                  </Button>
                ) : null}
              </span>
            </div>
            <PersonNameNote show={group.has_person_name} />
            <span className={matrixStyles.meta}>
              Рисков: {group.risks.length}
              {group.rules.length > 0
                ? ` · правил: ${group.rules.length} (№ ${group.rules.join(', ')})`
                : ''}
            </span>
            <RiskCodes codes={group.risks} />
            {group.candidates.length > 0 ? (
              <span className={matrixStyles.meta}>
                Кандидаты:{' '}
                {group.candidates
                  .map((c) => [c.name, c.department ?? c.block].filter(Boolean).join(' · '))
                  .join('; ')}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {matching ? (
        <MatchModal group={matching} external={external} onClose={() => setMatching(null)} />
      ) : null}
    </>
  )
}

/**
 * Выбор должности для текста: кандидат, поиск по должностям или «внешняя роль».
 * Ответ сервера — сколько связей поставлено и что осталось несопоставленным.
 */
function MatchModal({
  group,
  external,
  onClose,
}: {
  group: RiskUnmatchedGroup
  external: boolean
  onClose: () => void
}) {
  const toast = useToast()
  const refresh = useRefresh()
  const [chosen, setChosen] = useState<PositionLike | null>(null)
  const match = useMutation({
    mutationFn: (positionKey: string | null) =>
      matchPosition({ group_id: group.id, position_key: positionKey, external: !positionKey }),
    onSuccess: async (result) => {
      await refresh()
      toast.show(resultText(result))
      onClose()
    },
  })
  return (
    <Modal
      open
      wide
      title={`Сопоставить «${group.text}»`}
      onClose={onClose}
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Отмена
          </Button>
          {external ? null : (
            <Button
              variant="secondary"
              disabled={match.isPending}
              onClick={() => match.mutate(null)}
            >
              Внешняя роль
            </Button>
          )}
          <Button
            disabled={!chosen || match.isPending}
            onClick={() => chosen && match.mutate(chosen.key)}
          >
            {match.isPending ? 'Сохраняем…' : 'Сопоставить'}
          </Button>
        </>
      }
    >
      <div className={matrixStyles.form}>
        <p className={matrixStyles.hint}>
          {POSITION_HINT}. «Внешняя роль» — роль вне штата: текст уйдёт из несопоставленного.
        </p>
        {group.candidates.length > 0 ? (
          <div className={matrixStyles.section}>
            <span className="label">Кандидаты</span>
            <ul className={styles.results} aria-label="Кандидаты">
              {group.candidates.map((c) => (
                <li key={c.key}>
                  <button
                    type="button"
                    className={styles.result}
                    aria-pressed={chosen?.key === c.key}
                    onClick={() =>
                      setChosen({
                        key: c.key,
                        name: c.name,
                        department: c.department,
                        block: c.block,
                        subdivision: null,
                        in_structure: true,
                        assigned: true,
                      })
                    }
                  >
                    <span>{c.name}</span>
                    <span className={styles.place}>
                      {positionPlace({
                        department: c.department,
                        block: c.block,
                        subdivision: null,
                      })}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <PositionSearch onPick={setChosen} />
        <div className={matrixStyles.section} role="status" aria-label="Выбранная должность">
          <span className="label">Выбрано</span>
          {chosen ? (
            <span>
              {positionName(chosen)}
              {positionPlace(chosen) ? ` · ${positionPlace(chosen)}` : ''}
            </span>
          ) : (
            <span className={matrixStyles.meta}>Должность не выбрана</span>
          )}
        </div>
        <ErrorLine error={match.error} />
      </div>
    </Modal>
  )
}

function ProcessGaps({ gaps }: { gaps: { number: string; risks: string[] }[] }) {
  return (
    <>
      <p className={matrixStyles.hint}>
        Процесс с номером вне перечня процессов — «разрыв». Разрыв снимается загрузкой перечня с
        этим номером или правкой связей в карточке риска.
      </p>
      <ResponsiveTable
        id="risk.linking.process-gaps"
        rows={gaps}
        rowKey={(row) => row.number}
        emptyText="Разрывов нет: все процессы рисков есть в перечне"
        columns={[
          { key: 'number', header: 'Процесс', required: true, render: (row) => row.number },
          { key: 'status', header: 'Статус', render: () => <Chip tone="undefined">Разрыв</Chip> },
          { key: 'risks', header: 'Риски', render: (row) => <RiskCodes codes={row.risks} /> },
        ]}
      />
    </>
  )
}

function EntityGroups({ groups }: { groups: RiskUnmatchedEntity[] }) {
  if (groups.length === 0)
    return <p className={matrixStyles.text}>Все юрлица записей комитета сопоставлены.</p>
  return (
    <ul className={styles.groups} aria-label="Тексты юрлиц">
      {groups.map((group) => (
        <EntityGroup key={group.id} group={group} />
      ))}
    </ul>
  )
}

function EntityGroup({ group }: { group: RiskUnmatchedEntity }) {
  const canEdit = useCanEdit()
  const toast = useToast()
  const refresh = useRefresh()
  const entities = useLegalEntities()
  const [entityId, setEntityId] = useState(
    group.candidates[0] ? String(group.candidates[0].id) : '',
  )
  const match = useMutation({
    mutationFn: () => matchLegalEntity({ group_id: group.id, legal_entity_id: Number(entityId) }),
    onSuccess: async (result) => {
      await refresh()
      toast.show(resultText(result))
    },
  })
  return (
    <li className={styles.group}>
      <div className={styles.groupHead}>
        <span className={styles.groupText}>{group.text}</span>
        <span className={matrixStyles.meta}>
          Записей комитета: {group.records.length} ({group.records.join(', ')})
        </span>
      </div>
      <PersonNameNote show={group.has_person_name} />
      <RiskCodes codes={group.risks} />
      {canEdit ? (
        <div className={matrixStyles.toolbar}>
          <Select
            label={`Юрлицо для «${group.text}»`}
            options={[{ value: '', label: 'Не выбрано' }, ...entities.options]}
            value={entityId}
            onChange={(event) => setEntityId(event.target.value)}
          />
          <Button
            variant="secondary"
            disabled={!entityId || match.isPending}
            onClick={() => match.mutate()}
          >
            Сопоставить
          </Button>
        </div>
      ) : null}
      <ErrorLine error={match.error} />
    </li>
  )
}

function aliasTarget(alias: RiskAlias): string {
  if (alias.kind === 'legal_entity')
    return alias.legal_entity_name ?? `Юрлицо № ${alias.legal_entity_id}`
  if (alias.external) return 'Внешняя роль'
  return alias.position_name ?? alias.position_key ?? '—'
}

/** Запомненные сопоставления: удаление не снимает уже поставленные связи. */
function Aliases() {
  const canEdit = useCanEdit()
  const toast = useToast()
  const queryClient = useQueryClient()
  const aliases = useQuery({ queryKey: RLK.aliases, queryFn: fetchAliases })
  const remove = useMutation({
    mutationFn: (id: number) => deleteAlias(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RMK.all })
      toast.show('Сопоставление удалено')
    },
  })
  return (
    <Card>
      <section className={matrixStyles.section} aria-label="Запомненные сопоставления">
        <h3 className={matrixStyles.sectionTitle}>Запомненные сопоставления</h3>
        <p className={matrixStyles.hint}>
          Применяются к следующим загрузкам книги. Удаление не меняет уже поставленные связи.
        </p>
        <ErrorLine error={aliases.error ?? remove.error} />
        {aliases.isLoading ? <Loading /> : null}
        {aliases.data ? (
          <ResponsiveTable<RiskAlias>
            id="risk.linking.aliases"
            rows={aliases.data}
            rowKey={(row) => String(row.id)}
            emptyText="Сопоставлений пока нет"
            columns={[
              { key: 'text', header: 'Текст', required: true, render: (row) => row.text },
              { key: 'target', header: 'Сопоставлено с', render: aliasTarget },
              {
                key: 'kind',
                header: 'Вид',
                render: (row) => (row.kind === 'legal_entity' ? 'Юрлицо' : 'Должность'),
              },
              { key: 'created', header: 'Когда', render: (row) => dateTimeRu(row.created_at) },
              ...(canEdit
                ? [
                    {
                      key: 'delete',
                      header: '',
                      render: (row: RiskAlias) => (
                        <Button
                          variant="text"
                          aria-label={`Удалить сопоставление «${row.text}»`}
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(row.id)}
                        >
                          Удалить
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        ) : null}
      </section>
    </Card>
  )
}
