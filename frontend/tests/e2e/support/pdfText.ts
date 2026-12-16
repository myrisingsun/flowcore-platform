import { inflateSync } from 'node:zlib'

/**
 * Текст PDF, выгруженного jsPDF со встроенным шрифтом (Identity-H): потоки распаковываются,
 * глифы строк `<…> Tj` / `[<…>] TJ` переводятся в символы по таблицам `/ToUnicode`. Шрифты
 * раздела — начертания одного семейства, номера глифов у них общие, поэтому таблицы сливаются.
 * Для проверок «есть / нет слова», не для точной вёрстки: строки склеиваются пробелом.
 */
export function pdfText(bytes: Buffer): string {
  const raw = bytes.toString('latin1')
  const streams: string[] = []
  const re = /stream\r?\n/g
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = m.index + m[0].length
    const end = raw.indexOf('endstream', start)
    if (end < 0) break
    const chunk = bytes.subarray(start, end)
    try {
      streams.push(inflateSync(chunk).toString('latin1'))
    } catch {
      streams.push(chunk.toString('latin1'))
    }
    re.lastIndex = end + 'endstream'.length
  }
  const map = new Map<number, string>()
  const hex = (h: string) => parseInt(h, 16)
  const chars = (h: string) =>
    String.fromCodePoint(...(h.match(/.{4}/g) ?? []).map((part) => hex(part)))
  for (const s of streams) {
    if (!s.includes('begincmap')) continue
    for (const block of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const [, from, to] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
        map.set(hex(from), chars(to))
    for (const block of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const [, a, b, to] of block[1].matchAll(
        /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
      ))
        for (let g = hex(a); g <= hex(b); g++)
          map.set(g, String.fromCodePoint(hex(to) + g - hex(a)))
  }
  const lines: string[] = []
  for (const s of streams) {
    if (s.includes('begincmap')) continue
    for (const [, body] of s.matchAll(/BT([\s\S]*?)ET/g))
      for (const [, strings] of body.matchAll(/(\[[^\]]*\]|<[0-9a-fA-F]*>)\s*T[jJ]/g)) {
        const glyphs = [...strings.matchAll(/<([0-9a-fA-F]*)>/g)].flatMap(
          ([, h]) => h.match(/.{4}/g) ?? [],
        )
        lines.push(glyphs.map((g) => map.get(hex(g)) ?? '').join(''))
      }
  }
  return lines.join(' ')
}
