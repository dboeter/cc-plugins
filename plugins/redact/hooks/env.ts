import { holdsPh } from './placeholder'
import { ALNUM, EXAMPLES, strong } from './rules'

// Env files: which files are, what values they hold, and which of those are secret.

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
// The keys and values of a line: `KEY=value`, `export` before it allowed, others behind it, and dotenv's `KEY: value`. An
// unquoted value runs to a ` #` comment (`a#b` is one value). To a dotenv reader that is all of `A=1; B=2`, while a shell ends
// it at a `;` or a blank with another key behind it. So the first counts both ways, but where an `export` behind it says that
// a shell reads the line. A quoted one runs to its closing quote: the first with one of these after it and no backslash before
// it, else, as dotenv reads `"a\"`, the first with one. A value with a line break in its quotes is skipped, not half read.
// Read by hand, as one pattern for all of this took a minute on a crafted line; 200 at most, and past a quote that may close
// it a better one is not looked for long. `isLiteral`: in quotes that keep a `$` or a backtick as it is, though it reads as REF.
export type EnvValue = { key: string; value: string; isLiteral?: boolean }
const KEY = /\s*(?:export\s+)?([A-Za-z_][\w.-]*)(?:\s*=\s*|:\s+)/y
const AFTER = /\s*(?:$|[;#]|&&|\|\||(?<=\s)(?=(?:export\s+)?[A-Za-z_][\w.-]*=))/y
const END = /(?<!\s)\s*(?:;|&&|\|\||(?<=\s)(?=(?:export\s+)?[A-Za-z_][\w.-]*=))/
const NEXT = /\s*(?:;|&&|\|\|)?/y
// the next key of a line, behind whatever else a shell runs there
const MORE = /(?<!\s)\s*(?:(?:;|&&|\|\|)\s*|(?<=\s))(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/g
const COMMENT = /\s*#/y
// Dotenv's third quote. A shell runs what stands in it, so one with a blank, or with no digit, is a command.
const TICKED = /`(?=[^`\s\d]*\d)[^`\s]*`/y
const lineValues = (l: string, most = 200) => {
  const all: EnvValue[] = [], at = (re: RegExp, i: number) => { re.lastIndex = i; return re.test(l) }
  for (let i = 0; all.length < most;) {
    if (at(COMMENT, i)) break
    KEY.lastIndex = i
    const key = KEY.exec(l)?.[1]
    if (key === undefined) {
      if (!at(MORE, i)) break
      i = MORE.lastIndex
      continue
    }
    // `$'…'` is a shell's quote too
    const from = KEY.lastIndex + (l.startsWith("$'", KEY.lastIndex) ? 1 : 0), q = l[from]
    if (q !== '"' && q !== "'" && !at(TICKED, from)) {
      const text = l.slice(from), hash = q === '#' ? 0 : text.search(/\s#/), rest = (hash < 0 ? text : text.slice(0, hash)).trimEnd()
      const stop = END.exec(rest), value = rest.slice(0, stop?.index), whole = rest.replace(/;$/, '')
      i = from + (stop ? stop.index + stop[0].length : 0)
      if (!all.length && whole !== value && !/^\s*export\s/.test(l.slice(i, i + 1000))) all.push({ key, value: whole })
      all.push({ key, value })
      if (!stop) break
      continue
    }
    let end = 0, isSlashed = false
    for (let j = from + 1; j < l.length && !(end && j > end + 5000); j++) {
      if (l[j] === '\\') { isSlashed = !isSlashed; continue }
      if (l[j] === q && (!isSlashed || !end) && at(AFTER, j + 1)) { end = j; if (!isSlashed) break }
      isSlashed = false
    }
    if (!end) break
    // as a shell or most dotenv readers take it: an escaped quote or backslash is itself, a `\n` stays
    const text = l.slice(from + 1, end), value = q === '"' ? text.replace(/\\(["\\$`])/g, '$1') : text.replaceAll("\\'", "'")
    all.push({ key, value, ...q !== '"' && REF.test(value) && { isLiteral: true } })
    at(NEXT, end + 1)
    i = NEXT.lastIndex
  }
  return all
}
// A value that only names another (`${OTHER}`, `$OTHER`) or runs a command (`$(cat key)`, an `.envrc`'s) holds no secret of its
// own. No name has a digit but at its end, or it is in capitals, so `$uperS3cret` is a value: a dotenv reader takes it as it is.
const REF = /^\$(?:\{\w+\}|[A-Z_][A-Z0-9_]*|[A-Za-z_]+\d{0,2})$|^\$\(|^`/
// The words of a key: DB_PASSWORD, db.password, dbPassword, and a number at a word's end apart (DB_PASSWORD2).
const wordsOf = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase().split(/[_.-]+/).flatMap(w => /^(?:BASE|B|SHA|MD|S|H|V)\d+$/.test(w) ? [w] : w.split(/(?<=[A-Z])(?=\d+$)/)).filter(Boolean)
// What a key's last word says of its value; the words after it that say which one it is
// (DB_PASSWORD_PROD, API_KEY_2, SECRET_KEY_BASE) are passed over. Any other word may say that too
// (DB_PASSWORD_ACME) or make it a setting (TOKEN_URL): ABOUT has those, and behind the rest a value
// has to be of two kinds (`saysWhich`). KEY says it only where the word before it does not make it
// a key of another kind. A word run together with another counts where it can't be the end of an
// ordinary one (PGPASSWORD, DBPASS).
const SECRET_WORD = /^(?:PASS|PASSWORDS?|PASSWD|PASSWRD|PSWD|PWORD|PWD|PW|PASSPHRASE|PASSCODE|PASSKEY|SECRETS?|TOKENS?|KEYS?|CREDENTIALS?|CREDS?|BEARER|AUTHORIZATION|PIN|PSK|PAT|OTP|TOTP|SALT|PEPPER|MNEMONIC)$|(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|CREDENTIALS|CREDS|(?:API|SECRET|ACCESS|AUTH|PRIVATE)KEY|(?<!^(?:BY|COM|ENCOM|SUR|TRES|OVER|UNDER))PASS|(?<!^OLD)PWD)$/
const WHICH = /^(?:V?\d+|DEV|DEVELOPMENT|TEST|TESTING|QA|UAT|E2E|STAGING|STAGE|STG|PREPROD|PREVIEW|DEMO|BETA|CANARY|ACC|ACCEPTANCE|INT|INTEGRATION|PROD|PRD|PRODUCTION|LOCAL|LIVE|SANDBOX|CI|OLD|NEW|PREVIOUS|CURRENT|NEXT|BACKUP|PRIMARY|SECONDARY|REPLICA|READONLY|RO|RW|ADMIN|ROOT|MASTER|DEFAULT|MAIN|BASE|BASE64|B64|HEX|RAW|PLAIN|VALUE|ENCRYPTED|[A-H]|EU|US|UK)$/
// what follows a word for a secret in the name of a setting about one
const ABOUT = /^(?:URLS?|URI|ENDPOINT|HOST|PORT|NAMES?|IDS?|TYPES?|PREFIX|SUFFIX|LEN|LENGTH|SIZE|BITS|BYTES|MIN|MAX|TTL|EXP|EXPIRY|EXPIRES|EXPIRATION|LIFETIME|AGE|DAYS|HOURS|MINUTES|SECONDS|TIMEOUT|FILES?|PATHS?|DIR|FOLDER|ARN|HEADERS?|ISSUER|ISS|AUDIENCE|AUD|ALGORITHM|ALGO|ALG|CURVE|FORMAT|POLICY|MODE|ENABLED?|DISABLED?|REQUIRED|OPTIONAL|COUNT|RATE|LIMITS?|THRESHOLD|BUDGET|WINDOW|VERSION|ALIAS|COMMENT|FIELDS?|COLUMNS?|PARAMS?|QUERY|MANAGER|PROVIDER|STORES?|STORAGE|STRATEGY|BACKEND|SERVICE|SERVER|DRIVER|ENGINE|CLASS|HASHERS?|HASHING|ROUNDS|COST|ITERATIONS|ROTATION|REFRESH|INTERVAL|METHODS?|SCOPES?|CLAIMS?|REGION|KIND|USER|USERNAME|EMAIL|HINT|PATTERN|REGEX|CASE|ENCODING|LEEWAY|SEPARATOR|DELIMITER|RESET|LOGIN|AUTH|FLOW|ENV|VAR|LABELS?|TAGS?|STATUS|STATE|LEVEL|USAGE|OPS|ALLOWED|SOURCE|TARGET|TOPIC|QUEUE|TABLE|INDEX|MAP|LIST|ICON|COLOR|TEXT|MESSAGE|TITLE|PLACEHOLDER|GROUPS?|NAMESPACE|PROJECT|CLUSTER|BUCKET|DOMAIN|ORG|REALM|SCHEMA|ADDRESS|CONTRACT|SYMBOL|PLAN|TIER|SDK|JOB|TASK|FUNCTION|LAMBDA|ROLES?|RULES?|CONFIG|OPTIONS|SETTINGS|PAGE|ROUTE|FORM|INPUT|THROUGH|BINDINGS?|TOGGLE|ORDER)$/
const OTHER_KEY = /^(?:PRIMARY|FOREIGN|PUBLIC|PUB|SORT|PARTITION|CACHE|ROUTING|INDEX|UNIQUE|COMPOSITE|RANGE|OBJECT|LOOKUP|GROUP|SHARD|TRANSLATION)$/
// the words of a name without those at its end that say which one it is
const whatOf = (words: readonly string[]) => { const all = [...words]; while (all.length > 1 && WHICH.test(all.at(-1)!)) all.pop(); return all }
const saysSecret = (words: readonly string[]) => {
  const all = whatOf(words), last = all.at(-1) ?? ''
  // PWD alone is the shell's folder
  return SECRET_WORD.test(last) && !(/^KEYS?$/.test(last) && OTHER_KEY.test(all.at(-2) ?? '')) && !(all.length === 1 && last === 'PWD')
}
// Whether a name says it of its value with a word behind that says which one: any but one a setting has, and of a password
// also whose it is (DB_PASSWORD_USER).
const WHOSE = /^(?:USER|SERVICE|SERVER|SOURCE|TARGET|CLUSTER|PROJECT|DOMAIN|JOB|TASK)$/
const saysWhich = (words: readonly string[]) => {
  const at = words.findLastIndex((w, i) => SECRET_WORD.test(w) && !(/^(?:KEYS?|PW)$/.test(w) && (i === 0 || OTHER_KEY.test(words[i - 1]!))) && !/^(?:PIN|PAT|SALT|PEPPER)$/.test(w))
  const isPassword = /PASS|PWD|PW|CREDS?$/.test(words[at] ?? '')
  return at >= 0 && at < words.length - 1 && !words.slice(at + 1).some(w => ABOUT.test(w) && !(isPassword && WHOSE.test(w)))
}
// A password whatever the name says around the word for one: every kind of character in it, a symbol among them that no
// name, path or address has.
const isPlainlyOne = (v: string) => v.length >= 8 && !/\s|:\/\/|^\S+@[\w-]+\.[\w.-]+$/.test(v) && [/[a-z]/, /[A-Z]/, /[0-9]/, /[!#$%^&*?~`|<>;'"@+=]/].every(k => k.test(v))
// what a name that ends in AUTH holds when it holds no secret: a way to log in
const AUTH_METHOD = /^(?:cram|digest|scram|plain|login|basic|bearer|ntlm|gssapi|kerberos|x?oauth|sha|md5|crypt|trust|peer|cert)/i
// a user and a password, and no address
const USER_PASSWORD = /^[^\s:\/]+:(?!\/\/|\d{1,5}(?:\/|$))\S{4,}$/
// A URL or a path under a key that names a webhook, or that calls the address itself a secret.
const HOOK_WORD = /^(?:WEB)?HOOKS?$/
const saysSecretPlace = (words: readonly string[]) => /^(?:URL|URI|ENDPOINT|LINK)$/.test(words.at(-1) ?? '') ? words.some(w => HOOK_WORD.test(w) || w === 'SECRET' || w === 'PRIVATE')
  : words.some(w => HOOK_WORD.test(w)) && !words.some(w => /^(?:GIT|HUSKY)$/.test(w)) && !/^(?:FILE|DIR)$/.test(words.at(-1) ?? '')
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
// a name in camelCase or PascalCase (customerPortalAPI, UserProfileV2), its words longer than those of a random run of letters
const isCamel = (seg: string) => {
  const name = seg.replace(/V?\d{0,3}$/, ''), words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [], small = name.replace(/[A-Z]/g, '')
  return words.length > 1 && words.join('') === name && name.length / words.length >= 2.6 && small.length > name.length * 0.5 && small.replace(/[^aeiouy]/g, '').length >= small.length * 0.2
}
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
  if (/^(?:AUTH|LOGIN|USERPASS|USERPWD|HTPASSWD)$/.test(whatOf(words).at(-1) ?? '') ? USER_PASSWORD.test(v) : /^[\w.-]{2,}:(?=\S*\d)(?=\S*[A-Za-z])[A-Za-z][^\s:\/.-]{5,}$/.test(v)) return true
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
export const isEnvSecret = (key: string, value: string, isLiteral = false) => {
  if (holdsPh(value) || (!isLiteral && REF.test(value)) || !ALNUM.test(value)) return false
  const words = wordsOf(key)
  if (saysSecret(words)) return strong(value) || (value.length >= WEAK_MIN && !COMMON.test(value))
  if ((saysWhich(words) && strong(value)) || (words.some(w => SECRET_WORD.test(w) || w === 'AUTH') && isPlainlyOne(value))) return true
  if (whatOf(words).at(-1) === 'AUTH' && strong(value) && /[0-9]/.test(value) && !/[:\/]/.test(value) && !AUTH_METHOD.test(value)) return true
  if (saysSecretPlace(words) && /^(?:[a-z][\w+.-]*:\/)?\/|^[\w.~-]+\/\S/i.test(value)) return true
  return looksSecret(words, value)
}
export const envValues = (text: string, most?: number) => text.split(/\r?\n/).flatMap(l => lineValues(l, most).filter(x => x.value))
// The password in a URL, whatever parts its scheme has (`jdbc:mysql://`), in a DSN without one, or as
// Oracle writes it (`jdbc:oracle:thin:user/password@…`). The user can be an email address, and the
// password can hold a `/`, `?` or `#` that should have been encoded; a port and a path are none.
const CREDENTIALS = /^jdbc:oracle:\w+:[^\s\/@]+\/([^\s@]+)@|^(?:[a-z][a-z0-9+.-]*:)+\/\/(?!git@)[^\s\/?#:]*:(?!\d{1,5}[\/?#])([^\s\/?#]+|[^\s@]+)@|^(?!mailto:|git@)[^\s\/?#:]*:([^\s\/?#]+)@/i
const URLS = /(?:[a-z][a-z0-9+.-]*:)+\/\/[^\s,;"'<>|]+/gi
// What an env value holds that is secret on its own and comes back without the rest of it, each with an ending for its label:
// of each URL in it (or a DSN without a scheme) the password, one under a query parameter whose name says so, both as an app
// would print them, and the URL without its query; the private key in it; and in JSON, as a service account's, what stands
// under a name that says secret.
export const partsOf = (v: string): { text: string; suffix: string }[] => {
  const plain = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
  const label = (s: string) => `_${s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`
  const urls = v.match(URLS) ?? [], parts: { text: string; suffix: string }[] = []
  for (const url of urls.length > 1 ? urls : [v]) {
    const m = CREDENTIALS.exec(url), own = m?.slice(1).find(Boolean)
    const asked = [...url.matchAll(/[?&;]([\w.-]*(?:password|passwd|pwd|secret|token|api_?key))=([^\s&;#]+)/gi)]
    for (const [name, x] of [...own ? [['PASSWORD', own]] : [], ...asked.map(a => [a[1]!, a[2]!])]) for (const text of new Set([plain(x!), x!])) parts.push({ text, suffix: label(name!) })
    const at = m?.[0].length ?? 0, bare = url.slice(0, at) + url.slice(at).replace(/[?#].*$/s, '')
    if (own && (bare !== url || urls.length > 1)) parts.push({ text: bare, suffix: '' })
  }
  const key = /-----BEGIN [A-Z0-9 ]+-----[\s\S]+?-----END [A-Z0-9 ]+-----/.exec(v)?.[0]
  if (key && v.trim().length > key.length + 4) parts.push({ text: key, suffix: '_PRIVATE_KEY' })
  if (/^\s*[{[]/.test(v)) try {
    const walk = (x: unknown, name: string) => {
      if (parts.length > 100) return
      if (typeof x === 'string') { if (name && isEnvSecret(name, x)) parts.push({ text: x, suffix: label(name) }) }
      else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, Array.isArray(x) ? name : k)
    }
    walk(JSON.parse(v), '')
  } catch {}
  return parts
}
