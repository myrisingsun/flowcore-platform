import { Card } from '../components'
import styles from './PlaceholderPage.module.css'

export interface PlaceholderPageProps {
  eyebrow: string
  title: string
  description: string
  sprint: string
}

/** Заглушка раздела: экран появится в указанном спринте. */
export function PlaceholderPage({ eyebrow, title, description, sprint }: PlaceholderPageProps) {
  return (
    <>
      <div className={styles.head}>
        <span className="label">{eyebrow}</span>
        <h2 className={styles.title}>{title}</h2>
      </div>
      <Card className={styles.card}>
        <span className={styles.mark}>00</span>
        <p className={styles.lead}>Раздел в разработке</p>
        <p className={styles.text}>{description}</p>
        <p className={styles.sprint}>{sprint}</p>
      </Card>
    </>
  )
}
