import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  downloadDocument,
  downloadDocumentsZip,
  DQK,
  fetchDocumentsCatalog,
  fetchOrderPreview,
  type DocumentCatalogItem,
  type OrderPreview,
  type OrderPreviewRow,
} from '../../api/documents'
import { requestErrorText } from '../../api/requests'
import { Button, Chip, Modal } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { useDownload } from '../useDownload'
import type { Column } from '../../components/Table'
import { fmtDate, fmtFte, fmtUnits } from './format'
import styles from './Documents.module.css'

const percent = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
/** Доля на объект: если сервер отдал долю ≤ 1 — показываем в процентах. */
const fmtShare = (value: number | string) => {
  const n = Number(value)
  return `${percent.format(n <= 1 ? n * 100 : n)} %`
}

const columns: Column<OrderPreviewRow>[] = [
  { key: 'bu', header: 'Бизнес-юнит', render: (r) => r.business_unit },
  { key: 'sub', header: 'Подразделение', render: (r) => r.subdivision ?? '—' },
  { key: 'units', header: 'Шт. ед.', numeric: true, render: (r) => fmtUnits(Number(r.units)) },
  { key: 'share', header: 'Доля на объект', numeric: true, render: (r) => fmtShare(r.share) },
  { key: 'fte', header: 'FTE', numeric: true, render: (r) => fmtFte(Number(r.fte)) },
]

function OrderPreviewView({ data }: { data: OrderPreview }) {
  return (
    <div className={styles.preview}>
      <p className={styles.previewHead}>
        <strong>Приложение 1 к приказу № {data.number}</strong> от {fmtDate(data.date)}
        <br />
        <span className={styles.muted}>Объект: {data.object_name}</span>
      </p>
      <div className={styles.scroll}>
        <ResponsiveTable<OrderPreviewRow>
          card={{ summary: 'all' }}
          label="Строки Приложения 1"
          columns={columns}
          rows={data.rows}
          rowKey={(r) => `${r.business_unit}|${r.subdivision ?? ''}`}
          emptyText="В приложении нет строк."
        />
      </div>
      <p className={styles.totals}>
        Итого: {fmtUnits(Number(data.totals.units))} шт. ед. · {fmtFte(Number(data.totals.fte))} FTE
      </p>
    </div>
  )
}

export function DocumentsModal({
  versionId,
  open,
  onClose,
}: {
  versionId: number
  open: boolean
  onClose: () => void
}) {
  const catalogQuery = useQuery({
    queryKey: DQK.catalog(versionId),
    queryFn: () => fetchDocumentsCatalog(versionId),
    enabled: open,
  })
  const previewQuery = useQuery({
    queryKey: DQK.preview(versionId),
    queryFn: () => fetchOrderPreview(versionId),
    enabled: open,
  })
  const download = useDownload()
  // Снятые галочки: по умолчанию не снято ничего — отмечены все документы каталога.
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set())

  const catalog: DocumentCatalogItem[] = catalogQuery.data ?? []
  const selected = catalog.filter((doc) => !unchecked.has(doc.key)).map((doc) => doc.key)
  const toggle = (key: string) =>
    setUnchecked((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const canDownload = selected.length > 0

  return (
    <Modal
      open={open}
      wide
      title="Выгрузка документов"
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Закрыть
          </Button>
          <Button
            variant="primary"
            disabled={!canDownload || download.pending}
            onClick={() => void download.run(() => downloadDocumentsZip(versionId, selected))}
          >
            Скачать пакет (.zip)
          </Button>
        </>
      }
    >
      <div className={styles.layout}>
        <section aria-label="Предпросмотр Приложения 1">
          <span className="label">Предпросмотр Приложения 1</span>
          {previewQuery.error ? (
            <p role="alert" className={styles.error}>
              {requestErrorText(previewQuery.error)}
            </p>
          ) : previewQuery.data ? (
            <OrderPreviewView data={previewQuery.data} />
          ) : (
            <p className={styles.muted}>Загружаем предпросмотр…</p>
          )}
        </section>
        <section aria-label="Состав пакета">
          <span className="label">Состав пакета</span>
          {catalogQuery.error ? (
            <p role="alert" className={styles.error}>
              {requestErrorText(catalogQuery.error)}
            </p>
          ) : !catalogQuery.data ? (
            <p className={styles.muted}>Загружаем список документов…</p>
          ) : (
            <ul className={styles.list}>
              {catalog.map((doc) => (
                <li key={doc.key} className={styles.item}>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={!unchecked.has(doc.key)}
                      onChange={() => toggle(doc.key)}
                    />
                    {doc.title}
                  </label>
                  <Chip>{doc.kind.toUpperCase()}</Chip>
                  <button
                    type="button"
                    className={styles.single}
                    disabled={download.pending}
                    aria-label={`Скачать ${doc.title}`}
                    onClick={() =>
                      void download.run(() => downloadDocument(versionId, doc.key, doc.filename))
                    }
                  >
                    {doc.filename}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {catalogQuery.data && !canDownload ? (
            <p className={styles.hint}>Выберите хотя бы один документ, чтобы скачать пакет.</p>
          ) : null}
        </section>
      </div>
    </Modal>
  )
}
