import { useMemo, useState } from 'react'
import type { Artifact, Party, ProcessModel } from '../../api/processModel'
import { Button, Card, Chip, ControlPanel, Input } from '../../components'
import { cx } from '../../components/cx'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { usePhoneLayout } from '../../hooks/usePhoneLayout'
import { ARTIFACT_KIND_LABELS } from '../processes/dictionaryOptions'
import { nameKey } from '../processes/nameKey'
import { useCanEdit } from '../useCanEdit'
import { EntryDialog, NumberLinks, ReceiverLinks, type DictionaryKind } from './EntryDialog'
import styles from './ProcessDictionaries.module.css'
import { artifactUsage, partyUsage, type ArtifactUsage, type PartyUsage } from './usage'

type Entry = Artifact | Party

export interface EntriesTabProps {
  kind: DictionaryKind
  model: ProcessModel
  /** id открытой записи из адреса страницы */
  openId: number | null
  onOpen: (id: number | null) => void
}

const EMPTY_ARTIFACT: ArtifactUsage = {
  creators: [],
  receivers: [],
  flows: 0,
  processes: [],
  gates: [],
}
const EMPTY_PARTY: PartyUsage = { sendTo: [], receiveFrom: [], flows: 0, processes: [] }

/** Вкладки «Документы и информация» и «Внешние стороны»: таблица с поиском и фильтрами. */
export function EntriesTab({ kind, model, openId, onOpen }: EntriesTabProps) {
  const canEdit = useCanEdit()
  const narrow = usePhoneLayout()
  const artifacts = kind === 'artifacts'
  const [query, setQuery] = useState('')
  const [unused, setUnused] = useState(false)
  const [noKind, setNoKind] = useState(false)
  const [creating, setCreating] = useState(false)

  const entries: readonly Entry[] = (artifacts ? model.artifacts : model.parties) ?? []
  const usage = useMemo(
    () =>
      (artifacts ? artifactUsage(model) : partyUsage(model)) as Map<
        number,
        ArtifactUsage | PartyUsage
      >,
    [artifacts, model],
  )
  const usageOf = (e: Entry) => usage.get(e.id) ?? (artifacts ? EMPTY_ARTIFACT : EMPTY_PARTY)
  const isUnused = (e: Entry) => {
    const u = usageOf(e)
    return u.flows === 0 && (!('creators' in u) || u.creators.length + u.gates.length === 0)
  }

  const q = nameKey(query)
  const rows = entries.filter(
    (e) =>
      (q === '' || nameKey(e.name).includes(q)) &&
      (!unused || isUnused(e)) &&
      (!noKind || ('kind' in e && e.kind === null)),
  )
  const opened = openId === null ? undefined : entries.find((e) => e.id === openId)

  const nameColumn = {
    key: 'name',
    header: 'Название',
    required: true,
    render: (e: Entry) => (
      <span className={styles.stack}>
        <button type="button" className={styles.linkButton} onClick={() => onOpen(e.id)}>
          {e.name}
        </button>
        {isUnused(e) ? <Chip tone="undefined">Не используется</Chip> : null}
      </span>
    ),
  }

  return (
    <>
      <ControlPanel active={Number(q !== '') + Number(unused) + Number(noKind)}>
        <Card className={styles.toolbar}>
          <Input
            className={styles.grow}
            label="Поиск"
            type="search"
            autoComplete="off"
            placeholder="Название записи"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {canEdit ? (
            <Button
              className={narrow ? undefined : 'field-row-action'}
              onClick={() => setCreating(true)}
            >
              + Запись
            </Button>
          ) : null}
          {/* флажки — своя линия под поиском: без отступа под подпись поля */}
          <div className={cx(styles.checks, styles.checksLine)}>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={unused}
                onChange={(e) => setUnused(e.target.checked)}
              />
              Не используется
            </label>
            {artifacts ? (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={noKind}
                  onChange={(e) => setNoKind(e.target.checked)}
                />
                Вид не указан
              </label>
            ) : null}
          </div>
        </Card>
      </ControlPanel>

      <Card className={styles.tableWrap}>
        <ResponsiveTable<Entry>
          card={{ summary: 'all' }}
          label={artifacts ? 'Документы и информация' : 'Внешние стороны'}
          rowKey={(e) => String(e.id)}
          rows={[...rows]}
          emptyText={q || unused || noKind ? 'Ничего не найдено' : 'Справочник пуст'}
          columns={
            artifacts
              ? [
                  nameColumn,
                  {
                    key: 'kind',
                    header: 'Вид',
                    render: (e) => ('kind' in e && e.kind ? ARTIFACT_KIND_LABELS[e.kind] : '—'),
                  },
                  {
                    key: 'creators',
                    header: 'Создают',
                    render: (e) => {
                      const u = usageOf(e) as ArtifactUsage
                      return u.creators.length > 0 ? (
                        <NumberLinks numbers={u.creators} />
                      ) : u.flows > 0 ? (
                        <span className={styles.muted}>не создаёт ни один процесс</span>
                      ) : (
                        '—'
                      )
                    },
                  },
                  {
                    key: 'receivers',
                    header: 'Получают',
                    render: (e) => (
                      <ReceiverLinks receivers={(usageOf(e) as ArtifactUsage).receivers} />
                    ),
                  },
                ]
              : [
                  nameColumn,
                  {
                    key: 'sendTo',
                    header: 'Передают ей',
                    render: (e) => <NumberLinks numbers={(usageOf(e) as PartyUsage).sendTo} />,
                  },
                  {
                    key: 'receiveFrom',
                    header: 'Получают от неё',
                    render: (e) => <NumberLinks numbers={(usageOf(e) as PartyUsage).receiveFrom} />,
                  },
                ]
          }
        />
      </Card>

      {opened ? (
        <EntryDialog
          key={opened.id}
          kind={kind}
          entry={opened}
          usage={usageOf(opened)}
          entries={entries}
          onClose={() => onOpen(null)}
        />
      ) : null}
      {creating ? (
        <EntryDialog kind={kind} entries={entries} onClose={() => setCreating(false)} />
      ) : null}
    </>
  )
}
