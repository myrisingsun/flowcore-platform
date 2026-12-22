import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useRef, useState } from 'react'
import {
  deleteDiagram,
  downloadDiagram,
  fetchDiagram,
  fetchDiagramFile,
  openDiagramPdf,
  uploadDiagram,
  type ProcessDiagram as DiagramInfo,
} from '../../../api/processDiagram'
import { errorText, QK } from '../../../api/reference'
import { Button, Modal } from '../../../components'
import { TemplateButtons } from '../../imports/TemplateButtons'
import { sizeRu } from '../../risk/actions/model'
import { decodeXml } from './decodeXml'
import styles from './Diagram.module.css'

const BpmnViewer = lazy(() => import('./BpmnViewer'))

const HINT = 'Файл BPMN из Business Studio, Stormbpmn или другого редактора, либо PDF; до 10 МБ'

/**
 * Файл BPMN текущей загрузки: в ключе — тип и время загрузки, поэтому замена или удаление
 * схемы не перечитывают файл прежней загрузки (новая загрузка — новый запрос).
 */
function BpmnView({ number, info }: { number: string; info: DiagramInfo }) {
  const [failed, setFailed] = useState(false)
  const { data, error, isLoading } = useQuery({
    queryKey: [...QK.processDiagram(number), 'file', info.kind, info.uploaded_at],
    queryFn: async () => decodeXml(await fetchDiagramFile(number)),
    staleTime: Infinity,
    gcTime: 0,
  })
  if (isLoading) return <p className={styles.meta}>Загрузка схемы…</p>
  if (error) return <p className={styles.error}>{errorText(error)}</p>
  if (failed || data === undefined) return <p className={styles.error}>Схему не удалось показать</p>
  return (
    <Suspense fallback={<p className={styles.meta}>Загрузка схемы…</p>}>
      <BpmnViewer xml={data} onError={() => setFailed(true)} />
    </Suspense>
  )
}

function metaLine(info: DiagramInfo): string {
  const parts = [info.filename, sizeRu(info.size)]
  if (info.uploaded_by) parts.push(`загрузил ${info.uploaded_by}`)
  parts.push(new Date(info.uploaded_at).toLocaleDateString('ru-RU'))
  return parts.join(' · ')
}

/**
 * Вкладка «Схема» карточки процесса (спринт 53): BPMN-схема в просмотрщике или PDF в новой
 * вкладке браузера. Загрузка, замена и удаление — только в режиме правки карточки (ADR-40);
 * действия сохраняются сразу и черновик основных полей не трогают. Ничего о файле не
 * пишется в адрес, консоль и хранилища браузера.
 */
export function ProcessDiagram({ number, editable }: { number: string; editable: boolean }) {
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const key = QK.processDiagram(number)
  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => fetchDiagram(number),
  })

  const upload = useMutation({
    mutationFn: (file: File) => uploadDiagram(number, file, setProgress),
    onSettled: () => setProgress(null),
    // только сведения (exact): файл перечитывается по новому ключу BpmnView
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key, exact: true }),
  })
  const remove = useMutation({
    mutationFn: () => deleteDiagram(number),
    onSuccess: async () => {
      setConfirming(false)
      await queryClient.invalidateQueries({ queryKey: key, exact: true })
    },
  })
  const busy = upload.isPending || remove.isPending

  const run = (action: () => Promise<void>) => {
    setActionError(null)
    action().catch((e: unknown) => setActionError(errorText(e)))
  }

  if (isLoading) return <p className={styles.meta}>Загрузка схемы…</p>
  if (error) return <p className={styles.error}>{errorText(error)}</p>

  const pick = (label: string, variant: 'primary' | 'secondary') =>
    editable ? (
      <Button variant={variant} disabled={busy} onClick={() => inputRef.current?.click()}>
        {label}
      </Button>
    ) : null

  return (
    <section className={styles.tab} aria-label="Схема процесса">
      {data ? (
        <>
          <p className={styles.meta}>{metaLine(data)}</p>
          <div className={styles.actions}>
            {data.kind === 'pdf' ? (
              <Button
                variant="secondary"
                onClick={() => run(() => openDiagramPdf(number, data.filename))}
              >
                Открыть PDF
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => run(() => downloadDiagram(number, data.filename))}
            >
              Скачать
            </Button>
            {pick('Заменить схему', 'secondary')}
            {editable ? (
              <Button
                variant="text"
                disabled={busy}
                onClick={() => {
                  remove.reset()
                  setConfirming(true)
                }}
              >
                Удалить схему
              </Button>
            ) : null}
          </div>
          {data.kind === 'bpmn' ? (
            <BpmnView key={`${data.kind}${data.uploaded_at}`} number={number} info={data} />
          ) : null}
        </>
      ) : (
        <>
          <p className={styles.meta}>Схема процесса не загружена</p>
          {editable ? (
            <>
              <div className={styles.actions}>{pick('Загрузить схему', 'primary')}</div>
              <p className={styles.hint}>{HINT}</p>
            </>
          ) : null}
        </>
      )}
      {!data || editable ? <TemplateButtons example="diagram" note={false} /> : null}
      {editable ? (
        <input
          ref={inputRef}
          type="file"
          hidden
          accept=".bpmn,.pdf"
          aria-label="Файл схемы процесса"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) {
              setActionError(null)
              upload.reset()
              upload.mutate(file)
            }
            event.target.value = ''
          }}
        />
      ) : null}
      {progress !== null ? (
        <div
          className={styles.progress}
          role="progressbar"
          aria-label="Загрузка файла"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div className={styles.progressBar} style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}
      {upload.error || actionError ? (
        <p role="alert" className={styles.error}>
          {upload.error ? errorText(upload.error) : actionError}
        </p>
      ) : null}
      <Modal
        open={confirming}
        title="Удалить схему процесса?"
        onClose={() => setConfirming(false)}
        actions={
          <>
            <Button variant="text" onClick={() => setConfirming(false)}>
              Отмена
            </Button>
            <Button disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? 'Удаляем…' : 'Удалить'}
            </Button>
          </>
        }
      >
        <p>Файл схемы будет удалён из карточки процесса.</p>
        {remove.error ? (
          <p role="alert" className={styles.error}>
            {errorText(remove.error)}
          </p>
        ) : null}
      </Modal>
    </section>
  )
}
