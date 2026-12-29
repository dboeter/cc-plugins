import type { EngineInterface } from 'claude-code'
import { ESC, OPEN, PH_OR_ESC, PH_SPLIT, PH_START, PLAIN_PH, baseOf, labelOf, numberOf } from './placeholder'
import { SPARES, VARS, setSpare, setVar } from './vars'

// Gives a shell command its values: in its environment, so the command itself holds none, or typed in and quoted for where
// each stands, where the permission rules allow only that.

// Where bash reads a placeholder: `sh` bare in a command, `dq` in double quotes, `doc` in a heredoc it expands, `sq` in
// single quotes, `ansi` in $'…', `raw` in a heredoc with a quoted delimiter, `rem` in a comment. `slash`: a backslash
// right before it keeps bash from expanding it. `lone`: a `$` right before it, which bash would pair with the
// placeholder's own. `tick`: inside backticks, where a backslash means something else. `docs`: the heredocs around it.
type How = 'sh' | 'dq' | 'doc' | 'sq' | 'ansi' | 'raw' | 'rem'
type Doc = { word: [from: number, to: number]; from: number; to: number; end: string; tabs: boolean; quoted: boolean }
type Spot = { at: number; to: number; esc: boolean; how: How; slash: boolean; lone: boolean; tick: boolean; docs: Doc[] }

// How bash reads the placeholders of a command, live and escaped ones, in order. Undefined where it can't tell: this is no
// bash parser, and `case`, a quote left open, a placeholder within another ${ }, a backslash within backticks, a word split
// over two lines by a backslash, and a line ending in a backslash in a heredoc are past it.
const CANNOT = new Error('the command is past what redact reads')
const unsure = (): never => { throw CANNOT }
const spots = (cmd: string): Spot[] | undefined => {
  const out: Spot[] = []
  let tick = false
  // the length of the placeholder at i, 0 when none is there
  const phAt = (i: number) => PH_START.exec(cmd.slice(i, i + 300))?.[0].length ?? 0
  const put = (at: number, how: How, more: Partial<Spot> = {}) => {
    const to = at + phAt(at)
    out.push({ at, to, esc: cmd.startsWith(ESC, at), how, slash: false, lone: false, tick, docs: [], ...more })
    return to - 1
  }
  // every placeholder of a stretch bash takes as it is
  const plain = (from: number, to: number, how: How) => {
    for (const m of cmd.slice(from, to).matchAll(PH_OR_ESC)) {
      const at = from + m.index
      put(at, how, { slash: how === 'ansi' && /(?<!\\)(?:\\\\)*\\$/.test(cmd.slice(from, at)) })
    }
  }
  // Each of these reads from i and gives the index of the last character it took.
  const slash = (i: number, how: How) => phAt(i + 1) ? put(i + 1, how, { slash: true }) : i + 1
  const dollar = (i: number, end: number, how: How): number => {
    if (phAt(i)) return put(i, how)
    if (cmd[i + 1] === '$') return phAt(i + 1) ? put(i + 1, how, { lone: true }) : i + 1
    if (cmd[i + 1] === '(') return code(i + 2, end, ')')
    if (cmd[i + 1] === '{') return braces(i + 2, end)
    return i
  }
  // Another expansion, `${x:-"y"}`: what quotes mean in it depends on what is around it, so it is passed over whole, and only
  // where it ends in the same place either way.
  const braces = (i: number, end: number): number => {
    for (; i < end; i++) {
      const c = cmd[i]!
      if (c === '}') return i
      if (c === '\\') i++
      else if (c === '$' && cmd[i + 1] === '{') { if (phAt(i)) unsure(); i = braces(i + 2, end) }
      else if (c === '`' || (c === '$' && /[('$]/.test(cmd[i + 1] ?? ''))) unsure()
      else if (c === "'" || c === '"') {
        const to = cmd.indexOf(c, i + 1)
        if (to < 0 || to >= end || /['"`\\{}$]/.test(cmd.slice(i + 1, to))) unsure()
        i = to
      }
    }
    return unsure()
  }
  // bash takes the text up to the next backtick first, whatever quotes stand in it
  const ticks = (i: number, end: number) => {
    const to = cmd.indexOf('`', i + 1)
    if (tick || to < 0 || to >= end || cmd.slice(i, to).includes('\\')) unsure()
    tick = true
    code(i + 1, to)
    tick = false
    return to
  }
  // a backslash at the end of a line: bash drops both and joins the lines
  const joins = (i: number, isFresh: boolean) => {
    // past a blank nothing joins, else a #, << or $( might
    if (!isFresh && !/[ \t\n]/.test(cmd[i + 2] ?? '\n')) unsure()
    return i + 1
  }
  const quoted = (i: number, end: number): number => {
    for (; i < end; i++) {
      const c = cmd[i]!
      if (c === '"') return i
      if (c === '\\') i = cmd[i + 1] === '\n' ? joins(i, /[ \t\n;&|(]/.test(cmd[i - 1]!)) : slash(i, 'dq')
      else if (c === '`') i = ticks(i, end)
      else if (c === '$') i = dollar(i, end, 'dq')
    }
    return unsure()
  }
  // a heredoc's body, from the line start at i, and the line that ends it: the index of the line end after that
  const body = (i: number, end: number, d: Doc): number => {
    d.from = i
    for (let from = i; from <= end;) {
      const nl = cmd.indexOf('\n', from), to = nl < 0 || nl > end ? end : nl
      const line = cmd.slice(from, to)
      if ((d.tabs ? line.replace(/^\t+/, '') : line) === d.end) {
        d.to = from
        if (d.quoted) plain(i, from, 'raw')
        else for (let j = i; j < from; j++) {
          const c = cmd[j]
          if (c === '\\') j = slash(j, 'doc')
          else if (c === '`') j = ticks(j, from)
          else if (c === '$') { if (cmd[j + 1] === '[') unsure(); j = dollar(j, from, 'doc') }
        }
        for (const s of out) if (s.at >= i) s.docs.push(d)
        return to
      }
      // bash joins such a line with the next, which then can't be the delimiter
      if (!d.quoted && /(?<!\\)(?:\\\\)*\\$/.test(line)) unsure()
      from = to + 1
    }
    return unsure()
  }
  // Commands, up to `close` or the end.
  const code = (start: number, end: number, close?: ')'): number => {
    // where the last escaped character stands: an escaped blank or `;` ends no word
    let lit = -1
    // whether a word would start at i; only bash's own blanks count, not a \r
    const fresh = (i: number) => i === start || (lit !== i - 1 && /[ \t\n;&|(]/.test(cmd[i - 1]!))
    let docs: Doc[] = []
    let i = start
    for (; i < end; i++) {
      const c = cmd[i]!
      if (c === '\\') {
        if (cmd[i + 1] === '\n') i = joins(i, fresh(i))
        else { lit = i + 1; i = slash(i, 'sh') }
      } else if (c === '`') i = ticks(i, end)
      else if (c === '"') i = quoted(i + 1, end)
      else if (c === "'" || (c === '$' && cmd[i + 1] === "'")) {
        const ansi = c === '$'
        const from = i + (ansi ? 2 : 1)
        let j = from
        while (j < end && cmd[j] !== "'") j += ansi && cmd[j] === '\\' ? 2 : 1
        if (j >= end) unsure()
        plain(from, j, ansi ? 'ansi' : 'sq')
        i = j
      } else if (c === '$') i = dollar(i, end, 'sh')
      else if (c === '(') i = code(i + 1, end, ')')
      else if (c === ')') { if (!close || docs.length) unsure(); return i }
      else if (c === 'c' && /^case\b/.test(cmd.slice(i, i + 5)) && !/\w/.test(cmd[i - 1] ?? '')) unsure()
      else if (c === '#' && cmd[i - 1] === ')') unsure() // a comment after ( ), part of the word after $( )
      else if (c === '#' && fresh(i)) {
        const nl = cmd.indexOf('\n', i), to = nl < 0 || nl > end ? end : nl
        plain(i, to, 'rem')
        i = to - 1
      } else if (cmd.startsWith('<<<', i)) i += 2
      else if (cmd.startsWith('<<', i)) {
        const m = /^(<<(-?)[ \t]*)(?:'([^'\n]+)'|"([^"\\\n]+)"|(\\?)([\w.-]+))(?=[ \t\n;&|)<>]|$)/.exec(cmd.slice(i, end)) ?? unsure()
        docs.push({ word: [i + m[1]!.length, i + m[0].length], from: 0, to: 0, end: (m[3] ?? m[4] ?? m[6])!, tabs: !!m[2], quoted: !m[6] || !!m[5] })
        i += m[0].length - 1
      } else if (c === '\n' && docs.length) {
        // that line end is read again, as a plain one
        i = docs.reduce((at, d) => body(at + 1, end, d), i) - 1
        docs = []
      }
    }
    if (close || docs.length) unsure()
    return i
  }
  try { code(0, cmd.length) } catch (e) { if (e === CANNOT) return undefined; throw e }
  return out.sort((a, b) => a.at - b.at)
}

// what bash reads as more than itself in double quotes or a heredoc it expands
const LIVE = /[$`"\\]/
// a value bash reads as itself wherever it stands
const INERT = /^[\w./:@%+-][\w./:@%+=-]*$/
// whether a value typed into a heredoc could end it, or lose a tab to its `<<-`
const ends = (v: string, d: Doc) => v.split('\n').some(l => l.replace(/^\t+/, '') === d.end) || (d.tabs && v.includes('\t'))
// the variable whose name bash would read on into a word typed right after it, as `$x` in `a$x`
const nameBefore = (s: string) => /(?<![\\$])(?:\\\\)*(?:\$\$)*\$([A-Za-z_]\w*)$/.exec(s)?.[1]
const word = (v: string) => !v.includes("'") ? `'${v}'` : !LIVE.test(v) ? `"${v}"` : `'${v.replaceAll("'", "'\\''")}'`

// A command with each escaped placeholder as the text it stands for, quoted so bash prints it, and each live one as `live`
// has it: undefined where that can't be written there.
type Edit = { from: number; to: number; text: string }
const splice = (cmd: string, edits: Edit[]) => {
  let out = '', at = 0
  for (const e of edits.sort((a, b) => a.from - b.from)) { out += cmd.slice(at, e.from) + e.text; at = e.to }
  return out + cmd.slice(at)
}
type Live = (s: Spot, p: string, before: string) => { text: string; from?: number; to?: number } | undefined
const render = (cmd: string, all: Spot[], live: Live): string | undefined => {
  const edits: Edit[] = []
  for (const s of all) {
    if (s.how === 'rem') continue
    const p = cmd.slice(s.at, s.to), text = p.replace(ESC, OPEN)
    let from = s.at, to = s.to, put: string
    if (s.esc) put = s.slash || s.how === 'sq' || s.how === 'ansi' || s.how === 'raw' ? text : s.how === 'sh' ? `'${text}'` : `\\${text}`
    else {
      // behind a backslash it would come out as text, where its value is meant; $'…' prints that backslash too
      if (s.slash) from--
      const got = live(s, p, cmd.slice(0, from))
      if (!got) return undefined
      put = (s.slash && s.how === 'ansi' ? '\\\\' : '') + got.text; from = got.from ?? from; to = got.to ?? to
    }
    if (s.lone) { from--; put = `\\$${put}` }
    if (s.tick && put !== p && /[\\`]/.test(put)) return undefined
    edits.push({ from, to, text: put })
  }
  return splice(cmd, edits)
}

// A command whose values bash takes from its environment, `name` giving the variable of each: undefined where that can't
// be. It is the command as written where bash expands every placeholder in it by itself.
export const withVars = (cmd: string, held: (p: string) => string | undefined, name: (p: string) => string | undefined): string | undefined => {
  let all = spots(cmd)
  // A heredoc with a quoted delimiter that holds a live one: the delimiter without its quotes, all else in it escaped, so
  // bash expands that one alone.
  const raw = all?.filter(s => s.how === 'raw' && !s.esc) ?? []
  if (raw.some(s => s.tick || !/^[\w.-]+$/.test(s.docs[0]!.end))) return undefined
  const docs = [...new Set(raw.map(s => s.docs[0]!))]
  if (docs.length) {
    cmd = splice(cmd, docs.flatMap(d => [{ from: d.word[0], to: d.word[1], text: d.end },
      { from: d.from, to: d.to, text: cmd.slice(d.from, d.to).split(PH_SPLIT).map((t, i) => i % 2 ? t : t.replace(/[$`\\]/g, '\\$&')).join('') }]))
    all = spots(cmd)
  }
  return all && render(cmd, all, (s, p) => {
    const v = held(p), n = name(p)
    if (v === undefined || n === undefined) return undefined
    const ref = `\${${n}:?${labelOf(p)}}`
    // bare, bash splits a value at its blanks and matches it against file names
    if (s.how === 'sh') return { text: /[\s*?[\]\\]|[@+!]\(/.test(v) ? `"${ref}"` : ref }
    if (s.how === 'ansi') return { text: `'"${ref}"$'` }
    if (s.how !== 'sq') return { text: ref }
    // out of the single quotes, and none left empty
    const opens = cmd[s.at - 1] === "'", closes = cmd[s.to] === "'"
    return { text: `${opens ? '' : "'"}"${ref}"${closes ? '' : "'"}`, from: s.at - (opens ? 1 : 0), to: s.to + (closes ? 1 : 0) }
  })
}
// A command with its values typed in, each quoted for where it stands, so bash reads it as itself: undefined where that
// can't be told or written.
export const filledIn = (cmd: string, held: (p: string) => string | undefined): string | undefined => {
  const all = spots(cmd)
  return all && render(cmd, all, (s, p, before) => {
    const v = held(p)
    if (v === undefined || s.docs.some(d => ends(v, d))) return undefined
    if (s.how === 'raw') return { text: v }
    if (s.how === 'sq') return { text: v.replaceAll("'", "'\\''") }
    if (s.how === 'ansi') return { text: v.replace(/[\\']/g, '\\$&') }
    const name = nameBefore(before)
    if (s.how === 'doc') {
      const text = v.replace(/[$`\\]/g, '\\$&')
      return name ? { text: `{${name}}${text}`, from: before.length - name.length } : { text }
    }
    if (s.how === 'sh') return { text: INERT.test(v) && !name && !/~$|\{\S*$/.test(before) ? v : word(v) }
    if (!LIVE.test(v) && !name) return { text: v }
    return { text: v.includes("'") ? `${name ? '""' : ''}${v.replace(/[$`"\\]/g, '\\$&')}` : `"'${v}'"` }
  })
}
// A command redact can't read, its values typed in as they are: only where each reads as itself in any place.
export const typedIn = (cmd: string, held: (p: string) => string | undefined): string | undefined => {
  if (spots(cmd) || cmd.includes(ESC)) return undefined
  let isInert = true
  const out = cmd.replace(PLAIN_PH, (p, _n, _label, at: number) => {
    const v = held(p) ?? ''
    isInert &&= INERT.test(v) && !/[$~\\]$|\$\w+$|\{\S*$/.test(cmd.slice(0, at))
    return v
  })
  return isInert ? out : undefined
}
// Whether bash expands every placeholder in a command by itself.
export const expands = (cmd: string) => !cmd.includes(ESC) && withVars(cmd, () => 'x', p => `REDACT_${numberOf(p)}`) === cmd
// A command with its escaped placeholders as text, for one with no live placeholder. Undefined where it can't tell.
export const asText = (cmd: string): string | undefined => {
  const all = spots(cmd)
  return all && render(cmd, all, () => undefined)
}

// The variables set for shell commands now running, by the part after REDACT_, and the queue their changes go through.
export type Vars = { out: Map<string, { value: string; uses: number; set: Promise<{ deny?: string }> }>; queue: Promise<unknown> }

// Sets and unsets in the order asked: a call ending as another starts never unsets its variable.
function putVar($: EngineInterface, vars: Vars, name: string, v: string | undefined) {
  const run = vars.queue.then(() => name.startsWith('S') ? setSpare($, Number(name.slice(1)), v) : setVar($, Number(name), v))
  vars.queue = run.catch(() => {})
  return run
}
// Every process started meanwhile inherits them, so giveBack unsets each after the last call using it; a background
// command has its copy by then. False when one could not be set. The name is taken before anything waits, so no other call
// can choose it in between.
async function take($: EngineInterface, vars: Vars, name: string, value: string, lent: string[]) {
  const now = vars.out.get(name)
  if (now) now.uses++
  else vars.out.set(name, { value, uses: 1, set: putVar($, vars, name, value) })
  lent.push(name)
  return !await vars.out.get(name)!.set.then(r => r.deny, () => 'failed')
}
// A placeholder the model shortened to a plain variable, `$REDACT_n` or `${REDACT_n}`.
const SHORT = /\$(?:REDACT_(\d+)(?!\w)|\{REDACT_(\d+)(?!\w|:\?[A-Z]))/g

// Gives a command its values, and says which command to run. Its values go in the environment where they can, so nothing
// that reads the command, a permission request or a saved rule, sees one, and where it was written so that bash expands
// each placeholder it runs as the model wrote it: auto mode's server reviewed that text. `Bash(curl:*)` does not match a
// command that holds a variable, though, so where the permission rules allow the command only with its values typed in, it
// runs like that. `check` asks those rules. `isHeld`: a rule asks about the command as it will run, which the one with
// variables may hide.
type Check = (command: string) => Promise<{ decision?: string; rule?: string } | undefined>
type Lent = { lent: string[] } & ({ command: string; isHeld?: boolean; deny?: undefined } | { deny: string })
export async function lend($: EngineInterface, vars: Vars, ph: Record<string, string>, cmd: string, check: Check): Promise<Lent> {
  const lent: string[] = [], held = (p: string): string | undefined => ph[p]
  const live = [...new Set(cmd.match(PLAIN_PH) ?? [])]
  for (const n of new Set([...cmd.matchAll(SHORT)].map(m => m[1] ?? m[2]!))) {
    const value = held(Object.keys(ph).find(p => baseOf(p) === p && numberOf(p) === Number(n)) ?? ''), now = vars.out.get(n)
    if (value !== undefined && Number(n) <= VARS && (!now || now.value === value)) await take($, vars, n, value, lent)
  }
  if (!live.length) {
    const command = cmd.includes(ESC) ? asText(cmd) : cmd
    return command === undefined ? { lent, deny: UNSURE_TEXT } : { lent, command }
  }
  // A plain number has a variable of its own. Another spelling, a number past the last one, or one in use for another
  // value (a /clear while a call of the session before still runs) takes a spare one.
  const names = new Map<string, string>()
  const spare = (value: string) => {
    for (let i = 1; i <= SPARES; i++) {
      const now = vars.out.get(`S${i}`)
      if (now ? now.value === value : ![...names.values()].includes(`S${i}`)) return `S${i}`
    }
    return undefined
  }
  const choose = () => {
    names.clear()
    for (const p of live) {
      const value = held(p)!, n = String(numberOf(p)), now = vars.out.get(n)
      const name = baseOf(p) === p && numberOf(p) <= VARS && (!now || now.value === value) ? n : spare(value)
      if (name) names.set(p, name)
    }
    return withVars(cmd, held, p => names.has(p) ? `REDACT_${names.get(p)}` : undefined)
  }
  const typed = filledIn(cmd, held) ?? typedIn(cmd, held)
  const rule = typed === undefined ? undefined : await check(typed)
  // refused with its values in it: the engine says so, by its own rule
  if (rule?.decision === 'deny') return { lent, command: typed! }
  const canType = rule?.decision === 'allow'
  const asked = canType ? choose() : undefined
  const canLend = !canType || (asked !== undefined && (await check(asked))?.decision === 'allow')
  // chosen again after the last wait: another call may have taken a spare one meanwhile
  const inVars = canLend ? choose() : undefined
  if (inVars !== undefined) {
    const isSet = (await Promise.all([...names].map(([p, name]) => take($, vars, name, held(p)!, lent)))).every(Boolean)
    if (isSet) return { lent, command: inVars, isHeld: rule?.decision === 'ask' && rule.rule !== undefined }
    // where nothing may set a variable, the value stands in the command, and in the question about it
    return typed !== undefined ? { lent, command: typed } : { lent, deny: 'redact could not set the variables this command takes its values from.' }
  }
  return canType ? { lent, command: typed! } : { lent, deny: UNSURE }
}
const WHERE = 'without backticks around a backslash, `case`, a word split over two lines by a backslash or a placeholder within another ${ } in the command'
const UNSURE = `redact can't tell how the shell reads the placeholder in this command, so the real value could run as code or show in a permission request. Put the placeholder in double quotes, ${WHERE}.`
const UNSURE_TEXT = `redact can't tell how the shell reads the escaped placeholder in this command, so it could print a real value instead of the text. Put the escaped placeholder in single quotes or a heredoc with a quoted delimiter, ${WHERE}, or write the text to a file with the Write tool.`

// The names whose variable could not be unset are returned, for the person to be told.
export async function giveBack($: EngineInterface, vars: Vars, lent: readonly string[]): Promise<string[]> {
  const stuck: string[] = []
  for (const name of lent) {
    const v = vars.out.get(name)
    if (!v || --v.uses) continue
    vars.out.delete(name)
    const not = await putVar($, vars, name, undefined).then(r => r.deny, () => 'failed')
    if (not) stuck.push(name)
  }
  return stuck
}
