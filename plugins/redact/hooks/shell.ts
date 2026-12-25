import type { EngineInterface } from 'claude-code'
import { ESC, OPEN, PLAIN_PH, numberOf } from './placeholder'

// Runs a Bash command with its values in the environment, so the command itself stays as the model wrote it.

// the variables set for Bash calls now running, by number, and the queue their changes go through
export type Vars = { out: Map<number, { value: string; uses: number; set: Promise<{ deny?: string }> }>; queue: Promise<unknown> }

// Whether bash expands every placeholder in a command by itself: none in single quotes, behind a
// backslash or in a heredoc with a quoted delimiter. No bash parser: what it can't follow
// (backticks, `case`, a quote left open) is a no, and a no only means the value is filled in.
export const expands = (cmd: string) => {
  if (!/['\\`]|<<|\bcase\b/.test(cmd)) return true
  if (/`|\bcase\b/.test(cmd)) return false
  const has = (t: string) => t.includes(OPEN)
  // `sh`: a command, at the top or in $( ); `dq`: inside double quotes, where ' is a plain character
  const stack: ('sh' | 'dq')[] = ['sh']
  let docs: { end: string; tabs: boolean; quoted: boolean }[] = []
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i], at = stack.at(-1)
    if (c === '\\') { if (cmd.startsWith(OPEN, i + 1)) return false; i++; continue }
    if (c === '"') { if (at === 'dq') stack.pop(); else stack.push('dq'); continue }
    if (c === '$' && cmd[i + 1] === '(') { stack.push('sh'); i++; continue }
    if (at === 'dq') continue
    if (c === '(') stack.push('sh')
    else if (c === ')') { if (stack.length > 1) stack.pop() }
    else if (c === '#' && (i === 0 || /[\s;&|()]/.test(cmd[i - 1]!))) { while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++ }
    else if (c === "'") {
      const ansi = cmd[i - 1] === '$'
      let j = i + 1
      while (j < cmd.length && cmd[j] !== "'") j += ansi && cmd[j] === '\\' ? 2 : 1
      if (j >= cmd.length || has(cmd.slice(i, j))) return false
      i = j
    } else if (cmd.startsWith('<<<', i)) i += 2
    else if (cmd.startsWith('<<', i)) {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))(?=[\s;&|)<>]|$)/.exec(cmd.slice(i))
      if (!m) return false
      docs.push({ end: (m[2] ?? m[3] ?? m[5])!, tabs: !!m[1], quoted: !m[5] || !!m[4] })
      i += m[0].length - 1
    } else if (c === '\n' && docs.length) {
      for (const d of docs) {
        let body = '', from = i + 1, ended = false
        while (from <= cmd.length && !ended) {
          const nl = cmd.indexOf('\n', from), to = nl < 0 ? cmd.length : nl
          const line = cmd.slice(from, to)
          if ((d.tabs ? line.replace(/^\t+/, '') : line) === d.end) ended = true
          else body += line + '\n'
          i = to - 1
          from = to + 1
        }
        if (!ended || (d.quoted ? has(body) : body.includes('\\' + OPEN))) return false
        i++ // onto the line end after the delimiter, where the next heredoc's body starts
      }
      docs = []
      i-- // that line end is read again, as a plain one
    }
  }
  return stack.length === 1 && !docs.length
}

// The variables a Bash command's values can stand in: $.env.set takes a literal name only, so each
// is spelled out. A value numbered past the last is filled in instead.
export const VARS = 100
function setVar($: EngineInterface, n: number, v: string | undefined) {
  switch (n) {
    case 1: return $.env.set('REDACT_1', v); case 2: return $.env.set('REDACT_2', v);
    case 3: return $.env.set('REDACT_3', v); case 4: return $.env.set('REDACT_4', v);
    case 5: return $.env.set('REDACT_5', v); case 6: return $.env.set('REDACT_6', v);
    case 7: return $.env.set('REDACT_7', v); case 8: return $.env.set('REDACT_8', v);
    case 9: return $.env.set('REDACT_9', v); case 10: return $.env.set('REDACT_10', v);
    case 11: return $.env.set('REDACT_11', v); case 12: return $.env.set('REDACT_12', v);
    case 13: return $.env.set('REDACT_13', v); case 14: return $.env.set('REDACT_14', v);
    case 15: return $.env.set('REDACT_15', v); case 16: return $.env.set('REDACT_16', v);
    case 17: return $.env.set('REDACT_17', v); case 18: return $.env.set('REDACT_18', v);
    case 19: return $.env.set('REDACT_19', v); case 20: return $.env.set('REDACT_20', v);
    case 21: return $.env.set('REDACT_21', v); case 22: return $.env.set('REDACT_22', v);
    case 23: return $.env.set('REDACT_23', v); case 24: return $.env.set('REDACT_24', v);
    case 25: return $.env.set('REDACT_25', v); case 26: return $.env.set('REDACT_26', v);
    case 27: return $.env.set('REDACT_27', v); case 28: return $.env.set('REDACT_28', v);
    case 29: return $.env.set('REDACT_29', v); case 30: return $.env.set('REDACT_30', v);
    case 31: return $.env.set('REDACT_31', v); case 32: return $.env.set('REDACT_32', v);
    case 33: return $.env.set('REDACT_33', v); case 34: return $.env.set('REDACT_34', v);
    case 35: return $.env.set('REDACT_35', v); case 36: return $.env.set('REDACT_36', v);
    case 37: return $.env.set('REDACT_37', v); case 38: return $.env.set('REDACT_38', v);
    case 39: return $.env.set('REDACT_39', v); case 40: return $.env.set('REDACT_40', v);
    case 41: return $.env.set('REDACT_41', v); case 42: return $.env.set('REDACT_42', v);
    case 43: return $.env.set('REDACT_43', v); case 44: return $.env.set('REDACT_44', v);
    case 45: return $.env.set('REDACT_45', v); case 46: return $.env.set('REDACT_46', v);
    case 47: return $.env.set('REDACT_47', v); case 48: return $.env.set('REDACT_48', v);
    case 49: return $.env.set('REDACT_49', v); case 50: return $.env.set('REDACT_50', v);
    case 51: return $.env.set('REDACT_51', v); case 52: return $.env.set('REDACT_52', v);
    case 53: return $.env.set('REDACT_53', v); case 54: return $.env.set('REDACT_54', v);
    case 55: return $.env.set('REDACT_55', v); case 56: return $.env.set('REDACT_56', v);
    case 57: return $.env.set('REDACT_57', v); case 58: return $.env.set('REDACT_58', v);
    case 59: return $.env.set('REDACT_59', v); case 60: return $.env.set('REDACT_60', v);
    case 61: return $.env.set('REDACT_61', v); case 62: return $.env.set('REDACT_62', v);
    case 63: return $.env.set('REDACT_63', v); case 64: return $.env.set('REDACT_64', v);
    case 65: return $.env.set('REDACT_65', v); case 66: return $.env.set('REDACT_66', v);
    case 67: return $.env.set('REDACT_67', v); case 68: return $.env.set('REDACT_68', v);
    case 69: return $.env.set('REDACT_69', v); case 70: return $.env.set('REDACT_70', v);
    case 71: return $.env.set('REDACT_71', v); case 72: return $.env.set('REDACT_72', v);
    case 73: return $.env.set('REDACT_73', v); case 74: return $.env.set('REDACT_74', v);
    case 75: return $.env.set('REDACT_75', v); case 76: return $.env.set('REDACT_76', v);
    case 77: return $.env.set('REDACT_77', v); case 78: return $.env.set('REDACT_78', v);
    case 79: return $.env.set('REDACT_79', v); case 80: return $.env.set('REDACT_80', v);
    case 81: return $.env.set('REDACT_81', v); case 82: return $.env.set('REDACT_82', v);
    case 83: return $.env.set('REDACT_83', v); case 84: return $.env.set('REDACT_84', v);
    case 85: return $.env.set('REDACT_85', v); case 86: return $.env.set('REDACT_86', v);
    case 87: return $.env.set('REDACT_87', v); case 88: return $.env.set('REDACT_88', v);
    case 89: return $.env.set('REDACT_89', v); case 90: return $.env.set('REDACT_90', v);
    case 91: return $.env.set('REDACT_91', v); case 92: return $.env.set('REDACT_92', v);
    case 93: return $.env.set('REDACT_93', v); case 94: return $.env.set('REDACT_94', v);
    case 95: return $.env.set('REDACT_95', v); case 96: return $.env.set('REDACT_96', v);
    case 97: return $.env.set('REDACT_97', v); case 98: return $.env.set('REDACT_98', v);
    case 99: return $.env.set('REDACT_99', v); case 100: return $.env.set('REDACT_100', v);
  }
  return Promise.resolve({ deny: 'no such variable' })
}
// Sets and unsets in the order asked: a call ending as another starts never unsets its variable.
function putVar($: EngineInterface, vars: Vars, n: number, v: string | undefined) {
  const run = vars.queue.then(() => setVar($, n, v))
  vars.queue = run.catch(() => {})
  return run
}
// A placeholder the model shortened to a plain variable, `$REDACT_n` or `${REDACT_n}`.
const SHORT = /\$(?:REDACT_(\d+)(?!\w)|\{REDACT_(\d+)(?!\d|:\?[A-Z]))/g
// Puts a Bash command's values in the environment it starts with, so it runs as the model wrote
// it: auto mode's server reviewed that text, and refuses a call a hook changed since. `asIs` false
// where the placeholders are to be filled in instead: one bash would not expand, or a filled-in
// command the permission rules settle by themselves (`Bash(curl:*)` does not match a command that
// holds a variable). A shortened one is set either way, as filling in leaves it. Every process
// started meanwhile inherits them, so giveBack unsets each after the last call using it; a
// background command has its copy by then.
export async function lend($: EngineInterface, vars: Vars, ph: Record<string, string>, cmd: string, filled: { [key: string]: unknown }): Promise<{ lent: number[]; asIs: boolean }> {
  const full = [...new Set(cmd.match(PLAIN_PH) ?? [])]
  const held = new Map(Object.entries(ph).map(([p, v]) => [numberOf(p), v]))
  const short = [...cmd.matchAll(SHORT)].map(m => Number(m[1] ?? m[2])).filter(n => held.has(n))
  let asIs = false
  if (full.length && !cmd.includes(ESC) && full.every(p => numberOf(p) <= VARS) && expands(cmd)) {
    const { tool: _tool, tool_use_id: _id, agentId: _agent, ...input } = filled
    asIs = (await $.tool.check({ tool: 'Bash', input } as any).catch(() => undefined))?.decision === 'ask'
  }
  const lent: number[] = []
  for (const n of new Set([...short, ...(asIs ? full.map(numberOf) : [])])) {
    const value = held.get(n)!, now = vars.out.get(n)
    // another value under the number: a /clear while a call of the session before still runs
    if (now && now.value !== value) { asIs = false; continue }
    if (now) now.uses++
    else vars.out.set(n, { value, uses: 1, set: putVar($, vars, n, value) })
    lent.push(n)
    if (await vars.out.get(n)!.set.then(r => r.deny, () => 'failed')) asIs = false
  }
  return { lent, asIs }
}
// The numbers whose variable could not be unset are returned, for the person to be told.
export async function giveBack($: EngineInterface, vars: Vars, lent: readonly number[]): Promise<number[]> {
  const stuck: number[] = []
  for (const n of lent) {
    const v = vars.out.get(n)
    if (!v || --v.uses) continue
    vars.out.delete(n)
    const not = await putVar($, vars, n, undefined).then(r => r.deny, () => 'failed')
    if (not) stuck.push(n)
  }
  return stuck
}
