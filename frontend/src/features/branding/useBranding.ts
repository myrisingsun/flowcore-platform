import { useQuery, type QueryClient } from '@tanstack/react-query'
import {
  BK,
  brandingLogoUrl,
  fetchBranding,
  type Branding,
  type BrandingMode,
} from '../../api/branding'
import type { ContourCode } from '../../api/contour'
import logoPlaceholder from '../../assets/logo-placeholder.svg?no-inline'

export interface BrandingView {
  /** Режим; `undefined` — настройка ещё загружается */
  mode: BrandingMode | undefined
  /** Логотип на светлом фоне; `null` — скрыт или ещё загружается */
  src: string | null
  /** Логотип на тёмном фоне (выдвижное меню); своё изображение — то же, что `src` */
  srcOnDark: string | null
  isLoading: boolean
}

const LOADING: BrandingView = { mode: undefined, src: null, srcOnDark: null, isLoading: true }

/**
 * Пока настройка загружается, логотипа нет — стандартный не мелькает перед своим или скрытым.
 * Ошибка запроса — стандартный логотип.
 */
function view(
  query: { data?: Branding; isPending: boolean },
  customUrl: (version: number) => string,
): BrandingView {
  if (query.isPending) return LOADING
  const mode = query.data?.mode ?? 'default'
  if (mode === 'hidden') return { mode, src: null, srcOnDark: null, isLoading: false }
  if (mode === 'custom' && query.data) {
    const src = customUrl(query.data.version)
    return { mode, src, srcOnDark: src, isLoading: false }
  }
  return { mode: 'default', src: logoPlaceholder, srcOnDark: logoPlaceholder, isLoading: false }
}

const brandingQuery = (contour: ContourCode) => ({
  queryKey: BK.contour(contour),
  queryFn: fetchBranding,
  staleTime: 5 * 60_000,
})

/** Логотип контура: верхняя панель, выдвижное меню. */
export function useBranding(contour: ContourCode): BrandingView {
  const query = useQuery(brandingQuery(contour))
  return view(query, (version) => brandingLogoUrl(contour, version))
}

/**
 * Логотип контура для PDF: настройка запрашивается заново (её мог сменить другой администратор),
 * экспорт до загрузки настройки ждёт её.
 * В PDF только своё изображение; заглушка, скрытый логотип и ошибка запроса — без логотипа.
 */
export async function resolveLogoSrc(
  queryClient: QueryClient,
  contour: ContourCode,
): Promise<string | null> {
  let data: Branding | undefined
  try {
    data = await queryClient.fetchQuery({ ...brandingQuery(contour), staleTime: 0 })
  } catch {
    data = undefined
  }
  const logo = view({ data, isPending: false }, (version) => brandingLogoUrl(contour, version))
  return logo.mode === 'custom' ? logo.src : null
}

/** Своё изображение не загрузилось (настройку сменили) — перечитать настройку контура. */
export const refreshBranding = (queryClient: QueryClient, contour: ContourCode) =>
  queryClient.invalidateQueries({ queryKey: BK.contour(contour) })
