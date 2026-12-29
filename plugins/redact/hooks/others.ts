import { standsOut } from './rules'

// Other sessions' values. The store keeps every session's vault in one file, in plain text, and a session knows only its own.
// So what a call prints of that file has them left out: as an entry, by its shape, or on its own, by looking for each.

export const THEIRS = "(another session's value, withheld by redact)"
// An entry of the store up to its value: a placeholder as a JSON key, on one line with the value as a string. Also with the
// key cut short (`grep -o 'KEY.*'`), escaped in another JSON text, quoted as Python prints it or as jq's to_entries splits it.
const ENTRY = /(?<![\w{$.-])(?=\d{0,80}[A-Z_])([A-Z0-9_]{1,80})\}\\{0,8}["'](?:\s{0,40},\s{0,40}\\{0,8}["']value\\{0,8}["'])?\s{0,40}:\s{0,40}(\\{0,8}["'])/g
export const holdsEntry = (s: string) => s.search(ENTRY) >= 0
// A text with each entry's value left out, to the line's end. A text that was masked before can have a placeholder of this
// session as a key, as a JSON file keyed by an address has: `isOurs` says so, given the placeholder and what stands under it.
export const withhold = (s: string, isOurs?: (placeholder: string, value: string) => boolean) => {
  let out = '', at = 0
  ENTRY.lastIndex = 0
  for (let m; (m = ENTRY.exec(s));) {
    const [, label = '', quote = ''] = m, from = ENTRY.lastIndex, nl = s.indexOf('\n', from), to = nl < 0 ? s.length : nl
    const open = isOurs && /\$\{REDACT_\d+[a-z]*:\?$/.exec(s.slice(Math.max(0, m.index - 40), m.index))?.[0], end = s.indexOf(quote, from)
    if (open && isOurs(`${open}${label}}`, s.slice(from, end < 0 ? to : end))) continue
    out += `${s.slice(at, from - quote.length)}"${THEIRS}"`
    ENTRY.lastIndex = at = to
  }
  return at ? out + s.slice(at) : s
}

// a value as it is and as JSON writes it, which is how the store does, or with its letters beyond ASCII escaped too
export const spellings = (v: string) => {
  const json = JSON.stringify(v).slice(1, -1)
  return [...new Set([v, json, json.replace(/[^\x00-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)])]
}
// Finds any of these values in a text and swaps it, given the value and how it stood there: by its first characters, as tens
// of thousands are more than one pattern takes. One that does not stand out is found as a whole word only.
const HEAD = 4
export type Finder = (s: string, swap: (value: string, stood: string) => string) => string
export const finder = (values: Iterable<string>): Finder => {
  const all = new Map<string, string>(), heads = new Map<string, number[]>()
  for (const v of values) for (const x of spellings(v)) {
    if (x.length < HEAD || all.has(x)) continue
    all.set(x, v)
    const head = x.slice(0, HEAD), lengths = heads.get(head) ?? []
    if (!lengths.includes(x.length)) heads.set(head, [...lengths, x.length].sort((a, b) => b - a))
  }
  const isWord = (c: string | undefined) => c !== undefined && /\w/.test(c)
  return (s, swap) => {
    if (!all.size) return s
    let out = '', at = 0
    for (let i = 0; i + HEAD <= s.length; i++) {
      const lengths = heads.get(s.slice(i, i + HEAD))
      if (lengths) for (const n of lengths) {
        const stood = s.slice(i, i + n), v = all.get(stood)
        if (v === undefined || (!standsOut(v) && (isWord(s[i - 1]) || isWord(s[i + n])))) continue
        out += s.slice(at, i) + swap(v, stood)
        at = i + n
        i = at - 1
        break
      }
    }
    return at ? out + s.slice(at) : s
  }
}
