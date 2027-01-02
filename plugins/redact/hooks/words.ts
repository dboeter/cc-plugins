// How a shell reads a text: its words, with their quotes and backslashes undone, and the commands they are. This is no bash
// parser. It has to find every command that can run, also in a text it can't read to the end; one too many does no harm.

// an escaped character or joined lines, a quoted text, blanks, what ends a command, or plain characters
const PIECE = /\\[\s\S]|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[ \t\r]+|[\n;&|()`]|(?:[^\s\\'"\n;&|()`<>$]|\$(?!['"(]|\{[\s|]))+|[\s\S]/y
// in double quotes, and in a heredoc a shell expands, where a `"` keeps its backslash
const unslashed = (s: string) => s.replace(/\\(?:(["\\$`])|\n)/g, '$1')
const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }
// the text of a `$'…'`
const unansi = (s: string) => s.replace(/\\(?:x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|([0-7]{1,3})|([\s\S]))/g, (_, x, u, o, c) =>
  c === undefined ? String.fromCharCode(parseInt(x ?? u ?? o, o ? 8 : 16)) : ESCAPES[c] ?? (/['"\\?]/.test(c) ? c : `\\${c}`))

// ---- Heredocs

type Doc = { name: string; isRaw: boolean; to: number }
const HEREDOC = /<<-?[ \t]*(?:(\\?)([^\s;&|()<>'"\\`]+)|'([^'\n]+)'|"([^"\n]+)")/y
// What is worked out once for a text: where its last `esac` stands, and the last line that can end a heredoc of each name. `left`: how many
// more characters of it can be read a second time.
type About = { esac: number; ends: ReadonlyMap<string, number>; left: number }
const about = (text: string): About => ({ left: 400_000, esac: text.lastIndexOf('esac'), ends: new Map(text.includes('<<') ? [...text.matchAll(/^\t*([^\n)]+)/gm)].map(m => [m[1]!, m.index]) : []) })
// The heredoc that opens at `i`, and whether a shell leaves its body as it is (`isRaw`). A shift in arithmetic, `$((1 << n))`,
// looks like one, but has no line that ends it, or stands within its brackets.
const docAt = (text: string, i: number, { ends }: About): Doc | undefined => {
  HEREDOC.lastIndex = i
  const m = HEREDOC.exec(text), name = m?.[2] ?? m?.[3] ?? m?.[4]
  if (name === undefined || !((ends.get(name) ?? -1) > i) || (/\(\((?:[^()\n]|\([^()\n]*\))*$/.test(text.slice(Math.max(0, i - 200), i)) && /^[^\n]*?\)\)/.test(text.slice(i, i + 200)))) return undefined
  return { name, isRaw: m![2] === undefined || !!m![1], to: HEREDOC.lastIndex }
}
// the end of a body that starts at `from`, and of what ends it: its name, on a line of its own or before a `)`
const docEnd = (text: string, from: number, name: string) => {
  const stop = new RegExp(`^\\t*${name.replace(/[^\w ]/g, '\\$&')}(?:$|(?=\\)))`, 'gm')
  stop.lastIndex = from
  return { end: stop.exec(text)?.index ?? text.length, to: stop.lastIndex || text.length }
}

// ---- What stands within something else

const SPAN = /`((?:[^`\\]|\\[\s\S])*)`|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'/y
// what has a meaning in one of the kinds below
const MARK = /[\\"'`$(){}<\n#]|\b(?:case|esac)\b/g
// what stands before a word that a shell looks for a `case` or `esac` in
const FIRST = /(?:^|(?<!\\)[;&|({\n]|(?<=^|[\s;&|(){}])(?:then|do|else|elif|if|while|until|time|in|!))[ \t]*$/
// Where what opens at `start` ends, a `"…"`, a `$(…)` or a `${…}`, and the commands in it: those of each substitution. `start` -1: the text
// as a whole, a heredoc's body, in which quotes are plain. A `$(…)` has quotes, heredocs and comments of its own, and a `case` in
// it a `)` that closes nothing; in backticks some characters have a backslash more. Undefined where something is left open.
type Inside = { to: number; inner: string[]; isCut?: boolean }
const within = (text: string, start: number, all: About): Inside | undefined => {
  const paired = inside(text, start, all, true)
  if (paired && !paired.isCut) return paired
  // bash does not pair the single quotes of a `"${x:-'…'}"` everywhere, and may in a `$(…)` within one. So each of those is read by itself then,
  // but only so many: a crafted text can have thousands, one in the other.
  all.left -= (paired?.to ?? text.length) - Math.max(start, 0)
  const plain = inside(text, start, all, false)
  return paired && plain ? { ...plain, inner: [...new Set([...paired.inner, ...plain.inner])] } : plain
}
const inside = (text: string, start: number, all: About, isPaired: boolean): Inside | undefined => {
  // What is open, the innermost last: '"' or '' for a text, '(' or '${ ' for commands, 'case', '{' or 'sub' for one, a group or
  // plain brackets in those, '${' for another expansion. Quotes in that one hide a `"` or a `}`, but no command:
  // `"${x:-'$(a)'}"` runs it. `shut`: behind the last `)` of a pattern or of plain brackets.
  const open: string[] = [], inner: string[] = [], docs: string[] = []
  let from = 0, deep = 0, shut = 0
  const push = (kind: string, i: number) => { open.push(kind); if (/^[($]/.test(kind) && !deep++) from = i; return i }
  const pop = (at: number) => {
    const kind = open.pop()!
    if (/^[($]/.test(kind) && !--deep) inner.push(...kind === '${' ? within(text.slice(from, at), -1, all)!.inner : [text.slice(from, at)])
  }
  // a text as a whole ends where it ends, whatever is open there
  const cut = () => start < 0 ? { to: text.length, inner, isCut: deep > 0 } : undefined
  for (let i = start < 0 ? push('', 0) : text[start] === '"' ? push('"', start + 1) : push(text[start + 1] === '{' ? '${' : '(', start + 2); ;) {
    MARK.lastIndex = i
    const c = MARK.exec(text)?.[0]
    if (!c) return cut()
    i = MARK.lastIndex
    const at = i - c.length, top = open.at(-1)!, isText = top === '"' || !top
    if (c === '\\') i++
    else if (c === '`' || (!isText && (isPaired || top !== '${') && (c === "'" || text.startsWith("$'", at)))) {
      SPAN.lastIndex = at
      const m = SPAN.exec(text)
      if (!m) return cut()
      if (c === '`' && !deep) inner.push(unslashed(m[1]!))
      i = SPAN.lastIndex
    } else if (c === '"') { if (top === '"') pop(at); else if (top) push('"', i) }
    else if (c === '$') {
      const kind = text[i] === '(' ? '(' : text[i] !== '{' ? '' : /[\s|]/.test(text[i + 1] ?? '') ? '${ ' : top && '${'
      const own = kind === '(' && !isPaired && all.left > 0 ? within(text, at, all) : undefined
      if (own && !deep) inner.push(text.slice(at + 2, own.to - 1))
      i = own ? own.to : kind ? push(kind, i + 1) : i
    } else if (c === '}') { if (top === '${' || (/^(?:\$\{ |\{)$/.test(top) && /[\s;&)]/.test(text[at - 1]!))) pop(at) }
    else if (isText || top === '${') continue
    else if (c === '{') { if (/^(?:\$\{ |\{)$/.test(top) && /[\s;&|()]/.test(text[at - 1]!) && /[\s(<>;&|]/.test(text[i] ?? '')) push(c, i) }
    else if (c === '(') push(/[<>]/.test(text[at - 1]!) ? '(' : 'sub', i)
    else if (c === ')') { if (top !== '(') shut = i; if (top === '(' || top === 'sub') pop(at) }
    else if (c === '<') { const doc = docAt(text, at, all); if (doc) { docs.push(doc.name); i = doc.to } else if (text.startsWith('<<<', at)) i = at + 3 }
    else if (c === '\n') for (const name of docs.splice(0)) i = docEnd(text, i, name).to
    else if (c === '#') { if (/[\s;&|()]/.test(text[at - 1]!)) i = text.indexOf('\n', i); if (i < 0) return cut() }
    else if ((c === 'case' ? at < all.esac : top === 'case') && (FIRST.test(text.slice(Math.max(0, at - 100), at)) || (top === 'case' && at - shut < 100 && !text.slice(shut, at).trim()))) { if (c === 'case') push(c, i); else pop(at) }
    if (!open.length) return { to: i, inner }
  }
}

// A simple command: its words, their quotes and backslashes undone, the files it reads by `<` (`from`), which are among its words
// too, those it writes to (`into`) and the texts it is given by `<<<` (`fed`). `isPiped`: it reads what another prints, and `next`
// is the one that reads what it prints. `within`: the one that has what it prints in a word, as `$(…)` puts it there, and `feeds` the one
// that is given it by a `<<<`. `out`: the one of `into` that what it prints goes to, where a `2>` has its errors. `docs`: its heredocs, and
// `isInDoc`: it stands in one.
export type Command = { words: string[]; from: string[]; into: string[]; fed: string[]; isPiped: boolean; next?: Command; within?: Command; feeds?: Command; out?: string; docs?: string[]; isInDoc?: boolean }
// a redirect, with what it goes to where that is a number: `2>&1`
const REDIRECT = /<<<|&>>?|[<>]+(?:&(?:\d+-?|-)|[&|])?/y
const fresh = (isPiped = false): Command => ({ words: [], from: [], into: [], fed: [], isPiped })
// The simple commands of a command. One in a substitution is one too, and so is each line of a heredoc, which another shell may
// run. A list, `a=(b c)`, is read as a loop over it, `for a in b c`. A comment is none.
export const commandsIn = (text: string, depth = 0): Command[] => {
  const all: Command[] = [], docs: (Doc & { of: Command })[] = [], own = about(text)
  // in a text that is no command, many quotes can have something left open, and each is looked at to the end
  let now = fresh(), to = now.words, word: string | undefined, tries = 5, endless = 5, isList = false, isError = false
  const endWord = () => { if (word !== undefined) { to.push(word); if (to === now.into && !isError) now.out = word; to = now.words } word = undefined }
  const end = (isPipe = false) => {
    endWord()
    // the files it reads by `<` are given to it, and `$(<x)` prints one
    if (now.from.length) now.words.push(...now.words.length ? [] : ['cat'], ...now.from)
    if (now.words.length || now.into.length || now.fed.length || now.docs) { all.push(now); const next = fresh(isPipe); if (isPipe) now.next = next; now = next } else now.isPiped ||= isPipe
    to = now.words
    isList = false
  }
  const inner = (texts: readonly string[], isWord = false, isDoc = false) => { if (depth < 3) for (const x of texts) for (const c of commandsIn(x, depth + 1)) { if (isWord && !c.within && !c.feeds) c[to === now.fed ? 'feeds' : 'within'] = now; if (isDoc) c.isInDoc = true; all.push(c) } }
  for (let i = 0; i < text.length;) {
    if (text[i] === '#' && word === undefined) { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl; continue }
    const quoted = text[i] === '"' && tries > 0 ? within(text, i, own) : undefined
    if (text[i] === '"' && !quoted) tries--
    if (quoted) {
      // what a command in it prints is `$_`, as only the shell knows it; no path is longer than this
      const said = text.slice(i + 1, quoted.to - 1)
      word = (word ?? '') + unslashed(said.length > 2000 ? said : quoted.inner.reduce((t, x) => t.replace(`$(${x})`, () => '$_').replace(`\`${x}\``, () => '$_'), said))
      inner(quoted.inner, true)
      i = quoted.to
      continue
    }
    // one without quotes is a part of its word too, and `<(…)` is a word that names no file
    const isPart = /^(?:\$\(|`)/.test(text.slice(i, i + 2)), bare = depth < 3 && tries > 0 && (isPart || /^[<>]\(/.test(text.slice(i, i + 2)))
    if (bare) {
      SPAN.lastIndex = i
      const m = text[i] === '`' ? SPAN.exec(text) : null, x = m ? { to: SPAN.lastIndex, inner: [unslashed(m[1]!)] } : text[i] === '`' ? undefined : within(text, i, own)
      if (x) {
        if (isPart) word = (word ?? '') + '$_'; else { endWord(); to.push('-'); to = now.words }
        inner(x.inner, isPart)
        i = x.to
        continue
      }
      tries--
    }
    const doc = text[i] === '<' ? docAt(text, i, own) : undefined
    // a command of its own where it stands behind a `)`, as its `<<<` is
    if (doc) { endWord(); now.docs ??= []; docs.push({ ...doc, of: now }); i = doc.to; continue }
    // one that nothing ends has all the rest as its body: that is read on as commands, and here for those in a text
    if (endless > 0 && text.startsWith('<<', i) && text[i + 2] !== '<') { endless--; inner(within(text.slice(i), -1, own)!.inner) }
    REDIRECT.lastIndex = i
    const redirect = REDIRECT.exec(text)?.[0]
    if (redirect) {
      // the number before one is no word, and 2 is that of what goes wrong
      const file = /^\d+$/.test(word ?? '') ? word : undefined
      if (file !== undefined) word = undefined
      endWord()
      isError = file !== undefined && file !== '1'
      if (redirect[0] !== '<' && !isError) now.out = undefined
      if (!/[\d-]$/.test(redirect)) to = redirect === '<<<' ? now.fed : redirect[0] === '<' ? now.from : now.into
      i = REDIRECT.lastIndex
      continue
    }
    PIECE.lastIndex = i
    const p = PIECE.exec(text)![0], c = p[0]!
    i = PIECE.lastIndex
    const list = c === '(' ? /^([A-Za-z_]\w*)(\+?)=$/.exec(word ?? '') : null
    if (list) { word = undefined; end(); now.words.push('for', list[1]!, 'in', ...list[2] ? [`\${${list[1]}[@]}`] : []); isList = true }
    else if (isList && c === '\n') endWord()
    else if (c === '\n' && docs.length) {
      // Each body up to the line that ends it, read on its own, as a quote in it may be an apostrophe. Where the shell expands it,
      // the commands in it stand in a text, whose `#` is no comment, and a line that ends in a backslash goes on in the next, first of all.
      end()
      for (const { name, isRaw, of } of docs.splice(0)) {
        const { end: stop, to } = docEnd(text, i, name), body = text.slice(i, stop), joined = body.replace(/(?<!\\)((?:\\\\)*)\\\n/g, '$1')
        of.docs!.push(body)
        inner([body, ...isRaw ? [] : within(joined, -1, about(joined))?.inner ?? []], false, true)
        i = to
      }
    } else if (p === '\\\n' || (p === '$' && text[i] === '"')) continue
    else if (p === '$' && text[i] === '{') { end(); i++ }
    else if (/[ \t\r]/.test(c)) endWord()
    else if (c === '|') { end(text[i] !== '|'); if (text[i] === '|') i++ }
    else if (/[\n;&()`]/.test(c)) end()
    else {
      word = (word ?? '') + (c === '\\' ? p.slice(1) : c === "'" ? p.slice(1, -1) : p.startsWith("$'") ? unansi(p.slice(2, -1)) : c === '"' ? unslashed(p.slice(1, -1)) : p)
      if (c === '"') inner([...p.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)].map(m => m[1] ?? m[2]!))
    }
  }
  end()
  return all
}

// a part of a word that is no `"…"` and no substitution, and one of the text in a `${x:-…}`, which its bracket alone ends
const PART = /\\([\s\S])|\$'((?:[^'\\]|\\[\s\S])*)'|'([^']*)'|[^\s;&|<>()\\'"`$]+|\$(?!['"(])/y, PART_IN = /\\([\s\S])|\$'((?:[^'\\]|\\[\s\S])*)'|'([^']*)'|[^}\\'"`$]+|\$(?!['"(])/y
const WORD_OP = /\$\{\w+:?[-=+]/y
const ALONE: About = { left: 0, esac: -1, ends: new Map() }
// Whether a text in double quotes keeps the `$` or backtick that it starts with as it is, or each in it where it starts with neither.
export const isKeptIn = (text: string) => /^\\[$`]/.test(text) || !/(?<!\\)(?:\\\\)*[$`]/.test(text)
// The word that a shell reads from `i` on in a line, and where it ends. `isKept`: quotes or a backslash keep the `$` or backtick that it
// starts with as it is, or each in it where it starts with neither. `isRun`: what a command prints is part of it. Undefined where something
// in it is left open. `deep`: in how many `${x:-…}` it stands, each of which is read as one part, whatever is in it.
type Word = { value: string; to: number; isKept: boolean; isRun: boolean }
export const wordAt = (line: string, i: number, deep = 0): Word | undefined => {
  let value = '', isKept = true, isRun = false
  const add = (s: string, is: boolean) => { if (!is && /[$`]/.test(s) && !/^[$`]/.test(value)) isKept = false; value += s }
  while (i < line.length && (deep ? line[i] !== '}' : !/[\s;&|<>()]/.test(line[i]!))) {
    if (line.startsWith('$"', i)) i++
    if (line.startsWith('${', i)) {
      WORD_OP.lastIndex = i
      const op = deep < 20 ? WORD_OP.exec(line)?.[0] : undefined, text = op && wordAt(line, i + op.length, deep + 1), x = op ? undefined : inside(line, i, ALONE, true)
      if (text ? line[text.to] !== '}' : !x) return undefined
      add(text ? `${op}${text.value}}` : line.slice(i, x!.to), false)
      isRun ||= text ? text.isRun : x!.inner.length > 0
      i = text ? text.to + 1 : x!.to
      continue
    }
    if (line[i] === '"' || line.startsWith('$(', i)) {
      const x = inside(line, i, ALONE, true)
      if (!x) return undefined
      if (line[i] === '"') { const text = line.slice(i + 1, x.to - 1); add(unslashed(text), isKeptIn(text)) }
      isRun ||= line[i] === '$' || x.inner.length > 0
      i = x.to
      continue
    }
    if (line[i] === '`') { SPAN.lastIndex = i; if (!SPAN.test(line)) return undefined; isRun = true; i = SPAN.lastIndex; continue }
    const part = deep ? PART_IN : PART
    part.lastIndex = i
    const m = part.exec(line)
    if (!m) return undefined
    add(m[1] ?? (m[2] === undefined ? m[3] ?? m[0] : unansi(m[2])), m[0] !== '$' && /^[\\'$]/.test(m[0]))
    i = part.lastIndex
  }
  return { value, to: i, isKept, isRun }
}
// Where a line that a shell reads has a comment start, or its end. Undefined where something is left open before it.
export const noteAt = (line: string): number | undefined => {
  for (let i = 0; i < line.length;) {
    if (line[i] === '#') return i
    const word = /[\s;&|<>()]/.test(line[i]!) ? { to: i + 1 } : wordAt(line, i)
    if (!word) return undefined
    i = word.to
  }
  return line.length
}
