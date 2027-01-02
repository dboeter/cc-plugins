import { holdsPh } from './placeholder'
import { ALNUM, EXAMPLES, strong } from './rules'
import { isKeptIn, noteAt, wordAt } from './words'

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
// The keys and values of a line: `KEY=value`, `export` before it allowed, others behind it, and dotenv's `KEY: value`. Readers
// differ, so one key can have several values here, each as a program may get it:
// - Without quotes, dotenv takes all of `A=1; B=2` up to a ` #`, or to any `#`, while a shell ends it at a `;` or a blank. With
//   another key behind it both count, but where an `export` there says that a shell reads the line.
// - In quotes it runs to its closing one: the first with a comment, the end or another key after it and no backslash before it,
//   else, as dotenv reads `"a\"`, the first with one. To dotenv one behind `\\` closes nothing either, where another does. Where text
//   stands behind the first one, as in `"a"b`, node's own reader takes what is in those quotes, dotenv the whole text with them, and a
//   shell the word that both make. To dotenv another key behind them is such a text too, which then ends at a `#` in the quotes.
// A value with a line break in its quotes is skipped, not half read: `isOpen` says whether a quote closes on a later line. One
// that nothing closes was forgotten or cut off, and the value is the rest of the line. Read by hand, as one pattern for all of
// this took a minute on a crafted line: 200 values at most, the end of each looked for at 300 quotes and not far past the first.
// `isLiteral`: quotes or a backslash keep the `$` or backtick that it starts with as it is, or each in it where it starts with neither.
export type EnvValue = { key: string; value: string; isLiteral?: boolean }
const KEY = /\s*(?:export\s+)?(\d*[A-Za-z_][\w.-]*)(?:\s*=\s*|:\s+)/y
const AFTER = /\s*(?:$|[;#]|&&|\|\||(?<=\s)(?=(?:export\s+)?[A-Za-z_][\w.-]*=))/y
const END = /(?<!\s)\s*(?:;|&&|\|\||(?<=\s)(?=(?:export\s+)?[A-Za-z_][\w.-]*=))/
const NEXT = /\s*(?:;|&&|\|\|)?/y
// the next key of a line, behind whatever else a shell runs there
const MORE = /(?<!\s)\s*(?:(?:;|&&|\|\|)\s*|(?<=\s))(?=(?:export\s+)?[A-Za-z_][\w.-]*=)/g
const COMMENT = /\s*#/y, LAST = /\s*(?:#|$)/y
// Dotenv's third quote. A shell runs what stands in it, so one with a blank, or with no digit, is a command.
const TICKED = /`(?=[^`\s\d]*\d)[^`\s]*`/y
// The text that the file gives a variable, where that has no value yet, `${DB_PASSWORD:-hunter2}`, or has one (`:+`): all of a value, or parts of
// one, the inner ones first. Quotes around that text are none of it.
const DEFAULT = /^\$\{\w+:?[-=+]((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}$/, INNER = /\$\{\w+:?[-=+]((?:[^{}$]|\$(?!\{)|\$\{\w+\})*)\}/g
const filled = (text: string) => {
  if (!text.includes('${')) return text
  for (let left = 5, was = ''; left-- && text !== was;) { was = text; text = text.replace(INNER, (_, s: string) => s.replace(/^(["'])([\s\S]*)\1$/, '$2')) }
  return DEFAULT.exec(text)?.[1] ?? text
}
const lineValues = (l: string, isOpen: (quote: string) => boolean, most = 200) => {
  // no key stands in a comment, and a shell knows a `#` in quotes from one
  const note = l.includes('#') ? noteAt(l) : l.length
  let last = note ?? l.length
  const all: EnvValue[] = [], at = (re: RegExp, i: number) => { re.lastIndex = i; return re.test(l) }, after = (i: number) => { at(NEXT, i); return NEXT.lastIndex }
  // until a quote is left open: no shell reads the rest as it stands
  let isShell = true
  for (let i = 0; i < last && all.length < most;) {
    if (at(COMMENT, i)) break
    KEY.lastIndex = i
    const key = KEY.exec(l)?.[1]
    if (key === undefined) {
      if (!at(MORE, i)) break
      i = MORE.lastIndex
      continue
    }
    // `$'…'` is a shell's quote too
    const start = KEY.lastIndex, from = start + (l.startsWith("$'", start) ? 1 : 0), q = l[from]!, had = all.length
    const put = (text: string, isLiteral = false) => {
      for (const value of text.includes('${') ? new Set([(isLiteral ? undefined : DEFAULT.exec(text)?.[1]) ?? text, filled(text)]) : [text]) if (!all.slice(had).some(x => x.value === value)) all.push({ key, value, ...isLiteral && { isLiteral } })
    }
    // as dotenv has it: up to a comment, at a ` #` or at any, and then without the quotes around all of it
    const plain = (text: string) => { const hash = text.indexOf('#', 1); for (const x of hash < 0 ? [text] : [text, text.slice(0, hash).trimEnd()]) put(x.replace(/^(["'])([\s\S]*)\1$/, '$2')) }
    // the same up to the end of the line, for its first key and where no shell reads it
    const whole = (text: string) => { if (!had && !/[\s;&|]export\s+[A-Za-z_]\w*=/.test(text)) plain(text) }
    const isAssigned = isShell && /\w=$/.test(l.slice(start - 2, start)), word = isAssigned ? wordAt(l, start) : undefined
    if (isAssigned && !word) isShell = false
    // a shell ends it at a `&` or a bracket too, but where nothing else in it is a shell's, as in a URL, that is no end
    const shells = () => { if (word && !word.isRun && !(/[&|<>()]/.test(l[word.to] ?? '') && l.slice(start, word.to) === word.value && !word.value.includes('${'))) put(word.value, word.isKept && /[$`]/.test(word.value)) }
    if (q !== '"' && q !== "'" && !at(TICKED, from)) {
      const hash = q === '#' ? 0 : l.slice(from).search(/\s#/), rest = l.slice(from, hash < 0 ? undefined : from + hash).trimEnd()
      if (hash >= 0 && note === undefined && !(word && word.to > from + hash)) last = from + hash
      const stop = END.exec(rest)
      whole(rest.replace(/;$/, ''))
      plain(rest.slice(0, stop?.index))
      shells()
      if (!word && !stop) break
      i = word ? after(word.to) : from + stop!.index + stop![0].length
      continue
    }
    // the quote that may close it, and the first with no backslash before it
    let end = 0, closing = 0, left = 300
    for (let j = l.indexOf(q, from + 1); j >= 0 && left-- && !(end && j > end + 5000); j = l.indexOf(q, j + 1)) {
      let k = j
      while (k > from + 1 && l[k - 1] === '\\') k--
      const isSlashed = (j - k) % 2 === 1
      if (!isSlashed) closing ||= j
      if ((!isSlashed || !end) && at(AFTER, j + 1)) { end = j; if (!isSlashed) break }
    }
    // as a shell or most dotenv readers take it: an escaped quote or backslash is itself, a `\n` stays
    const quoted = (to: number) => { const text = l.slice(from + 1, to), value = q === '"' ? text.replace(/\\(["\\$`])/g, '$1') : text.replaceAll("\\'", "'"); put(value, /[$`]/.test(value) && (q !== '"' || isKeptIn(text))) }
    if (!end && !closing && !word) {
      if (!isOpen(q) && !l.includes('-----BEGIN ', from)) { quoted(l.length); plain(l.slice(from + 1).trimEnd()) }
      break
    }
    if (end) quoted(end)
    let far = end
    while (far > 0 && l[far - 1] === '\\' && left-- > 0) far = l.indexOf(q, far + 1)
    if (far > end && at(LAST, far + 1)) quoted(far)
    if (!end || closing !== end || (!at(LAST, end + 1) && (!isAssigned || l.slice(from, end).includes('#')))) whole(l.slice(from, note).trimEnd())
    if (closing && closing !== end) quoted(closing)
    shells()
    i = after(word ? word.to : (closing || end) + 1)
  }
  // one that only has more backslashes before its symbols than another is found by that
  return all.filter(x => { const bare = x.value.includes('\\') ? x.value.replace(/\\(?=\W)/g, '') : x.value; return bare === x.value || !all.some(y => y.key === x.key && y.value === bare) })
}
// A value that only names others (`${OTHER}`, `${OTHER:?not set}`, `${A}-${B}`, `$OTHER`) or runs a command (`$(cat key)`, an `.envrc`'s) holds
// no secret of its own. No name has a digit but at its end, or it is in capitals, so `$uperS3cret` is a value: a dotenv reader takes it as
// it is. So is what starts as a command, but neither ends as one nor has a word behind the first.
const REF = /^\$(?:[A-Z_][A-Z0-9_]*|[A-Za-z_]+\d{0,2})$|^\$\((?:[\s\S]*\)|\S*\s)|^`(?:[^`]*`|\S*\s)/
const REFS = /\$\{[!#]?\w+(?:\[[^\]{}]*\])?(?:(?:[#%\/^,@]|:?\?|:[ \d])[^{}]*)?\}/g
// a value with `by` in place of each `${…}` in it, one within another first
const without = (value: string, by: string) => { let text = filled(value); for (let left = 5, was = ''; left-- && text !== was;) { was = text; text = text.replace(REFS, by) } return text }
const isRef = (value: string) => REF.test(value) || !ALNUM.test(without(value, '').replace(/^[a-z][a-z\d+.-]*:\/\//i, ''))
// A value with no more than it says itself: a plain word for each other that it names, and in a URL a plain host for one, and no user, password,
// port or part of the path that is one. There `$db_user` is one too, and `$ecret` is none, and neither is one that is kept as it is (`isLiteral`).
const itself = (value: string, isLiteral: boolean) => {
  if (!value.includes('$')) return value
  const text = without(value, '\0'), host = (s: string) => s.replace(/:\0+(?=,|$)/g, '').replace(/\0+/g, 'example.com')
  return text.includes('://') ? (isLiteral ? text : text.replace(/\$(?:[A-Z_][A-Z0-9_]*|[a-z]+(?:_[a-z]+)+\d{0,2})(?!\w)/g, '\0')).replace(/(:\/\/)(?:[^\s\/?#:@]*:)?\0+@/g, '$1').replace(/:\/\/[^\s\/?#]*/g, host).replace(/\/[\0._~-]+(?:\.[a-z]{2,5})?(?=[\/?#,\s]|$)/g, part => part.includes('\0') ? '' : part).replace(/\0+/g, 'ab') : text.replaceAll('\0', 'x')
}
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
// Whether a key's name alone says that it has a secret, whatever that looks like. A long text has the same names over and over.
const judged = new Map<string, boolean>()
export const isSecretName = (key: string) => {
  let is = judged.get(key)
  if (is === undefined) { if (judged.size > 5000) judged.clear(); judged.set(key, is = saysSecret(wordsOf(key))) }
  return is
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
const looksSecret = (words: readonly string[], value: string, isLiteral = false): boolean => {
  if (new RegExp(EXAMPLES[0]!.pattern).test(value) || /-----BEGIN [A-Z ]*PRIVATE KEY/.test(value)) return true
  const v = itself(value, isLiteral).replace(/(?:^|@)sha256:[0-9a-f]{64}$/, '') // a container image's digest
  if (/^(?:https?|wss?|postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?):\/\//.test(v)) return v.includes(',') ? v.split(',').some(x => looksSecret(words, x.trim(), isLiteral)) : !isBenignUrl(v)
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
  if (holdsPh(value) || (!isLiteral && isRef(value)) || !ALNUM.test(value)) return false
  const words = wordsOf(key)
  if (saysSecret(words)) return strong(value) || (value.length >= WEAK_MIN && !COMMON.test(value))
  if ((saysWhich(words) && strong(value)) || (words.some(w => SECRET_WORD.test(w) || w === 'AUTH') && isPlainlyOne(value))) return true
  if (whatOf(words).at(-1) === 'AUTH' && strong(value) && /[0-9]/.test(value) && !/[:\/]/.test(value) && !AUTH_METHOD.test(value)) return true
  if (saysSecretPlace(words) && /^(?:[a-z][\w+.-]*:\/)?\/|^[\w.~-]+\/\S/i.test(value)) return true
  return looksSecret(words, value, isLiteral)
}
export const envValues = (text: string, most?: number) => {
  const last = { '"': text.lastIndexOf('"'), "'": text.lastIndexOf("'"), '`': text.lastIndexOf('`') } as Record<string, number>
  let next = 0
  return text.split('\n').flatMap(l => {
    next += l.length + 1
    const later = next
    return lineValues(l.replace(/\r$/, ''), q => last[q]! >= later, most).filter(x => x.value)
  })
}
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
