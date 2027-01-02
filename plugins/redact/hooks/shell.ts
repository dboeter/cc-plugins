import type { EngineInterface } from 'claude-code'
import { ESC, OPEN, PH_OR_ESC, PH_SPLIT, PH_START, PLAIN_PH, baseOf, labelOf, numberOf } from './placeholder'
import { SPARES, VARS, setSpare, setVar } from './vars'

// Gives a shell command its values: in its environment, so the command itself holds none, or typed in and quoted for where
// each stands, where the permission rules allow only that.

// Where bash reads a placeholder: `sh` bare in a command, `dq` in double quotes, `doc` in a heredoc it expands, `sq` in
// single quotes, `ansi` in $'…', `raw` in a heredoc with a quoted delimiter, `rem` in a comment. `slash`: a backslash
// right before it keeps bash from expanding it. `lone`: a `$` right before it, or before that backslash, which bash would
// pair with the placeholder's own. `tick`: inside backticks, where a backslash means something else. `nest`: within another
// expansion, `word` where a plain value reads as itself (`${x:-…}`), `part` where it may not (a pattern), and `sum` in
// arithmetic, an array's index too, and in a `$(…)` in one: bash works a text out there once it has it, so an `a[$(…)]` in a
// value runs, from a variable as well.
// `docs`: the heredocs around it, the innermost first; `sub`: one within `$(…)`; `joins`: one of whose lines bash joins those
// that end in a backslash, before it looks for the delimiter. It does in one within another, whatever its own quotes.
type How = 'sh' | 'dq' | 'doc' | 'sq' | 'ansi' | 'raw' | 'rem'
type Doc = { word: [from: number, to: number]; from: number; to: number; end: string; tabs: boolean; quoted: boolean; joins: boolean; sub: boolean }
type Spot = { at: number; to: number; esc: boolean; how: How; slash: boolean; lone: boolean; tick: boolean; nest: '' | 'word' | 'part' | 'sum'; docs: Doc[] }

// a line that ends in a backslash of its own, not in an escaped one: bash joins it with the next
const JOINED = /(?<!\\)(?:\\\\)*\\$/
// the words that open and close a `case`, each a whole word
const KEYWORD = /(?:case|in|esac)(?=[ \t\n;&|()<>]|$)/y
// `x:-` and its kin at the start of a ${ }: what follows is a word, not a pattern or an index
const WORD_OP = /\w+(?:\[[\w@*]+\])?:?[-=+?]/y
// `x[` and `x:` there: an index, or where a part of the text starts, and both are arithmetic
const SUM_OP = /[#!]?\w+(?:\[(?![\w@*]+\]:?[-=+?])|:(?![-=+?]))/y
// $'…' of plain characters and escapes
const ANSI = /\$'(?:[^'"`\\{}$]|\\[^'"`{}$\n])*'/y
// a bracket, on the next line where bash joins that
const OPENS = /(?:\\\n)*[({[]/y
// The last opening bracket of arithmetic, `[[`, an array (`x[0]=1`, `x=(1)`) or an extended glob (`+(a|b)`). There bash
// expands within single quotes, takes a # into a word, or reads on past an error, so no quotes around text hold.
const ODD = /(?<=\((?:\\\n)*|[=?*+@!])\(|(?<=[\w$[])\[/y

// Whether a line ends a heredoc: `end` where it is the delimiter. Within `$(…)`, bash 5.2 and later end it too where a line
// only starts with the delimiter and has a `)` further on, and run the rest of that line: `cut`.
const ending = (line: string, d: Doc): '' | 'end' | 'cut' => {
  const l = d.tabs ? line.replace(/^\t+/, '') : line
  return l === d.end ? 'end' : d.sub && l.startsWith(d.end) && l.includes(')', d.end.length) ? 'cut' : ''
}

// How bash reads the placeholders of a command, live and escaped ones, in order. Undefined where it can't tell: this is no
// bash parser, and a backslash within backticks, single quotes within ${ } around more than plain characters, a quote or
// heredoc left open, a placeholder in the old `$[ ]`, and operators within an array are past it. So is ODD in a command that
// holds an escaped one, whose text has to stay text.
const CANNOT = new Error('the command is past what redact reads')
const unsure = (): never => { throw CANNOT }
const spots = (cmd: string): Spot[] | undefined => {
  const out: Spot[] = [], isText = cmd.includes(ESC)
  // `odd`: how many more `((` may open no arithmetic, as each has redact look through the rest of the command
  let tick = false, nest: Spot['nest'] = '', sub = false, odd = 20
  // the heredoc whose body is being read
  let around: Doc | undefined
  const at = (re: RegExp, i: number) => { re.lastIndex = i; return re.test(cmd) }
  // where an `esac` stands, looked for once
  const esacs = [...cmd.matchAll(/\besac\b/g)].map(m => m.index)
  const lineEnd = (from: number, end: number) => { const nl = cmd.indexOf('\n', from); return nl < 0 || nl > end ? end : nl }
  // the length of the placeholder at i, 0 when none is there
  const phAt = (i: number) => cmd[i] === '$' ? PH_START.exec(cmd.slice(i))?.[0].length ?? 0 : 0
  const put = (i: number, how: How, more: Partial<Spot> = {}) => {
    const to = i + phAt(i), esc = cmd.startsWith(ESC, i)
    if (esc && nest) unsure()
    out.push({ at: i, to, esc, how, slash: false, lone: false, tick, nest, docs: [], ...more })
    return to - 1
  }
  // every placeholder of a stretch bash takes as it is
  const plain = (from: number, to: number, how: How) => {
    for (const m of cmd.slice(from, to).matchAll(PH_OR_ESC)) {
      const i = from + m.index
      put(i, how, { slash: how === 'ansi' && JOINED.test(cmd.slice(from, i)) })
    }
  }
  // Each of these reads from i and gives the index of the last character it took.
  const slash = (i: number, how: How) => phAt(i + 1) ? put(i + 1, how, { slash: true }) : i + 1
  const dollar = (i: number, end: number, how: How): number => {
    if (phAt(i)) return put(i, how)
    const c = cmd[i + 1]
    if (c === '$') {
      // in quotes and in another expansion bash looks for the end of a bracket behind it, quotes and all, and then takes that for text
      if ((how === 'dq' || nest) && !phAt(i + 1) && at(OPENS, i + 2)) unsure()
      return phAt(i + 1) ? put(i + 1, how, { lone: true }) : i + 1
    }
    if (c === '\\' && phAt(i + 2)) return put(i + 2, how, { slash: true, lone: true })
    // joined with the next line, it could open anything
    if (c === '\\' && cmd[i + 2] === '\n' && !/[ \t\n]/.test(cmd[i + 3] ?? '\n')) unsure()
    if (c === '(') return cmd[i + 2] === '(' ? math(i + 1, end) : code(i + 2, end, ')')
    // the old arithmetic: a number or a plain variable at most
    if (c === '[') {
      let j = i + 2
      for (let deep = 1; deep; j++) {
        if (j >= end || /['"`\\\n]/.test(cmd[j]!) || (cmd[j] === '$' && !/\w/.test(cmd[j + 1]!))) unsure()
        deep += cmd[j] === '[' ? 1 : cmd[j] === ']' ? -1 : 0
      }
      return j - 1
    }
    // commands in bash 5.3
    if (c === '{' && /[ \t\n|]/.test(cmd[i + 2] ?? '')) unsure()
    if (c === '{') return braces(i + 2, end, how)
    return i
  }
  // Another expansion, `${x:-"y"}`. What single quotes mean in it depends on what is around it, so they are passed over only
  // where it ends in the same place either way.
  const braces = (i: number, end: number, how: How): number => {
    const was = nest
    nest = was === 'sum' || at(SUM_OP, i) ? 'sum' : was !== 'part' && at(WORD_OP, i) ? 'word' : 'part'
    for (; i < end; i++) {
      const c = cmd[i]!
      if (c === '}') { nest = was; return i }
      if (c === '\\') i = slash(i, how)
      else if (c === '`') i = ticks(i, end)
      else if (c === '"') i = quoted(i + 1, end)
      else if (c === '$' && cmd[i + 1] === "'") { if (!at(ANSI, i)) unsure(); i = ANSI.lastIndex - 1 }
      else if (c === '$') i = dollar(i, end, how)
      else if (c === "'") {
        const to = cmd.indexOf("'", i + 1)
        if (to < 0 || to >= end || /["`\\{}$]/.test(cmd.slice(i + 1, to))) unsure()
        i = to
      }
    }
    return unsure()
  }
  // `((…))` from its first bracket on: arithmetic where the brackets pair up like that, with no comment or heredoc in it and
  // what stands in it read as in double quotes. Else it is commands in brackets, though bash may still take it for
  // arithmetic, as a value can have the brackets that end it, so no placeholder can be in those.
  const math = (i: number, end: number): number => {
    if (isText) unsure()
    let to = -1
    for (let j = i, deep = 0; j < end; j++) {
      const c = cmd[j]!
      if (c === '(') deep++
      else if (c === ')') { if (--deep === 1) { if (cmd[j + 1] === ')') to = j + 1; break } }
      else if (c === '$') { const n = phAt(j) || /^\$\{\w+\}/.exec(cmd.slice(j, j + 80))?.[0].length; if (n) j += n - 1; else if (/[({'"$]/.test(cmd[j + 1] ?? '')) break }
      else if (/['"\\`]/.test(c)) break
    }
    if (to < 0) {
      if (!odd--) unsure()
      const had = out.length, last = code(i + 1, end, ')')
      if (out.length > had) unsure()
      return last
    }
    const was = nest
    nest = 'sum'
    plain(i, to, 'dq')
    nest = was
    return to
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
  const quoted = (i: number, end: number): number => {
    // in quotes of its own a value is text, in a pattern too
    const was = nest
    if (nest === 'part') nest = 'word'
    for (; i < end; i++) {
      const c = cmd[i]!
      if (c === '"') { nest = was; return i }
      if (c === '\\') i = slash(i, 'dq')
      else if (c === '`') i = ticks(i, end)
      else if (c === '$') i = dollar(i, end, 'dq')
    }
    return unsure()
  }
  // a heredoc's body, from the line start at i, and the line that ends it: the index of the line end after that
  const body = (i: number, end: number, d: Doc): number => {
    d.from = i
    for (let from = i; from <= end;) {
      let to = lineEnd(from, end), part = cmd.slice(from, to), line = part
      while (d.joins && to < end && JOINED.test(part)) { const next = lineEnd(to + 1, end); part = cmd.slice(to + 1, next); line = line.slice(0, -1) + part; to = next }
      const how = ending(line, d)
      if (how === 'cut') unsure()
      if (how) {
        d.to = from
        const was = around
        around = d
        if (d.quoted) plain(i, from, 'raw')
        else for (let j = i; j < from; j++) {
          const c = cmd[j]
          if (c === '\\') j = slash(j, 'doc')
          else if (c === '`') j = ticks(j, from)
          else if (c === '$') j = dollar(j, from, 'doc')
        }
        around = was
        for (const s of out) if (s.at >= i) s.docs.push(d)
        return to
      }
      from = to + 1
    }
    return unsure()
  }
  // Commands, up to `close` or the end. `isList`: an array's words, among which an operator is an error bash reads on past.
  const code = (start: number, end: number, close?: ')', isList = false): number => {
    const was = nest, wasSub = sub, base = was === 'sum' ? was : ''
    nest = base
    sub = !!close && (sub || /[$<>]/.test(cmd[start - 2] ?? ''))
    // where the last escaped character stands: an escaped blank or `;` ends no word
    let lit = -1
    // whether a word would start at i; only bash's own blanks count, not a \r
    const fresh = (i: number) => i === start || (lit !== i - 1 && /[ \t\n;&|(]/.test(cmd[i - 1]!))
    // whether bash looks for a keyword at i: a command starts there
    const isFirst = (i: number) => /(?:^|[;&|(){\n]|(?:^|[\s;&|(){}])(?:then|do|else|elif|if|while|until|!|time))$/.test(cmd.slice(Math.max(start, i - 1000), i).replace(/(?:[ \t]|\\\n)+$/, ''))
    let docs: Doc[] = []
    // How many brackets are open in the index of an array, in `a[…]=x`, `a=([…]=x)` or a word like it. Bash reads all of it as one
    // and works it out as arithmetic, in which a `$(…)` runs whatever quotes are around it: no placeholder can be in those.
    let deep = 0, index = 0
    const isIndex = (i: number) => isList ? fresh(i) : /(?:^|[ \t\n;&|(){}])[A-Za-z_]\w*$/.test(cmd.slice(Math.max(start, i - 200), i))
    // the `case`s open here: what each waits for, its `in`, the `)` of a pattern or the `;;` or `esac` after a list, from `at` on
    const cases: { waits: 'in' | ')' | ';;'; at: number }[] = []
    let i = start
    for (; i < end; i++) {
      const c = cmd[i]!, open = cases.at(-1)
      if (isText && at(ODD, i)) unsure()
      if (c === '[' && (deep || isIndex(i))) { if (!deep++) index = out.length; nest = 'sum' }
      else if (c === ']' && deep) {
        if (--deep) continue
        nest = base
        if (out.slice(index).some(s => s.nest && (s.how !== 'sh' || s.slash))) unsure()
      } else if (deep && (c === '\n' || (c === '#' && fresh(i)))) unsure()
      else if (c === '\\' && cmd[i + 1] === '\n') {
        // bash drops both and joins the lines: past a blank that changes nothing, else both sides must be plain
        const isNew = fresh(i), after = cmd[i + 2] ?? '\n', word = /[a-z]*$/.exec(cmd.slice(Math.max(start, i - 4), i))![0] + /^[a-z]*/.exec(cmd.slice(i + 2, i + 6))![0]
        if (isNew ? cmd[i - 1] === '(' && after === '(' : !/[ \t\n]/.test(after) && (!/[\w./:@%+=,"'}-]/.test(cmd[i - 1]!) || !/[\w./:@%+=,"'$-]/.test(after) || /^(?:case|in|esac)$/.test(word))) unsure()
        i++
        if (!isNew) lit = i
      } else if (c === '\\') { lit = i + 1; i = slash(i, 'sh') }
      else if (c === '`') i = ticks(i, end)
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
      else if (isList && /[;&|<>(]/.test(c)) unsure()
      else if (c === '(') {
        // the bracket a pattern may open with
        if (open?.waits === ')' && !cmd.slice(open.at, i).trim()) continue
        i = cmd[i + 1] === '(' ? math(i, end) : code(i + 1, end, ')', cmd[i - 1] === '=')
      } else if (c === ')') {
        if (open?.waits === ')') { open.waits = ';;'; continue }
        if (!close || docs.length || open || deep) unsure()
        nest = was; sub = wasSub
        return i
      } else if (c === ';' && open?.waits === ';;' && /[;&]/.test(cmd[i + 1] ?? '')) {
        i += cmd.startsWith(';;&', i) ? 2 : 1
        open.waits = ')'; open.at = i + 1
      } else if (/[cei]/.test(c) && (i === start || (lit !== i - 1 && /[ \t\n;&|()]/.test(cmd[i - 1]!))) && at(KEYWORD, i)) {
        const word = cmd.slice(i, KEYWORD.lastIndex)
        if (word === 'case') {
          if (isFirst(i)) cases.push({ waits: 'in', at: i + 4 })
          else if (esacs.some(x => x > i && x < end)) unsure()
        } else if (word === 'in' && open?.waits === 'in' && cmd.slice(open.at, i).trim()) { open.waits = ')'; open.at = i + 2 }
        else if (word === 'esac' && open && open.waits !== 'in' && (open.waits === ')' || isFirst(i))) cases.pop()
        i += word.length - 1
      } else if (c === '#' && /[)|(]/.test(cmd[i - 1] ?? '')) unsure() // a comment after ( ), part of the word after $( ) or in a pattern
      else if (c === '#' && fresh(i)) {
        let to = lineEnd(i, end)
        // it goes on where a heredoc around it joins the lines
        while (around && to < end && JOINED.test(cmd.slice(i, to))) to = lineEnd(to + 1, end)
        plain(i, to, 'rem')
        i = to - 1
      } else if (cmd.startsWith('<<<', i)) i += 2
      else if (cmd.startsWith('<<', i)) {
        const m = /^(<<(-?)[ \t]*)(?:'([^'\n]+)'|"([^"\\\n]+)"|(\\?)([\w.-]+))(?=[ \t\n;&|)<>]|$)/.exec(cmd.slice(i, end)) ?? unsure()
        docs.push({ word: [i + m[1]!.length, i + m[0].length], from: 0, to: 0, end: (m[3] ?? m[4] ?? m[6])!, tabs: !!m[2] || !!around?.tabs, quoted: !m[6] || !!m[5], joins: !!around || (!!m[6] && !m[5]), sub })
        i += m[0].length - 1
      } else if (c === '\n' && docs.length) {
        // that line end is read again, as a plain one
        i = docs.reduce((from, d) => body(from + 1, end, d), i) - 1
        docs = []
      }
    }
    if (close || docs.length || cases.length || deep) unsure()
    nest = was; sub = wasSub
    return i
  }
  // one with thousands of brackets in each other is past the engine's stack
  try { code(0, cmd.length) } catch (e) { if (e === CANNOT || e instanceof RangeError) return undefined; throw e }
  return out.sort((a, b) => a.at - b.at)
}

// what bash reads as more than itself in double quotes or a heredoc it expands
const LIVE = /[$`"\\]/
// a value bash reads as itself wherever it stands
const INERT = /^[\w./:@%+-][\w./:@%+=-]*$/
// A value with a command or another expansion in it. Bash runs that wherever it works a text out as a number or as the name of a variable, or
// reads one as a prompt, whatever quotes are around it, and also once a variable has it. So no command that does such a thing
// gets such a value.
const RUNS = /\$[({]|`[^]*`/
const WORKS_OUT = new RegExp([
  // arithmetic, but of numbers alone, and an index that is no number
  /\(\((?![\d\s+*\/%<>=!&|^~?:(),-]{0,60}\)\))|\$\[(?![\d\s+*\/%<>=!&|^~?:(),-]{0,60}\])|\w\[(?!(?:-?\d+|[@*])\])|=\((?:[^]{0,2000}?\s)?\[(?!\s*\d+\s*\])[^\n]{0,300}?\]\+?=/,
  // a part of a text from a place on, the variable that another one names, and a prompt
  /\$\{(?:!(?!REDACT_\d+[a-z]*:\?[A-Z])|(?:\w+|[@*#?$-])(?:\[[^\]\n]{0,300}\])?:(?![-=+?]|[\d: -]+\}))|@P\}/,
  // numbers that `[[` compares, and what `-v` and `-p` name
  /\s-(?:eq|ne|[gl][te])\s|(?:\[|\b(?:test|printf))\s[^\n;]{0,300}?-v|\bwait\s[^\n;]{0,300}?-\w*p/,
  // builtins that take a name, and variables of bash's own that hold a number or are read as a text is
  /(?<![\w.\/:@-])(?:let|read|unset|declare|typeset|local|compgen)(?![\w.\/:=-])|\b(?:S?RANDOM|OPTIND|HISTCMD|PS4|BASH_ENV)\+?=/,
].map(r => r.source).join('|'))
const runsIn = (cmd: string, values: readonly (string | undefined)[]) => RUNS.test(values.join('')) && WORKS_OUT.test(joined(cmd))
// the variable whose name bash would read on into a word typed right after it, as `$x` in `a$x`
const nameBefore = (s: string) => /(?<![\\$])(?:\\[\\$]|\$(?:\$|(?=\\)))*\$([A-Za-z_]\w*)$/.exec(s)?.[1]
// a text with each line that ends in a backslash joined with the next
const joined = (s: string) => s.replace(/(?<!\\)((?:\\\\)*)\\\n/g, '$1')
// A value as it stands in double quotes, and as a word of its own. Not as `'it'\''s'`: bash 5.3 takes a backslash outside quotes for nothing in an
// array within `$(…)`, and the one in `$'it\'s'` too where that is in another. So a `$` that stands before a value has quotes too.
const inDouble = (v: string) => v.replace(/[$`"\\]/g, '\\$&'), word = (v: string) => v.includes("'") ? `"${inDouble(v)}"` : `'${v}'`
// a word that starts with a `~`, which a value could make a person's folder
const TILDE = /~[\w.+-]*$/
// Behind the `=~` of `[[` bash reads what has no quotes as a regex, and a password with a `$` or a `(` in it is one that does not match itself.
// A value is text there too, as everywhere.
const BEHIND_MATCH = /=~\s+(?:\\[^]|'[^']*'|"(?:[^"\\]|\\[^])*"|[^\s\\'"])*$/
const isRegex = (near: string, v: string) => /[^\w\/:@%=-]/.test(v) && BEHIND_MATCH.test(near)
// What bash tells by the letters of a word, before it puts in what a variable holds: a name that gets a value (`x=1`) or a body (`x()`), the
// name behind `for` and its kin, a keyword, a command that can have a name with its value or a list behind it (`export a=$b`), a pattern
// (`x@(a)`), and an operator in `[[`. A placeholder as written is none of these, so neither is its value.
const KEYWORDS = /^(?:if|then|elif|else|fi|time|for|in|until|while|do|done|case|esac|coproc|select|function|export|declare|typeset|local|readonly|alias|eval|let)$/
const isMore = (near: string, v: string, next: string) => {
  const own = /[^\s;&|()<>]*$/.exec(near)![0].replace(PLAIN_PH, ''), all = own + v + joined(next.slice(0, 500))
  return (/^\w*$/.test(own) && /^\w+(?:\[[^]*?\])?\+?=/.test(all)) || /^[^\s;&|()<>]+(?<!\$)(?:\(|[ \t]+\([ \t]*\))/.test(all) || KEYWORDS.test(/^[^\s;&|()<>]*/.exec(all)![0])
    || /(?:^|[\s;&|(){}`])(?:function|for|select|coproc|time)\s+[^\s;&|()<>]*$/.test(near) || (all[0] === '-' && near.lastIndexOf('[[') > near.lastIndexOf(']]'))
}
// digits right before a `<` or `>` are the number of a file, in `echo 12>x`; `next`: what stands behind the value
const isFileNumber = (v: string, next: string) => /^\d+[<>]/.test(v + joined(next.slice(0, 500)))

// A command with each escaped placeholder as the text it stands for, quoted so bash prints it, and each live one as `live`
// has it: undefined where that can't be written there.
type Edit = { from: number; to: number; text: string }
const splice = (cmd: string, edits: Edit[]) => {
  let out = '', at = 0
  for (const e of edits.sort((a, b) => a.from - b.from)) { out += cmd.slice(at, e.from) + e.text; at = e.to }
  return out + cmd.slice(at)
}
// Whether a heredoc reads otherwise with these in it. It ends sooner at a line that does it once the text beside a value, or
// another value, stands on it too: what follows would run as commands. And a backslash at the end of a line, one in a value or
// one that a value stands before, may join it with the next or no longer do so.
const isBroken = (cmd: string, edits: readonly Edit[], d: Doc) => {
  const own = edits.filter(e => e.from >= d.from && e.to <= d.to), body = splice(cmd.slice(0, d.to), own).slice(d.from)
  return (d.joins && own.some(e => { const next = /^\\*\n?/.exec(cmd.slice(e.to))![0]; return joined(e.text + next) !== e.text + joined(next) }))
    || (d.joins ? joined(body) : body).split('\n').some(l => ending(l, d))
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
    if (s.lone && !(s.esc && s.slash)) { from--; put = (s.how === 'sh' ? "'$'" : '\\$') + put }
    if (s.tick && put !== p && /[\\`]/.test(put)) return undefined
    edits.push({ from, to, text: put })
  }
  return [...new Set(all.flatMap(s => s.docs))].some(d => isBroken(cmd, edits, d)) ? undefined : splice(cmd, edits)
}

// the values of a command's placeholders
const valuesOf = (cmd: string, held: (p: string) => string | undefined) => (cmd.match(PLAIN_PH) ?? []).map(held)

// A command whose values bash takes from its environment, `name` giving the variable of each: undefined where that can't
// be. It is the command as written where bash expands every placeholder in it by itself.
export const withVars = (cmd: string, held: (p: string) => string | undefined, name: (p: string) => string | undefined): string | undefined => {
  if (runsIn(cmd, valuesOf(cmd, held))) return undefined
  let all = spots(cmd)
  // A heredoc with a quoted delimiter that holds a live one: the delimiter without its quotes, all else in it escaped, so
  // bash expands that one alone.
  const raw = all?.filter(s => s.how === 'raw' && !s.esc) ?? []
  if (raw.some(s => s.tick || !/^[\w.-]+$/.test(s.docs[0]!.end))) return undefined
  const docs = [...new Set(raw.map(s => s.docs[0]!))]
  if (docs.length) {
    cmd = splice(cmd, docs.flatMap(d => [{ from: d.word[0], to: d.word[1], text: d.end },
      { from: d.from, to: d.to, text: (d.joins ? joined(cmd.slice(d.from, d.to)) : cmd.slice(d.from, d.to)).split(PH_SPLIT).map((t, i) => i % 2 ? t : t.replace(/[$`\\]/g, '\\$&')).join('') }]))
    all = spots(cmd)
  }
  return all && render(cmd, all, (s, p, before) => {
    const v = held(p), n = name(p)
    if (v === undefined || n === undefined || (s.nest === 'sum' && !INERT.test(v))) return undefined
    const ref = `\${${n}:?${labelOf(p)}}`
    // Bare, bash splits a value at its blanks and matches it against file names. In `${x/a/b}` and its kin it is a pattern, one that starts
    // with a `%` or a `#` for an end of the text alone, or is put in with what was found in place of each `&`.
    if (s.nest === 'part' ? !INERT.test(v) || v[0] === '%' : s.how === 'sh' && (/[\s*?[\]\\]|[@+!]\(/.test(v) || isRegex(joined(before.slice(-500)), v))) return { text: `"${ref}"` }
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
  const all = runsIn(cmd, valuesOf(cmd, held)) ? undefined : spots(cmd)
  return all && render(cmd, all, (s, p, before) => {
    const v = held(p)
    // a tab at a line's start would be lost to `<<-`
    if (v === undefined || (s.nest === 'sum' && !INERT.test(v)) || s.docs.some(d => d.tabs && v.includes('\t'))) return undefined
    if (s.how === 'raw') return { text: v }
    if (s.how === 'sq') return { text: v.replaceAll("'", `'"'"'`) }
    // an escape before it could go on into the value, as `\x4` does, or have bash leave out all that follows, as `\0` does: the value
    // gets quotes of its own there
    if (s.how === 'ansi') return { text: v.includes("'") ? `'${word(v)}$'` : (before.slice(before.lastIndexOf("$'")).includes('\\') ? "'$'" : '') + v.replaceAll('\\', '\\\\') }
    const near = joined(before.slice(-500)), name = nameBefore(near)
    if (name !== nameBefore(before.slice(-500))) return undefined
    const isInert = INERT.test(v) && !name && !TILDE.test(near) && !isRegex(near, v)
    if (s.nest) return s.nest !== 'part' && isInert ? { text: v } : undefined
    if (s.how === 'doc') {
      const text = v.replace(/[$`\\]/g, '\\$&')
      return name ? { text: `{${name}}${text}`, from: before.length - name.length } : { text }
    }
    if (s.how === 'sh') return { text: isInert && !/\{\S*$/.test(near) && !isFileNumber(v, cmd.slice(s.to)) && !isMore(near, v, cmd.slice(s.to)) ? v : word(v) }
    if (!LIVE.test(v) && !name) return { text: v }
    return { text: v.includes("'") ? `${name ? '""' : ''}${inDouble(v)}` : `"'${v}'"` }
  })
}
// A command redact can't read, its values typed in as they are: only where each reads as itself in any place. In a brace
// expansion (`{a,b}`) it may not, nor in a ${ } but as its word, nor on a line that then ends a heredoc.
const DELIMITER = /<<-?[ \t]*((?:\\.|'[^'\n]*'|"[^"\n]*"|[^\s;&|()<>'"\\])+)/g
// the lines that may end one, whether bash joins those that end in a backslash or not
const stops = (text: string, ends: readonly string[]) => [text, joined(text)].flatMap(t => t.split('\n')).filter(l => { const t = l.replace(/^\t+/, ''); return ends.some(e => t.startsWith(e) && /^$|[)}]/.test(t.slice(e.length))) }).length
export const typedIn = (cmd: string, held: (p: string) => string | undefined): string | undefined => {
  if (spots(cmd) || cmd.includes(ESC)) return undefined
  let isInert = true
  const out = cmd.replace(PLAIN_PH, (p, _n, _label, at: number) => {
    const v = held(p) ?? '', near = joined(cmd.slice(Math.max(0, at - 500), at))
    isInert &&= INERT.test(v) && !/[$\\]$|\$\w+$|(?<!\$)\{\S*$|\$\{(?!\w+:?[-=+?])[^}]*$|\\(?:x\{?[\dA-Fa-f]*|[0-7]{1,3}|[uU][\dA-Fa-f]*|c)$/.test(near) && !TILDE.test(near) && !isRegex(near, v) && !isFileNumber(v, cmd.slice(at + p.length)) && !isMore(near, v, cmd.slice(at + p.length))
    return v
  })
  const ends = [...new Set([...cmd.matchAll(DELIMITER)].map(m => m[1]!.replace(/\\(.)|['"]/g, '$1')))]
  return isInert && ends.length < 100 && stops(out, ends) === stops(cmd, ends) ? out : undefined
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
// A placeholder the model shortened to a plain variable, `$REDACT_n` or `${REDACT_n}`, its letters kept.
const SHORT = /\$(?:REDACT_(\d+[a-z]*)(?!\w)|\{[#!]?REDACT_(\d+[a-z]*)(?!\w|:\?[A-Z][A-Z0-9_]*\}))/g

// Gives a command its values, and says which command to run. Its values go in the environment where they can, so nothing
// that reads the command, a permission request or a saved rule, sees one, and where it was written so that bash expands
// each placeholder it runs as the model wrote it: auto mode's server reviewed that text. `Bash(curl:*)` does not match a
// command that holds a variable, though, so where the permission rules allow the command only with its values typed in, it
// runs like that (`isTyped`). `check` asks those rules. `isHeld`: a rule asks about the command as it will run, which the one with
// variables may hide. A shortened placeholder whose variable would be empty, or hold another value, refuses the command.
type Check = (command: string) => Promise<{ decision?: string; rule?: string } | undefined>
type Lent = { lent: string[] } & ({ command: string; isHeld?: boolean; isTyped?: boolean; deny?: undefined } | { deny: string })
export async function lend($: EngineInterface, vars: Vars, vault: { n: number; ph: Record<string, string> }, cmd: string, check: Check): Promise<Lent> {
  const lent: string[] = [], held = (p: string): string | undefined => vault.ph[p]
  const live = [...new Set(cmd.match(PLAIN_PH) ?? [])]
  const short = new Set([...cmd.matchAll(SHORT)].map(m => m[1] ?? m[2]!)), unset: string[] = []
  const plain = new Map(short.size ? Object.entries(vault.ph).filter(([p]) => baseOf(p) === p).map(([p, v]) => [`${numberOf(p)}`, v]) : [])
  for (const name of short) {
    const n = parseInt(name, 10), now = vars.out.get(`${n}`), value = plain.get(name)
    if (n > vault.n && !now) continue // a name of the command's own: no value had this number
    // no value to give (another spelling, one forgotten or left behind by a fork), one that may run, or another under the
    // number: a /clear while a call of the session before still runs
    if (value === undefined || n > VARS || runsIn(cmd, [value]) || (now && now.value !== value) || !await take($, vars, name, value, lent)) unset.push(`$REDACT_${name}`)
  }
  if (unset.length) return { lent, deny: `redact can't set ${unset.join(', ')} for this command, so it would run with nothing there, or with another value. Write the placeholder in full, exactly as it appears in the conversation: then the command gets its value.` }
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
    return typed !== undefined ? { lent, command: typed, isTyped: true } : { lent, deny: 'redact could not set the variables this command takes its values from.' }
  }
  return canType ? { lent, command: typed!, isTyped: true } : { lent, deny: cmd.includes(ESC) ? UNSURE_TEXT : UNSURE }
}
const UNSURE = `redact can't tell how the shell reads the placeholder in this command, so the real value could run as code or show in a permission request. Put the placeholder in double quotes, outside arithmetic and the index of an array, and leave out what redact can't read: commands in \`((\`, a backslash within backticks, single quotes within \${ }, or a quote or heredoc that isn't closed. If the command has none of these, the value may hold a \`$(…)\`, which bash runs where it works out a number or a name: give arithmetic, \`a[…]\`, \`-eq\`, \`let\`, \`read\`, \`unset\`, \`declare\` and \`local\` a command of their own, without the placeholder.`
const UNSURE_TEXT = `redact can't tell how the shell reads the escaped placeholder in this command, so it could print a real value instead of the text. Put the escaped placeholder in single quotes or a heredoc with a quoted delimiter, without \`[[ ]]\`, arithmetic, an array, an extended glob, a backslash within backticks or a quote that isn't closed in the command, or write the text to a file with the Write tool.`

// The names whose variable could not be unset are returned, for the person to be told.
export async function giveBack($: EngineInterface, vars: Vars, lent: readonly string[]): Promise<string[]> {
  const stuck: string[] = []
  for (const name of lent) {
    const v = vars.out.get(name)
    if (!v || --v.uses) continue
    vars.out.delete(name)
    const not = await putVar($, vars, name, undefined).then(r => r.deny, () => 'failed')
    // one that was refused its value holds none to read
    if (not && !await v.set.then(r => r.deny, () => 'failed')) stuck.push(name)
  }
  return stuck
}
