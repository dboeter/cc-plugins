import { ENV_FILE, TEMPLATE } from './env'
import { commandsIn, type Command } from './words'

// What a call can have read, told from its text alone: the files and folders a shell command names or looks through, the env
// files a text names or a command prints, and how near it came to redact's store. What was printed of them is in printed.ts,
// and redact.tsx asks the file system for the rest.

// ---- Paths, with / throughout

const nameOf = (path: string) => path.replace(/^.*[\\/]/, ''), programOf = (path: string) => nameOf(path).replace(/\.exe$/i, '')
// A path as seen from a folder, its `.` and `..` worked out. A backslash parts folders on Windows alone, where a drive says so.
export const join = (folder: string, path: string) => {
  const isAlone = /^(?:\/|[A-Za-z]:[\\/])/.test(path), all = isAlone ? path : `${folder}/${path}`, drive = /^[A-Za-z]:/.exec(all)?.[0] ?? '', parts: string[] = []
  for (const x of all.slice(drive.length).split(drive ? /[\\/]+/ : /\/+/)) if (x === '..') parts.pop(); else if (x && x !== '.') parts.push(x)
  return `${drive}/${parts.join('/')}`
}
// The folder a path is in. The top, `/` or a drive's, is in itself.
export const parent = (path: string) => { const up = path.replace(/\/[^/]*$/, ''); return /^(?:[A-Za-z]:)?$/.test(up) ? `${up}/` : up }
// whether a path is this folder or in it
const holds = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
// Where a path leaves open what it names: at a glob, braces, a variable or a substitution. -1 when it does not.
export const openAt = (path: string) => path.search(/[*?[{$`]/)
// the folder a path is in, as far as it says
export const folderOf = (path: string) => { const at = openAt(path); return parent(at < 0 ? path : path.slice(0, at)) }

// ---- The paths a shell command can get to

// What the variables of a command hold: one can hold several, as in a loop.
export type Values = ReadonlyMap<string, readonly string[]>
const MANY = 50
// A word with each `{a,b}` in it written out, the inner ones first. Cut short at every step: each doubles them, and a list in
// JSON has a great many.
const GROUP = /(?<!\$)\{([^{},]*,[^{}]*)\}/g
const braced = (word: string): string[] => {
  let all = [word]
  for (let left = 4; left && all.some(w => w.search(GROUP) >= 0); left--) all = all.flatMap(w => {
    let done = [''], at = 0
    for (const m of w.matchAll(GROUP)) {
      const text = w.slice(at, m.index)
      done = done.flatMap(d => m[1]!.split(',').slice(0, MANY).map(x => d + text + x)).slice(0, MANY)
      at = m.index + m[0].length
    }
    return done.map(d => d + w.slice(at))
  }).slice(0, MANY)
  return all
}
// What `${x#*:}`, `${x%/*}`, `${x/old/new}` and `${x:4}` make of a value, by what stands behind the name there. One whose pattern has more than a
// single `*` in it leaves the value as it is.
const cutBy = (value: string, by: string): string => {
  const [, kind = '', rest = ''] = /^(##?|%%?|\/{1,2}|:)(.*)$/s.exec(by.replace(/["']/g, '')) ?? []
  if (kind === ':') {
    const [at = 0, count] = rest.split(':').map(Number), from = at < 0 ? value.length + at : at
    return from < 0 ? '' : count === undefined ? value.slice(from) : Number.isNaN(count) ? value : value.slice(from, count < 0 ? count : from + count)
  }
  const [glob = '', ...to] = kind[0] === '/' ? rest.split('/') : [rest], [head = '', tail, ...more] = glob.split('*'), isLong = kind.length > 1
  if (!glob || more.length || /[?[]/.test(glob)) return value
  // without a `*` it is a text that stands there or does not
  if (tail === undefined) return kind[0] === '#' ? value.startsWith(head) ? value.slice(head.length) : value : kind[0] === '%' ? value.endsWith(head) ? value.slice(0, -head.length) : value : isLong ? value.split(head).join(to.join('/')) : value.replace(head, () => to.join('/'))
  if (kind[0] === '#') { const at = isLong ? value.lastIndexOf(tail) : value.indexOf(tail, head.length); return value.startsWith(head) && at >= head.length ? value.slice(at + tail.length) : value }
  const before = value.slice(0, value.length - tail.length), at = kind === '%' ? before.lastIndexOf(head) : value.indexOf(head), end = value.lastIndexOf(tail)
  if (kind[0] === '%') return value.endsWith(tail) && at >= 0 && at <= before.length - head.length ? value.slice(0, at) : value
  return at >= 0 && end >= at + head.length ? value.slice(0, at) + to.join('/') + value.slice(end + tail.length) : value
}
// Every reading of a word: `~` and the variables that are known filled in, its braces written out.
export const readings = (word: string, vars: Values): string[] => {
  let all = word.length > 2000 || !word.includes('{') ? [word] : braced(word)
  if (/^~(?=[\\/]|$)/.test(word)) all = all.map(w => (vars.get('HOME')?.[0] ?? '~') + w.slice(1))
  // a variable at a time, and what one holds is not read again
  const VAR = /\$(?:(\w+|[@*])|\{(\w+|[@*])(?:\[[^\]{}]*\])?(?::?[-=]([^{}]*)|([#%\/][^{}]*|: *-?\d[^{}]*))?\})/
  return all.flatMap(w => {
    let done = [['', w]]
    for (let left = 8; left && done.some(([, rest]) => VAR.test(rest!)); left--) done = done.flatMap(([head, rest]) => {
      const m = VAR.exec(rest!)
      if (!m) return [[head!, rest!]]
      const to = rest!.slice(m.index + m[0].length), before = head! + rest!.slice(0, m.index), held = vars.get(m[1] ?? m[2]!), by = m[4]
      // what is taken off one that is not known is no part of a name: `${f%.env}.sh`
      return (held ? held.map(v => by ? cutBy(v, by) : v || (m[3] ?? '')) : [m[3] ?? (by && /[#%]/.test(by[0]!) ? `\${${m[2]}}` : m[0])]).map(v => [before + v, to])
    }).slice(0, MANY)
    return done.map(([head, rest]) => head! + rest!)
  }).slice(0, MANY)
}
// What a command says of where it is, `$(pwd)` and the top of its repository, written out.
export const placed = (command: string, cwd: string, root: string) => command.replace(/\$\(\s*(?:pwd(?: -P)?|(git rev-parse --show-toplevel))\s*\)|`(?:pwd|(git rev-parse --show-toplevel))`/g, (_, a, b) => a ?? b ? root : cwd)
// Every word of a command that can be a path, the folders it moves to or works in one after another, each with its other
// readings, and what its variables hold in the end.
export const pathsIn = (command: string, known: Values, depth = 0): { paths: string[]; moves: string[][]; vars: Map<string, readonly string[]> } => {
  const vars = new Map(known), paths = new Set<string>(), moves: string[][] = []
  const set = (name: string, values: readonly string[]) => { if (values.every(v => v.length < 500)) vars.set(name, values.slice(0, MANY)) }
  for (const { words, into, fed } of commandsIn(command)) {
    [...words, ...into, ...fed].forEach((raw, i) => {
      // `${x:=…}` gives it to one that has none
      if (raw.includes('=')) for (const [, name, text] of raw.matchAll(/\$\{(\w+):?=([^{}]*)\}/g)) if (!vars.get(name!)?.[0]) set(name!, readings(text!, vars))
      const all = readings(raw, vars), before = i < words.length ? words[i - 1] ?? '' : '', own = /^([A-Za-z_]\w*)(\+?)=/.exec(raw)
      if (own) { const to = readings(raw.slice(own[0].length), vars); set(own[1]!, own[2] ? (vars.get(own[1]!) ?? ['']).slice(0, Math.ceil(MANY / to.length)).flatMap(v => to.map(x => v + x)) : to) }
      if (/^(?:-C|--(?:cwd|prefix|directory|dir|chdir|project-directory))$/.test(before)) moves.push(all)
      else if (/^--(?:cwd|prefix|directory|dir|chdir|project-directory)=/.test(raw)) moves.push(all.map(w => w.replace(/^[^=]*=/, '')))
      // `cd -- apps/web` too
      if (/^(?:cd|pushd)$/.test(raw)) { const to = words.slice(i + 1, i + 5).find(w => !/^-./.test(w)); if (to !== undefined && to !== '-') moves.push(readings(to, vars)) }
      for (const w of all) {
        const path = w.replace(/^(?:--?[\w-]+|[A-Za-z_]\w*)=/, '')
        if (path && !path.startsWith('-') && path.length < 500) paths.add(path)
        // a command handed to another shell of this machine
        if (depth < 2 && /\s/.test(w) && (/^-\w*c$/.test(before) || words[0] === 'eval')) { const x = pathsIn(w, vars, depth + 1); for (const p of x.paths) paths.add(p); moves.push(...x.moves) }
      }
    })
    // `then for f in …`, `{ for f in …` and `function f { for f in …` too
    const loop = words.slice(words.findIndex((w, i) => !/^(?:\{|do|then|else|!|time|function)$/.test(w) && words[i - 1] !== 'function'))
    if (loop[0] === 'for' && loop[2] === 'in') set(loop[1]!, loop.slice(3).flatMap(w => readings(w, vars)))
    if (words[0] === 'cd' && words.length === 1) moves.push(readings('~', vars))
  }
  return { paths: [...paths], moves, vars }
}
// The folders a command can work in: the session's, and each it moves to, from there or from where the last move went.
export const basesOf = (cwd: string, moves: readonly (readonly string[])[]) => {
  const all = new Set([join(cwd, '.')])
  let at = [join(cwd, '.')]
  for (const to of moves.slice(0, 20)) {
    at = at.flatMap(from => to.map(m => join(from, m))).slice(0, MANY)
    for (const b of [...at, ...to.map(m => join(cwd, m))]) all.add(b)
  }
  return [...all].slice(0, 200)
}
// Whether a command prints files it does not name. `walks`: it looks through the folders it names, or the one it works in.
// `picks`: it works the names out as it runs, behind `xargs` or `read`, in a substitution or by a variable, but for one whose
// value the command says itself: `paths` has its words with those filled in.
const WALKS = /(?:^|[\s;&|(`])(?:(?:find|fd|fdfind|tar|rsync|rg|ag|ack|git\s+(?:-\S+\s+)*grep)\s|[ezf]?grep\s(?:[^|;&]{0,500}?\s)?-(?:-recursive|[A-Za-z]*[rR])(?=[A-Za-z\s]|$))|\*\*\//
const PICKS = /(?:^|[\s;&|(`])(?:(?:xargs|read|mapfile|readarray)\s|(?:cat|tac|nl|head|tail|less|more|bat|batcat|sed|g?awk|cut|sort|[ezf]?grep|strings|jq)\s[^|;&\n]{0,500}(?:\$\(|`|(\$\{?[A-Za-z_])))/g
export const looksThrough = (command: string, paths?: readonly string[]): 'walks' | 'picks' | undefined => {
  const isPicking = [...command.matchAll(PICKS)].some(m => m[1] === undefined || !paths || paths.some(p => /[$`]/.test(p)))
  return isPicking ? 'picks' : WALKS.test(command) ? 'walks' : undefined
}
// Whether a command may take a file away, or put another in its place, before it ends. `mayLose`: whether it can be this file: git and
// a patch take any, and `rm` what it is given, with all that is in it.
const LOSES = /(?:^|[\s;&|(`'"\/])(?:rm|mv|unlink|shred|trash)\s([^;&|\n]*)/g, LOSES_ANY = /(?:^|[\s;&|(`'"\/])(?:patch\s|git(?:[ \t]|\\\n)+(?:[^\s;&|]+(?:[ \t]|\\\n)+){0,6}?(?:checkout|switch|stash|clean|reset|restore|revert|apply|am|cherry-pick|bisect|rm|mv|worktree)\b)|\s-delete\b/
export const removes = (command: string) => command.search(LOSES) >= 0 || LOSES_ANY.test(command)
export const mayLose = (command: string, vars: Values, folders: readonly string[]) => {
  const isAny = LOSES_ANY.test(command), lost = [...command.matchAll(LOSES)].flatMap(m => m[1]!.split(/[\s'"`()]+/)).flatMap(w => readings(w, vars)).filter(w => /^[^-$]/.test(w)).slice(0, MANY).map(w => openAt(w) < 0 ? w : folderOf(w))
  return (path: string) => isAny || folders.some(b => lost.some(w => holds(join(b, w), join(b, path))))
}
// Whether a command writes what it finds to a file rather than print it: not its errors (`2>`), nor to another output (`>&2`).
export const savesOutput = (command: string) => /(?<![>=-]|\$\d|(?:^|[\s;&|(])2)>{1,2}(?!>|&[\d-]|\s*\/dev\/null)|\btee\s/.test(command)
// whether a glob for one name fits a name
export const fitsGlob = (glob: string, name: string) =>
  (name[0] !== '.' || glob[0] === '.') && (glob.split('*').length > 6 || new RegExp(`^${glob.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\[[^\]]*\]?/g, '.').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`).test(name))
// Whether the last part of a path is a glob that an env file's name fits, as `config/*` prints a `prod.env` there.
export const mayBeEnv = (path: string) => { const last = nameOf(path); return /[*?[]/.test(last) && ['prod.env', '.env', '.env.local', '.envrc', '.dev.vars', '.flaskenv'].some(n => fitsGlob(last, n)) }

// ---- Env files a text names

// Whether a path is an env file's, and no template's. A name that starts with no dot can be code too (`this.env`): `isDotted`
// tells them apart, and a caller looks whether such a file is there.
export const isEnvPath = (path: string) => { const n = nameOf(path); return ENV_FILE.test(n) && !TEMPLATE.test(n) }
export const isDotted = (path: string) => /^[{,]*\./.test(nameOf(path))
export const ENV_NAME = /\.(?:env(?:rc)?|dev\.vars|flaskenv)(?![A-Za-z0-9])(?:\.[\w-]+)*/gi
// Whether an env file's name in a text can be nothing else: with no dot in front and no folder, as in `process.env`, it is one
// only where such a file is there.
export const isSurelyEnv = (path: string) => openAt(path) >= 0 || isDotted(path) || path.includes('/')
// The paths out of the folder a call works in that code names in quotes: `Path('/srv/app')`, `'../other'`.
export const quotedPaths = (text: string, vars: Values): string[] =>
  [...text.matchAll(/(['"`])((?:~|\.\.)?(?:\/[^'"`\n]{0,300})?)\1/g)].map(m => m[2]!).filter(p => p.length > 1).slice(0, 40).flatMap(p => readings(p, vars))
// what no path holds outside quotes
const STOP = /[\s'"`()<>|;&=]/
// The env files a text names, in code, a command or a sentence: each back to where a path can start, to the quote around it,
// and what follows the last `:`, `@` or `,` of `HEAD~1:…`, `-d @…` and `{.env,.env.local}`. Too many rather than too few, as
// only a folder that has env files is read for one.
export const envPathsIn = (text: string, vars: Values = new Map()): string[] => {
  const found = new Set<string>()
  const take = (path: string) => { for (const p of readings(path, vars)) for (const x of [p, p.replace(/^.*[:@,]/s, '')]) if (x.length < 500 && isEnvPath(x) && (x.includes('{') || !x.includes('}'))) found.add(x) }
  let left = 300
  for (const m of text.matchAll(ENV_NAME)) {
    if (!left--) break
    const end = m.index + m[0].length, first = Math.max(0, m.index - 300)
    let from = m.index
    while (from > first && (!STOP.test(text[from - 1]!) || (/[ \t]/.test(text[from - 1]!) && text[from - 2] === '\\'))) from--
    take(text.slice(from, end).replace(/\\([ \t])/g, '$1'))
    const line = text.slice(Math.max(first, text.lastIndexOf('\n', m.index) + 1), m.index), quote = Math.max(line.lastIndexOf('"'), line.lastIndexOf("'"))
    if (quote >= 0) take(line.slice(quote + 1) + m[0])
    // a path by itself, with a blank in it
    if (end === text.length && !text.includes('\n') && /^(?:[\\/~.]|[A-Za-z]:)/.test(text)) take(text)
  }
  return [...found]
}

// ---- Which env file a command prints that redact can't read itself

// what may stand before the command a simple one runs: an assignment, a word of the shell's, a command that runs another
const BEFORE = /^(?:[A-Za-z_]\w*\+?=[\s\S]*|if|then|else|elif|do|while|until|!|\{|time|command|builtin|exec|nohup|env|sudo|doas|nice|stdbuf|xargs|watch|timeout|unbuffer)$/
// the options of these that take the next word, alone or behind others in one word: `sudo -u app`, `sudo -iu app`
const TAKES: Record<string, RegExp> = {
  sudo: /^-(?:(?![CDRTUghprtu])\w)*[CDRTUghprtu]$|^--(?:close-from|chdir|chroot|command-timeout|other-user|group|host|prompt|role|type|user)$/, doas: /^-(?:(?![Cau])\w)*[Cau]$/, env: /^-(?:(?![CSu])\w)*[Cu]$|^--(?:chdir|unset)$/,
  xargs: /^-(?:(?![EILPadns])\w)*[EILPadns]$|^--(?:arg-file|delimiter|max-\w+)$/, timeout: /^-[ks]$|^--(?:kill-after|signal)$/, stdbuf: /^-[eio]$|^--(?:error|input|output)$/, time: /^-[fo]$|^--(?:format|output)$/, exec: /^-(?:(?!a)\w)*a$/,
}
// What prints a file on Windows, looks for a text in one or copies it, by the name that has here: `type .env`, `find "text" .env`. A
// `type git` and a `find . -name .env` are the ones of any other system. Its shells, which WSL and Git Bash run too, are `powershell`.
const ON_WINDOWS: readonly (readonly [RegExp, string])[] = [[/^(?:type|get-content|gc)$/i, 'cat'], [/^(?:findstr|select-string|sls)$/i, 'grep'], [/^copy(?:-item)?$/i, 'cp']]
const nameHere = (name: string, args: readonly string[]) => /^(?:powershell|pwsh)$/i.test(name) || (/^cmd$/i.test(name) && args.some(a => /^\/{1,2}[ck]$/i.test(a))) ? 'powershell'
  : name === 'find' && args.length > 1 && isEnvPath(args.at(-1)!) && !args.some(a => a[0] === '-') ? 'grep' : (args.some(a => /[.\\\/]/.test(a)) && ON_WINDOWS.find(([re]) => re.test(name))?.[1]) || name
// one of these, and whether a script is for Windows, where a backslash parts folders and keeps nothing as it is
const THEIRS = '(?:type|get-content|gc|findstr|select-string|sls|copy|copy-item|cmd|powershell|pwsh)(?:\\.exe)?', IS_THEIRS = new RegExp(`^${THEIRS}$`, 'i'), WINDOWS = new RegExp(`(?<![\\w\\\\])[a-z]:\\\\|(?<![\\w.-])${THEIRS}\\s`, 'i')
// Such a script as a shell here would write it: a backslash stands for itself, a block in braces and what a variable gets are commands of
// their own, and the `@` that keeps cmd from printing one is no part of it. Braces can be bash's too, `cat /srv/{a,b}/.env`, where no blank
// stands in them.
const asOurs = (script: string) => script.replace(/'[^']*'|\$\{[^{}]*\}|\{[^\s{}]*\}|\\(?=[\w.])|[{}]|(?<![\w$])\$[\w:]+\s*=\s*(?=[\w(&$[])|(?<![\w'"\/=])@(?=[a-z])/gi, m => m === '\\' ? '\\\\' : m === '{' || m === '}' ? ';' : m === '@' || /^\$[\w:]+\s*=/.test(m) ? '' : m)
// `isTaking`: `xargs` runs it
type Run = Omit<Command, 'words'> & { word: string; name: string; args: string[]; isRoot: boolean; isTaking: boolean }
const ran = new WeakMap<Command, Run>(), runs = (c: Command): Run => { let x = ran.get(c); if (!x) ran.set(c, x = runOf(c)); return x }
// where the program stands among its words: behind others that only run it, with their options, what those take, and a number
const startOf = (words: readonly string[]) => {
  let i = words[0] === 'function' ? 2 : 0, by: RegExp | undefined
  for (; i < words.length && (BEFORE.test(words[i]!) || (i > 0 && (/^(?:-.*|\d+[smh]?|\{\})$/.test(words[i]!) || by?.test(words[i - 1]!)))); i++) if (Object.hasOwn(TAKES, words[i]!)) by = TAKES[words[i]!]
  return i
}
const runOf = ({ words, ...more }: Command): Run => {
  let i = startOf(words)
  // `env` with no command behind it prints what it has
  if (i === words.length && words[i - 1] === 'env') i--
  // what `xargs` takes in stands where its `-I` says, or behind the rest
  const before = words.slice(0, i), from = before.indexOf('xargs'), own = before.flatMap((w, n) => { const m = n > from ? /^-(?:(?![EILPadns])\w)*I(.*)$/.exec(w) : null; return m ? [m[1] || before[n + 1] || ''] : [] }), mark = own[0] ?? ''
  const args = words.slice(i + 1).map(a => from >= 0 && mark ? a.replaceAll(mark, TAKEN) : a)
  return { ...more, word: words[i] ?? '', name: nameHere(programOf(words[i] ?? ''), args), args: from >= 0 && !mark ? [...args, TAKEN] : args, isRoot: before.some(w => /^(?:sudo|doas)$/.test(w)), isTaking: from >= 0 }
}
// stands for what `xargs` takes in
const TAKEN = '${_taken}'
// Puts a command that a variable has in its place, `c='git show x'; $c` and `c=(git show x); "${c[@]}"`, and one that a function is given which runs it,
// `run() { "$@"; }; run git show x`, or runs it elsewhere, `at() { ssh web "$@"; }; at cat x`. Where it can be several, as in a loop, each is a command of
// its own. What it gives: what the functions are given that run it here.
const spellOut = (found: Command[], functions: ReadonlySet<string>, varsOf: () => Values): string[][] => {
  const HELD = /^\$(?:(\w+)|\{(\w+)(\[[@*]\])?\})$/, ALL = /^\$(?:[@*]|\{[@*][^{}]*\})$/, GIVEN = /^\$(?:\d|[@*]|\{\d\}|\{[@*][^{}]*\})$/, firsts = found.map(c => c.words[startOf(c.words)] ?? '')
  const given = (isOne: (first: string, next?: string) => boolean, skip: number) => found.flatMap((c, i) => { const at = startOf(c.words); return isOne(firsts[i]!, c.words[at + 1]) ? [c.words.slice(at + skip)] : [] }).filter(words => words.length)
  const calls = functions.size ? given(w => functions.has(w), 1) : [], isRunning = calls.length > 0 && firsts.some(w => ALL.test(w)), sets = calls.length ? [] : given((w, next) => w === 'set' && next === '--', 2)
  // what stands before it in the function, where that matters: `sudo "$@"`
  const before = found.flatMap((c, i) => ALL.test(firsts[i]!) ? [c.words.slice(0, startOf(c.words))] : []).find(words => words.some(w => /^(?:sudo|doas|xargs)$/.test(w))) ?? []
  let vars: Values | undefined, left = MANY
  // Each list of words that one with a variable can stand for, and first those that name an env file. `isSplit`: whether a text is taken as the words in it.
  const listsBy = (word: string, isSplit: boolean): readonly (readonly string[])[] => {
    const m = HELD.exec(word), name = m?.[1] ?? m?.[2] ?? '', isAll = ALL.test(word), of = (name: string) => (vars ??= varsOf()).get(name) ?? []
    const each = isAll ? [] : calls.length && /^\d$/.test(name) ? calls.map(words => words[+name - 1] ?? '') : m ? of(name) : readings(word, vars ??= varsOf())
    // what is set from what the function is given, `c=("$@")`, has that
    const grown = (words: readonly string[]) => { const i = GIVEN.test(word) ? -1 : words.findIndex(w => GIVEN.test(w)); return i < 0 ? [words] : listsOf(words[i]!).map(own => [...words.slice(0, i), ...own, ...words.slice(i + 1)]) }
    const lists = (isAll ? calls.length ? calls : sets.length ? sets : [of('@')] : (m?.[3] ? [each] : each.slice(0, MANY).map(x => [x])).flatMap(grown)).slice(0, MANY).filter(words => words.some(w => w.trim())).map(words => isSplit && words.length === 1 ? words[0]!.trim().split(/\s+/) : words)
    const isEnv = lists.map(words => words.some(w => w.search(ENV_NAME) >= 0))
    return [...lists.filter((_, i) => isEnv[i]), ...lists.filter((_, i) => !isEnv[i])]
  }
  const read = new Map<string, readonly (readonly string[])[]>(), listsOf = (word: string, isSplit = false) => { const id = `${isSplit} ${word}`; let x = read.get(id); if (!x) read.set(id, x = listsBy(word, isSplit)); return x }
  const inText = new Map<string, readonly Command[]>(), commandsOf = (text: string) => { let x = inText.get(text); if (!x) inText.set(text, x = commandsIn(text)); return x }
  // puts the first list in the place of each such word, and has a command of its own for any other
  const put = (c: Command, lists: ReadonlyMap<number, readonly (readonly string[])[]>) => {
    if (!lists.size) return
    const words = c.words, as = (at = -1, own: readonly string[] = []) => words.flatMap((w, n) => n === at ? own : lists.get(n)?.[0] ?? [w])
    c.words = as()
    for (const [at, [, ...more]] of lists) for (const own of more.slice(0, left)) { found.push({ ...c, words: as(at, own) }); left-- }
  }
  for (const c of found) {
    const at = startOf(c.words), first = c.words[at] ?? ''
    // behind what the function takes for itself: `retry 3 git show x`
    if (isRunning && functions.has(first)) { const to = c.words.findIndex((w, n) => n > at && IS_PROGRAM(programOf(w))); c.words.splice(at, to < 0 ? 1 : to - at, ...before) }
    else if (isRunning && ALL.test(first)) c.words.splice(at)
    else if (first.includes('$')) {
      const one: (readonly string[])[] = [], rest = c.words.slice(at + 1)
      for (const words of listsOf(first)) {
        const all = words.length > 1 ? [] : commandsOf(words[0]!)
        if (all.length < 2) one.push(all[0]?.words ?? words)
        // a text with several commands in it is those: `c='cd x; cat .env'; bash <<< "$c"`
        else if (left > 0) { left--; for (const x of all) found.push({ ...c, ...x, words: [...x.words, ...rest] }) }
      }
      if (one.length) put(c, new Map([[at, one]]))
    }
    const name = programOf(c.words[at] ?? ''), isShell = SHELL.test(name), all = new Map<number, readonly (readonly string[])[]>()
    if (isShell || /^(?:git|eval)$/.test(name) || THERE.test(name)) for (const [n, word] of c.words.entries()) {
      const lists = n > at && word[0] === '$' ? listsOf(word, name === 'git') : []
      // a shell takes one word for its script: `bash -c "$*"`
      if (lists.some(words => words.length > 1 || /\s/.test(words[0]!))) all.set(n, isShell ? lists.map(words => [words.join(' ')]) : lists)
    }
    put(c, all)
  }
  return isRunning ? calls : []
}
// whether a name is a program's that redact knows
const IS_PROGRAM = (name: string) => /^(?:git|sudo|doas|env|timeout|xargs)$/.test(name) || SHELL.test(name) || PRINTS.test(name) || THERE.test(name) || OPENS.test(name)
// Commands that print nothing of a file, the words that close a group or a loop with them, and those that print what is in one.
const CLOSES = /^(?:\}|fi|done|esac)$/, TAKES_IN = /(?:^|[\s;/])(?:xargs|read)(?:\s|$)/, SILENT = /^(?:\}|fi|done|esac|test|\[|\[\[|ls|ll|la|stat|echo|printf|touch|rm|rmdir|cp|mv|mkdir|chmod|chown|ln|install|which|type|export|set|unset|source|\.|cd|pushd|popd|wc|du|df|file|basename|dirname|realpath|readlink|sleep|read|mapfile|readarray|trap|alias|declare|local|for|case|function|return|exit|true|false|:|code|vim?|nano|open|direnv|sha\d+sum|md5sum|shasum|cmp|find|fd|fdfind|scp|sftp|rsync|mktemp|patch)$/
// those that give the shell a file to read, as the end of a loop does with its `<`, those that make it one of another name, and those
// that say what a variable holds: what a command among their words prints is `$_`
const READS = /^(?:\}|fi|done|esac|read|mapfile|readarray|source|\.)$/, COPIES = /^(?:cp|mv|ln|install)$/, SAYS = /^(?:echo|printf) [\s\S]*\$(?!_)/
// but what prints all variables, or on Windows those that start with a word, and what runs another command for each file it finds
const VARIABLES = /^(?:set|export|declare|typeset)(?: -\w*p\b.*)?$|^set \w+$/, FOR_EACH = /^(?:find|fd|fdfind) (?:.* )?-(?:exec|execdir|ok|okdir|x|X|-exec|-exec-batch) /
const SHELL = /^(?:ba|da|k|z)?sh$/, ECHO = /^(?:echo|printf)$/, TELLS = /^(?:echo|printf|basename|realpath|readlink)$/
const PRINTS = /^(?:cat|tac|nl|head|tail|less|more|bat|batcat|sed|g?awk|mawk|cut|sort|uniq|tr|paste|comm|join|column|fold|fmt|rev|[ezf]?grep|rg|ag|ack|strings|xxd|hexdump|od|dd|diff|colordiff|delta|jq|yq|tee)$/
// What gets at files that redact can't read: a program that runs a command elsewhere, on another machine, in a container or as another
// user; one that decrypts, unpacks or fetches; and git, but for what prints no line of a file. A text can have such a name anywhere,
// as in `x=$(git log -p)` or in a script of another language: `FAR`.
const ELSEWHERE = 'ssh|autossh|sshpass|mosh|plink|tsh|pssh|pdsh|clush|docker|docker-compose|podman|nerdctl|crictl|apptainer|singularity|distrobox|devcontainer|kubectl|oc|minikube|nomad|vagrant|multipass|limactl|colima|lxc|incus|machinectl|wsl|adb|ansible|su|runuser|pkexec|gosu|chroot|nsenter|heroku|dokku|kamal|fly(?:ctl)?|railway|gcloud|aws|az|doctl|gh'
const OPENED = 'sops|gpg2?|age|rage|openssl|ansible-vault|dotenvx|op|vault|aws-vault|chamber|infisical|doppler|gopass|lpass|vercel|netlify|curl|wget|aria2c|https?|xh|lynx|w3m|rclone|gsutil|s3cmd|glab|g?tar|bsdtar|cpio|unzip|unrar|7z[az]?|zcat|[bx]?z(?:grep|less|more)|zipgrep|zstdgrep|rga|gunzip|gzip|bzcat|bunzip2|xzcat|unxz|xz|zstdcat|unzstd|zstd|lz4cat|scp|pscp|sftp|lftp|smbclient|ncat|netcat|socat|telnet|rsync|etcdctl|consul|gitleaks|trufflehog|hg|svn|jj'
// what code opens an archive with, or gets from another machine
const MODULES = '\\b(?:(?:tarfile|zipfile|paramiko|pygit2|dulwich|urllib|urlopen|httpx|aiohttp|boto3|axios)\\b|(?:fetch|requests\\.\\w+)\\()'
const LINELESS = '(?:status|commit|add)(?![^\\n;&|]{0,300}?\\s-(?:\\w*[pv]|-patch|-verbose))|push|fetch|branch|tag|remote|config|rev-parse|rev-list|ls-files|ls-tree|ls-remote|init|mv|rm|clean|help|version|describe|shortlog|gc|prune|fsck|check-ignore|check-attr|symbolic-ref|update-index|write-tree|hash-object|for-each-ref|name-rev|merge-base|count-objects|credential|lfs'
const THERE = new RegExp(`^(?:${ELSEWHERE}|powershell)$`), OPENS = new RegExp(`^(?:${OPENED}|kubectl|oc|gcloud|aws|az|gh)$`)
// those of the second kind that are asked for a file by its name, not for what one of any name has in it
const FETCHES = /^(?:(?:bsd|g)?tar|unzip|7z[az]?|curl|wget|https?|xh|rclone|gsutil|glab|hg|svn|jj)$/
const QUIET = new RegExp(`^(?:-[Cc] \\S+ |-\\S+ ){0,8}(?:${LINELESS})(?![\\w-])`)
const FAR = new RegExp(`(?<![\\w.-])(?:sudo|doas|${ELSEWHERE}|[Pp]ower[Ss]hell|pwsh|(?:cmd|CMD)(?=(?:\\.\\w+)?(?:\\s+/\\S+)*\\s+/{1,2}[ckCK](?!\\w))|${OPENED}|git(?!(?:\\.exe)?(?:\\s+(?:-[Cc]\\s+(?!-)\\S+|-\\S+)){0,8}\\s+(?:${LINELESS})(?![\\w-])))(?:\\.exe)?(?![\\w./:-])|${MODULES}`, 'g')
export const getsFar = (command: string) => command.search(FAR) >= 0
const TAR = /^(?:bsd|g)?tar$/
// those of the first kind whose first word that is no option, or what one takes, is a pattern or a program, not a file
const SEARCH = /^(?:[ezf]?grep|rg|ag|ack|sed|g?awk|mawk|jq|yq)$/
// Its short options that take something, in the same word or the next, and whether a word has one of some options: what stands behind
// one of the first is no option, as in `-eclient`.
const valued = (name: string) => name === 'curl' ? 'AbcCdDeEFHKmoPQrtTuUwxXyYz' : name === 'rg' ? 'ABCEMTdefgjmrt' : /^a(?:g|ck)$/.test(name) ? 'ABCGWgm' : name === 'sed' ? 'efl' : 'ABCDdefm', shorts = new Map<string, RegExp>()
const hasShort = (name: string, word: string, some: string, end = '') => {
  const id = `${valued(name)} ${some}${end}`, re = shorts.get(id) ?? new RegExp(`^-(?:(?![${valued(name)}])\\w)*[${some}]${end}`)
  shorts.set(id, re)
  return re.test(word)
}
const takes = (name: string, option: string) => (/awk$/.test(name) ? /^-[Fvf]$/ : /^[jy]q$/.test(name) ? /^(?:--(?:arg|argjson|slurpfile|rawfile|indent|from-file)|-f)$/
  : SEARCH.test(name) ? /^--(?:regexp|expression|file|include|exclude|exclude-dir|exclude-from|glob|iglob|type|type-not|max-count|max-depth|context|after-context|before-context|label)$/
  : /diff$/.test(name) ? /^(?:-[LUCWxXIFS]|--(?:label|width|exclude|exclude-from|ignore-matching-lines|starting-file))$/
  : name === 'curl' ? /^--(?:form|data(?:-\w+)?|upload-file|output|config|cacert|cert|key|netrc-file|header|user-agent|referer|url-query|cookie|cookie-jar)$/ : name === 'git' ? /^-[OSGn]$/ : /^(?:head|tail)$/.test(name) ? /^-[nc]$/ : name === 'nl' ? /^-b$/ : TAR.test(name) ? /^(?:-[A-Za-z]*[fTXC]|--(?:file|files-from|exclude-from|directory))$/ : /^(?:-[oO]|-out|--(?:out|output|output-document|exclude|exclude-from|include|ignore|env-file))$/).test(option) || ((name === 'curl' || (SEARCH.test(name) && !/awk$|^[jy]q$/.test(name))) && hasShort(name, option, valued(name), '$')) || (OPENS.test(name) && USES.test(option))
// a file that such a program only works with: its settings, a key
const USES = /^--(?:config(?:-file)?|conf|options|kubeconfig|homedir|(?:secret-|no-default-)?keyring|identity(?:-file)?|recipients-file|(?:vault-|age-)?(?:pass(?:word|phrase)|key)-file|flags-file|values|cacert|cert|key)$/
// The words of a command that can be a file it prints: no option or `-`, nothing an option takes, and no pattern. Behind `--` none is
// an option. Those of a filter have a letter, a dot or a slash: `tail -n +5`, `cut -d = -f 2`. `NO_FILE`: what has no lines, or is `-`.
const NO_FILE = /^\/dev\/(?:null|zero|u?random|stdin|fd\/0)$/
const filesOf = (name: string, args: readonly string[]) => {
  const end = args.indexOf('--'), all = args.filter((a, i) => ((end >= 0 && i > end) || (!/^-/.test(a) && !takes(name, args[i - 1] ?? ''))) && !NO_FILE.test(a))
  if (!SEARCH.test(name)) return name === 'dd' ? all.filter(a => a.startsWith('if=')) : PRINTS.test(name) ? all.filter(a => /[A-Za-z.\/$*]/.test(a)) : all
  return args.some(a => /^--(?:regexp|file|expression|from-file)(?:=|$)/.test(a) || (/awk$|^[jy]q$/.test(name) ? /^-f/.test(a) : hasShort(name, a, 'ef'))) ? all : all.slice(1)
}
// whether a command says no more of the lines it reads than how many there are, whether there is one, or in which files
const isCount = (name: string, args: readonly string[]): boolean => {
  if (THERE.test(name)) { const at = printerIn(args); return at >= 0 && !args.some(a => /[;&|\n]/.test(a)) && isCount(nameOf(args[at]!), args.slice(at + 1)) }
  const own = args.includes('--') ? args.slice(0, args.indexOf('--')) : args, isSearch = /^(?:[ezf]?grep|ag|ack|rg)$/.test(name)
  return /^(?:wc|\w*sum|cmp)$/.test(name) || (name === 'jq' && filesOf('cat', own)[0] === 'empty') || (/diff$/.test(name) && own.some(a => /^-(?:(?![CDFILSUWXx])\w)*q|^--brief$/.test(a)))
    || (isSearch && own.some((a, i) => !takes(name, own[i - 1] ?? '') && (/^--(?:quiet|silent|count(?:-matches)?|files(?:-with(?:out)?-match(?:es)?)?|name-only)$/.test(a) || hasShort(name, a, name === 'rg' ? 'lcq' : 'lLcq'))))
}
// the word of a command for another machine that is a program which prints files
const printerIn = (args: readonly string[]) => args.findIndex(a => PRINTS.test(nameOf(a)))
// Where what a command prints ends, by way of those it goes on to: nowhere (`''`), as it is only counted or goes to /dev/null, in a
// file, or, undefined, where it is seen.
const endOf = ({ name, args, out, next }: Run, left = 20): string | undefined => /^\/(?:dev\/(?!null$)|proc\/)/.test(out ?? '') ? undefined
  : name === 'tee' ? (out === '/dev/null' ? args.find(a => a[0] !== '-') ?? '' : undefined) : out === '/dev/null' || isCount(name, args) ? '' : out ?? (next && left > 0 ? endOf(runs(next), left - 1) : undefined)
// whether a program that is given lines does something else with them than print them, as far as redact knows, by way of others too
const isWorkedOn = ({ next }: Run, left = 20): boolean => {
  const c = next && runs(next)
  return !!c?.name && (/^(?:[jy]q|curl)$/.test(c.name) || THERE.test(c.name) || (PRINTS.test(c.name) ? left > 0 && isWorkedOn(c, left - 1) : !SILENT.test(c.name) && !OPENS.test(c.name)))
}
// the commands that `find -exec` or `fd -x` runs, and whether a command prints no line of a file it is given
const ranBy = (args: readonly string[]) => args.flatMap((a, i) => {
  if (!/^-(?:exec|execdir|ok|okdir|x|X|-exec|-exec-batch)$/.test(a)) return []
  const rest = args.slice(i + 1), to = rest.findIndex(x => /^[;+]$/.test(x))
  return [runs({ words: to < 0 ? rest : rest.slice(0, to), from: [], into: [], fed: [], isPiped: false })]
})
// whether a program that prints files does nothing else, and so for git
const isReader = (name: string) => PRINTS.test(name) && !/^(?:dd|tee|sed|g?awk|mawk|yq|sort)$/.test(name), ONLY_PRINTS = /^(?!.* --?o(?:utput)?\b)(?:-[Cc] \S+ |-\S+ ){0,8}(?:show|diff|log|grep|blame|cat-file)(?: |$)/
const isInPlace = (name: string, args: readonly string[]) => name === 'sed' && args.some(a => /^(?:-[A-Za-z]*i|--in-place)/.test(a))
const isLineless = ({ name, args }: Run) => SILENT.test(name) || isInPlace(name, args) || isCount(name, args)
// Whether a program of those that open, fetch or send files prints none of the plain ones it is given: it encrypts, packs, copies or
// saves them.
const isKeeping = (name: string, args: readonly string[]) => /^(?:gzip|xz|zstd|gpg2?|openssl|vault)$/.test(name) || (name === 'wget' ? !args.some((a, i) => /^(?:-\w*O|--output-document=)(?:-|\/dev\/stdout)$/.test(a) || (/^(?:-|\/dev\/stdout)$/.test(a) && /^(?:-\w*O|--output-document)$/.test(args[i - 1] ?? '')))
  : name === 'curl' ? args.some((a, i) => /^--(?:remote-name(?:-all)?|head)$/.test(a) || hasShort(name, a, 'OI') || (!/^(?:-|\/dev\/stdout)$/.test(a) && (/^--output=/.test(a) || args[i - 1] === '--output' || hasShort(name, args[i - 1] ?? '', 'o', '$'))))
  : args.some(a => /^(?:cp|mv|copy\w*|move\w*|r?sync|put|encrypt|--encrypt|-i|--in-place)$/.test(a)))
// what can hold the lines of any file: a patch, an archive, or something encrypted
export const isPatch = (path: string) => /\.(?:diff|patch)$/i.test(path)
const HOLDER = 'diff|patch|t[gbx]z\\d?|tar|zip|7z|rar|jar|gz|xz|bz2|zst|lz4|br|gpg|pgp|asc|age|enc|aes', HOLDS = new RegExp(`\\.(?:${HOLDER})$`, 'i'), QUOTED_HOLDS = new RegExp(`\\.(?:${HOLDER})["'\`]`, 'i')
// whether a word is the name of one, or code has it in quotes
export const namesHolder = (text: string) => HOLDS.test(text) || QUOTED_HOLDS.test(text)
// Whether a path is a file's that has no env file's lines, as its name says. An ending that is none of these says nothing: `1.x` is a
// branch, `example.com` a folder, and a `.txt` or a `.log` can hold what another command printed.
const OTHER = new RegExp(`[^/]\\.(?:${[
  'mdx?|markdown|rst|adoc|tex|x?html?|css|s[ac]ss|less|svg|xml', 'json[5cl]?|ndjson|ya?ml|toml|csv|tsv|ini|cfg|cnf|conf|properties|plist|lock|sum|mod', '[cm]?[jt]sx?|vue|svelte|astro|pyi?|ipynb|e?rb|php|p[lm]|lua|go|rs|java|kts?|scala|groovy|gradle|swift|mm?|cc?|cpp|hh?|hpp|cs|vb|fs|exs?|erl|clj|hs|elm|ml|jl|r|dart|zig|nim|awk|vim|el',
  '(?:ba|z|fi)?sh|ps1|psm1|bat|cmd|sql|graphql|gql|proto|tf|tfvars|hcl|nix|mk|cmake|service', 'example|sample|template|dist|tm?pl|j2|hbs|ejs|snap',
].join('|')})$|(?:^|[/:])(?:Makefile|Dockerfile|Jenkinsfile|Vagrantfile|Procfile|Rakefile|Gemfile|README|LICENSE)$`, 'i')
export const isOtherFile = (path: string) => OTHER.test(path) && !isEnvPath(path)
// Options of git with which it prints no line of a file, those that have it print them all the same, and those that say which commits
// it lists and how. Any other may print lines.
const LINES_NOT = /^(?:-s|--(?:stat|shortstat|numstat|dirstat|summary|compact-summary|name-only|name-status|no-patch|raw|quiet)(?:=.*)?)$/
const PATCHES = /^(?:-(?:(?![BCGIMOSUXln])[A-Za-z])*[puU].*|--(?:patch|unified|patch-with-stat|patch-with-raw|binary|check)(?:=.*)?)$/
const LOOKS = /^(?:-\d+|-[nSGiEFPqz].*|--(?:oneline|format|pretty|graph|all|branches|tags|remotes|since|after|until|before|author|committer|grep|max-count|skip|reverse|date|date-order|topo-order|author-date-order|decorate|no-decorate|abbrev|abbrev-commit|no-abbrev-commit|merges|no-merges|first-parent|follow|no-renames|find-renames|color|no-color|left-right|source|notes|no-notes|show-signature|invert-grep|all-match|regexp-ignore-case|extended-regexp|fixed-strings|diff-filter|full-history|simplify-merges|simplify-by-decoration|boundary|not|pickaxe-all)(?:=.*)?)$/
// Whether what a log with `--raw` is piped into takes the hash of a commit from it, which stands on a line of its own before those of its files: the first
// line, one that says `commit` or has no `:` in front as those do, or one of its first two words. What it takes in any other way is of a file.
const FIRST_LINE = /^(?:head (?:-n ?|-|--lines[= ])1$|sed (?:-\w+ )*1(?![\d,~d])|[gm]?awk (?:.*\bF?NR ?(?:== ?1|< ?2)\b|(?:-\S+ )*\{[^{}]*\bexit\b))/, FIRST_WORD = /^(?:[gm]?awk (?!.*\$(?![12]\b)).*\$|cut (?:.* )?(?:-f ?|--fields=))[12]\b(?![-,])|^cut -[bc] ?(?:\d|1[0-5])?-/
const takesCommit = (args: readonly string[], piped: readonly string[]) => {
  if (!args.some(a => /^(?:log|show|whatchanged)$/.test(a)) || args.some(a => /^--(?:format|pretty)=(?:t?format:)?$/.test(a))) return false
  for (const said of piped) {
    const isNot = /^(?:[efz]?grep|rg) (?:.* )?-\w*v|!|\/d\b/.test(said)
    if (FIRST_LINE.test(said) || FIRST_WORD.test(said) || (isNot ? /(?:^|[ \/])\^?:(?:[ \/\d]|$)/ : /\bcommit\b|\^\[(?:\^:|0-9|a-f|\[:)|\^\\[wh]/).test(said)) return true
    if (!isNot && !/^(?:cat|sort|uniq|tr|tee|head) ?/.test(said)) return false
  }
  return false
}
// What git is asked for, commits too (`names`), and whether it prints lines of files (`isSource`): `show`, `diff` and the like do,
// `log`, `diff-tree` and its kin with their patches alone, and none asked for names or numbers. `isElse`: whether no line it prints can be an env file's.
// `isFile`: whether a path is a file's that is here, as any other name can be a folder's or a branch's too, but for `HEAD~1:a.sh`.
const gitFiles = (args: readonly string[], isFile: (path: string) => boolean): { names: string[]; isSource: boolean; isElse: boolean } => {
  const at = args.findIndex(a => /^(?:show|diff(?:-tree|-index|-files)?|log|reflog|stash|blame|annotate|cat-file|grep|whatchanged|format-patch|archive)$/.test(a)), kind = args[at] ?? '', rest = args.slice(at + 1)
  if (at < 0) return { names: [], isSource: false, isElse: false }
  const dashes = rest.indexOf('--'), before = dashes < 0 ? rest : rest.slice(0, dashes), options = before.filter(a => a[0] === '-')
  // `log` prints lines with an option for it alone, `show` and `diff` without one, `stash show` with any but a few, and these always
  const isList = kind === 'stash' ? before.find(a => a[0] !== '-') !== 'show' : /^(?:log|reflog|whatchanged)$/.test(kind), isAlways = /^(?:format-patch|blame|annotate|cat-file|archive)$/.test(kind)
  const isShort = kind === 'grep' ? isCount('grep', before) : kind === 'cat-file' ? options.some(a => /^(?:-[tse]$|--batch-check)/.test(a)) : kind.startsWith('diff-') ? !options.some(a => PATCHES.test(a) || /^(?:-c|--cc)$/.test(a))
    : !isAlways && (options.some(a => LINES_NOT.test(a)) ? !options.some(a => PATCHES.test(a)) : options.every(a => LOOKS.test(a)) && (isList || (kind === 'stash' && !options.length)))
  if (isShort) return { names: [], isSource: false, isElse: true }
  // Behind `--` stand paths alone. `HEAD:x.sh` is a file, `HEAD~2` a commit, and any other name can be a branch or a folder. Without
  // a commit `git grep` looks in the files that are here.
  const names = filesOf(kind === 'grep' ? 'grep' : 'git', rest), isCommit = (a: string) => /^\d{1,6}$|^(?:HEAD|@|[0-9a-f]{7,40})?(?:[~^]\d*|@\{[^}]*\})*$|\.\./.test(a)
  const paths = dashes < 0 ? names.filter(a => !isCommit(a)) : rest.slice(dashes + 1).filter(a => !/^:[!^(]/.test(a))
  return { names, isSource: true, isElse: (kind === 'grep' && !options.includes('--cached') && (dashes < 0 ? names : before.filter(a => a[0] !== '-').slice(1)).length === 0) || (paths.length > 0 && paths.every(p => isOtherFile(p) && (/^[^:]+:/.test(p) || isFile(p)))) }
}
// whether what unpacks an archive prints the files in it, rather than save them, and which it takes out by their names
const isUnpacked = ({ name, args }: Run) => args.some(a => (name === 'unzip' ? /^-[A-Za-z]*[pc]/ : /^-?[A-Za-z]*O[A-Za-z]*$|^--to-(?:stdout|command)/).test(a))
const inArchive = ({ name, args }: Run) => {
  // the first word of `tar xOf -` is no file
  const files = filesOf(name, TAR.test(name) && /^[A-Za-z]+$/.test(args[0] ?? '') ? [`-${args[0]}`, ...args.slice(1)] : args)
  return { files, inside: name === 'unzip' ? files.slice(1) : name.startsWith('7z') ? files.slice(2) : files }
}
// whether a command looks through folders, so that a name it is given can be one
const isWalking = (name: string, args: readonly string[]) => /^(?:rg|ag|ack)$/.test(name) || (/grep$/.test(name) && args.some(a => /^(?:-[A-Za-z]*[rR]|--(?:dereference-)?recursive$)/.test(a)))
// Whether the names a command picks go on to another that prints the files: from within a substitution, through `xargs` or
// `read`, or by `find -exec`, as the text around the name says.
const isPassedOn = (command: string) => [...command.matchAll(ENV_NAME)].slice(0, 100).some(m => {
  const before = command.slice(0, m.index), after = command.slice(m.index, m.index + 1000)
  return before.lastIndexOf('$(') > before.lastIndexOf(')') || (before.match(/`/g)?.length ?? 0) % 2 === 1 || /^[^;&\n]*?(?:\|[^;&\n]*\b(?:xargs|read)\b|\s-(?:exec|execdir|ok|okdir|x|X)\s)/.test(after)
})
// What a command picks files by, for itself or another to print, when that is a name: `find -name`, a grep that filters a
// list, `grep -r --include`. Not what it leaves out, nor what it looks for in a file.
const picksBy = (name: string, args: readonly string[]) => {
  const own = args.flatMap((a, i) => (/^--(?:include|glob|iglob)=([^!].*)$/.exec(a)?.[1] ?? (/^(?:--(?:include|glob|iglob)|-g)$/.test(args[i - 1] ?? '') && /^(?:[efz]?grep|rg)$/.test(name) && a[0] !== '!' ? a : [])))
  if (name === 'find') return { own, others: args.filter((_, i) => /^-i?(?:name|path|wholename|regex)$/.test(args[i - 1] ?? '') && !/^(?:!|-not)$/.test(args[i - 2] ?? '')) }
  if (/^(?:fd|fdfind|locate|plocate|mdfind|ls)$/.test(name)) return { own, others: args.filter((a, i) => a[0] !== '-' && !/^(?:-E|--exclude)$/.test(args[i - 1] ?? '')) }
  if (name === 'git') return { own, others: args.includes('ls-files') ? args.slice(args.indexOf('ls-files') + 1).filter(a => !/^(?:-|:[!(^])/.test(a)) : [] }
  if (ECHO.test(name)) return { own, others: args }
  const isList = /^[ef]?grep$/.test(name) && !args.some(a => /^(?:-[A-Za-z]*[vrRlLcq]|--(?:invert-match|recursive|files-with|files-without|count|quiet))/.test(a)) && !filesOf(name, args).length
  return { own, others: isList ? args : [] }
}
// Whether a command holds nothing that can lead it to a file other than by the name it gives: no code, no quotes, and no
// program that may work in a folder of its own, as `pnpm --filter web exec cat .env` does.
export const isPlain = (command: string) => /^[\w\s./~@%+,:=|;&>-]*$/.test(command) && commandsIn(command).map(runs).every(c => !c.name || c.name === 'git' || [PRINTS, SILENT, THERE, OPENS].some(k => k.test(c.name)))
// The variables of a command with what it gives its own functions and scripts, `$1`, `$2` and all of them, `$@`, and with what
// `read` and `xargs` take in from a `<<<` or from an `echo` before them.
const withGiven = (known: Values, calls: readonly (readonly string[])[], all: readonly Run[]): Values => {
  const vars = new Map(known), add = (name: string, words: readonly string[]) => { vars.set(name, [...new Set([...vars.get(name) ?? [], ...words])].slice(0, MANY)) }
  for (const args of calls.slice(0, MANY)) for (const [i, a] of args.slice(0, MANY).entries()) for (const name of [String(i + 1), '@', '*']) add(name, readings(a, known))
  const loops = all.filter(c => /^(?:done|\})$/.test(c.name)).flatMap(c => c.fed)
  for (const [i, c] of all.entries()) {
    const names = /^(?:read|mapfile|readarray)$/.test(c.name) ? c.args.filter(a => /^[A-Za-z_]\w*$/.test(a)) : c.isTaking ? ['_taken'] : [], from = all[i - 1]
    if (!names.length) continue
    const texts = !c.isPiped ? [...c.fed, ...loops] : from && ECHO.test(from.name) ? [saidBy(from)] : []
    const words = wordsIn(texts).filter(Boolean).slice(0, MANY)
    for (const name of names) for (const w of words) add(name, readings(w, known))
  }
  return vars
}
// What a shell gives a script that it reads from a text, as its `$1` and on: `ssh web bash -s -- a b <<E`.
const scriptArgs = ({ word, args }: Run): string[] => {
  if (!args.some(a => /-\w*s\b|\/dev\/stdin/.test(a))) return []
  const all = [word, ...args].flatMap(w => w.split(/\s+/)), shell = all.findIndex(w => SHELL.test(nameOf(w))), at = shell < 0 ? -1 : all.findIndex((w, i) => i > shell && /^(?:-[a-z]*s|\/dev\/stdin)$/.test(w))
  return at < 0 ? [] : all.slice(/^--?$/.test(all[at + 1] ?? '') ? at + 2 : at + 1)
}
// What `echo` or `printf` says, with its line breaks and what the format takes put in, or `basename` and the like, and the words of a text.
const saidBy = ({ name, args }: Run): string => {
  const isFormat = name === 'printf', [first = '', ...rest] = args.filter(a => a[0] !== '-'), format = isFormat || /^-n?e/.test(args[0] ?? '') ? first.replace(/\\[nt]/g, m => m === '\\n' ? '\n' : '\t') : first
  const SLOT = /%(?![%(])[-\d.]*[A-Za-z]/g, slots = isFormat ? format.match(SLOT)?.length : undefined
  if (!slots) return [format, ...rest].join(' ')
  let n = 0
  return Array.from({ length: Math.min(MANY, Math.max(1, Math.ceil(rest.length / slots))) }, () => format.replace(SLOT, () => rest[n++] ?? '')).join('')
}
const wordsIn = (texts: readonly string[]) => texts.flatMap(t => t.split(/\s+|\\[nt0]/))
// some of those that name an env file, and some that name another or can
const someOf = (words: readonly string[]) => { const all = [...new Set(words)], isNamed = (w: string) => w.search(ENV_NAME) >= 0; return [...all.filter(isNamed).slice(0, 20), ...all.filter(w => !isNamed(w) && (w.includes('$') || isOtherFile(w))).slice(0, 10)] }
// what a command is given by a `<<<`, or by an `echo` before it: a script where it is a shell, `echo 'cat .env' | ssh web`
const givenTo = (c: Run, before?: Run) => [...c.fed, ...(c.isPiped || c.from.includes('-')) && before && ECHO.test(before.name) ? [saidBy(before)] : []]
// The env files a command prints. `away`: where redact can't read them: on another machine, as another user, or as they were
// while git had other files in place. `here`: by a path of this machine, which redact may be able to read. Only one that a
// command which prints files is given: not one that a search looks for or leaves out, nor one that is only named. `maybe`: one
// that may be printed beside other files, as it is picked by name or given to a program redact does not know. `isMixed`: whether
// the command prints other files too, so that a line can be from there. `isOpen`: whether it can print a line that it does not
// say is another file's than an env file's. `isAny`: whether that can be of one redact can't read. `isCoded`: it is code that gets at
// that, which names no more than files. `into`: the files it writes what it prints to, `mixed`: those of them with lines of other files. `taken`: those it gives to a command that takes
// in what another prints, copies a file or gets one from elsewhere. `kindOf`: what a path is here, 'file', 'dir' or 'other', or 'none'
// where nothing is, as far as that was looked for.
type Printed = { away: string[]; here: string[]; maybe: string[]; isMixed: boolean; isOpen: boolean; isAny: boolean; isCoded: boolean; into: string[]; mixed: string[]; taken: string[] }
export const printedBy = (command: string, known: Values = new Map(), kindOf: (path: string) => string | undefined = () => undefined, depth = 0, seen = new Set<string>()): Printed => {
  const away = new Set<string>(), here = new Set<string>(), maybe = new Set<string>(), found = commandsIn(command)
  const isFile = (path: string) => kindOf(path) === 'file'
  let isMixed = false, isOpen = false, isAny = false
  // a function that the command makes itself prints what the commands in it do, with `$1` and `$@` as it is called; one with the name of a program is that
  const functions = new Set([...command.matchAll(/\bfunction[ \t]+([\w-]+)|(?<![\w-])([\w-]+)[ \t]*\(\)/g)].map(m => m[1] ?? m[2]!).filter(f => !IS_PROGRAM(f))), run = spellOut(found, functions, () => depth ? pathsIn(command, known).vars : known), all = found.map(runs)
  const calls = [...run, ...all.flatMap(c => functions.has(c.name) && c.args.length ? [c.args] : c.name === 'set' && c.args[0] === '--' ? [c.args.slice(1)] : [scriptArgs(c)].filter(x => x.length))]
  // Whether what a command prints is printed, and is not only in a word of another: `docker exec $(docker ps -q) cat .env`. What a
  // variable holds is where a command says that one.
  const said = new Set(all.flatMap(c => [...c.fed, ...ECHO.test(c.name) ? c.args : []].flatMap(t => [...t.matchAll(/\$\{?(\w+)/g)].map(m => m[1]!)))), shown = new Map<Command, boolean>()
  const isShown = ({ within: c }: Omit<Command, 'words'>): boolean => {
    if (!c) return true
    if (!shown.has(c)) shown.set(c, ECHO.test(runs(c).name) ? isShown(c) : c.words.some(w => said.has(/^(\w+)\+?=/.exec(w)?.[1] ?? '')))
    return shown.get(c)!
  }
  const given = withGiven(known, calls, all), vars = depth || given.size > known.size ? pathsIn(command, given).vars : known
  // A script handed to `ssh host <<EOF` runs there, and one to `sudo bash <<EOF` as another user. `isSent`: one is for sure, as the two
  // stand on one line, and not `cat > notes.txt <<EOF` beside an `ssh`.
  const isFed = /(?<!<)<<(?!<)/.test(command) && all.some(c => THERE.test(c.name) || (c.isRoot && (!c.name || SHELL.test(c.name)))), isSent = isFed && command.replace(/\\\n/g, ' ').split('\n').some(l => /(?<!<)<<(?!<)/.test(l) && getsFar(l))
  const isSwitched = all.some(c => c.name === 'patch' || (c.name === 'git' && c.args.some(a => /^(?:checkout|switch|restore|stash|reset|pull|merge|rebase|revert|apply|am|cherry-pick|bisect)$/.test(a))))
  // Each reading of a word, and the env files that it names, worked out once. Where there are thousands of them, a few of each other word.
  let left = 5000
  const readOnce = new Map<string, { r: string; paths: string[] }[]>(), readsAs = (word: string) => { let x = readOnce.get(word); if (!x) { readOnce.set(word, x = readings(word, vars).slice(0, left > 0 ? MANY : 3).map(r => ({ r, paths: envPathsIn(r, vars) }))); left -= x.length } return x }
  const bare = (word: string) => word.replace(/^-*\w[\w-]*=/, ''), paths = (words: readonly string[]) => words.flatMap(w => readings(bare(w), vars)), isEnv = (word: string) => readsAs(word).some(x => x.paths.length > 0), passesOn = isPassedOn(command)
  const saved = all.flatMap(c => [...c.into, ...c.name === 'tee' ? c.args : /^(?:sort|git)$/.test(c.name) ? c.args.flatMap((a, i) => /^--output=/.test(a) ? [bare(a)] : /^(?:-o|--output)$/.test(c.args[i - 1] ?? '') ? [a] : []) : []]), into = paths(saved), gets = (c: Run) => c.name === 'dd' || COPIES.test(c.name) || THERE.test(c.name) || OPENS.test(c.name)
  const taken = paths(all.flatMap(c => c.isPiped || gets(c) ? c.args : c.args.filter(a => a.startsWith('--output='))))
  const mixed: string[] = [], isRead = new Set(all.flatMap(c => c.name === 'tee' || (SILENT.test(c.name) && !READS.test(c.name)) ? [] : c.args.map(bare)))
  // what the command wrote itself is no other file, nor is a copy that it made of an env file
  const written = new Set([...saved, ...all.flatMap(c => gets(c) && c.args.some(isEnv) ? c.args.map(bare) : [])])
  const isElse = (files: readonly string[], isSo: (path: string) => boolean = isOtherFile) => files.length > 0 && files.every(w => readings(w, vars).every(isSo))
  // The texts that the command says for another to take in, where they name an env file: a heredoc that is no script, a `<<<`, and what `echo` says
  // but for a line that is only shown. With their words, and those of the command that this one is a script in.
  const isHanded = (c: Run, n: number) => !!(c.next || c.within || c.feeds || c.into.length || all[n + 1]?.from.includes('-'))
  const isPassed = all.some((c, n) => CLOSES.test(c.name) ? c.next || c.into.length > 0 : functions.has(c.name) && isHanded(c, n)), isScript = (c: Run) => (SHELL.test(c.name) || THERE.test(c.name)) && !c.isTaking && !c.args.some(a => TAKES_IN.test(a))
  const told = all.flatMap((c, n) => [...c.fed, ...isScript(c) ? [] : c.docs ?? [], ...TELLS.test(c.name) && (isPassed || c.args[0] === '-v' || isHanded(c, n)) ? [saidBy(c)] : []])
    .filter(t => wordsIn([t]).filter(w => w.search(ENV_NAME) >= 0 || w.includes('$')).slice(0, 200).some(isEnv)), toldNames = someOf([...vars.get('_told') ?? [], ...wordsIn(told)]), withTold = new Map([...vars, ['_told', toldNames]])
  // One that can stand for an env file and for another prints both, and so does a command that is given both.
  const named = (words: readonly string[]) => {
    const each = words.map(readsAs), all = each.flat()
    if (each.some(of => of.some(x => x.paths.length) && of.some(x => !x.paths.length)) || (all.some(x => x.paths.length) && all.some(x => !x.paths.length && isOtherFile(x.r)))) isMixed = true
    return all.flatMap(x => x.paths)
  }
  // how many env files there are among these, with one that a command before it prints too
  const put = (to: Set<string>, words: readonly string[]) => { const all = named(words); for (const p of all) to.add(p); return all.length }
  const take = (x: Printed, isAway: boolean) => {
    for (const [to, from] of [[away, x.away], [isAway ? away : here, x.here], [maybe, x.maybe]] as const) for (const p of from) to.add(p)
    isMixed ||= x.isMixed; isOpen ||= x.isOpen; isAny ||= x.isAny || (isAway && x.isOpen)
    into.push(...x.into); mixed.push(...x.mixed); taken.push(...x.taken)
  }
  // The env files whose hash git is asked for by what a command has in a word, in a variable or piped into it, `git show $(git rev-parse
  // HEAD~1:.env)`, also where what it is piped into picks the file, as `git ls-tree -r HEAD | grep .env` does.
  const picks = ({ name, args }: Run) => /^(?:[efz]?grep|rg|ag|ack)$/.test(name) ? picksBy('grep', args).others : args
  const looksUp = all.flatMap((c, i) => {
    if (c.name !== 'git' || !(c.args.some(a => /^(?:rev-parse|ls-tree|ls-files|hash-object|diff-(?:tree|index|files)|whatchanged|--raw)$/.test(a)) || (c.args.includes('rev-list') && c.args.some(a => a.startsWith('--objects'))))) return []
    const words = [...c.args], piped: string[] = []
    for (let j = i + 1; all[j]?.isPiped && j < i + 30; j++) { words.push(...picks(all[j]!)); piped.push([all[j]!.name, ...all[j]!.args].join(' ')) }
    const files = words.filter(isEnv)
    return files.length && !takesCommit(c.args, piped) ? [{ i, files }] : []
  })
  // What each command has in a word or is given by a `<<<`, and for each variable the commands that say it: `h=$(…)`, `for h in $(…)`, `read h`,
  // `printf -v h`, and for a `$1` a `set --` or a call of a function.
  const isTraced = looksUp.length > 0 || toldNames.length > 0
  const inner = new Map<unknown, number[]>(), sayers = new Map<unknown, number[]>(), isTaker = (name: string) => /^(?:read|mapfile|readarray)$/.test(name)
  const add = (to: Map<unknown, number[]>, key: unknown, n: number) => { const had = to.get(key); if (had) had.push(n); else to.set(key, [n]) }
  if (isTraced) for (const [n, c] of found.entries()) {
    const { name, args } = all[n]!
    add(inner, c.within ?? c.feeds, n)
    for (const [k, w] of c.words.entries()) add(sayers, /^(\w+)\+?=/.exec(w)?.[1] ?? (/^(?:for|select|-v)$/.test(c.words[k - 1] ?? '') || isTaker(name) ? w : ''), n)
    if (functions.has(name) || (name === 'set' && args.length)) add(sayers, '1', n)
  }
  // what stands in a word of a command, or is given to it by a `<<<`, a pipe or a `< <(…)`, what a loop or a group is given, and its variables
  const givenOf = (n: number) => [...inner.get(found[n]) ?? [], ...n > 0 && (all[n]!.isPiped || all[n]!.from.includes('-')) ? [n - 1] : []], toGroups = isTraced ? all.flatMap((c, n) => CLOSES.test(c.name) || !c.name ? [...givenOf(n), ...c.docs || c.fed.length ? [n] : []] : []) : []
  const varsIn = (words: readonly string[]) => words.flatMap(w => [...w.matchAll(/\$\{?[!#]?(\w+|[@*])/g)].map(m => m[1]!)).filter(name => !/^_(?:taken)?$/.test(name)), takesNames = (args: readonly string[]) => args.some(a => /^--(?:batch|stdin)/.test(a) || a.includes(TAKEN))
  // What a command or a variable comes from, and whether that is a file or nothing that this command says (`isLost`), as with `read h < hash.txt`.
  type Step = { from: readonly (number | string)[]; isLost: boolean }
  const steps = new Map<number | string, Step>()
  const stepFrom = (x: number | string): Step => {
    if (typeof x === 'string') {
      const by = sayers.get(/^(?:\d+|[@*])$/.test(x) ? '1' : x) ?? [], isRead = by.map(n => isTaker(all[n]!.name)), own = by.map(givenOf)
      return { from: [...new Set(by.flatMap((n, k) => isRead[k] ? own[k]!.length ? own[k]! : toGroups : [...own[k]!, ...TELLS.test(all[n]!.name) ? [n] : [], ...varsIn(found[n]!.words)]))], isLost: by.length ? !toGroups.length && by.some((_, k) => isRead[k] && !own[k]!.length) : (vars.get(x) ?? ['$']).some(v => /[$`]/.test(v)) }
    }
    // git answers what it is asked, in its words or by a text, and any other command passes on what it is given
    const { name, args, fed, docs } = all[x]!, from = givenOf(x), isEcho = TELLS.test(name), isAsked = name === 'git' && (!takesNames(args) || fed.length > 0 || !!docs)
    return { from: isEcho ? [...from, ...varsIn(args)] : from, isLost: !from.length && !isEcho && !isAsked }
  }
  // What the names that a command is given lead back to, and whether that trail is lost, as a very long one is.
  const trailOf = (i: number, isTaking = takesNames(all[i]!.args)) => {
    const given = givenOf(i), trail = new Set<number | string>([...given, ...varsIn(all[i]!.args)])
    let isLost = !given.length && isTaking
    for (const x of trail) {
      if (isLost) break
      const step = steps.get(x) ?? stepFrom(x)
      steps.set(x, step)
      isLost = step.isLost || trail.size + step.from.length > 30
      if (!isLost) for (const y of step.from) trail.add(y)
    }
    return { trail, isLost }
  }
  // the env files whose hash it is given: of the lookups it leads back to, or of all of them where it is lost
  const askedBefore = (i: number) => { const { trail, isLost } = trailOf(i); return [...new Set(looksUp.filter(x => isLost || trail.has(x.i)).flatMap(x => x.files))] }
  // The files that a command prints, with those in the texts that it can have a name from: one that is not known, or any where it is given none and
  // takes them in (`isGiven`). These are the texts that the trail leads back to, or all where it is lost, as in a file, a loop or a container.
  const isUnknown = (word: string) => readsAs(word).some(({ r }) => /\$(?:\{[^{}]*\}|[\w@*]*)[^\/:$]*$/.test(r)), namesIn = new Map<number, string[]>()
  const namesOf = (x: number | string) => {
    if (typeof x === 'string') return []
    if (!namesIn.has(x)) namesIn.set(x, someOf(wordsIn([...all[x]!.fed, ...all[x]!.docs ?? [], ...TELLS.test(all[x]!.name) ? [saidBy(all[x]!)] : []])))
    return namesIn.get(x)!
  }
  const withNames = (i: number, names: readonly string[], isGiven = false) => {
    if (!toldNames.length || !(isGiven && !names.length) && !names.some(isUnknown)) return names
    const { trail, isLost } = trailOf(i, isGiven || undefined)
    return [...names, ...isLost ? toldNames : someOf([...trail].flatMap(namesOf))]
  }
  for (const [i, c] of all.entries()) {
    const { word, name, args, from, isRoot, isPiped } = c, next = c.next && runs(c.next), isThere = THERE.test(name)
    // what `tar` takes by its name out of what this one prints: none of the rest is printed then
    const picked = next && TAR.test(next.name) && isUnpacked(next) ? inArchive(next).inside : undefined
    // what finds files on another machine or in a container is a word further on
    const find = isThere ? args.findIndex(a => /^(?:find|fd|fdfind)$/.test(nameOf(a))) : -1, by = find < 0 ? picksBy(name, args) : picksBy(nameOf(args[find]!), args.slice(find + 1))
    put(maybe, passesOn ? [...by.own, ...by.others] : by.own)
    if (!name || functions.has(name)) continue
    const isFar = isThere || (name === 'git' ? !QUIET.test(args.join(' ')) : OPENS.test(name)), at0 = isThere ? printerIn(args) : -1, end = endOf(c)
    // a command can be read twice, as the text of a heredoc is
    if (isFar || isRoot) for (const kind of [...isFar ? [name] : [], ...isRoot ? ['sudo'] : []]) seen.add([kind, word, ...args].join(' '))
    // Where nothing of it is seen, one that only prints did nothing else. Any other can have saved a file, or changed one, that is
    // printed next, and what a script says of what goes wrong can have any line in it.
    if (end === '' && (name === 'git' ? ONLY_PRINTS.test(args.join(' ')) : isReader(isThere ? nameOf(args[at0] ?? '') : name))) continue
    // a command handed to another shell of this machine
    const isShell = SHELL.test(name), at = name === 'eval' ? 0 : isShell ? args.findIndex(a => /^-[a-z]*c$/.test(a)) + 1 || args.length : args.length
    if (at < args.length && depth < 2) {
      const more = name === 'eval' ? [] : args.slice(at + 1)
      take(printedBy(name === 'eval' ? args.join(' ') : args[at]!, more.length ? withGiven(new Map([...withTold, ['0', readings(more[0]!, vars)]]), [more.slice(1)], []) : withTold, kindOf, depth + 1, seen), isRoot)
      continue
    }
    // `isMore`: it prints other files than env files, of which it prints `own` or looks for some. What a program that redact does not
    // know prints is no other file's. `isNone`: it prints no line of an env file.
    let isMore = false, isNone = false, own = [...by.own, ...by.others].filter(isEnv).length
    const read = (script: string) => printedBy(isThere && WINDOWS.test(script) ? asOurs(script) : script, withTold, isThere ? p => isFile(p) ? 'file' : undefined : kindOf, depth + 1, seen)
    // One that is piped into reads the file it is given alone, but where a `-` says both. So what looks like one is none that it prints
    // beside those lines: the word of an option, as in `| bat -l env`. What `echo` gives can be an answer: `echo y | ssh web cat a.txt`.
    const isAlone = isPiped && !isRoot && !c.isTaking && !/^(?:echo|printf|yes|true|:)$/.test(all[i - 1]?.name ?? '') && !args.some(a => /^(?:-|\/dev\/(?:stdin|fd\/0))$/.test(a))
    if (depth < 2 && (isShell || isThere)) { const own = givenTo(c, all[i - 1]); for (const script of own.length || !(isPiped || args.some(a => written.has(a))) ? own : told) take(read(script), isThere || isRoot) }
    const to = isRoot || isFed || isSwitched ? away : here, others = (files: readonly string[]) => files.filter(f => !written.has(f) || isEnv(f)), isOwn = (files: readonly string[]) => files.length > 0 && files.every(f => written.has(f))
    if (SILENT.test(name) || isInPlace(name, args)) {
      const said = [name, ...args].join(' ')
      if (READS.test(name) || COPIES.test(name) || isFar) put(isFar ? away : to, args.filter(isEnv))
      isMore = FOR_EACH.test(said) && !ranBy(args).every(isLineless); isNone = !isFar && !isMore && !VARIABLES.test(said) && !COPIES.test(name) && !SAYS.test(said)
    } else if (name === 'git' && !isFar) isNone = true
    else if (name === 'git') { const x = gitFiles(args, isFile), isBatch = args.some(a => a.startsWith('--batch')), names = withNames(i, isBatch ? wordsIn(givenTo(c, all[i - 1])) : x.names, isBatch); own += put(away, others(names)) + (looksUp.length && !x.isElse ? put(away, askedBefore(i)) : 0); isMore = x.isSource && !isOwn(names) && (!args.includes('archive') || !!picked); isNone = x.isElse }
    else if (PRINTS.test(name)) {
      const files = name === 'tr' ? from : filesOf(name, args), isWalk = !isPiped && isWalking(name, args), isFilter = !files.length && !isWalk
      own += put(to, others(to === away || depth ? withNames(i, files) : files))
      // Only the shell knows the name of a file in `cat $(…)`, or of one that `xargs` takes in: an env file's where such are looked for. A
      // word that is no file here, and that no file was taken away or changed for, is none: `sort -S 10M a.txt`.
      const isThing = (r: string) => { const kind = isRoot || isSwitched || (isSent && c.isInDoc) ? undefined : kindOf(bare(r)); return kind === 'dir' ? /diff$/.test(name) : kind !== 'none' }
      isMore = isWalk || (!isAlone && files.some(f => !written.has(f) && readings(f, vars).some(r => r.includes('$') ? !maybe.size : isThing(r))))
      // The lines of a file that is here are known, so another program may well be given them. `jq` prints no line of one.
      isMore &&= isWalk || isRoot || isSwitched || (isFed && !files.every(isFile)) || files.some(f => /[$*?[]/.test(f)) || !(/^[jy]q$/.test(name) || isWorkedOn(c))
      isNone = isFilter || (!isWalk && isElse(files))
    } else if (isThere || OPENS.test(name)) {
      // The command it runs there: a word of its own with all that follows it, as `ssh` puts them together, or the words from the
      // first that prints files. What an option before it takes can have a blank too: `-o "ProxyCommand ssh jump"`.
      const prints = nameOf(args[at0] ?? ''), rest = args.slice(at0 + 1), there = at0 >= 0 ? filesOf(prints, rest) : []
      // A shell of Windows takes all behind its `/c` or `-Command` for one, and any name of its programs can start one.
      const blanks = isThere && depth < 2 ? args.flatMap((a, i) => /\s/.test(a) ? [i] : []) : [], theirs = name === 'powershell' ? args.findIndex(a => /^(?:\/{1,2}[ck]|-c(?:ommand)?)$/i.test(a)) + 1 || args.findIndex(a => !/^[-\/]/.test(a)) : args.findIndex(a => IS_THEIRS.test(a))
      const scripts = [...new Set([...isThere && depth < 2 && args[theirs] !== undefined ? [theirs] : [], ...blanks.slice(0, 1), ...blanks.slice(-1)])].map(i => read(args.slice(i).join(' ').replace(/^--?[\w-]+=/, ''))), script = scripts.find(x => !x.isMixed && x.away.length + x.here.length > 0) ?? scripts[0]
      if (script) take(script, true)
      const isCopy = args.some(a => /^(?:cp|pull|transfer)$/.test(a))
      own += put(away, isCopy ? args.filter(isEnv) : withNames(i, there, args.some(a => TAKES_IN.test(a))))
      const isTar = TAR.test(name), isSaved = (isTar || name === 'unzip') && !isUnpacked(c), { files, inside } = inArchive(c)
      if (OPENS.test(name) && !isSaved && !isCopy && !there.length) own += put(away, files)
      isMore = !isSaved && (isThere ? !isAlone && there.length > 0 : !isKeeping(name, args) && files.some(f => readings(f, vars).some(isOtherFile)))
      // A script says itself what it prints. `tar` takes a folder out with all that is in it, and none with `czf` and `tf`.
      isNone = isThere ? !!script || (isElse(there) && !isWalking(prints, rest))
        : (FETCHES.test(name) && isElse(inside, isTar || name.startsWith('7z') ? p => isOtherFile(p) && isFile(p) : undefined)) || (isTar && /^-?[A-Za-z]*[ct]/.test(args.find(a => /^-?[A-Za-z]+$/.test(a)) ?? ''))
    } else {
      // A program redact does not know: a file it names by its folder, as `/.env` alone is what code puts behind one. It prints one that
      // it is given, and more likely reads one in an option or a variable.
      const files = named([word, ...args]).filter(p => openAt(p) < 0 && /[^\\/][\\/][^\\/]+$/.test(p))
      for (const p of files) maybe.add(p)
      isMore = files.length > 0; own += filesOf(name, [word, ...args]).filter(a => !/^\w+=/.test(a) && isEnv(a)).length
    }
    // where they end in a file that nothing in the command reads, the lines it prints are of no other file
    if (isMore && !own && !picked?.length && isShown(c)) { if (end === undefined || isRead.has(end)) isMixed = true; else if (end) mixed.push(...paths([end])) }
    isOpen ||= !isNone; isAny ||= !isNone && (isFar || isRoot || [word, ...args].some(a => readings(a, vars).some(namesHolder)))
  }
  // more of them in the text than were seen: in code, or in a part that is no command
  const isCoded = [...command.matchAll(FAR)].length > seen.size
  return { away: [...away], here: [...here], maybe: [...maybe], isMixed, isOpen, isAny: isAny || isCoded, isCoded, into, mixed, taken }
}

// ---- How near a call came to redact's store, which holds every session's values

// `named`: it names the store, or prints its path before a line. `near`: it names Claude Code's folder or something in it, a
// folder around it, or an output Claude Code saved, or it works in such a folder.
export type Reach = 'named' | 'near' | undefined
// the store in a text, also as code spells it (`'plugins', 'store'`), but not another plugin's file there
const STORE_TEXT = /\.claude\b[^\n]{0,40}\bplugins\W{1,6}store\b(?![\\/]+(?!redact)[\w-]+\.json)|\bplugins\W{1,6}store\W{1,6}redact_/i
const STORE_LINE = /^(?:==> )?[^\n]{0,300}\bplugins[\\/]+store[\\/]+redact_[\w.-]*\.json(?::| <==|-\d+-|$)/im
// the same from a folder further in, which is the store's where the call is near it
const NEAR_LINE = /^(?:==> )?(?:[^\n:]{0,300}[\\/])?redact_[\w.-]*\.json(?::| <==|-\d+-|$)/im
const SAVED = /[\\/](?:tool-results|tasks)[\\/]|[\\/]claude-\d+[\\/]/
export const reachOf = (texts: readonly string[], paths: readonly string[], shown: string, config: string): Reach => {
  const store = `${config}/plugins/store`, printed = shown.replace(/\x1b\[[\d;]*[mK]/g, '')
  if (texts.some(t => STORE_TEXT.test(t) || t.includes(store)) || STORE_LINE.test(printed)) return 'named'
  let isNear = false
  for (const p of paths) {
    const isOpen = openAt(p) >= 0, at = isOpen ? folderOf(p) : p
    if (holds(store, at) && (isOpen || at === store || /^redact_/i.test(nameOf(at)))) return 'named'
    isNear ||= holds(at, store) || holds(config, at) || SAVED.test(p)
  }
  // `find ~ -name 'redact_*.json'`
  return isNear ? NEAR_LINE.test(printed) || texts.some(t => /\bredact[\w.-]*[*?]/i.test(t)) ? 'named' : 'near' : undefined
}

// ---- Outputs that come back later

// the ids of the outputs Claude Code saved to a file, as their paths name them, the path of one that was too long to show, and whether
// a text names the folder they are in
export const savedIds = (text: string) => [...text.matchAll(/[\\/](?:tasks|tool-results)[\\/]([\w-]+)\.(?:output|txt)\b/g)].map(m => m[1]!)
export const tooLong = (printed: string) => /saved to: ([^\n]{1,1000}[\\/]tool-results[\\/][\w-]+\.txt)/.exec(printed)?.[1]
export const namesSaved = (text: string) => /[\\/]tool-results(?![\w-])|[\\/]claude-\d+[\\/]\S{0,300}[\\/]tasks(?![\w-])/.test(text)
// a command with what printed such an output in place of its file: `cat …/tasks/b1.output` as `cat <(ssh web env)`
export const withSaved = (command: string, by: (id: string) => string | undefined) => command.replace(/[^\s;|&<>()`=]+/g, word => {
  const ran = by(/^(["']?)[^"']*[\\/](?:tasks|tool-results)[\\/]([\w-]+)\.(?:output|txt)\1$/.exec(word)?.[2] ?? '')
  return ran === undefined ? word : `<(${ran}\n)`
})
