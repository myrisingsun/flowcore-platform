import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { errorText } from '../../../api/reference'
import {
  createRiskDraft,
  deleteRiskDraft,
  downloadRiskVersion,
  fetchRiskVersion,
  fetchRiskVersions,
  RK,
  type RiskVersion,
  type RiskVersionBrief,
} from '../../../api/risk'
import { Button, Card, Chip, Modal, Select, Tabs, useToast } from '../../../components'
import { useContour } from '../../contour/useContour'
import { useCanEdit } from '../../useCanEdit'
import { useDownload } from '../../useDownload'
import { DictionariesTab } from './DictionariesTab'
import { GradesTab } from './GradesTab'
import { ImpactModal, PublishModal } from './ImpactModals'
import { dateRu, STATUS_LABELS, STATUS_TONES, versionLabel } from './model'
import { RatingTab } from './RatingTab'
import { ScalesTab } from './ScalesTab'
import { VersionsTab } from './VersionsTab'
import { ZoneMapTab } from './ZoneMapTab'
import { ZonesTab } from './ZonesTab'
import styles from './Methodology.module.css'

const TABS = [
  { id: 'map', label: 'Карта зон' },
  { id: 'scales', label: 'Шкалы' },
  { id: 'zones', label: 'Зоны' },
  { id: 'grades', label: 'Грейды и правила' },
  { id: 'rating', label: 'Параметры рейтинга' },
  { id: 'dictionaries', label: 'Справочники' },
  { id: 'versions', label: 'Версии и сравнение' },
]

function Head() {
  return (
    <div className={styles.head}>
      <span className="label">Риски</span>
      <h2 className={styles.title}>Методология</h2>
    </div>
  )
}

/**
 * «Риски → Методология» (FR-M-01…12): своя у каждого контура. Гость — просмотр версий и выгрузка,
 * черновики и правки — администратор и пользователь (ADR-22).
 */
export function MethodologyPage() {
  const { riskEnabled } = useContour()
  if (!riskEnabled)
    return (
      <div className={styles.page}>
        <Head />
        <Card>
          <p className={styles.text} role="status">
            Модуль рисков недоступен в этом контуре
          </p>
        </Card>
      </div>
    )
  return <Methodology />
}

/** Версия по умолчанию: черновик, иначе активная опубликованная, иначе последняя. */
const defaultVersion = (versions: RiskVersionBrief[]) =>
  versions.find((v) => v.status === 'draft') ??
  versions.find((v) => v.status === 'published') ??
  versions[0]

function Methodology() {
  const canEdit = useCanEdit()
  const queryClient = useQueryClient()
  const toast = useToast()
  const download = useDownload()
  const [chosen, setChosen] = useState<number | null>(null)
  const [tab, setTab] = useState('map')
  const [dialog, setDialog] = useState<'impact' | 'publish' | 'delete' | null>(null)

  const versions = useQuery({ queryKey: RK.versions, queryFn: fetchRiskVersions })
  const list = versions.data ?? []
  const brief = list.find((v) => v.id === chosen) ?? defaultVersion(list)
  const version = useQuery({
    queryKey: RK.version(brief?.id ?? 0),
    queryFn: () => fetchRiskVersion(brief?.id ?? 0),
    enabled: brief !== undefined,
  })
  const current = version.data
  const hasDraft = list.some((v) => v.status === 'draft')
  // Черновик правят администратор и пользователь; гость видит его только для чтения.
  const isDraft = current?.status === 'draft' && canEdit

  const select = (id: number | null) => {
    setChosen(id)
    setDialog(null)
  }

  const create = useMutation({
    mutationFn: createRiskDraft,
    onSuccess: async (draft) => {
      queryClient.setQueryData(RK.version(draft.id), draft)
      await queryClient.invalidateQueries({ queryKey: RK.versions })
      select(draft.id)
      toast.show(`Создан черновик ${draft.number}`)
    },
    onError: (error) => toast.show(errorText(error)),
  })
  const remove = useMutation({
    mutationFn: (draft: RiskVersion) => deleteRiskDraft(draft.id),
    onSuccess: async (_, draft) => {
      queryClient.removeQueries({ queryKey: RK.version(draft.id) })
      await queryClient.invalidateQueries({ queryKey: RK.versions })
      select(null)
      toast.show('Черновик удалён')
    },
  })

  return (
    <div className={styles.page}>
      <Head />
      <Card>
        {versions.error ? (
          <p role="alert" className={styles.error}>
            {errorText(versions.error)}
          </p>
        ) : null}
        <div className={styles.version}>
          <Select
            className={styles.versionSelect}
            label="Версия методологии"
            options={list.map((v) => ({ value: String(v.id), label: versionLabel(v) }))}
            value={brief ? String(brief.id) : ''}
            onChange={(event) => select(Number(event.target.value))}
            disabled={list.length === 0}
          />
          {brief ? (
            <Chip tone={STATUS_TONES[brief.status]}>{STATUS_LABELS[brief.status]}</Chip>
          ) : null}
        </div>
        {versions.isSuccess && list.length === 0 ? (
          <p className={styles.meta}>
            Методологии ещё нет: загрузите книгу v3 в разделе «Загрузки» — она создаст версию 1.0.
          </p>
        ) : null}
        {brief ? (
          <div className={styles.versionMeta}>
            <p className={styles.meta}>
              Номер {brief.number}
              {brief.published_at ? ` · опубликована ${dateRu(brief.published_at)}` : ''}
              {brief.author ? ` · ${brief.author}` : ''}
            </p>
            {brief.comment ? <p className={styles.text}>Комментарий: {brief.comment}</p> : null}
            {brief.protocol_ref ? (
              <p className={styles.text}>Протокол: {brief.protocol_ref}</p>
            ) : null}
          </div>
        ) : null}
        <div className={styles.toolbar}>
          {canEdit ? (
            <Button
              variant="secondary"
              disabled={hasDraft || list.length === 0 || create.isPending}
              title={hasDraft ? 'Черновик уже есть — откройте его' : undefined}
              onClick={() => create.mutate()}
            >
              {create.isPending ? 'Создаём…' : 'Создать черновик'}
            </Button>
          ) : null}
          {isDraft ? (
            <>
              <Button variant="secondary" onClick={() => setDialog('impact')}>
                Анализ влияния
              </Button>
              <Button variant="accent" onClick={() => setDialog('publish')}>
                Опубликовать
              </Button>
              <Button variant="text" onClick={() => setDialog('delete')}>
                Удалить черновик
              </Button>
            </>
          ) : null}
          <Button
            variant="text"
            disabled={!brief || download.pending}
            onClick={() => brief && download.run(() => downloadRiskVersion(brief))}
          >
            {download.pending ? 'Готовим файл…' : 'Выгрузить в Excel'}
          </Button>
        </div>
        {current && !isDraft ? (
          <p className={styles.hint}>
            {canEdit
              ? `${current.status === 'published' ? 'Активная версия' : 'Архивная версия'} — только просмотр. Чтобы изменить методологию, создайте черновик.`
              : 'Только просмотр: методологию меняют администратор и пользователь.'}
          </p>
        ) : null}
      </Card>

      <Tabs items={TABS} value={tab} onChange={setTab} label="Разделы методологии" />

      {version.error ? (
        <p role="alert" className={styles.error}>
          {errorText(version.error)}
        </p>
      ) : null}

      {tab === 'dictionaries' ? <DictionariesTab /> : null}
      {tab === 'versions' ? <VersionsTab versions={list} onOpen={select} /> : null}
      {current && !['dictionaries', 'versions'].includes(tab) ? (
        <VersionView key={current.id} tab={tab} version={current} editable={isDraft} />
      ) : null}

      {current && isDraft && dialog === 'impact' ? (
        <ImpactModal version={current} onClose={() => setDialog(null)} />
      ) : null}
      {current && isDraft && dialog === 'publish' ? (
        <PublishModal
          version={current}
          onClose={() => setDialog(null)}
          onPublished={(published) => select(published.id)}
        />
      ) : null}
      <Modal
        open={Boolean(current && isDraft && dialog === 'delete')}
        title="Удалить черновик?"
        onClose={() => setDialog(null)}
        actions={
          <>
            <Button variant="text" onClick={() => setDialog(null)}>
              Отмена
            </Button>
            <Button disabled={remove.isPending} onClick={() => current && remove.mutate(current)}>
              {remove.isPending ? 'Удаляем…' : 'Удалить'}
            </Button>
          </>
        }
      >
        <p className={styles.text}>
          Черновик {current?.number} и все его правки будут удалены. Опубликованная версия не
          изменится.
        </p>
        {remove.error ? (
          <p role="alert" className={styles.error}>
            {errorText(remove.error)}
          </p>
        ) : null}
      </Modal>
    </div>
  )
}

function VersionView({
  tab,
  version,
  editable,
}: {
  tab: string
  version: RiskVersion
  editable: boolean
}) {
  const props = { version, editable }
  if (tab === 'map') return <ZoneMapTab {...props} />
  if (tab === 'scales') return <ScalesTab {...props} />
  if (tab === 'zones') return <ZonesTab {...props} />
  if (tab === 'grades') return <GradesTab {...props} />
  return <RatingTab {...props} />
}
