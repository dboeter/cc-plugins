import type { AgentInfo, EngineInterface, Register, ToolCallResult } from 'claude-code'
import { basesOf, envPathsIn, fitsGlob, folderOf, getsFar, isEnvPath, isOtherFile, isPatch, isPlain, isSurelyEnv, join, looksThrough, mayBeEnv, mayLose, namesHolder, namesSaved, openAt, parent, pathsIn, placed, printedBy, quotedPaths, reachOf, readings, removes, savedIds, savesOutput, tooLong, withSaved, type Reach, type Values } from './calls'
import { COMPOSE, ENV_FILE, TEMPLATE, composeEnvFiles, envValues, isEnvSecret, partsOf, type EnvValue } from './env'
import { THEIRS, finder, holdsEntry, spellings, withhold, type Finder, type Judge } from './others'
import { ESC, OPEN, PH_OR_ESC, PH_SPLIT, PLAIN_PH, STAMPED, baseOf, holdsPh, labelOf, numberOf, stampOf, token } from './placeholder'
import { CODE_START, envPathsPrinted, filesNamed, filesPrinted, printedValues } from './printed'
import { canMiss } from './repeats'
import { bodyOf, deep, leaving } from './request'
import { ALNUM, EXAMPLES, standsOut, strong, type Rule } from './rules'
import { giveBack, lend, type Vars } from './shell'

// Swaps secret-shaped values for numbered placeholders (${REDACT_n:?API_KEY}) in what the model reads,
// before it leaves the machine: the prompt and a command's arguments, the first request's
// context blocks and system prompt, the reminders and mentioned files the engine injects, a
// skill's text, every row a conversation keeps (tool results, a subagent's rows too), and a
// message sent to another agent or session (SendMessage), masked again after its restore. Then
// each request to a model is masked whole as it leaves, as those hooks don't get all of it, and it
// can hold older rows (request.ts). The values stay in this session's vault, in the plugin's
// $.store, never in a request; a value keeps its placeholder for the whole session, its subagents
// and a --resume.
// Every tool call gets the real values back in its input before it runs, a remote tool's too
// (WebFetch, WebSearch, MCP): the person chose an uninterrupted workflow over blocking those,
// knowing that a page telling the model to put a placeholder in a URL gets the value sent. Fields
// a tool hands to a model or a search provider, or only shows, keep the placeholders (KEPT_FIELDS).
// A shell command gets its values in its environment where it can (`lend`): then no permission
// request, saved rule or settings hook sees one, and auto mode's review of the command stands. The
// permission check, which runs beneath this hook, sees any other tool's filled-in value, so auto
// mode's classifier is skipped for a call that carries one: the person is asked. The terminal draws
// them back, unless the pane's toggle shows them as the model reads them; a remote surface keeps
// the placeholders.
// Fails closed: a masking hook that throws or outruns its budget withholds what it masks (the
// `.catch` on each), and a placeholder the vault does not hold refuses the call. The model's own
// tool_use input is recorded before any hook runs, so the transcript keeps the placeholders.
// Best-effort pattern list, not a guarantee.

// before a value Claude's view draws unmasked: the model got it, in a row kept before it was masked
const MARK = '⚠'
const LABEL = /^[A-Z][A-Z0-9_]*$/

// A pattern: each match masked whole, or only its `v` (or `v2`) group when it has one, under
// `label`; `by` is what the pane says masked it. Its options: `strong` masks only a value that
// passes `strong` below, `min` only one that long and not all lowercase (WORD), `prose` leaves an
// unquoted value after a colon alone when words follow it (PROSE).
type Pattern = { re: RegExp; label: string; by?: string; strong?: boolean; min?: number; prose?: boolean }
type Spec = Omit<Pattern, 're'> & { src: string; flags: string }
// A rule as compiled. Throws why it does not read: no pattern, a replacement no placeholder can
// carry, an option of the wrong type, a regex that does not compile.
const spec = (r: any): Spec => {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('not a rule')
  if (typeof r.pattern !== 'string' || !r.pattern) throw new Error('no pattern')
  const label = r.replacement ?? 'SECRET'
  if (typeof label !== 'string' || !LABEL.test(label)) throw new Error('replacement is not capitals, digits and _')
  if (r.min !== undefined && !(Number.isInteger(r.min) && r.min >= 0)) throw new Error('min is not a whole number')
  for (const k of ['enabled', 'ignoreCase', 'strong', 'prose']) if (r[k] !== undefined && typeof r[k] !== 'boolean') throw new Error(`${k} is not true or false`)
  const s: Spec = { src: r.pattern, flags: r.ignoreCase ? 'gdi' : 'gd', label }
  if (r.min) s.min = r.min
  if (r.strong) s.strong = true
  if (r.prose) s.prose = true
  new RegExp(s.src, s.flags)
  return s
}
// A line in the short form /redact add and the `patterns` option take, as a rule that is on:
// `LABEL [options]: regex`, or a bare regex, masked as SECRET. The regex is the rest of the line
// after the first `: `, as written; a label is capitals, so a regex like `(?<x>a): b` stays whole.
// Throws why the line does not read: an unknown option, or what `spec` throws.
const RULE = /^([A-Z][A-Z0-9_]*)((?:[ \t]+[\w=-]+)*)[ \t]*:[ \t]+(.*)$/
const read = (line: string): Rule => {
  const [, label = 'SECRET', opts = '', src = line] = RULE.exec(line) ?? []
  const r: Rule = { pattern: src.trim(), replacement: label, enabled: true }
  for (const o of opts.split(/\s+/).filter(Boolean)) {
    const [k, v] = o.split('=')
    if (k === 'min' && v && /^\d+$/.test(v)) r.min = Number(v)
    else if (o === 'strong' || o === 'prose') r[o] = true
    else if (o === 'i') r.ignoreCase = true
    else throw new Error(`unknown option ${o}`)
  }
  spec(r)
  return r
}
// The pane's new rule form: the one-line form's parts, one control each. `min` as typed.
// A switch left alone is undefined, so what a pasted line sets stands; set, it wins either way.
type Draft = { pattern: string; name: string; min: string; i?: boolean; strong?: boolean; prose?: boolean }
const DRAFT: Draft = { pattern: '', name: '', min: '' }
// a name as a label (Employee ID → EMPLOYEE_ID), SECRET when none can start with a letter
const toLabel = (name: string) => {
  const l = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return LABEL.test(l) ? l : 'SECRET'
}
// The draft as a rule. The pattern field still takes a pasted one-line rule (read), so a README
// example is not saved as a regex for its own text; a typed name and the switches win over it.
// Throws why it does not read, as read does.
const fromDraft = (d: Draft): Rule => {
  const r = read(d.pattern.trim())
  const name = d.name.trim(), min = d.min.trim()
  if (name) { r.name = name; r.replacement = toLabel(name) }
  for (const [k, o] of [['i', 'ignoreCase'], ['strong', 'strong'], ['prose', 'prose']] as const) {
    if (d[k] === true) r[o] = true
    else if (d[k] === false) delete r[o]
  }
  if (min && !/^\d+$/.test(min)) throw new Error('min length is not a whole number')
  if (min) r.min = Number(min)
  spec(r)
  return r
}

// A session's vault: the last number given, over all labels, and each placeholder's value, as the store keeps
// it, and which rule or pattern masked each (`by`, absent from a vault saved before it was
// kept); `ci` marks the placeholders an ignoreCase rule masked, which match in any case (absent
// from a vault saved before it was kept); `env` the env key a seeded one came from, for the
// pane's forget to skip; `vn` the last variant letter each number handed out (absent until one
// is); `at` is when it last changed, for pruning. Held adds
// the reverse index and the known-values pattern, both rebuilt from `ph`, and whether it changed
// since it was saved. `known` is undefined until knownOf builds it, null when the vault is empty, an error when it can't; `lengths` has the lengths
// its values have, for `hide`; `met` the values behind another session's placeholders that a plan's file held (`meet`).
type Vault = { at: number; n: number; ph: Record<string, string>; by?: Record<string, string>; ci?: Record<string, true>; env?: Record<string, string>; vn?: Record<string, number> }
type Known = { re: RegExp; full: RegExp; of: Map<string, { p: string; ci: boolean }>; multi: { re: RegExp; p: string; breaks: string[] }[]; touched: RegExp; names?: Names }
type Held = { id: string; v: Vault; byValue: Map<string, string>; known?: Known | null | Error; lengths?: number[]; met?: Map<string, string>; dirty: boolean }
export const fresh = (id = ''): Held => ({ id, v: { at: 0, n: 0, ph: {} }, byValue: new Map(), dirty: false })

// An email address matches in any case, as a value an ignoreCase rule masked does: both come back
// cased differently (a header, a login form, a folder). Each spelling masks as a variant of the
// first (mint), so restore writes back the text that stood there. No `/` or `:` before the `@`: a
// credential URL (`scheme://user:password@host`) is no address, and its password is case-sensitive.
const EMAIL_SHAPE = /^[^\s@\/:]+@[^\s@]+\.[A-Za-z]{2,}$/
const caseless = (h: Held, value: string, p: string) => !!h.v.ci?.[p] || (value.includes('@') && EMAIL_SHAPE.test(value))
// The highest number a fork reserves from its carried rows: far under where +1 stops counting, so
// a vault that starts there still numbers its values apart.
const MAX_N = 999_999_999_999
// A variant: another spelling of a held value, as another case of a caseless one, its URL-encoded
// text or the way JSON escapes it comes back. It keeps the number and adds letters (`1b`, `1c`, after `1z`
// `1aa`), so Claude reads one value, and restore writes back the text that stood there: one
// placeholder for both spellings would turn a lowercase folder into the title-case one. Letters
// are never handed out again, as numbers are not.
const letters = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + (n - 1) % 26) + s; return s }
// The placeholder of a value: the one it has, spelled exactly so; a variant of `of`, or of the
// placeholder a caseless value has in another case; else the next number.
// `ci`: an ignoreCase rule masked it.
const mint = (h: Held, value: string, label: string, by: string, ci = false, of?: string) => {
  let p = h.byValue.get(value)
  if (p) return p
  if (!of && (ci || (value.includes('@') && EMAIL_SHAPE.test(value)))) {
    const lower = value.toLowerCase()
    for (const [v, q] of h.byValue) if (v.toLowerCase() === lower && caseless(h, v, q)) { of = q; break }
  }
  if (of) {
    const base = baseOf(of)
    // its number's source, so the pane lists it under its base
    by = h.v.by?.[base] ?? by
    const i = ((h.v.vn ??= {})[base] ?? 0) + 1
    h.v.vn[base] = i
    p = token(numberOf(base) + letters(i), labelOf(base))
  } else {
    p = token(++h.v.n, label)
  }
  h.v.ph[p] = value
  ;(h.v.by ??= {})[p] = by
  if (ci) (h.v.ci ??= {})[p] = true
  h.byValue.set(value, p)
  h.known = h.lengths = undefined
  h.dirty = true
  return p
}

// An unquoted value after `name:` with a word after it is prose, a heading or a list (`TOKEN: a
// token-shaped value`, the pane's own rows read back), not a setting.
const PROSE = /^[ \t]+[A-Za-z]/
// A `min` rule leaves a value of lowercase letters alone (`password: value`, `--token word`): a doc
// or a usage line puts a word there far more often than a setting puts a password, and once
// vaulted, the word is masked everywhere all session. The person's choice, at a price: a
// lowercase-only password (`password=letmein`) is sent as it is.
const WORD = /^[a-z]+$/
// `part` with each match of `x` that passes its checks swapped for a placeholder: the `v` or `v2`
// span where the match has one (a pattern compiled with `d` gives their indices), else the whole match.
const swap = (part: string, h: Held, x: Pattern) => {
  let out = '', at = 0
  for (const r of part.matchAll(x.re)) {
    const g = r.indices?.groups
    const [from, to] = g?.v ?? g?.v2 ?? [r.index, r.index + r[0].length]
    const value = part.slice(from, to)
    if (!value || holdsPh(value) || !ALNUM.test(value) || (x.strong && !strong(value)) || value.length < (x.min ?? 0)) continue
    if (x.min && WORD.test(value)) continue
    if (x.prose && /:[ \t]*$/.test(part.slice(r.index, from)) && PROSE.test(part.slice(r.index + r[0].length))) continue
    out += part.slice(at, from) + mint(h, value, x.label, x.by ?? 'a pattern', x.re.flags.includes('i'))
    at = to
  }
  return at ? out + part.slice(at) : part
}

// Every value the vault holds, longest first, as one pattern. Weak ones too: a value comes back in
// shapes no rule matches (a prompt the model writes for a subagent, after restore). The price: a
// word or number a rule misread stays masked, as a whole word, for the whole session. The
// lookarounds stand once, around a whole alternation: around each value, the cost grew with the
// vault on every row (seconds at thousands).
// A value also matches in the shapes it comes back in: in any case where `caseless`; URL-encoded
// (`percent`, an address's `@` as `%40`); as JSON or a shell escapes it (`bend`); and, spanning
// lines, with its lines apart by `\r?\n` and a prefix (Read's line number, grep -n's `path:12:` or
// `12-`, an indent, a diff's colours), or by the `\n` that JSON or an env file writes for one. The
// prefix is at most 80 characters and ends on a non-word one or a colour code, so a line run into a
// word is not the value's line. A value that holds such `\n` itself, a private key on one line of an
// env file, matches both ways too. Base64 is not matched (ROADMAP). `re` leaves out what only a text
// with a backslash or a `%` in it can hold, `full` has it all. `multi` maps a match spanning lines to
// its value's placeholder, or to a variant of its lines as they stood, the prefixes left out; `of`
// maps any other match, as one of its `undone`, to its value's placeholder, from which mask mints the
// match a variant, so restore gives back the text as it stood. `touched` tells of a placeholder that touches what can be the end of a
// short value, or of what a rule finds: a letter, a digit, or a symbol that such a value starts or ends with.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')
const anyCase = (src: string) => src.replace(/[A-Za-z]/g, c => `[${c.toLowerCase()}${c.toUpperCase()}]`)
// a character JSON or a shell may write otherwise: as it is, behind backslashes (JSON within JSON
// doubles them, `printf %q` puts one before each that means something to bash), as \u00xx, or a ' as
// the '\'' that ends and reopens single quotes
const BENDS = /(\\+|["'\/&<>+=`$\t !#()*,;?[\]^{|}~]|[^\x00-\x7f])/
const bend = (s: string, src: (t: string) => string) => s.split(BENDS).map((t, i) => {
  if (i % 2 === 0) return src(t)
  if (t[0] === '\\') return `\\\\{${t.length},${8 * t.length}}`
  const more = t === "'" ? "|'\\\\{1,2}''" : t === '\t' ? '|\\\\{1,8}t' : ''
  return `(?:\\\\{0,8}${escape(t)}|\\\\{1,8}u${anyCase(t.charCodeAt(0).toString(16).padStart(4, '0'))}${more})`
}).join('')
// a text with all of that undone, the same for a value and any way it is escaped
const unbend = (s: string) => s.replace(/'\\+''/g, "'").replace(/\\+u([0-9a-fA-F]{4})/g, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\+t/g, '\t').replace(/\\+/g, '')
// a line break, or one written as `\n`
const BREAK = /\r?\n|(?:\\r)?\\n/
// a colour code, or one that clears the screen or a line, as it is, as JSON or a shell's trace writes it (`\\E[32m`), or as `cat -v` does
const COLOR = `${CODE_START}\\[[\\d;]{0,60}[mGHJK]`
const CODES = new RegExp(COLOR, 'g')
// Before the break, what a program puts there that quotes each line: the `\n` too, the quote and what
// joins two strings (Node's `\n' +`, Python's `\n'`, a list's `",`). YAML has a blank line for one.
const LINE_GAP = `(?:${COLOR}){0,4}(?:\\\\{1,8}(?:r\\\\{1,8})?n)?["'\`]?[ \\t]{0,3}[+.,&\\\\]?(?:${COLOR}){0,4}(?:\\r?\\n){1,2}(?:[^\\n]{0,79}?(?:[^\\w\\n]|${COLOR}))?`
// in a JSON string an indent after the `\n` is a part of the text, not how a tool showed it
const BENT_GAP = `${LINE_GAP}|(?:${COLOR}){0,4}\\\\{1,8}(?:r\\\\{1,8})?n(?:(?:[^\\\\\\n]|\\\\{1,8}t|${COLOR}){0,79}?(?:[^\\w\\\\\\n]|\\\\{1,8}t|${COLOR}))?`
// Each character but a letter or a digit as it is, or percent-encoded in either case, once or more
// (a URL in a URL): how much is encoded differs (`!`, `/` and `~` by some), and a form writes a blank
// as `+`, which another URL has as `%2B`. The encoded form first, as a `%` is the start of its own.
const URL_PLAIN = /([^A-Za-z0-9])/u, PERCENT = '%(?:25){0,4}'
const encoded = (t: string) => anyCase(encodeURIComponent(t).replace(/^[^%]$/, c => `%${c.charCodeAt(0).toString(16)}`)).replaceAll('%', '%(?:25){0,3}')
const percent = (s: string, src: (t: string) => string) => s.split(URL_PLAIN).map((t, i) => {
  if (i % 2 === 0) return src(t)
  try { return t === '%' ? PERCENT : `(?:${encoded(t)}|${escape(t)}${t === ' ' ? `|\\+|${encoded('+')}` : ''})` } catch { return escape(t) } // a lone surrogate throws
}).join('')
// A text with all of that undone, the same for a value that holds a `%40` of its own and any way it is encoded again. What is
// no encoded character, as a `%` at the end, stays.
const unpercent = (s: string) => {
  let was, now = s
  do { was = now; now = was.replace(/(?:%[0-9A-Fa-f]{2})+/g, x => { try { return decodeURIComponent(x) } catch { return x } }) } while (now !== was)
  return now.replace(/\+/g, ' ')
}
// a text as it is, decoded, and also with its escapes undone
const undone = (s: string) => [s, unpercent(s), unpercent(unbend(s))]
// how a text starts, where that is a symbol: encoded or as \u00xx (1), or as it is or behind backslashes (2)
const START = /^(?:%(?:25){0,3}|\\+u00)(2[\dA-Fa-f]|3[A-Fa-f]|40|5[BD-Fbd-f]|60|7[B-Fb-f])|^\\*([^A-Za-z0-9\\])/u
const knownOf = (h: Held) => {
  if (h.known instanceof Error) throw h.known
  if (h.known !== undefined) return h.known
  if (!h.byValue.size) return h.known = null
  // `src` as `re` has a form, undefined where only `full` does; `size`: how long the value is, however it is written; `start`: its
  // START, which is no part of `full`, and `symbol`, the one that stands for
  type Form = { size: number; src?: string; start?: string; symbol?: string; full: string }
  const spans: Form[] = [], anywhere: Form[] = [], apart: Form[] = [], words: Form[] = []
  const multi: Known['multi'] = [], of: Known['of'] = new Map(), starts = new Set<string>(), ends = new Set<string>()
  for (const [v, p] of h.byValue) {
    const ci = caseless(h, v, p), base = h.v.ph[baseOf(p)]
    const src = (t: string) => (ci ? anyCase(escape(t)) : escape(t)).replaceAll(' ', '[ +]').replaceAll('%', PERCENT)
    // another spelling of a value that the value's own forms find
    if (base !== undefined && base !== v && new RegExp(`^(?:${bend(base, src)}|${percent(base, src)})$`).test(v)) continue
    const isOut = standsOut(v), size = (t: string) => undone(t).at(-1)!.length
    if (!isOut && /^\W/.test(v)) for (const c of [v[0]!, '%', '\\']) starts.add(c)
    if (!isOut && /\W$/.test(v)) ends.add(v.at(-1)!)
    const form = (t: string, how: typeof bend): Form => {
      const [start = '', hex, as] = START.exec(t) ?? []
      return { size: size(t), start, symbol: hex ? String.fromCharCode(parseInt(hex, 16)) : as, full: how(t.slice(start.length), src) }
    }
    const lines = v.split(BREAK), breaks = v.match(new RegExp(BREAK, 'g')) ?? []
    while (lines.length > 2 && !lines.at(-1)) lines.pop()
    // `\n` within a short value is more likely part of a path
    if (v.includes('\n') || (breaks.length && v.length >= 40)) {
      const has = (gap: string, one: (l: string) => string) => lines.map(one).join(gap)
      ;(isOut ? spans : apart).push({ size: size(v), src: src(v), full: bend(v, src) }, { size: size(v), src: has(LINE_GAP, src), full: has(`(?:${BENT_GAP})`, l => bend(l, src)) })
      // a private key's lines on their own too, as `tail`, a diff's context or a script shows a part of it
      if (v.includes('-----BEGIN ')) for (const l of lines) if (/^[A-Za-z0-9+/=]{16,}$/.test(l)) { anywhere.push({ ...form(l, bend), src: src(l) }); of.set(l, { p, ci: false }) }
      // each line and what stands between two captured, so knownPh can read the match without its prefixes
      multi.push({ re: new RegExp(`^${has(`(${BENT_GAP})`, l => `(${bend(l, src)})`)}$`), p, breaks })
    } else (isOut ? anywhere : words).push({ ...form(v, bend), src: src(v) })
    for (const r of undone(v)) { const key = ci ? r.toLowerCase() : r; if (!of.has(key)) of.set(key, { p, ci }) }
    // `asRead` takes the value's own backslashes out of a text too
    if (v.search(SLASHES) >= 0) { const b = v.replace(SLASHES, ''); (isOut ? anywhere : words).push({ ...form(b, bend), src: src(b) }) }
    if (URL_PLAIN.test(v)) (isOut ? anywhere : words).push(form(v, percent))
  }
  // those spanning lines first, as a line of one can be a value of its own; then the ones matched
  // anywhere, which no shorter whole word can then split
  const pattern = (isFull: boolean) => {
    // The longest first, as one value can be the start of another. In `full` those with the same start stand behind it together:
    // thousands of them, each with all ways to write it, take seconds, and past some hundred million steps the engine finds nothing
    // more, without a word. What starts with another way to write the same symbol can match at the same place, so of the groups for a
    // symbol only the last one grows.
    const any = (forms: Form[]) => {
      const groups: { start: string; all: Set<string> }[] = [], last = new Map<string, (typeof groups)[0]>()
      const either = (t: string) => anyCase(escape(t))
      for (const { src, full, ...f } of forms.sort((a, b) => b.size - a.size || (a.start ?? '').length - (b.start ?? '').length)) {
        const x = isFull ? full : src, { start = '', symbol = '' } = isFull ? f : {}
        if (x === undefined) continue
        let group = last.get(symbol)
        if (group?.start !== start) { groups.push(group = { start, all: new Set() }); last.set(symbol, group) }
        group.all.add(x)
      }
      return groups.map(({ start, all }) => start ? `(?:${bend(start, either)}|${percent(start, either)})(?:${[...all].join('|')})` : [...all].join('|')).join('|')
    }
    const alone = (forms: Form[]) => { const all = any(forms); return all ? [`${BEFORE}(?:${all})${BEHIND}`] : [] }
    // tens of thousands of values are more than the engine takes in one pattern
    try { const re = new RegExp([any(spans), ...alone(apart), any(anywhere), ...alone(words)].filter(Boolean).join('|') || '(?!)', 'g'); re.test(''); return re } catch { throw h.known = new Error(TOO_MANY) }
  }
  const oneOf = (all: Set<string>) => `[\\w${[...all].map(c => c === '-' ? '\\-' : escape(c)).join('')}]`
  return h.known = { re: pattern(false), full: pattern(true), of, multi, touched: new RegExp(`${oneOf(ends)}${PH_SPLIT.source}|${PH_SPLIT.source}${oneOf(starts)}`) }
}
// whether a value of the vault stands anywhere in `v`, in a shape masking finds: `dev` in
// `developer.mozilla.org` is no value
const carries = (h: Held, v: unknown) => {
  const known = knownOf(h)
  let found = false
  const has = (s: string) => s.split(PH_SPLIT).some((part, i) => i % 2 === 0 && spots(h, known!, part).length > 0)
  if (known) deep(v, s => { found ||= has(s) || (s.search(CODES) >= 0 && has(s.replace(CODES, ''))); return s })
  return found
}
// Whether a permission rule holds a value of the vault. The host in one is in lower case and has no port, whatever the value's own.
export const inRule = (h: Held, rule: string) => {
  if (carries(h, rule)) return true
  const host = /\(domain:([^)]+)\)$/.exec(rule)?.[1]
  return host !== undefined && [...h.byValue.keys()].some(v => { const x = v.toLowerCase().replace(/:\d+$/, ''); return host.includes(x) && new RegExp(`(?<!\\w)${escape(x)}(?!\\w)`).test(host) })
}
const TOO_MANY = 'too many values in this session. Press "forget all" in /redact, or start a new session'
const knownIn = (k: Known, s: string) => /[\\%]/.test(s) ? k.full : k.re
// where the values of the vault start in a text, in order
const spots = (h: Held, k: Known, s: string) => {
  const of = (t: string) => [...t.matchAll(knownIn(k, t))].map(m => m.index)
  const read = WRITTEN.filter(([has]) => has.test(s)).flatMap(([, marks]) => { const { bare, at } = bareOf(s, marks); return of(bare).map(i => at[i]!) })
  return [...new Set([...of(s), ...namesIn(h, s).map(x => x.from), ...read])].sort((a, b) => a - b)
}
// Claude Code names things after a path or a prompt, with a `-` for each character that is no letter or digit. The folder it keeps
// for a project, whose path is in every request, is `-home-me-acme-corp` for /home/me/acme_corp, `C--…` on Windows. A plan's file has
// the start of the prompt, 40 characters of it, and two words more, and a session has the name of its folder and two hex digits. Those
// are in lower case, with one `-` for a row of such characters.
const folderName = (s: string) => s.replace(/[^A-Za-z0-9]/g, '-')
const lowName = (s: string) => folderName(s.toLowerCase()).replace(/-+/g, '-').replace(/^-|-$/g, '')
// what is long enough to be told from any other word
const isLong = (name: string) => name.replace(/-/g, '').length >= 4
// With more than one `-` first, as for /__w, it is a command's option too, so at the start of a line a value counts from the second word on.
const FOLDER = /((?<![\w-])-|(?<=[\\/])-{2,}|^-{2,}[A-Za-z0-9]+-+|(?<![\w-])[A-Za-z]-{2,})([A-Za-z0-9][A-Za-z0-9-]*)/gm
// The other two are masked whole, under a label of their own: how each stands in a text, and what in it is no part of the prompt or folder.
const PLAN = 'PLAN', AFTER = /(?:-[a-z0-9]+){2}$/, MADE_BY = 'names Claude Code makes'
const WHOLE: [string, RegExp, RegExp][] = [
  [PLAN, /(?<=[\\/]plans[\\/]+)[a-z0-9]+(?:-[a-z0-9]+)+(?=\.md\b)/g, AFTER],
  ['SESSION', /(?<=\bfrom(?:-name)?=")(?:[a-z0-9]+-)+[0-9a-f]{2}(?=")|(?<![\w-])(?:[a-z0-9]+-)+[0-9a-f]{2}(?= \[[0-9a-f]{6}\])/g, /-[0-9a-f]{2}$/],
]
// What each value of the vault is in such names: in a folder's by its first word, the longest first, with how many `-` stand before
// that, and in lower case.
type Names = { folder: Map<string, { name: string; first: number; p: string; ci: boolean }[]>; low: { name: string; isOut: boolean }[] }
const namesOf = (h: Held, k: Known): Names => {
  if (k.names) return k.names
  const folder: Names['folder'] = new Map(), low: Names['low'] = []
  // no file's name is longer than 255
  for (const [v, p] of h.byValue) if (v.length <= 255) {
    const name = folderName(v), first = name.search(/\w/), all = lowName(v)
    if (!isLong(all)) continue
    low.push({ name: all, isOut: standsOut(v) })
    if (name === v || !name.includes('-')) continue
    const word = /\w+/.exec(name)![0].toLowerCase(), x = { name, first, p, ci: caseless(h, v, p) }, same = folder.get(word)
    if (same) same.push(x)
    else folder.set(word, [x])
  }
  for (const same of folder.values()) same.sort((a, b) => b.name.length - a.name.length)
  return k.names = { folder, low }
}
// Whether a name in lower case has a value of the vault in it: as a word of its own, or anywhere where the value stands out, and also
// where the name ends within one, as it was cut off there.
const namesValue = (names: Names, made: string) => names.low.some(({ name, isOut }) => {
  for (let i = made.indexOf(name[0]!); i >= 0; i = made.indexOf(name[0]!, i + 1)) {
    if (!isOut && i && made[i - 1] !== '-') continue
    const rest = made.slice(i)
    if (rest.length > name.length ? rest.startsWith(name) && (isOut || rest[name.length] === '-') : isLong(rest) && name.startsWith(rest)) return true
  }
  return false
})
// where such names with a value in them stand in a text, or that value in a folder's, and what each becomes
const namesIn = (h: Held, s: string) => {
  const found: { from: number; to: number; as: (stood: string) => string }[] = [], k = s.includes('-') ? knownOf(h) : null
  if (!k) return found
  for (const { 0: run, 1: lead, 2: made, index: start } of s.matchAll(FOLDER)) {
    let done = 0
    for (const word of made!.matchAll(/[A-Za-z0-9]+/g)) {
      const at = lead!.length + word.index
      const x = at < done ? undefined : namesOf(h, k).folder.get(word[0].toLowerCase())?.find(({ name, first, ci }) => {
        const from = at - first, stood = run.slice(from, from + name.length)
        // one that starts with a symbol has the `-` of the folder before it too
        return from >= done && (!first || run[from - 1] === '-') && (stood === name || (ci && stood.toLowerCase() === name.toLowerCase())) && !/\w/.test(run[from + name.length] ?? '')
      })
      if (!x) continue
      const from = at - x.first
      done = from + x.name.length
      found.push({ from: start + from, to: start + done, as: stood => respelled(h, stood, x.p) })
    }
  }
  if (/[\\/]plans[\\/]| \[[0-9a-f]{6}\]|\bfrom(?:-name)?="/.test(s)) for (const [label, made, own] of WHOLE) for (const m of s.matchAll(made))
    if (!h.byValue.has(m[0]) && namesValue(namesOf(h, k), m[0].replace(own, ''))) found.push({ from: m.index, to: m.index + m[0].length, as: stood => mint(h, stood, label, MADE_BY) })
  return found.sort((a, b) => a.from - b.from)
}
// The name of a plan's file by its path, as the settings can keep plans in any folder.
const coverPlan = (h: Held, path: string) => {
  const name = /([^\\/]+)\.md$/.exec(path)?.[1], k = knownOf(h)
  if (name && k && !h.byValue.has(name) && namesValue(namesOf(h, k), name.replace(AFTER, ''))) mint(h, name, PLAN, MADE_BY)
}
// A match spanning lines restores to its lines alone, as they stood: the prefixes (a line number, an
// indent) are how a tool showed it, not part of it, but for those in a JSON string. Where the value
// has line breaks of its own, a line break in the match is that one.
const spanned = (h: Held, k: Known, m: string) => {
  if (!/[\n\\]/.test(m)) return
  for (const x of k.multi) {
    const r = x.re.exec(m)
    if (!r) continue
    let stood = r[1]!
    for (let i = 2; i < r.length; i += 2) {
      const gap = r[i]!, own = x.breaks[i / 2 - 1]!
      const real = /\r?\n/.exec(gap)?.[0]
      stood += (real === undefined ? gap : own[0] === '\\' ? real : own) + r[i + 1]
    }
    return stood === h.v.ph[x.p] ? x.p : respelled(h, stood, x.p)
  }
}
// the placeholder of a text that is another spelling of the value behind `p`
const respelled = (h: Held, stood: string, p: string) => mint(h, stood, labelOf(p), h.v.by?.[p] ?? 'rule unknown', !!h.v.ci?.[p], p)
// the placeholder a known-values match stands for; another spelling of a value gets a variant of
// its placeholder, under its `by`
const knownPh = (h: Held, k: Known, m: string) => {
  const p = h.byValue.get(m) ?? spanned(h, k, m)
  if (p) return p
  const e = undone(m).map(r => k.of.get(r) ?? k.of.get(r.toLowerCase())).find(Boolean)
  return e && mint(h, m, labelOf(e.p), h.v.by?.[e.p] ?? 'rule unknown', e.ci, e.p)
}

// `f` over the text between placeholders, and `g` over those, left as they are without it
const between = (s: string, f: (part: string) => string, g = (p: string) => p) => holdsPh(s) ? s.split(PH_SPLIT).map((part, i) => i % 2 ? g(part) : f(part)).join('') : f(s)

// Rules first, over the whole text, so a later rule sees an earlier one's placeholder and leaves
// it. Then, only between placeholders (a pattern like `\d+` would rewrite one's number), the
// person's patterns, and every value the vault already holds, wherever it stands: a value
// once matched is never sent, in whatever shape it comes back. A placeholder-shaped text the
// vault does not hold (a doc naming the format) reads escaped, so writing it back gives the
// literal. Masking twice is masking once. `isKept`: a text that Claude has read, where such a one
// can be of a vault that is gone, or that a fork does not have. It stays, and a call with it is refused.
export const mask = (text: string, h: Held, patterns: readonly Pattern[], isKept = false): string => {
  const s = adopt(text, h), plain = (t: string) => maskPlain(t, h, patterns, isKept), isTouched = (t: string) => !!knownOf(h)?.touched.test(t)
  let out = plain(s), was = s
  // Colour codes within a value, as `grep --color` puts them around what it found, or right before one keep it from being
  // found. Where that happened, the text goes without them.
  if (s.search(CODES) >= 0) { const bare = out.replace(CODES, ''); if (plain(bare) !== bare) out = plain(s.replace(CODES, '')) }
  // What touched a value, a short one or what a rule finds by the edge of a word, is found now that a placeholder stands there, and then what touched
  // that one. So a row of them takes a turn for each, where after three the values alone are looked for, in the lines that have one.
  for (let more = 3; more && out !== was && isTouched(out); more--) { was = out; out = plain(out) }
  return out !== was && isTouched(out) ? settled(out, t => isTouched(t) ? maskPlain(t, h, [], isKept) : t) : out
}
// Each line with `f` done to it until that changes nothing more, up to some twelve million characters in all.
const settled = (text: string, f: (line: string) => string) => {
  let left = 12_000_000
  return text.split('\n').map(line => { for (let was = ''; line !== was && left > 0; left -= line.length) { was = line; line = f(line) } return line }).join('\n')
}
// What keeps a pattern from knowing a value, as JSON, a URL, markdown or a regex writes the text around it: a backslash before a symbol
// of keys, addresses, hosts and phone numbers (`sk\_live`, `db\.internal`), an escape that ends right before a word (`\nhunter2`,
// `%3Dhunter2`, and the tab as `cat -A` shows it, `^Ihunter2`), and a `_` on each side of words in italics.
const SLASHES = /(?<!\\)\\+(?=[_\-.:@%+()\/])/g
const ESCAPE = '(?<!\\\\)\\\\+(?:[bfnrt]|u[\\dA-Fa-f]{4})|%(?:25){0,3}[\\dA-Fa-f]{2}|\\^[IM]'
// What stands around a short value where it is no part of a longer word: no letter, digit or `_`, but the end of an escape or of a colour
// code, or a `_` that opens or closes italics; nine of those in a row are no part of a word, and to look further takes the square of a
// long line of them. For most places in a text the last character before it tells, so that is looked at first.
const BEFORE = `(?:(?<!\\w)|(?<=[bfnrt\\dA-Fa-f_IM])(?<=${ESCAPE}|(?:^|[^A-Za-z0-9_\\\\]|${ESCAPE})(?:\\\\*_){1,8}|(?:\\\\*_){9})|(?<=[mGHJK])(?<=${COLOR}))`, BEHIND = '(?![A-Za-z0-9]|(?:\\\\*_){1,8}[A-Za-z0-9])'
const MARKS = `(${ESCAPE})(?=\\\\*\\w)|(?=[\\\\_])(?:(?<![A-Za-z0-9_\\\\])|(?<=${ESCAPE}))(?:\\\\*_)+|(?<![_\\\\])(?:\\\\*_)+(?!\\\\*_|[A-Za-z0-9])`
// Whether a text has some, and what they are. The backslashes alone first, as a value can start with a `_` of its own.
const WRITTEN: [RegExp, RegExp][] = [[new RegExp(SLASHES, ''), SLASHES], [new RegExp(MARKS), new RegExp(`${MARKS}|${SLASHES.source}`, 'g')]]
// a text without those, an escape as the line break it mostly is, and where in the text each character of that stands
const bareOf = (s: string, marks: RegExp) => {
  const at: number[] = []
  let bare = '', next = 0
  for (const m of [...s.matchAll(marks), { index: s.length, 0: '', 1: undefined }]) {
    bare += s.slice(next, m.index)
    while (next < m.index) at.push(next++)
    if (m[1]) { bare += '\n'; at.push(next) }
    next += m[0].length
  }
  return { bare, at }
}
// `f`, a masking, on `s` as it reads without them. What that finds is masked where it stands in `s`, as another
// spelling where it held one of them, so restore gives the text back as it stood. Where its place can't be told, as with a value
// over several lines that each have a prefix, `s` goes without them.
const asRead = (s: string, marks: RegExp, h: Held, f: (bare: string) => string) => {
  const { bare, at } = bareOf(s, marks), found = f(bare)
  if (found === bare) return s
  let out = '', done = 0, pos = 0
  for (const [i, x] of found.split(PH_SPLIT).entries()) {
    // a placeholder that stood in the text itself is text here
    const value = i % 2 && !bare.startsWith(x, pos) ? h.v.ph[x] : undefined, stood = value ?? x
    if (!bare.startsWith(stood, pos)) return found
    if (value) {
      const from = at[pos]!, to = at[pos + value.length - 1]! + 1, own = s.slice(from, to)
      out += s.slice(done, from) + (own === value ? x : respelled(h, own, x))
      done = to
    }
    pos += stood.length
  }
  return out + s.slice(done)
}
const maskPlain = (s: string, h: Held, patterns: readonly Pattern[], isKept: boolean) =>
  WRITTEN.reduce((out, [has, marks]) => has.test(out) ? between(out, part => has.test(part) ? asRead(part, marks, h, t => maskOnce(t, h, patterns, true)) : part) : out, maskOnce(s, h, patterns, isKept))
const maskOnce = (s: string, h: Held, patterns: readonly Pattern[], isKept: boolean) => {
  const swapped = patterns.reduce((acc, x) => between(acc, part => swap(part, h, x)), s)
  if (!holdsPh(swapped) && !h.byValue.size) return swapped
  const ruled = between(swapped, part => {
    let out = '', done = 0
    for (const { from, to, as } of namesIn(h, part)) { out += part.slice(done, from) + as(part.slice(from, to)); done = to }
    return out + part.slice(done)
  })
  const known = h.byValue.size ? knownOf(h) : null
  // One that names a session redact knows nothing of any more is no text about placeholders: as it stands, a call with it is refused
  const placeholder = (p: string) => isKept || p.startsWith(ESC) || p in h.v.ph || p.includes('@') ? p : ESC + p.slice(OPEN.length)
  // what the pattern found is a held value in some spelling, so one it can't tell which it is gets a placeholder of its own
  const text = (t: string) => known ? t.replace(knownIn(known, t), m => knownPh(h, known, m) ?? mint(h, m, 'SECRET', 'rule unknown')) : t
  return between(ruled, text, placeholder)
}

// The real values back in a string, and an escaped placeholder as its literal text; `missing`
// collects the placeholders the vault does not hold.
export const restore = (s: string, h: Held, missing?: Set<string>) =>
  holdsPh(s) ? s.replace(PH_OR_ESC, (p, esc: string, body: string) => esc ? '${' + body : h.v.ph[p.replace(`@${stampOf(h.id)}:`, ':')] ?? h.met?.get(p) ?? (missing?.add(p), p)) : s

// ---- A plan's file. Claude Code copies it into requests, and another session can carry it out, so a value in it stands as its
// placeholder, each with the session it is of.
const stamp = (s: string, h: Held) => s.replace(PLAIN_PH, p => p in h.v.ph ? p.replace(':?', `@${stampOf(h.id)}:?`) : p)
// A text with those as this session's own, where it knows the value.
const adopt = (s: string, h: Held) => s.includes('@') && holdsPh(s) ? s.replace(STAMPED, (p, n: string, of: string, label: string) => {
  const own = token(n, label), value = h.met?.get(p)
  return of === stampOf(h.id) && own in h.v.ph ? own : value === undefined ? p : mint(h, value, label, 'another session')
}) : s
// What an Edit replaces, as a file that holds such placeholders has it, a plan or a copy of one: one stands there with its
// session, as the value, or as Claude sees it. Undefined where the file has none of these.
const keptIn = (file: string, old: string, h: Held) => {
  let all = ['']
  for (const [i, part] of old.split(PH_SPLIT).entries()) {
    const value = i % 2 ? h.v.ph[part] : undefined
    const forms = value === undefined ? [part] : [stamp(part, h), value, part, ...[...h.met ?? []].flatMap(([p, v]) => v === value ? [p] : [])]
    all = all.flatMap(a => forms.map(f => a + f)).filter(a => file.includes(a)).slice(0, 50)
  }
  return all[0]
}

// the tools whose `command` a shell reads
const SHELLS: readonly string[] = ['Bash', 'Monitor']
// A tool's fields that go to a model (WebFetch's prompt, to the model that reads the page; the plan) or a
// search provider (WebSearch's query), or that are shown and run nothing (a description): none
// needs a real value, so restore leaves them masked.
const KEPT_FIELDS: Record<string, readonly string[]> = { ExitPlanMode: ['plan'], WebFetch: ['prompt'], WebSearch: ['query'], Bash: ['description'], Monitor: ['description'], Agent: ['description'] }

// A row's rewritable text: its text blocks and its tool results' content. Media, thinking and
// tool_use blocks pass as they are. The same array back where nothing changed.
const blocks = (content: any, f: (s: string) => string): any => {
  if (typeof content === 'string') return f(content)
  if (!Array.isArray(content)) return content
  const out = content.map((b: any) => b?.type === 'text' && typeof b.text === 'string' ? { ...b, text: f(b.text) }
    : b?.type === 'tool_result' ? { ...b, content: blocks(b.content, f) }
    : b)
  return out.some((b: any, i: number) => b.text !== content[i].text || b.content !== content[i].content) ? out : content
}
// the calls whose results a row holds
const blockIds = (content: any): string[] => Array.isArray(content) ? content.flatMap((b: any) => typeof b?.tool_use_id === 'string' ? [b.tool_use_id] : []) : []
// a /redact command line as the engine records it, its arguments in group 2
const REDACT_ARGS = /(<command-name>\/redact<\/command-name>[\s\S]*?<command-args>)[\s\S]*?(<\/command-args>)/g

// The input fields whose text lands in a file or runs. Bash is checked whole: a write that
// is no file write (`gh secret set --body`, `curl -d`) has no shape to tell it apart.
const WRITES: Record<string, string[]> = { Write: ['content'], Edit: ['old_string', 'new_string'], NotebookEdit: ['new_source'], Bash: ['command'] }

// why a rule, or a line in the short form, does not read; undefined when it does
const fault = (r: unknown) => { try { spec(r); return undefined } catch (err) { return (err as Error).message } }
const lineFault = (line: string) => { try { read(line); return undefined } catch (err) { return (err as Error).message } }
// A rule with no `enabled` is on: the person wrote it to mask, and a miss sends the value.
const isOn = (r: any) => r?.enabled !== false
// the rules that are on and read, compiled
const compile = (rules: readonly unknown[], from: string): Pattern[] => rules.flatMap(r => {
  if (fault(r) || !isOn(r)) return []
  const { src, flags, ...s } = spec(r)
  return [{ ...s, re: new RegExp(src, flags), by: `${from}: ${(r as Rule).name ?? src}` }]
})
// A pattern line of the old patterns file, with the comment line right above it as its name. A
// blank line ends a comment, so the header names nothing.
type Line = { line: string; name?: string }
const parse = (text: string): Line[] => {
  let name: string | undefined, inComment = false
  return text.split('\n').flatMap(raw => {
    const l = raw.trim()
    if (l.startsWith('#')) { if (!inComment) name = l.replace(/^#\s*/, '') || undefined; inComment = true; return [] }
    const at = name
    name = undefined
    inComment = false
    return l ? [{ line: l, name: at }] : []
  })
}
const PANE = 'redact'
// The values the pane draws at once. Claude Code refuses a pane of more than 20,000 nodes, a value takes up to 25 of them, and
// one refused is blank just when a full vault has the person come here.
const PAGE = 400
const TITLE = 'redact'
// The rules /redact and the pane keep: a JSON file of the user's, per user, for every project,
// next to settings.json, so they can edit it by hand. A new one holds EXAMPLES.
const FILE = 'redact-rules.json'
const YOURS = 'rule'
const json = (rules: readonly unknown[]) => JSON.stringify({ rules }, null, 2) + '\n'
// each session's vault, under its id, in the store; one untouched this long is dropped
const VAULT = 'vault:'
const KEEP_MS = 30 * 24 * 3600 * 1000
// what $.store.set says when the store, or one value, would pass its limit, in characters
const FULL = /the (?:store would be|value is) (\d+) characters, over the (\d+) limit/
const FULL_OWN = 'its store is full. Press "forget all" in /redact, or start a new session'
// how long the desktop pane's show draws a value
const PEEK_MS = 10_000

// The patterns file of the version before, which shipped these rules in code and turned one off
// with an `off <id>` line. Moved into a rules file once, when there is none: each pattern line
// that reads becomes a rule that is on, named by the comment above it, and an example is on
// where the old file left its rule on (`was`). `gone` names the other rules it left on, which mask
// nothing now; `lost` counts the lines that did not read. The old file stays where it is.
const OLD_FILE = 'redact-patterns.txt'
const OLD_RULES = ['private-key', 'vendor-token', 'bearer', 'url-password', 'flag', 'assigned', 'email']
const WAS = ['vendor-token', 'email'] // EXAMPLES' rule in the old file, in their order
const OFF = /^off[ \t]+(\S+)$/
export const migrate = (t: string) => {
  const lines = parse(t)
  const off = new Set(lines.flatMap(l => OFF.exec(l.line)?.[1] ?? []))
  const left = OLD_RULES.filter(id => !off.has(id))
  const examples = EXAMPLES.map((r, i) => ({ ...r, enabled: left.includes(WAS[i]!) }))
  let lost = 0
  const rules = lines.flatMap(l => {
    if (OFF.test(l.line)) return []
    try { return [{ ...l.name ? { name: l.name } : {}, ...read(l.line) }] } catch { lost++; return [] }
  })
  return { text: json([...examples, ...rules]), gone: left.filter(id => !WAS.includes(id)), lost }
}

// The file's rules as last read, and compiled, and where the file is; one per load. Read again at
// every masking, so an edit by hand or a rule another session added masks here too; a text that
// does not parse keeps the last rules (`broken` says why). The vault being loaded, and the queue
// its saves wait in; whether the terminal draws placeholders (`raw`), the settings patterns that
// did not compile and how many did (`extra`), and the status line last set. These helpers sit at
// the top of the file because the engine only follows `$` into such functions.
// `before` is the vault of the session before it in this process.
// `loose` has the places of the rules that are on and can miss a match, `warned` the patterns the person was told that of.
// `rewritten` and `asked` name the shell calls now running whose command redact changed, and those a permission rule asks
// about with their values in them; `reach` says how near a call came to the store, until its row is kept, `recorded` names
// the calls whose row is made of a masked record, `tasks` has the command of an output that comes back later, by its id,
// `far` the files that hold what git, an archive or another machine printed, and `calls` what tool.call knew of a call now
// running. `again` has the folders whose env files are to be read again after "forget all". `preamble` has the shell commands
// of a skill that is loading, by its name. `plans` has the plan files Claude Code named, each with its time and size once
// settled. `allowed` are the permission rules as the settings were read last. `unread` are the env files the person was told
// do not read, `pipes` those that are named pipes, `deaf` the ones of these that gave no answer in time. `start` is the
// folder the session started in. `withheld` is why the person was last told that a row was left out. `isWarned`: they were
// told that a signed request holds a value. `looked` has the texts of the last request as they were masked.
type Tab = 'session' | 'rules'
// help and guide open Session with its help shown: the Help tab became a toggle on each tab
const TABS: Record<string, Tab> = { '': 'session', show: 'session', session: 'session', rules: 'rules', patterns: 'rules', test: 'rules', guide: 'session', help: 'session' }
// A value from the rules file's `values`: its text, label, ignoreCase, and its index in the raw list
type Val = { text: string; label: string; ci: boolean; at: number }
// The folders of the project that hold an env file, as last looked for, when to look again, and the files as last read
type Waiting = { id: string; next: number; seen: Seen; dirs: string[] }
type Kept = { rules: unknown[]; compiled: Pattern[]; loose: number[]; warned: Set<string>; broken?: string; last?: string; sig?: string; file?: Promise<string>; seeded?: boolean; note: string; extra: number
  vault?: { id: string; held: Promise<Held> }; before?: Promise<Held>; env?: { id: string; seen: Seen }; envLoad?: { id: string; isDone: boolean; isLate: boolean; done: Promise<void> }; bang?: string; again?: string[]; envOn?: boolean; envSkip: string[]; values: Val[]; rawValues: unknown[]; valuesAt?: string; saving: Promise<unknown>; vars: Vars; rewritten: Set<string>; asked: Set<string>; reach: Map<string, Reach>; recorded: Set<string>; tasks: Map<string, string>; far: Set<string>; calls: Map<string, { source?: Source; isCarrying: boolean; isFilled: boolean; at: number }>; preamble: Map<string, string>; plans: Map<string, string>; allowed?: Set<string>; unread: Set<string>; pipes: Map<string, Pipe>; deaf: Set<string>; isWarned?: boolean; looked?: { known: Known | null; compiled: Pattern[]; all: Map<string, string>[] }; isStuck?: boolean; start?: string; waiting?: Waiting; homes?: Promise<Homes>; others?: Others; withheld?: string; raw: boolean; skipped: string[]; shown?: string; revealed: Set<string>; peek?: { p: string; timer: { cancel: () => void } }; cursor?: string; ruleAt?: number; arm?: string; opened?: boolean; tab: Tab; sample: string; help?: boolean; draft?: Draft }
// CLAUDE_CONFIG_DIR, else ~/.claude; USERPROFILE is Windows' HOME
const place = ($: EngineInterface, k: Kept) => k.file ??= (async () => {
  const dir = await $.env.get('CLAUDE_CONFIG_DIR') || `${await $.env.get('HOME') || await $.env.get('USERPROFILE') || '~'}/.claude`
  return `${dir.replace(/[\\/]+$/, '')}/${FILE}`
})()
// The file's text, undefined when it, or the old patterns file it would be made from, is there
// but did not read. None at all is made once per load, from the old patterns file when there is
// one (`migrate`, and a toast of what changed), else from the examples: a write that fails still
// masks with it.
const text = async ($: EngineInterface, k: Kept, path: string) => {
  if (await $.fs.exists(path).catch(() => true)) return $.fs.read(path).then(String, () => undefined)
  const old = path.replace(/[^\\/]+$/, OLD_FILE)
  const was = await $.fs.exists(old).catch(() => true) ? await $.fs.read(old).then(String, () => null) : undefined
  if (was === null) return undefined
  const moved = was === undefined ? undefined : migrate(was)
  const next = moved?.text ?? json(EXAMPLES)
  if (!k.seeded) {
    k.seeded = true
    await $.fs.write(path, next).then(
      () => {
        if (!moved) return
        const gone = moved.gone.length ? ` ${moved.gone.join(', ')} ${moved.gone.length > 1 ? 'were' : 'was'} on and ${moved.gone.length > 1 ? 'mask' : 'masks'} nothing now.` : ''
        const lost = moved.lost ? ` ${moved.lost} line${moved.lost > 1 ? 's' : ''} that did not read stayed behind.` : ''
        told($, `redact: your patterns moved from ${OLD_FILE} to ${FILE}; redact ships no built-in rules now.${gone}${lost} /redact rules lists what is on.`)
      },
      err => $.ui.log(`redact: ${FILE} not written: ${(err as Error)?.message ?? err}`, { to: 'debug' }))
  }
  return next
}
// the rules from the file's text, compiled again only when the text changed
const take = (k: Kept, t: string) => {
  if (t === k.last) return
  k.last = t
  let rules: unknown
  try { rules = JSON.parse(t)?.rules } catch {}
  if (!Array.isArray(rules)) { k.broken = 'is no JSON object with a rules list'; return }
  k.broken = undefined
  k.rules = rules
  k.envOn = JSON.parse(t).envFiles !== false
  // the env keys never seeded; anything but a list of strings skips none
  const skip = JSON.parse(t).envSkip
  const was = k.envSkip
  k.envSkip = Array.isArray(skip) && skip.every(x => typeof x === 'string') ? skip : []
  // seeding reads only changed files, so a key taken off the list is seeded only once all are read again
  if (JSON.stringify(was) !== JSON.stringify(k.envSkip)) k.env = undefined
  // literal values, each kept only as a picked value would be (pickable) under a label; the raw
  // list is what a save writes back, so an entry skipped here is never lost
  const vals = JSON.parse(t).values
  k.rawValues = Array.isArray(vals) ? vals : []
  k.values = k.rawValues.flatMap((x: any, at) => {
    const text = typeof x?.text === 'string' ? pickable(x.text) : undefined
    return text !== undefined && text === x.text && typeof x?.label === 'string' && LABEL.test(x.label) ? [{ text, label: x.label, ci: x.ignoreCase === true, at }] : []
  })
  k.compiled = compile(rules, YOURS)
  k.loose = rules.flatMap((r: any, i) => isOn(r) && !fault(r) && mayMiss(r) ? [i] : [])
}
const mayMiss = (r: Rule) => canMiss(r.pattern, r.ignoreCase)
// Tells the person once of each rule that can miss a match: a miss is silent, so a value then goes to
// Claude and nothing says so. `how` names the rule, by its place, as no text of a rule belongs in a toast.
const MISSES = 'can miss a match in long text and give no error: a group in it repeats, with a repeat inside'
const warn = ($: EngineInterface, k: Kept, found: { how: string; pattern: string }[]) => {
  const fresh = found.filter(x => !k.warned.has(x.pattern))
  for (const x of fresh) k.warned.add(x.pattern)
  if (fresh.length) told($, `redact: ${fresh.map(x => x.how).join(' and ')} ${MISSES}. The README's Limits say how to write it (/redact rules)`)
}
// Every masked event comes through here (a row, an attachment, a tool's description), so the file is read only when its
// time or size changed since the last read that took. A time of 0 is no time (a filesystem without one): read every time
const sync = async ($: EngineInterface, k: Kept) => {
  const path = await place($, k)
  const st = await $.fs.stat(path).catch(() => undefined)
  const sig = st?.mtimeMs ? `${st.mtimeMs}:${st.size}` : undefined
  if (sig && sig === k.sig) return
  const t = await text($, k, path)
  if (t !== undefined) { take(k, t); k.sig = sig }
  warn($, k, k.loose.map(i => ({ how: `rule ${i + 1}`, pattern: (k.rules[i] as Rule).pattern })))
}
// Writes the file's rules as `f` changes them, and the keys in `top`, its other keys kept; a file
// that did not read or parse is left alone, never written over. Undefined when saved, else why not.
const save = async ($: EngineInterface, k: Kept, f: (rules: unknown[]) => unknown[], top: object = {}) => {
  const path = await place($, k)
  const t = await text($, k, path)
  if (t === undefined) return `not saved: ${FILE} did not read`
  take(k, t)
  if (k.broken) return `not saved: ${FILE} ${k.broken}; fix it by hand`
  const next = JSON.stringify({ ...JSON.parse(t), ...top, rules: f(k.rules) }, null, 2) + '\n'
  try { await $.fs.write(path, next) } catch (err) { return `not saved: ${(err as Error)?.message ?? err}` }
  take(k, next)
  $.ui.invalidate('ui.render')
  return undefined
}
// a rule by its number, its name or its pattern; -1 when none is
const pick = (k: Kept, ref: string) => /^\d+$/.test(ref) && k.rules[Number(ref) - 1] !== undefined ? Number(ref) - 1
  : ref ? k.rules.findIndex((r: any) => r?.name === ref || r?.pattern === ref) : -1
// No reply names a rule by more than its number: a reply to a typed command can reach the model.
const NONE = 'no such rule. Use its number or name, as /redact rules lists them'
// turns a rule on or off
const turn = async ($: EngineInterface, k: Kept, ref: string, on: boolean) => {
  await sync($, k)
  const i = pick(k, ref)
  if (i < 0) return NONE
  if (isOn(k.rules[i]) === on) return `already ${on ? 'on' : 'off'}: rule ${i + 1}`
  return await save($, k, rules => rules.map((r, j) => j === i ? { ...r as object, enabled: on } : r))
    ?? `rule ${i + 1} ${on ? 'on' : 'off'}`
}
const add = async ($: EngineInterface, k: Kept, typed: string) => {
  if (!typed) return 'nothing added: give a regex'
  let rule: Rule
  try { rule = read(typed) } catch (err) { return `not added: ${(err as Error).message}` }
  return addRule($, k, rule)
}
const addRule = async ($: EngineInterface, k: Kept, rule: Rule) => {
  await sync($, k)
  const at = k.rules.findIndex((r: any) => r?.pattern === rule.pattern && (r?.replacement ?? 'SECRET') === rule.replacement)
  if (at >= 0) return `already there, as rule ${at + 1}`
  const isLoose = mayMiss(rule)
  if (isLoose) k.warned.add(rule.pattern) // the reply says it
  return await save($, k, rules => [...rules, rule]) ?? `added as rule ${k.rules.length}${isLoose ? `. It ${MISSES}` : ''}`
}
// Turns seeding from env files on or off: `envFiles` in the rules file, on when absent. Off keeps
// what it already put in the vault; on reads the files before the next prompt.
const envTurn = async ($: EngineInterface, k: Kept, on: boolean) => {
  await sync($, k)
  if ((k.envOn !== false) === on) return `env files already ${on ? 'on' : 'off'}`
  return await save($, k, rules => rules, { envFiles: on })
    ?? (on ? 'env files on, from the next prompt' : 'env files off. Values already masked stay masked')
}
// /redact mask LABEL: text, a literal value kept in the rules file's `values` and put in the
// session's vault at once. No reply names the value: a reply to a typed command can reach the model.
const maskValue = async ($: EngineInterface, k: Kept, typed: string) => {
  const [, label = '', rest = ''] = /^([^:\s]*)\s*:\s*([\s\S]*)$/.exec(typed) ?? []
  if (!LABEL.test(label)) return 'not added: give LABEL: text, the label in capitals, digits and _'
  const text = pickable(rest)
  if (!text) return 'not added: a value needs 4 to 16384 characters with a letter or digit'
  await sync($, k)
  const had = k.values.find(v => v.text === text)
  if (had) return `already there, as value ${had.at + 1}`
  const not = await save($, k, rules => rules, { values: [...k.rawValues, { text, label }] })
  if (not) return not
  // one that can't save the vault throws, with the value in it
  await seedValues($, k).catch(() => {})
  return `masked as ${label} from now on, kept as value ${k.rawValues.length}${await unsaved($, k, await hold($, k))}`
}
// drops the rules file's value the pane drew; what the vault holds stays masked this session. Found
// by its text and label, not the drawn index: the file may have been edited since the pane drew.
const removeValue = async ($: EngineInterface, k: Kept, drawn: { text: string; label: string; at: number }) => {
  await sync($, k)
  const same = (x: any) => x?.text === drawn.text && x?.label === drawn.label
  const at = same(k.rawValues[drawn.at]) ? drawn.at : k.rawValues.findIndex(same)
  if (at < 0) return 'no such value'
  return await save($, k, rules => rules, { values: k.rawValues.filter((_, j) => j !== at) })
    ?? `removed value ${at + 1}. Already masked, it stays masked this session`
}
const remove = async ($: EngineInterface, k: Kept, ref: string) => {
  await sync($, k)
  const i = pick(k, ref)
  if (i < 0) return NONE
  return await save($, k, rules => rules.filter((_, j) => j !== i)) ?? `removed rule ${i + 1}`
}
// the refusal prefixes of turn, add, remove and save's replies, which the pane's note draws as a warning
const REFUSED = /^(not added|not saved|not done|nothing added|already|no such|env files already)/

// /redact's reply to its arguments, undefined for the pane. It answers in a toast, never as text:
// a command's output row is one the model reads, and none of /redact is its business
// (prompt.submit drops the line itself).
const USAGE = 'show | rules | help | test [text] | add <rule> | remove <n|name> | on <n|name> | off <n|name> | env on|off | mask <LABEL: text>'
// A reply is its text, raw; `/redact test` adds the vault to hide it with (its trial, which holds
// the session's and what the sample matched). The caller composes the whole toast line and hides
// it once: no prefix or cleanup step comes after the hiding.
type Reply = string | { text: string; vault: Held }
const answer = async ($: EngineInterface, k: Kept, fromSettings: Pattern[], args: string): Promise<Reply | undefined> => {
  const [, verb = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(args) ?? []
  if (verb === 'add') return add($, k, rest)
  if (verb === 'mask') return maskValue($, k, rest)
  if (verb === 'off' || verb === 'on') return turn($, k, rest, verb === 'on')
  if (verb === 'remove') return remove($, k, rest)
  if (verb === 'env' && (rest === 'on' || rest === 'off')) return envTurn($, k, rest === 'on')
  if (verb === 'test' && rest) {
    await sync($, k)
    // read first: unread, nothing is changed and the pane is not opened
    let h: Held
    // fixed words: the store's error could carry anything, and there is no vault to hide it with
    try { h = await hold($, k) } catch { return { text: 'not tested, the vault could not be read', vault: fresh() } }
    k.tab = 'rules'; k.note = ''; k.sample = rest
    await $.ui.open({ id: PANE, title: TITLE, focus: true }); k.opened = true
    $.ui.invalidate('ui.render')
    const { trial, out, hits } = tryOn(rest, h, [...k.compiled, ...fromSettings])
    const warn = inside(out, trial) ? `. ${INSIDE}` : ''
    return { text: (hits.length ? `→ ${out} (${hits.map(x => `${x.p} by ${x.by}`).join(', ')})` : k.compiled.length + fromSettings.length ? 'no rule matched' : 'no rule matched: none is on') + warn, vault: trial }
  }
  const tab = !rest ? TABS[verb] : undefined
  if (tab) { k.tab = tab; k.note = ''; if (verb === 'help' || verb === 'guide') k.help = true; await $.ui.open({ id: PANE, title: TITLE, focus: true }); k.opened = true; return undefined }
  return `usage: /redact ${USAGE}`
}

// A session with no vault yet may carry rows already: a fork (`--fork-session`) gets a new id but
// its parent's rows, and the API names no parent. The highest number in them is reserved,
// so an old placeholder stays refused instead of restoring to a new value of the same number.
// Rows that can't be read reserve nothing: a new session has none, and a fork's then numbers from 1.
// A row can hold any text, so a number past MAX_N reserves nothing: past 2^53, +1 stops counting
// and new values would share one placeholder.
const carried = async ($: EngineInterface, h: Held): Promise<Held> => {
  let rows = ''
  try { rows = JSON.stringify(await $.session.messages()) } catch { return h }
  for (const [, n] of rows.matchAll(PLAIN_PH)) if (Number(n) <= MAX_N) h.v.n = Math.max(h.v.n, Number(n))
  return h
}
// The vault of the session the hook runs in, read from the store once per session id (a /clear
// starts a new one), every hook of that id sharing the one read, so two never number apart. A
// read that fails is tried again by the next hook.
const load = async ($: EngineInterface, id: string): Promise<Held> => {
  const v: any = await $.store.get(VAULT + id)
  if (!v || typeof v.ph !== 'object' || typeof v.n !== 'number') return carried($, fresh(id))
  const vault: Vault = JSON.parse(JSON.stringify(v)) // the store's copy may be frozen
  return { id, v: vault, byValue: new Map(Object.entries(vault.ph).map(([p, x]) => [x, p])), dirty: false }
}
const hold = async ($: EngineInterface, k: Kept) => {
  const id = await $.session.id()
  if (k.vault?.id !== id) {
    k.revealed.clear() // a new session numbers from 1 again: no reveal carries over to its placeholders
    k.withheld = undefined
    k.peek?.timer.cancel(); k.peek = undefined
    const held = load($, id)
    k.before = k.vault?.held
    k.vault = { id, held }
    held.catch(() => { if (k.vault?.held === held) k.vault = undefined })
  }
  return k.vault.held
}
// Reads the values behind another session's placeholders in a text from that session's vault: a plan of it, a copy of one, or
// the first prompt of a new session that carries one out. This session gets placeholders of its own for them.
const meet = async ($: EngineInterface, k: Kept, s: string) => {
  if (s.search(STAMPED) < 0) return
  const h = await hold($, k), all = [...s.matchAll(STAMPED)].filter(m => m[2] !== stampOf(h.id) && !h.met?.has(m[0]))
  if (!all.length) return
  const keys = (await $.store.keys()).filter(key => key.startsWith(VAULT))
  for (const of of new Set(all.map(m => m[2]!))) {
    const key = keys.find(x => stampOf(x.slice(VAULT.length)) === of), v: any = key === undefined ? undefined : await $.store.get(key)
    for (const [p, n, by, label] of all) { const value = by === of ? v?.ph?.[token(n!, label!)] : undefined; if (typeof value === 'string') (h.met ??= new Map()).set(p, value) }
  }
}
// Puts the values in a text that only the session before knows in this one's vault, as Claude Code can open a session with what
// was written in the last.
const inherit = async ($: EngineInterface, k: Kept, s: string) => {
  const h = await hold($, k), before = await k.before?.catch(() => undefined)
  if (!before) return
  const trial = trialOf(before)
  for (const p of mask(s, trial, []).match(PLAIN_PH) ?? []) { const value = s.includes(p) ? undefined : trial.v.ph[p]; if (value !== undefined) mint(h, value, labelOf(p), 'another session') }
  // it goes on with the plan's file, whose name can hold a value that the text does not
  for (const [p, value] of Object.entries(before.v.ph)) if (labelOf(p) === PLAN && before.v.by?.[p] === MADE_BY) mint(h, value, PLAN, MADE_BY)
}
// whether the terminal of this machine is all that draws the session
const isTerminalOnly = async ($: EngineInterface) => { const s = await $.session.surfaces().catch(() => []); return s.length === 1 && s[0] === 'terminal' }
// Whether a message's recipient reads this session's vault: a subagent of it, as SendMessage names
// one (its id or name), or `main` when a subagent sends; a name an agent of another kind also
// holds is not one. A list that can't be read says no, so placeholders go escaped.
const sharesVault = async ($: EngineInterface, to: string, from?: string) => {
  const agents = (await $.agent.list().catch(() => [])) as AgentInfo[]
  const sub = (named: AgentInfo[]) => named.length > 0 && named.every(a => a.kind === 'local_agent')
  if (to === 'main') return !!from && sub(agents.filter(a => a.id === from))
  return sub(agents.filter(a => a.id === to || a.name === to))
}
// A toast that never throws: a catch's notice of what it left out (the model never learns it is
// missing), a refusal the person should see.
const told = ($: EngineInterface, text: string) => { try { $.ui.toast(text) } catch {} }
// The indicator under the prompt, as the pane's status shows it: on while a rule or the env files
// mask, off when nothing does, a fault to fix. Drawn at the StatusLine site, not by $.ui.status,
// which the engine draws as a warning whatever it says.
const light = (k: Kept) =>
  k.broken ? { on: false, text: 'redact: rules file broken (/redact rules)' }
  : k.skipped.length ? { on: false, text: `redact: skipped pattern ${k.skipped.join(', ')} (/redact show)` }
  : k.compiled.length + k.extra || k.envOn !== false ? { on: true, text: 'redact', tail: k.raw ? "Claude's view" : undefined }
  : { on: false, text: 'redact off' }
// Redraws the indicator when what it says changes; once, clears a line an earlier version pinned.
// What the pane and the desktop widget count is in the key too: the rules on, the env files, and
// the session's vault and its size.
const badge = ($: EngineInterface, k: Kept, h?: Held) => {
  const line = JSON.stringify([light(k), k.compiled.length, k.envOn !== false, h ? [h.id, h.byValue.size] : null])
  if (line === k.shown) return
  if (k.shown === undefined) try { $.ui.status(undefined) } catch {}
  k.shown = line
  try { $.ui.invalidate('ui.render') } catch {}
}
// Drops a placeholder from the vault. Its number is never handed out again (`n` stays), so a row
// still holding it never restores to another value: a call naming it is refused, and the value,
// matched again, masks under a new number.
const drop = (h: Held, p: string) => {
  const value = h.v.ph[p]
  if (value === undefined) return false
  delete h.v.ph[p]
  delete h.v.by?.[p]
  delete h.v.ci?.[p]
  delete h.v.env?.[p]
  h.byValue.delete(value)
  h.known = h.lengths = undefined
  h.dirty = true
  return true
}
// Saves what the person changed in the vault. Failing, it is saved before anything more is sent to Claude: said, not thrown.
const unsaved = ($: EngineInterface, k: Kept, h: Held) => keep($, k, h).then(() => '', err => `. Not saved yet: ${String(err?.message).includes(FULL_OWN) ? FULL_OWN : 'it is saved before anything more is sent to Claude'}`)
// A placeholder goes with its variants, one value in all its spellings. The keys they were
// seeded from go in `envSkip`, so the value stays out when its file changes; a value seeded
// before the vault kept its key is only forgotten.
const forget = async ($: EngineInterface, k: Kept, p: string) => {
  const h = await hold($, k)
  const base = baseOf(p)
  const kin = Object.keys(h.v.ph).filter(q => baseOf(q) === base)
  const keys = [...new Set(kin.map(q => h.v.env?.[q]).filter((x): x is string => x !== undefined))]
  if (!kin.filter(q => drop(h, q)).length) return 'already forgotten'
  const not = await unsaved($, k, h)
  badge($, k, h)
  const said = (kin.length > 1 ? `forgot ${base} and its other spellings. Claude can no longer use them` : `forgot ${p}. Claude can no longer use it`) + not
  if (!keys.length) return said
  await sync($, k)
  const add = keys.filter(x => !k.envSkip.includes(x))
  if (!add.length) return said
  const stays = await save($, k, rules => rules, { envSkip: [...k.envSkip, ...add] })
  const its = keys.length > 1 ? 'its env keys' : 'its env key'
  return stays ? `${said}; ${its} stay${keys.length > 1 ? '' : 's'} seeded, ${stays}` : `${said}, and ${its} ${keys.length > 1 ? 'are' : 'is'} no longer seeded`
}
// Every placeholder at once, in one save. What the env files and the rules file's `values` hold goes in again before the next
// masking, under new numbers: no file changed, so nothing else would keep it from Claude.
const forgetAll = async ($: EngineInterface, k: Kept) => {
  const h = await hold($, k)
  const n = Object.keys(h.v.ph).filter(p => drop(h, p)).length
  k.again = [...new Set([...k.env?.seen.keys() ?? []].map(parent))]
  k.env = k.envLoad = k.valuesAt = undefined
  const not = await unsaved($, k, h)
  badge($, k, h)
  return `forgot ${n}. Claude can no longer use ${n === 1 ? 'it' : 'them'}${not}`
}
// Text the person picked to mask, as the desktop's right-click menu hands it: trimmed, and only
// what a rule could have masked (a letter or digit, no placeholder or part of one in it). 4
// characters at least: a picked value masks all session, a short one as a whole word, so a slip onto `a` or
// `the` would hide that word everywhere. 16 KB at most (a private key fits): every vault value
// joins the pattern run over every row. No control character but tab and line breaks: the
// terminal's pane draws a value, and a Text takes no other. Undefined otherwise.
const pickable = (s: string | undefined) => {
  const v = s?.trim()
  return v && v.length >= 4 && v.length <= 16384 && ALNUM.test(v) && !/REDACT_\d|:\?[A-Z][A-Z0-9_]*\}/.test(v) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v) ? v : undefined
}
// Text as a Text takes it: line ends as \n (lf), then each other control character but tab drawn
// as � (clean). For drawing only: what is masked or matched is the text as given. Either step
// can form a value the vault holds (`a\r\nb` to `a\nb`): where none may show, seen() hides them
// around each step.
const lf = (s: string) => s.replace(/\r\n?/g, '\n')
const clean = (s: string) => s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '�')
// Every value the vault holds swapped for its placeholder wherever it stands, inside a word too,
// for drawing a sample off the terminal or in a toast: masking leaves `tok_` and a short value
// (`standsOut`) as they are, and that is what Claude gets, but no value the vault holds is drawn there.
const hide = (s: string, h: Held) => standing(s, h).sort((a, b) => b.length - a.length)
  .reduce((acc, v) => between(acc, part => part.split(v).join(h.byValue.get(v)!)), s)
// The vault's values that stand in a text. A pane draws hundreds of short ones, so there each piece of the text is looked up
// rather than each value looked for.
const standing = (s: string, h: Held) => {
  const lengths = h.lengths ??= [...new Set([...h.byValue.keys()].map(v => v.length))]
  if (s.length * lengths.length > h.byValue.size) return [...h.byValue.keys()].filter(v => s.includes(v))
  const found = new Set<string>()
  for (const n of lengths) for (let i = 0; i + n <= s.length; i++) { const x = s.slice(i, i + n); if (h.byValue.has(x)) found.add(x) }
  return [...found]
}
// `s` drawn as a Text takes it with no value the vault holds in it: hidden before and after each
// step that changes the text, so no step forms one
const seen = (s: string, h: Held) => hide(clean(hide(lf(hide(s, h)), h)), h)
// whether `s` still carries a value the vault holds, inside a word, where masking leaves a short one
const inside = (s: string, h: Held) => s.split(PH_SPLIT).some((part, i) => i % 2 === 0 && [...h.byValue.keys()].some(v => part.includes(v)))
const INSIDE = 'A short value already masked stands inside a word here, so Claude gets it as it is'
// A copy of a vault to try masking on: the session's numbering, nothing written back.
const trialOf = (h: Held): Held => ({ ...fresh(h.id), v: Object.fromEntries(Object.entries(h.v).map(([k, x]) => [k, x && typeof x === 'object' ? { ...x } : x])) as Vault, byValue: new Map(h.byValue), known: h.known })
// What Claude would get from `s`, masked against a copy of the session's vault as the real masking
// runs (a held value masks, a held placeholder stays), and what that masking added: placeholders
// the output carries more often than `s` did.
const tryOn = (s: string, h: Held, patterns: readonly Pattern[]) => {
  const trial = trialOf(h)
  const out = mask(s, trial, patterns)
  const times = (t: string, p: string) => t.split(p).length - 1
  return { trial, out, hits: masked(trial).filter(x => times(out, x.p) > times(s, x.p)) }
}
// Masks `value` from now on under SECRET, as a rule's match is: in the rows recorded after this, and
// in every request that leaves after it.
// Saved first, in the save queue, and put in the live vault only once saved: no masking uses its
// placeholder before a --resume could restore it, a failed save leaves the vault as it was (clean,
// so later prompts are not withheld for it), and a second press waits for the first.
const PICKED = 'picked in the desktop app'
const pin = async ($: EngineInterface, k: Kept, value: string) => {
  // the session's vault read in the queue, so a /clear during an earlier save is followed
  const run = k.saving.catch(() => {}).then(async () => {
    const h = await hold($, k)
    const had = h.byValue.get(value)
    if (had) return { h, said: `already masked as ${had}` }
    const t = trialOf(h)
    mint(t, value, 'SECRET', PICKED)
    t.v.at = await $.clock.now()
    await storeVault($, h.id, t.v)
    // Clean before and after the save, nothing changed the vault (every mint and drop dirties
    // it): what was saved is it with the pick. Else it stays dirty, and the next save writes it.
    const untouched = !h.dirty
    const p = mint(h, value, 'SECRET', PICKED)
    if (untouched) h.v.at = t.v.at, h.dirty = false
    else {
      // Changed meanwhile (another value may hold the saved number, so the pick has another):
      // the vault as it is now saved here, clean only if nothing changed it during this save.
      // Failing, it stays dirty, and the next masking saves it before it sends anything.
      // a mint always moves `n` or `vn`, so a mint and a forget during the save still read as a change
      const state = () => JSON.stringify([h.v.n, h.v.vn, h.v.ph])
      const was = state()
      try { h.v.at = await $.clock.now(); await storeVault($, h.id, h.v); if (state() === was) h.dirty = false }
      catch { return { h, said: `masked as ${p} for now, but not saved yet: it is saved before anything more is sent to Claude` } }
    }
    return { h, said: `masked as ${p}: this exact text, ${standsOut(value) ? 'wherever it stands' : 'as a whole word'}, from the next request to Claude on` }
  })
  k.saving = run.catch(() => {})
  const { h, said } = await run
  badge($, k, h)
  return said
}
// What the pane lists: each placeholder, its value, and the rule or pattern that masked it, a
// variant right after its number's other spellings.
const masked = (h: Held) => {
  const first = new Map<string, number>()
  const xs = Object.entries(h.v.ph).map(([p, v], i) => (first.has(baseOf(p)) || first.set(baseOf(p), i), { p, v, by: h.v.by?.[p] ?? 'rule unknown' }))
  return xs.sort((a, b) => first.get(baseOf(a.p))! - first.get(baseOf(b.p))!)
}
// Saves the vault when a masking added to it, one save at a time so an older copy never lands
// last. A save that fails throws, and the hook withholds: a --resume would not find the value.
const keep = ($: EngineInterface, k: Kept, h: Held) => {
  if (!h.dirty) return Promise.resolve()
  return k.saving = k.saving.catch(() => {}).then(async () => {
    if (!h.dirty) return
    h.dirty = false
    try { h.v.at = await $.clock.now(); await storeVault($, h.id, h.v) }
    catch (err) { h.dirty = true; throw err }
  })
}
// Writes a vault to the store. The store holds 4 MiB for all sessions: full, the vaults unused
// longest make room, a tenth of it, so the next saves need not drop more. A vault that is too big on
// its own drops none.
const storeVault = async ($: EngineInterface, id: string, v: Vault) => {
  const key = VAULT + id
  const set = () => $.store.set(key, v).then(() => undefined, err => { const m = FULL.exec(String((err as Error)?.message ?? err)); if (m) return m; throw err })
  let full = await set()
  if (!full) return
  // the limit is on the JSON without its indents, though the file has them
  const size = (x: unknown) => JSON.stringify(x)?.length ?? 0, limit = Number(full[2])
  if (size(v) > limit) throw new Error(FULL_OWN)
  const others: { key: string; at: number; size: number }[] = []
  for (const other of await $.store.keys()) {
    if (!other.startsWith(VAULT) || other === key) continue
    const x: any = await $.store.get(other)
    others.push({ key: other, at: typeof x?.at === 'number' ? x.at : 0, size: size(x) })
  }
  others.sort((a, b) => b.at - a.at)
  let gone = 0
  while (full) {
    let need = Number(full[1]) - limit + limit / 10
    if (!others.length) throw new Error(FULL_OWN)
    while (need > 0 && others.length) { const x = others.pop()!; await $.store.delete(x.key); need -= x.size; gone++ }
    full = await set()
  }
  told($, `redact: its store was full (4 MiB), so it dropped the values of the ${gone === 1 ? 'session' : `${gone} sessions`} unused longest. Resumed, ${gone === 1 ? 'that one refuses its' : 'those refuse their'} placeholders.`)
}
// The home folder and Claude Code's own: the one the environment names, where it leads (a link to a dotfiles repo), and the
// one every other session has. `more`: each other `~/.claude*`, as CLAUDE_CONFIG_DIR can name one, and a folder whose store a
// call named; looked for once a call comes near one.
type Homes = { vars: Values; home: string; config: string[]; more?: Promise<string[]> }
const homes = ($: EngineInterface, k: Kept) => k.homes ??= (async (): Promise<Homes> => {
  const none = () => undefined, home = await $.env.get('HOME').catch(none) || await $.env.get('USERPROFILE').catch(none) || '/'
  const config = join(home, await $.env.get('CLAUDE_CONFIG_DIR').catch(none) || '.claude')
  const real = (await $.fs.stat(config, { resolve: true }).catch(() => undefined))?.realPath
  return { vars: new Map([['HOME', [home]], ['CLAUDE_CONFIG_DIR', [config]]]), home, config: [...new Set([config, join(config, real ?? '.'), join(home, '.claude')])] }
})()
const allConfigs = async ($: EngineInterface, k: Kept) => {
  const h = await homes($, k)
  const more = await (h.more ??= $.fs.list(h.home).then(all => all.filter(f => /^\.claude/.test(f.name) && f.kind !== 'file').map(f => join(h.home, f.name)), () => []))
  return [...new Set([...h.config, ...more])]
}
const isStoreFile = (name: string) => /^redact_.*\.json$/.test(name)
// Every other vault's values: to look for in a text, those that stand out alone (`near`) or all from 4 characters up
// (`named`), and as an entry holds them. From every store file of redact on this machine, as another way to install it, or
// another configuration folder, has a file of its own. Read again once one of them changed.
type Others = { sig: string; near: Finder; named: Finder; labels: Map<string, string>; isTheirs: Judge['isTheirs'] }
const otherVaults = async ($: EngineInterface, k: Kept): Promise<Others> => {
  const own = VAULT + (await $.session.id()), files: { path: string; sig: string }[] = []
  for (const c of await allConfigs($, k)) for (const f of await $.fs.list(`${c}/plugins/store`).catch(() => [])) if (isStoreFile(f.name)) files.push({ path: `${c}/plugins/store/${f.name}`, sig: `${f.name} ${f.size} ${f.mtimeMs}` })
  const sig = [own, ...files.map(f => f.sig)].join('\n')
  if (files.length && k.others?.sig === sig) return k.others
  const vaults: any[] = []
  for (const f of files) try { for (const [key, v] of Object.entries(JSON.parse(await $.fs.read(f.path)))) if (key.startsWith(VAULT) && key !== own) vaults.push(v) } catch {}
  // where the file did not read, this install's own
  if (!vaults.length) for (const key of await $.store.keys().catch(() => [])) if (key.startsWith(VAULT) && key !== own) vaults.push(await $.store.get(key).catch(() => undefined))
  const labels = new Map<string, string>(), values: string[] = []
  for (const v of vaults) for (const [p, x] of Object.entries(v?.ph ?? {})) {
    if (typeof x !== 'string') continue
    // a private key also by its lines, as they come back with line numbers
    for (const l of [x, ...x.includes('\n') ? x.split(/\r?\n/).filter(standsOut) : []]) if (!labels.has(l)) labels.set(l, labelOf(p))
    values.push(x)
  }
  const all = [...labels.keys()], late = (make: () => Finder): Finder => { let made: Finder | undefined; return (s, swap) => (made ??= make())(s, swap) }
  // a value however its quotes and backslashes are escaped
  const bare = (s: string) => s.replace(/\\+/g, '')
  let held: Set<string> | undefined
  const isTheirs = (value: string, isCut: boolean) => { held ??= new Set(values.flatMap(x => spellings(x).map(bare))); const v = bare(value); return held.has(v) || (isCut && v.length >= 4 && [...held].some(x => x.startsWith(v))) }
  return k.others = { sig, near: late(() => finder(all.filter(standsOut))), named: late(() => finder(all)), labels, isTheirs }
}
// The top of the repository a folder is in, or the folder itself where it is in none.
const repositoryOf = async ($: EngineInterface, folder: string) => {
  for (let at = folder, was = ''; at !== was; was = at, at = parent(at)) if (await $.fs.exists(join(at, '.git')).catch(() => false)) return at
  return folder
}
// A command as it stands to the folder it runs in: `$(pwd)` and the repository's top written out, and every path it names.
const commandAt = async ($: EngineInterface, k: Kept, command: string) => {
  const cwd = join(await $.session.cwd().catch(() => '/'), '.'), root = command.includes('--show-toplevel') ? await repositoryOf($, cwd) : cwd
  const text = placed(command, cwd, root), found = pathsIn(text, new Map([...(await homes($, k)).vars, ['PWD', [cwd]]]))
  return { cwd, root, text, ...found, bases: basesOf(cwd, found.moves) }
}
// How near what a call or a row shows came to the store.
const reached = async ($: EngineInterface, k: Kept, s: Source, printed: string): Promise<Reach> => {
  const { vars, config } = await homes($, k), { paths, bases, text } = await commandAt($, k, s.command ?? '')
  // a command works in its folder, whatever it names
  const beside = s.names.filter(n => n !== s.command), all = [...beside.flatMap(n => readings(n, vars)).map(p => join(bases[0]!, p)), ...s.command === undefined ? [] : [...bases, ...paths.flatMap(p => bases.map(b => join(b, p)))]]
  const texts = [...beside, text], of = (folders: readonly string[]) => { const each = folders.map(c => reachOf(texts, all, printed, c)); return each.find(r => r === 'named') ?? each.find(Boolean) }
  const near = of(config)
  if (!near && !texts.some(t => /\.claude|plugins[\\/]+store/.test(t))) return undefined
  // a store elsewhere, as in a backup, where redact's files are in it
  const folders = await allConfigs($, k)
  const shown = /^(?:==> )?([^\n]{0,300}?[\\/]plugins[\\/]+store[\\/]+)redact_[\w.-]*\.json/im.exec(printed.replace(CODES, ''))?.[1]
  for (const c of new Set([...all, ...shown ? bases.map(b => join(b, shown)) : []].flatMap(p => /^(.+)\/plugins\/store(?:\/|$)/.exec(p)?.[1] ?? []))) if (openAt(c) < 0 && !folders.includes(c) && (await $.fs.list(`${c}/plugins/store`).catch(() => [])).some(f => isStoreFile(f.name))) { folders.push(c); (await (await homes($, k)).more)?.push(c) }
  return of(folders)
}
// Masks a text a call or a row shows, with nothing of another session in it. Where the store itself was named, other
// sessions' values are left out. Near it, one that can be nothing else is masked as any value is, with a placeholder of this
// session, so that a file that holds it can still be edited: 200 at most, as a list of them is the store's. `isRaw`: the text
// was not masked before.
const covering = async ($: EngineInterface, k: Kept, h: Held, m: (s: string) => string, reach: Reach, isRaw: boolean, text: string): Promise<(s: string) => string> => {
  const theirs = reach || holdsEntry(text.replace(CODES, '')) ? await otherVaults($, k) : undefined
  if (!theirs) return m
  const judge: Judge = { isNamed: reach === 'named', isTheirs: theirs.isTheirs, isOurs: isRaw ? undefined : p => p in h.v.ph }
  let left = reach === 'near' ? 200 : 0
  const swap = (v: string, stood: string) => {
    if (left-- <= 0) return THEIRS
    const label = theirs.labels.get(v)!, p = mint(h, v, label, 'another session')
    return stood === v ? p : mint(h, stood, label, 'another session', false, p)
  }
  const cover = (s: string) => { const out = m(withhold(s, judge)); return reach ? between(out, part => theirs[reach](part, swap)) : out }
  return s => {
    const out = cover(s)
    if (s.search(CODES) < 0) return out
    // colour codes in an entry or a value keep it from being found: then the text goes without them
    const bare = out.replace(CODES, ''), all = cover(bare)
    return all === bare ? out : all
  }
}
// Marks the session's vault as used now, so `prune` goes by last use: a session resumed for weeks
// that masks nothing new keeps its vault. In the save queue, so it never lands over a newer copy.
const touch = ($: EngineInterface, k: Kept) => k.saving = k.saving.catch(() => {}).then(async () => {
  const h = await hold($, k)
  if (!Object.keys(h.v.ph).length) return // an empty vault is not stored
  h.v.at = await $.clock.now()
  await storeVault($, h.id, h.v)
})
const GUIDE_ID = 'redact:placeholders'
export const PLACEHOLDER_GUIDE = [
  `Tokens shaped like ${token('n', 'LABEL')} (such as ${token('n', 'API_KEY')}) stand for real values, which you do not see. Each works as the real value in any tool's input: commands, code, edits, URLs.`,
  '- Copy a token exactly as it appears, the same way for every tool. Do not ask the user for the underlying value, treat it as missing/template text, or change its number or label.',
  `- Letters after the number (${token('nb', 'LABEL')}) mark another spelling of the same value (another case, URL-encoded, with backslashes in it): one value, so treat it as the same thing, but use each token where its spelling belongs, and the one without letters for the plain value.`,
  '- In Bash, put it in double quotes where you can; in single quotes or a quoted heredoc it works too, but may need the user\'s approval. It is a shell variable there, so a special character in the value needs no escaping by you.',
  '- Do not inspect, decode, slice, or probe a token to reveal its underlying value (e.g., via echo, base64, xxd, or scripts); only transform one when the task itself requires it (such as encoding a credential for a config or header).',
  '- Work silently with them: do not mention redaction or placeholders to the user unless asked or a tool call refuses one.',
  `- Every tool receives the real value (including git commits, PR bodies, and web/MCP calls): placing a token there publishes the real value. To write a token literally as text, escape it as ${ESC}n:?LABEL}.`,
].join('\n')
export const COMPACT_NOTE = `Preserve any ${token('n', 'LABEL')} tokens verbatim in the summary; they stand for real values and work as them in any tool's input.`
export const SUBAGENT_NOTE = `Note: Tokens shaped like ${token('n', 'LABEL')} stand for real values and work as them in any tool's input. Copy them exactly without asking for real values, probing to reveal them, or mentioning masking unless asked; letters after the number (${token('nb', 'LABEL')}) mark another spelling of the same value; escape literal text as ${ESC}n:?LABEL}.`

// Claude's view marks each held value a row still carries unmasked (kept before it was masked)
const unmasked = (h: Held) => (s: string) => {
  const known = knownOf(h)
  return known ? between(s, part => { const at = [0, ...spots(h, known, part)]; return at.map((from, i) => part.slice(from, at[i + 1])).join(MARK) }) : s
}
// What a transcript row is drawn through: on the terminal, its real values, or in Claude's view
// its unmasked values marked; `undefined` where it is drawn as kept.
const draw = async ($: EngineInterface, k: Kept, surface: string, v: unknown): Promise<((s: string) => string) | undefined> => {
  if (surface !== 'terminal') return
  if (!k.raw) {
    if (!holdsPh(JSON.stringify(v) ?? '')) return
    const h = await hold($, k)
    return s => restore(s, h)
  }
  const h = await hold($, k)
  return h.byValue.size ? unmasked(h) : undefined
}

// what failed in redact's own words, which hold no value
const ownCause = (error: { kind: string; message?: string }) => [FULL_OWN, TOO_MANY].find(x => error.message?.includes(x)) ?? (error.kind === 'timeout' && !error.message ? 'it took too long' : undefined)
// Why something failed, for the person, Claude or the debug log. The cause can quote a value: what the
// vault holds, a rule matches or the person picked (`also`) is hidden in it before it is cut, as a part of
// a value is not known for one. With no vault to hide it with it is not given. `isQuick`: undefined where
// hiding could take the second that a .catch has: past it, what the hook was to mask goes out. Never throws,
// as a .catch calls it.
const cause = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[], error: { kind: string; message?: string }, also?: string, isQuick = false): Promise<string | undefined> => {
  const what = error.kind === 'timeout' ? 'it took too long' : 'it failed', message = error.message
  const own = ownCause(error)
  if (own || !message || message.length > 100_000) return own ?? what
  if (isQuick && message.length > 5000) return undefined
  const h = await hold($, k).catch(() => undefined)
  if (!h) return 'the vault could not be read'
  if (isQuick && h.byValue.size > 3000) return undefined
  try {
    const t = trialOf(h)
    if (also) mint(t, also, 'SECRET', PICKED)
    const said = seen(mask(message, t, [...k.compiled, ...fixed]), t).replace(/\s+/g, ' ').slice(0, 200)
    return error.kind === 'timeout' ? `${what}: ${said}` : said
  } catch { return what }
}
// Whether masking would find a value of the vault in `v`, by a rule too: one can take a part of a longer run, where a short
// value on its own is not looked for. On a copy of the vault, as nothing of it is kept.
const wouldMask = (h: Held, patterns: readonly Pattern[], v: unknown) => {
  const trial = trialOf(h)
  let found = false
  deep(v, s => { found ||= mask(s, trial, patterns).split(PH_SPLIT).some((p, i) => i % 2 === 1 && baseOf(p) in h.v.ph && !s.includes(p)); return s }, true)
  return found
}
const thrown = (err: unknown) => ({ kind: 'throw', message: String((err as Error)?.message ?? err) })
const LOGGED = 'the debug log says why'
// What a .catch says of a failure, `say` giving the sentence around the cause, and the same in the debug log. A cause that takes
// longer than a .catch has is in the log alone, which nothing waits for.
const failed = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[], error: { kind: string; message?: string }, say: (why: string) => string) => {
  const log = (why: string) => { try { $.ui.log(say(why), { to: 'debug' }) } catch {} }
  const quick = await cause($, k, fixed, error, undefined, true)
  if (quick === undefined) void cause($, k, fixed, error).then(why => log(why!))
  else log(quick)
  return say(quick ?? LOGGED)
}
const failure = ($: EngineInterface, k: Kept, fixed: readonly Pattern[], where: string, error: { kind: string; message?: string }) => failed($, k, fixed, error, why => `redact could not mask ${where} (${why})`)
// What "always allow" would save of a call: a command, the host a WebFetch goes to, the name of a skill. For any other tool a
// rule holds the tool's name alone, or lasts for the session only.
const SAVED: Record<string, (x: any) => unknown> = { Bash: x => x.command, Monitor: x => x.command, WebFetch: x => /^\w+:\/\/(?:[^/?#]*@)?([^/?#]+)/.exec(String(x.url))?.[1], Skill: x => x.skill }
// Tells the person of a permission rule with a masked value in it that came into their settings since these were read last. That
// is how the sandbox's question about a host ends in "always allow", and no plugin hears of that question.
const SETTINGS_OF: Record<string, string> = { user: '~/.claude/settings.json', project: '.claude/settings.json', local: '.claude/settings.local.json' }
const ruleSaved = async ($: EngineInterface, k: Kept, layers: readonly { source: string; settings: any }[]) => {
  const all = layers.flatMap(l => { const allow = l.settings?.permissions?.allow; return Array.isArray(allow) ? allow.map(rule => ({ rule: String(rule), source: l.source })) : [] })
  const was = k.allowed, more = was ? all.filter(x => !was.has(x.rule)) : []
  k.allowed = new Set(all.map(x => x.rule))
  if (!more.length) return
  const h = await hold($, k), x = more.find(x => inRule(h, x.rule))
  if (x) told($, `redact: the rule you just allowed holds a masked value. It is in ${SETTINGS_OF[x.source] ?? 'your settings'}: take it out there if it may not stay`)
}
// The masking of a request, by all the patterns and by the vault alone. Most of its texts were in the last one too, and what that
// made of them holds for as long as the vault and the rules stay as they are.
const looks = (k: Kept, h: Held, patterns: readonly Pattern[]) => {
  const known = knownOf(h), was = k.looked?.known === known && k.looked.compiled === k.compiled ? k.looked.all : [], all = [new Map<string, string>(), new Map<string, string>()]
  k.looked = { known, compiled: k.compiled, all }
  return [patterns, []].map((by, i) => (s: string) => { const to = all[i]!.get(s) ?? was[i]?.get(s) ?? mask(s, h, by, true); all[i]!.set(s, to); return to }) as [Look, Look]
}
type Look = (s: string) => string
// AWS takes no request that was changed after Claude Code signed it.
const warnSigned = ($: EngineInterface, k: Kept) => {
  if (k.isWarned) return
  k.isWarned = true
  told($, 'redact: a request to Claude held a masked value and went out as it was. Claude Code signs your requests for AWS, which refuses one that redact changed')
}
// drops the vaults of sessions not used for KEEP_MS (a session's start marks it used); a --resume of one finds its placeholders gone
const prune = async ($: EngineInterface) => {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(VAULT)) continue
    const v: any = await $.store.get(key)
    if (typeof v?.at !== 'number' || now - v.at > KEEP_MS) await $.store.delete(key)
  }
}

// Puts each value of the env files at `dir` that is a secret (isEnvSecret) (and those its compose files name) in the vault, under its key as label
// (`${REDACT_n:?GITHUB_TOKEN}`, ENV where the key is no label), so it is masked wherever it comes back
// with no rule on. No other value: `PORT=3000` or `DEBUG=true`, vaulted, would mask every 3000 and
// true all session. A value the vault holds keeps its placeholder. The number added.
// Run again before every prompt with the session's `seen`: a file is read only when its time or
// size changed since, and only then are its values put in. A key in `envSkip` is never put in; the
// pane's forget adds a seeded value's key there, so it stays out when its file changes.
type Seen = Map<string, { sig: string; got: any }>
// A named pipe, as the local .env files of 1Password are, holds no text: a program answers each read, may ask the person first,
// and gives two that read at once a part each. So one is read once a session, and with `cat`, which waits for the answer where
// $.fs.read gives an empty text. It is waited for 4 seconds, the first time only. It goes on for a minute, and what comes by
// then is read at the next prompt or call, as the person can take a while to allow it.
type Pipe = { id?: string; text?: string; done: Promise<void> }
const PIPE_WAIT_MS = 4_000, PIPE_LATE_MS = 60_000
const openPipe = ($: EngineInterface, k: Kept, path: string): Pipe => {
  const child = $.process.spawn({ argv: ['cat', path] }), p: Pipe = { id: k.vault?.id, done: Promise.resolve() }
  const all = async () => {
    for (let got = ''; ;) {
      const x = await child.next()
      if (x.done) { if (x.value?.code === 0) p.text = got; return }
      if (x.value.stream === 'stdout') got += x.value.text
    }
  }
  p.done = all().catch(() => {}).then(() => {
    if (p.text === undefined) k.pipes.delete(path)
    else if (k.deaf.delete(path)) k.envLoad = undefined
  })
  $.clock.sleep(PIPE_LATE_MS).then(() => child.return(undefined as never)).catch(() => {})
  return p
}
const piped = async ($: EngineInterface, k: Kept, path: string) => {
  const now = k.pipes.get(path), p = now && (now.text === undefined || now.id === k.vault?.id) ? now : openPipe($, k, path)
  k.pipes.set(path, p)
  if (p.text === undefined && !k.deaf.has(path)) await Promise.race([p.done, $.clock.sleep(PIPE_WAIT_MS)])
  if (p.text === undefined) { k.deaf.add(path); throw new Error('no answer') }
  return p.text
}
const reread = async <T,>($: EngineInterface, k: Kept, seen: Seen, path: string, parse: (t: string) => T, isPipeToo = true) => {
  const st = await $.fs.stat(path).catch(() => undefined), isPipe = st?.kind === 'other'
  const sig = !st ? 'none' : isPipe ? 'pipe' : `${st.mtimeMs}:${st.size}`
  const was = seen.get(path)
  if (was?.sig === sig || (isPipe && !isPipeToo && k.pipes.get(path)?.text === undefined)) return { got: (was?.got ?? parse('')) as T, changed: false }
  const unread = (why: string) => { if (!k.unread.has(path)) { k.unread.add(path); told($, `redact: values not masked: can't read ${path} (${why})`) } }
  let held = ''
  if (st) try { held = isPipe ? await piped($, k, path) : String(await $.fs.read(path)) } catch (err) {
    // not kept as read, so the next prompt or call that gets to it tries again; the person is told once
    unread(isPipe ? 'a pipe with no answer' : /\bE[A-Z]{3,}\b/.exec(String((err as Error)?.message))?.[0] ?? 'it failed')
    return { got: (was?.got ?? parse('')) as T, changed: false }
  }
  // the person can have refused it
  if (isPipe && !held.trim()) unread('a pipe with no text')
  else k.unread.delete(path)
  const got = parse(held)
  seen.set(path, { sig, got })
  return { got, changed: true }
}
const seed = async ($: EngineInterface, k: Kept, h: Held, dir: string, seen: Seen, prefix = '') => {
  let added = 0
  const base = dir.replace(/[\\/]+$/, '')
  const entries = (await $.fs.list(dir)).filter(f => f.kind !== 'dir').map(f => f.name).sort()
  const named: string[] = []
  for (const name of entries.filter(n => COMPOSE.test(n))) {
    const { got } = await reread($, k, seen, `${base}/${name}`, composeEnvFiles)
    named.push(...got.map(p => p.replace(/^\.[\\/]+/, '')))
  }
  // once each, as listed or as a compose file names it (relative to the folder, or absolute)
  const names = [...new Set([...entries.filter(n => ENV_FILE.test(n)), ...named])]
    .filter(n => !TEMPLATE.test(n.replace(/^.*[\\/]/, '')))
  // read at once, as each can take a while, and put in in order
  const reads = names.map(name => reread($, k, seen, /^(?:[\\/]|[A-Za-z]:)/.test(name) ? name : `${base}/${name}`, envValues))
  for (const [i, { got, changed }] of (await Promise.all(reads)).entries()) if (changed) added += putAll(h, got.map(x => ({ ...x, file: prefix + names[i] })), k.envSkip).size
  return added
}
// a folder as the pane names its env files, from the one the session started in, whatever folder it works in by now
const relativeTo = (start: string, d: string) => d === start ? '' : `${d.startsWith(`${start}/`) ? d.slice(start.length + 1) : d}/`
// One env value in the vault, and the parts of it that come back alone; whether it was new.
const put = (h: Held, { key, value, isLiteral }: EnvValue, file: string, skip: readonly string[]) => {
  if (skip.includes(key) || !isEnvSecret(key, value, isLiteral)) return false
  const upper = key.toUpperCase().replace(/[.-]/g, '_'), label = LABEL.test(upper) ? upper : 'ENV', by = `${file}: ${key}`
  const isNew = !h.byValue.has(value)
  for (const { text, suffix } of [{ text: value, suffix: '' }, ...partsOf(value).filter(x => isEnvSecret(key + x.suffix, x.text, isLiteral))]) {
    const had = h.byValue.has(text)
    const p = mint(h, text, label + suffix, by)
    // a new variant keeps its base's `by`, so the key it came from is kept by being new
    if (!had || h.v.by?.[p] === by) (h.v.env ??= {})[p] = key
  }
  return isNew
}
// All of these, and the file of each key that had a new one: a key can have several values, each as another program reads it.
const putAll = (h: Held, all: readonly (EnvValue & { file: string })[], skip: readonly string[]) => new Map(all.filter(x => put(h, x, x.file, skip)).map(x => [`${x.file} ${x.key}`, x.file]))
// Where a call or a row comes from, as far as a file goes: the texts that can name one, the shell command, the env file whose
// text it is as a whole, whether it ran something that can read files by itself (`isRun`), a text it wrote to a file, which can
// be a script that names one (`code`), whether it is a tool's call, whose output waits for what redact reads (`isCall`), and whether
// that tool is an MCP server's, which can run its command on another machine (`isOther`), with the env file it is told of (`told`), and
// that in a field apart from the command (`apart`).
type Source = { names: readonly string[]; command?: string; whole?: string; isRun?: boolean; code?: string; isCall?: boolean; isOther?: boolean; told?: string; apart?: string }
const FILE_TOOLS = /^(?:Read|Edit|Write|NotebookEdit|Grep|Glob|LSP)$/
// those that print nothing of a file here: an agent's words, a page, an answer. Any other may, an MCP server's too.
const NO_READER = /^(?:Agent|Task(?:Create|Update|List|Get|Stop)?|SendMessage|ListAgents|AskUserQuestion|E(?:nter|xit)(?:PlanMode|Worktree)|Skill|ToolSearch|WebFetch|WebSearch|Todo\w*|Cron\w*|ScheduleWakeup|PushNotification)$/
// A field that says what to look for or to leave out names no file to read.
const SOUGHT = /pattern|glob|exclude|include|ignore|query|search|regex|filter|match/i
// The command an MCP server's tool is given: a text, a list of its words, a list of commands, or the program, with its words in a
// field of their own.
const COMMAND = /^(?:commands|(?:\w+_|shell|bash)?(?:command|cmd|script|code)(?:_?line)?)$/i, ARGS = /(?:arg(?:ument)?s?|argv|param(?:eter)?s?|flags?|opt(?:ion)?s?|operands?)$/i
const commandOf = (input: Record<string, unknown>) => {
  const isList = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.every(w => typeof w === 'string'), quoted = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`
  const field = (of: RegExp) => Object.entries(input).find(([key, x]) => of.test(key) && ((typeof x === 'string' && x !== '') || isList(x))) as [string, string | string[]] | undefined
  const words = (x: unknown): string[] => typeof x === 'string' || typeof x === 'number' ? [String(x)] : x && typeof x === 'object' ? Object.entries(x).flatMap(([key, y]) => SOUGHT.test(key) ? [] : words(y)) : []
  const all = field(/^commands$/i), it = all ?? field(COMMAND)
  if (!it) return undefined
  const own = typeof it[1] === 'string' ? [it[1]] : all ? [it[1].join('\n')] : it[1].map(quoted)
  return [...own, ...all ? [] : Object.entries(input).flatMap(([key, x]) => key === it[0] || !ARGS.test(key) ? [] : typeof x === 'string' ? [x] : words(x).map(quoted))].join(' ')
}
// the env file that any other field names, code too
const toldOf = (x: unknown): string | undefined => typeof x === 'string' ? envPathsIn(x).find(p => openAt(p) < 0) : x && typeof x === 'object' ? Object.entries(x).flatMap(([key, y]) => SOUGHT.test(key) ? [] : toldOf(y) ?? [])[0] : undefined
const sourceOf = (k: Kept, tool: string, input: Record<string, unknown>): Source | undefined => {
  if (NO_READER.test(tool)) return undefined
  // an MCP server's tool can run a command too
  const isOther = !FILE_TOOLS.test(tool) && !SHELLS.includes(tool), command = SHELLS.includes(tool) ? String(input.command ?? '') : isOther ? commandOf(input) : undefined
  const paths = ['file_path', 'notebook_path', 'path'].map(x => input[x]).filter(x => typeof x === 'string')
  const names = isOther ? [...new Set([...textsIn(input).filter(s => s.length < 2000), ...command === undefined ? [] : [command]])] : command !== undefined ? [command] : paths.length ? paths : ['.']
  // The output of a command that ran before, read from the file Claude Code keeps it in or by the command's id. Where a call names
  // the folder of those alone, it can be that of the last one which got to what redact can't read.
  const ran = (id: string) => k.tasks.get(id), before = [...names.flatMap(savedIds), ...isOther ? names : []].map(ran).find(Boolean) ?? (names.some(namesSaved) ? [...k.tasks.values()].findLast(getsFar) : undefined)
  if (before !== undefined) { const full = withSaved(command ?? '', ran); return { names: [...names, before], command: !command ? before : full !== command ? full : `${command}\n${before}`, isRun: true, isCall: true, isOther } }
  // the file such a tool reads, by the field that names it: one to search for, or to leave out, is none
  const whole = isOther ? Object.entries(input).find(([key, x]) => typeof x === 'string' && x !== command && !x.includes('\n') && isEnvPath(x) && !SOUGHT.test(key))?.[1] as string | undefined : undefined
  const code = isOther ? '' : ['content', 'new_string', 'new_source'].map(x => input[x]).filter(x => typeof x === 'string').join('\n')
  return { names, command, whole, isRun: command !== undefined || isOther || !!code, code: code || undefined, isCall: true, isOther, ...isOther && { told: toldOf(input), apart: toldOf(Object.fromEntries(Object.entries(input).filter(([key]) => !COMMAND.test(key) && !ARGS.test(key)))) } }
}
// The same for a row that is no tool's answer, and what was printed: a file mentioned with @, in Claude Code's words for its
// Read; a ! command, whose output comes in a row after it; a line a Monitor saw; lines selected in an editor. Any other text,
// a prompt or a hook's, can name an env file and prints none.
const rowSource = (k: Kept, s: string): { source: Source; printed?: string } => {
  const read = /Called the (\w+) tool with the following input: (\{[^\n]*\})/.exec(s)
  if (read) { let input: any = {}; try { input = JSON.parse(read[2]!) } catch {} return { source: sourceOf(k, read[1]!, input) ?? { names: [] }, printed: s.slice(read.index + read[0].length).replace(/<\/?system-reminder>/g, '') } }
  const typed = /<bash-input>([\s\S]*?)<\/bash-input>/.exec(s)?.[1], out = /<bash-stdout>([\s\S]*?)<\/bash-stdout>/.exec(s)?.[1]
  if (typed !== undefined) k.bang = typed
  if (typed !== undefined || out !== undefined) return { source: { names: [k.bang ?? ''], command: k.bang ?? '', isRun: true }, printed: out }
  const seen = /<task-id>([\w-]+)<\/task-id>[\s\S]*?<event>([\s\S]*)<\/event>/.exec(s), command = seen && k.tasks.get(seen[1]!)
  if (seen && command) return { source: { names: [command], command, isRun: true }, printed: seen[2]! }
  const selected = /selected the lines? \d+(?: to \d+)? from ([^\n]+?):\n([\s\S]*)/.exec(s)
  if (selected && isEnvPath(selected[1]!)) return { source: { names: [selected[1]!], whole: selected[1]! }, printed: selected[2]! }
  // a file that CLAUDE.md or a rule imports, its path whole, as a blank in it ends one in a sentence
  return { source: { names: [s, ...[...s.matchAll(/^Contents of ([^\n]{1,500}?)(?::$| \()/gm)].map(m => m[1]!)] } }
}
// Puts the values of an env file outside the folder the session starts in in the vault, once a call or a row gets to it,
// before what was printed of it is masked. What a call names by a path is read there, with the env files next to it. Any
// other way leads redact to look for all of them, once the call ran: a name in code or in a loop, behind a `cd` or a
// substitution, in the project and in each folder the call names; a search that names none, in the folders it looks
// through. That takes no more than time, as only a file that is there puts something in the vault. A script that is written
// counts as such a call, as running it names nothing. Where redact can't read a file as it was, on another machine, in
// another commit or as another user, the lines that were printed go in, but for those that stand in another file the
// command names. What such a command saved is remembered, as a later call can read it under any name. Nothing looks for such
// files before that. A prompt or a hook's text that names one leads to the files next to it, and to no other folder; what a
// hook printed is held against the project's by envShown.
// `printed` is absent before a call runs, as its command can remove what it prints. A failure is logged, never thrown, as
// in seedHere.
const envTouched = async ($: EngineInterface, k: Kept, s: Source, printed?: string, since?: number) => {
  if (k.envOn === false) return
  const { command, code } = s, texts = code === undefined ? s.names : [...s.names, code], shown = printed === undefined ? [] : envPathsPrinted(printed)
  // what a command writes to a file can be read later
  const isSaved = command !== undefined && savesOutput(command), isOut = printed !== undefined && (isSaved || !!printed.trim())
  const how = command !== undefined && isOut ? looksThrough(command) : undefined
  // what git, an archive or another machine holds, or a file has that such a call wrote; one that prints nothing can write one
  const isFar = printed !== undefined && (command !== undefined && getsFar(command) || texts.some(t => t.split(/[\s;|&()]+/).some(namesHolder) || [...k.far].some(p => t.includes(p.slice(p.lastIndexOf('/') + 1)))))
  if (!shown.length && !how && !isFar && !texts.some(n => envPathsIn(n).length) && !(command !== undefined && /[*?[{]/.test(command))) return
  const isWaiting = s.isCall || s.isRun
  if (!await canSeed($, k) || (!isWaiting && k.isStuck)) return
  const run = envGotTo($, k, s, how, isSaved, isOut, shown, printed, since)
  // what a call printed waits for this, a prompt or a hook's text not for long
  return isWaiting ? run : inTime($, k, run)
}
// Waits for what looks for env files no longer than for those at the start, and once: a drive that is gone never answers.
const inTime = async ($: EngineInterface, k: Kept, run: Promise<void>) => {
  let isDone = false
  const all = run.then(() => { isDone = true; k.isStuck = false })
  await Promise.race([all, $.clock.sleep(ENV_WAIT_MS).then(() => { if (!isDone) { k.isStuck = true; told($, LATE) } }, () => all)])
}
const envGotTo = async ($: EngineInterface, k: Kept, s: Source, looks: ReturnType<typeof looksThrough>, isSaved: boolean, isOut: boolean, shown: readonly string[], printed?: string, since?: number) => {
  const { command, code } = s, texts = code === undefined ? s.names : [...s.names, code]
  let how = looks
  try {
    await sync($, k)
    const h = await hold($, k)
    if (k.env?.id !== h.id) k.env = { id: h.id, seen: new Map() }
    const { cwd, root, text, paths, vars, bases } = await commandAt($, k, command ?? ''), start = k.start ?? cwd
    if (how) how = looksThrough(text, paths)
    const isAny = async (p: string, f: (at: string) => Promise<unknown>) => (await Promise.all(bases.map(b => f(join(b, p)).then(x => x !== false, () => false)))).some(Boolean)
    const isHere = (p: string) => isAny(p, at => $.fs.exists(at))
    // whether a file here has what a call printed of files that redact can't read, so that its lines can be an env file's
    const isKept = (p: string) => isPatch(p) || namesSaved(p) || k.far.has(join('/', p)) || bases.some(b => k.far.has(join(b, p)))
    const dirs = new Set<string>(), roots = new Set<string>()
    const go = (p: string) => { for (const b of bases) { const at = join(b, p); if (openAt(at) < 0) dirs.add(parent(at)); else roots.add(folderOf(at)) } }
    // as the text has it, and as the shell's words, quotes in the middle of one undone
    const isExact = code === undefined && (command === undefined || isPlain(command))
    let isNamed = false, isSure = isExact
    for (const p of new Set([...texts, ...paths].flatMap(n => envPathsIn(n, vars)))) {
      const isThere = openAt(p) < 0 && await isHere(p)
      if (!isThere && !isSurelyEnv(p)) continue
      isNamed = true
      // `ssh web cat /srv/app/.env` names a file that is not in the project either
      isSure &&= isThere || (isExact && openAt(p) < 0 && /^(?:[A-Za-z]:)?[\\/][^\\/]+[\\/]/.test(p))
      go(p)
    }
    const there = new Set<string>()
    for (const p of shown) if (openAt(p) < 0 && await isHere(p)) { go(p); there.add(p) }
    // `cat config/*`, whose glob a file such as prod.env there fits
    for (const p of paths) if (mayBeEnv(p)) for (const b of bases) { const at = parent(join(b, p)); if (openAt(at) < 0) dirs.add(at); else roots.add(folderOf(at)) }
    const isAll = isNamed && !isSure
    if (!s.isRun || !(isOut || (command !== undefined && isAll && removes(command)))) roots.clear()
    else if (isAll || (how && (isSaved || !await isPlaced($, printed!, bases)))) {
      const named = (await Promise.all([...new Set([...paths, ...quotedPaths(command === undefined ? texts.join('\n') : text, vars)])].slice(0, 60).flatMap(p => bases.slice(0, 50).map(async b => {
        const at = openAt(p) < 0 ? join(b, p) : folderOf(join(b, p))
        return (await $.fs.stat(at).catch(() => undefined))?.kind === 'dir' ? at : ''
      })))).filter(Boolean)
      // the project is where the session started, wherever the shell stands by now
      for (const d of isAll || how === 'picks' || !named.length ? [...named, ...bases, cwd, start, root] : named) roots.add(d)
    }
    for (const d of roots) if (isTop(d)) roots.delete(d)
    let added = 0
    const files = new Set<string>()
    // the ones that are there first, as a text can name any number that are not
    for (const dir of [...new Set([...await envFolders($, [...roots]), ...dirs])].slice(0, 1000)) {
      const n = await seed($, k, h, dir, k.env.seen, relativeTo(start, dir)).catch(() => 0) // no such folder
      if (n) files.add(`${relativeTo(start, dir)}.env`)
      added += n
    }
    if (printed !== undefined) {
      // What each word of the command is here, as git and `tar` can have a folder or a branch of the name that a file would have, and an
      // option can take a word that is no file. One that is not here can have been, or be in a folder that only the shell knows, such a tool
      // may run on another machine, and Git Bash on Windows writes `C:\x` as `/c/x`.
      const words = command !== undefined && getsFar(text) ? [...paths.filter(isOtherFile), ...paths.filter(p => !isOtherFile(p))].filter(p => openAt(p) < 0).slice(0, 100) : []
      const folders = bases.slice(0, 20), isGone = !s.isOther && bases.length < 20 && bases.every(b => openAt(b) < 0), mayBe = mayLose(text, vars, folders), isDrive = /^[A-Za-z]:/.test(bases[0]!)
      const kinds = new Map(await Promise.all(words.map(async p => { const all = await Promise.all(folders.map(b => $.fs.stat(join(b, p)).then(st => st.kind as string, () => 'none'))); return [p, ['file', 'other', 'dir'].find(x => all.includes(x)) ?? (isGone && !mayBe(p) && !(isDrive && p[0] === '/') ? 'none' : undefined)] as const })))
      const by = command === undefined ? undefined : printedBy(text, vars, p => kinds.get(p))
      // On another machine there can be a file with the path of one that is here. Where one that such a tool's command or its output names
      // is not here, it ran on another.
      const isElsewhere = !!s.isOther && !!by && (await Promise.all([...by.here, ...shown, ...paths.filter(p => /^(?:[\\/]|[A-Za-z]:)/.test(p))].slice(0, 40).map(p => isHere(openAt(p) < 0 ? p : folderOf(p))))).includes(false)
      let whole = s.whole ?? by?.away[0] ?? (s.isOther ? by?.here[0] : undefined), isSure = !by?.isMixed, isLikely = false
      // One of this machine: where it is there and does not read, where the command may have taken it away, or where only the
      // shell knows the folder. One that is not there printed nothing.
      for (const p of whole || !by ? [] : by.here) if (!whole && (/[$`]/.test(p) || (await isHere(p) ? !await isAny(p, at => $.fs.read(at, { length: 1 })) : removes(command!)))) whole = p
      for (const p of whole || !by ? [] : by.maybe) if (!whole && (openAt(p) >= 0 || !p.includes('/') || !await isHere(p))) { whole = p; isLikely = isSure; isSure = false }
      // Code that gets at such a file says no more than its name. So does what such a tool is given that is no shell command, or beside one
      // that prints no other file: `cat` alone.
      const coded = by?.isCoded ? envPathsIn(text, vars).find(p => openAt(p) < 0 && p.includes('/')) : !by ? s.told : by.here.length || by.maybe.length ? undefined : by.isOpen ? s.told : by.isMixed ? undefined : s.apart
      if (whole === undefined) { whole = coded; isSure = false; isLikely ||= coded !== undefined }
      // what the command saved in a file it names counts as printed, and that file spares no line
      const isFar = by?.isAny || (isElsewhere && by!.isOpen) || [...texts, ...paths].some(isKept), saved = by && (isSaved || isFar) && since !== undefined ? await writtenSince($, text, by, bases, since) : new Map<string, string>()
      if (isFar) for (const at of saved.keys()) k.far.add(at)
      // the first megabyte of an output that was too long to show, of which Claude gets the start and the file it is in
      const file = isFar || whole !== undefined ? tooLong(printed) : undefined, long = file === undefined ? '' : await $.fs.read(file, { length: 1_000_000 }).then(String, () => '')
      let isCut = false
      const from = { whole, isSure, isLikely, isAny: isFar, isRun: command !== undefined, isHere: (p: string) => there.has(p), isKept, onCut: () => { isCut = true } }
      // one that it saved can have the lines of another file where what it printed has none
      const isMixedIn = (at: string) => !!by?.mixed.some(p => bases.some(b => join(b, p) === at))
      const found = [...[printed, long].map(t => [t, from] as const), ...[...saved].map(([at, held]) => [held, isMixedIn(at) ? { ...from, isSure: false } : from] as const)].flatMap(([t, f]) => printedValues(t, f, textsIn)), others = found.some(x => x.line) ? await textsOf($, [...paths.slice(0, 40), ...filesNamed(printed)].filter(p => !isKept(p)), bases, saved) : [], own = new Map<string, (typeof found)[number]>(), values = new Set<string>()
      // a copy of a file that is here has the lines of that one
      for (const [at, held] of saved) if (held && others.includes(held)) k.far.delete(at)
      for (const x of found) {
        // Where the line can be from another file, one that a named file has is, and any other counts by the shape of its value
        // alone: `STATE_KEY=prod/terraform.tfstate` is no secret for its key.
        if ((x.line && others.some(t => t.includes(x.line!))) || (!x.isSure && !isEnvSecret('X', x.value, x.isLiteral))) continue
        // what Claude wrote in the call itself, as in the text of an issue, it knows
        if (s.isOther && texts.some(t => t.includes(x.value))) continue
        if (values.add(x.value).size > MOST) { told($, `redact: an output has more than ${MOST} values that look like secrets, and the rest of them are not masked`); break }
        own.set(`${x.file} ${x.key} ${x.value}`, x)
      }
      if (isCut) told($, 'redact: an output has more keys than redact reads, and the values in the rest of it are not masked')
      const fresh = putAll(h, [...own.values()], k.envSkip)
      added += fresh.size
      for (const file of fresh.values()) files.add(file)
    }
    await keep($, k, h)
    badge($, k, h)
    if (added) told($, `redact: masked ${added} value${added > 1 ? 's' : ''} from ${files.size === 1 ? [...files][0] : `${files.size} env files`} (/redact)`)
  } catch (err) { $.ui.log(`redact: env files a call named not read: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
}
// How many values one output adds to the vault at most: with ten thousand of them every call after it is slow.
const MOST = 2000
// The files a command can have saved something in that changed since it began, with what is in them where that is a megabyte at
// most. One whose text stands in the command, as in `echo A=b > x`, has nothing from elsewhere.
const writtenSince = async ($: EngineInterface, text: string, { into, taken }: ReturnType<typeof printedBy>, bases: readonly string[], since: number) => {
  const all = new Map<string, string>(), places = (paths: readonly string[]) => paths.slice(0, 40).flatMap(p => openAt(p) < 0 ? bases.slice(0, 10).map(b => join(b, p)) : []), first = new Set(places(into))
  for (const at of new Set([...first, ...places(taken)])) {
    const st = await $.fs.stat(at).catch(() => undefined)
    // one that a command in the background writes is not there yet; a file's time can lie a moment before the clock's
    if (st ? st.kind !== 'file' || st.mtimeMs < since - 50 : !first.has(at)) continue
    const held = st && st.size < 1_000_000 ? await $.fs.read(at).then(String, () => '') : ''
    if (!held.trim() || !text.includes(held.trim())) all.set(at, held)
  }
  return all
}
// Whatever way a call took, what it printed shows a value: it is held against each env file of the project, as that is by then,
// and one that a value there is from goes in the vault. Nothing is hidden for it but values of files that are there. The files
// are looked for at every call; where that takes long, not again for a hundred times as long, half a minute at most. What a
// settings hook printed counts as a call's output. `canLook`: not for a prompt's row, which is held against the ones that are
// known by then.
const envShown = async ($: EngineInterface, k: Kept, printed: string, canLook: boolean) => {
  if (k.envOn !== false && printed.trim() && await canSeed($, k) && !k.isStuck) await inTime($, k, heldAgainst($, k, printed, canLook))
}
const heldAgainst = async ($: EngineInterface, k: Kept, printed: string, canLook: boolean) => {
  try {
    const h = await hold($, k), now = await $.clock.now()
    let w = k.waiting?.id === h.id ? k.waiting : undefined
    if (!w && !canLook) return
    const text = printed.slice(0, 1_000_000), plain = [...new Set([text, text.replace(CODES, ''), ...WRITTEN.map(([, marks]) => bareOf(text, marks).bare)])].map(t => mask(t, h, []).split(PH_SPLIT).filter((_, i) => i % 2 === 0).join('\n'))
    const cwd = join(await $.session.cwd().catch(() => '/'), '.'), start = k.start ?? cwd
    if (canLook && (!w || now >= w.next)) {
      const dirs = await envFolders($, [start, cwd].filter(x => !isTop(x))), took = await $.clock.now() - now
      w = k.waiting = { id: h.id, next: took < 25 ? 0 : now + Math.min(30_000, 100 * took), seen: k.waiting?.seen ?? new Map(), dirs }
    }
    const got: string[] = []
    for (const d of w!.dirs.slice(0, 200)) { const values = await valuesAt($, k, d, w!.seen); if (values.some(v => plain.some(t => t.includes(v)))) got.push(d) }
    if (!got.length) return
    if (k.env?.id !== h.id) k.env = { id: h.id, seen: new Map() }
    let n = 0
    for (const d of got) n += await seed($, k, h, d, k.env.seen, relativeTo(start, d)).catch(() => 0)
    await keep($, k, h)
    badge($, k, h)
    if (n) told($, `redact: masked ${n} value${n > 1 ? 's' : ''} from ${got.length === 1 ? `${relativeTo(start, got[0]!)}.env` : `${got.length} env files`} (/redact)`)
  } catch (err) { $.ui.log(`redact: env files not held against an output: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
}
// What an output would show of the env files in a folder: each value that can be nothing else and its parts, as it is, as JSON
// or a URL has it, and a private key by its lines. Any other, a word say, counts behind its key alone, as code can hold it too.
const VENDOR = new RegExp(EXAMPLES[0]!.pattern)
const valuesAt = async ($: EngineInterface, k: Kept, dir: string, seen: Seen) => {
  const all = new Set<string>()
  for (const f of await $.fs.list(dir).catch(() => [])) {
    if (f.kind === 'dir' || !isEnvPath(f.name)) continue
    const { got } = await reread($, k, seen, join(dir, f.name), envValues, false)
    for (const { key, value, isLiteral } of got) if (!k.envSkip.includes(key) && isEnvSecret(key, value, isLiteral)) {
      for (const v of [value, ...partsOf(value).map(x => x.text)]) if (standsOut(v) || VENDOR.test(v) || (v.length >= 8 && /[0-9]/.test(v) && (/[^\w./:-]/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v))))) for (const t of [...spellings(v), encodeURIComponent(v), ...v.includes('-----BEGIN ') ? v.split(BREAK).filter(standsOut) : []]) all.add(t)
      for (const t of ['=', '="', "='", ': ', ': "', '":"', '": "', '\\":\\"', '\\": \\"']) all.add(key + t + value)
    }
  }
  return [...all]
}
// The files a path names, its globs filled in: 200 at most.
const globbed = async ($: EngineInterface, path: string) => {
  const drive = /^[A-Za-z]:/.exec(path)?.[0] ?? ''
  let all = [`${drive}/`]
  for (const part of path.slice(drive.length).split('/').filter(Boolean)) {
    if (openAt(part) < 0) all = all.map(d => join(d, part))
    else all = (await Promise.all(all.slice(0, 50).map(d => $.fs.list(d).then(xs => xs.filter(x => fitsGlob(part, x.name)).map(x => join(d, x.name)), () => [])))).flat().slice(0, 200)
  }
  return all
}
// What the files a command names hold, but for env files: 30 of them, the first megabyte of each. One of another commit
// (`HEAD:deploy.sh`) counts as it is here.
const textsOf = async ($: EngineInterface, paths: readonly string[], bases: readonly string[], but: ReadonlyMap<string, string>) => {
  const files = new Set<string>()
  for (const p of new Set(paths.slice(0, 80).flatMap(x => [x, x.replace(/^[^:]*:/, '')]))) for (const b of bases.slice(0, 10))
    for (const f of openAt(p) < 0 ? [join(b, p)] : await globbed($, join(b, p))) if (!isEnvPath(f) && !but.has(f)) files.add(f)
  // what is no text, such as an archive, has the lines of others
  return (await Promise.all([...files].slice(0, 200).map(f => $.fs.read(f, { length: 1_000_000 }).then(String, () => '')))).filter(t => t && !t.includes('\0')).slice(0, 30)
}
// Whether every line a search printed names a file that is here, as `grep -rn` does, so none is a value on its own.
const isPlaced = async ($: EngineInterface, printed: string, bases: readonly string[]) => {
  const files = filesPrinted(printed)
  if (!files) return false
  for (const f of files) if (!(await Promise.all(bases.map(b => $.fs.exists(join(b, f)).catch(() => false)))).some(Boolean)) return false
  return true
}
// what holds a whole disk, which nothing looks through
const isTop = (folder: string) => parent(folder) === folder
// The folders under these that hold an env file, a linked one too: of 3,000 at most, those of the deepest root first. None that
// a tool alone fills, and one that a build or a package manager can fill comes last, as an app can be called `vendor` too.
const FILLED = /^(?:node_modules|\.git|\.hg|\.svn|\.next|\.nuxt|\.venv|venv|__pycache__|\.cache)$/
const LAST = /^(?:vendor|dist|build|target|coverage)$/
const envFolders = async ($: EngineInterface, roots: readonly string[]) => {
  const depth = (d: string) => d.split('/').length, dirs: string[] = [], seen = new Set<string>(), queue = [...roots].sort((a, b) => depth(b) - depth(a)), last: string[] = []
  for (let left = 3000; (queue.length || last.length) && left > 0;) {
    const from = queue.length ? queue : last, batch = from.splice(0, Math.min(100, left)).filter(d => !seen.has(d) && seen.add(d)), links: string[] = []
    left -= batch.length
    const lists = await Promise.all(batch.map(d => $.fs.list(d).catch(() => [])))
    lists.forEach((entries, i) => {
      if (entries.some(x => x.kind !== 'dir' && isEnvPath(x.name))) dirs.push(batch[i]!)
      for (const x of entries) if (!FILLED.test(x.name) && (x.kind === 'dir' || (x.isLink && !isEnvPath(x.name)))) (x.kind !== 'dir' ? links : LAST.test(x.name) ? last : from).push(join(batch[i]!, x.name))
    })
    const real = await Promise.all(links.slice(0, left).map(l => $.fs.stat(l, { resolve: true }).then(x => x.kind === 'dir' ? x.realPath : undefined, () => undefined)))
    for (const d of real) if (d !== undefined) queue.push(join('/', d))
  }
  return dirs
}
// keeps an entry, and 500 at most: the row of a call that was cut short never comes to take its own away
const note = <T,>(all: Map<string, T>, key: string, value: T) => { all.set(key, value); if (all.size > 500) all.delete(all.keys().next().value!) }
// the text in a call's input, its record or a row
const textsIn = (v: unknown) => { const all: string[] = []; deep(v, s => (all.push(s), s)); return all }
// Puts the rules file's values in this session's vault, as `value: LABEL`; again only when the
// session id or the rules file's text changed, so a value forgotten in the pane stays out until then.
const seedValues = async ($: EngineInterface, k: Kept) => {
  const h = await hold($, k)
  const at = `${h.id}\n${k.last}`
  if (k.valuesAt === at) return
  for (const v of k.values) mint(h, v.text, v.label, `value: ${v.label}`, v.ci)
  await keep($, k, h)
  k.valuesAt = at
  badge($, k, h)
}
// Seeds this session's vault from the env files at `dir`, the session's folder when absent; a new
// session id (a /clear) reads every file again. A failure is logged, never thrown: the prompt it
// runs before still goes.
const seedHere = async ($: EngineInterface, k: Kept, dir?: string) => {
  try { await sync($, k); await seedValues($, k) }
  catch (err) { $.ui.log(`redact: values not seeded: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
  try {
    await sync($, k)
    if (k.envOn === false) return
    const h = await hold($, k)
    if (k.env?.id !== h.id) k.env = { id: h.id, seen: new Map() }
    const here = join(dir ?? await $.session.cwd(), '.'), start = k.start ?? here
    let n = await seed($, k, h, start, k.env.seen)
    // and those of the folder it works in by now, and those that a call got to before the person forgot them all
    for (const d of new Set([here, ...k.again?.splice(0) ?? []])) if (d !== start) n += await seed($, k, h, d, k.env.seen, relativeTo(start, d)).catch(() => 0)
    await keep($, k, h)
    badge($, k, h)
    if (n) told($, `redact: masked ${n} value${n > 1 ? 's' : ''} from .env files (/redact)`)
  } catch (err) { $.ui.log(`redact: env files not read: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
}

// Reads the env files, once per session id before anything of that session is masked: a SessionStart
// hook's output reaches masking while session.start still reads them, or before it began. Every
// caller waits for the one read. One that fails is not tried again until the next prompt (`again`).
// One that does not answer, as on a network drive that is gone, holds the session up this long, once:
// nothing waits for it again (`isLate`), and nothing reads beside it, until it does.
const ENV_WAIT_MS = 5_000, LATE = 'redact: the env files take too long to read, so their values are not masked yet'
const envRead = async ($: EngineInterface, k: Kept, again = false, dir?: string) => {
  const { id } = await hold($, k)
  if (k.envLoad?.id !== id || (again && k.envLoad.isDone)) {
    const started = { id, isDone: false, isLate: false, done: Promise.resolve() }
    started.done = seedHere($, k, dir).then(() => { started.isDone = true; started.isLate = false })
    k.envLoad = started
  }
  const load = k.envLoad
  if (load.isDone || load.isLate) return
  await Promise.race([load.done, $.clock.sleep(ENV_WAIT_MS).then(() => {
    if (load.isDone || load.isLate) return
    load.isLate = true
    told($, LATE)
  }, () => load.done)])
}
// Whether values of other env files can go in, once those at the start are read. Not where these don't answer, nor in a vault
// that can't be read: for that, only a call that carries a placeholder is refused.
const canSeed = ($: EngineInterface, k: Kept) => envRead($, k).then(() => !k.envLoad?.isLate, () => false)
// One hook's masking: the session's vault with the file's rules that are on, then the settings'.
// The file's values are seeded here too, so one added mid-turn masks the next tool result; seedValues
// returns at once while the session id and the file's text are unchanged. `text`: what is to be masked, for `meet`.
const masker = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[], text = '') => {
  await sync($, k)
  await seedValues($, k)
  await envRead($, k)
  await meet($, k, text)
  const h = await hold($, k)
  const patterns = [...k.compiled, ...fixed]
  return { h, patterns, m: (s: string) => mask(s, h, patterns), done: async () => { await keep($, k, h); k.withheld = undefined; badge($, k, h) } }
}
// `f` over the text of a tool's own record, and `named` over its keys: the answer to a question stands under the question, and what
// another program found may stand under a name. Lines in a list (an Edit's patch) are one text, so a value that spans them is found. What a
// picture or another file holds passes as it is.
const isBytes = (o: any, k: string) => k === 'base64' || k === 'blob' || (k === 'data' && /^(?:base64|image|audio)$/.test(o.type)) || (k === 'stdout' && o.isImage === true)
const inRecord = (v: any, f: (s: string) => string, named: (key: string) => string): unknown => {
  if (typeof v === 'string') return f(v)
  if (!v || typeof v !== 'object') return v
  if (!Array.isArray(v)) {
    const es = Object.entries(v), out = es.map(([k, x]) => [named(k), isBytes(v, k) ? x : inRecord(x, f, named)] as const)
    return out.some(([k, x], i) => k !== es[i]![0] || x !== es[i]![1]) ? Object.fromEntries(out) : v
  }
  if (v.length > 1 && v.every(x => typeof x === 'string' && !x.includes('\n'))) {
    const all = v.join('\n'), out = f(all)
    return out === all ? v : out.split('\n')
  }
  const out = v.map(x => inRecord(x, f, named))
  return out.some((x, i) => x !== v[i]) ? out : v
}
// the name of a field, as Claude Code has them in the records of its own tools, which it reads by those
const FIELD = /^[a-z]+(?:[A-Z][a-z]+)*$/
// What a tool answered, its own record masked. The transcript file, other apps and the settings hooks
// get that record as the tool made it, with values its row does not show: an Edit's old and new text and
// the file before it, a Write's text, an agent's prompt. The terminal puts the values back as it draws.
// An errored answer holds no record, and one of redact's own would drop what these tools send beside
// theirs; a Read's is left out of the transcript by Claude Code where its row was masked. But an agent
// can have no rows that a plugin gets, as one of a settings hook, so there a Read counts as any other
// tool. Failing, a call that carried no placeholder keeps its answer as it is.
const BESIDE = /^(?:Skill|ToolSearch)$/
// the tools that answer with what an agent wrote
const BY_AGENT = /^(?:Agent|Task|SendMessage)$/
// After an Edit the engine tells Claude that it has the file as it is now, unless the record says otherwise beside its fields,
// which an answer of redact's own loses. A row that says it differently would cost the terminal the record, and so the diff.
export const REREAD = 'This file holds a masked value, so the note that you have its current state may be wrong. Read a part of it that you have not read before you rely on it.'
const recorded = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[], e: { tool: string; tool_use_id?: string; agentId?: string }, r: ToolCallResult, isCarrying: boolean, reach: Reach): Promise<ToolCallResult> => {
  if (r.deny !== undefined || r.isError || r.result === undefined || BESIDE.test(e.tool) || (e.tool === 'Read' && !e.agentId)) return r
  try {
    const text = textsIn(r.result).join('\n'), { h, m, done } = await masker($, k, fixed, text), f = BY_AGENT.test(e.tool) ? m : await covering($, k, h, m, reach, true, text)
    const isOwn = !e.tool.startsWith('mcp__'), names = new Map<string, string>()
    const result = inRecord(r.result, f, key => { if (isOwn && FIELD.test(key)) return key; if (!names.has(key)) names.set(key, f(key)); return names.get(key)! })
    await done()
    if (result === r.result) return r
    // the row is made from this record, so it holds this session's placeholders by now
    if (e.tool_use_id) k.recorded.add(e.tool_use_id)
    return { result, context: e.tool === 'Edit' ? [...r.context ?? [], REREAD] : r.context } as ToolCallResult
  } catch (err) {
    if (isCarrying) throw err
    return r
  }
}
// What such an agent reads of a call that failed, or that Claude Code or another plugin refused: a refusal quotes the call, with the
// values that redact filled in.
const unanswered = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[], agentId: string | undefined, r: ToolCallResult, isCarrying: boolean, reach?: Reach): Promise<ToolCallResult> => {
  const text = r.deny ?? (r.isError ? r.text ?? textsIn(r.result).join('\n') : undefined)
  if (!agentId || text === undefined) return r
  try {
    const { h, m, done } = await masker($, k, fixed, text), safe = (await covering($, k, h, m, reach, true, text))(text)
    await done()
    return safe === text ? r : { deny: safe }
  } catch (err) {
    if (isCarrying) throw err
    return r
  }
}
// Whether a path is a plan's: one that Claude Code named, wherever the settings put it, or any in the folder it keeps them in.
const isPlan = async ($: EngineInterface, k: Kept, path: unknown) => {
  if (typeof path !== 'string' || !path.endsWith('.md')) return false
  const { vars, config } = await homes($, k), cwd = join(await $.session.cwd().catch(() => '/'), '.')
  return readings(path, vars).some(p => k.plans.has(join(cwd, p)) || config.some(c => join(cwd, p).startsWith(`${c}/plans/`)))
}
// Puts what redact masks in a plan's file as its placeholder there, before Claude Code copies that file into a request:
// Claude's own Write and Edit do so already (tool.call), a shell command or the person may have put the value itself in it.
// The plan as the person edits it in the dialog that asks to approve it goes out before that: `outgoing` masks it there. A
// failure is logged, never thrown, as a row waits for it.
const settlePlans = async ($: EngineInterface, k: Kept, fixed: readonly Pattern[]) => {
  for (const [at, was] of k.plans) try {
    const st = await $.fs.stat(at).catch(() => undefined), sig = st ? `${st.mtimeMs}:${st.size}` : ''
    if (sig === was) continue
    k.plans.set(at, sig)
    if (!st) continue
    const text = String(await $.fs.read(at)), { h, m, done } = await masker($, k, fixed), safe = between(text, part => stamp(m(part), h))
    if (safe === text) continue
    await done()
    await $.fs.write(at, safe)
    k.plans.set(at, '')
    told($, 'redact: put placeholders in the plan for the values in it, as Claude Code sends that file to Claude')
  } catch (err) { $.ui.log(`redact: a plan's file not read or written: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
}

// Tamper guard: what decides this plugin's masking, kept out of the model's reach. The patterns
// file, read or written (/redact show lists it); the store file of vaults (Bash is checked whole,
// so reading it is refused too); and its enabledPlugins and pluginConfigs entries in a settings
// file. Best effort: a Bash command that spells a path another way (a variable, `cd` first, a
// search over the home folder), an MCP server's own file tools, the plugin's own source and
// `claude plugin disable` get past it.
// its file, a glob over the folder, or the folder itself (`rm -rf …/store`)
const STORE = /plugins[\\/]+store(?:[\\/]+(?:redact|[^\s'"]*[*?[])|[\\/]*(?=[\s'";|&)]|$))/i
// Bash and the rules file: its name (FILE), a glob at the top of a `.claude` folder
// (`cat ~/.claude/*`), or a recursive reader or copier naming that folder. A bare `ls ~/.claude`
// passes, and so does the word claude (`grep -rn claude .`, `~/dotagents/claude/*`). A
// CLAUDE_CONFIG_DIR not named .claude gets the name rule only.
const RULES_SH = /redact-rules\.json|(?:^|[\s'"=~\\/])\.claude[\\/]+[^\s'"\\/]*[*?[]|\b(?:grep|rg|ag|ack|find|tar|zip|rsync|cp|scp)\b[^|;&\n]*(?:^|[\s'"=~\\/])\.claude[\\/]*(?=[\s'";|&)]|$)/i
// where a path lands, `/`-separated and lowercased (a case alias on Windows and macOS), else as
// spelled; a Grep with no path searches the working directory
const land = async ($: EngineInterface, p: string) =>
  ((await $.fs.stat(p, { resolve: true }).catch(() => undefined))?.realPath ?? p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
// a file tool's path that lands on the rules file, or a Grep over a folder that holds it
const reaches = async ($: EngineInterface, e: any, file: string) => {
  const p = e.tool === 'Grep' ? String(e.path ?? '.') : e.file_path ?? e.notebook_path ?? e.path
  if (typeof p !== 'string' || !p) return false
  if (p.toLowerCase().includes(FILE)) return true
  const [at, f] = await Promise.all([land($, p), land($, file)])
  return at === f || (e.tool === 'Grep' && f.startsWith(at + '/'))
}
// A file tool's settings file is any of that name, since ~/.claude/settings.json can be a link
// to one elsewhere (a dotfiles repo) and the tool names the target: the before and after decide.
// Bash names it under a claude folder, and redact.
const SETTINGS = /(?:^|[\\/])settings(?:\.local)?\.json$/i
const SETTINGS_SH = /claude[\\/]+settings(?:\.local)?\.json/i
// this plugin's entries in a settings file's text; undefined when it is no JSON, since a broken
// settings file drops them all
const ours = (text: string) => {
  try {
    const j = JSON.parse(text)
    return JSON.stringify(['enabledPlugins', 'pluginConfigs'].map(k => Object.entries(j?.[k] ?? {}).filter(([id]) => id === 'redact' || id.startsWith('redact@'))))
  } catch { return undefined }
}
const tamper = async ($: EngineInterface, e: any, file: string) => {
  if (e.tool === 'Bash') return STORE.test(e.command) || RULES_SH.test(e.command) || (SETTINGS_SH.test(e.command) && /redact/i.test(e.command))
  if (await reaches($, e, file)) return true
  if (!WRITES[e.tool]) return false
  const path = String(e.file_path ?? e.notebook_path ?? '')
  if (STORE.test(path)) return true
  if (!SETTINGS.test(path) || (e.tool !== 'Write' && e.tool !== 'Edit')) return false
  // an Edit names only the lines it changes, so compare the entries before and after it
  const before = await $.fs.read(path).catch(() => '{}')
  const after = e.tool === 'Write' ? String(e.content)
    : e.replace_all ? before.split(e.old_string).join(e.new_string) : before.replace(e.old_string, () => e.new_string)
  return ours(after) !== ours(before)
}

export const register: Register = (on, options) => {
  // The `patterns` option, lines in /redact add's short form, masked after the file's rules.
  // One that does not compile is skipped, the rest stay on. They run in each hook's budget: a slow
  // one gets the text withheld by the `.catch`es below, never passed on, so bounding its repeats
  // is the user's call.
  // an unset option reads as '', a line no pattern holds
  const settings = (typeof options.patterns === 'string' ? [options.patterns] : Array.isArray(options.patterns) ? options.patterns : [])
    .map(l => String(l).trim()).filter(Boolean)
  const fromSettings = compile(settings.flatMap(line => lineFault(line) ? [] : [read(line)]), 'pattern from settings')
  const skipped = settings.flatMap((src, i) => lineFault(src) ? [`#${i + 1}`] : [])
  // note: the pane's answer to its last add, remove or forget
  const kept: Kept = { rules: [], compiled: [], loose: [], warned: new Set(), note: '', extra: fromSettings.length, envSkip: [], values: [], rawValues: [], saving: Promise.resolve(), vars: { out: new Map(), queue: Promise.resolve() }, rewritten: new Set(), asked: new Set(), reach: new Map(), recorded: new Set(), tasks: new Map(), far: new Set(), calls: new Map(), preamble: new Map(), plans: new Map(), unread: new Set(), pipes: new Map(), deaf: new Set(), raw: false, skipped, revealed: new Set(), tab: 'session', sample: '' }
  // The tamper guard is off while redact is being developed (it refuses the work on its own
  // files); the tests turn it on with this undeclared option. Default it back to on before release.
  const guarded = options.guard === true

  on('session.start', async ($, e, next) => {
    kept.start = join(e.cwd, '.')
    try { await $.command.register({ name: 'redact', description: 'See what redact hides from Claude and manage its rules.', argumentHint: USAGE, immediate: true }) }
    catch (err) { $.ui.log(`redact: /redact not registered: ${(err as Error)?.message ?? err}`, { to: 'debug' }) } // throws on hot reload (no session bound yet)
    try { await prune($) } catch (err) { $.ui.log(`redact: old vaults not pruned: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
    warn($, kept, settings.flatMap((line, i) => lineFault(line) || !mayMiss(read(line)) ? [] : [{ how: `pattern #${i + 1} from settings`, pattern: line }]))
    try { await sync($, kept); badge($, kept, await hold($, kept)) } // a --resume starts with a vault
    catch (err) { $.ui.log(`redact: vault not loaded: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
    try { await touch($, kept) } catch (err) { $.ui.log(`redact: vault time not refreshed: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
    // the project's env values, masked from the first request on
    try { await envRead($, kept, false, e.cwd) } catch (err) { $.ui.log(`redact: env files not read: ${(err as Error)?.message ?? err}`, { to: 'debug' }) }
    return next(e)
  })

  on('command.run', { command: 'redact' }, async ($, e) => {
    const reply = await answer($, kept, fromSettings, e.args).catch(async err => `not done (${await cause($, kept, fromSettings, thrown(err))})`)
    if (!reply) return {}
    // A toast reaches every surface: the whole line composed, its prefix too, then hidden once.
    // With no vault to hide it with, the reply is not shown: it can echo rule text (a regex error).
    // The test's trial with the live vault as it is now: a value added since the preview is hidden too.
    const text = `redact: ${typeof reply === 'string' ? reply : reply.text}`
    const live = await hold($, kept).catch(() => undefined)
    const vault = typeof reply === 'string' ? live : live ? { ...reply.vault, byValue: new Map([...reply.vault.byValue, ...live.byValue]) } : reply.vault
    // whether it took effect is known from the reply's fixed opening, which names no value
    const lead = typeof reply === 'string' && (REFUSED.test(reply) || reply.startsWith('usage:')) ? 'not done' : 'done'
    told($, vault ? seen(text, vault) : `redact: ${lead}, but its reply is not shown, as the vault could not be read to hide values in it`)
    return {}
  })

  // ---- Masking: everything the model reads, before it is recorded or sent.

  // A slash command's line takes no rewrite here: its arguments are masked at command.run, a
  // skill's text at skill.prompt.
  on('prompt.submit', async ($, e, next) => {
    // Every /redact line stays out of the conversation: dropped, it never enters it. command.run
    // has run it by now (`e.command.args` is what its hooks left); the pane opens here only when
    // command.run did not open it, should a build drop before it runs.
    if (e.command?.name === 'redact') {
      const tab = TABS[e.command.args.trim()]
      if (!kept.opened && tab) { kept.tab = tab; kept.note = ''; await $.ui.open({ id: PANE, title: TITLE, focus: true }) }
      kept.opened = false
      return { drop: 'redact: kept out of the conversation' }
    }
    // an env file changed since the last prompt masks from this one on
    await envRead($, kept, true)
    if (e.command) return next(e)
    const { m, done } = await masker($, kept, fromSettings, e.text)
    const text = m(e.text)
    await done()
    return next(text === e.text ? e : { ...e, text })
  }).catch(async ($, _e, next) => ({ drop: `${await failure($, kept, fromSettings, 'this prompt', next.error)}, so it was not sent.` }))

  // /redact's own arguments are a rule for the rules file, not text for the model.
  on('command.run', async ($, e, next) => {
    if (e.command === 'redact' || !e.args) return next(e)
    const { m, done } = await masker($, kept, fromSettings, e.args)
    const args = m(e.args)
    await done()
    return next(args === e.args ? e : { ...e, args })
  }).catch(async ($, e, next) => next.called ? { text: await failure($, kept, fromSettings, `/${e.command}'s output`, next.error) }
    : { text: `${await failure($, kept, fromSettings, `/${e.command}'s arguments`, next.error)}, so it did not run.` })

  // The shell commands a skill or a typed command runs as it loads (`!` and a command in backticks): its text holds what they
  // print, so they count as a shell call's.
  on('classic.PreSkillShellCommand', async ($, e, next) => {
    const command = e.tool_input.command, all = `${kept.preamble.get(e.command_name) ?? ''}\n${command}`
    note(kept.preamble, e.command_name, all)
    await envTouched($, kept, { names: [command], command, isRun: true })
    return next(e)
  })
  on('skill.prompt', async ($, e, next) => {
    const r = await next(e), command = kept.preamble.get(e.skill)
    kept.preamble.delete(e.skill)
    const source: Source | undefined = command === undefined ? undefined : { names: [command], command, isRun: true }
    if (source) { await envShown($, kept, r.text, true); await envTouched($, kept, source, r.text) }
    const { h, m, done } = await masker($, kept, fromSettings, r.text)
    const text = (source ? await covering($, kept, h, m, await reached($, kept, source, r.text), true, r.text) : m)(r.text)
    await done()
    return text === r.text ? r : { ...r, text }
  }).catch(async ($, e, next) => ({ text: `${await failure($, kept, fromSettings, `the ${e.skill} skill's text`, next.error)}, so it was left out.` }))

  // The first message's blocks (CLAUDE.md, the account's email, the date). A rewritten claudeMd
  // text leaves the files behind it unknown, so the engine renders nothing again from them.
  on('prompt.context', async ($, e, next) => {
    const r = await next(e)
    const { m, done } = await masker($, kept, fromSettings, r.blocks.map(b => b.text).join('\n'))
    const blocks = r.blocks.map(b => { const text = m(b.text); return text === b.text ? b : { ...b, text } })
    await done()
    return blocks.some((b, i) => b !== r.blocks[i]) ? { ...r, blocks } : r
  }).catch(async ($, _e, next) => { told($, `${await failure($, kept, fromSettings, 'the first request\'s context (CLAUDE.md, the date)', next.error)}, so it was left out.`); return { blocks: [] } })

  const isActive = (h: Held) => kept.compiled.length + fromSettings.length > 0 || kept.envOn !== false || h.byValue.size > 0

  // The system prompt. Nothing changed hands core's own list back, so `shared` sections keep the
  // prompt cache; failing, only those stay: they read the same for everyone, so hold nothing of ours.
  // While masking is active (including envFiles on with an empty vault) or the vault holds values,
  // append a static `session` guide upfront so flipping from empty to vaulted never busts the
  // session prompt cache mid-conversation.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    const { h, m, done } = await masker($, kept, fromSettings)
    const maskedSections = r.sections.map(s => { const text = m(s.text); return text === s.text ? s : { ...s, text } })
    await done()
    const changed = maskedSections.some((s, i) => s !== r.sections[i])
    if (!isActive(h) || maskedSections.some(s => s.id === GUIDE_ID)) return changed ? { sections: maskedSections } : r
    return { sections: [...maskedSections, { id: GUIDE_ID, text: PLACEHOLDER_GUIDE, scope: 'session' as const }] }
  }).catch(async ($, e, next) => {
    told($, `${await failure($, kept, fromSettings, 'the system prompt', next.error)}, so only its shared sections were sent.`)
    return { sections: (await next(e)).sections.filter(s => s.scope === 'shared') }
  })

  // Keeps exact ${REDACT_n:?LABEL} handles intact across compaction summaries when the vault holds values.
  on('session.compact', async ($, e, next) => {
    let vaulted = false
    try { vaulted = (await hold($, kept)).byValue.size > 0 } catch {}
    if (!vaulted || e.instructions?.includes(COMPACT_NOTE)) return next(e)
    const instructions = e.instructions ? `${e.instructions}\n\n${COMPACT_NOTE}` : COMPACT_NOTE
    return next({ ...e, instructions })
  })

  // Custom subagents may replace the session system prompt, so brief fresh subagents when masking
  // is active (or the vault holds values). Skips resumes (rewrites ignored), forks (inherit parent),
  // teammates (use prompt.compose), and workflow runs (may hold hidden placeholder prompts).
  on('agent.spawn', async ($, e, next) => {
    if (e.resume || e.fork || e.workflow || e.isTeammate || e.prompt.includes(SUBAGENT_NOTE)) return next(e)
    let active = false
    try { await sync($, kept); active = isActive(await hold($, kept)) } catch {}
    if (!active) return next(e)
    return next({ ...e, prompt: e.prompt ? `${e.prompt}\n\n${SUBAGENT_NOTE}` : SUBAGENT_NOTE })
  })

  // What the engine injects per request (a reminder, a mentioned file, a hook's context): the
  // transcript keeps the engine's record, the request carries this answer.
  on('prompt.attachment', async ($, e, next) => {
    const r = await next(e)
    if (typeof r.text !== 'string') return r
    // an @apps/web/.env, lines of one selected in an editor, or an output saved with values of another session in it
    const { source, printed } = rowSource(kept, r.text)
    // what Claude Code says of plan mode names the plan's file
    const plan = (e.detail as { planFilePath?: string } | undefined)?.planFilePath
    if (plan) { note(kept.plans, join('/', plan), ''); await settlePlans($, kept, fromSettings) }
    await envTouched($, kept, source, printed)
    if (/^(?:async_)?hook_/.test(e.type)) await envShown($, kept, r.text, true)
    else if (printed !== undefined) await envShown($, kept, printed, !!source.isRun)
    const { h, m, done } = await masker($, kept, fromSettings, r.text)
    if (plan) coverPlan(h, plan)
    // a prompt that waited or an agent's report was masked before; what a file or a command printed was not
    const isRaw = printed !== undefined, reach = isRaw ? await reached($, kept, source, printed) : undefined
    const text = (await covering($, kept, h, m, reach, isRaw, r.text))(r.text)
    await done()
    return text === r.text ? r : { ...r, text }
  }).catch(async ($, e, next) => { told($, `${await failure($, kept, fromSettings, `an injected ${e.type}`, next.error)}, so it was left out.`); return { text: null } })

  // An MCP server's words about its tools; the built-in tools' are the engine's own.
  on('tool.describe', async ($, e, next) => {
    const r = await next(e)
    if (!e.tool.startsWith('mcp__')) return r
    const { m, done } = await masker($, kept, fromSettings)
    const description = m(r.description)
    await done()
    return description === r.description ? r : { ...r, description }
  }).catch(async ($, e, next) => { void failure($, kept, fromSettings, `the description of ${e.tool}`, next.error); return { ...(await next(e)), description: 'redact: withheld, as masking it failed.' } })

  // Each request to a model, masked whole as it leaves: it holds more than the other hooks get to see (request.ts). One with
  // nothing to mask leaves as it was written. One that can't be looked at is not sent, and Claude Code says why.
  on('http.fetch', async ($, e, next) => {
    const body = next.origin.plugin === 'engine' ? bodyOf(e.url, e.init?.body) : undefined
    if (!body) return next(e)
    const { h, patterns, done } = await masker($, kept, fromSettings)
    const safe = leaving(e.url, e.init?.headers, body, () => looks(kept, h, patterns), () => h.byValue.size)
    if (!safe) return next(e)
    await done()
    if (safe.deny) return { deny: safe.deny }
    if (safe.body) return next({ ...e, init: { ...e.init, body: safe.body } })
    warnSigned($, kept)
    return next(e)
  }).catch(async ($, _e, next) => ({ deny: next.called ? String(next.error.message ?? 'the request failed') : `${await failure($, kept, fromSettings, 'a request to the model', next.error)}, so it was not sent.` }))

  // Every row a conversation keeps, a subagent's too: what the transcript stores and the next
  // request sends. The model's response holds no value it never saw, and a notice is never sent.
  // Failing, the row's text is withheld: the catch puts one line in its place, which nothing in it can stop.
  on('session.append', async ($, e, next) => {
    if (e.door === 'response') return next(e)
    // a /redact line's arguments (a pattern being added) are emptied in any row, a notice too:
    // the engine records them empty already, this holds should it stop
    const scrubbed = blocks(e.message.content, s => s.replace(REDACT_ARGS, '$1$2'))
    if (e.door === 'notice') return next(scrubbed === e.message.content ? e : { ...e, message: { ...e.message, content: scrubbed } })
    const ids = blockIds(scrubbed), all = textsIn(scrubbed).join('\n')
    let reach = ids.map(id => kept.reach.get(id)).find(Boolean), isRaw = e.door === 'tool-result' && !ids.some(id => kept.recorded.has(id))
    // a prompt that names an env file, a ! command or a Monitor's line; a tool's answer had this at tool.call
    if (e.origin.kind !== 'tool') {
      const { source, printed } = rowSource(kept, all)
      await envTouched($, kept, source, printed)
      // what a settings hook printed was in an attachment just before, but for why a Stop hook objects, a note of Claude Code's
      if (e.origin.kind === 'hook' || e.door === 'note') await envShown($, kept, all, e.door === 'note')
      else if (printed !== undefined) await envShown($, kept, printed, !!source.isRun)
      if (printed !== undefined) { reach = await reached($, kept, source, printed); isRaw = e.door === 'command' || e.door === 'queue' }
    }
    // the next answer can be the one that carries the plan
    if (kept.plans.size && (e.door === 'tool-result' || e.door === 'prompt')) await settlePlans($, kept, fromSettings)
    // a plan accepted with "clear context" opens the next session, as the person edited it last
    if (e.origin.kind === 'auto-continuation') await inherit($, kept, all)
    const { h, m, done } = await masker($, kept, fromSettings, all)
    // what an agent or the model wrote holds no value it never saw
    const isTheirs = e.door === 'compaction' || (e.origin.kind === 'tool' && BY_AGENT.test(e.origin.tool)) || (e.door === 'delivery' && !reach)
    const content = blocks(scrubbed, isTheirs ? m : await covering($, kept, h, m, reach, isRaw, all))
    await done()
    for (const id of ids) { kept.reach.delete(id); kept.recorded.delete(id) }
    return next(content === e.message.content ? e : { ...e, message: { ...e.message, content } })
  }).catch(($, e, next) => {
    // Nothing here waits or takes time: past its second the row would go on as it is. The log has a cause that has to be masked.
    const what = e.origin.kind === 'tool' ? `${e.origin.tool}'s answer` : `a row (${e.door})`, why = ownCause(next.error) ?? LOGGED, said = `redact could not mask ${what} (${why}), so it was withheld`
    void failure($, kept, fromSettings, what, next.error)
    // the rows of a turn mostly fail for the same reason, so the person is told of each reason once
    if (kept.withheld !== why) { kept.withheld = why; told($, said) }
    return next({ ...e, message: { ...e.message, content: blocks(e.message.content, () => `${said}. Tell the user.`) } })
  })

  // A message leaving for another agent or session (SendMessage, `$.session.send`): tool.call
  // restored its placeholders, so it is masked again. Only a subagent of this session shares its
  // vault (and its main conversation, to a subagent); any other recipient (another session, a teammate) may hold one where the same number
  // names another value, so there its placeholders go escaped, text it can never restore.
  // Failing, it is not sent.
  on('session.send', async ($, e, next) => {
    const { m, done } = await masker($, kept, fromSettings)
    const masked = m(e.text)
    await done()
    const text = await sharesVault($, e.to, e.agentId) ? masked : masked.replace(PH_OR_ESC, (_p, _esc, body: string) => '${!' + body)
    return next(text === e.text ? e : { ...e, text })
  }).catch(async ($, _e, next) => ({ isDelivered: false, reason: `${await failure($, kept, fromSettings, 'this message', next.error)}, so it was not sent.` }))

  // ---- Restoring: the real values, where they run or are drawn on this machine.

  on('tool.call', async ($, e, next) => {
    // No placeholder, nothing to restore: the vault is not read, so a store that can't be read
    // refuses only the calls that carry a placeholder. The guard below still runs.
    let open = false
    deep(e, s => { open ||= s.includes('REDACT_'); return s }, true)
    const h = open ? await hold($, kept) : undefined
    const missing = new Set<string>()
    const path: unknown = (e as any).file_path, at = h && typeof path === 'string' ? restore(path, h) : path as string, texts = h && WRITES[e.tool] && await isPlan($, kept, at) ? WRITES[e.tool]! : []
    // a file that holds such placeholders, a plan or a copy of one, has what an Edit replaces in one of several forms
    const file = h && e.tool === 'Edit' && holdsPh(e.old_string) ? await $.fs.read(at).then(t => String(t).replaceAll('\r\n', '\n'), () => '') : '', isStamped = file.search(STAMPED) >= 0
    // a question is only shown, so its values come back where the terminal alone shows it
    const isShown = !!h && e.tool === 'AskUserQuestion' && !await isTerminalOnly($)
    let isFilled = false
    const fill = (s: string) => { isFilled ||= [...s.matchAll(PH_OR_ESC)].some(m => !m[1]); return restore(s, h!, missing) }
    const field = (k: string, x: unknown) => {
      if (isShown || KEPT_FIELDS[e.tool]?.includes(k)) return x
      if (k === 'old_string' && typeof x === 'string' && (texts.length || isStamped)) { const old = keptIn(file, adopt(x, h!), h!); if (old !== undefined) return old }
      return texts.includes(k) && typeof x === 'string' ? stamp(adopt(x, h!), h!) : deep(x, fill, true)
    }
    // an MCP tool can take a field of any name, such as an address, and Claude has a placeholder for that; none takes the place
    // of another field, `tool` say
    const named = (k: string) => { const name = fill(k); return name in e ? k : name }
    const input = !h ? e : Object.fromEntries(Object.entries(e).map(([k, x]) => [named(k), field(k, x)])) as typeof e
    if (missing.size) {
      const names = [...missing].join(', ')
      const isNo = missing.size > 1 ? 'are no placeholders' : 'is no placeholder'
      // the deny reaches only the model; the person sees why their call stopped too
      told($, `redact refused ${e.tool}: ${names} ${isNo} this session holds`)
      const escaped = [...missing].map(p => ESC + p.slice(OPEN.length)).join(', ')
      return { deny: `${names} ${isNo} this session's redact vault holds, so its real value cannot be put back. Use the placeholders exactly as they appear in the conversation, or ask the user. To write one as literal text (a doc, a report), put ! after its opening brace: ${escaped}.` }
    }
    if (guarded && await tamper($, input, await place($, kept))) {
      return { deny: `this call would reach the redact plugin's own config (its rules file, its store of vaults, or its entries in a settings file), which decides what gets masked. Ask the user to make that change: they edit the file themselves, or use /redact show.` }
    }
    const asked: unknown = (e as any).command, written = h && typeof asked === 'string' ? adopt(asked, h) : asked
    const { tool, tool_use_id: id = '', agentId, ...given } = input as any, source = sourceOf(kept, tool, given)
    // the command can remove what it prints
    if (source) await envTouched($, kept, source)
    kept.calls.set(id, { source, isCarrying: !!h, isFilled, at: await $.clock.now().catch(() => 0) })
    let lent: string[] = []
    try {
      // one that is refused before it runs gets to no tool.run
      if (!h || !SHELLS.includes(tool) || typeof written !== 'string') return await unanswered($, kept, fromSettings, agentId, await next(input), !!h)
      const run = await lend($, kept.vars, h.v, written, command => $.tool.check({ tool, input: { ...given, command } } as any).catch(() => undefined))
      lent = run.lent
      if (run.deny !== undefined) return { deny: run.deny }
      if (run.command !== asked) kept.rewritten.add(id)
      if (run.isHeld) kept.asked.add(id)
      // Claude Code names a command that runs in the background by its text where it has no description, to other apps too
      const name = run.isTyped && !given.description ? { description: written } : {}
      return await unanswered($, kept, fromSettings, agentId, await next(run.command === asked ? e : { ...input, command: run.command, ...name } as typeof e), true)
    } finally {
      for (const all of [kept.calls, kept.rewritten, kept.asked]) all.delete(id)
      for (const name of await giveBack($, kept.vars, lent)) told($, `redact could not unset REDACT_${name}: commands started from now on can read its value`)
    }
  }).catch(async ($, e, next) => {
    // `called`: the tool ran, so retrying repeats it
    return { deny: await failed($, kept, fromSettings, next.error, why => next.called ? `${e.tool} ran, but its output is withheld: the redact plugin failed after it (${why}).` : `${e.tool} did not run: the redact plugin failed before it (${why}).`) }
  })

  // What a call printed, before a settings hook, the transcript or Claude gets it: what it holds of an env file goes in the
  // vault, how near it came to the store is told, and its record is masked. Here rather than at tool.call, where an answer of
  // redact's own would drop what the settings hooks say to Claude of the call.
  on('tool.run', async ($, e, next) => {
    const r = await next(e)
    const { tool, tool_use_id: id, agentId, ...given } = e as any, call = kept.calls.get(id ?? ''), source = call ? call.source : sourceOf(kept, tool, given)
    const printed = r.deny ?? r.text ?? textsIn(r.result).join('\n')
    let reach: Reach
    if (source) {
      // first by the files that are here, so that a value has the name of its own
      await envShown($, kept, printed, true)
      await envTouched($, kept, source, printed, call?.at || undefined)
      reach = await reached($, kept, source, printed)
      if (source.command) for (const x of [(r.result as any)?.taskId, (r.result as any)?.backgroundTaskId, ...savedIds(printed)]) if (typeof x === 'string') note(kept.tasks, x, source.command)
      if (reach && id) note(kept.reach, id, reach)
    }
    const answer = await recorded($, kept, fromSettings, { tool, tool_use_id: id, agentId }, r, !!call?.isCarrying, reach)
    return unanswered($, kept, fromSettings, agentId, answer, !!call?.isCarrying, reach)
  }).catch(async ($, e, next) => ({ deny: await failed($, kept, fromSettings, next.error, why => `${e.tool} ran, but its output is withheld: the redact plugin failed after it (${why}).`) }))

  // A rule that asks about a command as its values make it still asks, though the command itself
  // now holds variables in their place. Where Claude Code asks and an "always allow" would write a masked
  // value into the settings, the question becomes redact's own: with one of a plugin it offers none.
  on('tool.check', { tool: /^(?:Bash|Monitor|WebFetch|Skill)$/ }, async ($, e, next) => {
    if (e.tool_use_id !== undefined && kept.asked.has(e.tool_use_id)) return { decision: 'ask', reason: 'a permission rule asks about this command with its values in it' }
    const r = await next(e), saved = r.decision === 'ask' && e.tool_use_id !== undefined ? SAVED[e.tool]?.(e.input) : undefined
    const h = typeof saved === 'string' ? await hold($, kept).catch(() => undefined) : undefined
    return h && carries(h, saved) ? { decision: 'ask', reason: `${r.reason ? `${r.reason} ` : ''}redact: "always allow" is left out, as it would write a masked value into your settings.` } : r
  })
  on('settings.read', async ($, e, next) => {
    const r = await next(e)
    // the engine's own read of all of them, which follows on every change
    if (e.source === undefined && next.origin.plugin === 'engine') await ruleSaved($, kept, e.layers).catch(() => {})
    return r
  })

  // Auto mode's classifier is a model request, and tool.call may have filled values in before it:
  // its input is pinned here, so a call that carries one goes to the person instead (a deny
  // where nobody can be asked). So does a command redact changed, which auto mode's server reviewed
  // as the model wrote it. Failing, it asks too.
  on('tool.judge', async ($, e, next) => {
    await sync($, kept)
    const h = await hold($, kept)
    const hint = SHELLS.includes(e.tool) ? ' A placeholder in double quotes, not single quotes or a quoted heredoc, needs no approval of its own.' : ''
    if (kept.rewritten.has(e.tool_use_id)) return { decision: 'ask', reason: `redact: this command was changed so that the shell gets a masked value, after auto mode reviewed it.${hint}` }
    // a call that redact filled a value in, wherever that stands in it, or that masking finds one in
    const isFilled = !SHELLS.includes(e.tool) && !!kept.calls.get(e.tool_use_id)?.isFilled
    return isFilled || wouldMask(h, [...kept.compiled, ...fromSettings], e.input) ? { decision: 'ask', reason: `redact: this call carries a value it masks, so auto mode's classifier does not see it.${hint}` } : next(e)
  }).catch(async ($, _e, next) => ({ decision: 'ask', reason: await failed($, kept, fromSettings, next.error, why => `redact: checking this call for masked values failed (${why}).`) }))

  // The terminal is this machine's; every other surface (the mobile app over Remote Control, the
  // desktop app, VS Code) keeps the placeholders, so drawing never sends a value off the terminal. A
  // failed hook draws the engine's row, placeholders and all.
  // `kept.raw` (the pane's toggle) draws the placeholders on the terminal too, as the model reads
  // them: the transcript and the suggested prompt. A row is masked as it is kept, so one kept
  // before its value was known still carries it. The requests that leave after that don't, but one
  // before them can have, so Claude's view marks such a value (⚠).
  const drawn = (s: string) => !kept.raw && holdsPh(s)
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const f = await draw($, kept, e.surface, e.props.text)
    return next(f ? { ...e, props: { ...e.props, text: f(e.props.text) } } : e)
  })
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const f = await draw($, kept, e.surface, e.props.text)
    return next(f ? { ...e, props: { ...e.props, text: f(e.props.text) } } : e)
  })
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const f = await draw($, kept, e.surface, e.props.input)
    // Claude Code draws a tool of its own by the names of its fields
    return next(f ? { ...e, props: { ...e.props, input: deep(e.props.input, f, /^mcp__/.test(e.props.tool)) } } : e)
  })
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const f = await draw($, kept, e.surface, e.props.output)
    // the answers to questions stand under their questions
    return next(f ? { ...e, props: { ...e.props, output: deep(e.props.output, f, true) } } : e)
  })
  // the engine's guess at the next prompt, in the box: submitted, it is masked again. The event
  // names no surface and the engine sends the text on to attached clients, so values come back
  // only while the terminal is the one surface (none, headless, restores nothing).
  on('prompt.suggest', async ($, e, next) => {
    if (!drawn(e.text)) return next(e)
    return await isTerminalOnly($) ? next({ ...e, text: restore(e.text, await hold($, kept)) }) : next(e)
  })

  // The pane's one cursor is the engine's focus ring, which the arrows and Tab walk: the row cursor
  // (›) and the key line follow it onto a row's buttons, and stay put on any other stop (a tab).
  on('ui.focus', { component: 'Pane', requestId: PANE }, ($, e, next) => {
    const k = e.element ?? ''
    const p = /^(?:pick|forget)-(\$\{.+)$/.exec(k)?.[1]
    const i = /^(?:turn|remove)-(\d+)$/.exec(k)?.[1]
    if (p !== undefined && p !== kept.cursor) kept.cursor = p
    else if (i !== undefined && +i !== kept.ruleAt) { kept.ruleAt = +i; if (kept.arm !== undefined && !kept.arm.startsWith(`${i}:`)) { kept.arm = undefined; kept.note = '' } }
    else return next(e)
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // Under a statusLine command's output, and left out when that output fills the rows it has.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    await sync($, kept)
    const rows = e.props.text ? e.props.text.replace(/\n$/, '').split('\n').length : 0
    if (rows >= e.props.maxRows) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const l = light(kept)
    const beneath = await next(e)
    return (
      <Box flexDirection="column">
        {beneath}
        {l.on
          ? <Text wrap="truncate-end"><Text color="green">●</Text> {l.text}{l.tail ? <Text dimColor> · {l.tail}</Text> : null}</Text>
          : <Text color="warning" wrap="truncate-end">⚠ {l.text}</Text>}
      </Box>
    )
  })

  // The desktop app has no StatusLine: the same light as a chip in the gutter beside the message
  // box. A cell there draws Box and Text alone, so no press; /redact opens the pane. The terminal
  // raises BesidePrompt too, and has the line already.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)
    await sync($, kept)
    const l = light(kept)
    // a warning too long for the gutter says less rather than vanishing when it matters
    const text = [l.on ? 'redact' : kept.broken ? 'redact: rules broken' : kept.skipped.length ? 'redact: pattern skipped' : 'redact off', 'redact off', 'redact']
      .find(t => e.props.maxColumns >= t.length + 2)
    if (!text) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box key="redact-chip">
        {l.on ? <Text color="green">●</Text> : <Text color="warning">⚠</Text>}<Text color={l.on ? undefined : 'warning'} dimColor={l.on}> {text}</Text>
      </Box>
    )
  })

  // The desktop's right-click menu on selected text: test it against the rules in the pane, or
  // mask it from now on. Sync and cheap, as the menu may open before a slow answer: the vault is
  // read in the press. A selection in the transcript is what the desktop drew, placeholders and
  // all, so a value there has been recorded; masking it keeps it out of what is recorded next.
  on('ui.render', { component: 'ContextMenu' }, ($, e, next) => {
    const sel = e.props.selection?.text
    if (!sel?.trim()) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const value = pickable(sel)
    const testIt = async () => {
      kept.sample = sel; kept.tab = 'rules'; kept.note = ''; kept.arm = undefined
      await $.ui.open({ id: PANE, title: TITLE, focus: true })
      $.ui.invalidate('ui.render')
    }
    const maskIt = async () => {
      if (!value) return
      try { told($, `redact: ${await pin($, kept, value)}`) }
      catch (err) { told($, `redact: not masked (${await cause($, kept, fromSettings, thrown(err), value)})`) }
    }
    return (
      <Box flexDirection="column">
        <Button key="redact-test" label="Test in redact" onPress={testIt}><Text dimColor>See what Claude would get</Text></Button>
        {value !== undefined && <Button key="redact-mask" label="Mask with redact" onPress={maskIt}><Text dimColor>Hide this exact text from Claude from now on</Text></Button>}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await sync($, kept)
    const file = await place($, kept)
    const held = await hold($, kept)
    const vault = masked(held)
    const { rules, note, tab, sample } = kept
    const { Box, Text, Button } = $.ui.resolve(e)
    // The desktop's minimized widget: read at a glance, and clicks may not reach it, so no button,
    // and nothing a value or a rule's text could be in.
    if (e.props.placement === 'widget') {
      const l = light(kept)
      const rulesOn = kept.compiled.length + fromSettings.length
      return (
        <Box flexDirection="column">
          {l.on
            ? <Text><Text color="green">●</Text> redact</Text>
            : <Text color="warning">⚠ {l.text}</Text>}
          <Text dimColor size="footnote">{vault.length} masked · {rulesOn} rule{rulesOn === 1 ? '' : 's'}{kept.envOn !== false ? ' · env files' : ''}</Text>
        </Box>
      )
    }
    // The desktop draws in a window, not a grid of cells: sections as headings rather than a rule
    // of ─ counted to the width, no row cursor or key line (each row has its own buttons), and no
    // key hints, as its hotkeys are not known to answer.
    const desk = e.surface === 'desktop'
    // the body's last column left free, as the other panes do: drawn to it, a header lost its end
    // and a right-aligned ✗ vanished
    const w = Math.max(1, (e.props.bodyColumns ?? 80) - 1)
    const len = (s: string) => [...s].length
    const section = (k: string, title: string, right?: string) => {
      if (desk) return (
        <Box key={k} justifyContent="space-between" columnGap={2} flexGrow={1}>
          <Text weight="semibold" size="heading" wrap="truncate-end">{title}</Text>
          {right ? <Text dimColor>{right}</Text> : null}
        </Box>
      )
      const bare = 3 + len(title) + 1
      const r = right && w - bare - (len(right) + 4) >= 2 ? right : undefined
      const fill = Math.max(2, w - bare - (r ? len(r) + 4 : 0))
      return (
        <Text key={k} wrap="truncate-end">
          <Text dimColor>── </Text>
          <Text weight="semibold">{title}</Text>
          <Text dimColor> {'─'.repeat(fill)}</Text>
          {r ? <Text dimColor> {r} </Text> : null}
          {r ? <Text dimColor>──</Text> : null}
        </Text>
      )
    }
    // Any press but a rule's ✗ disarms it, its note with it. Session's own presses need not: the
    // tab switch that reaches them disarms.
    // The desktop app drew a native button from its label alone, its children dropped (seen
    // 2026-11-30): sentence case there, and any state a child showed (● on, ✗) drawn beside it.
    const cap = (s: string) => desk ? s.charAt(0).toUpperCase() + s.slice(1) : s
    const disarm = () => { if (kept.arm !== undefined) { kept.arm = undefined; kept.note = '' } }
    const redraw = (s: string) => { disarm(); kept.note = s; $.ui.invalidate('ui.render') }
    const go = (t: Tab) => { disarm(); kept.tab = t; kept.note = ''; $.ui.invalidate('ui.render') }
    const tabBtn = (t: Tab, title: string, hk: string) => desk ? (
      <Button key={`tab-${t}`} label={title} variant={tab === t ? 'primary' : undefined} dimColor={tab !== t} onPress={() => go(t)} />
    ) : (
      <Button key={`tab-${t}`} label={title} hotkey={desk ? undefined : hk} plain dimColor={tab !== t} onPress={() => go(t)}>
        {tab === t ? <Text weight="bold" underline>{title}</Text> : title}
      </Button>
    )
    // On the terminal hotkeys answer only while the pane holds the keyboard: the row cursor and the
    // key line show then, a hint to click otherwise. Mobile and VS Code press the key line's buttons;
    // the desktop draws none (desk, above).
    const focused = e.surface !== 'terminal' || e.props.isFocused === true
    // a tab's keys as one line at its foot, so no row carries a key prefix that moves its switch
    const arrows = e.surface === 'terminal'
    const keyLine = (k: string, buttons: unknown[], hint: string, right?: unknown) => desk ? (right ? <Box key={k} justifyContent="flex-end">{right as any}</Box> : null) : (
      <Box key={k} justifyContent="space-between" paddingLeft={2} columnGap={2}>
        {focused
          ? <Box columnGap={2}>{arrows && <Text dimColor>↑↓ move</Text>}{buttons as any}</Box>
          : <Text dimColor>click the pane to use keys: ↑↓ move, {hint}</Text>}
        {right ? <Box flexShrink={0}>{right as any}</Box> : null}
      </Box>
    )
    // The value, on the terminal only: every other surface (mobile, desktop, VS Code) keeps the
    // placeholders, so the pane never sends a value there either, but for the desktop's show (peek). The model never reads a pane, and a tool that reads the
    // screen back (a Bash `tmux capture-pane`) returns text the vault masks again, as it holds
    // every value shown here; a screenshot is an image, which nothing masks (README, Limits).
    // A value with a line break or past 40 characters (a private key runs to 8 KB) is cut to its ends
    // until its reveal is pressed, so one key does not fill the pane or show whole on a shared screen.
    const long = (v: string) => e.surface === 'terminal' && (v.includes('\n') || v.length > 40)
    const shown = (p: string, v: string, row = false) => {
      if (row && desk && kept.peek?.p === p) return v
      if (e.surface !== 'terminal') return `${v.length} chars`
      if (!long(v) || kept.revealed.has(p)) return v
      const lines = v.split('\n').length
      const size = `(${lines > 1 ? `${lines} lines, ` : ''}${v.length} chars)`
      // a short one shows its size alone, as its ends would be all of it; a line break draws as ⏎
      const ends = v.length > 20 ? `${v.slice(0, 6)}…${v.slice(-4)} `.replace(/\r?\n/g, '⏎') : ''
      return ends + size
    }
    // A rule with no name is drawn by its regex, and a literal regex is the value itself: off the
    // terminal, rule text is masked by the vault like any other text.
    // Every text the pane draws from rules, sources or samples goes through here as the last step,
    // after any formatting: off the terminal, no held value is drawn, whatever joined it. A step
    // that replaces characters (line breaks to ⏎) hides before it too: oneLine.
    const offTerminal = (s: string) => e.surface === 'terminal' ? clean(lf(s)) : seen(s, held)
    const oneLine = (s: string) => offTerminal((e.surface === 'terminal' ? s : seen(s, held)).replace(/\r\n|\r|\n/g, '⏎'))
    // The desktop's show (#25): one value at a time, for PEEK_MS or until pressed again, as the
    // desktop reports no focus to hide it on. Mobile and VS Code keep the length only.
    const peek = (p: string) => {
      const was = kept.peek?.p
      kept.peek?.timer.cancel(); kept.peek = undefined
      if (was !== p) {
        const timer = $.clock.after(PEEK_MS, () => { if (kept.peek?.p === p) { kept.peek = undefined; $.ui.invalidate('ui.render') } })
        kept.peek = { p, timer }
      }
      $.ui.invalidate('ui.render')
    }
    const reveal = (p: string) => { kept.revealed.has(p) ? kept.revealed.delete(p) : kept.revealed.add(p); $.ui.invalidate('ui.render') }
    // a long pattern is cut in the middle, so its row keeps the remove button on a narrow terminal
    const pattern = (text: string) => <Box flexShrink={1}><Text wrap="truncate-middle">{offTerminal(text)}</Text></Box>
    const skip = (f: string | undefined) => f ? <Text color="red">{offTerminal(` skipped: ${f}`)}</Text> : null
    // under a rule that is on and can miss a match
    const misses = (isLoose: boolean) => isLoose ? <Box paddingLeft={desk ? 0 : 5}><Text color="warning" wrap="wrap">⚠ {MISSES}</Text></Box> : null
    const broken = rules.filter(fault).length + settings.filter(lineFault).length + (kept.broken ? 1 : 0)
    // a placeholder as the pane writes it, `n` for its number: no digits, so no restore reads it as
    // one; `open` ESC writes the escaped form
    const notation = (label: string, open = OPEN) => `${open}n:?${label}}`
    const label = (r: unknown) => fault(r) ? null : <Text dimColor>{` → ${notation(spec(r).label)}`}</Text>
    const lit = kept.compiled.length
    // With more values than can be looked for no sample can be tried, and the pane draws all the same: it has "forget all".
    let tried: ReturnType<typeof tryOn> | undefined, untried = ''
    if (sample && tab === 'rules') try { tried = tryOn(sample, held, [...kept.compiled, ...fromSettings]) } catch (err) { untried = ownCause(thrown(err)) ?? 'it failed' }
    const preview = tried?.out ?? '', hits = tried?.hits ?? []
    // Off the terminal the field is never filled: the sample shows, hidden, in the line under it.
    // Filled, the surface draws it its own way (a one-line field joins lines, which can form a held
    // value), and a placeholder in it, edited beside (x${…}), tests as masked where the real text
    // would not be.
    const fieldValue = e.surface === 'terminal' ? clean(lf(sample)) : ''
    let testField = <Text dimColor>{'  try a sample with /redact test <text>'}</Text>
    const hasInput = e.surface !== 'mobile' // mobile has no Input
    const Input = hasInput ? $.ui.resolve(e).Input : undefined
    if (Input) testField = <Box paddingLeft={desk ? 0 : 2}><Input key="test" value={fieldValue} label={desk ? undefined : 'test'} placeholder="paste text to see what Claude gets" submitLabel="test" onSubmit={v => { disarm(); kept.sample = v; $.ui.invalidate('ui.render') }} /></Box>
    // a rule's or the env files' on/off button: green when on, dim when off or the rule is skipped
    // `active`, not `on`: the hook loader refuses a name that shadows on()
    const toggle = (key: string, active: boolean, label: string, onPress: () => void, faulty?: string, autoFocus?: boolean) => desk ? (
      <Button key={key} label={cap(label)} autoFocus={autoFocus || undefined} onPress={onPress} />
    ) : (
      <Button key={key} label={label} plain autoFocus={autoFocus || undefined} onPress={onPress}><Text color={active && !faulty ? 'green' : undefined} dimColor={!active || !!faulty}>{active ? '● on' : '○ off'}</Text></Button>
    )

    // The desktop's one list row, for a rule and the env files alike: its state as a dot beside its
    // name, a dim detail under the name, the buttons at its end. minWidth 0 lets the name shrink
    // rather than push the buttons off the pane.
    const deskRow = (k: string, active: boolean | undefined, title: unknown, detail: unknown, buttons: unknown) => (
      <Box key={k} justifyContent="space-between" alignItems="center" columnGap="md">
        <Box columnGap="xs" flexShrink={1} flexGrow={1} minWidth={0}>
          {active !== undefined && <Box flexShrink={0}><Text color={active ? 'success' : undefined} dimColor={!active}>{active ? '●' : '○'}</Text></Box>}
          <Box flexDirection="column" flexShrink={1} minWidth={0}>
            {title as any}
            {detail as any}
          </Box>
        </Box>
        <Box flexShrink={0} columnGap="xs">{buttons as any}</Box>
      </Box>
    )
    // indented by padding, not leading spaces, so a line that wraps keeps its indent
    // dim by default; 'ink' sets it in the full text colour, any other colour names itself
    const para = (text: string, color?: string) => <Box paddingLeft={desk ? 0 : 2}><Text dimColor={!color} color={color === 'ink' ? undefined : color} wrap="wrap">{text}</Text></Box>
    const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
    // What masks from now on. A fresh install has env files on and no rule: said, so the green
    // line does not read as everything covered.
    const ruleCount = lit + fromSettings.length
    const envOn = kept.envOn !== false
    const masking = [ruleCount ? count(ruleCount, 'rule') : '', envOn ? 'env files' : ''].filter(Boolean)
    const status = masking.length
      ? <Text color={desk ? 'success' : 'green'} weight={desk ? 'medium' : undefined} wrap="wrap">● On: {masking.join(' and ')}{ruleCount ? '' : desk ? ' only, no rules' : ' only, no rules (r)'}</Text>
      : <Text color="warning" weight={desk ? 'medium' : undefined} wrap="wrap">○ Off: no rules on{desk ? '' : ' (r)'}</Text>
    // Help is a toggle on each tab, off by default: the pane shows what is on and what to press,
    // and h adds the why. A Help tab of its own was a page nobody opened at the moment of doubt.
    const help = kept.help === true
    const tip = (text: string) => help && para(text)
    // a term at normal weight in a 16-column field, its meaning dim beside it, wrapping in its column
    const row = (k: string, d: string) => desk ? <Box key={k}><Text wrap="wrap">{k} <Text dimColor>{d}</Text></Text></Box> : (
      <Box key={k}>
        <Box flexShrink={0}><Text>{`  ${k.padEnd(14)}`}</Text></Box>
        <Box flexShrink={1}><Text dimColor wrap="wrap">{d}</Text></Box>
      </Box>
    )
    // The draw switch's two states, the one drawn now bracketed and bold, the other dim and padded to
    // the same width, so a flip moves nothing. It switches the transcript, not this pane: named so.
    const drawState = (title: string, active: boolean) => <Text dimColor={!active} weight={active ? 'bold' : undefined}>{active ? `[${title}]` : ` ${title} `}</Text>
    // the desktop's: the state in a panel of its own, first, as it holds on both tabs; the tabs under
    // it with help at their end
    const topBar = () => desk ? (
      <Box flexDirection="column" gap="md">
        <Box key="status" borderStyle="round" borderColor={masking.length ? 'success' : 'warning'} paddingX="md" paddingY="sm" flexDirection="column">
          {status}
        </Box>
        <Box justifyContent="space-between" columnGap="md" flexWrap="wrap">
          <Box columnGap="xs">
            {tabBtn('session', `Session (${vault.length})`, 's')}
            {tabBtn('rules', 'Rules', 'r')}
          </Box>
          <Box columnGap="md" alignItems="center">
            {broken > 0 && <Text color="red">⚠ {count(broken, 'rule')} invalid</Text>}
            <Button key="help" label={help ? 'Hide help' : 'Help'} dimColor onPress={() => { disarm(); kept.help = !help; $.ui.invalidate('ui.render') }} />
          </Box>
        </Box>
        {note && <Text color={REFUSED.test(note) ? 'warning' : undefined} dimColor={!REFUSED.test(note)}>{offTerminal(note)}</Text>}
      </Box>
    ) : (
      <Box flexDirection="column">
        {/* the tabs on a row of their own: beside the status, a long one wrapped a tab away */}
        <Box flexWrap="wrap" columnGap={2}>
          {tabBtn('session', `Session (${vault.length})`, 's')}
          {tabBtn('rules', 'Rules', 'r')}
          {broken > 0 && <Text color="red">⚠ {count(broken, 'rule')} invalid</Text>}
          <Button key="help" label={help ? 'hide help' : 'help'} hotkey={desk ? undefined : 'h'} plain dimColor onPress={() => { disarm(); kept.help = !help; $.ui.invalidate('ui.render') }} />
        </Box>
        {status}
        {e.surface === 'terminal' && (
          <Box gap={1}>
            <Text dimColor>Transcript:</Text>
            <Button key="raw" label={kept.raw ? 'show real values' : "show Claude's view"} hotkey="d" plain onPress={async () => { disarm(); kept.raw = !kept.raw; badge($, kept, await hold($, kept)); $.ui.invalidate('ui.render') }}>
              <Text>{drawState('real values', !kept.raw)}{drawState("Claude's view", kept.raw)}</Text>
            </Button>
          </Box>
        )}
        {note && <Text color={REFUSED.test(note) ? 'warning' : undefined} dimColor={!REFUSED.test(note)}>{offTerminal(note)}</Text>}
      </Box>
    )

    // The values under the rule or file that masked each, in the vault's order: the order the row
    // cursor (›) follows the focus ring through. The page drawn is the cursor's.
    const grouped = (xs: typeof vault) => { const all = new Map<string, typeof vault>(); for (const x of xs) { const g = all.get(x.by); if (g) g.push(x); else all.set(x.by, [x]) } return all }
    const order = [...grouped(vault).values()].flat()
    const at = Math.max(0, order.findIndex(x => x.p === kept.cursor))
    const from = at - at % PAGE, rows = order.slice(from, from + PAGE), groups = grouped(rows)
    const cur = order[at]?.p
    const aim = (p: string | undefined) => { kept.cursor = p; $.ui.invalidate('ui.render') }
    const pw = Math.max(0, ...rows.map(x => len(x.p)))
    // the cursor goes on to the row after the forgotten one, wherever the cursor was
    // (past the forgotten value's other spellings, which go with it)
    const forgetCur = async (p: string) => {
      const i = order.findIndex(x => x.p === p), other = (x: { p: string }) => baseOf(x.p) !== baseOf(p)
      kept.cursor = (order.slice(i + 1).find(other) ?? order.slice(0, i).reverse().find(other))?.p
      redraw(await forget($, kept, p))
    }
    const curValue = order[at]?.v
    const sessionKeys = () => vault.length > 0 && keyLine('session-keys', [
      curValue !== undefined && long(curValue) && <Button key="cur-reveal" label={kept.revealed.has(cur!) ? 'hide' : 'reveal'} hotkey="v" plain dimColor onPress={() => reveal(cur!)} />,
      <Button key="cur-forget" label="forget" hotkey="x" plain dimColor onPress={() => cur && forgetCur(cur)} />,
    ].filter(Boolean), 'x forget',
    vault.length > 1 && <Button key="forget-all" label={cap('forget all')} plain dimColor onPress={async () => redraw(await forgetAll($, kept))} />)
    const sessionTab = () => (
      <Box flexDirection="column">
        {help && (
          <Box flexDirection="column" marginBottom={1}>
            {section('sec-how', 'How redact works')}
            {para(`redact swaps what your rules match for placeholders like ${notation('API_KEY')} before Claude sees it. Claude's tools still get the real value. Real values stay in a file on this machine.`, 'ink')}
            {para(`To start, turn on a rule in Rules${desk ? '' : ' (r)'} and paste a sample under Test to check it. Values show up here once something matches.`, 'ink')}
          </Box>
        )}
        {/* keyed on no rule, as a fresh install has env files on and may hold values from them */}
        {!help && ruleCount === 0 && <Box marginBottom={vault.length ? 1 : 0}>{para(desk ? 'No rules on yet. Turn one on under Rules.' : 'No rules on yet. Press r to turn one on, or h for help.', 'ink')}</Box>}
        {vault.length === 0 && ruleCount > 0 && para('Nothing masked yet.', 'ink')}
        {order.length > PAGE && (
          <Box key="pages" columnGap={2} paddingLeft={desk ? 0 : 2} marginBottom={1} alignItems={desk ? 'center' : undefined}>
            <Text>{`${from + 1} to ${from + rows.length} of ${order.length}`}</Text>
            {from > 0 && <Button key="page-back" label={cap('previous')} plain={!desk || undefined} onPress={() => aim(order[from - PAGE]!.p)} />}
            {from + PAGE < order.length && <Button key="page-on" label={cap('next')} plain={!desk || undefined} onPress={() => aim(order[from + PAGE]!.p)} />}
          </Box>
        )}
        {[...groups].map(([by, xs]) => (
          <Box key={`by-${by}`} flexDirection="column">
            {section(`src-${by}`, oneLine(by))}
            {/* one line per value, a revealed one too (its line breaks draw as ⏎): the value shrinks,
                the placeholder, padded to the widest, and the cursor's actions do not */}
            {xs.map(({ p, v }) => (
              <Box key={p} justifyContent="space-between" columnGap={2} alignItems={desk ? 'center' : undefined}>
                <Box flexShrink={1} minWidth={desk ? 0 : undefined} columnGap={desk ? 'md' : undefined}>
                  {!desk && <Text>{focused && p === cur ? '› ' : '  '}</Text>}
                  <Box flexShrink={0}>{desk ? <Text mono>{p}</Text> : <Button key={`pick-${p}`} label={p} plain autoFocus={p === cur || undefined} onPress={() => aim(p)} />}</Box>
                  {/* minWidth 0, or the desktop keeps a shown value at its full width, under the buttons */}
                  <Box flexShrink={1} minWidth={desk ? 0 : undefined}><Text wrap="truncate-end" dimColor={desk && kept.peek?.p !== p}>{desk ? '' : ' '.repeat(pw - len(p) + 2)}{shown(p, v, true).replace(/\r\n|\r|\n/g, '⏎')}</Text></Box>
                </Box>
                {/* on every row, as a rule's ✗ is: the arrows walk the ring in document order, and
                    buttons that came and went with the cursor made each step land somewhere new */}
                <Box flexShrink={0} columnGap={2}>
                  {desk && <Button key={`show-${p}`} label={kept.peek?.p === p ? 'Hide' : 'Show'} plain dimColor onPress={() => peek(p)} />}
                  <Button key={`forget-${p}`} label={cap('forget')} plain onPress={() => forgetCur(p)}><Text dimColor>✗</Text></Button>
                </Box>
              </Box>
            ))}
          </Box>
        ))}
        {help && (
          <Box flexDirection="column" marginTop={1}>
            {section('sec-know', 'Good to know')}
            {row('once masked', 'a value keeps its placeholder for the whole session')}
            {row('spellings', 'another case, URL-encoding or escape of a value keeps its number, with a letter after it (1b)')}
            {row('forget', 'Claude can no longer use the placeholder, nor its other spellings. If the value shows up again, it gets a new number.')}
            {row('unknown', "a tool call with a placeholder this session doesn't hold is refused")}
            {row(notation('LABEL', ESC), `writes the placeholder as plain text`)}
            {row('tools', 'all of them get real values, web and MCP tools too')}
            {row('other apps', `Desktop, VS Code and mobile show placeholders, but for the real value in what they ask you to allow${desk ? ". A row's show draws its value for 10 seconds" : ''}. The terminal shows real values.`)}
            {desk && row('right-click', 'selected text in the conversation: test it here, or mask it from now on')}
          </Box>
        )}
      </Box>
    )

    // the Rules tab's row cursor, by index, kept in range as rules come and go
    const ruleAt = Math.min(Math.max(0, kept.ruleAt ?? 0), Math.max(0, rules.length - 1))
    const turnRule = async (i: number) => { kept.ruleAt = i; redraw(await turn($, kept, `${i + 1}`, !isOn(rules[i]))) }
    // The first press arms the ✗, the second removes: a slip off the switch beside it cost a rule.
    // Armed by the rule and its place, read afresh at the press, so a file edited by hand between
    // the presses re-arms instead of removing the rule now in that place.
    const armOf = (i: number) => `${i}:${JSON.stringify(kept.rules[i])}`
    const removeRule = async (i: number) => {
      await sync($, kept)
      if (kept.arm !== armOf(i)) { kept.arm = armOf(i); kept.ruleAt = i; kept.note = desk ? `press Remove? to remove rule ${i + 1}` : `press ✗ again to remove rule ${i + 1}`; $.ui.invalidate('ui.render'); return }
      kept.ruleAt = Math.max(0, i - (i === kept.rules.length - 1 ? 1 : 0))
      redraw(await remove($, kept, `${i + 1}`))
    }
    const rulesKeys = () => rules.length > 0 && keyLine('rules-keys', [
      <Button key="rule-turn" label="on/off" hotkey="t" plain dimColor onPress={() => turnRule(ruleAt)} />,
      <Button key="rule-remove" label={kept.arm === armOf(ruleAt) ? 'remove?' : 'remove'} hotkey="x" plain dimColor onPress={() => removeRule(ruleAt)} />,
    ], 't on/off, x remove')

    // The new rule form, behind one button so the tab stays short and the arrows walk past it.
    // Typing redraws it (onInput), so the placeholder and the check follow what is typed.
    const draft = kept.draft
    const setDraft = (d: Draft | undefined) => { kept.draft = d; $.ui.invalidate('ui.render') }
    // The button pressed goes as the form opens or closes, and the keyboard would go back to the
    // prompt with it: the focus moves to what replaces it. Refused when the pane does not hold it.
    const focusOn = (key: string) => { void $.ui.focus({ requestId: PANE, key }).catch(() => {}) }
    const edit = (patch: Partial<Draft>) => setDraft({ ...DRAFT, ...kept.draft, ...patch })
    // why a draft does not read, a regex error in the words the check line uses
    const why = (err: unknown) => err instanceof SyntaxError
      ? `not a valid regex: ${err.message.replace(/^Invalid regular expression: (?:\/.*\/[a-z]*: )?/, '')}`
      : (err as Error).message
    // Enter empties the terminal's field, and a redraw with the text it already drew does not put
    // it back: a refused draft is drawn empty once, then with its text again.
    const restore = async (key: keyof Draft) => {
      const d = kept.draft
      if (!d || typeof d[key] !== 'string' || !d[key]) return
      setDraft({ ...d, [key]: '' })
      await $.clock.sleep(30).catch(() => {})
      if (kept.draft) setDraft({ ...kept.draft, [key]: d[key] })
    }
    const submitDraft = async (from?: keyof Draft) => {
      const d = kept.draft ?? DRAFT
      let said: string
      if (!d.pattern.trim()) said = 'nothing added: give a pattern'
      else {
        let rule: Rule | undefined
        try { rule = fromDraft(d) } catch (err) { said = `not added: ${why(err)}` }
        said = rule ? await addRule($, kept, rule) : said!
      }
      if (!REFUSED.test(said)) { kept.draft = undefined; focusOn('new-rule') }
      redraw(said)
      if (from && kept.draft) void restore(from)
    }
    // what the draft would mask as, and a line on the pattern: why it does not read, or what it
    // matches in the test sample
    const check = (d: Draft) => {
      let r: Rule | undefined, no = ''
      try { r = d.pattern.trim() ? fromDraft(d) : undefined } catch (err) { no = why(err) }
      const as = r?.replacement ?? (d.name.trim() ? toLabel(d.name) : 'SECRET')
      if (r && mayMiss(r)) no = MISSES
      if (no || !r || !sample) return { as, why: no, found: '' }
      // masked as the Test section masks, so min, mixed only, skip prose and a v group count
      const tried = fresh()
      mask(sample, tried, compile([r], 'rule'))
      const n = masked(tried).length
      return { as, why: no, found: n ? `masks ${count(n, 'value')} in your test sample` : 'masks nothing in your test sample' }
    }
    const opt = (key: string, set: boolean | undefined, text: string, flip: () => void) => (
      <Button key={key} label={`${text} ${set ? 'on' : 'off'}`} plain onPress={flip}><Text color={set ? "green" : undefined} dimColor={!set}>{set ? "●" : "○"}</Text> {text}</Button>
    )
    const field = (label: string, input: unknown) => (
      <Box columnGap={1}><Box width={desk ? 8 : 9} flexShrink={0}><Text dimColor>{label}</Text></Box><Box flexGrow={1} flexShrink={1}>{input as any}</Box></Box>
    )
    const addForm = () => {
      if (!Input) return <Text dimColor>{'  add one with /redact add LABEL: regex'}</Text>
      if (!draft) return <Box paddingLeft={desk ? 0 : 2} marginTop={desk ? 'sm' : undefined} alignItems={desk ? 'flex-start' : undefined}><Button key="new-rule" label={cap('new rule')} hotkey={desk ? undefined : 'a'} plain dimColor onPress={() => { disarm(); setDraft({ ...DRAFT }); focusOn('add') }} /></Box>
      const c = check(draft)
      // each switch as the rule would have it: set in the form, else as a pasted line has it
      let pasted: Rule | undefined
      try { pasted = read(draft.pattern.trim()) } catch {}
      const sw = { i: draft.i ?? !!pasted?.ignoreCase, strong: draft.strong ?? !!pasted?.strong, prose: draft.prose ?? !!pasted?.prose }
      return (
        <Box flexDirection="column" paddingLeft={desk ? 0 : 2} marginTop={1} gap={desk ? 'xs' : undefined}>
          {field('pattern', <Input key="add" value={draft.pattern} placeholder={String.raw`a regex, like \be\d{6}\b`} submitLabel="add" autoFocus onInput={v => edit({ pattern: v })} onSubmit={v => { edit({ pattern: v }); return submitDraft('pattern') }} />)}
          {c.why ? <Box paddingLeft={desk ? 9 : 10}><Text color="warning" wrap="wrap">{c.why}</Text></Box> : c.found ? <Box paddingLeft={desk ? 9 : 10}><Text dimColor>{c.found}</Text></Box> : null}
          {field('name', <Input key="new-name" value={draft.name} placeholder="like Employee ID (optional)" submitLabel="add" onInput={v => edit({ name: v })} onSubmit={v => { edit({ name: v }); return submitDraft('name') }} />)}
          <Box paddingLeft={desk ? 9 : 10}><Text dimColor>masks as {notation(c.as)}</Text></Box>
          <Box paddingLeft={desk ? 9 : 10} columnGap={2} flexWrap="wrap">
            {opt('new-i', sw.i, 'ignore case', () => edit({ i: !sw.i }))}
            {opt('new-strong', sw.strong, 'mixed characters only', () => edit({ strong: !sw.strong }))}
            {opt('new-prose', sw.prose, 'skip prose', () => edit({ prose: !sw.prose }))}
          </Box>
          {field('min', <Input key="new-min" value={draft.min} placeholder="shortest length to mask (optional)" submitLabel="add" onInput={v => edit({ min: v })} onSubmit={v => { edit({ min: v }); return submitDraft('min') }} />)}
          {help && <Box flexDirection="column" marginTop={1}>
            {row('ignore case', 'matches upper and lower case alike')}
            {row('mixed characters only', 'masks only values of 8+ characters that mix letters, digits or symbols')}
            {row('skip prose', 'leaves "key: some words" alone, so headings and notes stay readable')}
            {row('min', 'masks only values this long or longer that are not all lowercase')}
          </Box>}
          <Box columnGap={2} marginTop={1}>
            <Button key="new-add" label={cap('add rule')} variant="primary" onPress={() => submitDraft()} />
            <Button key="new-cancel" label={cap('cancel')} plain dimColor onPress={() => { disarm(); kept.note = ''; setDraft(undefined); focusOn('new-rule') }} />
          </Box>
        </Box>
      )
    }

    // Awaited here, as the return below calls it sync: the folder the env files are read in
    // (seedHere's fallback), ~ for the home folder; a failed read drops it from the Env files line.
    const rulesTab = await (async () => {
      const home = await $.env.get('HOME') || await $.env.get('USERPROFILE')
      const cwd = await $.session.cwd().catch(() => undefined)
      const tilde = (p: string | undefined) => p && home && p.startsWith(home) && /^(?:[\\/]|$)/.test(p.slice(home.length)) ? '~' + p.slice(home.length) : p
      const here = tilde(cwd)
      // The desktop cuts any text at its end, which lost the folder's name: there, the last two
      // folders after …, or the last alone when its parent is an id-like name past 20 characters.
      // A leading ~ is no folder: ~/a/b as …/a/b would lose the home marker and save no width.
      const tail = (p: string) => {
        const sep = p.includes('\\') ? '\\' : '/'
        const parts = p.split(/[\\/]/).filter(Boolean)
        if (parts.length - (parts[0] === '~' ? 1 : 0) <= 2) return p
        const keep = parts.at(-2)!.length > 20 ? parts.slice(-1) : parts.slice(-2)
        return `…${sep}${keep.join(sep)}`
      }
      return () => (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            {section('sec-rules', 'Rules', `${lit} of ${rules.length} on`)}
            {tip(`A rule masks what it matches while it's on. Saved in ${tilde(file)}, for all projects.`)}
            {kept.broken && para(`${FILE} ${kept.broken}. Using the last rules that read until you fix it.`, 'red')}
            {rules.length === 0 && <Text dimColor>{desk ? 'none yet' : '  none yet'}</Text>}
            {rules.map((r: any, i) => {
              const src = typeof r?.pattern === 'string' ? r.pattern : JSON.stringify(r)
              const name = typeof r?.name === 'string' && r.name ? r.name : undefined
              const f = fault(r), enabled = isOn(r), atRow = focused && !desk && i === ruleAt, armed = kept.arm === armOf(i)
              if (desk) return deskRow(`rule-${i}`, enabled && !f,
                name ? <Text weight="medium" maxLines={1}>{offTerminal(`${i + 1}. ${name}`)}</Text> : <Text mono wrap="truncate-middle">{offTerminal(`${i + 1}. ${src}`)}</Text>,
                <Box flexDirection="column" minWidth={0}>
                  {!f && <Text dimColor mono size="footnote" wrap="truncate-middle">{notation(spec(r).label)}</Text>}
                  {skip(f)}
                  {name && help && <Text dimColor mono size="footnote" wrap="truncate-middle">{offTerminal(src)}</Text>}
                  {misses(kept.loose.includes(i))}
                </Box>,
                [toggle(`turn-${i}`, enabled, enabled ? 'turn off' : 'turn on', () => turnRule(i), f, i === ruleAt),
                  <Button key={`remove-${i}`} label={armed ? 'Remove?' : 'Remove'} dimColor={!armed} onPress={() => removeRule(i)} />])
              return (
                <Box key={`rule-${i}`} flexDirection="column">
                  {/* a named rule gets its name on its own line and the regex dimmed below it:
                      on one line, a long regex buried the name */}
                  <Box justifyContent="space-between" columnGap={1}>
                    <Box flexShrink={1}>{!desk && <Text>{atRow ? '› ' : '  '}</Text>}{name ? <Box flexShrink={1}><Text wrap="truncate-end">{offTerminal(`${i + 1}. ${name}`)}</Text></Box> : pattern(`${i + 1}. ${src}`)}{label(r)}{skip(f)}</Box>
                    <Box flexShrink={0} columnGap={1}>
                      {toggle(`turn-${i}`, enabled, enabled ? 'turn off' : 'turn on', () => turnRule(i), f, i === ruleAt)}
                      <Button key={`remove-${i}`} label="remove" plain onPress={() => removeRule(i)}>
                        {armed ? <Text color="warning">✗ remove?</Text> : <Text dimColor>✗</Text>}
                      </Button>
                    </Box>
                  </Box>
                  {/* the regex under the cursor's row only, with help shown: a list of regexes hid the names */}
                  {name && help && (desk || atRow) && <Text dimColor wrap="truncate-middle">{offTerminal(desk ? src : `     ${src}`)}</Text>}
                  {misses(kept.loose.includes(i))}
                </Box>
              )
            })}
            {addForm()}
          </Box>
          {/* only when the file lists one: a value's text on the terminal, as a rule's regex shows
              there; elsewhere its label and length, never the text, which the vault may not hold */}
          {kept.values.length > 0 && <Box flexDirection="column">
            {section('sec-values', 'Values', count(kept.values.length, 'value'))}
            {tip(`Each exact text masks as its label in every session. Saved in ${tilde(file)}; add one with /redact mask LABEL: text.`)}
            {kept.values.map(v => (
              <Box key={`value-${v.at}`} justifyContent="space-between" columnGap={1}>
                <Box flexShrink={1}><Text wrap="truncate-middle">{e.surface === 'terminal' ? clean(lf(`${desk ? '' : '  '}${v.label}  ${v.text}`)).replace(/\n/g, '⏎') : `${desk ? '' : '  '}${v.label}  ${v.text.length} chars`}</Text></Box>
                <Box flexShrink={0}>
                  <Button key={`value-x-${v.at}`} label={desk ? 'Remove' : 'remove value'} plain onPress={async () => redraw(await removeValue($, kept, v))}><Text dimColor>✗</Text></Button>
                </Box>
              </Box>
            ))}
          </Box>}
          <Box flexDirection="column">
            <Box gap={1}>
              <Box flexShrink={1} flexGrow={desk ? 1 : undefined}>{section('sec-test', 'Test', tried ? `${hits.length} matched` : undefined)}</Box>
              {sample && <Box flexShrink={0}><Button key="clear-test" label={cap('clear')} plain onPress={() => { disarm(); kept.sample = ''; $.ui.invalidate('ui.render') }}><Text dimColor>✗</Text></Button></Box>}
            </Box>
            {testField}
            {tip('Shows what Claude gets from your sample with the rules that are on and the values already masked this session. Nothing is saved.')}
            {untried && para(`not tested: ${untried}`, 'warning')}
            {tried && (
              <Box flexDirection="column">
                {para(e.surface === 'terminal' ? clean(lf(`Claude gets: ${preview}`)) : seen(`Claude gets: ${preview}`, tried!.trial), 'ink')}
                {inside(preview, tried!.trial) && para(INSIDE, 'warning')}
                {hits.length === 0
                  ? <Text dimColor>{desk ? '' : '    '}{lit + fromSettings.length ? 'no rule matched' : 'no rule matched: none is on'}</Text>
                  : hits.map(x => { const line = `${desk ? '' : '    '}${x.p}  ${shown(x.p, x.v).replace(/\r\n|\r|\n/g, '⏎')} · by ${x.by}`; return <Text key={x.p} dimColor>{e.surface === 'terminal' ? clean(lf(line)) : seen(line, tried!.trial)}</Text> })}
              </Box>
            )}
          </Box>
          <Box flexDirection="column">
            {section('sec-env', 'Env files') /* no state at its end: the switch below reads it */}
            {desk ? deskRow('env-row', envOn, <Text weight="medium">.env files</Text>,
              here ? <Text dimColor mono size="footnote" wrap="truncate-middle">{offTerminal(tail(here))}</Text> : null,
              toggle('env', envOn, envOn ? 'turn off' : 'turn on', async () => redraw(await envTurn($, kept, !envOn)))) : <Box justifyContent="space-between" columnGap={1}>
              <Box flexShrink={1}>{para(`.env files${here ? ` in ${here}` : ''}`)}</Box>
              <Box flexShrink={0}>{toggle('env', kept.envOn !== false, kept.envOn === false ? 'turn on' : 'turn off', async () => redraw(await envTurn($, kept, kept.envOn === false)))}</Box>
            </Box>}
            {tip('Masks the values whose key says they are secret, and any that looks like one, with no rule. Values already masked stay masked when you turn it off.')}
          </Box>
          {/* only when the option is set: an empty section of an advanced option was noise to a new user (Help names it) */}
          {settings.length > 0 && <Box flexDirection="column">
            {section('sec-settings', 'From settings', `${settings.length} on`)}
            {tip('Always on. Set by the patterns option in settings.json.')}
            {settings.map((src, i) => (
              <Box key={`set-${i}`} flexDirection="column">
                <Box>{pattern(`${desk ? '' : '  '}${src}`)}{lineFault(src) ? null : label(read(src))}{skip(lineFault(src))}</Box>
                {misses(!lineFault(src) && mayMiss(read(src)))}
              </Box>
            ))}
          </Box>}
          {help && (
            <Box flexDirection="column">
              {section('sec-format', 'Writing a rule')}
              {row('pattern', String.raw`a JavaScript regex. \b marks a word edge, \d a digit, {6} six of them.`)}
              {row('(?<v>...)', String.raw`masks only group v. (?<pre>KEY=)(?<v>\S+) keeps KEY= visible.`)}
              {row('name', `names the rule and its placeholder. Employee ID masks as ${notation('EMPLOYEE_ID')}, no name as ${notation('SECRET')}.`)}
              {row('one line', String.raw`/redact add and the pattern field also take EMPLOYEE_ID i min=6: \be\d{6}\b`)}
              {row('by hand', `edit ${FILE}. Each rule has pattern, replacement, enabled and name.`)}
            </Box>
          )}
        </Box>
      )
    })()

    return (
      <Box key="pane-root" flexDirection="column" gap={desk ? 'lg' : 1} width={desk ? undefined : w}>
        {topBar()}{tab === 'session' && sessionTab()}{tab === 'rules' && rulesTab()}
        {tab === 'session' && sessionKeys()}{tab === 'rules' && rulesKeys()}
      </Box>
    )
  })
}
