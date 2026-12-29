import { ENV_FILE, TEMPLATE, envValues } from './env'

// What a call can have read, told from its text alone: the files and folders a shell command names or looks through, the env
// files a text names, the lines of one that were printed, and how near it came to redact's store. redact.tsx asks the file
// system for the rest.

// ---- Paths, with / throughout

const nameOf = (path: string) => path.replace(/^.*[\\/]/, '')
// a path as seen from a folder, its `.` and `..` worked out
export const join = (folder: string, path: string) => {
  const all = /^(?:[\\/]|[A-Za-z]:)/.test(path) ? path : `${folder}/${path}`, drive = /^[A-Za-z]:/.exec(all)?.[0] ?? '', parts: string[] = []
  for (const x of all.slice(drive.length).split(/[\\/]+/)) if (x === '..') parts.pop(); else if (x && x !== '.') parts.push(x)
  return `${drive}/${parts.join('/')}`
}
export const parent = (path: string) => path.replace(/\/[^/]*$/, '') || '/'
// whether a path is this folder or in it
const holds = (folder: string, path: string) => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)
// Where a path leaves open what it names: at a glob, braces, a variable or a substitution. -1 when it does not.
export const openAt = (path: string) => path.search(/[*?[{$`]/)
// the folder a path is in, as far as it says
export const folderOf = (path: string) => { const at = openAt(path); return parent(at < 0 ? path : path.slice(0, at)) }
// the folders of a list that are in no other one of it
export const outermost = (folders: Iterable<string>) => { const all = [...new Set(folders)]; return all.filter(f => !all.some(x => x !== f && holds(x, f))) }

// ---- The words of a shell command

// joined lines or an escaped character, a quoted text, blanks, what ends a command, a redirect, or plain characters
const PIECE = /\\[\s\S]|\$?'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[ \t\r]+|[\n;&|()`]|[<>]+|[^\s\\'"\n;&|()`<>]+|[\s\S]/g
// The simple commands of a command, each as its words, their quotes and backslashes undone; one in a substitution is one too.
export const commandsIn = (text: string, depth = 0): string[][] => {
  const all: string[][] = []
  let words: string[] = [], word: string | undefined
  const endWord = () => { if (word !== undefined) words.push(word); word = undefined }
  const end = () => { endWord(); if (words.length) all.push(words); words = [] }
  for (const [p] of text.matchAll(PIECE)) {
    const c = p[0]!
    if (p === '\\\n') continue
    if (/[ \t\r<>]/.test(c)) endWord()
    else if (/[\n;&|()`]/.test(c)) end()
    else {
      word = (word ?? '') + (c === '\\' ? p.slice(1) : c === "'" ? p.slice(1, -1) : p.startsWith("$'") ? p.slice(2, -1) : c === '"' ? p.slice(1, -1).replace(/\\(?:(["\\$`])|\n)/g, '$1') : p)
      if (c === '"' && depth < 3) for (const m of p.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)) all.push(...commandsIn(m[1] ?? m[2]!, depth + 1))
    }
  }
  end()
  return all
}
type Vars = ReadonlyMap<string, string>
// a word with `~` and the variables that are known filled in
export const fill = (word: string, vars: Vars) => word.replace(/^~(?=[\\/]|$)/, () => vars.get('HOME') ?? '~')
  .replace(/\$(?:(\w+)|\{(\w+)(?::?-([^{}]*))?\})/g, (all, a: string | undefined, b: string | undefined, or: string | undefined) => vars.get(a ?? b!) ?? or ?? all)
// Every word of a command that can be a path, the folders it moves to or works in, and what its variables hold in the end.
export const pathsIn = (command: string, known: Vars, depth = 0): { paths: string[]; moves: string[]; vars: Map<string, string> } => {
  const vars = new Map(known), paths: string[] = [], moves: string[] = []
  const set = (name: string, value: string) => { if (value.length < 500) vars.set(name, value) }
  for (const words of commandsIn(command)) {
    words.forEach((raw, i) => {
      const w = fill(raw, vars), before = words[i - 1] ?? '', own = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w)
      if (own) set(own[1]!, own[2]!)
      const to = /^(?:cd|pushd|-C|--cwd|--prefix|--directory)$/.test(before) ? w : /^--(?:cwd|prefix|directory)=(.+)$/s.exec(w)?.[1]
      if (to) moves.push(to)
      const path = w.replace(/^(?:--?[\w-]+|[A-Za-z_]\w*)=/, '')
      if (path && !path.startsWith('-') && path.length < 500) paths.push(path)
      // a command handed to another shell of this machine
      if (depth < 2 && /\s/.test(w) && (/^-\w*c$/.test(before) || words[0] === 'eval')) { const x = pathsIn(w, vars, depth + 1); paths.push(...x.paths); moves.push(...x.moves) }
    })
    if (words[0] === 'for' && words[2] === 'in' && words[3] !== undefined) set(words[1]!, fill(words[3], vars))
    if (words[0] === 'cd' && words.length === 1) moves.push(fill('~', vars))
  }
  return { paths, moves, vars }
}
// The folders a command can work in: the session's, and each it moves to, from there or from where the last move went.
export const basesOf = (cwd: string, moves: readonly string[]) => {
  const first = moves.slice(0, 20)
  return [...new Set([join(cwd, '.'), ...first.map(m => join(cwd, m)), ...first.map((_, i) => first.slice(0, i + 1).reduce((at, m) => join(at, m), cwd))])]
}
// Whether a command looks through folders itself, and so may print a file it does not name.
export const looksThrough = (command: string) => /(?:^|[\s;&|(`])(?:(?:find|fd|fdfind|tar|rsync|xargs|rg|ag|ack|git\s+(?:-\S+\s+)*grep)\s|[ezf]?grep\s(?:[^|;&]*?\s)?-(?:-recursive|[A-Za-z]*[rR])(?=[A-Za-z\s]|$))|\*\*\//.test(command)
// Whether a command writes what it finds to a file rather than print it.
export const savesOutput = (command: string) => /(?<![\d&>=-])>{1,2}(?![&>]|\s*\/dev\/null)|\btee\s/.test(command)
// Whether the last part of a path is a glob that an env file's name fits, as `config/*` prints a `prod.env` there.
export const mayBeEnv = (path: string) => {
  const last = nameOf(path)
  if (!/[*?[]/.test(last)) return false
  const re = new RegExp(`^${last.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\[[^\]]*\]?/g, '.').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
  return ['prod.env', '.env', '.env.local', '.envrc', '.dev.vars', '.flaskenv'].some(n => re.test(n) && (n[0] !== '.' || last[0] === '.'))
}

// ---- Env files a text names

// Whether a path is an env file's, and no template's. A name that starts with no dot can be code too (`this.env`): `isDotted`
// tells them apart, and a caller looks whether such a file is there.
export const isEnvPath = (path: string) => { const n = nameOf(path); return ENV_FILE.test(n) && !TEMPLATE.test(n) }
export const isDotted = (path: string) => /^[{,]*\./.test(nameOf(path))
const ENV_NAME = /\.(?:env(?:rc)?|dev\.vars|flaskenv)(?![A-Za-z0-9])(?:\.[\w-]+)*/gi
// what no path holds outside quotes
const STOP = /[\s'"`()<>|;&=]/
// The env files a text names, in code, a command or a sentence: each back to where a path can start, to the quote around it,
// and what follows the last `:`, `@` or `,` of `HEAD~1:…`, `-d @…` and `{.env,.env.local}`. Too many rather than too few, as
// only a folder that has env files is read for one.
export const envPathsIn = (text: string, vars: Vars = new Map()): string[] => {
  const found = new Set<string>()
  const take = (path: string) => { const p = fill(path, vars); for (const x of [p, p.replace(/^.*[:@,]/s, '')]) if (x.length < 500 && isEnvPath(x) && (x.includes('{') || !x.includes('}'))) found.add(x) }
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

// ---- Which env file a command prints

// what may stand before the command a simple one runs: an assignment, a word of the shell's, a command that runs another
const BEFORE = /^(?:[A-Za-z_]\w*\+?=[\s\S]*|if|then|else|elif|do|while|until|!|\{|time|command|builtin|exec|nohup|env|sudo|doas|nice|stdbuf|xargs|watch|timeout|unbuffer)$/
const runs = (words: readonly string[]) => {
  let i = 0
  // its options, a number, and the name after `sudo -u`
  while (i < words.length && (BEFORE.test(words[i]!) || (i > 0 && (/^(?:-.*|\d+[smh]?|\{\})$/.test(words[i]!) || /^-[ugI]$/.test(words[i - 1]!))))) i++
  return { name: nameOf(words[i] ?? ''), args: words.slice(i + 1) }
}
// Commands that print nothing of a file they are given, and those that print one of this machine, as redact reads it itself.
const SILENT = /^(?:test|\[|\[\[|ls|ll|la|stat|echo|printf|touch|rm|rmdir|cp|mv|mkdir|chmod|chown|ln|install|which|type|export|set|unset|source|\.|cd|pushd|popd|wc|du|df|file|basename|dirname|realpath|readlink|find|fd|fdfind|sleep|read|trap|alias|declare|local|for|case|function|return|exit|true|false|:|code|vim?|nano|open|direnv|sha\d+sum|md5sum|shasum|cmp)$/
const HERE = /^(?:cat|tac|nl|head|tail|less|more|bat|batcat|sed|g?awk|mawk|cut|sort|uniq|tr|paste|column|fold|fmt|rev|[ezf]?grep|rg|ag|ack|strings|xxd|hexdump|od|diff|colordiff|delta|jq|yq|tee)$/
// Commands that print one from elsewhere: another commit, another machine, a container, an archive, or decrypted.
const AWAY = /^(?:git|hg|svn|ssh|sshpass|mosh|scp|sftp|rsync|docker|docker-compose|podman|nerdctl|kubectl|oc|helm|vagrant|multipass|lxc|wsl(?:\.exe)?|adb|sops|gpg2?|age|rage|openssl|ansible(?:-vault)?|dotenvx|op|vault|doppler|heroku|vercel|netlify|fly(?:ctl)?|railway|aws|gcloud|gsutil|az|gh|glab|curl|wget|https?|xh|rclone|tar|bsdtar|unzip|7z|zcat|gunzip)$/
const GIT_PRINTS = /^(?:show|diff|log|stash|blame|annotate|cat-file|grep|whatchanged)$/
// The env files whose lines a command prints where redact can't read them itself: `away`, and `other` for a program it does
// not know, which counts where no such file is here. One that is only looked for, checked or searched for by name is neither.
// `isBuilt`: code names one without its folder, which it may put before it (`os.path.join('apps', '.env')`).
export const printedBy = (command: string, vars: Vars = new Map()) => {
  const away = new Set<string>(), other = new Set<string>(), all = commandsIn(command).map(runs)
  let isBuilt = false
  // a script handed to `ssh host <<EOF` runs there
  const isFed = command.includes('<<') && all.some(c => AWAY.test(c.name))
  for (const { name, args } of all) {
    const isAway = AWAY.test(name) || (isFed && HERE.test(name)), at = args.indexOf('grep'), last = args.indexOf('--')
    if (!name || (!isAway && (SILENT.test(name) || HERE.test(name))) || (name === 'git' && !args.some(a => GIT_PRINTS.test(a)))) continue
    // what git grep looks for is no file
    for (const p of (name === 'git' && at >= 0 ? last < 0 ? [] : args.slice(last) : args).flatMap(a => envPathsIn(a, vars))) {
      if (isAway) away.add(p)
      else if (isDotted(p) || p.includes('/')) { other.add(p); isBuilt ||= !p.includes('/') && (command.includes('<<') || args.some(a => a.includes(p) && /['"()]/.test(a))) }
    }
  }
  return { away: [...away], other: [...other], isBuilt }
}

// ---- The lines of one that were printed

const OWN = /^(?:export\s+)?[A-Za-z_][\w.-]*=/
const HEADING = /^(?:==> (.+) <==|(?:\+\+\+|---) (?:[ab]\/)?([^\t]+)|diff --git a\/.+ b\/(.+))/
const PATH_BEFORE = /^(.{1,400}?)([:-])(?:\d+\2)?(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/
// The `KEY=value` lines a tool printed of an env file, each with the file it is from. Lines of other files stay out: their
// path stands before the line (`grep -r`), or in a heading above it (`head`, a diff). A line with neither is from `whole`,
// the env file the call printed from elsewhere, if it did; where most of the text is no env file's, only one with a key in
// capitals at its start, as code sets `password=…` too. Only as an env file writes one, with no blank around the `=`. A tool
// that answers in JSON has the text in its strings.
export const printedValues = (printed: string, whole: string | undefined, stringsIn: (v: unknown) => string[]) => {
  const found: { key: string; value: string; file: string }[] = []
  let texts = [printed]
  if (/^\s*[[{"]/.test(printed)) try { texts = stringsIn(JSON.parse(printed)) } catch {}
  for (const s of texts) {
    // a line without its number, and without the mark of a diff
    const bare = (line: string, isDiff: boolean) => { const rest = line.replace(/^\s*\d+(?:\t|→|[:-])/, ''); return isDiff || !OWN.test(rest.trimStart()) ? rest.replace(/^\s*[+<>-] ?/, '') : rest }
    const lines = s.split(/\r?\n/).filter(l => l.trim() && l.length <= 20_000) // no line of an env file is longer
    const isFile = whole !== undefined && lines.filter(l => /^#|^(?:export\s+)?[A-Za-z_][\w.-]*=/.test(bare(l, false))).length * 2 >= lines.length
    let from = whole, isDiff = false
    for (const line of lines) {
      const heading = HEADING.exec(line)
      if (heading) {
        const path = heading.slice(1).find(Boolean)!
        isDiff ||= !line.startsWith('==>')
        // a file made or removed is /dev/null on one side
        if (path !== '/dev/null') from = isEnvPath(path) ? path : undefined
        continue
      }
      const rest = bare(line, isDiff)
      if (OWN.test(rest.trimStart())) { if (from !== undefined && (from !== whole || isFile || /^(?:export\s+)?[A-Z][A-Z0-9_]*=/.test(rest))) found.push(...envValues(rest).map(x => ({ ...x, file: from! }))); continue }
      const path = PATH_BEFORE.exec(line)
      if (path && isEnvPath(path[1]!)) found.push(...envValues(line.slice(path[0].length)).map(x => ({ ...x, file: path[1]! })))
    }
  }
  return found
}
// the env files whose path a tool printed: before a line, in a heading, or anywhere in one
export const envPathsPrinted = (printed: string) => {
  const found = new Set<string>()
  let left = 300
  for (const line of printed.split(/\r?\n/)) {
    if (line.length > 20_000 || line.search(ENV_NAME) < 0) continue
    if (!left--) break
    const path = HEADING.exec(line)?.slice(1).find(Boolean) ?? PATH_BEFORE.exec(line)?.[1]
    if (path !== undefined && isEnvPath(path)) found.add(path)
    else for (const p of envPathsIn(line.slice(0, 2000))) found.add(p)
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
const SAVED = /[\\/](?:tool-results|tasks)[\\/]|[\\/]claude-\d+[\\/]/
export const reachOf = (texts: readonly string[], paths: readonly string[], printed: string, config: string): Reach => {
  const store = `${config}/plugins/store`
  if (texts.some(t => STORE_TEXT.test(t) || t.includes(store)) || STORE_LINE.test(printed)) return 'named'
  let isNear = false
  for (const p of paths) {
    const isOpen = openAt(p) >= 0, at = isOpen ? folderOf(p) : p
    if (holds(store, at) && (isOpen || at === store || /^redact_/i.test(nameOf(at)))) return 'named'
    isNear ||= holds(at, store) || holds(config, at) || SAVED.test(p)
  }
  // `find ~ -name 'redact_*.json'`
  return isNear ? texts.some(t => /\bredact[\w.-]*[*?]/i.test(t)) ? 'named' : 'near' : undefined
}

// ---- Outputs that come back later

// the ids of the outputs Claude Code saved to a file, as their paths name them
export const savedIds = (text: string) => [...text.matchAll(/[\\/](?:tasks|tool-results)[\\/]([\w-]+)\.(?:output|txt)\b/g)].map(m => m[1]!)
