import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setContour } from '../src/api/contour'
import {
  downloadDiagram,
  fetchDiagram,
  fetchDiagramFile,
  openDiagramPdf,
} from '../src/api/processDiagram'

const problem = (status: number, detail: string) =>
  new Response(JSON.stringify({ status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })

const pdfResponse = () =>
  new Response('%PDF', {
    status: 200,
    headers: { 'Content-Disposition': "attachment; filename*=UTF-8''%D0%A1%D0%B8%D0%BD%D1%82.pdf" },
  })

describe('api/processDiagram', () => {
  beforeEach(() => {
    setContour('developer')
    URL.createObjectURL = vi.fn(() => 'blob:synt')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    setContour(null)
  })

  describe('fetchDiagram', () => {
    it('404 — null', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(problem(404, 'Схема не загружена')))
      await expect(fetchDiagram('1.1')).resolves.toBeNull()
    })

    it('500 пробрасывается', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(problem(500, 'Синт-сбой')))
      await expect(fetchDiagram('1.1')).rejects.toMatchObject({ status: 500, message: 'Синт-сбой' })
    })
  })

  describe('fetchDiagramFile', () => {
    it('несёт заголовок контура и возвращает байты', async () => {
      setContour('mc')
      const fetchMock = vi.fn().mockResolvedValue(new Response('abc'))
      vi.stubGlobal('fetch', fetchMock)
      const buffer = await fetchDiagramFile('1.1')
      expect(new TextDecoder().decode(buffer)).toBe('abc')
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('/api/v1/processes/1.1/diagram/file')
      expect((init.headers as Record<string, string>)['X-Contour']).toBe('mc')
    })

    it('ошибка сервера — ApiError с текстом сервера', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(problem(404, 'Схема не загружена')))
      await expect(fetchDiagramFile('1.1')).rejects.toMatchObject({
        status: 404,
        message: 'Схема не загружена',
      })
    })
  })

  describe('openDiagramPdf', () => {
    it('вкладка открывается синхронно, до любого await', async () => {
      const tab = { location: { href: '' }, close: vi.fn() }
      const open = vi.fn(() => tab as unknown as Window)
      vi.stubGlobal('open', open)
      const fetchMock = vi.fn().mockResolvedValue(pdfResponse())
      vi.stubGlobal('fetch', fetchMock)
      const promise = openDiagramPdf('1.1', 'Синт.pdf')
      expect(open).toHaveBeenCalledWith('', '_blank')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await promise
    })

    it('blob application/pdf, ссылка во вкладке, отзыв через 60 с', async () => {
      vi.useFakeTimers()
      const tab = { location: { href: '' }, close: vi.fn() }
      vi.stubGlobal(
        'open',
        vi.fn(() => tab as unknown as Window),
      )
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(pdfResponse()))
      await openDiagramPdf('1.1', 'Синт.pdf')
      const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob
      expect(blob.type).toBe('application/pdf')
      expect(tab.location.href).toBe('blob:synt')
      vi.advanceTimersByTime(59_000)
      expect(URL.revokeObjectURL).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1_000)
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:synt')
    })

    it('окно не открылось — скачивание', async () => {
      vi.stubGlobal(
        'open',
        vi.fn(() => null),
      )
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(pdfResponse()))
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      await openDiagramPdf('1.1', 'Синт.pdf')
      expect(click).toHaveBeenCalledTimes(1)
    })

    it('ошибка запроса закрывает открытую вкладку', async () => {
      const tab = { location: { href: '' }, close: vi.fn() }
      vi.stubGlobal(
        'open',
        vi.fn(() => tab as unknown as Window),
      )
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(problem(500, 'Синт-сбой')))
      await expect(openDiagramPdf('1.1', 'Синт.pdf')).rejects.toMatchObject({ status: 500 })
      expect(tab.close).toHaveBeenCalledTimes(1)
      expect(tab.location.href).toBe('')
    })
  })

  describe('downloadDiagram', () => {
    it('имя файла из Content-Disposition (кириллица) попадает в download', async () => {
      const name = 'Синт схема 1.bpmn'
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('<x/>', {
            headers: {
              'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            },
          }),
        ),
      )
      const names: string[] = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        names.push(this.download)
      })
      await downloadDiagram('1.1', 'запасное.bpmn')
      expect(names).toEqual([name])
    })
  })
})
