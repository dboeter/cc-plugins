import { ENV_FILE, TEMPLATE } from './env'
import { commandsIn } from './words'

// What a call can have read, told from its text alone: the files and folders a shell command names or looks through, the env
// files a text names or a command prints, and how near it came to redact's store. What was printed of them is in printed.ts,
// and redact.tsx asks the file system for the rest.

// ---- Paths, with / throughout

const nameOf = (path: string) => path.replace(/^.*[\\/]/, '')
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
// Every reading of a word: `~` and the variables that are known filled in, its braces written out.
export const readings = (word: string, vars: Values): string[] => {
  let all = word.length > 2000 || !word.includes('{') ? [word] : braced(word)
  if (/^~(?=[\\/]|$)/.test(word)) all = all.map(w => (vars.get('HOME')?.[0] ?? '~') + w.slice(1))
  // a variable at a time, and what one holds is not read again
  const VAR = /\$(?:(\w+|[@*])|\{(\w+|[@*])(?::?-([^{}]*))?\})/
  return all.flatMap(w => {
    let done = [['', w]]
    for (let left = 8; left && done.some(([, rest]) => VAR.test(rest!)); left--) done = done.flatMap(([head, rest]) => {
      const m = VAR.exec(rest!)
      if (!m) return [[head!, rest!]]
      const to = rest!.slice(m.index + m[0].length), before = head! + rest!.slice(0, m.index)
      return (vars.get(m[1] ?? m[2]!) ?? [m[3] ?? m[0]]).map(v => [before + v, to])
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
  for (const words of commandsIn(command)) {
    words.forEach((raw, i) => {
      const all = readings(raw, vars), before = words[i - 1] ?? '', own = /^([A-Za-z_]\w*)=/.exec(raw)
      if (own) set(own[1]!, readings(raw.slice(own[0].length), vars))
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
    // `then for f in …` and `{ for f in …` too
    const loop = words.slice(words.findIndex(w => !/^(?:\{|do|then|else|!|time)$/.test(w)))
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
// Whether a command may take a file away, or put another in its place, before it ends.
export const removes = (command: string) => /(?:^|[\s;&|(`])(?:(?:rm|mv|unlink|shred|trash)\s|git\s+(?:\S+\s+){0,6}?(?:checkout|switch|stash|clean|reset|restore|rm|mv)\b)/.test(command)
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
const runs = (words: readonly string[]) => {
  let i = 0
  // its options, a number, and the name after `sudo -u`
  while (i < words.length && (BEFORE.test(words[i]!) || (i > 0 && (/^(?:-.*|\d+[smh]?|\{\})$/.test(words[i]!) || /^-[ugI]$/.test(words[i - 1]!))))) i++
  // `isFed`: its files come from `xargs`
  return { word: words[i] ?? '', name: nameOf(words[i] ?? ''), args: words.slice(i + 1), isRoot: words.slice(0, i).some(w => /^(?:sudo|doas)$/.test(w)), isFed: words.slice(0, i).includes('xargs') }
}
// Commands that print nothing of a file they are given, the words that close a group or a loop with them, and those that print it.
const SILENT = /^(?:\}|fi|done|esac|test|\[|\[\[|ls|ll|la|stat|echo|printf|touch|rm|rmdir|cp|mv|mkdir|chmod|chown|ln|install|which|type|export|set|unset|source|\.|cd|pushd|popd|wc|du|df|file|basename|dirname|realpath|readlink|sleep|read|trap|alias|declare|local|for|case|function|return|exit|true|false|:|code|vim?|nano|open|direnv|sha\d+sum|md5sum|shasum|cmp|find|fd|fdfind|scp|sftp|rsync|mktemp)$/
const PRINTS = /^(?:cat|tac|nl|head|tail|less|more|bat|batcat|sed|g?awk|mawk|cut|sort|uniq|tr|paste|comm|join|column|fold|fmt|rev|[ezf]?grep|rg|ag|ack|strings|xxd|hexdump|od|diff|colordiff|delta|jq|yq|tee)$/
// Those that run a command elsewhere, on another machine or in a container; and those that decrypt, unpack or fetch what they print.
const THERE = /^(?:ssh|sshpass|mosh|docker|docker-compose|podman|nerdctl|kubectl|oc|vagrant|multipass|lxc|wsl(?:\.exe)?|adb|ansible|su|runuser|chroot|heroku|fly(?:ctl)?|railway|gcloud|aws|az|gh)$/
const OPENS = /^(?:sops|gpg2?|age|rage|openssl|ansible-vault|dotenvx|op|vault|doppler|vercel|netlify|kubectl|oc|curl|wget|https?|xh|rclone|gsutil|gcloud|aws|az|gh|glab|tar|bsdtar|unzip|7z|zcat|gunzip|gzip|bzcat|xzcat|zstdcat)$/
// those of the first kind whose first word that is no option, or what one takes, is a pattern or a program, not a file
const SEARCH = /^(?:[ezf]?grep|rg|ag|ack|sed|g?awk|mawk|jq|yq)$/
const takes = (name: string, option: string) => (/awk$/.test(name) ? /^-[Fvf]$/ : name === 'sed' ? /^-[A-Za-z]*[efl]$/ : /^[jy]q$/.test(name) ? /^(?:--(?:arg|argjson|slurpfile|rawfile|indent|from-file)|-f)$/
  : SEARCH.test(name) ? /^(?:-[A-Za-z]*[ABCmefgtTjMdD]|--(?:regexp|file|include|exclude|exclude-dir|exclude-from|glob|iglob|type|type-not|max-count|max-depth|context|after-context|before-context))$/
  : name === 'curl' ? /^(?:-[dFT]|--(?:form|data(?:-\w+)?|upload-file))$/ : /^--(?:exclude|exclude-from|include|ignore|env-file)$/).test(option)
// the words of a command that can be a file it prints: no option or `-`, nothing an option takes, and no pattern
const filesOf = (name: string, args: readonly string[]) => {
  const all = args.filter((a, i) => !/^-/.test(a) && !takes(name, args[i - 1] ?? ''))
  return SEARCH.test(name) && !args.some(a => /^(?:-[A-Za-z]*[ef]|--(?:regexp|file|expression|from-file)(?:=.*)?)$/.test(a)) ? all.slice(1) : all
}
// whether a path is a file's with a name of its own, no env file's and no folder's
export const isOtherFile = (path: string) => /[^\/]\.[A-Za-z]\w*$/.test(path) && !isEnvPath(path)
// What git prints of files: `show`, `diff` and the like do, `log` with its patches alone, and none asked for names or numbers.
// `isAll`: whether it prints those of a commit or a folder, whatever they are.
const gitFiles = (args: readonly string[], isFiltered: boolean): { files: string[]; isAll: boolean } => {
  const at = args.findIndex(a => /^(?:show|diff(?:-tree|-index|-files)?|log|stash|blame|annotate|cat-file|grep|whatchanged|format-patch|archive)$/.test(a)), rest = args.slice(at + 1)
  if (at < 0) return { files: [], isAll: false }
  const names = filesOf(args[at] === 'grep' ? 'grep' : 'git', rest)
  // a diff has its files in headings, unless something filters it; `HEAD:.env` and `blame` have none
  const isBare = /^(?:blame|annotate|cat-file|grep|archive)$/.test(args[at]!), files = isBare || isFiltered ? names : names.filter(a => a.includes(':'))
  const isPatch = rest.some(a => /^(?:-p|-u|--patch|--patch-with-stat|-U\d+|--unified(?:=\d+)?|--cc|-L.*)$/.test(a))
  const isShort = /^(?:log|stash|whatchanged)$/.test(args[at]!) || rest.some(a => /^(?:--(?:stat|shortstat|numstat|dirstat|summary|name-only|name-status|no-patch|quiet|check)(?:=.*)?)$/.test(a) || (a === '-s' && !/^(?:blame|annotate)$/.test(args[at]!)))
  if (!isPatch && isShort) return { files: [], isAll: false }
  // `HEAD:x.sh` is a file, `:!dist` is what to leave out, and behind `--` stand paths alone. A hash can be a file's text.
  const only = rest.includes('--') ? rest.slice(rest.indexOf('--') + 1) : /^(?:archive|grep)$/.test(args[at]!) ? names.slice(args[at] === 'grep' ? 0 : 1) : []
  const isUnsaid = args[at] === 'grep' ? names.length > 0 && rest.some(a => /^(?:-[A-Za-z]*h[A-Za-z]*|--no-filename)$/.test(a)) : /^(?:archive|show|cat-file)$/.test(args[at]!) || (isFiltered && !isBare)
  return { files, isAll: isUnsaid && !names.some(a => /^[^:(!]*:[^:(!]/.test(a)) && !(only.length > 0 && only.every(isOtherFile)) }
}
// whether what unpacks an archive prints the files in it, rather than save them
const isUnpacked = (name: string, args: readonly string[]) => args.some(a => (name === 'unzip' ? /^-[A-Za-z]*[pc]/ : /^-?[A-Za-z]*O[A-Za-z]*$|^--to-(?:stdout|command)/).test(a))
// Whether the names a command picks go on to another that prints the files: from within a substitution, through `xargs` or
// `read`, or by `find -exec`, as the text around the name says.
const isPassedOn = (command: string) => [...command.matchAll(ENV_NAME)].slice(0, 100).some(m => {
  const before = command.slice(0, m.index), after = command.slice(m.index, m.index + 1000)
  return before.lastIndexOf('$(') > before.lastIndexOf(')') || (before.match(/`/g)?.length ?? 0) % 2 === 1 || /^[^;&\n]*?(?:\|[^;&\n]*\b(?:xargs|read|mapfile|readarray)\b|\s-(?:exec|execdir|ok|okdir|x|X)\s)/.test(after)
})
// What a command picks files by, for itself or another to print, when that is a name: `find -name`, a grep that filters a
// list, `grep -r --include`. Not what it leaves out, nor what it looks for in a file.
const picksBy = (name: string, args: readonly string[]) => {
  const own = args.flatMap((a, i) => (/^--(?:include|glob|iglob)=([^!].*)$/.exec(a)?.[1] ?? (/^(?:--(?:include|glob|iglob)|-g)$/.test(args[i - 1] ?? '') && /^(?:[efz]?grep|rg)$/.test(name) && a[0] !== '!' ? a : [])))
  if (name === 'find') return { own, others: args.filter((_, i) => /^-i?(?:name|path|wholename|regex)$/.test(args[i - 1] ?? '') && !/^(?:!|-not)$/.test(args[i - 2] ?? '')) }
  if (/^(?:fd|fdfind|locate|plocate|mdfind|ls)$/.test(name)) return { own, others: args.filter((a, i) => a[0] !== '-' && !/^(?:-E|--exclude)$/.test(args[i - 1] ?? '')) }
  if (name === 'git') return { own, others: args.includes('ls-files') ? args.slice(args.indexOf('ls-files') + 1).filter(a => !/^(?:-|:[!(^])/.test(a)) : [] }
  if (/^(?:echo|printf)$/.test(name)) return { own, others: args }
  const isList = /^[ef]?grep$/.test(name) && !args.some(a => /^(?:-[A-Za-z]*[vrRlLcq]|--(?:invert-match|recursive|files-with|files-without|count|quiet))/.test(a)) && !filesOf(name, args).length
  return { own, others: isList ? args : [] }
}
// Whether a command holds nothing that can lead it to a file other than by the name it gives: no code, no quotes, and no
// program that may work in a folder of its own, as `pnpm --filter web exec cat .env` does.
export const isPlain = (command: string) => /^[\w\s./~@%+,:=|;&>-]*$/.test(command) && commandsIn(command).map(runs).every(c => !c.name || c.name === 'git' || [PRINTS, SILENT, THERE, OPENS].some(k => k.test(c.name)))
// the variables of a function or a script with what it is given: `$1`, `$2` and all of them, `$@`
const withArgs = (vars: Values, calls: readonly (readonly string[])[]): Values => {
  const all = new Map(vars), add = (name: string, words: readonly string[]) => { all.set(name, [...new Set([...all.get(name) ?? [], ...words])].slice(0, MANY)) }
  for (const args of calls.slice(0, MANY)) for (const [i, a] of args.slice(0, MANY).entries()) for (const name of [String(i + 1), '@', '*']) add(name, readings(a, vars))
  return all
}
// The env files a command prints. `away`: where redact can't read them: on another machine, as another user, or as they were
// while git had other files in place. `here`: by a path of this machine, which redact may be able to read. Only one that a
// command which prints files is given: not one that a search looks for or leaves out, nor one that is only named. `maybe`: one
// that may be printed beside other files, as it is picked by name or given to a program redact does not know. `isMixed`: whether
// the command prints something else too, so that a line can be from there. `isOpen`: whether it prints a file whose name only the
// shell knows, from a variable, a substitution or `xargs`: that can be any that a function, a loop or another shell is given.
// `isAny`: whether that file is one redact can't read, or the command prints all of a commit's changes behind a filter, or of an
// archive's files: any of them can be an env file, and nothing names it.
type Printed = { away: string[]; here: string[]; maybe: string[]; isMixed: boolean; isOpen: boolean; isAny: boolean }
export const printedBy = (command: string, known: Values = new Map(), depth = 0, isPiped = false): Printed => {
  const away = new Set<string>(), here = new Set<string>(), maybe = new Set<string>(), all = commandsIn(command).map(runs), given: string[] = []
  let isMixed = false, isOpen = false, isAny = false
  // a function that the command makes itself prints what the commands in it do, with `$1` and `$@` as it is called
  const functions = new Set([...command.matchAll(/([\w-]+)[ \t]*\(\)/g)].map(m => m[1]!)), calls = all.flatMap(c => functions.has(c.name) && c.args.length ? [c.args] : c.name === 'set' && c.args[0] === '--' ? [c.args.slice(1)] : [])
  // a script within the command has variables of its own
  const vars = depth || calls.length ? pathsIn(command, withArgs(known, calls)).vars : known
  // a script handed to `ssh host <<EOF` runs there
  const isFed = command.includes('<<') && all.some(c => THERE.test(c.name))
  const isSwitched = all.some(c => c.name === 'git' && c.args.some(a => /^(?:checkout|switch|restore|stash|reset|pull|merge|rebase)$/.test(a)))
  // whether a filter stands behind a diff of git's, or behind the group, the loop or the script it is in
  const isDiff = (x: string) => /\b(?:git|gh)\b/.test(x) && /\b(?:show|diff|log|stash|whatchanged|format-patch)\b/.test(x), closed = [...command.matchAll(/(?:[})]|\b(?:done|fi|esac))[ \t]*(?:2>&1[ \t]*)?\|(?!\|)/g)].at(-1)?.index ?? 0
  const isFiltered = isPiped || isDiff(command.slice(0, closed)) || command.split(/[;&\n]|\|\|/).some(line => line.split('|').slice(0, -1).some(isDiff))
  const passesOn = isPassedOn(command)
  // one that can stand for an env file and for another prints both
  const named = (words: readonly string[]) => words.flatMap(w => { const of = readings(w, vars).map(r => envPathsIn(r, vars)); if (of.some(p => p.length) && of.some(p => !p.length)) isMixed = true; return of.flat() })
  // how many env files there are among these, with one that a command before it prints too
  const put = (to: Set<string>, words: readonly string[]) => { const all = named(words); for (const p of all) to.add(p); return all.length }
  for (const { word, name, args, isRoot, isFed: isGiven } of all) {
    const by = picksBy(name, args)
    put(maybe, passesOn ? [...by.own, ...by.others] : by.own)
    if (functions.has(name) || /^(?:\}|fi|done|esac|set)$/.test(name)) given.push(...args)
    if (!name || SILENT.test(name) || functions.has(name) || (name === 'git' && args.includes('archive') && !all.some(c => /^(?:bsd)?tar$/.test(c.name) && isUnpacked(c.name, c.args)))) continue
    // a command handed to another shell of this machine
    const at = name === 'eval' ? 0 : /^(?:ba|da|k|z)?sh$/.test(name) ? args.findIndex(a => /^-[a-z]*c$/.test(a)) + 1 || args.length : args.length
    if (at < args.length && depth < 2) {
      const script = name === 'eval' ? args.join(' ') : args[at]!
      const more = name === 'eval' ? [] : args.slice(at + 1)
      given.push(...more)
      const x = printedBy(script, more.length ? withArgs(new Map([...vars, ['0', readings(more[0]!, vars)]]), [more.slice(1)]) : vars, depth + 1, isFiltered)
      for (const [to, from] of [[away, x.away], [isRoot ? away : here, x.here], [maybe, x.maybe]] as const) for (const p of from) to.add(p)
      isMixed ||= x.isMixed; isOpen ||= isGiven || x.isOpen; isAny ||= x.isAny
      continue
    }
    // whether it prints something of its own, rather than filter what another prints, and the files it does that redact can't read
    let isSource = true, own = 0, far: readonly string[] = []
    const isUnknown = (w: string) => readings(w, vars).some(x => /[$`]/.test(x))
    if (name === 'git') { const { files, isAll } = gitFiles(args, isFiltered); own = put(away, far = files); isAny ||= isAll && !own; isSource = gitFiles(args, true).files.length > 0 || args.some(a => /^(?:show|diff|-p)$/.test(a)) }
    else if (PRINTS.test(name)) { const files = filesOf(name, args); own = put(isRoot || isFed || isSwitched ? away : here, files); isSource = isGiven || (files.length > 0 && !/^(?:tee|tr)$/.test(name)) }
    else if (THERE.test(name) || OPENS.test(name)) {
      // the command it runs there: a word of its own, or the words from the first that prints files
      const at = args.findIndex(a => PRINTS.test(nameOf(a)))
      if (THERE.test(name)) own = put(away, far = at < 0 ? [] : filesOf(nameOf(args[at]!), args.slice(at + 1)))
      if (THERE.test(name) && depth < 2) for (const a of args) if (/\s/.test(a)) { const x = printedBy(a.replace(/^--?[\w-]+=/, ''), vars, depth + 1, isFiltered); for (const p of [...x.away, ...x.here, ...x.maybe]) { away.add(p); own++ } isMixed ||= x.isMixed; isOpen ||= x.isOpen; isAny ||= x.isAny || x.isOpen }
      const isTar = /^(?:bsd)?tar$/.test(name), isSaved = (isTar || name === 'unzip') && !isUnpacked(name, args)
      // the first word of `tar xOf -` is no file
      const files = filesOf(name, args).filter((a, i) => !/^@|=@/.test(a) && !(isTar && i === 0 && /^[A-Za-z]+$/.test(a)))
      if (OPENS.test(name) && !isSaved) own += put(away, far = [...far, ...files])
      // all that is in an archive, or in a folder of it
      const inside = files.filter(a => !/\.(?:t[gbx]z\d?|tar|zip|7z|jar|gz|xz|bz2|zst)$/i.test(a))
      isAny ||= (isTar || /^(?:unzip|7z)$/.test(name)) && !isSaved && files.length > inside.length && !inside.some(isOtherFile) && !own
      if (name === 'gh' && args[0] === 'pr' && args[1] === 'diff') isAny ||= isFiltered
      // one that is given no file reads what another prints, and one that saves its files prints nothing
      isSource = !isSaved && (THERE.test(name) || files.length > 0)
      // a program redact does not know: a file it names by its folder, as `/.env` alone is what code puts behind one
    } else for (const p of named([word, ...args])) if (openAt(p) < 0 && /[^\/]\/[^\/]+$/.test(p)) maybe.add(p)
    if (isSource && !own) isMixed = true
    if (!own) { isOpen ||= isGiven || args.some(isUnknown); isAny ||= (isGiven && (name === 'git' || THERE.test(name))) || far.some(a => isUnknown(a.replace(/^[^:]*:/, ''))) }
  }
  if (isOpen) put(maybe, given)
  return { away: [...away], here: [...here], maybe: [...maybe], isMixed, isOpen, isAny }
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

// the ids of the outputs Claude Code saved to a file, as their paths name them
export const savedIds = (text: string) => [...text.matchAll(/[\\/](?:tasks|tool-results)[\\/]([\w-]+)\.(?:output|txt)\b/g)].map(m => m[1]!)
