import { holdsPh } from './placeholder'
import { ALNUM, EXAMPLES, strong } from './rules'

// Env files: which files are, what values they hold, which of those are secret, and where one is read or printed.

// The env files at the top of the folder a session starts in: `.env`, `.env.*` and `*.env`
// (dotenv, Docker), `.envrc` (direnv: its `export KEY=value` lines read, the rest of its shell
// passes), `.dev.vars` and `.dev.vars.*` (wrangler), `.flaskenv`; and the files a compose file's
// `env_file:` names. Never a template's (`.env.example`, `example.env`): its values are `changeme`.
export const ENV_FILE = /^(?:\.env(?:\..+)?|[^.].*\.env|\.envrc|\.dev\.vars(?:\..+)?|\.flaskenv)$/i
export const TEMPLATE = /(?:^|\.)(?:example|sample|template|dist)(?:\.|$)/i
export const COMPOSE = /^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/i
// The paths a compose file's `env_file:` names, as a scalar after it or a list below it (`- a.env`,
// `- path: a.env`), quotes stripped. Read as lines, not as YAML: a key indented less ends the list.
export const composeEnvFiles = (text: string) => {
  const out: string[] = []
  const lines = text.split(/\r?\n/)
  const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2')
  lines.forEach((l, i) => {
    const r = /^(\s*)env_file:[ \t]*([^#]*?)\s*(?:#.*)?$/.exec(l)
    if (!r) return
    const [, indent, rest] = r as unknown as [string, string, string]
    if (rest.startsWith('[')) return void out.push(...rest.slice(1, rest.lastIndexOf(']')).split(',').map(s => unquote(s.trim())).filter(Boolean))
    if (rest) return void out.push(unquote(rest))
    for (const below of lines.slice(i + 1)) {
      if (!below.trim() || /^\s*#/.test(below)) continue
      const at = below.search(/\S/)
      if (at < indent.length || (at === indent.length && !below.trimStart().startsWith('-'))) break
      const p = /^\s*(?:-\s+(?!path:)([^\s#:]+|'[^']+'|"[^"]+")|(?:-\s+)?path:\s*([^\s#]+|'[^']+'|"[^"]+"))\s*(?:#.*)?$/.exec(below)
      if (p) out.push(unquote(p[1] ?? p[2]!))
    }
  })
  return out
}
// The keys and values of a line: `KEY=value`, `export` before it allowed, another behind a quoted one or a `;`, and dotenv's
// `KEY: value`. An unquoted value runs to a ` #` comment (`a#b` is one value). A quoted one runs to its closing quote: the
// first with nothing, a `;`, a `#` or another key after it and no backslash before it, else, as dotenv reads `"a\"`, the
// first with one. A value with a line break in its quotes is skipped, not half read. Read by hand, as one pattern for all of
// this took a minute on a crafted line; 200 at most, and past a quote that may close it a better one is not looked for long.
const KEY = /\s*(?:export\s+)?([A-Za-z_][\w.-]*)(?:\s*=\s*|:\s+)/y
const AFTER = /\s*(?:$|[;#]|(?<=\s)(?=[A-Za-z_][\w.-]*=))/y
const NEXT = /\s*;?/y
const lineValues = (l: string) => {
  const all: { key: string; value: string }[] = []
  for (KEY.lastIndex = 0; all.length < 200;) {
    const key = KEY.exec(l)?.[1]
    if (key === undefined) break
    const from = KEY.lastIndex, q = l[from]
    if (q !== '"' && q !== "'") { all.push({ key, value: q === '#' ? '' : l.slice(from).replace(/\s#.*$/, '').trimEnd().replace(/;$/, '') }); break }
    let end = 0, isSlashed = false
    for (let i = from + 1; i < l.length && !(end && i > end + 5000); i++) {
      if (l[i] === '\\') { isSlashed = !isSlashed; continue }
      AFTER.lastIndex = i + 1
      if (l[i] === q && (!isSlashed || !end) && AFTER.test(l)) { end = i; if (!isSlashed) break }
      isSlashed = false
    }
    if (!end) break
    // as a shell or most dotenv readers take it: an escaped quote or backslash is itself, a `\n` stays
    all.push({ key, value: q === '"' ? l.slice(from + 1, end).replace(/\\(["\\$`])/g, '$1') : l.slice(from + 1, end).replaceAll("\\'", "'") })
    NEXT.lastIndex = end + 1
    NEXT.test(l)
    KEY.lastIndex = NEXT.lastIndex
  }
  return all
}
// a value that only names another (`${OTHER}`, `$OTHER`) or runs a command (`$(cat key)`, an
// `.envrc`'s) holds no secret of its own
const REF = /^\$\{?\w+\}?$|^\$\(|^`/
// The words of a key: DB_PASSWORD, db.password, dbPassword, and a number at a word's end apart (DB_PASSWORD2).
const wordsOf = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase().split(/[_.-]+/).flatMap(w => /^(?:BASE|B|SHA|MD|S|H|V)\d+$/.test(w) ? [w] : w.split(/(?<=[A-Z])(?=\d+$)/)).filter(Boolean)
// What a key's last word says of its value; the words after it that say which one it is
// (DB_PASSWORD_PROD, API_KEY_2, SECRET_KEY_BASE) are passed over. Any other word may say that too
// (DB_PASSWORD_ACME) or make it a setting (TOKEN_URL): ABOUT has those, and behind the rest a value
// has to look like a password (`saysMaybe`). KEY says it only where the word before it does not
// make it a key of another kind. A word run together with another counts where it can't be the end
// of an ordinary one (PGPASSWORD).
const SECRET_WORD = /^(?:PASS|PASSWORDS?|PASSWD|PWD|PW|PASSPHRASE|PASSCODE|SECRETS?|TOKENS?|KEYS?|CREDENTIALS?|BEARER|PIN|SALT|PEPPER|MNEMONIC)$|(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|(?:API|SECRET|ACCESS|AUTH|PRIVATE)KEY)$/
const WHICH = /^(?:V?\d+|DEV|DEVELOPMENT|TEST|TESTING|QA|UAT|E2E|STAGING|STAGE|STG|PREPROD|PREVIEW|DEMO|BETA|CANARY|ACC|ACCEPTANCE|INT|INTEGRATION|PROD|PRD|PRODUCTION|LOCAL|LIVE|SANDBOX|CI|OLD|NEW|PREVIOUS|CURRENT|NEXT|BACKUP|PRIMARY|SECONDARY|REPLICA|READONLY|RO|RW|ADMIN|ROOT|MASTER|DEFAULT|MAIN|BASE|BASE64|B64|HEX|RAW|PLAIN|VALUE|ENCRYPTED|[A-H]|EU|US|UK)$/
// what follows a word for a secret in the name of a setting about one
const ABOUT = /^(?:URLS?|URI|ENDPOINT|HOST|PORT|NAMES?|IDS?|TYPES?|PREFIX|SUFFIX|LEN|LENGTH|SIZE|BITS|BYTES|MIN|MAX|TTL|EXP|EXPIRY|EXPIRES|EXPIRATION|LIFETIME|AGE|DAYS|HOURS|MINUTES|SECONDS|TIMEOUT|FILES?|PATHS?|DIR|FOLDER|ARN|HEADERS?|ISSUER|ISS|AUDIENCE|AUD|ALGORITHM|ALGO|ALG|CURVE|FORMAT|POLICY|MODE|ENABLED?|DISABLED?|REQUIRED|OPTIONAL|COUNT|LIMITS?|BUDGET|WINDOW|VERSION|ALIAS|FIELDS?|COLUMNS?|PARAMS?|QUERY|MANAGER|PROVIDER|STORES?|STORAGE|STRATEGY|BACKEND|SERVICE|SERVER|DRIVER|ENGINE|CLASS|HASHERS?|HASHING|ROUNDS|COST|ITERATIONS|ROTATION|REFRESH|INTERVAL|METHODS?|SCOPES?|CLAIMS?|REGION|KIND|USER|USERNAME|EMAIL|HINT|PATTERN|REGEX|CASE|ENCODING|LEEWAY|SEPARATOR|DELIMITER|RESET|LOGIN|AUTH|FLOW|ENV|VAR|LABELS?|TAGS?|STATUS|STATE|LEVEL|USAGE|OPS|ALLOWED|SOURCE|TARGET|TOPIC|QUEUE|TABLE|INDEX|MAP|LIST|ICON|COLOR|TEXT|MESSAGE|TITLE|PLACEHOLDER|GROUPS?|NAMESPACE|PROJECT|CLUSTER|BUCKET|DOMAIN|ORG|REALM|SCHEMA|ADDRESS|CONTRACT|SYMBOL|PLAN|TIER|SDK|JOB|TASK|FUNCTION|LAMBDA|ROLES?|RULES?|CONFIG|OPTIONS|SETTINGS|PAGE|ROUTE|FORM|INPUT)$/
const OTHER_KEY = /^(?:PRIMARY|FOREIGN|PUBLIC|PUB|SORT|PARTITION|CACHE|ROUTING|INDEX|UNIQUE|COMPOSITE|RANGE|OBJECT|LOOKUP|GROUP|SHARD|TRANSLATION)$/
const saysSecret = (words: readonly string[]) => {
  const all = [...words]
  while (all.length > 1 && WHICH.test(all.at(-1)!)) all.pop()
  const last = all.at(-1) ?? ''
  // PWD alone is the shell's folder
  return SECRET_WORD.test(last) && !(/^KEYS?$/.test(last) && OTHER_KEY.test(all.at(-2) ?? '')) && !(all.length === 1 && last === 'PWD')
}
// Whether a name may say it: a word for a password, a token or an API key with one behind it that no setting has.
const OWN_WORD = /^(?:PASSWORDS?|PASSWD|PASSPHRASE|SECRETS?|TOKENS?|CREDENTIALS?)$|(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|(?:API|SECRET|ACCESS|AUTH|PRIVATE)KEY)$/
const saysMaybe = (words: readonly string[]) => {
  const at = words.findLastIndex((w, i) => OWN_WORD.test(w) || (w === 'KEY' && /^(?:API|SECRET|ACCESS|AUTH|PRIVATE|ENCRYPTION|SIGNING|LICENSE)$/.test(words[i - 1] ?? '')))
  return at >= 0 && at < words.length - 1 && !words.slice(at + 1).some(w => ABOUT.test(w))
}
// letters and digits, or a symbol no name or address has
const looksPassword = (s: string) => s.length >= 8 && !/\s/.test(s) && /[A-Za-z]/.test(s) && (/[0-9]/.test(s) || /[^\w./:,@+-]/.test(s))
// A URL or a path under a key that names a webhook, or that calls the address itself a secret.
const HOOK_WORD = /^(?:WEB)?HOOKS?$/
const saysSecretPlace = (words: readonly string[]) => /^(?:URL|URI|ENDPOINT|LINK)$/.test(words.at(-1) ?? '') ? words.some(w => HOOK_WORD.test(w) || w === 'SECRET' || w === 'PRIVATE')
  : words.some(w => HOOK_WORD.test(w)) && !/^(?:FILE|DIR)$/.test(words.at(-1) ?? '')
// Safe DNS label: lowercase letters/hyphens, at most 24 chars, optional short trailing digit suffix (e.g. us-east-1, db1, s3).
const SAFE_HOST_LABEL = /^[a-z](?:[a-z-]{0,21}[a-z])?(?:-[0-9]{1,2}|[0-9])?$/
const SAFE_IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/
const SAFE_IPV6 = /^\[[0-9a-fA-F:]+\]$/
const isSafeHost = (host: string, allowSingleLabel: boolean) => {
  if (host === 'localhost' || SAFE_IPV4.test(host) || SAFE_IPV6.test(host)) return true
  const labels = host.replace(/^\*\./, '').split('.')
  if (!allowSingleLabel && labels.length < 2) return false
  return labels.every(l => l.length <= 24 && SAFE_HOST_LABEL.test(l))
}
// Known web/db schemes only (excludes s3:// etc. where the authority may be a key id).
const URL_PARTS = /^(https?|wss?|postgres(?:ql)?|mysql|mariadb|mongodb|redis|rediss|amqps?):\/\/([^/?#@:\s]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?(\/[^?#\s]*)?$/
const DB_SCHEME = /^(?:postgres(?:ql)?|mysql|mariadb|mongodb|redis|rediss|amqps?)$/
const isLocalHost = (host: string) =>
  host === 'localhost' || /^127\./.test(host) || host === '0.0.0.0' || host === '[::1]' || /\.(?:local|localhost|internal)$/.test(host)
// For local/private hosts and database schemes, ordinary short lowercase segments (e.g. /myapp_dev, /0) are safe.
// For public web/ws hosts, a version or one plain word is (/v1, /customers), so capability paths like /private-alerts stay masked.
const LOCAL_URL_SEG = /^(?:v\d{1,2}|[a-z][a-z_-]{0,14}|\d{1,4})$/
const PUBLIC_URL_SEG = /^(?:v\d{1,2}|oauth2|[a-z]{2,12})$/
const CAPABILITY_SEG = /^(?:hooks?|webhooks?|catch|callback|callbacks)$|secret|private/
const isBenignUrl = (v: string) => {
  const m = URL_PARTS.exec(v)
  if (!m) return false
  const [, scheme = '', host = '', , path = ''] = m
  const isDb = DB_SCHEME.test(scheme)
  if (!isSafeHost(host, isDb)) return false
  if (!path || path === '/') return true
  const segs = path.replace(/^\/+|\/+$/g, '').split('/')
  const seg = isDb || isLocalHost(host) ? LOCAL_URL_SEG : PUBLIC_URL_SEG
  return segs.length <= 3 && segs.every(s => seg.test(s) && !CAPABILITY_SEG.test(s))
}
// a name in camelCase or PascalCase (customerPortal, UserProfileV2), its words longer than those of a random run of letters
const isCamel = (seg: string) => { const m = /^([A-Z]?[a-z]+(?:[A-Z][a-z]+)+)V?\d{0,3}$/.exec(seg); return !!m && m[1]!.length / m[1]!.match(/[A-Z]?[a-z]+/g)!.length >= 2.6 }
const tokenLikeSegment = (seg: string) =>
  !/^\d+$/.test(seg) && !/^(?:[A-Z][a-z]+){2,}V?\d{0,3}$/.test(seg) && !isCamel(seg) && !/^\d{8}T\d{4,6}Z?$/.test(seg) && (
  /^[0-9a-f]{10,}$/i.test(seg)
  || (seg.length >= 10 && /[a-z]/.test(seg) && /[A-Z]/.test(seg) && /[0-9]/.test(seg))
  || (seg.length >= 12 && /[a-z]/.test(seg) && /[A-Z]/.test(seg) && !/^[A-Z][a-z]+$/.test(seg))
  || (seg.length >= 16 && /[A-Za-z]/.test(seg) && /[0-9]/.test(seg)))
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
// a commit's hex SHA under a key that names one
const SHA_KEY = /^(?:SHA|COMMIT|REV|REVISION)$/
// a profile or bucket name: lowercase words and digits (AWS_PROFILE=dev-admin2, BUCKET=my-bucket-2024)
const NAME_KEY = /^(?:PROFILE|BUCKET)$/
const PLAIN_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+){0,7}$/
// Whether a value has the shape of a real secret, whatever its key: a vendor's token, a private key,
// a URL that is no plain address, a password in a connection string or behind a user's name, a run
// of characters no word or name has, or one with every kind of character in it.
const looksSecret = (words: readonly string[], value: string): boolean => {
  const v = value.replace(/@sha256:[0-9a-f]{64}$/, '') // a container image's digest
  if (new RegExp(EXAMPLES[0]!.pattern).test(v) || /-----BEGIN [A-Z ]*PRIVATE KEY/.test(v)) return true
  if (/^(?:https?|wss?|postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?):\/\//.test(v)) return v.includes(',') ? v.split(',').some(x => looksSecret(words, x.trim())) : !isBenignUrl(v)
  if (CREDENTIALS.test(v) || /(?:password|passwd|pwd|secret|token|api_?key)=[^\s;&]{4,}/i.test(v)) return true
  // user:password, where the name says so or the second part can't be an image's tag or a port
  if (/^(?:AUTH|LOGIN|USERPASS|USERPWD|HTPASSWD)$/.test(words.at(-1) ?? '') ? /^[^\s:\/]+:[^\s\/]{4,}$/.test(v) && !/:\d{1,5}$/.test(v) : /^[\w.-]{2,}:(?=\S*\d)(?=\S*[A-Za-z])[A-Za-z][^\s:\/.-]{5,}$/.test(v)) return true
  if (UUID.test(v)) return words.some(w => /^(?:SECRET|CREDENTIALS?)$/.test(w))
  if (words.some(w => SHA_KEY.test(w)) && /^[0-9a-f]{7,40}$/i.test(v)) return false
  if (words.some(w => NAME_KEY.test(w)) && PLAIN_NAME.test(v)) return false
  return v.split(/[^A-Za-z0-9]+/).some(tokenLikeSegment) || (/^[A-Za-z0-9+\/]{12,}={0,2}$/.test(v) && /[+=]/.test(v) && tokenLikeSegment(v.replace(/[+\/=]/g, '')))
    || (v.length >= 8 && !/[\s()[\]{}\\]/.test(v) && [/[a-z]/, /[A-Z]/, /[0-9]/, /[!#$%^&*?~`|<>;'"]/].every(k => k.test(v)))
}
// Words a dev setup uses as a password, which masked would vanish from the whole session.
const COMMON = /^(?:development|production|postgresql|elasticsearch|administrator|application|environment|placeholder)$/i
// Whether an env value goes in the vault: the key's name decides. Under one that says secret, any
// value of 8 characters of two kinds (`strong`), and a weak one from this length up: shorter, a word
// such as `postgres` would be masked everywhere. Under any other, one that looks like a secret.
const WEAK_MIN = 10
export const isEnvSecret = (key: string, value: string) => {
  if (holdsPh(value) || REF.test(value) || !ALNUM.test(value)) return false
  const words = wordsOf(key)
  if (saysSecret(words)) return strong(value) || (value.length >= WEAK_MIN && !COMMON.test(value))
  if (saysMaybe(words) && looksPassword(value)) return true
  if (saysSecretPlace(words) && /^(?:[a-z][\w+.-]*:\/)?\//i.test(value)) return true
  return looksSecret(words, value)
}
export const envValues = (text: string) => text.split(/\r?\n/).flatMap(l => lineValues(l).filter(x => x.value))
// The password in a URL, whatever parts its scheme has (`jdbc:mysql://`), in a DSN without one, or as
// Oracle writes it (`jdbc:oracle:thin:user/password@…`).
const CREDENTIALS = /^(?!mailto:)(?:(?:[a-z][a-z0-9+.-]*:)+\/\/)?[^\s\/?#:@]*:([^\s\/?#]+)@|^jdbc:oracle:\w+:[^\s\/@]+\/([^\s@]+)@/i
// What a URL holds that is secret on its own, and comes back without the rest of it: the password in it (or in a DSN without
// a scheme), one under a query parameter whose name says so, each as an app would print it, and the URL without its query.
export const urlParts = (v: string): { text: string; suffix: string }[] => {
  const plain = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
  const own = CREDENTIALS.exec(v)?.slice(1).find(Boolean)
  const asked = [...v.matchAll(/[?&;]([\w.-]*(?:password|passwd|pwd|secret|token|api_?key))=([^\s&;#]+)/gi)]
  const bare = /^[^?#]+(?=[?#])/.exec(v)?.[0]
  return [...own ? [['PASSWORD', own]] : [], ...asked.map(m => [m[1]!.toUpperCase().replace(/[.-]/g, '_'), m[2]!])]
    .flatMap(([name, x]) => [...new Set([plain(x!), x!])].map(text => ({ text, suffix: `_${name}` })))
    .concat(own && bare ? [{ text: bare, suffix: '' }] : [])
}

// ---- Env files a call names or prints

const nameOf = (path: string) => path.replace(/^.*[\\/]/, '')
// Whether a path is an env file's, and no template's. A name that starts with no dot can be code too (`this.env`): `isDotted`
// tells them apart, and a caller looks whether such a file is there.
export const isEnvPath = (path: string) => { const n = nameOf(path); return ENV_FILE.test(n) && !TEMPLATE.test(n) }
export const isDotted = (path: string) => nameOf(path).startsWith('.')
const MAY_NAME = /\.(?:env|dev\.vars|flaskenv)/i
// the words of a shell command as bash splits them, their quotes and backslashes undone
const WORD = /(?:[^\s'"\\;|&()<>]|\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*")+/g
const wordsIn = (s: string) => (s.match(WORD) ?? []).map(w => w.replace(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/g, (_, a, b, c) => a ?? (b === undefined ? c : b.replace(/\\(["\\$`])/g, '$1'))))
// The env files a text names: as a path by itself, as a word of a command or a sentence, and after the `=`, `:` or `@` of
// `--env-file=…`, `HEAD~1:…` and `-d @…`. A command within a command (`ssh web 'cat …'`) is read too.
export const envPathsIn = (s: string, depth = 0): string[] => {
  if (!MAY_NAME.test(s)) return []
  const found = new Set<string>()
  const take = (p: string) => { const path = p.replace(/^-{0,2}[\w.-]+=/, '').replace(/[.,!?*]+$/, ''); if (path.length < 500 && isEnvPath(path)) found.add(path) }
  // with blanks in it, only one that starts as a path does
  if (!s.includes('\n') && (!/\s/.test(s) || /^(?:[\\/~.]|[A-Za-z]:)/.test(s))) take(s)
  for (const w of wordsIn(s)) {
    if (!MAY_NAME.test(w)) continue
    take(w)
    take(w.replace(/^.*[=:@,]/, ''))
    if (depth < 2 && /\s/.test(w)) for (const p of envPathsIn(w, depth + 1)) found.add(p)
  }
  return [...found]
}
// the folders a shell command moves to or is told to work in, and every word that may be a folder it looks through
export const foldersIn = (command: string) => {
  const words = wordsIn(command)
  return {
    moves: words.flatMap((w, i) => /^(?:cd|pushd|-C|--cwd|--prefix|--directory)$/.test(w) ? words.slice(i + 1, i + 2) : /^--(?:cwd|prefix|directory)=/.exec(w) ? [w.replace(/^[^=]*=/, '')] : []),
    words: words.filter(w => /^[^-$*?[{]/.test(w) && !/[*?[{$\n]/.test(w)).slice(0, 20),
  }
}
// Whether a command looks through folders itself, and so may print an env file it does not name.
export const looksThrough = (command: string) => /(?:^|[\s;&|(`])(?:(?:find|fd|fdfind|tar|rsync|xargs)\s|(?:[ezf]?grep|rg|ag|ack)\s(?:[^|;&]*?\s)?-(?:-recursive|-hidden|-no-ignore\S*|-unrestricted|[A-Za-z]*[rRu])(?=[A-Za-z\s]|$))|\*\*\//.test(command)
// The `KEY=value` lines a tool printed of an env file, each with the file it is from. Lines of other files stay out: their
// path stands before the line (`grep -r`), or in a heading above it (`head`, a diff). A line with neither is from `file`,
// the env file the call named, if it did. Only as an env file writes one, with no blank around the `=`, so not a line of
// code. A tool that answers in JSON has the text in its strings.
const OWN = /^(?:export\s+)?[A-Za-z_][\w.-]*=/
const HEADING = /^(?:==> (.+) <==|(?:\+\+\+|---) (?:[ab]\/)?([^\t]+)|diff --git a\/.+ b\/(.+))/
const PATH_BEFORE = /^(.{1,400}?)([:-])(?:\d+\2)?(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/
export const printedValues = (printed: string, file: string | undefined, stringsIn: (v: unknown) => string[]) => {
  const found: { key: string; value: string; file: string }[] = []
  let texts = [printed]
  if (/^\s*[[{"]/.test(printed)) try { texts = stringsIn(JSON.parse(printed)) } catch {}
  for (const s of texts) {
    let from = file, isDiff = false
    for (const line of s.split(/\r?\n/)) {
      if (line.length > 20_000) continue // no line of an env file
      const heading = HEADING.exec(line)
      if (heading) {
        const path = heading.slice(1).find(Boolean)!
        isDiff ||= !line.startsWith('==>')
        // a file made or removed is /dev/null on one side
        if (path !== '/dev/null') from = isEnvPath(path) ? path : undefined
        continue
      }
      let rest = line.replace(/^\s*\d+(?:\t|→|[:-])/, '').trimStart()
      if (isDiff || !OWN.test(rest)) rest = rest.replace(/^[+-]\s*/, '')
      let at = from
      if (!OWN.test(rest)) {
        const path = PATH_BEFORE.exec(line)
        if (!path) continue
        at = isEnvPath(path[1]!) ? path[1] : undefined
        rest = line.slice(path[0].length)
      }
      if (at !== undefined) found.push(...envValues(rest).map(x => ({ ...x, file: at! })))
    }
  }
  return found
}
// the env files whose path a tool printed: before a line, in a heading, or anywhere in one
export const envPathsPrinted = (printed: string) => {
  const found = new Set<string>()
  let left = 300
  for (const line of printed.split(/\r?\n/)) {
    if (line.length > 20_000 || !MAY_NAME.test(line)) continue
    if (!left--) break
    const path = HEADING.exec(line)?.slice(1).find(Boolean) ?? PATH_BEFORE.exec(line)?.[1]
    if (path !== undefined && isEnvPath(path)) found.add(path)
    else for (const p of envPathsIn(line.slice(0, 2000))) found.add(p)
  }
  return [...found]
}
