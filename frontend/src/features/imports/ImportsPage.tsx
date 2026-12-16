import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import {
  downloadOrgTemplate,
  errorText,
  fetchOrgImports,
  fetchOrgReport,
  QK,
  uploadFile,
  type FmImport,
  type OrgImport,
  type Report,
} from '../../api/reference'
import {
  downloadProcessesXlsx,
  fetchProcessImports,
  invalidateProcessData,
  PK,
  uploadProcesses,
  type ProcessImportResult,
  type ProcessReport,
} from '../../api/processes'
import { fetchRiskImports, RK, uploadRiskMatrix, type RiskImport } from '../../api/risk'
import { Button, Card } from '../../components'
import { ResponsiveTable } from '../../components/ResponsiveTable'
import { RISK_IMPORT_HASH } from '../../components/Sidebar'
import { plural } from '../home/format'
import { fmtDate } from '../requests/format'
import { useContour } from '../contour/useContour'
import { useCanEdit } from '../useCanEdit'
import { useDownload } from '../useDownload'
import { DropZone } from './DropZone'
import { ProcessImportReport } from './ProcessImportReport'
import { ReconciliationReport } from './ReconciliationReport'
import { RiskImportReport } from './RiskImportReport'
import styles from './Imports.module.css'

const RISK_ZONE_ID = RISK_IMPORT_HASH.slice(1)

/**
 * 409 при применении: состав удаляемых процессов, связей и привязок контрольных точек изменился
 * после предпросмотра.
 */
const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

export function ImportsPage() {
  const canEdit = useCanEdit()
  const download = useDownload()
  const navigate = useNavigate()
  const { path, riskEnabled } = useContour()
  const { hash } = useLocation()
  const queryClient = useQueryClient()
  const [orgProgress, setOrgProgress] = useState<number | null>(null)
  const [fmProgress, setFmProgress] = useState<number | null>(null)
  const [report, setReport] = useState<{ title: string; data: Report } | null>(null)
  const [fmResult, setFmResult] = useState<FmImport | null>(null)
  const [bpProgress, setBpProgress] = useState<number | null>(null)
  const [bpReport, setBpReport] = useState<{ title: string; data: ProcessReport } | null>(null)
  // предпросмотр загрузки карты (dry_run): файл применяется только после «Применить»
  const [bpPreview, setBpPreview] = useState<{ file: File; result: ProcessImportResult } | null>(
    null,
  )
  const [removalConfirmed, setRemovalConfirmed] = useState(false)
  // карта изменилась после предпросмотра (409): предпросмотр повторён, подтверждение — заново
  const [bpStale, setBpStale] = useState(false)
  const mapDownload = useDownload()
  const [riskProgress, setRiskProgress] = useState<number | null>(null)
  const [riskReport, setRiskReport] = useState<RiskImport | null>(null)

  const history = useQuery({ queryKey: QK.orgImports, queryFn: fetchOrgImports })
  const bpHistory = useQuery({ queryKey: PK.imports, queryFn: fetchProcessImports })
  const riskHistory = useQuery({
    queryKey: RK.imports,
    queryFn: fetchRiskImports,
    enabled: riskEnabled,
  })

  // Переход из меню «Администрирование → Матрица рисков v3»: прокрутка к зоне (роутер якоря не обрабатывает).
  useEffect(() => {
    if (hash === RISK_IMPORT_HASH) document.getElementById(RISK_ZONE_ID)?.scrollIntoView()
  }, [hash])

  const orgUpload = useMutation({
    mutationFn: (file: File) => uploadFile<OrgImport>('org', file, setOrgProgress),
    onSuccess: (result) => {
      setReport({ title: `Отчёт сверки: ${result.file_name}`, data: result.report })
      void queryClient.invalidateQueries({ queryKey: QK.orgImports })
      void queryClient.invalidateQueries({ queryKey: QK.tree })
      void queryClient.invalidateQueries({ queryKey: QK.positions })
    },
    onSettled: () => setOrgProgress(null),
  })

  const fmUpload = useMutation({
    mutationFn: (file: File) => uploadFile<FmImport>('fm', file, setFmProgress),
    onSuccess: (result) => {
      setFmResult(result)
      void queryClient.invalidateQueries({ queryKey: QK.positions })
    },
    onSettled: () => setFmProgress(null),
  })

  const bpPreviewUpload = useMutation({
    mutationFn: (file: File) => uploadProcesses(file, setBpProgress, true),
    onSuccess: (result, file) => {
      setBpReport(null)
      setRemovalConfirmed(false)
      setBpPreview({ file, result })
    },
    onSettled: () => setBpProgress(null),
  })

  // с удалениями — отпечаток удаляемых процессов и связей из предпросмотра (сервер сверяет его
  // под блокировкой)
  const bpUpload = useMutation({
    mutationFn: ({ file, confirmRemoved }: { file: File; confirmRemoved: string | null }) =>
      uploadProcesses(file, setBpProgress, false, confirmRemoved),
    onSuccess: async (result) => {
      setBpPreview(null)
      setBpStale(false)
      setBpReport({ title: `Отчёт сверки процессов: ${result.file_name}`, data: result.report })
      await invalidateProcessData(queryClient)
    },
    onError: (error, { file }) => {
      if (!isConflict(error)) return
      setBpStale(true)
      setRemovalConfirmed(false)
      bpPreviewUpload.mutate(file)
    },
    // при 409 сразу идёт повторный предпросмотр — индикатор не сбрасывается
    onSettled: (_, error) => setBpProgress(isConflict(error) ? 0 : null),
  })
  const bpRemoved = bpPreview?.result.report.removed.length ?? 0
  const bpFlowsRemoved = bpPreview?.result.report.flows.removed ?? 0
  const bpOutputsRemoved = bpPreview?.result.report.flows.removed_outputs.length ?? 0
  const bpPointsRemoved = bpPreview?.result.report.control_points?.removed ?? 0
  // подтверждение — всегда, когда сервер дал отпечаток: удаляются процессы, связи, привязки
  // контрольных точек — в любом сочетании
  const bpFingerprint = bpPreview?.result.removed_fingerprint ?? null

  const riskUpload = useMutation({
    mutationFn: (file: File) => uploadRiskMatrix(file, setRiskProgress),
    onSuccess: (result) => {
      setRiskReport(result)
      void queryClient.invalidateQueries({ queryKey: RK.imports })
    },
    onSettled: () => setRiskProgress(null),
  })

  const openReport = useMutation({
    mutationFn: async (item: { id: number; file_name: string }) => ({
      title: `Отчёт сверки: ${item.file_name}`,
      data: await fetchOrgReport(item.id),
    }),
    onSuccess: setReport,
  })

  const assign = (key: string) => navigate(path(`/structure?position=${encodeURIComponent(key)}`))

  return (
    <>
      <div className={styles.head}>
        <span className="label">Справочники</span>
        <h2 className={styles.title}>Загрузки</h2>
      </div>

      {canEdit ? null : (
        <p className={styles.note}>Загружать файлы могут администратор и пользователь.</p>
      )}

      <div className={styles.zones}>
        <div className={styles.zoneStack}>
          <DropZone
            hint="Шаг 1"
            title="Оргструктура"
            progress={orgProgress}
            disabled={!canEdit}
            error={orgUpload.error ? errorText(orgUpload.error) : null}
            onFile={(file) => {
              setOrgProgress(0)
              orgUpload.mutate(file)
            }}
          />
          {canEdit ? (
            <Button
              variant="secondary"
              disabled={download.pending}
              onClick={() => download.run(downloadOrgTemplate)}
            >
              {download.pending ? 'Готовим файл…' : 'Скачать шаблон'}
            </Button>
          ) : null}
        </div>
        <DropZone
          hint="Шаг 2"
          title="Функциональная матрица"
          progress={fmProgress}
          disabled={!canEdit}
          error={fmUpload.error ? errorText(fmUpload.error) : null}
          onFile={(file) => {
            setFmProgress(0)
            fmUpload.mutate(file)
          }}
        />
        {canEdit ? (
          <div className={styles.zoneStack}>
            <DropZone
              hint="Процессы"
              title="Карта бизнес-процессов"
              text="Лист «Бизнес-процессы» (.xlsx) — формат файла «Скачать текущую карту». Карта станет как в файле; лист «Входы и выходы», если он есть, заменит связи процессов. Сначала — предпросмотр изменений."
              progress={bpProgress}
              error={
                bpPreviewUpload.error
                  ? errorText(bpPreviewUpload.error)
                  : bpUpload.error && !isConflict(bpUpload.error)
                    ? errorText(bpUpload.error)
                    : null
              }
              onFile={(file) => {
                setBpProgress(0)
                setBpPreview(null)
                setBpStale(false)
                bpUpload.reset()
                bpPreviewUpload.mutate(file)
              }}
            />
            <Button
              variant="secondary"
              disabled={mapDownload.pending}
              onClick={() => mapDownload.run(downloadProcessesXlsx)}
            >
              {mapDownload.pending ? 'Готовим файл…' : 'Скачать текущую карту'}
            </Button>
          </div>
        ) : null}
        {riskEnabled ? (
          <DropZone
            id={RISK_ZONE_ID}
            hint="Риски"
            title="Матрица рисков v3"
            text="Книга «Матрица управления рисками» v3 (.xlsx, до 10 МБ). Повторная загрузка той же книги даёт дифф без дублей."
            progress={riskProgress}
            disabled={!canEdit}
            error={riskUpload.error ? errorText(riskUpload.error) : null}
            onFile={(file) => {
              setRiskProgress(0)
              riskUpload.mutate(file)
            }}
          />
        ) : null}
      </div>

      {fmResult ? (
        <Card>
          <div className={styles.result} role="status">
            <h3 className={styles.cardTitle}>Функциональная матрица загружена</h3>
            <p className={styles.meta}>
              Файл {fmResult.file_name}: строк {fmResult.rows_count}, привязано к должностям{' '}
              {fmResult.matched}, без привязки {fmResult.unmatched}.
            </p>
          </div>
        </Card>
      ) : null}

      {report ? (
        <>
          <h3 className={styles.cardTitle}>{report.title}</h3>
          <ReconciliationReport report={report.data} canEdit={canEdit} onAssign={assign} />
        </>
      ) : null}

      {bpPreview ? (
        <section className={styles.report} aria-label="Предпросмотр загрузки карты процессов">
          <h3 className={styles.cardTitle}>Предпросмотр: {bpPreview.result.file_name}</h3>
          <p className={styles.meta} role="status">
            Изменения ещё не применены. Проверьте отчёт и нажмите «Применить» — карта процессов
            станет как в файле.
          </p>
          {bpStale ? (
            <p className={styles.error} role="alert">
              Карта изменилась после предпросмотра — проверьте изменения и подтвердите снова
            </p>
          ) : null}
          <ProcessImportReport report={bpPreview.result.report} />
          <Card>
            <div className={styles.result}>
              {bpFingerprint !== null ? (
                <>
                  {bpRemoved > 0 ? (
                    <p>
                      Будут удалены {bpRemoved}{' '}
                      {plural(bpRemoved, ['процесс', 'процесса', 'процессов'])} — их нет в файле.
                      Оценки, правки и документы останутся по номерам.
                    </p>
                  ) : null}
                  {bpFlowsRemoved > 0 ? (
                    <p>
                      Будут удалены связи процессов: {bpFlowsRemoved} — их нет в листе «Входы и
                      выходы».
                    </p>
                  ) : null}
                  {bpOutputsRemoved > 0 ? (
                    <p>
                      Будут удалены выходы: {bpOutputsRemoved} — их нет в листе «Входы и выходы».
                    </p>
                  ) : null}
                  {bpPointsRemoved > 0 ? (
                    <p>
                      Будут удалены привязки контрольных точек: {bpPointsRemoved} — их нет в листе
                      «Контрольные точки». Точки останутся в справочнике.
                    </p>
                  ) : null}
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={removalConfirmed}
                      onChange={(event) => setRemovalConfirmed(event.target.checked)}
                    />
                    Подтверждаю удаление
                  </label>
                </>
              ) : null}
              <div className={styles.actions}>
                <Button
                  variant="text"
                  disabled={bpUpload.isPending || bpPreviewUpload.isPending}
                  onClick={() => {
                    setBpPreview(null)
                    setBpStale(false)
                  }}
                >
                  Отмена
                </Button>
                <Button
                  disabled={
                    (bpFingerprint !== null && !removalConfirmed) ||
                    bpUpload.isPending ||
                    bpPreviewUpload.isPending
                  }
                  onClick={() => {
                    setBpProgress(0)
                    bpUpload.mutate({
                      file: bpPreview.file,
                      confirmRemoved: bpFingerprint,
                    })
                  }}
                >
                  {bpUpload.isPending ? 'Применяем…' : 'Применить'}
                </Button>
              </div>
            </div>
          </Card>
        </section>
      ) : null}

      {bpReport ? (
        <>
          <h3 className={styles.cardTitle}>{bpReport.title}</h3>
          <ProcessImportReport report={bpReport.data} />
        </>
      ) : null}

      {riskReport ? (
        <>
          <h3 className={styles.cardTitle}>Отчёт импорта матрицы: {riskReport.file_name}</h3>
          <RiskImportReport report={riskReport.report} />
        </>
      ) : null}

      <Card>
        <div className={styles.history}>
          <h3 className={styles.cardTitle}>История загрузок оргструктуры</h3>
          {openReport.error ? (
            <p role="alert" className={styles.error}>
              {errorText(openReport.error)}
            </p>
          ) : null}
          <ResponsiveTable
            id="imports.org"
            rowKey={(row) => String(row.id)}
            rows={history.data ?? []}
            emptyText={history.isLoading ? 'Загрузка…' : 'Загрузок пока не было'}
            columns={[
              { key: 'file', header: 'Файл', required: true, render: (row) => row.file_name },
              { key: 'date', header: 'Дата структуры', render: (row) => row.structure_date ?? '—' },
              { key: 'rows', header: 'Строк', numeric: true, render: (row) => row.rows_count },
              {
                key: 'open',
                header: '',
                render: (row) => (
                  <Button variant="text" onClick={() => openReport.mutate(row)}>
                    Показать отчёт
                  </Button>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Card>
        <div className={styles.history}>
          <h3 className={styles.cardTitle}>История загрузок карты процессов</h3>
          <ResponsiveTable
            id="imports.processes"
            rowKey={(row) => String(row.id)}
            rows={bpHistory.data ?? []}
            emptyText={bpHistory.isLoading ? 'Загрузка…' : 'Загрузок пока не было'}
            columns={[
              { key: 'file', header: 'Файл', required: true, render: (row) => row.file_name },
              { key: 'date', header: 'Загружен', render: (row) => fmtDate(row.created_at) },
              { key: 'rows', header: 'Строк', numeric: true, render: (row) => row.rows_count },
              {
                key: 'open',
                header: '',
                render: (row) => (
                  <Button
                    variant="text"
                    onClick={() =>
                      setBpReport({
                        title: `Отчёт сверки процессов: ${row.file_name}`,
                        data: row.report,
                      })
                    }
                  >
                    Показать отчёт
                  </Button>
                ),
              },
            ]}
          />
        </div>
      </Card>

      {riskEnabled ? (
        <Card>
          <div className={styles.history}>
            <h3 className={styles.cardTitle}>История загрузок матрицы рисков</h3>
            {riskHistory.error ? (
              <p role="alert" className={styles.error}>
                {errorText(riskHistory.error)}
              </p>
            ) : null}
            <ResponsiveTable
              id="imports.risk"
              rowKey={(row) => String(row.id)}
              rows={riskHistory.data ?? []}
              emptyText={riskHistory.isLoading ? 'Загрузка…' : 'Загрузок пока не было'}
              columns={[
                { key: 'file', header: 'Файл', required: true, render: (row) => row.file_name },
                { key: 'date', header: 'Загружен', render: (row) => fmtDate(row.created_at) },
                {
                  key: 'risks',
                  header: 'Рисков',
                  numeric: true,
                  render: (row) => row.report.summary.risks,
                },
                {
                  key: 'open',
                  header: '',
                  render: (row) => (
                    <Button variant="text" onClick={() => setRiskReport(row)}>
                      Показать отчёт
                    </Button>
                  ),
                },
              ]}
            />
          </div>
        </Card>
      ) : null}
    </>
  )
}
