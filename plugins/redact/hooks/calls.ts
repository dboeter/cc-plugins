import { ENV_FILE, TEMPLATE, envValues, type EnvValue } from './env'

// What a call can have read, told from its text alone: the files and folders a shell command names or looks through, the env
// files a text names, the lines of one that were printed, and how near it came to redact's store. redact.tsx asks the file
// system for the rest.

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

// ---- The words of a shell command

// an escaped character or joined lines, a quoted text, blanks, what ends a command, redirects, or plain characters
const PIECE = /\\[\s\S]|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[ \t\r]+|[\n;&|()`]|[<>]+|[^\s\\'"\n;&|()`<>]+|[\s\S]/y
const HEREDOC = /<<(?!<)-?[ \t]*(?:\\?([\w.-]+)|'([^'\n]+)'|"([^"\n]+)")/y
// the end of a heredoc's body that starts at `from`, and of what ends it: its name, on a line of its own or before a `)`
const docEnd = (text: string, from: number, name: string) => {
  const stop = new RegExp(`^\\t*${name.replace(/[^\w ]/g, '\\$&')}(?:$|(?=\\)))`, 'gm')
  stop.lastIndex = from
  return { end: stop.exec(text)?.index ?? text.length, to: stop.lastIndex || text.length }
}
// A text in double quotes, from the first one on: where it ends, and the commands in it. A `$(…)` has quotes, heredocs and
// comments of its own, and a `case` in it a `)` that closes nothing; in backticks some characters have a backslash more.
// Undefined where something in it is left open. `esac`: where the last one stands.
const SPAN = /`((?:[^`\\]|\\[\s\S])*)`|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'/y
// what has a meaning in either
const MARK = /[\\"'`$()<\n#]|\b(?:case|esac)\b/g
const unslashed = (s: string) => s.replace(/\\(?:(["\\$`])|\n)/g, '$1')
const quotedAt = (text: string, start: number, esac: number): { to: number; inner: string[] } | undefined => {
  const open = ['"'], inner: string[] = [], docs: string[] = []
  let from = 0
  for (let i = start + 1; ;) {
    MARK.lastIndex = i
    const c = MARK.exec(text)?.[0]
    if (!c) return undefined
    i = MARK.lastIndex
    const at = i - c.length, isText = open.at(-1) === '"'
    HEREDOC.lastIndex = SPAN.lastIndex = at
    const doc = c === '<' && !isText ? HEREDOC.exec(text) : null
    if (doc) { docs.push((doc[1] ?? doc[2] ?? doc[3])!); i = HEREDOC.lastIndex }
    else if (c === '\\') i++
    else if (c === '`' || (!isText && (c === "'" || text.startsWith("$'", at)))) {
      const m = SPAN.exec(text)
      if (!m) return undefined
      if (open.length === 1) inner.push(unslashed(m[1]!))
      i = SPAN.lastIndex
    } else if (c === '"' && !isText) open.push(c)
    else if (c === (isText ? '"' : ')')) {
      if (open.at(-1) === 'case') continue
      open.pop()
      if (!open.length) return { to: i, inner }
      if (open.length === 1) inner.push(text.slice(from, at))
    } else if (isText ? text.startsWith('$(', at) : c === '(') {
      if (isText) i++
      if (open.length === 1) from = i
      open.push('(')
    } else if (isText) continue
    else if (c === '\n') for (const name of docs.splice(0)) i = docEnd(text, i, name).to
    else if (/[#ce]/.test(c[0]!) && /[\s;&|()]/.test(text[at - 1]!)) {
      if (c === '#') { i = text.indexOf('\n', i); if (i < 0) return undefined }
      else if (c === 'case' && at < esac) open.push(c)
      else if (c === 'esac' && open.at(-1) === 'case') open.pop()
    }
  }
}
// The simple commands of a command, each as its words, their quotes and backslashes undone. One in a substitution is one too,
// and so is each line of a heredoc, which another shell may run. A comment is none.
export const commandsIn = (text: string, depth = 0): string[][] => {
  const all: string[][] = [], docs: string[] = [], esac = text.lastIndexOf('esac')
  // in a text that is no command, many quotes can have something left open, and each is looked at to the end
  let words: string[] = [], word: string | undefined, tries = 5
  const endWord = () => { if (word !== undefined) words.push(word); word = undefined }
  const end = () => { endWord(); if (words.length) all.push(words); words = [] }
  for (let i = 0; i < text.length;) {
    if (text[i] === '#' && word === undefined) { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl; continue }
    const quoted = text[i] === '"' && tries > 0 ? quotedAt(text, i, esac) : undefined
    if (text[i] === '"' && !quoted) tries--
    if (quoted) {
      word = (word ?? '') + unslashed(text.slice(i + 1, quoted.to - 1))
      if (depth < 3) for (const x of quoted.inner) all.push(...commandsIn(x, depth + 1))
      i = quoted.to
      continue
    }
    HEREDOC.lastIndex = PIECE.lastIndex = i
    const doc = text[i] === '<' ? HEREDOC.exec(text) : null
    if (doc) { endWord(); docs.push((doc[1] ?? doc[2] ?? doc[3])!); i = HEREDOC.lastIndex; continue }
    const p = PIECE.exec(text)![0], c = p[0]!
    i = PIECE.lastIndex
    if (c === '\n' && docs.length) {
      // each body up to the line that ends it, read on its own, as a quote in it may be an apostrophe
      end()
      for (const name of docs.splice(0)) {
        const { end: stop, to } = docEnd(text, i, name)
        if (depth < 3) all.push(...commandsIn(text.slice(i, stop), depth + 1))
        i = to
      }
    } else if (p === '\\\n') continue
    else if (/[ \t\r<>]/.test(c)) endWord()
    else if (/[\n;&|()`]/.test(c)) end()
    else {
      word = (word ?? '') + (c === '\\' ? p.slice(1) : c === "'" ? p.slice(1, -1) : p.startsWith("$'") ? p.slice(2, -1).replace(/\\(['"\\])/g, '$1') : c === '"' ? unslashed(p.slice(1, -1)) : p)
      if (c === '"' && depth < 3) for (const m of p.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)) all.push(...commandsIn(m[1] ?? m[2]!, depth + 1))
    }
  }
  end()
  return all
}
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
  const VAR = /\$(?:(\w+)|\{(\w+)(?::?-([^{}]*))?\})/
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
    if (words[0] === 'for' && words[2] === 'in') set(words[1]!, words.slice(3).flatMap(w => readings(w, vars)))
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
// Whether a command writes what it finds to a file rather than print it.
export const savesOutput = (command: string) => /(?<![\d&>=-])>{1,2}(?![&>]|\s*\/dev\/null)|\btee\s/.test(command)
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
const ENV_NAME = /\.(?:env(?:rc)?|dev\.vars|flaskenv)(?![A-Za-z0-9])(?:\.[\w-]+)*/gi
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
// Commands that print nothing of a file they are given, and those that print it.
const SILENT = /^(?:test|\[|\[\[|ls|ll|la|stat|echo|printf|touch|rm|rmdir|cp|mv|mkdir|chmod|chown|ln|install|which|type|export|set|unset|source|\.|cd|pushd|popd|wc|du|df|file|basename|dirname|realpath|readlink|sleep|read|trap|alias|declare|local|for|case|function|return|exit|true|false|:|code|vim?|nano|open|direnv|sha\d+sum|md5sum|shasum|cmp|find|fd|fdfind|scp|sftp|rsync|mktemp)$/
const PRINTS = /^(?:cat|tac|nl|head|tail|less|more|bat|batcat|sed|g?awk|mawk|cut|sort|uniq|tr|paste|column|fold|fmt|rev|[ezf]?grep|rg|ag|ack|strings|xxd|hexdump|od|diff|colordiff|delta|jq|yq|tee)$/
// Those that run a command elsewhere, on another machine or in a container; and those that decrypt, unpack or fetch what they print.
const THERE = /^(?:ssh|sshpass|mosh|docker|docker-compose|podman|nerdctl|kubectl|oc|vagrant|multipass|lxc|wsl(?:\.exe)?|adb|ansible|su|runuser|chroot|heroku|fly(?:ctl)?|railway|gcloud|aws|az|gh)$/
const OPENS = /^(?:sops|gpg2?|age|rage|openssl|ansible-vault|dotenvx|op|vault|doppler|vercel|netlify|kubectl|oc|curl|wget|https?|xh|rclone|gsutil|gcloud|aws|az|gh|glab|tar|bsdtar|unzip|7z|zcat|gunzip|gzip|bzcat|xzcat|zstdcat)$/
// those of the first kind whose first word that is no option, or what one takes, is a pattern or a program, not a file
const SEARCH = /^(?:[ezf]?grep|rg|ag|ack|sed|g?awk|mawk|jq|yq)$/
const takes = (name: string, option: string) => (/awk$/.test(name) ? /^-[Fvf]$/ : name === 'sed' ? /^-[A-Za-z]*[efl]$/ : /^[jy]q$/.test(name) ? /^(?:--(?:arg|argjson|slurpfile|rawfile|indent|from-file)|-f)$/
  : SEARCH.test(name) ? /^(?:-[A-Za-z]*[ABCmefgtTjMdD]|--(?:regexp|file|include|exclude|exclude-dir|exclude-from|glob|iglob|type|type-not|max-count|max-depth|context|after-context|before-context))$/
  : name === 'curl' ? /^(?:-[dFT]|--(?:form|data(?:-\w+)?|upload-file))$/ : /^--(?:exclude|exclude-from|include|ignore|env-file)$/).test(option)
// the words of a command that can be a file it prints: no option, nothing an option takes, and no pattern
const filesOf = (name: string, args: readonly string[]) => {
  const all = args.filter((a, i) => !/^-./.test(a) && !takes(name, args[i - 1] ?? ''))
  return SEARCH.test(name) && !args.some(a => /^(?:-[A-Za-z]*[ef]|--(?:regexp|file|expression|from-file)(?:=.*)?)$/.test(a)) ? all.slice(1) : all
}
// What git prints of files: `show`, `diff` and the like do, `log` with its patches alone, and none asked for names or numbers.
const gitFiles = (args: readonly string[], isFiltered: boolean) => {
  const at = args.findIndex(a => /^(?:show|diff|log|stash|blame|annotate|cat-file|grep|whatchanged)$/.test(a)), rest = args.slice(at + 1)
  if (at < 0) return []
  const names = filesOf(args[at] === 'grep' ? 'grep' : 'git', rest)
  // a diff has its files in headings, unless something filters it; `HEAD:.env` and `blame` have none
  const isBare = /^(?:blame|annotate|cat-file|grep)$/.test(args[at]!), files = isBare || isFiltered ? names : names.filter(a => a.includes(':'))
  const isPatch = rest.some(a => /^(?:-p|-u|--patch|--patch-with-stat|-U\d+|--unified(?:=\d+)?|--cc|-L.*)$/.test(a))
  const isShort = /^(?:log|stash|whatchanged)$/.test(args[at]!) || rest.some(a => /^(?:--(?:stat|shortstat|numstat|dirstat|summary|name-only|name-status|no-patch|quiet|check)(?:=.*)?|-s)$/.test(a))
  return isPatch || !isShort ? files : []
}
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
  const isList = /^[ef]?grep$/.test(name) && !args.some(a => /^(?:-[A-Za-z]*[vrRlLcq]|--(?:invert-match|recursive|files-with|files-without|count|quiet))/.test(a)) && !filesOf(name, args).length
  return { own, others: isList ? args : [] }
}
// Whether a command holds nothing that can lead it to a file other than by the name it gives: no code, no quotes, and no
// program that may work in a folder of its own, as `pnpm --filter web exec cat .env` does.
export const isPlain = (command: string) => /^[\w\s./~@%+,:=|;&>-]*$/.test(command) && commandsIn(command).map(runs).every(c => !c.name || c.name === 'git' || [PRINTS, SILENT, THERE, OPENS].some(k => k.test(c.name)))
// The env files a command prints. `away`: where redact can't read them: on another machine, as another user, or as they were
// while git had other files in place. `here`: by a path of this machine, which redact may be able to read. Only one that a
// command which prints files is given: not one that a search looks for or leaves out, nor one that is only named. `maybe`: one
// that may be printed beside other files, as it is picked by name or given to a program redact does not know. `isMixed`: whether
// the command prints something else too, so that a line can be from there.
type Printed = { away: string[]; here: string[]; maybe: string[]; isMixed: boolean }
export const printedBy = (command: string, vars: Values = new Map(), depth = 0): Printed => {
  const away = new Set<string>(), here = new Set<string>(), maybe = new Set<string>(), all = commandsIn(command).map(runs)
  let isMixed = false
  // a script handed to `ssh host <<EOF` runs there
  const isFed = command.includes('<<') && all.some(c => THERE.test(c.name))
  const isSwitched = all.some(c => c.name === 'git' && c.args.some(a => /^(?:checkout|switch|restore|stash|reset|pull|merge|rebase)$/.test(a)))
  // whether a filter stands behind a diff of git's
  const isFiltered = command.split(/[;&\n]|\|\|/).some(line => line.split('|').slice(0, -1).some(x => /\bgit\b/.test(x) && /\b(?:show|diff|log|stash|whatchanged)\b/.test(x)))
  const passesOn = isPassedOn(command)
  const put = (to: Set<string>, words: readonly string[]) => { for (const p of words.flatMap(w => envPathsIn(w, vars))) to.add(p) }
  for (const { word, name, args, isRoot, isFed: isGiven } of all) {
    const by = picksBy(name, args), had = away.size + here.size
    put(maybe, passesOn ? [...by.own, ...by.others] : by.own)
    if (!name || SILENT.test(name)) continue
    // whether it prints something of its own, rather than filter what another prints
    let isSource = true
    if (name === 'git') { put(away, gitFiles(args, isFiltered)); isSource = gitFiles(args, true).length > 0 || args.some(a => /^(?:show|diff|-p)$/.test(a)) }
    else if (PRINTS.test(name)) { const files = filesOf(name, args); put(isRoot || isFed || isSwitched ? away : here, files); isSource = isGiven || (files.length > 0 && !/^(?:tee|tr)$/.test(name)) }
    else if (THERE.test(name) || OPENS.test(name)) {
      // the command it runs there: a word of its own, or the words from the first that prints files
      const at = args.findIndex(a => PRINTS.test(nameOf(a)))
      if (THERE.test(name)) put(away, at < 0 ? [] : filesOf(nameOf(args[at]!), args.slice(at + 1)))
      if (THERE.test(name) && depth < 2) for (const a of args) if (/\s/.test(a)) { const x = printedBy(a.replace(/^--?[\w-]+=/, ''), vars, depth + 1); for (const p of [...x.away, ...x.here, ...x.maybe]) away.add(p); isMixed ||= x.isMixed }
      const isSaved = /^(?:tar|bsdtar)$/.test(name) ? !args.some(a => /^-?[A-Za-z]*O[A-Za-z]*$|^--to-(?:stdout|command)/.test(a)) : name === 'unzip' && !args.some(a => /^-[A-Za-z]*[pc]/.test(a))
      if (OPENS.test(name) && !isSaved) put(away, filesOf(name, args).filter(a => !/^@|=@/.test(a)))
      // a program redact does not know: a file it names by its folder, as `/.env` alone is what code puts behind one
    } else for (const p of [word, ...args].flatMap(w => envPathsIn(w, vars))) if (openAt(p) < 0 && /[^\/]\/[^\/]+$/.test(p)) maybe.add(p)
    if (isSource && away.size + here.size === had) isMixed = true
  }
  return { away: [...away], here: [...here], maybe: [...maybe], isMixed }
}

// ---- The lines of one that were printed

// A line without what a tool put before it: colour codes, Read's number, the graph of `git log --graph`, and who wrote it (`git blame`).
const shownLine = (line: string) => line.replace(/\x1b\[[\d;]*[mK]/g, '').replace(/^\s*\d+(?:\t|→)/, '').replace(/^[*|][ |\\\/_]*/, '').replace(/^\^?[0-9a-f]{7,64} (?:[^\n(]{0,300} )?\([^\n]{1,300}? \d+\) ?/, '')
// `git diff --word-diff` has a line as it was and as it is in one, `[-KEY=old-]{+KEY=new+}` or `KEY=[-old-]{+new+}`: both.
const byWord = (line: string) => /\[-.*?-\]|\{\+.*?\+\}/.test(line) ? [line.replace(/\{\+.*?\+\}/g, '').replace(/\[-(.*?)-\]/g, '$1'), line.replace(/\[-.*?-\]/g, '').replace(/\{\+(.*?)\+\}/g, '$1')] : [line]
const OWN = /^(?:export\s+)?[A-Za-z_][\w.-]*=/
// A key wherever it stands on a line, but in a URL: `echo "it was $(git show …)"` has text before the first, `paste -sd,` puts a
// comma between them, and a patch has a line from above the change in `@@ -9,7 +9,7 @@ KEY=value`.
const ANY_KEY = /(?<![\w.?&\/-])(?:export\s+)?[A-Za-z_][\w.-]*=(?=\S)/g
// what stands in a diff beside its lines
const DIFF_LINE = /^(?:[-+ @\\]|index |(?:new|deleted|old) (?:file )?mode |similarity |(?:rename|copy) |Binary )/
const HEADING = /^\s*(?:==> (.+) <==|(?:\+\+\+|---) (?:[ab]\/)?([^\t]+)|diff --git a\/.+ b\/(.+))/
const PATH_BEFORE = /^(.{1,400}?)([:-])(?:\d+\2)?(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/
// The `KEY=value` lines a tool printed of an env file, each with the file it is from. Lines of other files stay out: their
// path stands before the line (`grep -r`), or in a heading above it (`head`, a diff). A line with neither is from `whole`,
// the env file the call printed from elsewhere, if it did; where the call printed more (`!isSure`) and most of it is no env
// file's, only one with a key in capitals, as code sets `password=…` too. Only as an env file writes one, with no blank around the `=`. A tool
// that answers in JSON has the text in its strings. `line`: one with neither, which another file may hold, and one behind the
// heading `head` prints, as the output of the next command has none (`isHead`).
export const printedValues = (printed: string, whole: string | undefined, stringsIn: (v: unknown) => string[], isSure = false) => {
  const found: (EnvValue & { file: string; line?: string; isHead?: boolean })[] = []
  let texts = [printed]
  if (/^\s*[[{"]/.test(printed)) try { texts = stringsIn(JSON.parse(printed)) } catch {}
  for (const s of texts) {
    // a line without its number, and without the mark of a diff
    const bare = (line: string, isDiff: boolean) => { const rest = line.replace(/^\s*\d+[:-]/, ''); return isDiff || !OWN.test(rest.trimStart()) ? rest.replace(/^\s*[+<>-] ?/, '') : rest }
    // no line of an env file is longer; one in colour can be a diff's by word
    const lines = s.split(/\r?\n/).filter(l => l.trim() && l.length <= 20_000).flatMap(l => byWord(shownLine(l)).map((line, _, both) => ({ line, isByWord: both.length > 1 || l.includes('\x1b[') })))
    const isFile = whole !== undefined && lines.filter(l => /^#|^(?:export\s+)?[A-Za-z_][\w.-]*=/.test(bare(l.line, false))).length * 2 >= lines.length, hasWords = lines.some(l => l.isByWord)
    let from = whole, isDiff = false, isHead = false
    for (const { line } of lines) {
      const heading = HEADING.exec(line)
      if (heading) {
        const path = heading.slice(1).find(Boolean)!
        isHead = line.trimStart().startsWith('==>')
        isDiff ||= !isHead
        // a file made or removed is /dev/null on one side
        if (path !== '/dev/null') from = isEnvPath(path) ? path : undefined
        continue
      }
      if (isDiff && !isHead && from !== whole && !hasWords && !DIFF_LINE.test(line)) { from = whole; isDiff = false }
      const rest = bare(line, isDiff), isOwn = OWN.test(rest.trimStart()), path = isOwn ? null : PATH_BEFORE.exec(line)
      if (path && isEnvPath(path[1]!)) { found.push(...envValues(line.slice(path[0].length)).map(x => ({ ...x, file: path[1]! }))); continue }
      if (from === undefined) continue
      for (const at of [...isOwn ? [-1] : [], ...[...rest.matchAll(ANY_KEY)].slice(0, 200).map(m => m.index)]) {
        const own = rest.slice(Math.max(0, at))
        if (from === whole && !isFile && !isSure && !/^(?:export\s+)?[A-Z][A-Z0-9_]*=/.test(own)) continue
        found.push(...envValues(own, at < 0 ? undefined : 1).map(x => ({ ...x, file: from!, line: from === whole || isHead ? own.trim() : undefined, isHead: isHead && from !== whole })))
      }
    }
  }
  return found
}
// the env files whose path a tool printed: before a line, in a heading, or anywhere in one
export const envPathsPrinted = (printed: string) => {
  const found = new Set<string>()
  let left = 300
  for (const raw of printed.split(/\r?\n/)) {
    if (raw.length > 20_000 || raw.search(ENV_NAME) < 0) continue
    if (!left--) break
    const line = shownLine(raw), path = HEADING.exec(line)?.slice(1).find(Boolean) ?? PATH_BEFORE.exec(line)?.[1]
    if (path !== undefined && isEnvPath(path)) { found.add(path); continue }
    for (const p of envPathsIn(line.slice(0, 2000))) found.add(p)
    // `My Projects/shop/.env:12:…`, as a search prints it
    const start = /^(.{1,400}?\.[\w.-]+?)(?:[:-]\d+[:-]|:|$)/.exec(line)?.[1]
    if (start?.includes(' ') && isEnvPath(start)) found.add(start)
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
