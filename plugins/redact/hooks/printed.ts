import { ENV_NAME, envPathsIn, isEnvPath, isOtherFile, isPatch, isSurelyEnv, openAt } from './calls'
import { envValues, isEnvSecret, isSecretName, type EnvValue } from './env'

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
const OWN = /^(?:export\s+)?\d*[A-Za-z_][\w.-]*=/
// What a line can have before its key where a list has many on one: a number, the mark of a diff, a `#`. And such a key behind it, in
// any of the forms that dotenv reads. A blank there is a tab too as `cat -A` writes it, `^I`, and before a `=` as JSON does, `\t`. And where
// a key can start in a text.
const LEAD = '(?:\\d{1,9}[:\\t] ?)?(?:[+<>-] ?)?(?:#\\s{0,9})?', LED = `${LEAD}(?:export\\s+)?\\d{0,9}[A-Za-z_][\\w.-]*`, GAP = '(?:\\s|\\^I)', BLANK = '(?:\\s|\\^I|\\\\{1,8}t)', IS = `(?:${BLANK}*=|:${GAP})`, EDGE = '(?:(?<![\\w.\\\\])(?!(?<=\\^)I)|(?<=\\\\[nrt]|\\^I))'
// The same as dotenv reads it too, `KEY = value` and `KEY: value`: where the key starts, and the value. Code and YAML have such lines, so it
// counts only on one that is surely an env file's. What a program says of an error has them too, `rpc error: code = NotFound desc = …`,
// `gpg: key 3F2A…: public key` and `Trace ID: 3f2a…`, and so has a title, `old: KEY=value`. So one that is an ordinary word counts only where a
// line can start: behind what a tool puts there, the first word, or another key, in a list. And behind a `:` stands a text in quotes, or a
// single word that is no key itself, up to the end or the next key, but where the name alone says secret. What the shell itself says of a
// variable or a command is no value.
const LOOSE = new RegExp(`${EDGE}(?:export\\s+)?(\\d{0,9}[A-Za-z_][\\w.-]{0,200})(?:${BLANK}+=${BLANK}*|=${GAP}+|(:)${GAP}+)(?=\\S)`, 'g')
const [ALONE, WORD_ALONE] = [`(?:${GAP}|[,;|&\0]|\\\\[nrt]){1,9}`, `${GAP}{0,9}(?:[,;|&\0]|\\\\[nrt])${GAP}{0,9}`].map(by => new RegExp(`^(?:["'\`]|(?!${LED}${IS})\\S+?(?:${GAP}*$|${GAP}+#|${by}${LED}${IS}))`)) as [RegExp, RegExp]
const OF_SHELL = /^(?:unbound variable|parameter (?:not set|null or not set|not set or null)|read-?only variable|is read only|(?:command )?not found|no such file or directory|permission denied|is a directory|bad (?:substitution|variable name|array subscript)|(?:invalid|not a valid) (?:variable name|identifier|indirect expansion)|ambiguous redirect|integer expression expected)\s*$/i
const SHELL_SAYS = /^\s*(?:-?(?:\S{0,200}\/)?(?:ba|da|z|k|mk|a)?sh:(?: line)? ?\d+|(?!\S{0,300}\.env)\S{1,300}: line \d+): /
// more than one on a line with a blank between them, each with a single word behind it, or two in capitals where the first has that
const IS_WORD = '(?:\\s*=\\s*|:\\s+)\\S+', LED_CAPITAL = `${LEAD}(?:export\\s+)?\\d{0,9}[A-Z_][A-Z\\d_]*`
const LIST = new RegExp(`^\\s*(?:\\S+\\s+)?(?:(?:${LED}${IS_WORD}(?:\\s+|$)){2,}$|${LED_CAPITAL}${IS_WORD}\\s+${LED_CAPITAL}(?:\\s*=|:\\s))`)
// What a tool puts before a line is a file's name, a number or a time, in words of their own: `awk '{print FILENAME, FNR, $0}'`, `ts`.
const PUT_BEFORE = /^\s*(?:(?:(?![A-Za-z][\w-]{0,99}:\s)(?=\S{0,300}(?:[\d\/]|\.env))\S{1,300}|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec|[AP]M|UTC|GMT|[CEMP][ES]T|CEST)\s+){0,9}/
const looseOn = (line: string) => {
  const all = [...line.matchAll(LOOSE)], second = /^\s*(?:\S+\s+)?/.exec(line)![0].length, first = PUT_BEFORE.exec(line)![0].length, isOfShell = SHELL_SAYS.test(line)
  // whether a key stands before it, and where the value of that one starts
  let isList = all.length > 0 && (OWN.test(line.trimStart()) || LIST.test(line)), last = -1
  return all.flatMap(m => {
    const at = m.index, to = at + m[0].length, name = m[1]!, near = line.slice(Math.max(0, at - 40), at)
    const isStart = isList || at <= first || (at <= second && !(m[2] && /(?:^|\s)[A-Za-z]+\s+$/.test(near))) || /[^\s$]$|(?:[-#<>+|*!)\]]\s+|\t\s*)$/.test(near)
    const isCapital = /^[A-Z\d_]+$/.test(name), isWord = /^(?:[A-Z]?[a-z]+|[A-Z]+)$/.test(name), isParted = /[A-Za-z\d][_.][A-Za-z\d]/.test(name) || (isCapital && !isWord)
    const isKey = () => {
      if (!m[2]) return isStart || isCapital || isParted || isSecretName(name)
      if (isOfShell || (line.length - to < 60 && OF_SHELL.test(line.slice(to)))) return false
      if ((isStart || isParted) && (isList || isParted ? ALONE : WORD_ALONE).test(line.slice(to))) return true
      // `invalid token: …`
      if (isWord && !isCapital && !isStart) return false
      // any text can stand behind one that says secret, but where that is an ordinary word behind another, `Host key: …`
      return isSecretName(name) && (isParted || at <= first || (isList && isCapital) || (isStart && !/[A-Za-z]\S*\s+$/.test(near)) || (last >= 0 && at - last < 300 && /^\S+\s+$/.test(line.slice(last, at))) || ALONE.test(line.slice(to)))
    }
    if (!isKey()) return []
    isList = true
    last = to
    return [{ at, to }]
  })
}
// A key wherever it stands on a line: `echo "it was $(git show …)"` has text before the first, `paste -sd,` puts a comma between them,
// JSON a `\n`, and a patch has a line from above the change in `@@ -9,7 +9,7 @@ KEY=value`.
const ANY_KEY = new RegExp(`${EDGE}(?:export\\s+)?\\d{0,9}[A-Za-z_][\\w.-]{0,200}=(?=\\S)`, 'g')
const CAPITAL = /^(?:export\s+)?\d*[A-Z][A-Z0-9_]*=/, LOOSE_CAPITAL = new RegExp(`^(?:export\\s+)?\\d*[A-Z][A-Z0-9_]*${IS}`)
// The next key in capitals behind a value, where a blank, a `,` or a `|` parts the two: one that is written in the same way, as
// `correct horse PS: battery` is a password too.
const [KEY_AFTER, IS_AFTER, COLON_AFTER, LOOSE_AFTER] = ['=', `${BLANK}*=`, `:${GAP}`, IS].map(is => new RegExp(`(?<!User)[\\s,|]\\s?${LEAD}(?:export\\s+)?\\d{0,9}[A-Z][A-Z0-9_]*${is}`, 'g')) as [RegExp, RegExp, RegExp, RegExp]
// where the quotes of a value close, -1 where nothing closes them
const shutAt = (line: string, from: number) => { let to = from; do to = line.indexOf(line[from]!, to + 1); while (to > 0 && line[to - 1] === '\\'); return to }
// Whether a value can end where another key follows: not in its quotes, and in JSON only behind a bracket.
const CLOSED = /[}\]][\s\\"'`,;|&]{0,8}$/
const isShut = (text: string, to: number) => /^["'`]/.test(text) ? to > shutAt(text, 0) : !/^[{[]/.test(text) || CLOSED.test(text.slice(Math.max(0, to - 9), to))
// all that can be a value, with the `-D` of each option where it is a list of them
const upToNext = (text: string, by = KEY_AFTER) => { for (const m of text.matchAll(by)) if (isShut(text, m.index) && !(/^[-$]/.test(text) && /^[\s,|]\s?-D/.test(m[0]))) return text.slice(0, m.index).trimEnd(); return text }
// A connection string, which has keys of its own: `Server=db;User Id=sa;Password=…`, `host=db user=app password=…`.
const PARAM = '(?:host(?:addr)?|port|dbname|user|password|passfile|service|options|ssl\\w+|connect_timeout|application_name|client_encoding|target_session_attrs)='
const CONNECTION = new RegExp(`^[A-Za-z][\\w ]*=(?:\\{[^}]*\\}|[^;\\s\\\\=]+)(?:;[A-Za-z][\\w ]*=(?:\\{[^}]*\\}|[^;\\s\\\\]*))+|^${PARAM}[^\\s\\\\]*(?: +${PARAM}(?:'[^']*'|[^\\s\\\\]*))+`, 'i')
// A text without the quote that closes the line it is on, where that is one of a list, and the comma or the like behind it: not the `;` of
// `&quot;`. Of nine characters at most, as some engines take the square of a long run of them.
const unclosed = (text: string) => text.replace(/\\{0,8}["'`][\s\\,;|&]{0,9}$/, '')
// what parts a value from the next key at the end of a text
const PARTED = new RegExp(`(?:[\\s,|&]|(?<!&#?\\w{1,6});)${LEAD}$`)
// The texts that the value of a key can be on a line with many of them, as `paste` makes one. All that follows it can be its value to a
// dotenv reader, but that is the rest of the list, which kept with each key is too much for one vault: it grows with the square of the
// list. So a value ends where the next key starts, before what parts the two: the same stands before a tenth of the keys at least, so the
// `$x=` in a password is no key. Behind a key in capitals also where the next such starts, as options and the query of a URL have others,
// and where the next starts that is written as a tenth of the keys are, `KEY=`, `KEY = ` or `KEY: `.
const SIGN = new RegExp(`^(?:export\\s+)?[\\w.-]+(${BLANK}*=|:)`)
const textsOn = (line: string, starts: readonly number[]) => {
  const enough = (all: readonly string[]) => { const count = new Map<string, number>(); for (const x of all) count.set(x, (count.get(x) ?? 0) + 1); return all.map(x => count.get(x)! >= Math.max(2, starts.length / 10)) }
  const heads = starts.map(at => line.slice(at, at + 300)), apart = starts.map(i => /(?:\^@|&#\d+;|[\s\S]|^)$/.exec(line.slice(Math.max(0, i - 6), i))![0]), isApart = enough(apart), isUsual = enough(heads.map(h => SIGN.exec(h)?.[1]?.replace(/^.+=/, ' =') ?? ''))
  const ends = [...starts.flatMap((at, n) => isApart[n] ? [{ at: at - apart[n]!.length, by: apart[n]!, isCapital: LOOSE_CAPITAL.test(heads[n]!), isUsual: isUsual[n]! }] : []), { at: line.length, by: '', isCapital: true, isUsual: true }]
  // from each of them on, the first that JSON can end at, if any does, the first with a usual key, and the first with one in capitals
  const firstOf = (is: (end: typeof ends[number]) => boolean) => { const all: number[] = []; for (let i = ends.length - 1, at = -1; i >= 0; i--) { if (is(ends[i]!)) at = i; all[i] = at } return all }
  const closed = firstOf(e => CLOSED.test(line.slice(Math.max(0, e.at - 9), e.at))), usual = firstOf(e => e.isUsual), capital = firstOf(e => e.isUsual && e.isCapital)
  let next = 0
  return (from: number, isCapital: boolean) => {
    while (ends[next]!.at < from) next++
    let i = /[{[]/.test(line[from] ?? '') && closed[next]! >= 0 ? closed[next]! : next
    if (/["'`]/.test(line[from] ?? '')) for (const shut = shutAt(line, from); i < ends.length - 1 && ends[i]!.at <= shut;) i++
    const far = (isCapital ? capital : usual)[i]!
    // without what else stands there: the quotes around a line in a list of them, a comma, a blank
    const texts = [...new Set([i, far])].map(e => { const { at, by } = ends[e]!, text = line.slice(from, at); return (/["'`]/.test(by) ? unclosed(text) : (text + by).replace(PARTED, '').slice(0, text.length)).replace(/(?:\\[nrt]|[\s\\,|&]|(?<!&#?\w{1,6});){1,9}$/, '') })
    return [...texts, ...CONNECTION.exec(line.slice(from, from + 600))?.slice(0, 1) ?? []]
  }
}
// The first key of a line with its value, where more stands behind that: text, or another key behind a `,`, a `;` or a `|`. In a URL a `;`
// parts nothing.
const KEY_IS = '[A-Za-z_][\\w.-]*=', IS_URL = '(?=[^\\s,;|]*://)'
const VALUE = new RegExp(`^(?:export\\s+)?${KEY_IS}(?:"(?:[^"\\\\]|\\\\.)*"|'[^']*'|${IS_URL}\\S*?(?=\\s|[,|]\\s*${KEY_IS})|(?!["']|${IS_URL})\\S*?)(?=\\s+[^\\s#]|[,;|]\\s*${KEY_IS})`), NEXT_KEY = new RegExp(`[\\s,;|]${KEY_IS}[^\\s=]`)
const SERVER = /(?:^|;)(?:server|host|data source|driver|endpoint|account\w*|user id|uid|pwd|password)=/i
// whether a text is a connection string and no more: one parted by a `;` has a key that says so
const isConnection = (text: string) => { const m = CONNECTION.exec(text)?.[0]; return !!m && /^[\s;]*$/.test(text.slice(m.length)) && (!m.includes(';') || SERVER.test(m)) }
// whether a text is one bracket with all that is in it, as JSON is, and not two with more between them
const isBracket = (text: string) => {
  if (!/^[{[]/.test(text)) return false
  let deep = 0, isQuoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === '\\') i++
    else if (c === '"') isQuoted = !isQuoted
    else if (isQuoted) continue
    else if (c === '{' || c === '[') deep++
    else if ((c === '}' || c === ']') && !--deep) return i === text.length - 1
  }
  return false
}
// What the text behind that value tells, as an env file has quotes around a value with a blank in it: with another key the line is a
// log's, `level=info msg=…`, and else it can be either's, as `level=info started` and `title=My shop` are. Options, JSON, a way to log in
// and a connection string are a value.
const readsAs = (line: string): 'log' | 'either' | undefined => {
  const to = VALUE.exec(line)?.[0].length
  if (to === undefined) return undefined
  // without the end of a line as `cat -A` shows it
  const all = line.trimEnd().replace(/(?:\^M)?\$$/, ''), value = all.slice(all.indexOf('=') + 1)
  if (/^(?:bearer|basic|token)\s+\S+$/i.test(value) || isBracket(value) || isConnection(all) || isConnection(value)) return undefined
  return NEXT_KEY.test(all.slice(to)) ? 'log' : /^--?[A-Za-z]/.test(value) ? undefined : 'either'
}
// Whether a text looks like an env file's as a whole: half its lines are comments or have a key in front, and one of these at least can
// be no log's. That has the same key on line after line too, and an env file only one for a secret, as in all that git knows of it.
const isEnvText = (lines: readonly string[]) => {
  const seen = new Map<string, number>()
  let own = 0, either = 0
  for (const line of lines) {
    const key = /^(?:export\s+)?(\d*[A-Za-z_][\w.-]*)=/.exec(line)?.[1]
    if (key === undefined || CAPITAL.test(line)) { if (key !== undefined || line[0] === '#') own++; continue }
    const kind = readsAs(line), times = (seen.get(key) ?? 0) + 1
    seen.set(key, times)
    if (kind === 'log') continue
    if ((!kind && times <= 3) || isSecretName(key)) own++
    else if (times <= 3) either++
  }
  return own > 0 && (own + either) * 2 >= lines.length
}
// A value without quotes, where other text can go on right behind it: up to a blank (`cat -A` has a tab as `^I`, and what ends a line on
// Windows as `^M`), a NUL, a quote, a tag or an escape, or to a separator with another key behind it, also one with the mark of a diff,
// a number or a `#` before it, and without what closes a sentence, a bracket or a change in `--word-diff`. Behind a quote that JSON or
// HTML escapes, up to the next.
const ESCAPED = /^(\\+["']|&(?:quot|apos|#\d+);)([\s\S]+?)\1/
const UP_TO = new RegExp(`^[^\\s"'\`<\\\\\0]*?(?=[\\s"'\`<\\\\\0]|\\^[IM]|&(?:[a-z]+|#\\w+);|[,;|&]${LED}${IS}|$)`)
// Also up to the next key in capitals, whatever parts the two. That has a value of its own: the end of a text in base64 is none, as in
// `/Q==` and `/QUJD="}`.
const NEXT = /(?:\^@|[^\w.\\])[A-Z][A-Z0-9_]{0,200}=(?=(?:["'`]|&(?:quot|apos|#\d+);)?[\w$\/.+~@%#*!^?{[(<-])/
const cuts = (text: string): string[] => {
  const inner = ESCAPED.exec(text)?.[2]
  if (inner) return [inner]
  const all = UP_TO.exec(text)![0], next = text.search(NEXT)
  return [all, ...next > 0 && next < all.length ? [all.slice(0, next)] : []].flatMap(x => [x, x.replace(/(?:[.,:;!?)\]}>|$]|-\]|\+\}){1,9}$/, '')])
}
const PATH_END = /^"?[:-](?:\d+[:-])?(?:export\s+)?[A-Za-z_][\w.-]*=/
const PATH_BEFORE = /^(.{1,400}?)([:-])(?:\d+\2)?[ \t]*(?=(?:export\s+)?\d*[A-Za-z_][\w.-]*=)/
// an env file's alone, before a key that is written as in LOOSE
const ENV_BEFORE = new RegExp(`^(.{0,400}?${ENV_NAME.source}"?)([:-])(?:\\d+\\2)?[ \\t]*(?=(?:export\\s+)?\\d{0,9}[A-Za-z_][\\w.-]{0,200}(?:\\s+=|:\\s))`, 'i')
const beforeKey = (line: string, isLoose: boolean) => { const m = PATH_BEFORE.exec(line); return (isLoose && !(m && isEnvPath(unquoted(m[1]!))) ? ENV_BEFORE.exec(line) : undefined) ?? m }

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
// the part that a line of both sides is in
const eitherOf = (sides: readonly Part[]): Part => sides.find(p => p.env) ?? sides.find(p => !p.isOther) ?? sides[0]!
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
  // The top of another file's diff, also where the one before it was cut off. One line of the top is enough where it names an env file as git does,
  // `--- a/x/.env`: a filter can have taken the others, and some of the lines of the hunk before it.
  const isTop = (i: number) => {
    const m = HEADING.exec(raw[i]!), to = m?.[1] ?? '', kind = m?.[2] ?? '', text = raw[i]!.slice(m?.[0].length ?? 0)
    return kind === 'diff --git ' ? GIT_PATHS.test(text) : (kind === '--- ' && at(i + 1, to).startsWith('+++ ') && at(i + 2, to).startsWith('@@ -')) || (/^(?:---|\+\+\+) $/.test(kind) && /^"?[ab]\//.test(text) && pathsOf(kind, text).some(p => isEnvPath(p)))
  }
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
        return { line: text, part: eitherOf(sides), isSure: isWhole || !!eitherOf(sides).env }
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
    // a file that is on one side alone has no line of both
    if (by === 'diff') { const part = mark === '-' ? sides[0]! : mark === '+' ? sides.at(-1)! : sides.some(p => p.isNone) ? {} : eitherOf(sides); return { line, part, isSure: !!part.env || (isCounted && isWhole) } }
    line = shownLine(full)
    isTitle = false
    isBlock &&= /^\s*#/.test(line) || OWN.test(bareLine(line, false).trimStart()) || looseOn(line)[0]?.at === line.search(/\S/)
    return { line, part: sides[0]!, isSure: isBlock && !sides[0]!.isOther }
  })
}
// Whether a line can have a secret in it. No value of fewer than eight characters is one, but for a path, an address, and a name with a
// password behind it.
const canHold = (line: string) => { const at = line.indexOf('='); return at >= 0 && (line.length - at > 8 || /[\/:@]/.test(line.slice(at))) }
// the same for one that can have a key as in LOOSE, also behind the mark that one in red or green has
const canHoldLoose = (line: string) => canHold(line) || /[\w.\-\]}](?:\s+=|:)\s*\S{4}/.test(line)
// a line without its number, and without the mark of a diff
const bareLine = (line: string, isDiff: boolean) => { const rest = line.replace(/^\s*\d+(?:: |[:-])/, ''); return isDiff || !OWN.test(rest.trimStart()) ? rest.replace(/^\s*[+<>-] ?/, '') : rest }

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
// `isKept`: whether a file has what such a call printed, so that its name says nothing of whose line it is. `onCut`: called where there
// is more than is read.
export type From = { whole?: string; isSure?: boolean; isLikely?: boolean; isAny?: boolean; isRun?: boolean; isHere?: (path: string) => boolean; isKept?: (path: string) => boolean; onCut?: () => void }
export const printedValues = (printed: string, from: From, stringsIn: (v: unknown) => string[]) => {
  const { whole, isSure = false, isLikely = false, isAny = false, isRun = false, isHere = () => false, isKept = isPatch, onCut } = from, found: (EnvValue & { file: string; line?: string; isSure: boolean; isWide?: boolean })[] = []
  // `left`: how much more to read behind other text, where each key is read with what follows it: some 40,000 keys, or fewer that much
  // follows. The first key of a line is read all the same, of 40,000 lines (`firsts`). `wide`: how many values there go on behind a blank.
  let texts = [printed], left = 8_000_000, firsts = 40_000, wide = 0
  if (/^\s*[[{"]/.test(printed)) try { texts = stringsIn(JSON.parse(printed)) } catch {}
  const isLoose = (whole !== undefined && (isSure || isLikely)) || printed.search(ENV_NAME) >= 0, holds = isLoose ? canHoldLoose : canHold
  const named = whole === undefined && isRun ? texts.map(t => namedIn(t, isHere)).find(p => p !== undefined) : undefined, rest = whole ?? named ?? (isAny ? ELSEWHERE : undefined)
  for (const s of texts) {
    // No line of an env file is longer than 20,000 characters. One of a commit in JSON is, which `head -c` can have cut off, or of a
    // file on one line: its parts then.
    const lines = s.split(/\r?\n/).flatMap(l => l.length <= 20_000 ? [l] : l.split(/\\n|\s+/).filter(canHold)).map(codesOf)
    if (!lines.some(holds)) continue
    const raw = lines.map(uncoloured), shown = raw.filter(l => l.trim() && l.length <= 20_000).flatMap(l => byWord(shownLine(l)))
    const isFile = isEnvText(shown.map(l => bareLine(l, false)))
    for (const [i, at] of placesOf(raw, lines.some(l => l.includes('\x1b[')) || raw.some(l => l.length <= 20_000 && byWord(l).length > 1), isRun, isHere, isKept).entries()) {
      if (!at || at.line.length > 20_000 || !holds(at.line)) continue
      const isIn = at.part.env !== undefined, whose = at.part.env ?? (at.part.isOther && at.isSure ? undefined : rest ?? (at.part.isUnnamed ? ELSEWHERE : undefined))
      for (const line of versionsOf(at.line, lines[i]!.includes('\x1b['))) {
        const bare = bareLine(line, isIn), before = OWN.test(bare.trimStart()) ? null : beforeKey(line, isLoose), path = unquoted(before?.[1] ?? '')
        // the file is named before the line, or has the part it is in
        const isNamed = isEnvPath(path), own = isNamed ? line.slice(before![0].length) : bare, isOwn = OWN.test(own.trimStart()), other = isNamed ? undefined : searched(line), file = isNamed ? path : other?.isPlaced && !isKept(other.path) ? undefined : whose, part = isNamed ? { env: path } : at.part
        const isIts = isNamed || (isIn && at.isSure), isKnown = isIts || (whole !== undefined && (isSure || (!part.isOther && isLikely && isFile) || (!!part.isGiven && at.isSure)))
        if (file === undefined) continue
        const isRead = part.env !== undefined || (!part.isOther && (isKnown || (isFile && readsAs(own.trimStart()) !== 'log')))
        // the key that the line starts with, and any other
        const loose = isKnown && (left >= 0 || !isOwn) ? looseOn(own) : [], begins = new Map(loose.map(x => [x.at, x.to])), first = isOwn ? own.search(/\S/) : loose[0]?.at ?? -1, starts = [...new Set([...first >= 0 ? [first] : [], ...left < 0 ? [] : [...[...own.matchAll(ANY_KEY)].map(m => m.index), ...begins.keys()].sort((a, b) => a - b)])], textsOf = starts.length > (own.length > 4000 ? 2 : 10) ? textsOn(own, starts) : undefined
        for (const start of starts) {
          const begin = begins.get(start) ?? own.indexOf('=', start) + 1, name = own.slice(start, begin).replace(/\^I|\\+t/g, '\t'), isCapital = LOOSE_CAPITAL.test(name)
          if (!isRead && !isCapital) continue
          // what follows the key: no more than it takes, but never up to the middle of a value
          const more = textsOf || start === first ? -1 : own.slice(start + 4000).search(/\s/), all = textsOf ? '' : own.slice(begin, more < 0 ? undefined : start + 4000 + more)
          // One that is written otherwise than `KEY=value` ends at the next only in a list of more than two. Where one follows that is written in
          // another way, it can be a part of the value or the next key: both are known.
          const by = !begins.has(start) ? KEY_AFTER : starts.length < 3 ? undefined : name.includes('=') ? IS_AFTER : COLON_AFTER
          const mine = textsOf ? textsOf(begin, isCapital) : [...new Set([by ? upToNext(all, by) : all, ...loose.length ? [upToNext(all, LOOSE_AFTER)] : []])].map(t => /["'`]/.test(own[start - 1] ?? '') ? unclosed(t) : t)
          if (start === first ? --firsts < 0 : (left -= mine.reduce((n, t) => n + 10 * Math.max(0, t.length - 200), textsOf ? 200 : 100)) < 0) { onCut?.(); break }
          const read = mine.flatMap(t => envValues(name + t, 1)), values: typeof found = [], text = (name + (textsOf ? mine[1] ?? mine[0]! : all)).trim()
          const put = (x: EnvValue, value: string, isWide = false) => { if (value && !values.some(y => y.value === value)) values.push({ ...x, value, file, isSure: isKnown, line: isIts ? undefined : text, ...isWide && { isWide } }) }
          // Behind other text that may be no env file's, a value ends with its quotes or at a blank, as in `run: CI_TOKEN=… make`, but where
          // what follows that looks secret too: `KEY=Bearer …`, a connection string. Not more than twenty times: a log has such a text on
          // each line.
          const inner = /["'`]/.test(own[begin] ?? '') ? shutAt(mine[0]!, 0) - 1 : 0
          for (const x of read) {
            const blank = start === first || isKnown || x.value.length <= inner ? -1 : x.value.search(/\s/)
            if (blank < 0) put(x, x.value)
            else if (wide <= 20 && left > 200 && (left -= 200) && isEnvSecret('X', x.value.slice(blank))) { put(x, x.value, true); wide++ }
          }
          if (read[0]) for (const value of cuts(mine[0]!)) put({ key: read[0].key, value }, value)
          found.push(...values)
        }
      }
    }
  }
  return wide > 20 ? found.filter(x => !x.isWide) : found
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
