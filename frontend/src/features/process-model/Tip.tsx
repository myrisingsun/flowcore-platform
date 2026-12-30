import styles from './StageGrid.module.css'

/**
 * Подсказка мыши поверх кнопки. Не `title` самой кнопки: у неё есть полное доступное имя, и экранный
 * диктор прочитал бы то же самое второй раз — как описание.
 */
export const Tip = ({ text }: { text: string }) => (
  <span className={styles.tip} data-tip="" aria-hidden="true" title={text} />
)
