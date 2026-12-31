import { ENV_NAME, envPathsIn, isEnvPath, isOtherFile, isPatch, isSurelyEnv, openAt } from './calls'
import { envValues, type EnvValue } from './env'

// What a tool printed of an env file: which of its lines are the file's, as far as the text itself tells, and the values in them.

// ---- A line, and the values in it

// a colour code, or another that a terminal reads, as `clear` and `tput` print them
const COLOUR = /\x1b(?:\[[\d;?]*[A-Za-z]|\(B)/g
// the escape character that a colour code starts with, also as `cat -v`, `sed -n l`, JSON and Python write it out
export const CODE_START = '(?:\\x1b|\\^\\[|\\\\{1,8}(?:u001[bB]|x1[bB]|033|[eE]))'
const WRITTEN = new RegExp(`${CODE_START}(?=\\[[\\d;]{0,60}[mK])`, 'g')
// A line with its colour codes as they were, also where all of them lost that character, `[31mKEY=value[m`, or `cut -c2-` took the
// first one's.
const codesOf = (line: string) => {
  if (!line.includes('[')) return line
  const all = line.replace(WRITTEN, '\x1b'), isLost = !all.includes('\x1b') && /\[\d[\d;]*m/.test(all) && /\[0?m/.test(all)
  return all.replace(isLost ? /\[(?=[\d;]{0,60}[mK])/g : /^\[(?=\d[\d;]{0,60}m)/, '\x1b[')
}
// `git diff --color-words` tells what was there from what is by its colour alone, red and green: marked here as `--word-diff` does.
// A line with the mark of a diff before it needs none.
const RED_OR_GREEN = /\x1b\[(?:\d+;)*(?:([39]1)|[39]2)(?:;\d+)*m([^\x1b]*)\x1b\[0?m/g
const uncoloured = (line: string) => !line.includes('\x1b') ? line : line.replace(RED_OR_GREEN, (_, isRed: string | undefined, text: string, at: number) =>
  /^[+-]/.test(text) && at < 200 && !/[A-Za-z=]/.test(line.slice(0, at).replace(COLOUR, '')) ? text : isRed ? `[-${text}-]` : `{+${text}+}`).replace(COLOUR, '')
// A line without what a tool put before it: colour codes, Read's number, the graph of `git log --graph`, and who wrote it (`git blame`).
const shownLine = (line: string) => line.replace(COLOUR, '').replace(/^\s*\d+(?:\t|→)/, '').replace(/^[*|][ |\\\/_]*/, '').replace(/^\^?[0-9a-f]{7,64} (?:[^\n(]{0,300} )?\([^\n]{1,300}? \d+\) ?/, '')
// `git diff --word-diff` has a line as it was and as it is in one, `[-KEY=old-]{+KEY=new+}` or `KEY=[-old-]{+new+}`: both.
const byWord = (line: string) => /\[-.*?-\]|\{\+.*?\+\}/.test(line) ? [line.replace(/\{\+.*?\+\}/g, '').replace(/\[-(.*?)-\]/g, '$1'), line.replace(/\[-.*?-\]/g, '').replace(/\{\+(.*?)\+\}/g, '$1')] : [line]
// Where the two are mixed within a value, as `--word-diff-regex=.` prints them, neither stands in the text as it is, and all of it
// is taken for one too: `KEY=ab[-cd-]{+xy+}`, or `KEY=abcdxy` where they were told apart by colour.
const MIXED = /(?<!^|[\s="'`+-]|-\]|\+\})(?:\[-|\{\+)|(?:-\]|\+\})(?!\[-|\{\+|[\s"'`]|$)/
const versionsOf = (line: string, isColoured: boolean) => MIXED.test(line) ? [...byWord(line), isColoured ? line.replace(/\[-|-\]|\{\+|\+\}/g, '') : line] : byWord(line)
const OWN = /^(?:export\s+)?[A-Za-z_][\w.-]*=/
// A key wherever it stands on a line, but in a URL's query: `echo "it was $(git show …)"` has text before the first, `paste -sd,`
// puts a comma between them, JSON a `\n`, and a patch has a line from above the change in `@@ -9,7 +9,7 @@ KEY=value`.
const ANY_KEY = /(?:(?<![\w.?&\\])|(?<=\\[nrt]))(?:export\s+)?[A-Za-z_][\w.-]*=(?=\S)/g
const KEY_AFTER = /[\s;,|&](?:[+-] ?)?(?:export\s+)?[A-Z][A-Z0-9_]*=/
// A value without quotes, where other text can go on right behind it: up to a blank (a tab can be `^I`, as `cat -A` has it), a quote,
// a tag or an escape, or to a separator with another key behind it, and without what closes a sentence, a bracket or a change in
// `--word-diff`. Behind a quote that JSON or HTML escapes, up to the next.
const ESCAPED = /^(\\+["']|&(?:quot|apos|#\d+);)([\s\S]+?)\1/
const UP_TO = /^[^\s"'`<\\]*?(?=[\s"'`<\\]|\^I|&(?:[a-z]+|#\w+);|[,;|&](?:export\s+)?[A-Za-z_][\w.-]*=|$)/
const cuts = (text: string): string[] => {
  const inner = ESCAPED.exec(text)?.[2], all = UP_TO.exec(text)![0]
  return inner ? [inner] : [all, all.replace(/(?:[.,:;!?)\]}>|$]|-\]|\+\})+$/, '')]
}
const PATH_END = /^"?[:-](?:\d+[:-])?(?:export\s+)?[A-Za-z_][\w.-]*=/
const PATH_BEFORE = /^(.{1,400}?)([:-])(?:\d+\2)?[ \t]*(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/

// ---- Whose lines a part of a text has

// Whose lines a part of a text is: an env file's, another file's, those of what a command gave `diff` (`isGiven`), or no one's that
// a text says, as in a hunk with no heading above it (`isUnnamed`). `isNone`: the side of a diff on which a file is not there.
type Part = { env?: string; isOther?: boolean; isGiven?: boolean; isUnnamed?: boolean; isNone?: boolean }
// what a command gave `diff` or `head` in place of a file, and what git calls one that it is given without a name
const GIVEN = /^(?:-|standard input|\/?dev\/(?:stdin|fd\/\d+)|\/?proc\/(?:self|\d+)\/fd\/\d+)$/, HASH = /^[0-9a-f]{7,64}$/
// The part that a path in a heading says. git writes the name of the file itself (`isGit`). Any other heading can have a label or
// a file that the command made, as `diff -u old.txt .env` does, and so can one of git have where that is known (`isKept`).
const partOf = (path: string, isGit: boolean, isKept: (path: string) => boolean): Part => isEnvPath(path) ? { env: path } : path === '/dev/null' ? { isNone: true }
  : GIVEN.test(path) || isKept(path) ? { isGiven: true } : HASH.test(path) ? { isUnnamed: true } : isGit || isOtherFile(path) ? { isOther: true } : { isGiven: true }
// What stands beside an env file in a diff is what that was, or became, or is held against: its lines can be the same.
const sidesOf = (parts: Part[]): Part[] => parts.some(p => p.env) ? parts.map(p => p.isOther ? { isUnnamed: true } : p) : parts
// The part a line is in that is of both sides. A file that is on one side alone has none, but in a diff by word (`isByWord`).
const eitherOf = (sides: readonly Part[], isByWord: boolean): Part => !isByWord && sides.some(p => p.isNone) ? {} : sides.find(p => p.env) ?? sides.find(p => !p.isOther) ?? sides[0]!
// git spells an `é` in a path as `\303\251`, with quotes around it
const spelled = (path: string) => { try { return decodeURIComponent(path.replace(/%/g, '%25').replace(/\\([0-7]{3})/g, (_, o: string) => `%${parseInt(o, 8).toString(16).padStart(2, '0')}`)) } catch { return path } }
// `HEAD~1:"a/caf\303\251/.env"`, as `git grep` has it before a line
const unquoted = (path: string) => path.endsWith('"') ? spelled(path.replace(/"/g, '')) : path
// A line that says whose lines follow: a diff's, `@@` above each of its hunks, and `==> path <==` as `head` prints it. Before it
// can stand what stands before all of them: a number, git's graph, `> `, blanks.
const HEADING = /^((?:\s*\d+(?:\t|→|[:.)-] ?| +))?[^\w"]{0,60}?)(diff (?:--?[A-Za-z]\S* )+|--- |\+\+\+ |@@+ -|==> )/
const GIT_PATHS = /^"?a\/(.+?)"? "?b\/(.+?)"?$/
const SIDE = /^"?([ab]\/)?([^\t"]+)"?(\t?)/
// the paths it names, in a diff the old one first, without the `$` that `cat -A` puts behind a line (it writes a tab as `^I`)
const pathsOf = (kind: string, text: string) =>
  (kind[0] === 'd' ? GIT_PATHS.exec(text)?.slice(1) ?? (/^\S+ \S+$/.test(text) ? text.split(' ') : [text]) : [kind === '==> ' ? /^(.+) <==\s*$/.exec(text)?.[1] ?? '' : SIDE.exec(text)?.[2] ?? '']).map(p => spelled(p.replace(/\$$/, '')))
// what stands in a diff beside its lines
const DIFF_LINE = /^(?:[-+ @\\]|[<>] |\d+(?:,\d+)?[acd]\d|index |(?:new|deleted|old) (?:file )?mode |(?:dis)?similarity |(?:rename|copy) |Binary )/
// A path alone on its line but for marks, as a loop prints it above each file: `=== old/.env ===`, `old/.env:`, `inflating: old/.env`.
const TITLE = /^([^\w.\/~$]*(?:\w+: +)?)([\w.\/~@:+-]*[\w.\/-])(\W*)$/
const MARKS = /^\s*[=*<>~_+-]{2,}(?:\s|$)/
// a line without what stands before each: a number with the same behind it, or as many signs and blanks as before the heading
const behind = (line: string, lead: string) => {
  const number = /^\s*\d+/.exec(lead)?.[0]
  if (number === undefined) return (/[+-]/.test(lead) ? /^[^\w"']*$/ : /^[^\w"'+-]*$/).test(line.slice(0, lead.length)) ? line.slice(lead.length) : line
  const rest = line.replace(/^\s*\d+/, ''), after = lead.slice(number.length)
  return rest !== line && (rest.startsWith(after) || (after === ':' && rest[0] === '-')) ? rest.slice(after.length) : line
}
const titleOf = (line: string) => {
  const m = line.length <= 300 && line.search(ENV_NAME) >= 0 ? TITLE.exec(line) : null
  return m && isEnvPath(m[2]!) && isSurelyEnv(m[2]!) && openAt(m[2]!) < 0 ? { path: m[2]!, isMarked: !!(m[1]! + m[3]!).trim() } : undefined
}
// An env file that a text names above lines of it, in a diff's heading or as a title. A filter such as `sort` or `paste` parts
// the two, so where one is named so, a line of no other file can be from it.
const namedIn = (text: string, isHere: (path: string) => boolean) => {
  let left = 300
  for (const raw of text.split(/\r?\n/)) {
    if (raw.length > 20_000 || raw.search(ENV_NAME) < 0) continue
    if (!left--) break
    const line = raw.replace(COLOUR, ''), title = titleOf(shownLine(line).replace(/^\s*\d+[:-]/, ''))?.path
    if (title !== undefined && !isHere(title)) return title
    for (const m of line.matchAll(/(?:---|\+\+\+|diff --git) "?(?:[ab]\/)?([^\s";]+)/g)) if (isEnvPath(m[1]!)) return spelled(m[1]!)
    // the lines of a search on one line, each with its path before it
    const first = line.search(/\w=\S/)
    for (const m of line.matchAll(ENV_NAME)) if (first >= 0 && m.index > first && PATH_END.test(line.slice(m.index + m[0].length, m.index + 200))) return envPathsIn(line.slice(Math.max(0, m.index - 300), m.index + m[0].length)).at(-1)
  }
  return undefined
}
// A text's lines, each with the part it is in. `isSure`: it is that file's for sure, as a hunk of a diff says how many lines it
// has, and what stands right below a title is the file's. What a filter left of a diff of another file is not. `isWordDiff`: a
// diff in it may have lines without a mark.
const placesOf = (raw: readonly string[], isWordDiff: boolean, isRun: boolean, isHere: (path: string) => boolean, isKept: (path: string) => boolean) => {
  let sides: Part[] = [{}], by: 'diff' | 'head' | undefined, left: [number, number] | undefined, isDone = false, isBlock = false, isByWord = false, isWhole = false, isTitle = false, lead = '', from = -1, ofGit: string[] = []
  const start = (to: typeof by, all: Part[], before = '') => { by = to; sides = sidesOf(all); left = undefined; from = -1; isDone = false; isBlock = true; isTitle = to === 'head'; lead = before }
  const at = (i: number, before: string) => behind(raw[i] ?? '', before), isSide = (l: string) => l.startsWith('--- ') || l.startsWith('+++ ')
  // the top of another file's diff, also where the one before it was cut off
  const isTop = (i: number) => { const m = HEADING.exec(raw[i]!), to = m?.[1] ?? ''; return !!m && (m[2] === 'diff --git ' ? GIT_PATHS.test(raw[i]!.slice(m[0].length)) : m[2] === '--- ' && at(i + 1, to).startsWith('+++ ') && at(i + 2, to).startsWith('@@ -')) }
  // Whether a hunk is there to its end: its lines are as many as it says, one of them a change, and where it starts with a line of both
  // sides but ends with a change, as at the end of a file, no line of a diff follows. One that `head` cut off goes on into what the
  // next command printed.
  const isAll = (i: number, [old, now]: readonly [number, number]) => {
    let isChange = false, last = ''
    const first = at(i, lead)[0] ?? ' '
    for (; (old > 0 || now > 0) && i < raw.length; i++) {
      const mark = at(i, lead)[0] ?? ' '
      if (!/[ +\\-]/.test(mark)) return false
      if (mark !== '\\' && mark !== '+') old--
      if (mark !== '\\' && mark !== '-') now--
      isChange ||= mark !== ' '
      last = mark
    }
    return isChange && old === 0 && now === 0 && (first !== ' ' || last === ' ' || !/^[ +-]/.test(at(i, lead)))
  }
  return raw.map((full, i): { line: string; part: Part; isSure: boolean } | undefined => {
    let line = behind(full, lead)
    const mark = /^(?:\[-|\{\+)/.test(line) ? line[1]! : line[0] ?? ' ', isCounted = !!left
    if (left && (/[ +\\-]/.test(mark) || isByWord) && !isTop(i)) {
      if (mark !== '\\') { if (mark !== '+') left[0]--; if (mark !== '-') left[1]-- }
      if (left[0] <= 0 && left[1] <= 0 && !isByWord) { left = undefined; isDone = true }
    } else {
      left = undefined
      if (!full.trim()) return
      // one with a key on it is no heading but a line, or many that `paste` put on one
      const top = HEADING.exec(full), m = top && (top[2]![0] === '@' || !/[A-Z0-9_]=[^\s=]/.test(full)) ? top : null, kind = m?.[2] ?? '', to = m?.[1] ?? '', text = m ? full.slice(m[0].length).replace(/\^I/g, '\t') : ''
      if (kind[0] === '@') {
        // One with no heading above it is of a file that nothing names. So is one behind a hunk of another file that was cut off, or
        // that stands further down in it: `git diff README.md; git diff .env | tail -n +5`.
        const n = kind === '@@ -' ? /^(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text) : null
        if (by !== 'diff' || (sides.every(p => p.isOther) && (isCounted || Number(n?.[1]) <= from))) start('diff', [{ isUnnamed: true }], to)
        from = Number(n?.[1])
        left = n && !isSide(at(i + 1, lead)) ? [Number(n[2] ?? 1), Number(n[3] ?? 1)] : undefined
        isDone = false; isByWord = isWordDiff && !/[ +\\-]/.test(at(i + 1, lead)[0] ?? ' ')
        isWhole = !!left && isAll(i + 1, left)
        return { line: text, part: eitherOf(sides, true), isSure: isWhole || !!eitherOf(sides, true).env }
      }
      // git names a file as in the line above the two, or with `a/` or `b/` before it; `diff` puts the time behind a name
      const paths = m ? pathsOf(kind, text) : []
      if (kind === 'diff --git ') ofGit = paths
      const parts = paths.map(p => partOf(p, (ofGit.includes(p) || /^"?[ab]\//.test(text)) && !/\t\S/.test(text), isKept))
      if (kind[0] === 'd') { start('diff', parts, to); return }
      if (kind === '--- ' || kind === '+++ ') {
        // The two stand together, or one is alone where a filter took the other. `echo "--- old ---"` prints no heading.
        const part = parts[0]!, near = [at(i - 1, to), at(i + 1, to)], isPair = kind === '+++ ' ? near[0]!.startsWith('--- ') : near[1]!.startsWith('+++ ')
        const isMade = !/^"?[ab]\/|\t/.test(text), isDiff = part.env ? !isMade || !isRun || near[1]![0] === kind[0] : !isMade && !near.some(isSide)
        if (isPair || isDiff) { start('diff', isPair && kind === '+++ ' ? [sides[0]!, part] : [part, part], to); return }
      }
      if (kind === '==> ' && / <==\s*$/.test(text)) {
        // one of a file that is here was read there, and one of any other says no more than that a text goes on in a part of its own
        const { env } = parts[0]!
        start('head', [env && !isHere(env) ? { env } : {}], to)
        return
      }
      const title = isRun ? titleOf(shownLine(full).replace(/^\s*\d+[:-]/, '')) : undefined
      if (title && !isHere(title.path)) { start('head', [{ env: title.path }]); isBlock = title.isMarked; return }
      // the text below a title can stand in a fence of its own
      if (by === 'head' && /^\s*(?:`{3,}|~{3,})/.test(full)) { if (isTitle) { isBlock = true; isTitle = false } else start(undefined, [{}]); return }
      // a part of a diff ends at a line that none has, one below a title at the next
      if (by === 'diff' ? isDone ? mark !== '\\' : !DIFF_LINE.test(line) && !isWordDiff : MARKS.test(shownLine(full))) start(undefined, [{}])
    }
    if (by === 'diff') { const part = mark === '-' ? sides[0]! : mark === '+' ? sides.at(-1)! : eitherOf(sides, isWordDiff && mark !== ' '); return { line, part, isSure: !!part.env || (isCounted && isWhole) } }
    line = shownLine(full)
    isTitle = false
    isBlock &&= /^\s*#/.test(line) || OWN.test(bareLine(line, false).trimStart())
    return { line, part: sides[0]!, isSure: isBlock && !sides[0]!.isOther }
  })
}
// a line without its number, and without the mark of a diff
const bareLine = (line: string, isDiff: boolean) => { const rest = line.replace(/^\s*\d+[:-]/, ''); return isDiff || !OWN.test(rest.trimStart()) ? rest.replace(/^\s*[+<>-] ?/, '') : rest }

// What a search prints before a line, and the file that says: `scripts/a.sh:12:`, `HEAD~1:README.md:`. A name alone can be a host's too,
// `web.example.com:`, so only one with a line's number, a commit or a folder says for sure that a line is that file's (`isPlaced`).
// Behind a `=` it is no path but a part of the value, as in `DSN=https://key@x.example.com:443/1`.
// With one blank behind it, it is what a program says of a file: `./run.sh: line 3: …`.
const SEARCHED = /^((?:[^\s:=]{1,100}:(?!\d+:))?[^\s:=]{1,300})(:\d+)?:(?!\d+:| \S)|^([^\s=]{1,300})-\d+-/
const searched = (line: string) => {
  const m = SEARCHED.exec(line), path = m?.[1] ?? m?.[3] ?? '', hasNumber = m?.[2] !== undefined || m?.[3] !== undefined
  if (!m || line.slice(0, m[0].length).search(ENV_NAME) >= 0) return undefined
  return { path, isPlaced: isOtherFile(path) ? hasNumber || /[:\/]/.test(path) : hasNumber && /^\S*\w\/\S*\w$/.test(path) }
}

// ---- What was printed

// The `KEY=value` lines a tool printed of an env file, each with the file it is from. A line that no part of the text claims is
// from `whole`, the env file the call printed from elsewhere, if it did; else from one the text names (`namedIn`), or from one
// that nothing names where the call printed any file of a commit or of another machine (`isAny`). `isSure`: whether it is
// surely an env file's. A line that may be another file's counts with a key in capitals alone, as code sets `password=…` too,
// unless most of the text is an env file's, and by the shape of its value, which the caller looks at. Only as an env file writes
// one, with no blank around the `=`. A tool that answers in JSON has the text in its strings. `line`: one that another file may hold.
// `isLikely`: code named the file, so the lines are its own where most of the text looks like an env file's.
// `isKept`: whether a file has what such a call printed, so that its name says nothing of whose line it is.
export type From = { whole?: string; isSure?: boolean; isLikely?: boolean; isAny?: boolean; isRun?: boolean; isHere?: (path: string) => boolean; isKept?: (path: string) => boolean }
export const printedValues = (printed: string, from: From, stringsIn: (v: unknown) => string[]) => {
  const { whole, isSure = false, isLikely = false, isAny = false, isRun = false, isHere = () => false, isKept = isPatch } = from, found: (EnvValue & { file: string; line?: string; isSure: boolean })[] = []
  // `left`: how much more to read behind other text, where each key is read with what follows it
  let texts = [printed], left = 1_000_000
  if (/^\s*[[{"]/.test(printed)) try { texts = stringsIn(JSON.parse(printed)) } catch {}
  const named = whole === undefined && isRun ? texts.map(t => namedIn(t, isHere)).find(p => p !== undefined) : undefined, rest = whole ?? named ?? (isAny ? ELSEWHERE : undefined)
  for (const s of texts) {
    // No line of an env file is longer than 20,000 characters. One of a commit in JSON is, which `head -c` can have cut off, or of a
    // file on one line: its parts then.
    const lines = s.split(/\r?\n/).flatMap(l => l.length <= 20_000 ? [l] : l.split(/\\n|\s+/).filter(x => x.includes('='))).map(codesOf), raw = lines.map(uncoloured), shown = raw.filter(l => l.trim() && l.length <= 20_000).flatMap(l => byWord(shownLine(l)))
    const isFile = shown.filter(l => /^#|^(?:export\s+)?[A-Za-z_][\w.-]*=/.test(bareLine(l, false))).length * 2 >= shown.length
    for (const [i, at] of placesOf(raw, lines.some(l => l.includes('\x1b[')) || raw.some(l => l.length <= 20_000 && byWord(l).length > 1), isRun, isHere, isKept).entries()) {
      if (!at || at.line.length > 20_000) continue
      const isIn = at.part.env !== undefined, whose = at.part.env ?? (at.part.isOther && at.isSure ? undefined : rest ?? (at.part.isUnnamed ? ELSEWHERE : undefined))
      for (const line of versionsOf(at.line, lines[i]!.includes('\x1b['))) {
        const bare = bareLine(line, isIn), before = OWN.test(bare.trimStart()) ? null : PATH_BEFORE.exec(line), path = unquoted(before?.[1] ?? '')
        // the file is named before the line, or has the part it is in
        const isNamed = isEnvPath(path), own = isNamed ? line.slice(before![0].length) : bare, isOwn = OWN.test(own.trimStart()), other = isNamed ? undefined : searched(line), file = isNamed ? path : other?.isPlaced && !isKept(other.path) ? undefined : whose, part = isNamed ? { env: path } : at.part
        const isIts = isNamed || (isIn && at.isSure), isKnown = isIts || (whole !== undefined && (isSure || (!part.isOther && isLikely && isFile) || (!!part.isGiven && at.isSure)))
        if (file === undefined) continue
        for (const start of [...isOwn ? [-1] : [], ...[...own.matchAll(ANY_KEY)].slice(0, 200).map(m => m.index)]) {
          // no more than it takes, but never up to the middle of a value
          const more = start < 0 ? -1 : own.slice(start + 4000).search(/\s/), text = start < 0 ? own : own.slice(start, more < 0 ? undefined : start + 4000 + more)
          if (start >= 0 && (left -= text.length) < 0) break
          if (part.env === undefined && (part.isOther || !(isFile || isKnown)) && !/^(?:export\s+)?[A-Z][A-Z0-9_]*=/.test(text)) continue
          // All that follows a key can be its value, as a dotenv reader has it. Not on a long line with more keys on it, as `paste`
          // makes one, nor behind other text that may be no env file's: `run: CI_TOKEN=… make`.
          const all = envValues(text, start < 0 ? undefined : 1), key = all[0]?.key, isQuoted = /^[^=]*=["'`]/.test(text), values = all.filter(x => isQuoted || !(x.value.length > 200 ? KEY_AFTER : start >= 0 && !isKnown ? /\s/ : /^$/).test(x.value))
          if (key !== undefined) for (const value of cuts(text.slice(text.indexOf('=') + 1))) if (value && !values.some(x => x.value === value)) values.push({ key, value })
          found.push(...values.map(x => ({ ...x, file, isSure: isKnown, line: isIts ? undefined : text.trim() })))
        }
      }
    }
  }
  return found
}
// what a value is from that nothing names
const ELSEWHERE = 'elsewhere'
// the env files whose path a tool printed: before a line, in a heading, or anywhere in one
export const envPathsPrinted = (printed: string) => {
  const found = new Set<string>()
  let left = 300
  for (const raw of printed.split(/\r?\n/)) {
    if (raw.length > 20_000 || raw.search(ENV_NAME) < 0) continue
    if (!left--) break
    const line = shownLine(raw), m = HEADING.exec(line), path = m && m[2]![0] !== '@' ? pathsOf(m[2]!, line.slice(m[0].length)).find(isEnvPath) : unquoted(PATH_BEFORE.exec(line)?.[1] ?? '')
    if (path && isEnvPath(path)) { found.add(path); continue }
    for (const p of envPathsIn(line.slice(0, 2000))) found.add(p)
    // `My Projects/shop/.env:12:…`, as a search prints it
    const start = /^(.{1,400}?\.[\w.-]+?)(?:[:-]\d+[:-]|:|$)/.exec(line)?.[1]
    if (start?.includes(' ') && isEnvPath(start)) found.add(start)
  }
  return [...found]
}
// The other files whose lines a text has, as a diff's heading, a line such as `=== scripts/a.sh ===` or a search names them.
export const filesNamed = (printed: string) => {
  const found = new Set<string>()
  for (const raw of printed.split(/\r?\n/)) {
    if (raw.length < 3 || raw.length > 1000 || found.size >= 40) continue
    const line = shownLine(raw), m = HEADING.exec(line), title = /^\s*[=*<>~_+#-]{1,20}\s+([\w.\/~@+-]+)/.exec(line)?.[1]
    for (const p of [...m && m[2]![0] !== '@' ? pathsOf(m[2]!, line.slice(m[0].length)) : [], title ?? '', searched(line)?.path ?? '']) if (p) found.add(p)
  }
  return [...found]
}
// The file each line a search printed names, before a `:` or a line number, or as the whole line; undefined past 40 of them.
export const filesPrinted = (printed: string) => {
  const files = new Set<string>()
  for (const line of printed.split(/\r?\n/)) {
    if (!line.trim() || line === '--') continue
    files.add(/^(.{1,400}?)(?::|-\d+-|$)/.exec(line)?.[1] ?? line)
    if (files.size > 40) return undefined
  }
  return [...files]
}
