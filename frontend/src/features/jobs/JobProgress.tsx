import type { Job } from '../../api/jobs'
import { progressText } from './model'
import styles from './Jobs.module.css'

/**
 * Прогресс задания: полоса и «N из M» (сформировано ДИ из числа должностей). DOCX
 * продвигается по одной ДИ, PDF — пачками после конвертации.
 */
export function JobProgress({ job }: { job: Pick<Job, 'done' | 'total' | 'scope_label'> }) {
  const max = Math.max(job.total, 0)
  const now = Math.min(Math.max(job.done, 0), max)
  const percent = max > 0 ? Math.round((now / max) * 100) : 0
  return (
    <span className={styles.progress}>
      <span
        className={styles.track}
        role="progressbar"
        aria-label={`Сформировано ДИ: ${job.scope_label}`}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={now}
        aria-valuetext={`${progressText(job)} ДИ`}
      >
        <span className={styles.bar} style={{ width: `${percent}%` }} />
      </span>
      <span className={styles.progressText} aria-hidden="true">
        {progressText(job)}
      </span>
    </span>
  )
}
