import type { EngineInterface } from 'claude-code'
import { ESC, PH_OR_ESC, PH_START, PLAIN_PH, baseOf, numberOf } from './placeholder'
import { VARS, setVar } from './vars'

// Runs a Bash command with its values in the environment, so the command itself stays as the model wrote it.

// the variables set for Bash calls now running, by number, and the queue their changes go through
export type Vars = { out: Map<number, { value: string; uses: number; set: Promise<{ deny?: string }> }>; queue: Promise<unknown> }

// How bash reads the placeholders of a command, live and escaped ones: `sh` and `dq` expand there
// (bare, or in double quotes or an unquoted heredoc), `no` does not (single quotes, a quoted
// heredoc, a comment, behind a backslash). Undefined where it can't tell: this is no bash parser,
// and backticks, `case`, a quote left open, a word split over two lines by a backslash, and a
// substitution or a line ending in a backslash in a heredoc are past it. So is ODD with `isText`,
// for what is to stay text: there bash expands within single quotes, takes a # into a word, or
// reads on past an error.
type Spot = { at: number; esc: boolean; how: 'sh' | 'dq' | 'no' }
// the last opening bracket of arithmetic, `[[`, an array (`x[0]=1`, `x=(1)`) or an extended glob (`+(a|b)`)
const ODD = /(?<=\((?:\\\n)*|[=?*+@!])\(|(?<=[\w$[])\[/y
const spots = (cmd: string, isText = false): Spot[] | undefined => {
  const out: Spot[] = []
  const add = (from: number, to: number, how: Spot['how']) => {
    for (const m of cmd.slice(from, to).matchAll(PH_OR_ESC)) out.push({ at: from + m.index, esc: !!m[1], how })
  }
  // the length of the placeholder at i, 0 when none is there
  const phAt = (i: number) => cmd[i] === '$' ? PH_START.exec(cmd.slice(i))?.[0].length ?? 0 : 0
  // `sh`: a command, at the top or in $( ); `dq`: inside double quotes, where ' is a plain character
  const stack: ('sh' | 'dq')[] = ['sh']
  // where the last escaped character stands: an escaped blank or `;` ends no word
  let lit = -1
  // whether a word would start at i; only bash's own blanks count, not a \r
  const fresh = (i: number) => i === 0 || (lit !== i - 1 && /[ \t\n;&|(]/.test(cmd[i - 1]!))
  let docs: { end: string; tabs: boolean; quoted: boolean }[] = []
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!, at = stack.at(-1)!
    if (c === '\\' && cmd[i + 1] === '\n') {
      // bash drops both and joins the lines: past a blank nothing joins, else a #, << or $( might
      if (!fresh(i) && !/[ \t\n]/.test(cmd[i + 2] ?? '\n')) return undefined
      i++
      continue
    }
    if (c === '\\') { lit = i + 1; add(i + 1, i + 1 + phAt(i + 1), 'no'); i++; continue }
    if (c === '`') return undefined
    if (c === '"') { if (at === 'dq') stack.pop(); else stack.push('dq'); continue }
    if (c === '$') {
      const n = phAt(i)
      if (n) { add(i, i + n, at); i += n - 1; continue }
      if (cmd[i + 1] === '$') { i++; continue }
      if (cmd[i + 1] === '(') { stack.push('sh'); i++; continue }
      if (cmd[i + 1] === '{') {
        // a quote or an expansion within the braces follows rules of its own
        const m = /^\$\{[^'"`\\{}]*\}/.exec(cmd.slice(i))
        if (!m) return undefined
        i += m[0].length - 1
        continue
      }
    }
    if (at === 'dq') continue
    ODD.lastIndex = i
    if (isText && ODD.test(cmd)) return undefined
    if (c === '(') stack.push('sh')
    else if (c === ')') { if (stack.length === 1) return undefined; stack.pop() }
    else if (c === 'c' && /^case\b/.test(cmd.slice(i, i + 5)) && !/\w/.test(cmd[i - 1] ?? '')) return undefined
    else if (c === '#' && cmd[i - 1] === ')') return undefined // a comment after ( ), part of the word after $( )
    else if (c === '#' && fresh(i)) {
      const nl = cmd.indexOf('\n', i), to = nl < 0 ? cmd.length : nl
      add(i, to, 'no')
      i = to - 1
    } else if (c === "'" || (c === '$' && cmd[i + 1] === "'")) {
      const ansi = c === '$'
      let j = i + (ansi ? 2 : 1)
      while (j < cmd.length && cmd[j] !== "'") j += ansi && cmd[j] === '\\' ? 2 : 1
      if (j >= cmd.length) return undefined
      add(i, j, 'no')
      i = j
    } else if (cmd.startsWith('<<<', i)) i += 2
    else if (cmd.startsWith('<<', i)) {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\\\n]+)"|(\\?)([\w.-]+))(?=[ \t\n;&|)<>]|$)/.exec(cmd.slice(i))
      if (!m) return undefined
      docs.push({ end: (m[2] ?? m[3] ?? m[5])!, tabs: !!m[1], quoted: !m[5] || !!m[4] })
      i += m[0].length - 1
    } else if (c === '\n' && docs.length) {
      for (const d of docs) {
        const start = i + 1
        let from = start, end = start, ended = false
        while (from <= cmd.length && !ended) {
          const nl = cmd.indexOf('\n', from), to = nl < 0 ? cmd.length : nl
          const line = cmd.slice(from, to)
          if ((d.tabs ? line.replace(/^\t+/, '') : line) === d.end) { ended = true; end = from }
          // bash joins such a line with the next, which then can't be the delimiter
          else if (!d.quoted && /(?<!\\)(?:\\\\)*\\$/.test(line)) return undefined
          i = to - 1
          from = to + 1
        }
        if (!ended) return undefined
        if (d.quoted) add(start, end, 'no')
        else for (let j = start; j < end; j++) {
          const n = phAt(cmd[j] === '\\' ? j + 1 : j)
          if (cmd[j] === '\\') { add(j + 1, j + 1 + n, 'no'); j += n || 1; continue }
          if (n) { add(j, j + n, 'dq'); j += n - 1; continue }
          // a substitution has quoting of its own
          if (cmd[j] === '`' || /^\$(?:\(|\[|\{(?!\w+\}))/.test(cmd.slice(j, end))) return undefined
        }
        i++ // onto the line end after the delimiter, where the next heredoc's body starts
      }
      docs = []
      i-- // that line end is read again, as a plain one
    }
  }
  return stack.length === 1 && !docs.length ? out : undefined
}
// Whether bash expands every placeholder in a command by itself; a no only means the value is
// filled in.
export const expands = (cmd: string) => !!spots(cmd)?.every(s => s.esc || s.how !== 'no')
// A command with its escaped placeholders quoted where bash would expand the literal text restore
// makes of them: that would fail, or print a value another call has lent. Undefined where it
// can't tell.
export const quoteEscaped = (cmd: string): string | undefined => {
  if (!cmd.match(PH_OR_ESC)?.some(p => p.startsWith(ESC))) return cmd
  const all = spots(cmd, true)
  if (!all) return undefined
  let out = '', from = 0
  for (const s of all) {
    if (!s.esc || s.how === 'no') continue
    const end = cmd.indexOf('}', s.at) + 1
    out += cmd.slice(from, s.at) + (s.how === 'dq' ? '\\' + cmd.slice(s.at, end) : `'${cmd.slice(s.at, end)}'`)
    from = end
  }
  return out + cmd.slice(from)
}

// Sets and unsets in the order asked: a call ending as another starts never unsets its variable.
function putVar($: EngineInterface, vars: Vars, n: number, v: string | undefined) {
  const run = vars.queue.then(() => setVar($, n, v))
  vars.queue = run.catch(() => {})
  return run
}
// A placeholder the model shortened to a plain variable, `$REDACT_n` or `${REDACT_n}`, its letters kept.
const SHORT = /\$(?:REDACT_(\d+[a-z]*)(?!\w)|\{[#!]?REDACT_(\d+[a-z]*)(?!\w|:\?[A-Z][A-Z0-9_]*\}))/g
// Puts a Bash command's values in the environment it starts with, so it runs as the model wrote
// it: auto mode's server reviewed that text, and refuses a call a hook changed since. `asIs` false
// where the placeholders are to be filled in instead: one bash would not expand, a variant
// (only plain numbers have a variable), or a filled-in
// command the permission rules settle by themselves (`Bash(curl:*)` does not match a command that
// holds a variable). A shortened one is set either way, as filling in leaves it; `unset` names
// those whose variable would be empty or hold another value, so the command must not run: all of
// them for Monitor, as only Bash gets variables. Every process started meanwhile inherits them, so
// giveBack unsets each after the last call using it; a background command has its copy by then.
export async function lend($: EngineInterface, vars: Vars, vault: { n: number; ph: Record<string, string> }, cmd: string, filled: { [key: string]: unknown }): Promise<{ lent: number[]; asIs: boolean; unset: string[] }> {
  const isBash = filled.tool === 'Bash'
  const full = [...new Set(cmd.match(PLAIN_PH) ?? [])]
  const held = new Map(Object.entries(vault.ph).filter(([p]) => baseOf(p) === p).map(([p, v]) => [`${numberOf(p)}`, v]))
  const short = [...cmd.matchAll(SHORT)].map(m => m[1] ?? m[2]!)
  let asIs = false
  if (isBash && full.length && !cmd.includes(ESC) && full.every(p => baseOf(p) === p && numberOf(p) <= VARS) && expands(cmd)) {
    const { tool: _tool, tool_use_id: _id, agentId: _agent, ...input } = filled
    asIs = (await $.tool.check({ tool: 'Bash', input } as any).catch(() => undefined))?.decision === 'ask'
  }
  const lent: number[] = [], off: string[] = []
  for (const name of new Set([...short, ...(asIs ? full.map(p => `${numberOf(p)}`) : [])])) {
    const n = parseInt(name, 10), value = held.get(name), now = vars.out.get(n)
    if (n > vault.n && !now) continue // a name of the command's own: no value had this number
    // no value to give (another spelling, one forgotten or left behind by a fork), or another under
    // the number: a /clear while a call of the session before still runs
    if (!isBash || value === undefined || (now && now.value !== value)) { off.push(name); continue }
    if (now) now.uses++
    else vars.out.set(n, { value, uses: 1, set: putVar($, vars, n, value) })
    lent.push(n)
    if (await vars.out.get(n)!.set.then(r => r.deny, () => 'failed')) off.push(name)
  }
  return { lent, asIs: asIs && !off.length, unset: off.filter(name => short.includes(name)) }
}
// The numbers whose variable could not be unset are returned, for the person to be told.
export async function giveBack($: EngineInterface, vars: Vars, lent: readonly number[]): Promise<number[]> {
  const stuck: number[] = []
  for (const n of lent) {
    const v = vars.out.get(n)
    if (!v || --v.uses) continue
    vars.out.delete(n)
    const not = await putVar($, vars, n, undefined).then(r => r.deny, () => 'failed')
    // one that was refused its value holds none to read
    if (not && !await v.set.then(r => r.deny, () => 'failed')) stuck.push(n)
  }
  return stuck
}
