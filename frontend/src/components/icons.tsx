import type { ReactNode } from 'react'

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const IconRequests = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="13" height="13" rx="2" />
    <line x1="5.5" y1="7" x2="12.5" y2="7" />
    <line x1="5.5" y1="11" x2="10.5" y2="11" />
  </Icon>
)
export const IconNew = () => (
  <Icon>
    <circle cx="9" cy="9" r="6.5" />
    <line x1="9" y1="6" x2="9" y2="12" />
    <line x1="6" y1="9" x2="12" y2="9" />
  </Icon>
)
/** Задания очереди — песочные часы в стиле набора. */
export const IconJobs = () => (
  <Icon>
    <line x1="4.5" y1="2.5" x2="13.5" y2="2.5" />
    <line x1="4.5" y1="15.5" x2="13.5" y2="15.5" />
    <path d="M6 2.5v2.2a3 3 0 0 0 1.2 2.4L9 8.5l1.8-1.4A3 3 0 0 0 12 4.7V2.5" />
    <path d="M6 15.5v-2.2a3 3 0 0 1 1.2-2.4L9 9.5l1.8 1.4a3 3 0 0 1 1.2 2.4v2.2" />
  </Icon>
)
/** Юридические должности — портфель в стиле набора. */
export const IconLegalPositions = () => (
  <Icon>
    <rect x="2.5" y="5.5" width="13" height="9.5" rx="2" />
    <path d="M6.5 5.5V4a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 11.5 4v1.5" />
    <line x1="2.5" y1="9.5" x2="15.5" y2="9.5" />
  </Icon>
)
export const IconStructure = () => (
  <Icon>
    <rect x="6.5" y="2" width="5" height="4" rx="1" />
    <rect x="2" y="12" width="5" height="4" rx="1" />
    <rect x="11" y="12" width="5" height="4" rx="1" />
    <line x1="9" y1="6" x2="9" y2="9" />
    <line x1="4.5" y1="9" x2="13.5" y2="9" />
    <line x1="4.5" y1="9" x2="4.5" y2="12" />
    <line x1="13.5" y1="9" x2="13.5" y2="12" />
  </Icon>
)
/** Органиграмма — в макете иконки нет; минимальная на базе стиля набора. */
export const IconOrgchart = () => (
  <Icon>
    <rect x="7" y="2" width="4" height="3.5" rx="1" />
    <rect x="2" y="12.5" width="4" height="3.5" rx="1" />
    <rect x="7" y="12.5" width="4" height="3.5" rx="1" />
    <rect x="12" y="12.5" width="4" height="3.5" rx="1" />
    <line x1="9" y1="5.5" x2="9" y2="12.5" />
    <line x1="4" y1="9" x2="14" y2="9" />
    <line x1="4" y1="9" x2="4" y2="12.5" />
    <line x1="14" y1="9" x2="14" y2="12.5" />
  </Icon>
)
export const IconDrivers = () => (
  <Icon>
    <line x1="2" y1="5" x2="16" y2="5" />
    <line x1="2" y1="13" x2="16" y2="13" />
    <circle cx="6" cy="5" r="2" fill="var(--graphite-700)" />
    <circle cx="12" cy="13" r="2" fill="var(--graphite-700)" />
  </Icon>
)
export const IconUploads = () => (
  <Icon>
    <line x1="9" y1="12" x2="9" y2="3" />
    <polyline points="5.5,6.5 9,3 12.5,6.5" />
    <polyline points="2.5,11 2.5,15.5 15.5,15.5 15.5,11" />
  </Icon>
)
/** Выгрузка и обратная загрузка: стрелки вверх и вниз в стиле набора. */
export const IconExchange = () => (
  <Icon>
    <line x1="6" y1="15" x2="6" y2="3" />
    <polyline points="3,6 6,3 9,6" />
    <line x1="12" y1="3" x2="12" y2="15" />
    <polyline points="9,12 12,15 15,12" />
  </Icon>
)
export const IconLog = () => (
  <Icon>
    <circle cx="9" cy="9" r="6.5" />
    <polyline points="9,5.5 9,9 11.5,10.5" />
  </Icon>
)
export const IconCompare = () => (
  <Icon>
    <rect x="2" y="3" width="5.5" height="12" rx="1.5" />
    <rect x="10.5" y="3" width="5.5" height="12" rx="1.5" />
  </Icon>
)
/** Зрелость процессов — в макете иконки нет; паутинка в стиле набора. */
export const IconMaturity = () => (
  <Icon>
    <polygon points="9,2 15.5,6.75 13,14.5 5,14.5 2.5,6.75" />
    <polygon points="9,6 11.5,8.5 10.5,11.5 7,11 6.5,8" />
  </Icon>
)
/** Карта процессов — в макете иконки нет; три полосы с колонками в стиле набора. */
export const IconProcesses = () => (
  <Icon>
    <rect x="2" y="2.5" width="14" height="3.5" rx="1" />
    <rect x="2" y="7.25" width="14" height="3.5" rx="1" />
    <rect x="2" y="12" width="14" height="3.5" rx="1" />
    <line x1="7" y1="7.25" x2="7" y2="10.75" />
    <line x1="11" y1="7.25" x2="11" y2="10.75" />
  </Icon>
)
/** Процессная модель — в макете иконки нет; узел и стрелка с ветвлением в стиле набора. */
export const IconProcessModel = () => (
  <Icon>
    <rect x="2" y="6.75" width="4.5" height="4.5" rx="1" />
    <rect x="11.5" y="2.5" width="4.5" height="4.5" rx="1" />
    <rect x="11.5" y="11" width="4.5" height="4.5" rx="1" />
    <polyline points="6.5,9 9,9 9,4.75 11.5,4.75" />
    <polyline points="9,9 9,13.25 11.5,13.25" />
  </Icon>
)
/** Матрица RACI — в макете иконки нет; таблица с шапкой и отметками ролей в стиле набора. */
export const IconRaci = () => (
  <Icon>
    <rect x="2" y="2.5" width="14" height="13" rx="1.5" />
    <line x1="2" y1="6.5" x2="16" y2="6.5" />
    <line x1="6.5" y1="2.5" x2="6.5" y2="15.5" />
    <line x1="8.75" y1="9.25" x2="10.75" y2="9.25" />
    <line x1="11.75" y1="12.5" x2="13.75" y2="12.5" />
  </Icon>
)
/** ИТ-системы — в макете иконки нет; монитор на подставке в стиле набора. */
export const IconItSystems = () => (
  <Icon>
    <rect x="2" y="3" width="14" height="9.5" rx="1.5" />
    <line x1="9" y1="12.5" x2="9" y2="15" />
    <line x1="6" y1="15.5" x2="12" y2="15.5" />
  </Icon>
)
/** ИТ-зрелость — паутинка с «платой» в центре. */
export const IconItMaturity = () => (
  <Icon>
    <polygon points="9,2 15.5,6.75 13,14.5 5,14.5 2.5,6.75" />
    <rect x="7" y="7" width="4" height="4" rx="0.5" />
  </Icon>
)
/** Методология рисков — в макете иконки нет; карта зон 2×2 в стиле набора. */
export const IconRiskMap = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1" />
    <rect x="10" y="2.5" width="5.5" height="5.5" rx="1" />
    <rect x="2.5" y="10" width="5.5" height="5.5" rx="1" />
    <rect x="10" y="10" width="5.5" height="5.5" rx="1" />
  </Icon>
)
/** Риски — в макете иконки нет; треугольник предупреждения в стиле набора. */
export const IconRisks = () => (
  <Icon>
    <path d="M9 2.5 16 15H2Z" />
    <line x1="9" y1="7" x2="9" y2="10.5" />
    <line x1="9" y1="12.5" x2="9" y2="12.6" />
  </Icon>
)
/** Модуль рисков: реестр, комитет, чек-лист, флаги, вопросы — в макете иконок нет, в стиле набора. */
export const IconRiskRegister = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="13" height="13" rx="2" />
    <line x1="2.5" y1="6.5" x2="15.5" y2="6.5" />
    <line x1="2.5" y1="10.5" x2="15.5" y2="10.5" />
    <line x1="7" y1="6.5" x2="7" y2="15.5" />
  </Icon>
)
export const IconCommittee = () => (
  <Icon>
    <circle cx="9" cy="5.5" r="2.5" />
    <circle cx="4" cy="8" r="1.8" />
    <circle cx="14" cy="8" r="1.8" />
    <path d="M5 15.5c0-2.5 1.8-4.5 4-4.5s4 2 4 4.5" />
    <path d="M1.5 14c0-1.6 1.1-3 2.5-3" />
    <path d="M16.5 14c0-1.6-1.1-3-2.5-3" />
  </Icon>
)
export const IconChecklist = () => (
  <Icon>
    <path d="M3 4.5 4.5 6 7 3.5" />
    <path d="M3 10 4.5 11.5 7 9" />
    <line x1="9.5" y1="5" x2="15.5" y2="5" />
    <line x1="9.5" y1="10.5" x2="15.5" y2="10.5" />
    <line x1="3" y1="15" x2="15.5" y2="15" />
  </Icon>
)
export const IconGradeRules = () => (
  <Icon>
    <path d="M4 2.5h7l3 3v10H4Z" />
    <line x1="6.5" y1="8" x2="11.5" y2="8" />
    <line x1="6.5" y1="11" x2="11.5" y2="11" />
  </Icon>
)
export const IconFlag = () => (
  <Icon>
    <line x1="4" y1="2.5" x2="4" y2="16" />
    <path d="M4 3h9l-2 3 2 3H4" />
  </Icon>
)
export const IconQuestion = () => (
  <Icon>
    <circle cx="9" cy="9" r="6.5" />
    <path d="M7 7.2a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.4" />
    <line x1="9" y1="12.8" x2="9" y2="12.9" />
  </Icon>
)
export const IconLinking = () => (
  <Icon>
    <rect x="1.5" y="6.5" width="7" height="5" rx="2.5" />
    <rect x="9.5" y="6.5" width="7" height="5" rx="2.5" />
    <line x1="6.5" y1="9" x2="11.5" y2="9" />
  </Icon>
)
export const IconReferences = () => (
  <Icon>
    <path d="M3 3.5h4.5a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 0-1.5-1.5H3z" />
    <path d="M15 3.5h-4.5A1.5 1.5 0 0 0 9 5v10a1.5 1.5 0 0 1 1.5-1.5H15z" />
  </Icon>
)
export const IconProcessRisks = () => (
  <Icon>
    <rect x="2" y="3" width="5" height="4" rx="1" />
    <rect x="2" y="11" width="5" height="4" rx="1" />
    <line x1="7" y1="5" x2="10" y2="5" />
    <line x1="7" y1="13" x2="10" y2="13" />
    <path d="M13 4.5l2.5 4.5h-5z" />
    <path d="M13 12.5l2.5 4h-5z" />
  </Icon>
)
export const IconSlices = () => (
  <Icon>
    <circle cx="9" cy="9" r="6.5" />
    <path d="M9 2.5V9l5.5 3.2" />
  </Icon>
)
export const IconAnalytics = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="13" height="13" rx="2" />
    <line x1="6" y1="12.5" x2="6" y2="9" />
    <line x1="9" y1="12.5" x2="9" y2="5.5" />
    <line x1="12" y1="12.5" x2="12" y2="7.5" />
  </Icon>
)
export const IconActions = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="13" height="13" rx="2" />
    <polyline points="5,7 6.5,8.5 9,6" />
    <line x1="10.5" y1="7.5" x2="13" y2="7.5" />
    <polyline points="5,11.5 6.5,13 9,10.5" />
    <line x1="10.5" y1="12" x2="13" y2="12" />
  </Icon>
)
export const IconUnassigned = () => (
  <Icon>
    <circle cx="7" cy="6" r="2.5" />
    <path d="M2.5 15c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5" />
    <line x1="12.5" y1="5" x2="16" y2="8.5" />
    <line x1="16" y1="5" x2="12.5" y2="8.5" />
  </Icon>
)
export const IconMyTasks = () => (
  <Icon>
    <rect x="3.5" y="3" width="11" height="13" rx="2" />
    <rect x="6.5" y="1.5" width="5" height="3" rx="1" />
    <polyline points="6,10 8,12 12,8" />
  </Icon>
)
/** Шеврон вниз; поворот задаётся стилем родителя (раскрытие разделов меню). */
export const IconChevron = () => (
  <Icon>
    <polyline points="5,7 9,11 13,7" />
  </Icon>
)
/** Начало работы — указатель с двумя стрелками в стиле набора. */
export const IconGuide = () => (
  <Icon>
    <line x1="9" y1="2" x2="9" y2="16" />
    <path d="M4 3.5h9l2 2-2 2H4z" />
    <path d="M14 9.5H6l-2 2 2 2h8z" />
  </Icon>
)
/** Главная — дом в стиле набора. */
export const IconHome = () => (
  <Icon>
    <path d="M2.5 8.5 9 3l6.5 5.5" />
    <path d="M4.5 7v8.5h9V7" />
    <rect x="7.5" y="11" width="3" height="4.5" />
  </Icon>
)
/** Пользователи сервиса — два силуэта в стиле набора. */
export const IconUsers = () => (
  <Icon>
    <circle cx="7" cy="6" r="2.5" />
    <path d="M2.5 15c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5" />
    <path d="M11.5 3.8a2.5 2.5 0 0 1 0 4.4" />
    <path d="M13 10.8c1.5.6 2.5 2.2 2.5 4.2" />
  </Icon>
)
/** Оформление (логотип контура) — рамка с изображением в стиле набора. */
export const IconBranding = () => (
  <Icon>
    <rect x="2.5" y="3.5" width="13" height="11" rx="2" />
    <circle cx="6.5" cy="7.5" r="1.25" />
    <polyline points="2.5,13 7,9.5 10,12 12.5,10 15.5,12.5" />
  </Icon>
)
/** Меню (бургер). */
export const IconMenu = () => (
  <Icon>
    <line x1="2.5" y1="5" x2="15.5" y2="5" />
    <line x1="2.5" y1="9" x2="15.5" y2="9" />
    <line x1="2.5" y1="13" x2="15.5" y2="13" />
  </Icon>
)
/** Закрыть. */
export const IconClose = () => (
  <Icon>
    <line x1="4" y1="4" x2="14" y2="14" />
    <line x1="14" y1="4" x2="4" y2="14" />
  </Icon>
)
/** Свернуть/развернуть меню: панель со стрелкой; направление — стилем родителя. */
export const IconSidebar = () => (
  <Icon>
    <rect x="2.5" y="3" width="13" height="12" rx="2" />
    <line x1="6.5" y1="3" x2="6.5" y2="15" />
    <polyline points="11.5,7 9.5,9 11.5,11" />
  </Icon>
)
/** Скрыть панель страницы: полоса сверху и стрелка вверх. */
export const IconPanelHide = () => (
  <Icon>
    <rect x="2.5" y="3" width="13" height="12" rx="2" />
    <line x1="2.5" y1="6.5" x2="15.5" y2="6.5" />
    <polyline points="7,11.75 9,9.75 11,11.75" />
  </Icon>
)
/** Показать панель страницы: стрелка вниз. */
export const IconPanelShow = () => (
  <Icon>
    <rect x="2.5" y="3" width="13" height="12" rx="2" />
    <line x1="2.5" y1="6.5" x2="15.5" y2="6.5" />
    <polyline points="7,9.75 9,11.75 11,9.75" />
  </Icon>
)
export const IconBell = () => (
  <Icon>
    <path d="M4.5 12.5V8a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5H3z" />
    <path d="M7.5 15.5a1.5 1.5 0 0 0 3 0" />
  </Icon>
)
/** Столбцы таблицы (настройка видимых столбцов и ширины). */
export const IconColumns = () => (
  <Icon>
    <rect x="2.5" y="3" width="13" height="12" rx="2" />
    <line x1="6.8" y1="3" x2="6.8" y2="15" />
    <line x1="11.2" y1="3" x2="11.2" y2="15" />
  </Icon>
)
