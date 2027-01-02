import { test, expect, mock } from 'claude-code/testing'
import { isOtherFile, isPlain, looksThrough, parent, pathsIn, printedBy, readings, removes, savesOutput } from './calls'
import { composeEnvFiles, envValues, isEnvSecret, partsOf } from './env'
import { printedValues } from './printed'
import { COMPACT_NOTE, PLACEHOLDER_GUIDE, SUBAGENT_NOTE, fresh, inRule, mask, migrate, restore } from './redact'
import { EXAMPLES } from './rules'
import { asText, expands, filledIn, typedIn, withVars } from './shell'
import { SPARES, VARS } from './vars'

// Fixtures are split so no literal matches ~/dotagents/scripts/git-hooks/lib/secret-content.ere,
// which dotagents' pre-push gate runs over every added line (this file came from there), and
// so the live plugin leaves this file readable (and so editable): split inside the name or
// keyword, as in 'DB_PASS' + 'WORD=…', never at the separator. Code-shaped negatives need no split.
const GH = 'ghp_' + 'a'.repeat(36)
const ANT = 'sk-ant-' + 'api03-' + 'abcdefghijklmnopqrstuv'
const ACME = 'acme' + '_k3y9x2q7'
const MAIL = 'ann' + '@example.com'

// A placeholder, spelled with escapes so no file of this plugin holds one a restore would fill in.
const ph = (label: string, n: number | string = 1) => '${REDACT_' + n + ':?' + label + '}'
// the same, escaped: restore writes it as the literal placeholder
const esc = (label: string, n: number | string = 1) => '${!REDACT_' + n + ':?' + label + '}'
type Patterns = Parameters<typeof mask>[2]
// the examples as patterns, on; a pattern of a regex, a label and options
const EX: Patterns = EXAMPLES.map(r => ({ re: new RegExp(r.pattern, 'gd'), label: r.replacement }))
const pat = (src: string, label = 'SECRET', o: object = {}) => ({ re: new RegExp(src, 'gd'), label, ...o })
// for a test that does a lot: a machine with other work to do can take longer than the 5 s that the engine gives it
const LONG = { timeoutMs: 60_000 }
// masked with a vault of its own
const m1 = (s: string, patterns: Patterns = EX) => mask(s, fresh(), patterns)

test('the examples mask a vendor token or an email address under their label, the text around it stays', () => {
  expect(m1(`GITHUB_TOKEN=${GH}`)).toBe(`GITHUB_TOKEN=${ph('API_KEY')}`)
  expect(m1(`key ${ANT}`)).toBe(`key ${ph('API_KEY')}`)
  expect(m1('mail me.x+tag' + '@mail.example.co.uk.')).toBe(`mail ${ph('EMAIL')}.`)
})

test('vendor token shapes are masked', () => {
  for (const t of [
    'sk_' + 'live_' + 'a'.repeat(24), 'gl' + 'pat-' + 'a'.repeat(20), 'hf' + '_' + 'a'.repeat(34),
    'np' + 'm_' + 'a'.repeat(36), 'dckr' + '_pat_' + 'a'.repeat(20), 'S' + 'G.' + 'a'.repeat(20) + '.' + 'b'.repeat(20),
    'ya' + '29.' + 'a'.repeat(20), 'AS' + 'IA' + 'A'.repeat(16),
  ]) expect(m1(`x ${t} y`)).toBe(`x ${ph('API_KEY')} y`)
})

test('what the examples could misread is left alone', () => {
  for (const s of [
    'max_tokens: 1000', 'git status: clean', 'DB_PASS' + 'WORD=hunter2',
    'git@github.com:dboeter/cc-plugins.git', 'npm i react@18.2.0 @types/node', 'ssh root@localhost',
    'daanb@desktop:~$', 'icon@2x.png', '@app.route("/")', 'a'.repeat(65) + '@example.com',
  ]) expect(m1(s)).toBe(s)
})

test('the email example leaves systemd units, a code call and the password and host of a URL alone', () => {
  for (const s of [
    'systemctl restart getty' + '@tty1.service', 'user' + '@1000.service', 'sshd' + '@0.socket', 'x' + '@ab.cd.target',
    'run-u' + '@home.mount', 'backup' + '@daily.timer', 'user' + '@1000.slice', 'systemd-fsck' + '@dev-sda1.device',
    'session' + '@c1.scope', 'a' + '@b.path', 'dev-sda2' + '@x.swap', 'proc-sys' + '@fs.automount',
    'call obj' + '@foo.bar()', 'self.items' + '@api.client.fetch(x)',
    'https://user:hunter2' + '@db.example.com/x', 'redis://default:pw.x' + '@cache.example.org:6379',
  ]) expect(m1(s)).toBe(s)
  // an address beside them still masks
  expect(m1(`unit getty${'@'}tty1.service, mail ${MAIL}.`)).toBe(`unit getty${'@'}tty1.service, mail ${ph('EMAIL')}.`)
  expect(m1(`(${MAIL})`)).toBe(`(${ph('EMAIL')})`)
  expect(m1(`https://example.com/?to=${MAIL}`)).toBe(`https://example.com/?to=${ph('EMAIL')}`)
})

test("the README's partial-masking rules keep an address's domain and a key's prefix readable", () => {
  // the README's rules file, as it shows it
  const { rules } = JSON.parse(String.raw`{
  "rules": [
    { "name": "Email, domain kept", "pattern": "(?<![\\w.%+-])(?!git@)(?<v>[\\w.%+-]+)@[\\w-]+(?:\\.[\\w-]+)*\\.[A-Za-z]{2,}", "replacement": "EMAIL" },
    { "name": "Keys, prefix kept", "pattern": "(?<pre>\\bsk_(?:test|live)_)(?<v>[A-Za-z0-9]{16,})", "replacement": "API_KEY" }
  ]
}`)
  const rs = rules.map((r: any) => pat(r.pattern, r.replacement))
  expect(m1(`mail ${MAIL}.`, rs)).toBe(`mail ${ph('EMAIL')}@example.com.`)
  expect(m1('key ' + 'sk_' + 'test_' + 'a1B2'.repeat(6) + ' ok', rs)).toBe('key ' + 'sk_' + 'test_' + ph('API_KEY') + ' ok')
  // a git remote leaves the word git readable; a common name before the @ is masked everywhere, as the README says
  const h = fresh()
  expect(mask('origin git' + '@github.com:o/r.git, run git status', h, rs)).toBe('origin git' + '@github.com:o/r.git, run git status')
  expect(mask('from dev' + '@example.com', h, rs)).toBe(`from ${ph('EMAIL')}@example.com`)
  expect(mask('npm run dev', h, rs)).toBe(`npm run ${ph('EMAIL')}`)
})

test('the IBAN example masks an account number, in groups or not, and leaves order numbers, hashes and timestamps alone', () => {
  const iban = [pat(EXAMPLES[2]!.pattern, 'IBAN')]
  // the examples of the IBAN registry
  for (const v of ['NL91ABNA0417164300', 'NL91 ABNA 0417 1643 00', 'DE89370400440532013000', 'GB29NWBK60161331926819', 'BE68 5390 0754 7034', 'NO93 8601 1117 947', 'MT84MALT011000012345MTLCAST001S'])
    expect(m1(`to ${v}, ok`, iban)).toBe(`to ${ph('IBAN')}, ok`)
  // what stands behind one is no part of it, and what stands before it glued on hides none
  for (const [v, more] of [['BE68539007547034', ' EUR 1200'], ['BE68 5390 0754 7034', ' EUR 1200'], ['AT611904300234573201', ' AB 12'], ['ES9121000418450200051332', ' JAN 5'], ['SE4550000000058398257466', ' 100'], ['PL61109010140000071219812874', ' PLN']]) expect(m1(`pay ${v}${more}`, iban)).toBe(`pay ${ph('IBAN')}${more}`)
  for (const [before, after] of [['{"to":"a\\n', '"}'], ['a\\t', ''], ['?iban%3D', '&x=1'], ['to%20', '%20now'], ['\u001b[32m', '\u001b[0m']]) expect(m1(`${before}NL91ABNA0417164300${after}`, iban)).toBe(`${before}${ph('IBAN')}${after}`)
  for (const s of ['order NL12345678', 'VAT NL123456789B01', 'NL91ABNA04171643001', 'NL91ABNA041716430', 'DE2026122800', 'ORD-2026-00012345', '20261228T070000Z', '2026-12-28T07:00:00Z', '1798500000000', '3F2A9C1E8B7D6A5F4E3D2C1B0A9F8E7D6C5B4A39', 'nl91abna0417164300x'])
    expect(m1(s, iban)).toBe(s)
})

test('the phone example masks numbers written as one, and leaves order numbers, timestamps, addresses and amounts alone', () => {
  const phone = [pat(EXAMPLES[3]!.pattern, 'PHONE')]
  for (const v of ['+31 6 12345678', '+31612345678', '+31 6 12 34 56 78', '+31(0)20 1234567', '0031 20 1234567', '+1 (415) 555-2671', '+1-415-555-2671', '+44 20 7946 0958', '+33.6.12.34.56.78', '020-1234567', '06-12345678', '0612345678', '(020) 123 4567', '(415) 555-2671', '415-555-2671', '415.555.2671',
    '020 123 4567', '(020) 123 45 67', '06 - 12 34 56 78', '06 12 34 56 78', '0470 12 34 56', '07700 900123', '0161 496 0000', '030 / 12345678', '0043 1 5123456', '+45 12 34 56 78', '+4512345678', '+353 1 234 5678'])
    expect(m1(`call ${v}, ok`, phone)).toBe(`call ${ph('PHONE')}, ok`)
  for (const [before, v, after] of [['{"tel":"a\\n', '+31612345678', '"}'], ['a\\n', '020-1234567', '\\nb'], ['?tel%3D', '%2B31612345678', '&x=1'], ['tel%20', '0612345678', ''], ['Jane,', '+31612345678', ',x']]) expect(m1(`${before}${v}${after}`, phone)).toBe(`${before}${ph('PHONE')}${after}`)
  // the + of a diff's line, as git prints it and as Read numbers it: a number, a timestamp and a date behind it stay
  for (const at of ['', '+x\n', '12\t', '    12\t']) for (const s of ['1000123456,Jane,30', '1798500000', '1798500000000', '28-12-2026', '2026-12-28 07:00', '3112345678', '4155552671', '0212345678', '31-12-2026 10 20', '12345678']) expect(m1(`${at}+${s}`, phone)).toBe(`${at}+${s}`)
  // a list of numbers keeps none
  expect(m1('+31612345678\n+31687654321\n+14155552671', phone)).toBe(`${ph('PHONE')}\n${ph('PHONE', 2)}\n${ph('PHONE', 3)}`)
  for (const s of ['1798500000', '1798500000000', '20261228070000', '2026-12-28 07:00:00', '2026-12-28T07:00:00+01:00', '192.168.100.200', '212.200.10.55', 'v1.0.0+20130313144700', 'order 1000123456', 'ORD-0612345678', '2026-000123456', '0012345678', '978-3-16-148410-0', '123-45-6789', '4111 1111 1111 1111', '+100', '+52.370216', '12:30:45.123456', '0.612345678', 'a0612345678b', '1.234.567,89',
    '4155552671', '0212345678', '06-12-2026 14 items', '01-02-2026 10:20', '415 555 2671', '200 512 1024', '12 345 678', '0123456789012', '007 1234', '0000020 1234 5678'])
    expect(m1(s, phone)).toBe(s)
})

test('distinct values get distinct numbers, and a value keeps its placeholder', () => {
  const h = fresh()
  const other = 'bob' + '@example.com'
  expect(mask(`${MAIL} ${other} ${MAIL}`, h, EX)).toBe(`${ph('EMAIL', 1)} ${ph('EMAIL', 2)} ${ph('EMAIL', 1)}`)
  expect(mask(`${GH} then ${other}`, h, EX)).toBe(`${ph('API_KEY', 3)} then ${ph('EMAIL', 2)}`)
})

test('a value once matched is masked wherever it comes back, inside a word too, with no rule on', () => {
  const h = fresh()
  mask('PASS=hunter2isgood', h, [pat('(?<=PASS=)\\S+')])
  for (const [before, after] of [['login ', ' ok'], ['(', ')'], ['tok_', '_x'], ['config', ''], ['', 's'], ['-p', ' -h db'], ['password%3D', '&x=1'], ['\u001b[32m', '\u001b[0m'], ['"a\\n', '\\nb"']] as const)
    expect(mask(`${before}hunter2isgood${after}`, h, [])).toBe(`${before}${ph('SECRET')}${after}`)
})

test('a short value, or one of letters or digits alone, matches as a whole word only', () => {
  // 11 characters at most, letters alone, digits alone
  for (const v of ['hunter2', 'hunter2good', 'correct' + 'horsebattery', '8392' + '0174', '1234567890123456']) {
    const h = fresh()
    mask(`PASS=${v}`, h, [pat('(?<=PASS=)\\S+')])
    expect(mask(`a ${v}, (${v}) -${v}`, h, [])).toBe(`a ${ph('SECRET')}, (${ph('SECRET')}) -${ph('SECRET')}`)
    for (const s of [`tok_${v}`, `x${v}`, `${v}x`, `-p${v}`]) expect(mask(s, h, [])).toBe(s)
    // what an escape ends with is no part of the word
    for (const before of ['%3D', '%253D', '"a\\n', '\\\\t', '\\u00e9']) expect(mask(`${before}${v}`, h, [])).toBe(`${before}${ph('SECRET')}`)
  }
})

test('a value in italics is masked, as WebFetch writes a page and a person types it; one within a name stays', () => {
  const h = fresh(), x = ph('X')
  mask('northwind', h, [pat('northwind', 'X')])
  for (const [before, after] of [['_', '_'], ['is _the ', ' team_ so'], ['**_', '_**'], ['__', '__'], ['\\_', '\\_'], ['"a\\n_', '_\\nb"'], ['a_b _', ' = c__d'], ['', '_']]) {
    const text = `${before}northwind${after}`, masked = mask(text, h, [])
    expect(masked).toBe(`${before}${x}${after}`)
    expect([restore(masked, h), mask(masked, h, [])]).toEqual([text, masked])
  }
  for (const text of ['my_northwind', 'northwind_api', 'a__northwind__b', 'a\\_northwind']) expect(mask(text, h, [])).toBe(text)
  // a value with a _ of its own is found with it
  const own = fresh()
  mask('_secret', own, [pat('_secret', 'X')])
  expect(mask('_secret and a secret', own, [])).toBe(`${x} and a secret`)
})

// `%41`, `\n` or a `_` at its edge is part of a value as well as a mark that a text writes around one, and a value can start with a
// symbol, or have one that a URL encodes
test('a short value with symbols, or a mark of its own, is masked wherever one without is, and comes back as it was', () => {
  const enc = encodeURIComponent, ways: ((v: string) => string)[] = [
    v => v, v => `the ${v} here`, v => `x\\t${v}`, v => `a\\n${v}`, v => `a\\r${v}`, v => JSON.stringify({ log: `a\n${v}\nb` }), v => JSON.stringify(JSON.stringify({ log: `a\n${v}\nb` })), v => `GET /x?next=a%26pw%3D${enc(enc(v))}`, v => `GET /x?pw=${enc(v)}&b=1`, v => `GET /x?next=a%3D${enc(v)}`,
    v => `_${v}_`, v => `**${v}**`, v => `_the ${v} is_`, v => v.replace(/[_*]/g, '\\$&'), v => `_${v.replace(/[_*]/g, '\\$&')}_`, v => v.replace(/[-_.]/g, '\\$&'), v => `\\u0041${v}`, v => `"${v}"`, v => `$'a\\t${v}'`,
    // behind a colour code or one that clears the screen, with letters on both sides of the two
    v => `was\x1b[2J${v}`, v => `was\x1b[32m${v}\x1b[0mnow`, v => `was\\u001b[1;31m${v}\\u001b[0mnow`, v => `was^[[01;31m^[[K${v}^[[m`,
  ]
  for (const v of ['Rf6%41Ty3', 'Ab3xyz9_', '_Ab3xyz9', 'Rf6\\nTy3', 'Rf6_Ty3', 'Rf6_-Ty3', '%41Rf6Ty', 'Rf6Ty%41', 'a__b3-xY', 'Rf\\_6Ty3', 'Kq2-Lm7x', 'hunter2x', 'p%2Fx9-Y', '__Ab3x9_', 'x9%5f_Qz', 'Rf6\\u0041T3', "it\\'s-4x9", '!Passw0rd', 'P@ssw0rd1', '#x9-Kq2', 'Kq2$Lm7x', '(Kq2)Lm7', 'Pässw0rt1', '=x9+Kq2=', '*Ab3*xyz9']) for (const [i, way] of ways.entries()) {
    const h = fresh('s1'), text = way(v)
    mask(`KEY=${v}|`, h, [pat('(?<=KEY=)[^|]+', 'K')])
    const out = mask(text, h, [])
    expect([v, i, out.includes('REDACT_'), restore(out, h)]).toEqual([v, i, true, text])
  }
  // and stays part of a longer word
  for (const [v, texts] of [['Rf6%41Ty3', ['xRf6%41Ty3', 'Rf6%41Ty3x', 'a_Rf6%41Ty3']], ['Ab3xyz9_', ['Ab3xyz9_x', 'xAb3xyz9_', 'my_Ab3xyz9_']], ['_Ab3xyz9', ['x_Ab3xyz9', '_Ab3xyz9_id']]] as const) for (const text of texts) {
    const h = fresh('s1')
    mask(`KEY=${v}|`, h, [pat('(?<=KEY=)[^|]+', 'K')])
    expect([v, mask(text, h, [])]).toEqual([v, text])
  }
})

test('a rule that needs a word of its own finds a new value right behind an escape and in italics, and no two lines of JSON are one to it', () => {
  const id = pat('\\bACME-\\d+\\b', 'X')
  for (const [before, after] of [['"a\\n', '\\nb"'], ['\\\\t', ''], ['\\u00e9', ''], ['?id%3D', '&x'], ['%253D', ''], ['is _', '_'], ['"a\\n_', '_"'], ['self._', ' = 1']]) {
    const text = `${before}ACME-1234${after}`, h = fresh(), masked = mask(text, h, [id])
    expect([masked, restore(masked, h)]).toEqual([`${before}${ph('X')}${after}`, text])
  }
  for (const text of ['"020\\n1234567"', '020%201234567']) expect(mask(text, fresh(), [pat('\\d{3} \\d{7}')])).toBe(text)
})

test('a value matched inside a word is not split by a shorter one it starts with', () => {
  const h = fresh()
  mask('acme acme-k3y9x2q7z1', h, [pat('acme-\\w+'), pat('acme')])
  expect(mask('acme-k3y9x2q7z1X acme-x', h, [])).toBe(`${ph('SECRET')}X ${ph('SECRET', 2)}-x`)
})

test('a held value is masked however much of it is percent-encoded, in either case, and restore gives that back', () => {
  const v = 'a b!c/d+e@f(9)~é&x'
  const h = fresh()
  mask(v, h, [pat('.+')])
  const js = encodeURIComponent(v), all = js.replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`), python = all.replaceAll('%2F', '/')
  for (const s of [js, all, python, js.toLowerCase(), all.replace(/%[0-9A-F]{2}/g, x => x.toLowerCase()), python.replaceAll('%20', '+')]) {
    const masked = mask(`?x=${s}&y=1`, h, [])
    expect([s, masked]).toEqual([s, expect.stringMatching(/^\?x=\$\{REDACT_1[b-z]:\?SECRET\}&y=1$/)])
    expect(restore(masked, h)).toBe(`?x=${s}&y=1`)
  }
  // as URLSearchParams writes it, a `~` encoded and a blank as `+`, with no `%` in the text too
  for (const [value, s] of [['a~b c!d9*x', 'a%7Eb+c%21d9*x'], ['my long secret 9x', 'my+long+secret+9x'], ['my long secret 9x', 'my%2Blong%2bsecret%252B9x'],
    ['Zx9/Qw3Lm7Kp2%', 'Zx9%2FQw3Lm7Kp2%25'], ['Zx9/Qw3Lm7Kp2%', 'Zx9%252FQw3Lm7Kp2%2525'], ['Zx9/Qw3Lm7Kp2%', 'Zx9%2fQw3Lm7Kp2%'], ['Zx9/Qw3Lm7Kp2%25', 'Zx9%252FQw3Lm7Kp2%252525'], ['100%/Qw3Lm7Kp2%%', '100%25%2FQw3Lm7Kp2%25%25'], ['p%40ssw0rd12x', 'p%2540ssw0rd12x'], ['p%40ss/w0rd12x', 'p%40ss%2Fw0rd12x'], ['p%40ss/w0rd12x', 'p%252540ss%252Fw0rd12x'], ['a/b=c9d8e7f6', 'a%252Fb%253Dc9d8e7f6']] as const) {
    const w = fresh()
    mask(`PASS=${value};`, w, [pat('(?<=PASS=)[^;]+')])
    const masked = mask(`?x=${s}&y=1`, w, [])
    expect([s, masked]).toEqual([s, `?x=${ph('SECRET', '1b')}&y=1`])
    expect(restore(masked, w)).toBe(`?x=${s}&y=1`)
  }
  const w = fresh()
  mask('PASS=100%sure-9x', w, [pat('(?<=PASS=)\\S+')])
  expect(mask('100%sure-9x 100%25sure-9x', w, [])).toBe(`${ph('SECRET')} ${ph('SECRET', '1b')}`)
})

const TOK = 'tk_live.7Gd-Rs4Np8Wc1', tok = pat('tk_live\\.[\\w-]+', 'TOKEN')
for (const [how, write] of Object.entries({ 'as markdown writes it': (v: string) => v.replaceAll('_', '\\_'), 'as a regex does': (v: string) => v.replace(/\W/g, '\\$&'), 'as JSON writes a regex': (v: string) => v.replace(/\W/g, '\\\\$&') }))
  test(`a value with backslashes before its symbols, ${how}, is masked where it stands, and restore gives the text back`, () => {
    const h = fresh(), text = `see a\\_b\\.c: ${write(TOK)}\\. ${TOK} end\\-`
    mask(TOK, h, [tok])
    const masked = mask(text, h, [])
    expect(masked).toBe(`see a\\_b\\.c: ${ph('TOKEN', '1b')}\\. ${ph('TOKEN')} end\\-`)
    expect([restore(masked, h), mask(masked, h, [])]).toEqual([text, masked])
    // one that a rule finds in this spelling is known as itself after that
    const ruled = fresh(), found = mask(`key ${write(TOK)}, next`, ruled, [tok])
    expect([found, restore(found, ruled), restore(ph('TOKEN'), ruled)]).toEqual([`key ${ph('TOKEN', '1b')}, next`, `key ${write(TOK)}, next`, TOK])
  })

test('beside a value over several lines, one with backslashes is masked too, and all other backslashes stay', () => {
  const h = fresh(), key = ['-----BEGIN PRIVATE' + ' KEY-----', 'MIIabcd1234efgh5678ijkl', '-----END PRIVATE' + ' KEY-----']
  mask(key.join('\n'), h, [pat('-----BEGIN [\\s\\S]*?-----END [A-Z ]+-----', 'PEM')]); mask(TOK, h, [tok])
  const text = [...key, 'match: /\\.ya?ml$/', `token: ${TOK.replace('_', '\\_')}`, 'see a\\_b'].map((l, i) => `${i + 1}\t${l}`).join('\n')
  expect(mask(text, h, [])).toBe(`1\t${ph('PEM')}\n4\tmatch: /\\.ya?ml$/\n5\ttoken: ${ph('TOKEN', '2b')}\n6\tsee a\\_b`)
})

// what a text becomes with one value in the vault: X for it, # for it in another spelling, <PLAN> or <SESSION> for a whole name
const named = (v: string, text: string, ignoreCase = false) => {
  const h = fresh()
  mask(v, h, [{ re: new RegExp(v.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), ignoreCase ? 'dgi' : 'dg'), label: 'X' }])
  const masked = mask(text, h, [])
  expect([v, restore(masked, h), mask(masked, h, [])]).toEqual([v, text, masked])
  return masked.replaceAll(ph('X', '1b'), '#').replaceAll(ph('X', '1c'), '#').replaceAll(ph('X'), 'X').replace(/\$\{REDACT_\d+:\?(PLAN|SESSION)\}/g, '<$1>')
}
test('a value in the name of the folder that Claude Code keeps for a project is masked, and restore gives the name back', () => {
  // the folder, one of those in it, on Windows, and with letters beyond ASCII
  expect(named('acme_corp', 'in /h/.claude/projects/-h-w-acme-corp/memory/ of /h/w/acme_corp')).toBe('in /h/.claude/projects/-h-w-#/memory/ of /h/w/X')
  expect(named('Acme Corp', '-h-w-x\n-h-w-Acme-Corp\n-h-w-Acme-Corp-web-2\n-h-w-acme-corp\n-h-w-Acme-Corporate')).toBe('-h-w-x\n-h-w-#\n-h-w-#-web-2\n-h-w-acme-corp\n-h-w-Acme-Corporate')
  expect(named('Acme Corp', '/tmp/claude-1000/-h-w-acme-corp/s1', true)).toBe('/tmp/claude-1000/-h-w-#/s1')
  expect(named('acme.corp', 'C:\\Users\\me\\.claude\\projects\\C--Users-me-acme-corp\\memory')).toBe('C:\\Users\\me\\.claude\\projects\\C--Users-me-#\\memory')
  expect(named('José García', '-h-Jos--Garc-a/x')).toBe('-h-#/x')
  // where the first folder of the path starts with a symbol, as /__w does, and on a network path
  for (const top of ['---w-', '--work-', '--wsl-localhost-Ubuntu-home-me-']) expect(named('acme_corp', `/h/.claude/projects/${top}acme-corp/memory and\n${top}acme-corp`)).toBe(`/h/.claude/projects/${top}#/memory and\n${top}#`)
  // a value that starts with a symbol has a - for that too, and without it is another folder's
  for (const [v, made] of [['Ørsted', '-rsted'], ['@northwind', '-northwind'], ['_acme_corp', '-acme-corp']] as const) {
    expect(named(v, `/h/.claude/projects/-h-w-${made}/memory, /h/.claude/projects/-${made}/x, C--w-${made}-web and C--${made}`)).toBe('/h/.claude/projects/-h-w-#/memory, /h/.claude/projects/-#/x, C--w-#-web and C--#')
    expect(named(v, `/h/.claude/projects/-h-w${made}/memory and ${made.slice(1)}`)).toBe(`/h/.claude/projects/-h-w${made}/memory and ${made.slice(1)}`)
  }
  // no name of those: a word like it stays readable
  for (const text of ['the my-password-db service', '--my-password=1', 'x --db-my-password', 'see docs/my-password.txt']) expect(named('my_password', text)).toBe(text)
})

test("a plan's file whose name holds a value, or the start of one, is masked by its whole name, and restore gives it back", () => {
  const key = 'gh' + 'p_dJ4t3hN8B7mSaG2rWfL6v5kQ1E9pUdJ4t3hN'
  for (const [v, name] of [
    ['Zx9@Qw3Lm7$Kp2', 'rotate-zx9-qw3lm7-kp2-for-good-mossy-quill'], ['José García', 'for-jos-garc-a-witty-cupcake'],
    // cut at 40 characters, right behind a letter, and with a symbol at its end
    [key, 'rotate-ghp-dj4t3hn8b7msag2rwfl6v5kq1e9pu-partitioned-biscuit'], ['Zx9Qw3Lm7Kp2Vb5N', 'mysql-u-root-pzx9qw3lm7kp2vb5n-wiggly-nova'], ['correct' + 'horsebattery!', 'replace-correcthorsebattery-everywhere-crispy-cat'],
    // a plain word, and one that is all of the prompt
    ['Shell', 'move-the-shell-site-calm-otter'], ['Northwind', 'northwind-calm-otter'],
  ] as const) for (const at of ['/h/.claude/plans/', 'C:\\\\Users\\\\me\\\\.claude\\\\plans\\\\']) expect(named(v, `is ${at}${name}.md there`)).toBe(`is ${at}<PLAN>.md there`)
  // part of another word, only the first letters of one, the two words that Claude Code adds, no plan, and the word itself
  for (const text of ['/h/.claude/plans/move-the-shells-calm-otter.md', '/h/.claude/plans/move-the-she-calm-otter.md', '/h/.claude/plans/move-it-calm-shell.md', 'docs/move-the-shell-site-calm-otter.md', 'the shell script']) expect(named('Shell', text)).toBe(text)
})

test("a session's name that holds a value of its folder is masked whole, where Claude reads of sessions", () => {
  expect(named('Acme_Corp', 'This session is acme-corp-5b [607f7e] — x\n  other-one-17 [310aa6]  ·  interactive\n  acme-corp-web-c0 [310aa7]')).toBe('This session is <SESSION> [607f7e] — x\n  other-one-17 [310aa6]  ·  interactive\n  <SESSION> [310aa7]')
  expect(named('Northwind', '<cross-session-message from="northwind-83" from-session="s2" from-name="northwind-83">hi</cross-session-message>')).toBe('<cross-session-message from="<SESSION>" from-session="s2" from-name="<SESSION>">hi</cross-session-message>')
  for (const text of ['see northwind-83 and build [607f7e]', 'northwinds-83 [607f7e]', 'x="northwind-83"']) expect(named('Northwind', text)).toBe(text)
  // one that reads as a folder's name too comes back whole
  expect(named('acme_corp', '-h-acme-corp-5b [607f7e] c--h-acme-corp-5b [607f7e]')).toBe('-h-#-5b [607f7e] c--h-#-5b [607f7e]')
})

test('a text about placeholders in markdown stays as it is', () => {
  const h = fresh()
  mask(TOK, h, [tok])
  for (const text of ['write ${REDACT\\_1:?TOKEN} there', 'write ${REDACT\\_9:?API\\_KEY} there']) expect(mask(text, h, [tok])).toBe(text)
})

test('a held value comes back as JSON or a shell escapes it, and masks as a variant, so restore writes each spelling back', () => {
  const v = 'a&b/c"d<e\'f+g=1$2`3é9'
  const h = fresh()
  mask(`PASS=${v}`, h, [pat('(?<=PASS=)\\S+')])
  const json = JSON.stringify(v).slice(1, -1), go = json.replace(/[<>&]/g, c => `\\u00${c.charCodeAt(0).toString(16)}`), all = v.replace(/[^\w]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}`)
  const spellings = [json, go, json.replaceAll('/', '\\/'), all, JSON.stringify(json).slice(1, -1), JSON.stringify(go).slice(1, -1), v.replace(/[$`"\\]/g, '\\$&'), v.replaceAll("'", "'\\''")]
  const seen = new Set<string>()
  for (const s of spellings) {
    const masked = mask(`{"k":"${s}"} ${v}`, h, [])
    expect(masked).toMatch(/^\{"k":"\$\{REDACT_1[b-z]:\?SECRET\}"\} \$\{REDACT_1:\?SECRET\}$/)
    expect(restore(masked, h)).toBe(`{"k":"${s}"} ${v}`)
    seen.add(masked)
  }
  expect(seen.size).toBe(new Set(spellings).size)
  // a backslash of the value's own
  const w = fresh()
  mask('PASS=ab\\\\cd-12ef', w, [pat('(?<=PASS=)\\S+')])
  expect(mask(JSON.stringify('ab\\\\cd-12ef'), w, [])).toBe(`"${ph('SECRET', '1b')}"`)
  expect(mask('ab\\cd-12ef', w, [])).toBe('ab\\cd-12ef')
  // as bash's printf %q writes it
  const q = fresh()
  mask('PASS=Zx9!Qw(3)*Lm;7 K#p2[V]{b}~5^N|x?\n', q, [pat('(?<=PASS=).+')])
  expect(mask('export X=Zx9\\!Qw\\(3\\)\\*Lm\\;7\\ K#p2\\[V\\]\\{b\\}~5\\^N\\|x\\?', q, [])).toBe(`export X=${ph('SECRET', '1b')}`)
})

test('colour codes within a value or right before it hide it from no rule', () => {
  const on = '\u001b[1;31m\u001b[K', off = '\u001b[m\u001b[K', long = '\u001b[38;2;120;200;255;48;2;10;20;30m', v = 'Zx9Qw3Lm7Kp2Vb5N'
  const h = fresh()
  mask(`PASS=${v}`, h, [pat('(?<=PASS=)\\S+')])
  // `grep --color` marks the part it was asked for
  for (const s of [`pw ${on}Zx9${off}Qw3Lm7Kp2Vb5N`, `pw Zx9${on}Qw3${off}Lm7Kp2Vb5N`, JSON.stringify(`pw Zx9${on}Qw3${off}Lm7Kp2Vb5N`)]) expect([s, mask(s, h, []).replace(/"/g, '')]).toEqual([s, `pw ${ph('SECRET')}`])
  for (const s of [`key ${on}${GH}${off}`, JSON.stringify(`key \u001b[32m${GH}\u001b[0m`), `key ${long}${GH}`]) expect([s, m1(s).includes('ghp_')]).toEqual([s, false])
  // a text with nothing to hide keeps its colours
  for (const s of [`${on}ok${off} \u001b[32mdone\u001b[0m`, `pw ${v.slice(0, 5)}${on}x${off}`]) expect(mask(s, h, EX)).toBe(s)
})

test('a private key an env file keeps on one line is masked over several, and restore gives it back as it stood', () => {
  const lines = ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', 'MIIEv' + 'QIBADANBgkqhkiG9w0BAQEFAASCBKcw', 'ggSj/gEAA+IBAQ' + 'C7abcDEF123ghiJKL', '-----END ' + 'PRIV' + 'ATE KEY-----']
  const h = fresh(), one = lines.join('\\n') + '\\n'
  mask(`KEY=${one}`, h, [pat('(?<=KEY=)-[^"]+')])
  expect(mask(`KEY="${one}"`, h, [])).toBe(`KEY="${ph('SECRET')}"`)
  for (const [text, stood] of [
    [lines.join('\n'), lines.join('\n')], [lines.join('\r\n'), lines.join('\r\n')], [lines.map((l, i) => `${i + 1}\t${l}`).join('\n').slice(2), lines.join('\n')],
    [lines.map(l => `    ${l}`).join('\n').slice(4), lines.join('\n')], [JSON.stringify(lines.join('\n')).slice(1, -1), lines.join('\\n')], [JSON.stringify(one).slice(1, -1), undefined],
  ] as [string, string | undefined][]) {
    const masked = mask(`< ${text} >`, h, [])
    expect(masked).toMatch(/^< \$\{REDACT_1[b-z]*:\?SECRET\}(?:\\\\n)? >$/)
    if (stood !== undefined) expect(restore(masked, h)).toBe(`< ${stood} >`)
  }
  // after other text in a JSON string, indented in one, and with a diff's colours
  const C = '\u001b[32m', R = '\u001b[m'
  for (const text of [
    JSON.stringify({ msg: `signing key loaded\n${lines.join('\n')}\n` }), JSON.stringify({ msg: `a\t${lines.join('\r\n')}` }), JSON.stringify({ yaml: `key: |\n${lines.map(l => `    ${l}`).join('\n')}\nnext: 1` }),
    JSON.stringify(JSON.stringify({ msg: `x\n${lines.join('\n')}` })), lines.map(l => `${C}+${R}${C}${l}${R}`).join('\n'), JSON.stringify(lines.map(l => `${C}+${l}${R}`).join('\n')), `${C}${lines.join('\n')}${R}`,
  ]) {
    const masked = mask(text, h, [])
    expect([text.slice(0, 40), lines.filter(l => masked.includes(l))]).toEqual([text.slice(0, 40), []])
    // in a JSON string the indent is the text's own, so it comes back too
    if (text.startsWith('{"')) expect(restore(masked, h)).toBe(text)
  }
  // each line in quotes, as Node, Python's pprint, a list and YAML print it
  const [first, ...rest] = lines, node = `{\n  key: '${first}\\n' +\n${rest.map(l => `    '${l}\\n'`).join(' +\n')}\n}`, python = `{'key': '${first}\\n'\n${rest.map(l => `        '${l}\\n'`).join('\n')}}`
  for (const text of [node, python, JSON.stringify(lines, null, 2), `[\n${lines.map(l => `  '${l}',`).join('\n')}\n]`, `key: '${first}\n\n${rest.map(l => `  ${l}`).join('\n\n')}\n\n  '`, `key: |\n${lines.map(l => `  ${l}`).join('\n')}`, lines.map(l => `echo "${l}" \\`).join('\n')])
    expect([text.slice(0, 40), lines.filter(l => mask(text, h, []).includes(l))]).toEqual([text.slice(0, 40), []])
  // the \\n of a path is no line break
  const p = fresh()
  mask('DIR=C:\\new\\nice1', p, [pat('(?<=DIR=)\\S+')])
  expect(mask('C:\new\nice1', p, [])).toBe('C:\new\nice1')
})

test('a held value comes back in another case: an ignoreCase rule\'s value or an email address masks as a variant of its first placeholder (same number, a letter after it), so restore gives each spelling back as written; others stay case-sensitive', () => {
  const h = fresh()
  const ci = { re: new RegExp('acme_[a-z0-9]{8}', 'gdi'), label: 'SECRET' }
  const MIXED = 'Acme' + '_K3Y9x2q7'
  expect(mask(`id ${ACME}`, h, [ci])).toBe(`id ${ph('SECRET')}`)
  // the rule still on: a case variant keeps the number, with a letter after it
  expect(mask(`id ${ACME.toUpperCase()}`, h, [ci])).toBe(`id ${ph('SECRET', '1b')}`)
  // the rule off: the known pass matches it in any case, a new spelling the next letter
  expect(mask(`a ${ACME.toUpperCase()} b ${MIXED} c ${ACME}`, h, [])).toBe(`a ${ph('SECRET', '1b')} b ${ph('SECRET', '1c')} c ${ph('SECRET')}`)
  expect(h.v.n).toBe(1)
  expect(h.v.by?.[ph('SECRET', '1c')]).toBe('a pattern')
  expect(h.v.ci?.[ph('SECRET', '1c')]).toBe(true)
  // and where the first one has the capitals
  const mixed = fresh()
  mask(MIXED, mixed, [ci])
  expect(mask(`a ${ACME} b ${ACME.toUpperCase()}`, mixed, [])).toBe(`a ${ph('SECRET', '1b')} b ${ph('SECRET', '1c')}`)
  // a lowercase folder named by a title-case value restores as the folder is spelled
  expect(restore(`cd /srv/${ph('SECRET', '1b')}/${ph('SECRET')}`, h)).toBe(`cd /srv/${ACME.toUpperCase()}/${ACME}`)
  // a variant escaped restores to its literal text, and one the vault does not hold is refused
  expect(restore(esc('SECRET', '1b'), h)).toBe(ph('SECRET', '1b'))
  const missing = new Set<string>()
  restore(ph('SECRET', '1d'), h, missing)
  expect([...missing]).toEqual([ph('SECRET', '1d')])
  // masked twice is masked once; an unheld variant reads escaped
  expect(mask(`${ph('SECRET', '1b')} ${ph('SECRET', '1d')}`, h, [])).toBe(`${ph('SECRET', '1b')} ${esc('SECRET', '1d')}`)
  // past z the letters go on as aa, never one handed out before
  const many = fresh()
  mask('acme_aaaaaaaa', many, [ci])
  const spell = (i: number) => 'acme_aaaaaaaa'.split('').map((c, j) => (i >> (j % 9)) & 1 && /[a-z]/.test(c) ? c.toUpperCase() : c).join('')
  const seen = new Set<string>()
  for (let i = 1; i <= 27; i++) seen.add(mask(spell(i * 37), many, []))
  expect(seen.size).toBe(27)
  expect([ph('SECRET', '1z'), ph('SECRET', '1aa'), ph('SECRET', '1ab')].every(p => seen.has(p))).toBe(true)
  // an email address, from a rule without ignoreCase
  const e = fresh()
  expect(mask(`to ${MAIL}`, e, EX)).toBe(`to ${ph('EMAIL')}`)
  expect(mask(`to ${MAIL.toUpperCase()}`, e, EX)).toBe(`to ${ph('EMAIL', '1b')}`)
  expect(mask(`to ${MAIL.toUpperCase()} and ${'Ann' + '@Example.com'}`, e, [])).toBe(`to ${ph('EMAIL', '1b')} and ${ph('EMAIL', '1c')}`)
  expect(restore(ph('EMAIL', '1c'), e)).toBe('Ann' + '@Example.com')
  // a value of a case-sensitive rule stays case-sensitive
  const s = fresh()
  mask('PASS=hunter2isgood', s, [pat('(?<=PASS=)\\S+')])
  expect(mask('HUNTER2ISGOOD Hunter2isgood', s, [])).toBe('HUNTER2ISGOOD Hunter2isgood')
})

test('a credential URL is no email address: one differing only in its password\'s case gets its own placeholder', () => {
  const h = fresh()
  const url = (pw: string) => 'postgres://admin:' + pw + '@db.example.com'
  const rule = pat('postgres://\\S+', 'DB_URL')
  expect(mask(url('Hunter2pass'), h, [rule])).toBe(ph('DB_URL'))
  expect(mask(url('hunter2PASS'), h, [rule])).toBe(ph('DB_URL', 2))
  // a plain address in another case still masks, as a variant of its placeholder
  mask(MAIL, h, EX)
  expect(mask(MAIL.toUpperCase(), h, [])).toBe(ph('EMAIL', '3b'))
})

test('a held value comes back URL-encoded and masks as a variant of its placeholder; slashes, quotes and mailto: still mask', () => {
  const h = fresh()
  mask(MAIL, h, EX)
  // the encoded form gets a variant, so restore gives back the encoded text
  const enc = MAIL.replace('@', '%40')
  expect(mask(`?to=${enc}&x=1`, h, [])).toBe(`?to=${ph('EMAIL', '1b')}&x=1`)
  expect(restore(`?to=${ph('EMAIL', '1b')}&x=1`, h)).toBe(`?to=${enc}&x=1`)
  expect(h.v.by?.[ph('EMAIL', '1b')]).toBe(h.v.by?.[ph('EMAIL')])
  expect(mask(`?to=${enc.toUpperCase()}`, h, [])).toBe(`?to=${ph('EMAIL', '1c')}`)
  expect(restore(ph('EMAIL', '1c'), h)).toBe(enc.toUpperCase())
  const t = fresh()
  mask('TOKEN=a&b9secret', t, [pat('(?<=TOKEN=)\\S+')])
  expect(mask('?token=a%26b9secret&x=1', t, [])).toBe(`?token=${ph('SECRET', '1b')}&x=1`)
  expect(restore(`?token=${ph('SECRET', '1b')}&x=1`, t)).toBe('?token=a%26b9secret&x=1')
  expect(mask(`mailto:${MAIL} "${MAIL}" /${MAIL}/ '${MAIL}'`, h, [])).toBe(`mailto:${ph('EMAIL')} "${ph('EMAIL')}" /${ph('EMAIL')}/ '${ph('EMAIL')}'`)
})

test('a held value spanning lines masks as Read, grep -n or an indent shows it, and with CRLF', () => {
  const lines = ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', 'MIIEv' + 'QIBADANBgkqhkiG9w0BAQEFAASCBKcw', 'ggSjAgEAAoIBAQ' + 'C7abcDEF123ghiJKL', '-----END ' + 'PRIV' + 'ATE KEY-----']
  const key = lines.join('\n')
  const block = pat('-----BEGIN [\\s\\S]*?-----END [A-Z ]+-----')
  const h = fresh()
  mask(`cat:\n${key}\n`, h, [block])
  expect(Object.values(h.v.ph)).toEqual([key])
  const shown = (f: (l: string, i: number) => string) => lines.map(f).join('\n')
  // Read: a padded line number and a tab, or an arrow
  expect(mask(shown((l, i) => `${String(i + 1).padStart(6)}\t${l}`), h, [])).toBe(`     1\t${ph('SECRET')}`)
  expect(mask(shown((l, i) => `${i + 1}→${l}`), h, [])).toBe(`1→${ph('SECRET')}`)
  // grep -n, and its context lines
  expect(mask(shown((l, i) => `certs/k1:${i + 12}:${l}`), h, [])).toBe(`certs/k1:12:${ph('SECRET')}`)
  expect(mask(shown((l, i) => `${i + 12}-${l}`), h, [])).toBe(`12-${ph('SECRET')}`)
  // indented
  expect(mask(shown(l => `    ${l}`), h, [])).toBe(`    ${ph('SECRET')}`)
  // CRLF in the text, or in the value
  expect(mask(key.replace(/\n/g, '\r\n'), h, [])).toBe(ph('SECRET'))
  const crlf = fresh()
  mask(key.replace(/\n/g, '\r\n'), crlf, [block])
  expect(mask(shown((l, i) => `${i + 1}\t${l}`), crlf, [])).toBe(`1\t${ph('SECRET')}`)
  // with a line run into a word it is not the whole key, and each line of it is masked on its own; its head and foot say nothing
  expect(mask(shown((l, i) => i === 2 ? `x${l}` : l), h, [])).toBe(`${lines[0]}\n${ph('SECRET', '1b')}\nx${ph('SECRET', '1c')}\n${lines[3]}`)
  // a caseless one in another case, as Read shows it, masks as a variant: restore gives back the
  // lines in that case, without the prefixes, and with the value's own line breaks
  const ci = fresh()
  mask(key.replace(/\n/g, '\r\n'), ci, [{ re: new RegExp(block.re.source, 'gdi'), label: 'SECRET' }])
  const lower = (f: (l: string, i: number) => string) => lines.map(l => l.toLowerCase()).map(f).join('\n')
  expect(mask(lower((l, i) => `${i + 1}\t${l}`), ci, [])).toBe(`1\t${ph('SECRET', '1b')}`)
  expect(restore(ph('SECRET', '1b'), ci)).toBe(key.toLowerCase().replace(/\n/g, '\r\n'))
  // the same spelling again, shown another way, is the same variant; the first spelling stays the base
  expect(mask(lower(l => `    ${l}`), ci, [])).toBe(`    ${ph('SECRET', '1b')}`)
  expect(mask(shown((l, i) => `${i + 1}\t${l}`), ci, [])).toBe(`1\t${ph('SECRET')}`)
  expect(Object.keys(ci.v.ph)).toEqual([ph('SECRET'), ph('SECRET', '1b')])
})

test("a rule's options: strong, min and prose", () => {
  // strong: 8 or more characters of two kinds out of letters, digits and symbols
  const strong = [pat('(?<pre>bearer )(?<v>\\S+)', 'TOKEN', { strong: true })]
  expect(m1('bearer 12345678', strong)).toBe('bearer 12345678')
  expect(m1('bearer abcdefghij', strong)).toBe('bearer abcdefghij')
  expect(m1('bearer 1234-5678', strong)).toBe(`bearer ${ph('TOKEN')}`)
  // min: that long, and not of lowercase letters only
  const min = [pat('(?<pre>pw=)(?<v>\\S+)', 'SECRET', { min: 4 })]
  for (const s of ['pw=ab1', 'pw=letmein']) expect(m1(s, min)).toBe(s)
  expect(m1('pw=letme1n', min)).toBe(`pw=${ph('SECRET')}`)
  expect(m1('pw=Letmein', min)).toBe(`pw=${ph('SECRET')}`)
  // prose: a match after a colon with words after it on the line stays
  const prose = [pat('(?<pre>pw: )(?<v>\\S+)', 'SECRET', { prose: true })]
  expect(m1('pw: a password here', prose)).toBe('pw: a password here')
  expect(m1('pw: hunter2', prose)).toBe(`pw: ${ph('SECRET')}`)
})

test("your patterns leave a placeholder whole, so restore gives the text back", () => {
  const h = fresh()
  const s = `key ${GH} and ABCDE 42`
  const masked = mask(s, h, [...EX, { re: /[A-Z]{4,}/g, label: 'SECRET' }, { re: /\d+/g, label: 'SECRET' }])
  expect(masked).toBe(`key ${ph('API_KEY')} and ${ph('SECRET', 2)} ${ph('SECRET', 3)}`)
  expect(restore(masked, h)).toBe(s)
  const escaped = `doc ${esc('API_KEY', 42)}`
  expect(mask(escaped, h, [...EX, { re: /[A-Z]{4,}/g, label: 'SECRET' }, { re: /\d+/g, label: 'SECRET' }])).toBe(escaped)
})

test('a placeholder the vault does not hold reads escaped, and restore writes the escape as the literal', () => {
  const h = fresh()
  expect(mask(`doc names ${ph('API_KEY', 7)}`, h, [])).toBe(`doc names ${esc('API_KEY', 7)}`)
  expect(mask(`doc names ${esc('API_KEY', 7)}`, h, [])).toBe(`doc names ${esc('API_KEY', 7)}`)
  const missing = new Set<string>()
  expect(restore(`doc names ${esc('API_KEY', 7)}`, h, missing)).toBe(`doc names ${ph('API_KEY', 7)}`)
  expect(missing.size).toBe(0)
})

test('masking twice is masking once', () => {
  const h = fresh()
  const patterns = [...EX, pat('(?<=PASS=)\\w+')]
  const once = mask(`PASS=two ${MAIL} ${GH}`, h, patterns)
  const numbers = h.v.n
  expect(mask(once, h, patterns)).toBe(once)
  expect(h.v.n).toEqual(numbers)
})

// A short value counts as a word of its own alone, and so does what a rule may find. It is one once a placeholder stands beside it.
test('a value that touches another one is masked too, whichever stands first, and once is enough', LONG, () => {
  const long = ['sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc', 'aB3$dE5f' + 'G7h!kL9m'], short = ['Hunt' + 'er2x', '!pw12x', 'Ab1!x#', 'étage12x', '-pw34-', '+pw56x'], ruled = ['ACC-1234', 'TOK0a1b' + '2c3d4e5f'], rules = [pat('\\bACC-\\d{4}\\b', 'ACCOUNT'), pat('TOK[0-9a-f]{12}', 'TOKEN')]
  for (const a of [...long, ruled[1]!]) for (const b of [...long, ...short, ...ruled]) for (const by of ['', '_', '\\n', '%3D']) for (const text of [a + by + b, b + by + a, b + by + a + by + b].map(t => `x ${t} y`)) {
    const h = fresh()
    mask([...long, ...short].join('\n'), h, [pat('[^\\n]+')])
    const once = mask(text, h, rules)
    expect([text, [a, b].filter(v => once.includes(v)), mask(once, h, rules), restore(once, h)]).toEqual([text, [], once, text])
  }
  // so is each of a row of them, however long that is, in a long text too
  const line = '\na line of a log\n'.repeat(30_000), words = ' some words, '.repeat(40_000)
  for (const v of ['ab12' + '!', '!ab' + '12']) for (const [n, around] of [[5, ''], [9, ''], [40, ''], [9, line], [40, line], [9, words]] as const) {
    const h = fresh()
    mask(`${long[0]}\n${v}`, h, [pat('[^\\n]+')])
    const text = around + v.repeat(n) + around, t = Date.now(), once = mask(text, h, rules)
    expect([v, n, around.length, once.split(v).length - 1, restore(once, h) === text, Date.now() - t < 6000]).toEqual([v, n, around.length, 0, true, true])
  }
  const h = fresh(), t = Date.now()
  mask(`${long[0]}\nab12!`, h, [pat('[^\\n]+')])
  mask('ab12!'.repeat(200_000), h, rules)
  expect(Date.now() - t < 12_000).toBe(true)
})

test('restore puts every value back, and names the placeholders it does not hold', () => {
  const h = fresh()
  const s = `GITHUB_TOKEN=${GH}\nmail ${MAIL} again ${GH}`
  const masked = mask(s, h, EX)
  expect(masked).not.toContain('aaaa')
  expect(restore(masked, h)).toBe(s)
  const missing = new Set<string>()
  expect(restore(`x ${ph('API_KEY', 9)}`, h, missing)).toBe(`x ${ph('API_KEY', 9)}`)
  expect([...missing]).toEqual([ph('API_KEY', 9)])
})

test('a pattern that can match empty inserts no placeholders', () => {
  expect(m1('hello', [{ re: /x*/g, label: 'SECRET' }])).toBe('hello')
  expect(m1('a xx b', [{ re: /x*/g, label: 'SECRET' }])).toBe(`a ${ph('SECRET')} b`)
})

// The world beneath the plugin in a test: one session (a new `session.id` is a /clear), a clock, a
// store and files whose contents a test reads, HOME at /h, and the prompt as it entered
// (`entered()`). Registered before the test's first call on `$`. `links` maps a path to where it
// lands; a test sets `ops.set` to answer a store write itself, `ops.read` to hold a read up.
const world = (on: any, entries: Record<string, unknown> = {}, given: Record<string, string> = {}, links: Record<string, string> = {}) => {
  const store = new Map(Object.entries(entries))
  const files = new Map(Object.entries(given))
  let last = ''
  const clock = mock.clock(on, { now: 40 * DAY })
  const session = { id: 's1' }
  on('session.id', () => ({ value: session.id }))
  on('store.get', (_$: any, e: any) => ({ value: store.get(e.key) }))
  const ops: { set?: (e: { key: string; value: unknown }) => unknown; read?: (path: string) => Promise<void> } = {}
  on('store.set', (_$: any, e: any) => { if (ops.set) return ops.set(e); store.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_$: any, e: any) => { store.delete(e.key); return { value: undefined } })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('env.get', (_$: any, e: any) => ({ value: e.name === 'HOME' ? '/h' : undefined }))
  on('fs.exists', (_$: any, e: any) => ({ value: files.has(e.path) }))
  // mtimes: a file's time, 0 (no time) unless a test sets one; reads: how often each path was read
  const mtimes = new Map<string, number>(), reads = new Map<string, number>(), kinds = new Map<string, string>()
  on('fs.read', async (_$: any, e: any) => { await ops.read?.(e.path); reads.set(e.path, (reads.get(e.path) ?? 0) + 1); if (!files.has(e.path)) throw new Error(`ENOENT ${e.path}`); return { value: files.get(e.path) } })
  on('fs.write', (_$: any, e: any) => { files.set(e.path, e.text); return { value: undefined } })
  on('fs.stat', (_$: any, e: any) => (files.has(e.path) || kinds.has(e.path) || e.path in links ? { value: { kind: kinds.get(e.path) ?? 'file', size: files.get(e.path)?.length ?? 0, mtimeMs: mtimes.get(e.path) ?? 0, isLink: e.path in links, realPath: links[e.path] ?? e.path } } : { deny: `ENOENT ${e.path}` }) as any)
  on('prompt.submit', (_$: any, e: any) => { last = e.text; return { text: e.text } })
  const entered = async ($: any, text: string) => { await $.prompt.submit({ text, origin: { kind: 'composer' } }); return last }
  return { store, files, entered, mtimes, reads, kinds, clock, ops, session }
}
const DAY = 24 * 3600 * 1000
// the rules file, a rules file of these rules, and the rules a file holds
const RULES = '/h/.claude/redact-rules.json'
const OLD = '/h/.claude/redact-patterns.txt'
const file = (rules: unknown[]) => JSON.stringify({ rules }, null, 2) + '\n'
const rulesOf = (files: Map<string, string>) => JSON.parse(files.get(RULES)!).rules
// a rules file with both examples on
const ON = EXAMPLES.map(r => ({ ...r, enabled: true }))
const BOTH = { [RULES]: file(ON) }
const HOLDS_GH = { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('API_KEY')]: GH } } }
// the toasts the plugin showed, in order
const toasted = (on: any) => {
  const toasts: string[] = []
  on('ui.toast', (_$: any, e: any) => { toasts.push(e.text); return { value: undefined } as any })
  return toasts
}

test('a prompt is masked before it enters the session, its values kept in the vault', async ($, on) => {
  const { store, entered } = world(on, {}, BOTH)
  expect(await entered($, `deploy with GITHUB_TOKEN=${GH}`)).toBe(`deploy with GITHUB_TOKEN=${ph('API_KEY')}`)
  expect((store.get('vault:s1') as any).ph).toEqual({ [ph('API_KEY')]: GH })
})

test('every row the model reads is masked; an image stays, a response is left as made', async ($, on) => {
  world(on, {}, BOTH)
  const session = mock.session(on)
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
  await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: `GITHUB_TOKEN=${GH}` }, image] }] } } as any)
  await $.session.append({ door: 'response', origin: { kind: 'model', model: 'm' }, uuid: 'u2',
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: `write to ${MAIL}` }] } } as any)
  const [row, reply] = session.appended() as any[]
  expect(row.message.content[0].content).toEqual([{ type: 'text', text: `GITHUB_TOKEN=${ph('API_KEY')}` }, image])
  expect(reply.message.content[0].text).toBe(`write to ${MAIL}`)
})

test('the rules file is read once, then again only when its time or size changed: a row does not read it', async ($, on) => {
  const { files, mtimes, reads } = world(on, {}, BOTH)
  mtimes.set(RULES, 1000)
  const session = mock.session(on)
  const row = (uuid: string, text: string) => $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid,
    message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: uuid, content: [{ type: 'text', text }] }] } } as any)
  for (const u of ['u1', 'u2', 'u3', 'u4']) await row(u, `GITHUB_TOKEN=${GH}`)
  expect(reads.get(RULES)).toBe(1)
  expect((session.appended() as any[])[3].message.content[0].content[0].text).toBe(`GITHUB_TOKEN=${ph('API_KEY')}`)
  // edited by hand: both rules off, so the next row's value passes; the vault's own values stay masked
  files.set(RULES, file([])); mtimes.set(RULES, 2000)
  await row('u5', `write to ${MAIL}`)
  expect(reads.get(RULES)).toBe(2)
  expect((session.appended() as any[])[4].message.content[0].content[0].text).toBe(`write to ${MAIL}`)
})

test('a row the hook fails to mask is withheld, not passed on', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const session = mock.session(on)
  await $.session.append({ door: 'prompt', origin: { kind: 'composer' }, uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: `GITHUB_TOKEN=${GH}` }] } } as any)
  const [row] = session.appended() as any[]
  expect(JSON.stringify(row.message)).not.toContain('aaaa')
  expect(row.message.content[0].text).toContain('withheld')
})

test('what the first request carries is masked: context blocks, the system prompt, injected reminders, MCP tool descriptions', async ($, on) => {
  world(on, {}, BOTH)
  const other = 'bob' + '@example.com'
  on('prompt.context', () => ({ blocks: [{ name: 'claudeMd', text: `deploy key ${GH}` }, { name: 'userEmail', text: `The address is ${MAIL}.` }, { name: 'currentDate', text: '2026-10-17' }] }) as any)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }, { id: 'env', text: `key ${ANT}`, scope: 'session' }] }) as any)
  on('prompt.attachment', () => ({ text: `the file says ${ANT}` }))
  on('tool.describe', (_$: any, e: any) => ({ description: e.description }))
  const ctx: any = await $.prompt.context({ blocks: [] } as any)
  expect(ctx.blocks.map((b: any) => b.text)).toEqual([`deploy key ${ph('API_KEY')}`, `The address is ${ph('EMAIL', 2)}.`, '2026-10-17'])
  const sys: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect(sys.sections.map((s: any) => s.id)).toEqual(['intro', 'env', 'redact:placeholders'])
  expect(sys.sections.slice(0, 2).map((s: any) => s.text)).toEqual(['You are Claude.', `key ${ph('API_KEY', 3)}`])
  expect(sys.sections[2]).toMatchObject({ id: 'redact:placeholders', scope: 'session', text: expect.stringContaining('${REDACT_n:?LABEL}') })
  expect(((await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } } as any)) as any).text).toBe(`the file says ${ph('API_KEY', 3)}`)
  const described = async (tool: string) => ((await $.tool.describe({ tool, description: `mail ${other}` } as any)) as any).description
  expect(await described('mcp__x__post')).toBe(`mail ${ph('EMAIL', 4)}`)
  expect(await described('Bash')).toBe(`mail ${other}`)
})

test("a command's arguments are masked before it runs, a skill's text before the model reads it; /redact's own are not", async ($, on) => {
  const { files } = world(on, {}, BOTH)
  const args: string[] = []
  on('command.run', (_$: any, e: any) => { args.push(e.args); return { text: 'ran' } })
  on('skill.prompt', () => ({ text: `use GITHUB_TOKEN=${GH}` }))
  await $.command.run({ command: 'deploy', args: `to ${MAIL}` } as any)
  expect(args).toEqual([`to ${ph('EMAIL')}`])
  expect(((await $.skill.prompt({ skill: 'ship', text: 'x' } as any)) as any).text).toBe(`use GITHUB_TOKEN=${ph('API_KEY', 2)}`)
  await $.command.run({ command: 'redact', args: `add ${'bob' + '@example.com'}` } as any)
  expect(rulesOf(files).at(-1).pattern).toBe('bob' + '@example.com')
})

test('a tool gets the real values back in its input, nested ones too, remote tools included', async ($, on) => {
  world(on, HOLDS_GH)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  await $.tool.call({ tool: 'Bash', command: `gh auth login --with-token <<< ${ph('API_KEY')}` })
  await $.tool.call({ tool: 'mcp__x__post', body: { headers: [`Authorization: token ${ph('API_KEY')}`] } } as any)
  await $.tool.call({ tool: 'WebFetch', url: `https://h/?k=${ph('API_KEY')}`, prompt: 'p' } as any)
  expect(ran.map(e => e.command ?? e.body?.headers[0] ?? e.url)).toEqual([`gh auth login --with-token <<< ${GH}`, `Authorization: token ${GH}`, `https://h/?k=${GH}`])
})

test('a tool gets the real value where a placeholder is the name of a field, at any depth', async ($, on) => {
  world(on, HOLDS_GH)
  const ran: any[] = [], p = ph('API_KEY'), call = async (input: object) => ((await $.tool.call({ tool: 'mcp__x__put', ...input } as any)) as any).deny
  on('tool.call', async (_$: any, { tool, tool_use_id, ...input }: any) => { ran.push(input); return { result: {} } as any })
  for (const input of [{ [p]: 1 }, { of: { [`to ${p}`]: { [p]: p } }, all: [{ [p]: 1, b: 2 }] }, { [esc('API_KEY')]: 1 }]) expect(await call(input)).toBeUndefined()
  expect(ran).toEqual([{ [GH]: 1 }, { of: { [`to ${GH}`]: { [GH]: GH } }, all: [{ [GH]: 1, b: 2 }] }, { [p]: 1 }])
  // one that this session does not hold refuses the call, as in a value
  for (const input of [{ [ph('API_KEY', 2)]: 1 }, { of: [{ [ph('API_KEY', 2)]: 1 }] }]) expect(await call(input)).toContain(`${ph('API_KEY', 2)} is no placeholder`)
  expect(ran.length).toBe(3)
})
test('a placeholder as the name of a field takes no other field\'s place', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('A')]: 'tool', [ph('B', 2)]: 'text' } } })
  const ran: any[] = []
  on('tool.call', async (_$: any, { tool_use_id, ...e }: any) => { ran.push(e); return { result: {} } as any })
  await $.tool.call({ tool: 'mcp__x__put', text: `a ${ph('A')}`, [ph('A')]: 'Bash', [ph('B', 2)]: 1 } as any)
  expect(ran).toEqual([{ tool: 'mcp__x__put', text: 'a tool', [ph('A')]: 'Bash', [ph('B', 2)]: 1 }])
})

// Beneath the plugin: the permission rules' answer (`rules`) to redact's query (the call itself, with an id, is let
// through), the variables set (`env`), and each Bash call as it ran with the variables it had.
type Verdict = { decision: string; rule?: string }
type Rules = (command: string) => Verdict
const ALLOW: Rules = () => ({ decision: 'allow' }), ASK: Rules = () => ({ decision: 'ask' })
// an allow rule, as Claude Code reads one: it does not match a command that holds a variable in braces
const RULE: Rules = command => ({ decision: command.includes('$' + '{') ? 'ask' : 'allow' })
const shell = (on: any, rules: Rules = ASK, env = new Map<string, string>()) => {
  const ran: { command: string; env: Record<string, string> }[] = [], asked: string[] = []
  on('tool.check', (_$: any, e: any) => { if (e.tool_use_id) return { decision: 'allow' } as any; asked.push(e.input.command); return rules(e.input.command) as any })
  on('env.set', (_$: any, e: any) => { if (e.value === undefined) env.delete(e.name); else env.set(e.name, e.value); return { value: {} } as any })
  on('tool.call', async (_$: any, e: any) => { ran.push({ command: e.command, env: Object.fromEntries(env) }); return { result: {} } as any })
  return { ran, asked, env }
}

test('a Bash command that needs a permission runs as written, its value in a variable for that call only', async ($, on) => {
  world(on, HOLDS_GH)
  const { ran, asked, env } = shell(on)
  const command = `curl -H "Authorization: Bearer ${ph('API_KEY')}" https://h/`
  await $.tool.call({ tool: 'Bash', command, description: `use ${ph('API_KEY')}` } as any)
  expect(ran).toEqual([{ command, env: { REDACT_1: GH } }])
  expect(asked).toEqual([`curl -H "Authorization: Bearer ${GH}" https://h/`])
  expect(env.size).toBe(0)
})

test('a Bash command an allow rule covers has its value typed in, so the rule still matches; bypass mode takes the variable', async ($, on) => {
  world(on, HOLDS_GH)
  let rules = RULE
  const { ran } = shell(on, c => rules(c))
  const command = `curl -d "${ph('API_KEY')}" h`
  await $.tool.call({ tool: 'Bash', command } as any)
  rules = ALLOW
  await $.tool.call({ tool: 'Bash', command } as any)
  expect(ran).toEqual([{ command: `curl -d "${GH}" h`, env: {} }, { command, env: { REDACT_1: GH } }])
})

test('a command with its value typed in and no description is named as Claude wrote it, as Claude Code tells other apps the name of one in the background', async ($, on) => {
  world(on, HOLDS_GH)
  let rules = RULE
  shell(on, c => rules(c))
  const names: unknown[] = [], command = `curl -d "${ph('API_KEY')}" h`
  on('tool.run', async (_$: any, e: any) => { names.push(e.description); return { result: {} } as any })
  for (const more of [{}, { description: 'send it' }]) await $.tool.call({ tool: 'Bash', command, ...more } as any)
  rules = ALLOW
  await $.tool.call({ tool: 'Bash', command } as any)
  expect(names).toEqual([command, 'send it', undefined])
})

test('where bash would not expand the placeholder, the command is written so that it does, and holds no value', async ($, on) => {
  world(on, HOLDS_GH)
  const { ran } = shell(on)
  const p = ph('API_KEY')
  for (const command of [`echo '${p}' > .env`, `echo "${p}" 'k: ${p}'`, `echo "${p} ${esc('API_KEY', 5)}"`, `cat <<'EOF' > .env\nK=${p} $x \\n\nEOF`]) await $.tool.call({ tool: 'Bash', command } as any)
  expect(ran.map(r => r.command)).toEqual([`echo "${p}" > .env`, `echo "${p}" 'k: '"${p}"`, `echo "${p} \\${ph('API_KEY', 5)}"`, `cat <<EOF > .env\nK=${p} \\$x \\\\n\nEOF`])
  expect(ran.every(r => r.env.REDACT_1 === GH)).toBe(true)
})

test('a Monitor command gets its value in a variable too', async ($, on) => {
  world(on, HOLDS_GH)
  const { ran } = shell(on)
  await $.tool.call({ tool: 'Monitor', command: `tail -f "${ph('API_KEY')}"`, description: `watch ${ph('API_KEY')}` } as any)
  await $.tool.call({ tool: 'Monitor', command: 'tail -f log | grep "$REDACT_1"' } as any)
  expect(ran).toEqual([{ command: `tail -f "${ph('API_KEY')}"`, env: { REDACT_1: GH } }, { command: 'tail -f log | grep "$REDACT_1"', env: { REDACT_1: GH } }])
})

test('another spelling of a value, or a number past the last variable, takes a spare one; a shortened number is the first spelling', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: VARS + 1, vn: { [ph('K')]: 1 }, ph: { [ph('K')]: 'Acme9x', [ph('K', '1b')]: 'ACME9X', [ph('K', VARS)]: GH, [ph('K', VARS + 1)]: ANT } } })
  const { ran, env } = shell(on)
  const spare = (n: number) => ph('K', 1).replace('_1', `_S${n}`)
  await $.tool.call({ tool: 'Bash', command: `a "${ph('K', '1b')}" "${ph('K')}"` } as any)
  await $.tool.call({ tool: 'Bash', command: 'a "$REDACT_1"' } as any)
  await $.tool.call({ tool: 'Bash', command: `a "${ph('K', VARS)}" "${ph('K', VARS + 1)}"` } as any)
  expect(ran).toEqual([
    { command: `a "${spare(1)}" "${ph('K')}"`, env: { REDACT_S1: 'ACME9X', REDACT_1: 'Acme9x' } },
    { command: 'a "$REDACT_1"', env: { REDACT_1: 'Acme9x' } },
    { command: `a "${ph('K', VARS)}" "${spare(1)}"`, env: { ['REDACT_' + VARS]: GH, REDACT_S1: ANT } },
  ])
  // the shell has no variable of that name
  for (const name of ['$REDACT_1b', '${REDACT_1b}', `$REDACT_${VARS + 1}`]) {
    const no: any = await $.tool.call({ tool: 'Bash', command: `a "${name}"` } as any)
    expect([name, no.deny]).toEqual([name, expect.stringContaining('in full')])
  }
  expect(ran.length).toBe(3)
  expect(env.size).toBe(0)
})

test('commands at once that each need a spare variable each get their own value, in bypass mode too', async ($, on) => {
  const four = [1, 2, 3, 4], ph2 = (n: number) => ph('K', `${n}b`)
  world(on, { 'vault:s1': { at: 39 * DAY, n: 4, vn: Object.fromEntries(four.map(n => [ph('K', n), 1])), ph: Object.fromEntries(four.flatMap(n => [[ph('K', n), `Acme9x${n}`], [ph2(n), `ACME9X${n}`]])) } })
  const env = new Map<string, string>(), ran: [string, string | undefined][] = []
  // each check takes a while, the first the longest, as rules and hooks do
  on('tool.check', async (_$: any, e: any) => { if (!e.tool_use_id) await new Promise<void>(go => (globalThis as any).setTimeout(go, 30 - 5 * Number(/n(\d)/.exec(e.input.command)![1]))); return { decision: 'allow' } as any })
  on('env.set', (_$: any, e: any) => { if (e.value === undefined) env.delete(e.name); else env.set(e.name, e.value); return { value: {} } as any })
  on('tool.call', async (_$: any, e: any) => { const at = new Map(env); await new Promise<void>(go => (globalThis as any).setTimeout(go, 20)); ran.push([e.command.slice(0, 2), at.get(/REDACT_S\d+/.exec(e.command)?.[0] ?? '')]); return { result: {} } as any })
  await Promise.all(four.map(n => $.tool.call({ tool: 'Bash', command: `n${n} "${ph2(n)}"` } as any)))
  expect(ran.sort()).toEqual(four.map(n => [`n${n}`, `ACME9X${n}`]))
  expect(env.size).toBe(0)
})

test('more spare variables than there are: the command is refused where a rule does not allow it with the values in it', async ($, on) => {
  const many = Array.from({ length: SPARES + 1 }, (_, i) => VARS + 1 + i)
  world(on, { 'vault:s1': { at: 39 * DAY, n: VARS + SPARES + 1, ph: Object.fromEntries(many.map(n => [ph('K', n), `v${n}x`])) } })
  let rules = ASK
  const { ran } = shell(on, c => rules(c))
  const command = many.map(n => `"${ph('K', n)}"`).join(' ')
  const no: any = await $.tool.call({ tool: 'Bash', command } as any)
  expect(no.deny).toContain("can't tell")
  rules = ALLOW
  await $.tool.call({ tool: 'Bash', command } as any)
  expect(ran).toEqual([{ command: many.map(n => `"v${n}x"`).join(' '), env: {} }])
})

test('a rule that asks about the command with its values in it still asks, and one that denies it still denies', async ($, on) => {
  world(on, HOLDS_GH)
  let verdict: Verdict = { decision: 'ask', rule: 'Bash(curl *prod*)' }
  const { ran } = shell(on, () => verdict)
  const run = async () => JSON.stringify(await $.tool.call({ tool: 'Bash', command: `curl "${ph('API_KEY')}"` } as any))
  // the kit has nobody to ask, so an ask ends as a denial
  expect(await run()).toContain('denied')
  expect(ran).toEqual([])
  // no rule, only nothing that allows it: the call itself is asked about as it runs, and the kit's rules let that one through
  verdict = { decision: 'ask' }
  await run()
  expect(ran).toEqual([{ command: `curl "${ph('API_KEY')}"`, env: { REDACT_1: GH } }])
  // handed on with its value in it, for the engine to refuse by its own rule
  verdict = { decision: 'deny', rule: 'Bash(curl *prod*)' }
  await run()
  expect(ran.at(-1)).toEqual({ command: `curl "${GH}"`, env: {} })
})

test('a command redact cannot read takes a plain value where a rule allows it, and is refused otherwise', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('API_KEY')]: GH, [ph('PW', 2)]: 'Pa$$w0rd9x' } } })
  let rules = ALLOW
  const { ran } = shell(on, c => rules(c))
  const past = (p: string) => 'a `b \\$c` ' + p
  const say = async (p: string) => ((await $.tool.call({ tool: 'Bash', command: past(p) } as any)) as any).deny
  expect(await say(ph('API_KEY'))).toBeUndefined()
  expect(ran).toEqual([{ command: past(GH), env: {} }])
  expect(await say(ph('PW', 2))).toContain('double quotes')
  rules = ASK
  expect(await say(ph('API_KEY'))).toContain('double quotes')
  expect(ran).toHaveLength(1)
})

// The passwords of T-435 in every place of a command: as redact writes it with a variable, and with the value typed in.
// tests/live.mjs runs them in bash, and random commands around them.
const PASSWORDS = { apos: "it's-4Secret", dollar: 'Pa$$w0rd9x', home: 'ab$HOME-12cd', quote: 'ab"cd-12ef', slash: 'ab\\\\cd-12ef', subst: 'x$(touch PWNED)9a' }
test('a password with shell characters is quoted for where it stands, or stays out of the command', LONG, () => {
  const p = ph('PW')
  const forms = (cmd: string, v: string) => [withVars(cmd, () => v, () => 'REDACT_1'), filledIn(cmd, () => v)]
  for (const [name, v] of Object.entries(PASSWORDS)) {
    const apos = v.replaceAll("'", `'"'"'`)
    // bash splits a bare one at its blanks, and may read a backslash in it
    const bare = name === 'subst' || name === 'slash' ? `"${p}"` : p
    const isApos = name === 'apos'
    expect([name, ...forms(`a "k: ${p}"`, v)]).toEqual([name, `a "k: ${p}"`, isApos ? `a "k: ${v}"` : `a "k: "'${v}'""`])
    expect([name, ...forms(`a 'k: ${p}'`, v)]).toEqual([name, `a 'k: '"${p}"`, `a 'k: ${apos}'`])
    expect([name, ...forms(`a ${p} b`, v)]).toEqual([name, `a ${bare} b`, isApos ? `a "${v}" b` : `a '${v}' b`])
    expect([name, ...forms(`cat <<E\n${p}\nE`, v)]).toEqual([name, `cat <<E\n${p}\nE`, `cat <<E\n${v.replace(/[$\\]/g, '\\$&')}\nE`])
    expect([name, ...forms(`cat <<'E'\n$x ${p}\nE`, v)]).toEqual([name, `cat <<E\n\\$x ${p}\nE`, `cat <<'E'\n$x ${v}\nE`])
    expect([name, ...forms(`a $'k ${p}'`, v)]).toEqual([name, `a $'k '"${p}"$''`, isApos ? `a $'k '"${v}"$''` : `a $'k ${v.replaceAll('\\', '\\\\')}'`])
    // behind a backslash it is still the value that is meant, and a $ before it is a dollar sign
    expect([name, ...forms(`a "\\${p}"`, v)]).toEqual([name, `a "${p}"`, isApos ? `a "${v}"` : `a ""'${v}'""`])
    expect([name, ...forms(`a "US$${p}"`, v)]).toEqual([name, `a "US\\$${p}"`, isApos ? `a "US\\$${v}"` : `a "US\\$"'${v}'""`])
  }
  // a value with both kinds of quote, one that would end the heredoc, one bash would run on into, and one in a comment
  expect(filledIn(`a "${p}" ${p}`, () => `it's $x`)).toBe(`a "it's \\$x" "it's \\$x"`)
  for (const cmd of [`cat <<E\n${p}\nE`, `cat <<'E'\n${p}\nE`]) expect(filledIn(cmd, () => 'a\nE\nrm x')).toBeUndefined()
  // nor one that would with the text beside it: before it, behind it, on a joined line, behind tabs, in a heredoc within one
  for (const [cmd, v] of [[`cat <<EX\nE${p}\nEX`, 'X\nrm x'], [`cat <<'EX'\nE${p}\nEX`, 'X\nrm x'], [`cat <<EX\n${p}X\nrm x\nEX`, 'a\nE'], [`cat <<'EX'\n${p}X\nrm x\nEX`, 'a\nE'], [`cat <<EX\nE\\\n${p}\nEX`, 'X\nrm x'], [`cat <<-EX\n\tE${p}\nEX`, 'X\nrm x'],
    [`cat <<AA\n$(cat <<B\nA${p}\nB\n)\nAA`, 'A\nrm x'], [`a "$(cat <<EX\n${p}X\nrm x\nEX\n)"`, 'E']] as const) expect([cmd, filledIn(cmd, () => v)]).toEqual([cmd, undefined])
  expect(filledIn(`cat <<EX\n${p}${ph('Q', 2)}\nEX`, x => x === p ? 'E' : 'X\nrm x')).toBeUndefined()
  // within `$(…)` bash ends one, too, where a line only starts with its delimiter and has a `)` further on, and runs the rest
  const cut = 'EX1) ; rm x; (y'
  for (const cmd of [`a "$(cat <<'EX'\n${p}\nEX\n)"`, `a $(cat <<EX\n${p}\nEX\n)`, `a <(cat <<EX\n${p}\nEX\n)`, `a $( (b <<-EX\n\t${p}\nEX\n) )`, `cat <<A\n$(b <<EX\n${p}\nEX\n)\nA`]) expect([cmd, filledIn(cmd, () => cut), filledIn(cmd, () => 'a)EX')]).toEqual([cmd, undefined, cmd.replace(p, 'a)EX')])
  expect(filledIn(`a "$(cat <<EX\n${p}X (y)\nEX\n)"`, () => 'E')).toBeUndefined()
  for (const cmd of [`cat <<A\nx\nA\ncat <<'EX'\nE\\\n${p}\nEX`]) expect(filledIn(cmd, () => 'X\nb')).toBe(cmd.replace(p, 'X\nb'))
  for (const cmd of [`cat <<EX\n${p}\nEX`, `(cat <<EX\n${p}\nEX\n)`, `a "$(b)"; cat <<EX\n${p}\nEX`, `a "$(b \`cat <<EX\n${p}\nEX\n\`)"`]) expect(filledIn(cmd, () => cut)).toBe(cmd.replace(p, cut))
  // and what stands behind such a line in the command itself may be quoted otherwise than it looks
  for (const cmd of [`a "$(cat <<EX\nEX1 (y) ${p}\nEX\n)"`, `a "$(cat <<EX\nEX1 (y) "\nEX\n)" ${p}`]) expect([cmd, ...forms(cmd, 'W0rd')]).toEqual([cmd, undefined, undefined])
  // nor one within another heredoc, where bash joins lines and takes tabs away before it looks, whatever the inner one's quotes
  for (const [cmd, v] of [[`cat <<A\n$(b <<'E X'\nE \\\n${p}\nE X\n)\nA`, 'X\nrm x'], [`cat <<A\n$(b <<'E X'\n${p}\nE X\n)\nA`, 'a\nE \\\nX\nrm x'], [`cat <<-A\n$(b <<EX\n\t${p}\nEX\n)\nA`, 'EX\nrm x'], [`cat <<-A\n\`b <<EX\n\t${p}\nEX\n\`\nA`, 'EX\nrm x'],
    // there one backslash more or less, in a value or behind it, would join other lines
    [`cat <<A\n$(b '${p}\nc')\nA`, 'a\\'], [`cat <<A\n$(b '${p}\\\nc')\nA`, 'a\\'], [`cat <<A\n$(b '${p}')\nA`, 'a\\\nc'],
    // commands in bash 5.3
    [`a "\${ cat <<EX\n} ${p}\nEX\n}"`, 'a\nEX\nrm x']] as const) expect([cmd, v, filledIn(cmd, () => v)]).toEqual([cmd, v, undefined])
  // and a comment goes on behind one, so what is on the next line is none of a command
  expect(forms(`cat <<A\n$(b # c \\\nd '${p}'\n)\nA`, 'a\nrm x')).toEqual(Array(2).fill(`cat <<A\n$(b # c \\\nd '${p}'\n)\nA`))
  expect(filledIn(`cat <<A\n$(b <<'E X'\nE \\\n${p}\nE X\n)\nA`, () => 'Y9')).toBe("cat <<A\n$(b <<'E X'\nE \\\nY9\nE X\n)\nA")
  // the lines bash had joined there stay so where the delimiter loses its quotes
  expect(withVars(`cat <<A\n$(b <<'EX'\nc \\\nd ${p} \\e\nEX\n)\nA`, () => 'W0rd', () => 'REDACT_1')).toBe(`cat <<A\n$(b <<EX\nc d ${p} \\\\e\nEX\n)\nA`)
  // a line that only looks like it
  for (const [cmd, v, to] of [[`cat <<EX\nE${p}\nEX`, 'Y\nX', 'cat <<EX\nEY\nX\nEX'], [`cat <<EX\n ${p}\nEX`, 'a\n EX', 'cat <<EX\n a\n EX\nEX'], [`cat <<'EX'\nE\\\n${p}\nEX`, 'X1\nb', "cat <<'EX'\nE\\\nX1\nb\nEX"], [`cat <<EX\n\t${p}\nEX`, 'EX\nb', 'cat <<EX\n\tEX\nb\nEX']] as const) expect(filledIn(cmd, () => v)).toBe(to)
  // where redact can't read the command, too
  for (const doc of [`cat <<EX\nE${p}\nrm x\nEX`, `cat <<'EX'\na \\\nE${p}\nrm x\nEX`, `cat <<E"X"\nE${p}\nrm x\nEX`, `cat <<\\E\\X\nE\\\n${p}\nrm x\nEX`, `c "$(cat <<EX\nE${p}2 (y)\nEX\n)"`]) {
    const cmd = `echo \`a \\$b\`; ${doc}`
    expect([doc, typedIn(cmd, () => 'X'), typedIn(cmd, () => 'Y9')]).toEqual([doc, undefined, cmd.replace(p, 'Y9')])
  }
  // not one with so many delimiters that telling takes long
  const start = Date.now()
  expect([5, 20_000].map(n => typedIn(`echo \`a \\$b\` ${p}; ` + Array.from({ length: n }, (_, i) => `cat <<A${i}\nx\nA${i}\n`).join(''), () => 'W0rd') !== undefined)).toEqual([true, false])
  expect(Date.now() - start).toBeLessThan(1000)
  expect(filledIn(`a "$x${p}" $x${p} ~${p} {a,${p}}`, () => 'b9')).toBe(`a "$x"'b9'"" $x'b9' ~'b9' {a,'b9'}`)
  expect(filledIn(`cat <<E\n$x${p}\nE`, () => 'b9')).toBe('cat <<E\n$' + '{x}b9\nE')
  // a name behind a $ that is text, and none where `$$` is bash's process number or the $ of it is text
  for (const [before, isName] of [['\\$$x', true], ['\\\\\\$$x', true], ['\\$$$$x', true], ['$$$x', true], ['$\\$$x', true], ['$\\$x', false], ['\\$x', false], ['$$x', false], ['\\\\$$x', false], ['\\$$$x', false]] as const) expect([before, filledIn(`a "${before}${p}"`, () => 'b9'), filledIn(`a ${before}${p}`, () => 'b9')]).toEqual([before, isName ? `a "${before}"'b9'""` : `a "${before}b9"`, isName ? `a ${before}'b9'` : `a ${before}b9`])
  expect(forms(`a b # it's ${p}`, 'a\nrm x')).toEqual([`a b # it's ${p}`, `a b # it's ${p}`])
  // a $ and a backslash before it: the $ is a dollar sign, the value still arrives
  expect(forms(`a "US$\\${p}" US$\\${p}`, 'W0rd')).toEqual([`a "US\\$${p}" US'$'${p}`, `a "US\\$W0rd" US'$'W0rd`])
  expect(forms(`a "US$\\${p}"`, "it's-4")).toEqual([`a "US\\$${p}"`, `a "US\\$it's-4"`])
  // as a default within braces: a plain value typed in, another only from its variable, quoted where bash would split it
  expect(forms(`export PW="\${PW:-${p}}"`, 'W0rd')).toEqual([`export PW="\${PW:-${p}}"`, 'export PW="${PW:-W0rd}"'])
  expect(forms(`export PW="\${PW:-${p}}"`, "it's $x")).toEqual([`export PW="\${PW:-${p}}"`, undefined])
  expect(forms(`a \${PW:-${p}}`, 'a b')).toEqual([`a \${PW:-"${p}"}`, undefined])
  for (const cmd of [`a "\${x#${p}}"`, `a "\${x:-$y${p}}"`, `a "$x\\\n${p}"`]) expect([cmd, filledIn(cmd, () => 'W0rd')]).toEqual([cmd, undefined])
  expect(filledIn(`case $1 in a) b "${p}";; esac; c $((1 << 2)) '${p}'`, () => "it's $x")).toBe(`case $1 in a) b "it's \\$x";; esac; c $((1 << 2)) 'it'"'"'s $x'`)
  // one that is all brackets is told in no time too, and ordinary ones are no trouble
  for (const [open, n, is] of [['((1 ', 10_000, false], ['(', 100_000, false], ['${x:-', 50_000, false], ['( (b) ); ', 5000, true], ['((1)); ', 5000, true]] as const) {
    const cmd = `a "${p}"; ${open.repeat(n)}`, at = Date.now()
    expect([open, forms(cmd, 'W0rd').map(x => x !== undefined), Date.now() - at < 2500]).toEqual([open, [is, is], true])
  }
  // in backticks a backslash means something else, so a value that needs one is not typed in
  expect(forms('a `b "' + p + '"`', 'x`y')).toEqual(['a `b "' + p + '"`', undefined])
})
test('a value is itself where bash could take it, or what it stands behind, for more', () => {
  const p = ph('PW'), forms = (cmd: string, v: string) => [withVars(cmd, () => v, () => 'REDACT_1'), filledIn(cmd, () => v)]
  // an escape in $'…' that could go on into it, or that has bash leave out the rest
  for (const e of ['\\x', '\\x4', '\\x{4', '\\1', '\\04', '\\u12', '\\U0001f60', '\\c', '\\0', 'a\\0b', "\\'", '\\\\x4']) expect([e, ...forms(`a $'k${e}${p}'`, '41')]).toEqual([e, `a $'k${e}'"${p}"$''`, `a $'k${e}'$'41'`])
  expect(forms(`a $'k\\n' $'${p}\\x4'`, '41')).toEqual([`a $'k\\n' $''"${p}"$'\\x4'`, "a $'k\\n' $'41\\x4'"])
  // In an array within `$(…)` bash 5.3 loses a backslash that stands outside quotes, and the one of a `\'` in `$'…'` too where that is in another.
  for (const around of [(s: string) => s, (s: string) => `"$(z=(${s} b); c "\${z[@]}")"`, (s: string) => `<(declare -a z=([1]=${s}))`, (s: string) => `$(y=$(z=(${s})))`]) {
    for (const [at, to] of [['§', `"it's\\"\\$x"`], ["'k§'", `'kit'"'"'s"$x'`], ["$'k§'", `$'k'"it's\\"\\$x"$''`], ["$'\\x4§'", `$'\\x4'"it's\\"\\$x"$''`], ['"k§"', `"kit's\\"\\$x"`]] as const)
      expect(filledIn(`a ${around(at.replace('§', () => p))}`, () => `it's"$x`)).toBe(`a ${around(to)}`)
    // so a `$` right before a value has quotes too: without that backslash it would take the quotes behind it, and the value run as code
    for (const [v, to] of [[`it's"$x`, `"it's\\"\\$x"`], ['); b; #', `'); b; #'`], ['a b', `'a b'`]] as const) for (const at of [`$${p}`, `$\\${p}`]) expect([at, v, ...forms(`a ${around(at)}`, v)]).toEqual([at, v, `a ${around(`'$'${v.includes(' ') ? `"${p}"` : p}`)}`, `a ${around(`'$'${to}`)}`])
  }
  // digits before a redirect, a name behind a `~`, and the end of a list
  for (const [before, v, after] of [['a ', '1234', '>x'], ['a ', '0', '<x'], ['a 1', '2', '>>x'], ['a ', '12', '3>x'], ['a ~', 'root', ''], ['a ~ro', 'ot', '/x'], ['a x=~+', '1', ''], ['a {1..', '5', '}'], ['a {1..\\\n', '5', '}'], ['a {', '1', '..5}']] as const) expect([before, ...forms(before + p + after, v)]).toEqual([before, before + p + after, `${before}'${v}'${after}`])
  for (const [before, v, after] of [['a ', '1234', ' >x'], ['a ', '12', '&>x'], ['a ', '12a', '>x'], ['a "~" ', 'root', '']] as const) expect([before, ...forms(before + p + after, v)]).toEqual([before, before + p + after, before + v + after])
  expect(filledIn(`a \${x:-~ro${p}}`, () => 'ot')).toBe(undefined)
  // what bash tells by the letters of a word, before it puts in what a variable holds: a name that gets a value, one of a function or a
  // loop, a keyword, a command with names and their values behind it, and an operator in `[[`
  for (const [before, v, after] of [...['export', 'declare', 'typeset', 'local', 'readonly', 'alias', 'eval', 'let'].flatMap(w => [['y="1 2"; ', w, ' a=$y'], ['', w, ' a=(1 2)']] as const), ['x=1 ', 'export', ' a=$y'], ['ex', 'port', ' a=$y'], ['', 'x=1', ' a'], ['b; ', 'x=1', ' a'], ['y=2 ', 'x=1', ' a'], ['y="a;b" ', 'x+=1', ' a'], ['', 'abc', '=1'], ['', 'abc', '+=1 a'], ['', 'abc', '[0]=1'], ['', 'abc', '[$a[1]]+=1'], ['ab', 'c', '=1'], ['ab', 'c=1', ''], ['export ', 'abc', '=$x'], ['a ', 'abc', '=~/x'], ['', 'dG9rZW4x==', ' a'],
    ['', 'abc', '() { b; }'], ['', 'abc', ' () { b; }'], ['', 'a/b', '() { b; }'], ['function ', 'abc', ' { b; }'], ['for ', 'abc', ' in 1; do b; done'], ['select ', 'abc', ' in 1; do b; done'], ['coproc ', 'abc', ' { b; }'], ['a ', 'x@', '(b)'], ['', 'x+', '(b)'], ['time ', '-p', ' a'], ['', 'time', ' a'], ['', 'then', ''], ['ti', 'me', ' a'], ['[[ 1 ', '-eq', ' 1 ]]'], ['[[ 1 -', 'eq', ' 1 ]]'], ['[[ ', '-f', ' ]]']] as const) expect([before, v, after, ...forms(before + p + after, v)]).toEqual([before, v, after, before + p + after, `${before}'${v}'${after}`])
  // where none of that can be, a plain value stands as it is, for a permission rule to know it
  for (const [before, v, after] of [['a ', 'abc', ''], ['a -u ', 'abc', ' b'], ['a --k=', 'x=1', ''], ['a k=', 'x=1', ''], ['k=', 'abc', ' b'], ['', 'abc', ' b'], ['', '/a/b', '/c x=1'], ['a ', '-eq', ' b'], ['a ', 'abc', '/x=1'], ['a ', 'timely', ''], ['', 'exporter', ' a=$y'], ['a ', 'abc', '$(b)'], ['[[ $x == ', 'abc', ' ]]'], ['[[ $x ]] && a ', '-f', '']] as const) expect([before, v, after, ...forms(before + p + after, v)]).toEqual([before, v, after, before + p + after, before + v + after])
  // one that two values make together
  expect(filledIn(`${p}${ph('Q', 2)}=1 a`, x => x === p ? 'a' : 'bc')).toBe("a'bc'=1 a")
  expect(filledIn(`${p}${ph('Q', 2)} a`, x => x === p ? 'ab' : 'c=1')).toBe("ab'c=1' a")
  // A bracket behind a `$$` in quotes or in another expansion: bash looks for its end, quotes and all, and takes all of that for text. So
  // what redact read as the end of the quotes is none.
  for (const at of ['"$${x:-"§"}"', '"$$(a "§")"', '"$${x:-§}"', '"$$[1+"§"]"', '"a$$$${x"§"}"', '"$$\\\n{x:-"§"}"', '${x:-$${y:-"§"}}', '"$${1..§"']) for (const v of ['x$(b)9', "it's a"]) expect([at, v, ...forms(`a ${at.replace('§', () => p)}`, v)]).toEqual([at, v, undefined, undefined])
  expect(asText(`a "$\${x:-"${esc('PW')}"}"`)).toBe(undefined)
  // elsewhere it is no more than a bracket
  for (const at of ['"$$§"', '"$$-{§}"', '"$$ (§)"', '$$§', '"$$$x§"', '$${x}§', '$$[1]§', '<<E\n$${x:-"§"}\nE']) expect([at, forms(`a ${at.replace('§', () => p)}`, 'W0rd').map(x => x !== undefined)]).toEqual([at, [true, true]])
  // behind the `=~` of `[[`, where a password is seldom a regex that finds itself
  for (const [at, v, isText] of [['§', 'Pa$$w0rd', true], ['§', 'p(1', true], ['^§$', 'a+b', true], ['(b|§)', 'e.g', true], ['"x y"§', 'a^b', true], ["'x y'§", 'a^b', true], ['x\\ y§', 'a^b', true], ['§', 'sk-a_b:1', false]] as const) {
    const of = (text: string) => `[[ $x =~ ${at.replace('§', () => text)} ]]`
    expect([at, v, ...forms(of(p), v)]).toEqual([at, v, of(isText ? `"${p}"` : p), of(isText ? `'${v}'` : v)])
  }
  expect(forms(`[[ $x =~ y && ${p} ]]`, 'a+b')).toEqual([`[[ $x =~ y && ${p} ]]`, '[[ $x =~ y && a+b ]]'])
  // also over the end of a line that a backslash joins with the next
  for (const gap of ['\\\n', ' \\\n  ', '\\\n\\\n ']) expect([gap, ...forms(`[[ $x =~ ${gap}${p} ]]`, 'Pa$$w(9')]).toEqual([gap, `[[ $x =~ ${gap}"${p}" ]]`, `[[ $x =~ ${gap}'Pa$$w(9' ]]`])
  for (const [after, isIn] of [['\\\n>x', false], ['\\\n\\\n>x', false], ['3\\\n>x', false], [' \\\n>x', true], ['\\\n b', true]] as const) { const cmd = `echo \`a \\$b\` ${p}${after}`; expect([after, typedIn(cmd, () => '4821')]).toEqual([after, isIn ? cmd.replace(p, '4821') : undefined]) }
  // in a pattern, and in what takes the place of what one finds: in quotes it is text
  for (const at of ['${x/§/_}', '"${x/§/_}"', '"${x/y/§}"', '"${x#a§}"', '"${x%§}"', '"${x/"y"§/_}"']) for (const [v, isText] of [['p&q', true], ['p[1]s?', true], ['%p', true], ['#p', true], ['a\\b', true], ['W0rd', false]] as const) expect([at, v, ...forms(`a ${at.replace('§', () => p)}`, v)]).toEqual([at, v, `a ${at.replace('§', () => isText ? `"${p}"` : p)}`, undefined])
  expect(forms(`a "\${x/"${p}"/_}"`, 'p&[q]')).toEqual([`a "\${x/"${p}"/_}"`, undefined])
  expect(forms(`a "\${x/"${p}"/_}"`, 'W0rd')).toEqual([`a "\${x/"${p}"/_}"`, 'a "${x/"W0rd"/_}"'])
  // where redact can't read the command, none of these is typed in, and a plain word only where it can be no more than that
  for (const [at, v, isPlain] of [[`$'\\x4§'`, '1', false], ['§>x', '12', true], ['§2>x', '1', true], ['~ro§', 'ot', false], ['[[ $x =~ § ]]', 'a+b', true], ['{1..\\\n§}', '5', false],
    ['; § b', 'x=1', true], ['; §=1', 'abc', false], ['; a§=1', 'bc', false], ['; § () { b; }', 'abc', false], ['; for § in 1; do b; done', 'abc', false], ['; § b', 'time', true], ['; [[ 1 § 1 ]]', '-eq', true]] as const) {
    const cmd = `echo \`a \\$b\` ${at.replace('§', () => p)}`
    expect([at, typedIn(cmd, () => v), typedIn(cmd, () => 'W0rd')]).toEqual([at, undefined, isPlain ? cmd.replace(p, 'W0rd') : undefined])
  }
  // nor are two that make a name that gets a value
  const two = (then: string) => typedIn(`echo \`a \\$b\`; ${p}${ph('Q', 2)}${then}`, x => x === p ? 'a' : 'bc')
  expect([two('=1'), two(' b')]).toEqual([undefined, 'echo `a \\$b`; abc b'])
})

// Bash works out what stands in arithmetic or an array's index once it has the value, so what is no plain word there could be read as more.
test('a value that is no plain word stays out of arithmetic and the index of an array', () => {
  const p = ph('PW'), CODE = 'x[$(touch PWNED)]', forms = (cmd: string, v: string) => [withVars(cmd, () => v, () => 'REDACT_1'), filledIn(cmd, () => v)]
  const plain = [`a $((${p}))`, `a "$((1 + ${p}))"`, `((x = ${p}))`, `for ((i=0; i<${p}; i++)); do b; done`, `a[${p}]=1`, `a[x+${p}]+=1`, `a[$(b ${p})]=1`, `a=([${p}]=1)`, `a "\${b[${p}]}"`, `a "\${b[$(c ${p})]}"`, `a "\${x:${p}}"`, `a "\${x:0:${p}}"`]
  for (const cmd of plain) {
    expect([cmd, ...forms(cmd, 'W0rd')]).toEqual([cmd, cmd, cmd.replace(p, 'W0rd')])
    for (const v of [CODE, 'x$(touch PWNED)9a', '1)) ; touch PWNED; ((1', "it's $x"]) expect([cmd, v, ...forms(cmd, v)]).toEqual([cmd, v, undefined, undefined])
  }
  // in quotes that a command within the index has, too
  for (const v of ["it's $x", '1)) ; b; ((1']) expect([v, ...forms(`a "\${b[$(c '${p}')]}"`, v)]).toEqual([v, undefined, undefined])
  // where redact can't tell what bash makes of it: quoted in an index, in the old `$[ ]`, or in commands that look like arithmetic
  for (const cmd of [`a["${p}"]=1`, `a['${p}']=1`, `a[$'${p}']=1`, `a[\\${p}]=1`, `a[$(b "${p}")]=1`, `a=(["${p}"]=1)`, `a[x\n]=${p}`, `a $[${p}]`, `a "$[1+${p}]"`, `a $[ $(b) ] "${p}"`, `a "$(( $(b "${p}") ))"`, `$((cat <<E\n${p}\nE\n) | cat)`, `((a ${p}) | cat)`]) expect([cmd, ...forms(cmd, 'W0rd')]).toEqual([cmd, undefined, undefined])
  // beside them any other is as before
  for (const cmd of [`h["Authorization"]="Bearer ${p}"`, `a[$i]="${p}"`, `a[\${#a[@]}]="${p}"`, `a[$((i+1))]="${p}"`, `a+=("${p}")`, `declare -A m=(["k y"]="${p}")`, `ls foo[0-9]* && b "${p}"`, `a $[1+2] "${p}"`, `a $[x[1]] "${p}"`, `( (a "${p}") | cat)`, `a $((1 << 2)) "${p}"`]) expect([cmd, ...forms(cmd, 'a]b; $x')]).toEqual([cmd, cmd, cmd.replace(`${p}"`, `"'a]b; $x'""`)])
})
// Bash runs a command in a value wherever it works a text out as a number or a name, quotes or none, and from a variable too: each of
// these ran it in bash 5.3, but for the few that are only much like one that does.
test('a value with a command in it goes into no command where bash works a text out as a number or a name', () => {
  const p = ph('PW'), q = ph('PIN', 2), forms = (cmd: string, v: string, w = v) => { const held = (x: string) => x === q ? w : v; return [withVars(cmd, held, x => x === q ? 'REDACT_2' : 'REDACT_1'), filledIn(cmd, held)] }
  const CODES = ['x$(touch PWNED)9a', 'x[$(touch PWNED)]', 'x`touch PWNED`', 'x${y@P}', 'x[${ touch PWNED; }]']
  const names = [`unset "a[${p}]"`, `x="${p}"; unset "a[$x]"`, `read -r "a[${p}]" <<< 1`, `while IFS= read -r l; do b "$l" "${p}"; done`, `printf -v "a[${p}]" x`, `printf -v "${p}" x`, `declare "a[${p}]=1"`, `declare -i n="${p}"`, `typeset -i n; n="${p}"`, `f() { local -r -i n; n="${p}"; }`, `test -v "a[${p}]"`, `test -v "${p}"`, `[ -v "${p}" ]`, `[[ -v ${p} ]]`, `[[ ! -v "${p}" ]]`, `wait -n -p "a[${p}]"`, `wait -np "${p}"`, `declare -n r="${p}"; b "$r"`, `n="${p}"; b "\${!n}"`, `let "n=${p}"`, `compgen -W "${p}"`]
  const numbers = [`x="${p}"; b $((x))`, `x="${p}"; ((x))`, `x="${p}"; for ((i=x; i<1; i++)); do b; done`, `x="${p}"; b $[x]`, `x="${p}"; b "\${a[x]}"`, `x="${p}"; a[$x]=1`, `x="${p}"; a=([$x]=1)`, `x="${p}"; a=([0]=1 ["$x"]+=1)`, `x="${p}"; a=([ $x ]=1)`, `x="${p}"; a=(\n  [$x]=1\n)`, `x="${p}"; a+=(b [$x]=1)`, `x="${p}"; b "\${s:x}"`, `x="${p}"; b "\${@:x}"`, `x="${p}"; b "\${a[@]:x}"`, `x="${p}"; a=(y); b "\${a[0]:x}"`, `x="${p}"; b "\${a[-1]: -x}"`, `x="${p}"; b "\${a[0]:0:x}"`, `x="${p}"; b "\${?:x}"`, `x="${p}"; b "\${#:x}"`, `x="${p}"; b $((1+x))`, `x="${p}"; b $[1+x]`, `[[ "${p}" -eq 1 ]]`, `[[ 1 -lt ${p} ]]`, `x="${p}"; [[ x -ge 1 ]]`, `x="${p}"; b "\${x@P}"`, `OPTIND="${p}"`, `RANDOM="${p}"`, `PS4="${p}"; set -x`, `BASH_ENV="${p}" b`, `x="${p}"; un\\\nset "$x"`]
  for (const cmd of [...names, ...numbers]) {
    for (const v of CODES) expect([cmd, v, ...forms(cmd, v)]).toEqual([cmd, v, undefined, undefined])
    // any other goes in, but where it stands in arithmetic or an index itself
    for (const v of ['W0rd', 'Pa$$w0rd`9x']) expect([cmd, v, ...forms(cmd, v).map(x => x !== undefined)]).toEqual([cmd, v, true, true])
  }
  // two that each have one of a pair of backticks, and one that stands there twice
  for (const [v, w] of [['x`touch', 'PWNED`'], ['x`y', 'x`y']] as const) expect([v, ...forms(`unset "a[${p}${q}]"`, v, w)]).toEqual([v, undefined, undefined])
  expect(forms(`unset "a[${p}${p}]"`, 'x`y')).toEqual([undefined, undefined])
  // where nothing is worked out it goes in as ever, also where a word only looks like one of these
  for (const cmd of [`a "${p}"`, `[[ "${p}" == a* ]]`, `[ "${p}" != x ]`, `printf '%s' "${p}"`, `curl -v -H "${p}"`, `b "${p}"; wait`, `echo outlet "${p}"`, `/usr/local/bin/b --read-only "${p}"`, `b ~/.local/x "${p}"`, `mount -o ro,local=1 "${p}"`, `git config --local a.b "${p}"`, `cat <<< "${p}"`, `case "${p}" in a) b;; esac`, `x="${p}"; b "\${x:-c}" "\${#x}"`,
    // numbers alone are worked out without a look at any text
    `b $((1 << 4)) "${p}"`, `if ((1 << 2 > 3)); then b "${p}"; fi`, `b $[1+2] "${p}"`, `b -u "x:${p}" | jq '.items[0].id'`, `x="${p}"; b "\${x:0:5}" "\${x: -4}"`, `a=(x "${p}"); b "\${a[@]}" "\${a[1]}" "\${#a[*]}"`, `a=(x "${p}"); b "\${a[-1]}" "\${a[@]:1}" "\${a[1]:0:5}" "\${a[1]: -4}" "\${a[2]:-x}" "\${?:-x}" "\${#:-0}"`, `a[0]="${p}"`, `a=([1]="${p}" [ 2 ]=x)`, `if [ -f x ]; then b "${p}"; fi`, `[ -f x ] && a[0]="${p}"`, `a=(x y); [ -f x ] && b "${p}"`, `[[ -n "${p}" ]] && b`, `b '\${!REDACT_1:?PW}' "${p}"`]) for (const v of CODES) expect([cmd, v, ...forms(cmd, v).map(x => x !== undefined)]).toEqual([cmd, v, true, true])
})
test('a placeholder shortened to a plain variable gets no value that would run where the command has a number or an index', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('API_KEY')]: 'x[$(touch PWNED)]', [ph('PIN', 2)]: 'W0rd-9x' } } })
  const { ran } = shell(on, ALLOW), say = async (command: string) => String((await $.tool.call({ tool: 'Bash', command } as any) as any).deny ?? 'ran')
  for (const command of ['a $((REDACT_1 + $REDACT_1))', 'a[$REDACT_1]=1', 'a=([${REDACT_1}]=1)', 'a "${x:$REDACT_1}"', 'a $[$REDACT_1]', '[[ $REDACT_1 -gt 1 ]]', 'let n=$REDACT_1', 'unset "a[$REDACT_1]"', 'x=$REDACT_1; a $((x))', 'a "${!REDACT_1}"', 'read -r "$REDACT_1" <<< y']) expect([command, await say(command)]).toEqual([command, expect.stringContaining("can't set $REDACT_1")])
  expect(ran).toEqual([])
  for (const command of ['a "$REDACT_1"', '[ -n "$REDACT_1" ] && a', 'a $((1 + $REDACT_2))', 'a[$REDACT_2]=1']) expect([command, await say(command)]).toEqual([command, 'ran'])
})

test('a placeholder shortened to a plain variable has it set, whatever the permission rules say; one whose value is gone is refused, a number never given left alone', async ($, on) => {
  // the second value was forgotten, or its number came with a fork's rows
  world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('API_KEY')]: GH } } })
  const { ran, env } = shell(on, ALLOW)
  await $.tool.call({ tool: 'Bash', command: 'a "$REDACT_1" "${REDACT_1}" "$REDACT_3" "$REDACT_1B"' } as any)
  await $.tool.call({ tool: 'Bash', command: 'a "${REDACT_1:?No token}"' } as any)
  expect(ran).toEqual([{ command: 'a "$REDACT_1" "${REDACT_1}" "$REDACT_3" "$REDACT_1B"', env: { REDACT_1: GH } }, { command: 'a "${REDACT_1:?No token}"', env: { REDACT_1: GH } }])
  const no: any = await $.tool.call({ tool: 'Bash', command: 'a "$REDACT_1" "$REDACT_2"' } as any)
  expect(no.deny).toContain('set $REDACT_2 for')
  expect(ran.length).toBe(2)
  expect(env.size).toBe(0)
})

test("a shortened placeholder is refused while a call of the session before holds its variable; written in full it gets its own value", async ($, on) => {
  const { session } = world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('API_KEY')]: GH, [ph('EMAIL', 2)]: MAIL } }, 'vault:s2': { at: 39 * DAY, n: 1, ph: { [ph('API_KEY')]: ANT } } })
  const env = new Map<string, string>(), ran: { command: string; env: object }[] = []
  let end = () => {}
  on('tool.check', (_$: any, e: any) => ({ decision: e.tool_use_id ? 'allow' : 'ask' }) as any)
  on('env.set', (_$: any, e: any) => { if (e.value === undefined) env.delete(e.name); else env.set(e.name, e.value); return { value: {} } as any })
  on('tool.call', async (_$: any, e: any) => { ran.push({ command: e.command, env: Object.fromEntries(env) }); if (e.command.startsWith('slow')) await new Promise<void>(r => { end = r }); return { result: {} } as any })
  const slow = $.tool.call({ tool: 'Bash', command: `slow "${ph('API_KEY')}" "${ph('EMAIL', 2)}"` } as any)
  for (let i = 0; !ran.length && i < 100; i++) await new Promise<void>(r => (globalThis as any).setTimeout(r, 5))
  expect(ran).toEqual([{ command: `slow "${ph('API_KEY')}" "${ph('EMAIL', 2)}"`, env: { REDACT_1: GH, REDACT_2: MAIL } }])
  session.id = 's2'
  // the second number is one this session does not hold at all
  for (const tool of ['Bash', 'Monitor']) for (const name of ['$REDACT_1', '${REDACT_1}', '$REDACT_2', '${#REDACT_1}', '${!REDACT_1}', '${REDACT_1:-x}', '${REDACT_1:?No token}']) {
    const no: any = await $.tool.call({ tool, command: `a "${name}"` } as any)
    expect([tool, name, no.deny]).toEqual([tool, name, expect.stringContaining('in full')])
  }
  await $.tool.call({ tool: 'Bash', command: `a "${ph('API_KEY')}"` } as any)
  expect(ran.slice(1)).toEqual([{ command: `a "${ph('API_KEY').replace('_1', '_S1')}"`, env: { REDACT_1: GH, REDACT_2: MAIL, REDACT_S1: ANT } }])
  // the variable is free again once that call ends
  end(); await slow
  await $.tool.call({ tool: 'Bash', command: 'a "$REDACT_1"' } as any)
  expect(ran.at(-1)).toEqual({ command: 'a "$REDACT_1"', env: { REDACT_1: ANT } })
  expect(env.size).toBe(0)
})

test('calls running at once share a variable until the last one ends', async ($, on) => {
  world(on, HOLDS_GH)
  const env = new Map<string, string>()
  const ends: (() => void)[] = [], started: string[] = []
  on('tool.check', (_$: any, e: any) => ({ decision: e.tool_use_id ? 'allow' : 'ask' }) as any)
  on('env.set', (_$: any, e: any) => { if (e.value === undefined) env.delete(e.name); else env.set(e.name, e.value); return { value: {} } as any })
  on('tool.call', async (_$: any, e: any) => { started.push(e.command); await new Promise<void>(r => ends.push(r)); return { result: {} } as any })
  const one = $.tool.call({ tool: 'Bash', command: `a "${ph('API_KEY')}"` } as any)
  const two = $.tool.call({ tool: 'Bash', command: `b "${ph('API_KEY')}"` } as any)
  for (let i = 0; started.length < 2 && i < 100; i++) await new Promise<void>(r => (globalThis as any).setTimeout(r, 5))
  ends[0]!(); await Promise.race([one, two])
  expect(env.get('REDACT_1')).toBe(GH)
  ends[1]!(); await Promise.all([one, two])
  expect(env.size).toBe(0)
})

test('a variable that cannot be set has the value filled in, and a command that names it short is refused; a tool that throws still unsets it', async ($, on) => {
  world(on, HOLDS_GH)
  const toasts = toasted(on)
  const ran: string[] = [], set: unknown[] = []
  let deny: string | undefined = 'held by the organization', isHook = false
  on('tool.check', (_$: any, e: any) => ({ decision: e.tool_use_id ? 'allow' : 'ask' }) as any)
  on('env.set', (_$: any, e: any) => { set.push(e.value); if (isHook) throw new Error('refused by a hook'); return { value: { deny } } as any })
  on('tool.call', async (_$: any, e: any) => { ran.push(e.command); if (e.command.startsWith('b')) throw new Error('boom'); return { result: {} } as any })
  await $.tool.call({ tool: 'Bash', command: `a "${ph('API_KEY')}"` } as any)
  expect(ran).toEqual([`a "${GH}"`])
  const no: any = await $.tool.call({ tool: 'Bash', command: 'rm -r "/srv/$REDACT_1"' } as any)
  expect(no.deny).toContain('$REDACT_1')
  expect(ran.length).toBe(1)
  isHook = true
  await $.tool.call({ tool: 'Bash', command: `c "${ph('API_KEY')}"` } as any)
  expect(ran.at(-1)).toBe(`c "${GH}"`)
  isHook = false
  deny = undefined
  await $.tool.call({ tool: 'Bash', command: `b "${ph('API_KEY')}"` } as any).catch(() => {})
  expect(ran.at(-1)).toBe(`b "${ph('API_KEY')}"`)
  expect(set.at(-1)).toBeUndefined()
  expect(toasts).toEqual([])
})

test('a variable that cannot be unset is named to the person, as later commands can read it', async ($, on) => {
  world(on, HOLDS_GH)
  const toasts = toasted(on)
  on('tool.check', (_$: any, e: any) => ({ decision: e.tool_use_id ? 'allow' : 'ask' }) as any)
  on('env.set', (_$: any, e: any) => ({ value: e.value === undefined ? { deny: 'no' } : {} }) as any)
  on('tool.call', async () => ({ result: {} }) as any)
  await $.tool.call({ tool: 'Bash', command: `a "${ph('API_KEY')}"` } as any)
  expect(toasts).toEqual([expect.stringContaining('could not unset REDACT_1')])
})

test('expands: whether bash expands every placeholder in a command by itself', () => {
  const p = ph('K')
  for (const s of [
    `a ${p}`, `a "x ${p}"`, `a 'b' "${p}"`, `a "it's ${p}"`, `a "$(b "${p}")"`, `a "$(b 'c')" "${p}"`, `a \\ "${p}"`, `a "\\"${p}\\""`,
    `cat <<EOF\nk=${p}\nEOF`, `cat <<EOF\nit's ${p}\nEOF\necho "${p}"`, `cat <<'EOF'\nno\nEOF\necho "${p}"`, `cat <<-EOF\n\tk=${p}\n\tEOF`,
    `cat <<A <<B\n${p}\nA\n${p}\nB`, `a <<< "${p}" 'x'`, `a # it's\nb "${p}"`, `(a 'b'; c "${p}")`, `a b # ${p}`,
    `a "\${x:-"y z"}" \${x//a/b} "\${x%\\"*}" "${p}"`, `a \${x:-\${HOME}} ${p}`, 'a `b` "' + p + '"', 'a `b "' + p + '"`', `cat <<EOF\n$(b "${p}")\nEOF`, 'cat <<EOF\n`b`' + p + '\nEOF',
    // a default, a case, a shift and joined lines, each beside or around it
    `export PW="\${PW:-${p}}"`, `PW=\${PW:-"${p}"}; a`, `a "\${x:-$(b "${p}")}" "\${y%"\${y##*[! ]}"}"`, `a "\${x//$'\\n'/ }" "${p}"`,
    `case x in x) a "${p}";; esac`, `case "$1" in\n  (a|b) c 'd)';;\n  *) a "${p}" ;;\nesac`, `a "$(case $x in y) b;; esac)" "${p}"`, `case "${p}" in ${p}) a; esac`, `a --case in "${p}"`,
    `a $((1 << 4)) "${p}"`, `((x <<= 2)); a "${p}"`, `for ((i=0; i<3; i++)); do a "${p}"; done`, `a $((${p} + 1))`,
    `cat <<A\nx\\\nA\n${p}\nA`, `cat <<A\nx \\\n  y ${p}\nA`, `a x\\\ny "${p}"`, `a "x\\\ny ${p}"`,
  ]) expect([s, expands(s)]).toEqual([s, true])
  for (const s of [
    `a '${p}'`, `a "${p}" '${p}'`, `a \\${p}`, `a "\\${p}"`, `a $'${p}'`, `ssh h 'k=${p} b'`,
    `cat <<'EOF'\n${p}\nEOF`, `cat <<"EOF"\n${p}\nEOF`, `cat <<\\EOF\n${p}\nEOF`, `cat <<A <<'B'\nx\nA\n${p}\nB`, `cat <<'EOF'\n${p}`,
    `a "$(b '${p}')"`, 'a `b \\` "' + p + '"', `a 'b "${p}"`, `a "US$${p}"`,
    `cat <<EOF\n$(b '${p}')\nEOF`, `a "\${x:-'${p}'}"`, `case x in x) a '${p}';; esac`, `a $((b "${p}"))`, `a "US$\\${p}"`, `a "$\\\n${p}"`,
    `x=(a <b "${p}")`, `[[ a =~ x|#${p} ]]`, `time -p case x in x) a "${p}";; esac`, `ca\\\nse x in x) a "${p}";; esac`,
  ]) expect([s, expands(s)]).toEqual([s, false])
})

test('every variable is set under its own number', LONG, async ($, on) => {
  const ns = Array.from({ length: VARS }, (_, i) => i + 1)
  world(on, { 'vault:s1': { at: 39 * DAY, n: VARS, ph: Object.fromEntries(ns.map(n => [ph('K', n), `v${n}x`])) } })
  const { ran, env } = shell(on)
  await $.tool.call({ tool: 'Bash', command: ns.map(n => ph('K', n)).join(' ') } as any)
  expect(ran[0]!.env).toEqual(Object.fromEntries(ns.map(n => [`REDACT_${n}`, `v${n}x`])))
  expect(env.size).toBe(0)
})

test('an escaped placeholder is quoted where bash would expand its literal text', () => {
  const e = esc('K'), t = ph('K')
  for (const [s, want] of [
    [`a "x ${e}"`, `a "x \\${t}"`], [`a ${e} b`, `a '${t}' b`], [`a "$(b "${e}")"`, `a "$(b "\\${t}")"`], [`a "US$${e}" US$${e}`, `a "US\\$\\${t}" US'$''${t}'`],
    [`cat <<EOF\nit's ${e}\nEOF`, `cat <<EOF\nit's \\${t}\nEOF`], ['a `b` "' + e + '"', 'a `b` "\\' + t + '"'], [`cat <<EOF\n$(a "${e}")\nEOF`, `cat <<EOF\n$(a "\\${t}")\nEOF`],
    ...[`a '${e}'`, `a "\\${e}"`, `a \\${e}`, `a "$(cat <<'EOF'\nit's a case: ${e} \`b\`\nEOF\n)"`, 'a `b`'].map(x => [x, x.replace(e, t)]),
    [`a # ${e}`, `a # ${e}`],
  ] as [string, string][]) expect([s, asText(s)]).toEqual([s, want])
  expect(asText(`case x in x) a "${e}";; esac`)).toBe(`case x in x) a "\\${t}";; esac`)
  for (const s of ['a `b "' + e + '"`', 'a `b \\` "' + e + '"', `a "\${x:-${e}}"`]) expect([s, asText(s)]).toEqual([s, undefined])
})

// restore reads a label of any length, so the check of the quoting must too: one it missed would go unquoted
test('a placeholder with a long label is read whole', () => {
  const label = 'K'.repeat(300), e = esc(label), p = ph(label)
  for (const [s, want] of [
    [`a "x ${e}"`, `a "x \\${e}"`], [`a ${e} b`, `a '${e}' b`], [`cat <<EOF\nk: ${e}\nEOF`, `cat <<EOF\nk: \\${e}\nEOF`],
  ] as [string, string][]) expect([s, asText(s)]).toEqual([s, want.replace(e, p)])
  expect(expands(`a "${p}"`)).toBe(true)
  for (const s of [`a \\${p}`, `a "\\${p}"`, `a '${p}'`]) expect([s, expands(s)]).toEqual([s, false])
})

// there bash expands inside single quotes, takes a # into a word, or reads on past an error, so no quotes of redact's hold
test('an escaped placeholder beside arithmetic, [[ ]], an array or an extended glob is refused; as text they change nothing, nor for a live one', () => {
  const e = esc('K'), p = ph('K')
  for (const s of [
    `[[ a =~ x|#${e} ]]`, `[[ a =~ (x|#${e}\n) ]]`, `a $((${e}))`, `a "$(( '${e}' ))"`, `((${e}))`, `(\\\n( ${e} ))`, `a $[ ${e} ]`, `x[${e}]=1`, `x['${e}']=1`, `x=( < )a <<'EOF'\n${e}\nEOF`, `a +(b|#${e}\n)`, `a !(#${e}\n)`,
  ]) expect([s, asText(s)]).toEqual([s, undefined])
  for (const [s, want] of [
    [`[ -f x ] && a "${e}"`, `[ -f x ] && a "\\${e}"`], [`a "x[0] [[y]] ((z)) $[1] ${e}"`, `a "x[0] [[y]] ((z)) $[1] \\${e}"`], [`(a; (b ${e}))`, `(a; (b '${e}'))`],
    ...[`a 'x[0] ((z)) ${e}'`, `cat <<'EOF'\nx[0] [[y]] ((z))\n${e}\nEOF`].map(s => [s, s]),
  ] as [string, string][]) expect([s, asText(s)]).toEqual([s, want.replace(e, p)])
  for (const s of [`if [[ -n a ]]; then b "${p}"; fi`, `a $((1+2)) "${p}"`, `x[0]=1; a "${p}"`, `x=(1 2); a "${p}"`, `a $((${p}))`]) expect([s, expands(s)]).toEqual([s, true])
})

// bash joins a line ending in a backslash with the next before it looks for words and delimiters
test('a continued line, an escaped blank or a # after a substitution is not read as a comment or a delimiter', () => {
  const e = esc('K'), p = ph('K')
  for (const [s, want] of [
    [`a \\\n  -b "${e}"`, `a \\\n  -b "\\${p}"`], [`a &&\\\n  b ${e}`, `a &&\\\n  b '${p}'`], [`a "x \\\n${e}"`, `a "x \\\n\\${p}"`],
    [`a x\\ #${e}`, `a x\\ #'${p}'`], [`a \\;#${e}`, `a \\;#'${p}'`], [`a \\\n#${e}`, `a \\\n#${e}`],
    [`cat <<A\nx\\\\\nA\nb ${e}`, `cat <<A\nx\\\\\nA\nb '${p}'`], [`cat <<'A'\nx\\\nA\nb ${e}`, `cat <<'A'\nx\\\nA\nb '${p}'`],
    [`cat <<A\nx\\\nA\n${e}\nA`, `cat <<A\nx\\\nA\n\\${p}\nA`], [`cat <<A\n${e}\nx\\\ny\nA`, `cat <<A\n\\${p}\nx\\\ny\nA`],
  ] as [string, string][]) expect([s, asText(s)]).toEqual([s, want])
  for (const s of [`a x\\\n#${e}`, `a <\\\n<A\n${e}\nA`, `a $\\\n'${e}'`, `a $(b)#${e}`]) expect([s, asText(s)]).toEqual([s, undefined])
  expect(expands(`a \\\n  -H "k: ${p}" \\\n  b`)).toBe(true)
  expect(expands(`a x\\\n#${p}`)).toBe(false)
})

test('a shell command with an escaped placeholder runs with it as text, or is refused where the quoting is unclear', async ($, on) => {
  world(on, HOLDS_GH)
  const { ran } = shell(on)
  for (const tool of ['Bash', 'Monitor']) await $.tool.call({ tool, command: `gh pr create --body "${esc('API_KEY')}"` } as any)
  expect(ran.map(r => r.command)).toEqual(Array(2).fill(`gh pr create --body "\\${ph('API_KEY')}"`))
  const no: any = await $.tool.call({ tool: 'Bash', command: `[[ -n x ]] && a "${esc('API_KEY')}"` } as any)
  expect(no.deny).toContain('single quotes')
  expect(ran.length).toBe(2)
})

test("a field a tool hands to a model or a search provider keeps its placeholders: WebFetch's prompt, WebSearch's query", async ($, on) => {
  world(on, HOLDS_GH)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  await $.tool.call({ tool: 'WebFetch', url: `https://h/?k=${ph('API_KEY')}`, prompt: `find ${ph('API_KEY')}` } as any)
  await $.tool.call({ tool: 'WebSearch', query: `leaked ${ph('API_KEY')}` } as any)
  expect(ran.map(e => [e.url, e.prompt ?? e.query])).toEqual([[`https://h/?k=${GH}`, `find ${ph('API_KEY')}`], [undefined, `leaked ${ph('API_KEY')}`]])
})

test("auto mode's classifier never gets a held value: such a call goes to the person; one without goes to the classifier", async ($, on) => {
  world(on, HOLDS_GH)
  let asked = 0
  on('tool.judge', async () => { asked++; return { decision: 'allow' } as any })
  const held: any = await $.tool.judge({ tool: 'Bash', input: { command: `gh auth login --with-token <<< ${GH}` }, tool_use_id: 't1' } as any)
  expect(held.decision).toBe('ask')
  expect(held.reason).toContain('double quotes')
  expect(asked).toBe(0)
  const plain: any = await $.tool.judge({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 't2' } as any)
  expect(plain.decision).toBe('allow')
  expect(asked).toBe(1)
})

test('where an "always allow" would save a masked value, the question is made one of redact, so that none is offered', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 4, ph: { [ph('HOST_SECRET')]: 'K3y9X2.Example.com', [ph('API_KEY', 2)]: GH, [ph('OTHER_HOST', 3)]: 'k3y9x3.example.com:8443', [ph('CUSTOMER', 4)]: 'northwind' } } })
  let verdict: any = { decision: 'ask', reason: 'Not granted yet.' }
  on('tool.check', () => verdict)
  const check = async (tool: string, input: object) => { const r: any = await $.tool.check({ tool, input, tool_use_id: 't1' } as any); return [r.decision, r.reason] }
  const own = ['ask', 'Not granted yet. redact: "always allow" is left out, as it would write a masked value into your settings.'], left = ['ask', 'Not granted yet.']
  for (const [tool, input] of [['WebFetch', { url: 'https://K3y9X2.Example.com/a' }], ['WebFetch', { url: 'https://k3y9x3.example.com:8443/' }], ['WebFetch', { url: 'https://northwind.example.net/' }], ['Bash', { command: `mytool --key ${GH}` }], ['Bash', { command: `grep '${GH.replace('_', '\\_')}' a.md` }], ['Monitor', { command: `mytool --key ${GH}` }], ['Skill', { skill: 'northwind-deploy' }]] as [string, object][]) expect([tool, input, await check(tool, input)]).toEqual([tool, input, own])
  // a value that the rule would not hold, and a command that takes it from a variable
  for (const [tool, input] of [['WebFetch', { url: `https://docs.example.com/?k=${GH}` }], ['WebFetch', { url: `https://me:${GH}@docs.example.com/` }], ['WebFetch', { url: 'https://northwindow.example.net/' }], ['Bash', { command: `mytool --key "${ph('API_KEY', 2)}"` }], ['Monitor', { ws: { url: 'wss://northwind.example.net' } }], ['Skill', { skill: 'ship', args: 'northwind' }], ['Read', { file_path: '/x/northwind/a' }]] as [string, object][]) expect([tool, input, await check(tool, input)]).toEqual([tool, input, left])
  // and one that Claude Code allows or refuses by itself
  for (verdict of [{ decision: 'allow', reason: 'a rule' }, { decision: 'deny', reason: 'a rule' }]) expect(await check('WebFetch', { url: 'https://northwind.example.net/' })).toEqual([verdict.decision, 'a rule'])
})

test('a permission rule is known to hold a masked value, a host in lower case and without its port too', () => {
  const h = fresh()
  mask(`K3y9X2.Example.com k3y9x3.example.com:8443 northwind ${GH}`, h, [pat('\\S+')])
  const holds = (rules: string[]) => rules.filter(r => inRule(h, r))
  const those = ['WebFetch(domain:k3y9x2.example.com)', 'SandboxNetworkAccess(domain:k3y9x3.example.com)', 'WebFetch(domain:northwind.example.net)', 'Skill(northwind-deploy)', `Bash(mytool --key ${GH})`, "Bash(grep 'K3y9X2\\.Example\\.com' a.log)", 'Bash(ls /h/.claude/projects/-h-K3y9X2-Example-com)']
  expect(holds(those)).toEqual(those)
  expect(holds(['WebFetch(domain:k3y9x2.example.community)', 'WebFetch(domain:northwindow.example.net)', 'WebFetch(domain:example.com)', 'Bash(npm test:*)', 'WebFetch'])).toEqual([])
})

test("a vault that can't be read sends every judged call to the person, never to the classifier", async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  let asked = 0
  on('tool.judge', async () => { asked++; return { decision: 'allow' } as any })
  const r: any = await $.tool.judge({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 't1' } as any)
  expect(r.decision).toBe('ask')
  expect(r.reason).toBe('redact: checking this call for masked values failed (the vault could not be read).')
  expect(asked).toBe(0)
})

test("a vault that can't be read refuses only a call that carries a placeholder", async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: { stdout: 'a.txt' }, text: 'a.txt' } as any })
  const plain: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect([plain.deny, plain.isError, plain.result, plain.text]).toEqual([undefined, undefined, { stdout: 'a.txt' }, 'a.txt'])
  expect(ran.map(e => e.command)).toEqual(['ls'])
  // those that name an env file, a glob or a folder to look through too
  for (const input of [{ command: 'ls *.ts' }, { command: 'grep -rn TODO src' }, { command: 'mkdir -p src/{a,b}' }, { command: 'if [ -f a ]; then :; fi' }, { command: 'cat .env' }, { command: 'for d in apps/*; do cat $d/.env; done' }, { tool: 'Read', file_path: '/p/.env' }]) {
    const r: any = await $.tool.call({ tool: 'Bash', ...input } as any)
    expect([input, r.deny, r.result]).toEqual([input, undefined, { stdout: 'a.txt' }])
  }
  ran.length = 1
  const carried: any = await $.tool.call({ tool: 'Bash', command: `echo ${ph('API_KEY')}` } as any)
  expect(carried.deny).toContain('did not run')
  expect(ran.length).toBe(1)
})

test("nor does it change what Claude Code asks about a call, or keep it from asking", async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  on('tool.check', () => ({ decision: 'ask', reason: 'Not granted yet.' }) as any)
  for (const x of [{ tool: 'Bash', input: { command: 'ls' } }, { tool: 'WebFetch', input: { url: 'https://h/', prompt: 'p' } }]) {
    const r: any = await $.tool.check({ ...x, tool_use_id: 't1' } as any)
    expect([r.decision, r.reason]).toEqual(['ask', 'Not granted yet.'])
  }
})

test("a tool's own record holds placeholders, a new value's too; the tool got the real ones", async ($, on) => {
  world(on, HOLDS_GH, BOTH)
  const ran: any[] = []
  const answers: Record<string, unknown> = {
    Edit: { filePath: '/a', oldString: `k=${GH}`, newString: `k=${GH}\nm=${MAIL}`, originalFile: `k=${GH}\n`, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [` k=${GH}`, `+m=${MAIL}`] }], replaceAll: false },
    Write: { type: 'create', filePath: '/a', content: `k=${GH}`, structuredPatch: [], originalFile: null },
    Agent: { isAsync: true, status: 'async_launched', agentId: 'a1', description: 'd', prompt: `use ${GH}` },
  }
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: answers[e.tool], ref: 1, text: 'done' } as any })
  const edit: any = await $.tool.call({ tool: 'Edit', file_path: '/a', old_string: `k=${ph('API_KEY')}`, new_string: `k=${ph('API_KEY')}\nm=${MAIL}` } as any)
  expect(ran[0].old_string).toBe(`k=${GH}`)
  expect(edit.result).toEqual({ filePath: '/a', oldString: `k=${ph('API_KEY')}`, newString: `k=${ph('API_KEY')}\nm=${ph('EMAIL', 2)}`, originalFile: `k=${ph('API_KEY')}\n`, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [` k=${ph('API_KEY')}`, `+m=${ph('EMAIL', 2)}`] }], replaceAll: false })
  expect(((await $.tool.call({ tool: 'Write', file_path: '/a', content: `k=${ph('API_KEY')}` } as any)) as any).result.content).toBe(`k=${ph('API_KEY')}`)
  expect(((await $.tool.call({ tool: 'Agent', description: 'd', prompt: `use ${ph('API_KEY')}`, subagent_type: 'x' } as any)) as any).result.prompt).toBe(`use ${ph('API_KEY')}`)
  expect(ran[2].prompt).toBe(`use ${GH}`)
})

test('a part of a private key is masked line by line, as `tail`, a patch or a JSON string shows it, and restores to that part', () => {
  const body = ['MIIEv' + 'QIBADANBgkqhkiG9w0BAQEFAASCBKcw', 'ggSjAgEAAoIBAQ' + 'C7abcDEF123ghi/KL', 'q2' + 'Zx9QwLm7Kp+Vb5NTt5Uu6Vv7Ww8Xx9='], key = ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', ...body, '-----END ' + 'PRIV' + 'ATE KEY-----'].join('\n')
  const held = () => { const h = fresh(); mask(key, h, [pat('-----BEGIN [\\s\\S]*?-----END [A-Z ]+-----', 'PEM')]); return h }
  for (const [text, want] of [
    [`${body[1]}\n${body[2]}\n-----END`, `${ph('PEM', '1b')}\n${ph('PEM', '1c')}\n-----END`], [` ${body[2]}\n+new line`, ` ${ph('PEM', '1b')}\n+new line`],
    [JSON.stringify({ a: `${body[0]}\n${body[1]}` }).replaceAll('/', '\\/'), `{"a":"${ph('PEM', '1b')}\\n${ph('PEM', '1c')}"}`],
  ] as const) {
    const h = held()
    expect(mask(text, h, [])).toBe(want)
    expect(restore(want, h)).toBe(text)
  }
  // the whole key stays one placeholder
  expect(mask(`a\n${key}\nb`, held(), [])).toBe(`a\n${ph('PEM')}\nb`)
})

test("the answer to a question that holds a masked value is found under the question in the tool's record", async ($, on) => {
  world(on, HOLDS_GH)
  const record = (q: string) => ({ questions: [{ question: q, header: 'Key', options: [{ label: 'Yes', description: 'd' }, { label: 'No', description: 'd' }] }], answers: { [q]: 'Yes' }, annotations: { [q]: { notes: 'soon' } } })
  on('tool.call', async () => ({ result: record(`Rotate ${GH} now?`) }) as any)
  const r: any = await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: `Rotate ${ph('API_KEY')} now?` }] } as any)
  expect(r.result).toEqual(record(`Rotate ${ph('API_KEY')} now?`))
})

test("a value is masked where it is a key in a tool's record too, and the fields of Claude Code's own tools keep their names", async ($, on) => {
  const NAME = 'northwind', K = ph('API_KEY'), C = ph('CUSTOMER', 2), { store } = world(on, { 'vault:s1': { at: 0, n: 2, ph: { [K]: GH, [C]: NAME } } })
  const answers: Record<string, any> = {
    mcp__x__list: { scopes: { [GH]: 'repo' }, note: `t ${GH}`, customers: { [NAME]: { id: 1, [`${NAME}-eu`]: 2 }, other: 3 }, rows: [{ [NAME]: 1 }, { [NAME]: 2 }] },
    Made: { [GH]: 1, [NAME]: 2, stdout: '', [`${NAME}.example`]: 3 },
    // a picture stays as it is, and what stands beside it does not
    mcp__x__shot: { type: 'image', data: GH, title: GH }, mcp__x__file: { resource: { uri: `https://h/${GH}`, blob: GH } }, Bash: { stdout: GH, stderr: GH, isImage: true }, Made2: { type: 'pdf', file: { filePath: `/p/${NAME}/a.pdf`, base64: GH } },
    mcp__x__doc: { type: 'document', source: { type: 'text', data: GH } }, mcp__x__pdf: { type: 'document', source: { type: 'base64', data: GH } },
  }
  on('tool.call', async (_$: any, e: any) => ({ result: answers[e.tool] }) as any)
  const of = async (tool: string) => ((await $.tool.call({ tool, a: 'x' } as any)) as any).result
  expect(await of('mcp__x__list')).toEqual({ scopes: { [K]: 'repo' }, note: `t ${K}`, customers: { [C]: { id: 1, [`${C}-eu`]: 2 }, other: 3 }, rows: [{ [C]: 1 }, { [C]: 2 }] })
  expect(await of('Made')).toEqual({ [K]: 1, [NAME]: 2, stdout: '', [`${C}.example`]: 3 })
  expect(await of('mcp__x__shot')).toEqual({ type: 'image', data: GH, title: K })
  expect(await of('mcp__x__file')).toEqual({ resource: { uri: `https://h/${K}`, blob: GH } })
  expect(await of('Bash')).toEqual({ stdout: GH, stderr: K, isImage: true })
  expect(await of('Made2')).toEqual({ type: 'pdf', file: { filePath: `/p/${C}/a.pdf`, base64: GH } })
  expect(await of('mcp__x__doc')).toEqual({ type: 'document', source: { type: 'text', data: K } })
  expect(await of('mcp__x__pdf')).toEqual(answers.mcp__x__pdf)
  expect(Object.keys((store.get('vault:s1') as any).ph)).toEqual([K, C])
})

for (const [name, surfaces, isDrawn] of [['the terminal alone', ['terminal'], true], ['the terminal and the mobile app', ['terminal', 'mobile'], false], ['an app on the Agent SDK', [], false]] as [string, string[], boolean][]) test(`a question holds real values where ${name} shows it: ${isDrawn}`, async ($, on) => {
  world(on, HOLDS_GH)
  on('session.surfaces', () => ({ value: surfaces }) as any)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e.questions); return { result: {} } as any })
  const ask = (v: string) => [{ question: `Rotate ${v}?`, options: [{ label: v, description: 'x' }] }]
  await $.tool.call({ tool: 'AskUserQuestion', questions: ask(ph('API_KEY')) } as any)
  expect(ran).toEqual([ask(isDrawn ? GH : ph('API_KEY'))])
})

// A plan's file outlives its session. A is the session that wrote it; B has another value under the same number and label.
const [PLAN_A, PLAN_B] = ['3b1cf2a0-1111-4222-8333-444455556666', '9d8e7f60-1111-4222-8333-444455556666'], PLAN = '/h/.claude/plans/make-it-tidy-quill.md'
const stamped = (label: string, n: number | string = 1, of = PLAN_A) => ph(label, `${n}@${of.slice(0, 8)}`)
const planning = ($: any, on: any, given: Record<string, string> = {}, id = PLAN_A) => {
  const w = world(on, { [`vault:${PLAN_A}`]: { at: 39 * DAY, n: 1, ph: { [ph('API_KEY')]: GH } }, [`vault:${PLAN_B}`]: { at: 39 * DAY, n: 1, ph: { [ph('API_KEY')]: ACME } } }, given)
  w.session.id = id
  const rows = mock.session(on), ran: any[] = []
  let printed = ''
  on('tool.call', async (_: any, e: any) => { ran.push(e); if (e.tool === 'Write') w.files.set(e.file_path, e.content); if (e.tool === 'Edit') { const t = w.files.get(e.file_path)!; if (!t.includes(e.old_string)) return { isError: true, result: 'String to replace not found', text: 'String to replace not found' } as any; w.files.set(e.file_path, t.replace(e.old_string, () => e.new_string)) } return { result: { stdout: printed }, text: printed } as any })
  const row = async (text: string, door = 'prompt', tool = '') => { await $.session.append({ door, origin: tool ? { kind: 'tool', tool } : { kind: 'composer' }, uuid: 'u1', message: { type: 'user', role: 'user', content: tool ? [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] : [{ type: 'text', text }] } } as any); const c = (rows.appended() as any[]).at(-1).message.content[0]; return c.text ?? c.content[0].text }
  // a call, and what Claude reads of what it prints
  const call = async (input: any, text = '') => { printed = text; const r: any = await $.tool.call({ tool_use_id: 't1', ...input } as any); return r.deny ?? await row(text, 'tool-result', input.tool) }
  return { ...w, ran, row, call }
}

test("a plan's file keeps placeholders, each with its session; that session reads them as its own", async ($, on) => {
  const { files, call } = planning($, on)
  await call({ tool: 'Write', file_path: PLAN, content: `use ${ph('API_KEY')}, not ${ph('OTHER', 9)}` })
  expect(files.get(PLAN)).toBe(`use ${stamped('API_KEY')}, not ${ph('OTHER', 9)}`)
  // Claude sees that file, and the plan that Claude Code copies into its own call
  expect(await call({ tool: 'Read', file_path: PLAN }, `1\t${files.get(PLAN)}`)).toBe(`1\tuse ${ph('API_KEY')}, not ${esc('OTHER', 9)}`)
  await call({ tool: 'Edit', file_path: PLAN, old_string: `use ${ph('API_KEY')}`, new_string: `set ${ph('API_KEY')}` })
  expect(files.get(PLAN)).toBe(`set ${stamped('API_KEY')}, not ${ph('OTHER', 9)}`)
})

test('a placeholder with its session works as the value in any other call', async ($, on) => {
  const { files, ran, call } = planning($, on)
  await call({ tool: 'Write', file_path: '/p/.env', content: `K=${stamped('API_KEY')}` })
  expect(files.get('/p/.env')).toBe(`K=${GH}`)
  // one of a session this one did not read a plan of is none
  expect(await call({ tool: 'Write', file_path: '/p/.env', content: `K=${stamped('API_KEY', 1, PLAN_B)}` })).toContain("is no placeholder this session's redact vault holds")
  expect(ran).toHaveLength(1)
})

test('a line of a plan with a value the person typed can be edited', async ($, on) => {
  const { files, call } = planning($, on, { [PLAN]: `a: ${GH}\nb: ${stamped('API_KEY')}\nc: ${GH} and ${stamped('API_KEY')}\n` })
  for (const [name, to] of [['a', 'a1'], ['b', 'b2']]) await call({ tool: 'Edit', file_path: PLAN, old_string: `${name}: ${ph('API_KEY')}`, new_string: `${to}: ${ph('API_KEY')}` })
  await call({ tool: 'Edit', file_path: PLAN, old_string: `c: ${ph('API_KEY')} and ${ph('API_KEY')}`, new_string: 'c: none' })
  expect(files.get(PLAN)).toBe(`a1: ${stamped('API_KEY')}\nb2: ${stamped('API_KEY')}\nc: none\n`)
})

test('another session that carries a plan out writes the value the plan means, not its own of the same number', async ($, on) => {
  const text = `set K to ${stamped('API_KEY')}`, { files, store, row, call } = planning($, on, { [PLAN]: text }, PLAN_B), mine = ph('API_KEY', 2)
  // a copy of it says the same, whatever its name, and so does a row that quotes it
  for (const input of [{ tool: 'Read', file_path: PLAN }, { tool: 'Read', file_path: '/p/docs/PLAN.md' }, { tool: 'Bash', command: 'cat notes.md' }]) expect([input, await call(input, `1\t${text}`)]).toEqual([input, `1\tset K to ${mine}`])
  for (const door of ['hook-context', 'delivery', 'note', 'prompt']) expect([door, await row(text, door)]).toEqual([door, `set K to ${mine}`])
  await call({ tool: 'Write', file_path: '/p/.env', content: `K=${mine}\nOWN=${ph('API_KEY')}` })
  expect(files.get('/p/.env')).toBe(`K=${GH}\nOWN=${ACME}`)
  // an edit of that plan finds the other session's placeholder, and leaves this session's
  await call({ tool: 'Edit', file_path: PLAN, old_string: `set K to ${mine}`, new_string: `set J to ${mine}` })
  expect(files.get(PLAN)).toBe(`set J to ${stamped('API_KEY', 2, PLAN_B)}`)
  expect((store.get(`vault:${PLAN_B}`) as any).by[mine]).toBe('another session')
})

test('a new session that starts with a plan, as Claude Code does after "clear context", gets its values', async ($, on) => {
  const { row, call, files, entered } = planning($, on, {}, PLAN_B)
  expect(await entered($, `Implement the following plan:\n\nset K to ${stamped('API_KEY')}`)).toBe(`Implement the following plan:\n\nset K to ${ph('API_KEY', 2)}`)
  expect(await row(`the plan: ${stamped('API_KEY')}`)).toBe(`the plan: ${ph('API_KEY', 2)}`)
  await call({ tool: 'Bash', command: `echo ok` })
  await call({ tool: 'Write', file_path: '/p/k', content: stamped('API_KEY') })
  expect(files.get('/p/k')).toBe(GH)
})

test('a placeholder of a session whose vault is gone is refused in a call, not written as text, and the person is told', async ($, on) => {
  const toasts = toasted(on), { ran, row, call } = planning($, on), gone = ph('API_KEY', '1@00000000')
  expect(await row(`the plan: ${gone}`)).toBe(`the plan: ${gone}`)
  expect(await call({ tool: 'Write', file_path: '/p/.env', content: `K=${gone}` })).toContain(`${gone} is no placeholder this session's redact vault holds`)
  expect(ran).toEqual([])
  expect(toasts.at(-1)).toBe(`redact refused Write: ${gone} is no placeholder this session holds`)
  // the plan that Claude Code copies into its own call is Claude's text, and stops nothing
  await call({ tool: 'ExitPlanMode', plan: `use ${gone} and ${stamped('API_KEY')}`, planFilePath: PLAN })
  expect(ran.map(e => e.plan)).toEqual([`use ${gone} and ${stamped('API_KEY')}`])
})

// what Claude Code says as plan mode is on, off again and entered anew, with the plan's place beside the text
const says = ($: any, planFilePath: string, type = 'plan_mode') => $.prompt.attachment({ type, text: 'x', origin: { kind: 'engine' }, detail: { planFilePath } } as any)
for (const type of ['plan_mode', 'plan_mode_exit', 'plan_mode_reentry']) test(`the plan is the file that Claude Code names, wherever the settings put it, and no other of that folder: ${type}`, async ($, on) => {
  const at = '/p/My Docs/make-a-plan-tidy-quill.md'
  on('prompt.attachment', () => ({ text: 'x' }))
  const { files, call } = planning($, on)
  await says($, at, type)
  for (const file_path of [at, '/p/My Docs/setup.md', '/p/packages/api/My Docs/setup.md']) await call({ tool: 'Write', file_path, content: ph('API_KEY') })
  expect([files.get(at), files.get('/p/My Docs/setup.md'), files.get('/p/packages/api/My Docs/setup.md')]).toEqual([stamped('API_KEY'), GH, GH])
})

test('a plan whose name holds a value is written, read and edited by its placeholder, wherever the settings keep plans', async ($, on) => {
  const name = `rotate-${GH.toLowerCase().replace(/_/g, '-')}-tidy-quill`, at = `/p/My Docs/${name}.md`, file_path = `/p/My Docs/${ph('PLAN', 2)}.md`
  on('prompt.attachment', () => ({ text: `Your plan goes in ${at}` }))
  const { files, call } = planning($, on)
  expect((await says($, at)).text).toBe(`Your plan goes in ${file_path}`)
  await call({ tool: 'Write', file_path, content: `a: ${ph('API_KEY')}\nb: x` })
  expect(files.get(at)).toBe(`a: ${stamped('API_KEY')}\nb: x`)
  await call({ tool: 'Edit', file_path, old_string: `a: ${ph('API_KEY')}`, new_string: `c: ${ph('API_KEY')}` })
  expect(files.get(at)).toBe(`c: ${stamped('API_KEY')}\nb: x`)
})

test('a value that a shell command or the person puts in the plan stands there as its placeholder before the next request', async ($, on) => {
  on('prompt.attachment', () => ({ text: 'x' }))
  const toasts = toasted(on), { files, row, call } = planning($, on, { [PLAN]: `a: ${GH}\n` })
  await says($, PLAN)
  expect(files.get(PLAN)).toBe(`a: ${stamped('API_KEY')}\n`)
  expect(toasts).toEqual(['redact: put placeholders in the plan for the values in it, as Claude Code sends that file to Claude'])
  files.set(PLAN, `a: ${stamped('API_KEY')}\nb: ${GH}, not ${ph('OTHER', 9)} or ${esc('OTHER', 8)}\n`)
  await call({ tool: 'Bash', command: `sed -i s/x/y/ ${PLAN}` }, 'done')
  const kept = `a: ${stamped('API_KEY')}\nb: ${stamped('API_KEY')}, not ${ph('OTHER', 9)} or ${esc('OTHER', 8)}\n`
  expect(files.get(PLAN)).toBe(kept)
  // nothing more to do: the file is left alone
  await row('go on')
  expect([files.get(PLAN), toasts.length]).toEqual([kept, 2])
})

test('a value that the person puts in the plan as they approve it: the file holds its placeholder after that', async ($, on) => {
  on('prompt.attachment', () => ({ text: 'x' }))
  const toasts = toasted(on), { files, call } = planning($, on, { [PLAN]: 'a: b\n' })
  await says($, PLAN)
  files.set(PLAN, `a: ${GH}\nand more\n`)
  await call({ tool: 'ExitPlanMode', plan: 'a: b\n', planFilePath: PLAN }, 'User has approved your plan')
  expect(files.get(PLAN)).toBe(`a: ${stamped('API_KEY')}\nand more\n`)
  expect(toasts).toEqual(['redact: put placeholders in the plan for the values in it, as Claude Code sends that file to Claude'])
})

test('the session that a plan opens has the values in it that only the session before knew, and no other prompt does', async ($, on) => {
  const { row, session, store } = planning($, on), rows = [`Implement the following plan:\n\nset K to ${GH}`, `use ${GH}`]
  expect(await row(rows[1]!)).toBe(`use ${ph('API_KEY')}`)
  session.id = PLAN_B
  const first = async (kind: string, text: string) => { await $.session.append({ door: 'prompt', origin: { kind }, uuid: 'u2', message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } } as any) }
  await first('composer', rows[1]!)
  expect(Object.values((store.get(`vault:${PLAN_B}`) as any).ph)).toEqual([ACME])
  await first('auto-continuation', rows[0]!)
  expect((store.get(`vault:${PLAN_B}`) as any).ph).toEqual({ [ph('API_KEY')]: ACME, [ph('API_KEY', 2)]: GH })
  expect(await row(rows[1]!)).toBe(`use ${ph('API_KEY', 2)}`)
})

test("a session that a plan opens goes on with the plan's file, whose name can hold a value that only the session before knew", async ($, on) => {
  const at = `/h/.claude/plans/rotate-${GH.toLowerCase().replace(/_/g, '-')}-tidy-quill.md`, masked = `The plan is at /h/.claude/plans/${ph('PLAN', 2)}.md`
  on('prompt.attachment', () => ({ text: `The plan is at ${at}` }))
  const { session, store } = planning($, on)
  expect((await says($, at)).text).toBe(masked)
  session.id = PLAN_B
  await $.session.append({ door: 'prompt', origin: { kind: 'auto-continuation' }, uuid: 'u2', message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'Implement the following plan:\n\nrotate it' }] } } as any)
  expect((await says($, at)).text).toBe(masked)
  expect(Object.values((store.get(`vault:${PLAN_B}`) as any).ph)).not.toContain(GH)
})

test('a plan named from the home folder is one too', async ($, on) => {
  const { files, call } = planning($, on)
  await call({ tool: 'Write', file_path: '~/.claude/plans/x.md', content: ph('API_KEY') })
  expect(files.get('~/.claude/plans/x.md')).toBe(stamped('API_KEY'))
})

test('a line of a copied plan can be edited in the session that wrote the plan, and gets the value', async ($, on) => {
  const { files, call } = planning($, on, { '/p/PLAN.md': `a: ${stamped('API_KEY')}\r\nb: 1\r\n`, '/p/x.md': `a: ${GH}\n` })
  expect(await call({ tool: 'Read', file_path: '/p/PLAN.md' }, `1\ta: ${stamped('API_KEY')}`)).toBe(`1\ta: ${ph('API_KEY')}`)
  for (const file_path of ['/p/PLAN.md', '/p/x.md']) await call({ tool: 'Edit', file_path, old_string: `a: ${ph('API_KEY')}`, new_string: `c: ${ph('API_KEY')}` })
  expect([files.get('/p/PLAN.md'), files.get('/p/x.md')]).toEqual([`c: ${GH}\r\nb: 1\r\n`, `c: ${GH}\n`])
})

test('the terminal draws an answered question with its value in both places', async ($, on) => {
  world(on, HOLDS_GH)
  let drawn: any
  on('ui.render', { component: 'ToolResult' }, ($$: any, e: any) => { drawn = e.props.output; const { Text } = $$.ui.resolve(e); return h(Text, {}, 'x') as any })
  const record = (q: string) => ({ questions: [{ question: q }], answers: { [q]: 'Yes' } })
  await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'ToolResult', requestId: 'r1', props: { tool: 'AskUserQuestion', output: record(`Rotate ${ph('API_KEY')}?`) } } as any)
  expect(drawn).toEqual(record(`Rotate ${GH}?`))
})

test('a private key over the lines of a patch is masked in the record', async ($, on) => {
  const lines = ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', 'MIIEv' + 'QIBADANBgkqhkiG9w0BAQEFAASCBKcw', '-----END ' + 'PRIV' + 'ATE KEY-----']
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('PEM')]: lines.join('\n') } } })
  on('tool.call', async () => ({ result: { structuredPatch: [{ lines: [' a', ...lines.map(l => `+${l}`), ' b'] }] } }) as any)
  const r: any = await $.tool.call({ tool: 'Edit', file_path: '/a', old_string: 'a', new_string: ph('PEM') } as any)
  expect(r.result.structuredPatch[0].lines).toEqual([' a', `+${ph('PEM')}`, ' b'])
})

test('an errored answer, an image, a skill and a record with no value stay the very answer the tool gave', async ($, on) => {
  world(on, HOLDS_GH)
  const image = { type: 'image', source: { type: 'base64', data: GH } }
  const answers: Record<string, any> = { Edit: { isError: true, result: `Error: ${GH}`, text: `Error: ${GH}`, ref: 7 }, mcp__x__shot: { result: [image], ref: 8 }, Skill: { result: { commandName: GH }, ref: 9 }, Glob: { result: { filenames: ['a', 'b'] }, ref: 10 } }
  on('tool.call', async (_$: any, e: any) => answers[e.tool])
  for (const tool of Object.keys(answers)) expect([tool, ((await $.tool.call({ tool, a: 'x' } as any)) as any).result]).toEqual([tool, answers[tool].result])
})

// no hook gets the rows of a settings hook's agent
test("what an agent reads of a call that is refused before it runs is masked too, as the refusal quotes the values filled in", async ($, on) => {
  world(on, HOLDS_GH)
  const refusals: Record<string, any> = { Edit: { isError: true, result: 'x', text: `String to replace not found: ${GH}`, ref: 7 }, Bash: { deny: `Permission to use Bash with command curl ${GH} has been denied` } }
  // Claude Code answers in the place of tool.run
  on('tool.call', async (_$: any, e: any) => refusals[e.tool])
  on('tool.check', () => ({ decision: 'allow' }) as any)
  on('env.set', () => ({ value: {} }) as any)
  const said = async (input: any, agentId?: string) => { const r: any = await $.tool.call({ tool_use_id: 't1', ...input, ...agentId && { agentId } } as any); return r.deny ?? r.text }
  for (const input of [{ tool: 'Edit', file_path: '/a', old_string: ph('API_KEY'), new_string: 'x' }, { tool: 'Bash', command: `curl "${ph('API_KEY')}"` }]) {
    const raw = refusals[input.tool].deny ?? refusals[input.tool].text
    expect([await said(input, 'hook-agent-1'), await said(input)]).toEqual([raw.replace(GH, ph('API_KEY')), raw])
  }
})

test("what an agent's failing call says is masked in the call's own answer, and one with no value stays the very answer the tool gave", async ($, on) => {
  world(on, HOLDS_GH)
  const masked = `Exit code 1\nno login with ${ph('API_KEY')}`
  let text = masked.replace(ph('API_KEY'), GH)
  on('tool.call', async () => ({ isError: true, result: `Error: ${text}`, text, ref: 7 }) as any)
  const call = (agentId?: string): any => $.tool.call({ tool: 'Bash', command: 'npm test', tool_use_id: 't1', ...agentId && { agentId } } as any)
  expect(await call('hook-agent-1')).toEqual({ isError: true, result: `Error: ${masked}`, text: masked })
  expect((await call()).text).toBe(text)
  text = 'Exit code 1\nno such test'
  expect(await call('hook-agent-1')).toEqual({ isError: true, result: `Error: ${text}`, text, ref: 7 })
})

test('a placeholder the vault does not hold refuses the call and tells the person; its escape writes the literal', async ($, on) => {
  world(on, HOLDS_GH)
  const toasts = toasted(on)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  const r: any = await $.tool.call({ tool: 'Write', file_path: '/a', content: `k=${ph('API_KEY', 3)}` } as any)
  expect(r.deny).toContain(ph('API_KEY', 3))
  expect(r.deny).toContain(esc('API_KEY', 3))
  expect(toasts.some(t => t.includes(ph('API_KEY', 3)))).toBe(true)
  expect(ran.length).toBe(0)
  await $.tool.call({ tool: 'Write', file_path: '/a', content: `k=${esc('API_KEY', 3)}` } as any)
  expect(ran.map(e => e.content)).toEqual([`k=${ph('API_KEY', 3)}`])
})

test('the terminal draws the real values; a remote surface keeps the placeholders', async ($, on) => {
  world(on, HOLDS_GH)
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($$: any, e: any) => {
    drawn.push(`${e.surface}: ${e.props.text}`)
    const { Text } = $$.ui.resolve(e)
    return h(Text, {}, e.props.text) as any
  })
  for (const surface of ['terminal', 'mobile'] as const) {
    await $.ui.mount({ plugin: 'redact', surface, component: 'AssistantMessage', requestId: 'm1', props: { text: `uses ${ph('API_KEY')}`, isFirstOfReply: true } as any })
  }
  expect(drawn).toEqual([`terminal: uses ${GH}`, `mobile: uses ${ph('API_KEY')}`])
})

test('a vault not used for 30 days is dropped at the start of a session', async ($, on) => {
  const { store } = world(on, { 'vault:old': { at: 1, n: 0, ph: {} }, 'vault:s1': { at: 39 * DAY, n: 0, ph: {} }, other: [] })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect([...store.keys()]).toEqual(['vault:s1', 'other'])
})

// a store that holds `max` characters at most, counted without indents as the engine does, and says what the engine's own says
// when a save would pass that
const sizeOf = (store: Map<string, unknown>) => JSON.stringify(Object.fromEntries(store)).length
const limited = (store: Map<string, unknown>, max: number) => (e: { key: string; value: unknown }) => {
  const size = sizeOf(new Map([...store, [e.key, e.value]]))
  if (size > max) return { deny: `$.store.set: the store would be ${size} characters, over the ${max} limit` } as any
  store.set(e.key, JSON.parse(JSON.stringify(e.value)))
  return { value: undefined } as any
}
const vaultOf = (at: number, count: number, tag = 'v') => ({ at, n: count, ph: Object.fromEntries(Array.from({ length: count }, (_, i) => [ph('OLD', i + 1), `${tag}${i}-${'x'.repeat(20)}`])) })

test('a full store drops the vaults unused longest, only as many as it needs, and says so; the prompt goes out masked', async ($, on) => {
  const old = Object.fromEntries([5, 20, 11, 3].map(day => [`vault:d${day}`, vaultOf(day * DAY + 11 * DAY, 100)]))
  const { store, entered, ops } = world(on, { ...old, other: 'kept' }, BOTH)
  ops.set = limited(store, sizeOf(store) + 10)
  const toasts = toasted(on)
  expect(await entered($, `use ${GH}`)).toBe(`use ${ph('API_KEY')}`)
  expect([...store.keys()].sort()).toEqual(['other', 'vault:d11', 'vault:d20', 'vault:d5', 'vault:s1'])
  expect(toasts.at(-1)).toBe('redact: its store was full (4 MiB), so it dropped the values of the session unused longest. Resumed, that one refuses its placeholders.')
  // the room it made lasts: the next value drops nothing more
  await entered($, `mail ${MAIL}`)
  expect(store.size).toBe(5)
  expect(toasts).toHaveLength(1)
})

test("a store full with this session's own values drops no other vault, and says what to do", async ($, on) => {
  const { store, ops } = world(on, { 'vault:s1': vaultOf(39 * DAY, 400), 'vault:other': vaultOf(38 * DAY, 2) }, BOTH)
  ops.set = limited(store, JSON.stringify(store.get('vault:s1')).length)
  const r: any = await $.prompt.submit({ text: `use ${GH}`, origin: { kind: 'composer' } } as any)
  expect(r.drop).toBe(`redact could not mask this prompt (${OWN_FULL}), so it was not sent.`)
  expect([...store.keys()]).toEqual(['vault:s1', 'vault:other'])
})
const OWN_FULL = `its store is full. Press "forget all" in /redact, or start a new session`

test("a vault near the store's limit has the others make room, the limit being on the JSON without indents", async ($, on) => {
  const own = vaultOf(39 * DAY, 400), { store, entered, ops } = world(on, { 'vault:s1': own, 'vault:other': vaultOf(38 * DAY, 20) }, BOTH)
  const max = sizeOf(store) + 10
  ops.set = limited(store, max)
  // with its indents this vault alone would be over the limit
  expect(JSON.stringify(own, null, 2).length).toBeGreaterThan(max)
  expect(await entered($, `use ${GH}`)).toBe(`use ${ph('API_KEY', 401)}`)
  expect([...store.keys()]).toEqual(['vault:s1'])
})

test('a store that fills up during a turn says so in what is withheld, and to the person once; forget all makes room', LONG, async ($, on) => {
  const { store, ops, files } = world(on, { 'vault:s1': vaultOf(39 * DAY, 400) }, { ...BOTH, '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  const session = mock.session(on), toasts = toasted(on)
  const answered = async (text: string, uuid: string, tool = 'Bash') => {
    await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool }, uuid, message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: uuid, content: [{ type: 'text', text }] }] } } as any)
    return (session.appended() as any[]).at(-1).message.content[0].content[0].text
  }
  expect(await answered('plain words', 't1')).toBe('plain words')
  toasts.length = 0
  ops.set = limited(store, sizeOf(store))
  const said = `redact could not mask Bash's answer (${OWN_FULL}), so it was withheld`
  expect(await answered(`mail ${MAIL}`, 't2')).toBe(`${said}. Tell the user.`)
  // the rows of other tools fail for the same reason, which is told once
  for (const tool of ['Read', 'Grep', 'Bash']) expect(await answered('other words', 't3', tool)).toBe(`${said.replace('Bash', tool)}. Tell the user.`)
  expect(toasts).toEqual([said])
  // one value less is too little room: said, and it can be forgotten no second time
  const m = await mount($)
  await m.press({ key: `forget-${ph('OLD', 7)}` })
  expect(await m.find({ text: `forgot ${ph('OLD', 7)}. Claude can no longer use it. Not saved yet: ${OWN_FULL}` })).toBeDefined()
  await m.press({ key: 'forget-all' })
  expect(await m.find({ text: /^forgot 401\. Claude can no longer use them$/ })).toBeDefined()
  // what an env file holds goes in again, though the file did not change
  expect(await answered(`it says ${ACME}, mail ${MAIL}`, 't4')).toBe(`it says ${ph('A_KEY', 403)}, mail ${ph('EMAIL', 404)}`)
})

test('after forget all, an env file elsewhere that a call got to before is read again too', async ($, on) => {
  const { run, store } = await monorepo($, on)
  expect(await run({ tool: 'Bash', command: 'cut -d= -f2 apps/web/.env' }, GH)).toBe(WEB)
  await (await mount($)).press({ key: 'forget-all' })
  expect((store.get('vault:s1') as any).ph).toEqual({})
  expect(await run({ tool: 'Bash', command: 'cat server.log' }, `token ${GH} and ${ACME}`)).toBe(`token ${ph('WEB_SECRET', 4)} and ${ph('A_KEY', 3)}`)
  expect((store.get('vault:s1') as any).by[ph('WEB_SECRET', 4)]).toBe('apps/web/.env: WEB_SECRET')
})

test('a masking that fails says why, with no value in it that the vault holds or a rule matches', async ($, on) => {
  const { store, ops } = world(on, HOLDS_GH, BOTH)
  const logs: string[] = [], toasts = toasted(on)
  on('ui.log', (_$: any, e: any) => { logs.push(e.text); return { value: undefined } as any })
  ops.set = () => ({ deny: `disk error near ${GH} and ${MAIL}` })
  on('tool.call', async () => ({ result: {} }) as any)
  on('prompt.attachment', () => ({ text: `mail ${MAIL}` }))
  const session = mock.session(on)
  const r: any = await $.prompt.submit({ text: `mail ${MAIL}`, origin: { kind: 'composer' } } as any)
  expect(r.drop).toMatch(/^redact could not mask this prompt \(.*disk error near \$\{REDACT_1:\?API_KEY\} and \$\{REDACT_\d+:\?EMAIL\}\), so it was not sent\.$/)
  await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } } as any)
  await $.session.append({ door: 'prompt', origin: { kind: 'composer' }, uuid: 'u1', message: { type: 'user', role: 'user', content: [{ type: 'text', text: `mail ${MAIL}` }] } } as any)
  expect((session.appended() as any[])[0].message.content[0].text).toContain('withheld')
  for (let i = 0; logs.length < 3 && i < 50; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 5))
  expect(logs.filter(l => l.includes('disk error')).map(l => l.replace(/ \([^)]*disk error.*/, ''))).toEqual(['redact could not mask this prompt', 'redact could not mask an injected file', 'redact could not mask a row (prompt)'])
  for (const said of [...logs, ...toasts, r.drop]) { expect(said).not.toContain(GH); expect(said).not.toContain(MAIL) }
  expect((store.get('vault:s1') as any).n).toBe(1)
})

test('a row that fails is withheld at once, whatever the cause: nothing it waits for can let it through', async ($, on) => {
  const { ops } = world(on, HOLDS_GH, BOTH)
  const session = mock.session(on), toasts = toasted(on)
  ops.set = () => ({ deny: `disk error near ${GH}` })
  await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1', message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: `mail ${MAIL}` }] }] } } as any)
  const said = "redact could not mask Bash's answer (the debug log says why), so it was withheld"
  expect((session.appended() as any[])[0].message.content[0].content[0].text).toBe(`${said}. Tell the user.`)
  expect(toasts).toEqual([said])
})

test('with thousands of values in the vault the debug log has the cause, and the message says so', async ($, on) => {
  const { ops } = world(on, { 'vault:s1': { ...vaultOf(39 * DAY, 3500), ph: { ...vaultOf(39 * DAY, 3500).ph, [ph('API_KEY', 3501)]: GH } } }, BOTH)
  const logs: string[] = []
  on('ui.log', (_$: any, e: any) => { logs.push(e.text); return { value: undefined } as any })
  ops.set = () => ({ deny: `EACCES: permission denied near ${GH}` })
  const r: any = await $.prompt.submit({ text: `mail ${MAIL}`, origin: { kind: 'composer' } } as any)
  expect(r.drop).toBe('redact could not mask this prompt (the debug log says why), so it was not sent.')
  const denied = () => logs.filter(l => l.includes('EACCES'))
  for (let i = 0; !denied().length && i < 200; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 10))
  expect(denied()).toEqual([expect.stringContaining(`permission denied near ${ph('API_KEY', 3501)}`)])
})

test('a value too long for a message is hidden in the cause as a whole, no part of it left', async ($, on) => {
  const key = Array.from({ length: 60 }, (_, i) => `Line${i}` + 'q7Rt'.repeat(14)).join('\n')
  const { ops } = world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('PRIVATE_KEY')]: key } } }, BOTH)
  ops.set = () => ({ deny: `can't write ${key}` })
  const r: any = await $.prompt.submit({ text: `mail ${MAIL}`, origin: { kind: 'composer' } } as any)
  expect(r.drop).toContain(`can't write ${ph('PRIVATE_KEY')}`)
  expect(r.drop).not.toContain('q7Rt')
})

test("the desktop's Mask with redact says why it failed, without the text that was picked", async ($, on) => {
  const { store, ops } = world(on, { 'vault:s1': vaultOf(39 * DAY, 100) }, BOTH)
  const toasts = toasted(on), picked = 'q7Rt-picked-Xx9'
  const pick = async (id: string) => (await $.ui.mount({ plugin: 'redact', surface: 'desktop', component: 'ContextMenu', requestId: id, props: { selection: { text: picked } } } as any)).press({ key: 'redact-mask' })
  ops.set = () => ({ deny: `can't write ${picked}` })
  await pick('menu1')
  expect(toasts.at(-1)).toMatch(/^redact: not masked \(.*can't write \$\{REDACT_101:\?SECRET\}/)
  ops.set = limited(store, sizeOf(store))
  await pick('menu2')
  expect(toasts.at(-1)).toBe(`redact: not masked (${OWN_FULL})`)
})

test("a session's start refreshes its vault's time, so pruning goes by last use, not last change", async ($, on) => {
  const { store, clock } = world(on, { 'vault:s1': { at: 15 * DAY, n: 1, ph: { [ph('API_KEY')]: GH } } })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((store.get('vault:s1') as any).at).toBe(40 * DAY)
  await clock.advance(20 * DAY)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(store.has('vault:s1')).toBe(true)
})

test("a session starts though its vault's time can't be refreshed", async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => ({ value: HOLDS_GH['vault:s1'] }))
  on('store.set', () => { throw new Error('store down') })
  let started = false
  on('session.start', (_$: any, e: any) => { started = true; return { cwd: e.cwd } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(started).toBe(true)
})

test('a pattern from the options is masked too', { options: { patterns: ['acme_[a-z0-9]{8}'] } }, async ($, on) => {
  const { entered } = world(on)
  expect(await entered($, `id ${ACME} ok`)).toBe(`id ${ph('SECRET')} ok`)
})

test('a pattern that does not compile is skipped and named in the status line, the rest stay on', { options: { patterns: ['(', 'ACME: acme_[a-z0-9]{8}'] } }, async ($, on) => {
  const { entered } = world(on)
  expect(await entered($, `id ${ACME} ok`)).toBe(`id ${ph('ACME')} ok`)
  expect(await light($)).toBe('⚠ redact: skipped pattern #1 (/redact show)')
})

// the status lines the plugin pinned, in order: none, as the engine draws them as warnings
const statusLine = (on: any) => {
  const lines: (string | undefined)[] = []
  on('ui.status', (_$: any, e: any) => { lines.push(e.text); return { value: undefined } as any })
  return lines
}
const STATUS = { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 80 }
// the indicator under the prompt as drawn, with a statusLine command's output `text` above it
const light = async ($: any, props: object = {}) => {
  const m = await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'StatusLine', requestId: 'status', props: { ...STATUS, ...props } })
  const t = (await m.find({ type: 'Text', text: /redact/ }))?.text
  await m.unmount()
  return t
}

test('a new rules file holds the four examples, off: no rule masks, env files alone do, and the indicator is on', async ($, on) => {
  const { files, entered } = world(on)
  const statuses = statusLine(on)
  const toasts = toasted(on)
  on('ui.open', () => ({ value: { isPlaced: true } }) as any)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(EXAMPLES.map(r => [r.replacement, r.enabled])).toEqual([['API_KEY', false], ['EMAIL', false], ['IBAN', false], ['PHONE', false]])
  expect(JSON.parse(files.get(RULES)!)).toEqual({ rules: EXAMPLES })
  expect(await entered($, `GITHUB_TOKEN=${GH} ${MAIL}`)).toBe(`GITHUB_TOKEN=${GH} ${MAIL}`)
  expect(await light($)).toBe('● redact')
  expect(statuses.filter(Boolean)).toEqual([])
  await $.command.run({ command: 'redact', args: `test ${MAIL}` } as any)
  expect(toasts.at(-1)).toBe('redact: no rule matched: none is on')
  const m = await mount($)
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ text: /0 of 4 on/ })).toBeDefined()
  expect(await m.find({ text: /^1\. Example: API keys and tokens/ })).toBeDefined()
  expect(await m.find({ text: /^2\. Example: email addresses$/ })).toBeDefined()
  expect(await m.find({ text: / → \$\{REDACT_n:\?EMAIL\}/ })).toBeDefined()
  expect(await m.find({ text: /○ off/ })).toBeDefined()
})

test('the indicator under the prompt: a green dot while anything masks, a yellow warning when nothing does', async ($, on) => {
  const { entered, files } = world(on, {}, BOTH)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await entered($, `GITHUB_TOKEN=${GH} and ${MAIL}`)
  expect(await light($)).toBe('● redact')
  const m = await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'StatusLine', requestId: 'status', props: STATUS })
  expect((await m.find({ type: 'Text', text: /^●$/ }))?.props.color).toBe('green')
  await m.unmount()
  files.set(RULES, JSON.stringify({ rules: JSON.parse(files.get(RULES)!).rules.map((r: any) => ({ ...r, enabled: false })), envFiles: false }))
  await entered($, 'nothing here')
  expect(await light($)).toBe('⚠ redact off')
  const n = await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'StatusLine', requestId: 'status', props: STATUS })
  expect((await n.find({ type: 'Text', text: /^⚠ redact/ }))?.props.color).toBe('warning')
})

test("the indicator goes under a statusLine command's output, and gives way when it fills the rows", async ($, on) => {
  world(on, {}, BOTH)
  on('ui.render', { component: 'StatusLine' }, ($$: any, e: any) => { const { Text } = $$.ui.resolve(e); return h(Text, {}, e.props.text ?? '') as any })
  const m = await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'StatusLine', requestId: 'status', props: { ...STATUS, text: 'hud' } })
  expect((await m.findAll({ type: 'Text' })).map((t: any) => t.text).filter((t: string) => t === 'hud' || t === '● redact')).toEqual(['hud', '● redact'])
  await m.unmount()
  expect(await light($, { text: 'a\nb', maxRows: 2 })).toBeUndefined()
})

test('a masking failure that drops context, system prompt sections or a reminder is toasted', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const toasts = toasted(on)
  on('prompt.context', () => ({ blocks: [{ name: 'claudeMd', text: 'x' }] }) as any)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }, { id: 'env', text: 'x', scope: 'session' }] }) as any)
  on('prompt.attachment', () => ({ text: 'x' }))
  expect(((await $.prompt.context({ blocks: [] } as any)) as any).blocks).toEqual([])
  expect(((await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)) as any).sections.map((s: any) => s.id)).toEqual(['intro'])
  expect(((await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } } as any)) as any).text).toBe(null)
  expect(toasts).toHaveLength(3)
  expect(toasts[0]).toContain("the first request's context")
  expect(toasts[1]).toContain('only its shared sections')
  expect(toasts[2]).toContain('an injected file')
})

test('two missing placeholders are refused in the plural', async ($, on) => {
  world(on, HOLDS_GH)
  const r: any = await $.tool.call({ tool: 'Write', file_path: '/a', content: `${ph('API_KEY', 2)} ${ph('API_KEY', 3)}` } as any)
  expect(r.deny).toContain(`${ph('API_KEY', 2)}, ${ph('API_KEY', 3)} are no placeholders this session's`)
})

const PROPS = { title: 'redact', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 } } as any
const mount = ($: any, surface = 'terminal') => $.ui.mount({ plugin: 'redact', surface, component: 'Pane', requestId: 'redact', props: PROPS })
// /redact with these arguments: its reply is a toast, and the command prints nothing the model could read
const runner = ($: any, toasts: string[]) => async (args: string) => {
  const n = toasts.length
  expect(((await $.command.run({ command: 'redact', args } as any)) as any).text).toBeUndefined()
  return toasts.length > n ? toasts.at(-1)!.replace(/^redact: /, '') : undefined
}

test('/redact add keeps a rule, on, that masks from now on; /redact remove drops it', async ($, on) => {
  const { files, entered } = world(on)
  const opened: any[] = []
  on('ui.open', (_$: any, e: any) => { opened.push(e); return { value: { isPlaced: true } } as any })
  const run = runner($, toasted(on))
  expect(await run('add ACME: acme_[a-z0-9]{8}')).toContain('added as rule 5')
  expect(await run('add x_[0-9]+')).toBe('added as rule 6')
  expect(rulesOf(files).slice(4)).toEqual([
    { pattern: 'acme_[a-z0-9]{8}', replacement: 'ACME', enabled: true }, { pattern: 'x_[0-9]+', replacement: 'SECRET', enabled: true }])
  expect(await entered($, `id ${ACME} ok`)).toBe(`id ${ph('ACME')} ok`)
  expect(await run('add ACME: acme_[a-z0-9]{8}')).toBe('already there, as rule 5')
  expect(await run('add (')).toContain('not added')
  expect(await run('add X bogus: x')).toBe('not added: unknown option bogus')
  expect(await run('remove 7')).toContain('no such rule')
  expect(await run('remove 5')).toBe('removed rule 5')
  expect(await run('remove x_[0-9]+')).toBe('removed rule 5')
  expect(await run('remove x_[0-9]+')).toContain('no such rule')
  expect(rulesOf(files)).toEqual(EXAMPLES)
  expect(await run('show')).toBeUndefined()
  expect(opened).toMatchObject([{ id: 'redact', focus: true }])
  expect(await run('list')).toContain('usage')
})

test('a rule turns on and off, from the prompt by number or name, the pane or the file', async ($, on) => {
  const { files, entered } = world(on)
  const run = runner($, toasted(on))
  const other = 'bob' + '@example.com'
  expect(await entered($, `mail ${MAIL}`)).toBe(`mail ${MAIL}`)
  expect(await run('on 2')).toBe('rule 2 on')
  expect(rulesOf(files)[1]).toEqual({ ...EXAMPLES[1], enabled: true })
  expect(await entered($, `mail ${MAIL}`)).toBe(`mail ${ph('EMAIL')}`)
  expect(await run('on 2')).toBe('already on: rule 2')
  expect(await run('off nope')).toContain('no such rule')
  expect(await run('off Example: email addresses')).toBe('rule 2 off')
  expect(await entered($, `mail ${other}`)).toBe(`mail ${other}`)
  const m = await mount($)
  await m.press({ key: 'tab-rules' })
  await m.press({ key: 'turn-0' })
  expect(rulesOf(files)[0].enabled).toBe(true)
  expect(await entered($, `key ${GH}`)).toBe(`key ${ph('API_KEY', 2)}`)
  // turned on by hand
  files.set(RULES, file([{ ...EXAMPLES[1], enabled: true }]))
  expect(await entered($, `mail ${other}`)).toBe(`mail ${ph('EMAIL', 3)}`)
})

test('a rule added to the file by hand masks from now on, on with no enabled; /redact keeps the other keys', async ($, on) => {
  const { files, entered } = world(on)
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ACME}`)
  files.set(RULES, file([...EXAMPLES, { name: 'Acme keys', pattern: 'acme_[a-z0-9]{8}', replacement: 'ACME' }]))
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ph('ACME')}`)
  files.set(RULES, JSON.stringify({ note: 'mine', rules: [] }))
  await $.command.run({ command: 'redact', args: 'add x_[0-9]+' } as any)
  expect(JSON.parse(files.get(RULES)!)).toEqual({ note: 'mine', rules: [{ pattern: 'x_[0-9]+', replacement: 'SECRET', enabled: true }] })
})

test('a rules file that does not parse keeps the last rules read, says so, and is never written over', async ($, on) => {
  const { files, entered } = world(on, {}, BOTH)
  const statuses = statusLine(on)
  const run = runner($, toasted(on))
  expect(await entered($, `key ${GH}`)).toBe(`key ${ph('API_KEY')}`)
  files.set(RULES, '{ broken')
  expect(await entered($, `mail ${MAIL}`)).toBe(`mail ${ph('EMAIL', 2)}`)
  expect(await light($)).toBe('⚠ redact: rules file broken (/redact rules)')
  expect(await run('add x_[0-9]+')).toContain('not saved')
  expect(files.get(RULES)).toBe('{ broken')
  expect(await (await mount($)).find({ text: /⚠ 1 rule invalid/ })).toBeDefined()
})

test('a patterns file of the version before moves into the rules file once: its patterns on, an example on where its rule was', async ($, on) => {
  const old = '# redact: your own patterns\n#\n\noff private-key\noff bearer\noff email\n\n# mine\nID min=4 i: (?<pre>id=)(?<v>\\w+)\nZZ bogus: zz\n'
  const { files, entered } = world(on, {}, { [OLD]: old })
  const toasts = toasted(on)
  expect(await entered($, `id=Ab12 ${GH} ${MAIL}`)).toBe(`id=${ph('ID', 2)} ${ph('API_KEY')} ${MAIL}`)
  expect(rulesOf(files)).toEqual([{ ...EXAMPLES[0], enabled: true }, ...EXAMPLES.slice(1),
    { name: 'mine', pattern: '(?<pre>id=)(?<v>\\w+)', replacement: 'ID', enabled: true, min: 4, ignoreCase: true }])
  expect(files.get(OLD)).toBe(old)
  expect(toasts).toEqual([expect.stringContaining('url-password, flag, assigned were on and mask nothing now. 1 line that did not read stayed behind.')])
  // every rule off, nothing of their own: the examples, off
  expect(migrate('off ' + ['private-key', 'vendor-token', 'bearer', 'url-password', 'flag', 'assigned', 'email'].join('\noff ')))
    .toEqual({ text: file(EXAMPLES), gone: [], lost: 0 })
})

test('a rule masks its v group under its replacement, with its options; one that does not read is skipped and marked', async ($, on) => {
  const { entered } = world(on, {}, { [RULES]: file([{ pattern: '(?<pre>id=)(?<v>\\w+)', replacement: 'ID', min: 4 }, { pattern: 'zz_[0-9]+', replacement: 'zz' }, { pattern: '(' }]) })
  expect(await entered($, 'id=Ab12 id=Ab1 id=abcd zz_12')).toBe(`id=${ph('ID')} id=Ab1 id=abcd zz_12`)
  const m = await mount($)
  expect(await m.find({ text: /⚠ 2 rules invalid/ })).toBeDefined()
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ text: /skipped: replacement is not capitals/ })).toBeDefined()
})

test('the pane lists every rule by its replacement, and adds and removes one', async ($, on) => {
  const { files } = world(on, {}, { [RULES]: file([{ pattern: 'first_[0-9]+', replacement: 'FIRST', enabled: true }]) })
  const m = await mount($)
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ text: /1\. first_/ })).toBeDefined()
  expect(await m.find({ text: / → \$\{REDACT_n:\?FIRST\}/ })).toBeDefined()
  await m.press({ key: 'new-rule' })
  await m.input({ key: 'add', text: 'acme_[a-z0-9]{8}', kind: 'submit' })
  expect(rulesOf(files)).toEqual([{ pattern: 'first_[0-9]+', replacement: 'FIRST', enabled: true }, { pattern: 'acme_[a-z0-9]{8}', replacement: 'SECRET', enabled: true }])
  expect(await m.find({ text: /added as rule 2/ })).toBeDefined()
  await m.press({ key: 'help' })
  expect(await m.find({ text: /Saved in ~\/\.claude\/redact-rules\.json/ })).toBeDefined()
  await m.press({ key: 'help' })
  await m.press({ key: 'remove-0' })
  expect(rulesOf(files)).toHaveLength(2) // the first press only arms it
  expect(await m.find({ text: /press ✗ again to remove rule 1/ })).toBeDefined()
  await m.press({ key: 'remove-0' })
  expect(rulesOf(files)).toEqual([{ pattern: 'acme_[a-z0-9]{8}', replacement: 'SECRET', enabled: true }])
})

test('the pane lists what this session masked, the whole value on the terminal only, and forgets one', async ($, on) => {
  const { store } = world(on, HOLDS_GH)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  const m = await mount($)
  expect((await m.find({ key: 'tab-session' }))?.props.label).toMatch(/^Session/)
  expect(await m.find({ text: new RegExp(`^ +${GH}$`) })).toBeDefined()
  expect(await m.find({ text: /^rule unknown$/ })).toBeDefined()
  await m.press({ key: `forget-${ph('API_KEY')}` })
  expect((store.get('vault:s1') as any)).toMatchObject({ n: 1, ph: {} })
  expect(await m.find({ text: /forgot .*no longer use/ })).toBeDefined()
  const r: any = await $.tool.call({ tool: 'Bash', command: `echo ${ph('API_KEY')}` })
  expect(r.deny).toContain(ph('API_KEY'))
  const remote = await mount($, 'mobile')
  expect(await remote.find({ text: /ghp_/ })).toBeUndefined()
})

test('the pane names the rule that masked each value; the model reads it masked back', async ($, on) => {
  const { store, entered } = world(on, {}, { [RULES]: file([...ON, { pattern: 'acme_[a-z0-9]{8}', replacement: 'SECRET' }]) })
  const session = mock.session(on)
  await entered($, `GITHUB_TOKEN=${GH} id ${ACME}`)
  expect((store.get('vault:s1') as any).by).toEqual({
    [ph('API_KEY')]: expect.stringMatching(/^rule: Example: API keys and tokens/), [ph('SECRET', 2)]: 'rule: acme_[a-z0-9]{8}' })
  const m = await mount($)
  expect(await m.find({ text: new RegExp(`^ +${ACME}$`) })).toBeDefined()
  expect(await m.find({ text: /^rule: acme_/ })).toBeDefined()
  // the pane read back off the screen, as `tmux capture-pane` would return it
  await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: `${ph('API_KEY')} ${GH}\n${ph('SECRET')} ${ACME}` }] } } as any)
  const [row] = session.appended() as any[]
  expect(JSON.stringify(row.message.content)).not.toMatch(/ghp_|acme_[a-z0-9]{8}/)
})

test('the pane toggles the terminal to draw placeholders, as the model reads them', async ($, on) => {
  world(on, HOLDS_GH)
  const drawn: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($$: any, e: any) => {
    drawn.push(e.props.text)
    const { Text } = $$.ui.resolve(e)
    return h(Text, {}, e.props.text) as any
  })
  let n = 0
  const draw = () => $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'AssistantMessage', requestId: `m${++n}`, props: { text: `uses ${ph('API_KEY')}`, isFirstOfReply: true } as any })
  const m = await mount($)
  await m.press({ key: 'raw' })
  await draw()
  expect(await light($)).toBe("● redact · Claude's view")
  await m.press({ key: 'raw' })
  await draw()
  // the toggle redraws what is mounted, so the first message is drawn again with its value
  expect([drawn[0], drawn.at(-1)]).toEqual([`uses ${ph('API_KEY')}`, `uses ${GH}`])
})

test('in Claude\'s view a held value a row carries unmasked, sent before it was masked, is marked', async ($, on) => {
  world(on, HOLDS_GH)
  const drawn: unknown[] = []
  for (const component of ['AssistantMessage', 'UserMessage', 'ToolUse', 'ToolResult'] as const) {
    on('ui.render', { component } as any, ($$: any, e: any) => {
      drawn.push(e.props.text ?? e.props.input ?? e.props.output)
      const { Text } = $$.ui.resolve(e)
      return h(Text, {}, 'row') as any
    })
  }
  const m = await mount($)
  const SLASHED = GH.replace('_', '\\_')
  const rows = async (surface: 'terminal' | 'mobile') => {
    drawn.length = 0
    const at = (component: any, props: object) => $.ui.mount({ plugin: 'redact', surface, component, requestId: `${component}-${surface}-${Math.random()}`, props: props as any })
    await at('AssistantMessage', { text: `old ${GH}, new ${ph('API_KEY')}`, isFirstOfReply: true })
    await at('UserMessage', { text: `old ${GH}, in markdown ${SLASHED}` })
    await at('ToolUse', { tool: 'Bash', input: { command: `echo ${GH}` } })
    await at('ToolResult', { output: { stdout: GH } })
    await at('ToolUse', { tool: 'mcp__x__put', input: { [GH]: 1, of: { [ph('API_KEY')]: ph('API_KEY') } } })
    return [...drawn]
  }
  const mark = `⚠${GH}`
  expect(await rows('terminal')).toEqual([`old ${GH}, new ${GH}`, `old ${GH}, in markdown ${SLASHED}`, { command: `echo ${GH}` }, { stdout: GH }, { [GH]: 1, of: { [GH]: GH } }])
  await m.press({ key: 'raw' })
  expect(await rows('terminal')).toEqual([`old ${mark}, new ${ph('API_KEY')}`, `old ${mark}, in markdown ⚠${SLASHED}`, { command: `echo ${mark}` }, { stdout: mark }, { [mark]: 1, of: { [ph('API_KEY')]: ph('API_KEY') } }])
  // every other surface draws the rows as the engine keeps them, unmarked
  expect(await rows('mobile')).toEqual([`old ${GH}, new ${ph('API_KEY')}`, `old ${GH}, in markdown ${SLASHED}`, { command: `echo ${GH}` }, { stdout: GH }, { [GH]: 1, of: { [ph('API_KEY')]: ph('API_KEY') } }])
})

test('a long pattern on a narrow pane keeps its remove button in the tree', async ($, on) => {
  world(on, {}, { [RULES]: file([{ pattern: 'x'.repeat(60), replacement: 'SECRET' }]) })
  const m = await $.ui.mount({ plugin: 'redact', surface: 'terminal', component: 'Pane', requestId: 'redact', props: { ...PROPS, bodyColumns: 30 } })
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ key: 'remove-0' })).toBeDefined()
})

test('/redact show clears the last note', async ($, on) => {
  world(on)
  on('ui.open', () => ({ value: { isPlaced: true } }) as any)
  const m = await mount($)
  await m.press({ key: 'tab-rules' })
  await m.press({ key: 'new-rule' })
  await m.input({ key: 'add', text: 'acme_[a-z0-9]{8}', kind: 'submit' })
  expect(await m.find({ text: /added as rule 5/ })).toBeDefined()
  await $.command.run({ command: 'redact', args: 'show' } as any)
  await m.unmount()
  expect(await (await mount($)).find({ text: /added as rule/ })).toBeUndefined()
})

test('a settings pattern that does not compile is marked; mobile, with no field, points to /redact add', { options: { patterns: ['('] } }, async ($, on) => {
  world(on)
  const m = await mount($, 'mobile')
  expect(await m.find({ text: /⚠ 1 rule invalid/ })).toBeDefined()
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ key: 'add' })).toBeUndefined()
  expect(await m.find({ key: 'new-rule' })).toBeUndefined()
  expect(await m.find({ text: /\/redact add/ })).toBeDefined()
})

// the guard is off by default while redact is developed; these turn it on
test('the model cannot change what decides the masking: the store file, its settings entries', { options: { guard: true } }, async ($, on) => {
  const cfg = { model: 'opus', enabledPlugins: { 'redact@dboeter': true }, pluginConfigs: { 'redact@dboeter': { options: { patterns: ['x'] } } } }
  const text = JSON.stringify(cfg, null, 2)
  world(on, {}, { '/h/.claude/settings.json': text, '/h/dotfiles/claude/settings.json': text })
  on('tool.call', async () => ({ result: {} } as any))
  const denied = async (input: any) => typeof ((await $.tool.call(input)) as any).deny === 'string'
  const store = '/h/.claude/plugins/store/redact_dboeter-1.json'
  const settings = '/h/.claude/settings.json'
  expect(await denied({ tool: 'Write', file_path: store, content: '{}' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: `sed -i d ${store}` })).toBe(true)
  expect(await denied({ tool: 'Bash', command: 'rm ~/.claude/plugins/store/*.json' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: 'rm -rf ~/.claude/plugins/store' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: 'cat ~/.claude/plugins/store/notepad_x-1.json' })).toBe(false)
  // the target of a ~/.claude/settings.json link, named as itself
  expect(await denied({ tool: 'Edit', file_path: '/h/dotfiles/claude/settings.json', old_string: 'true', new_string: 'false' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: `sed -i s/true/false/ /h/dotfiles/claude/settings.json # redact` })).toBe(true)
  // the edit names neither redact nor the option, only the lines it changes
  expect(await denied({ tool: 'Edit', file_path: settings, old_string: '"x"', new_string: '"y"' })).toBe(true)
  expect(await denied({ tool: 'Edit', file_path: settings, old_string: '"opus"', new_string: '"sonnet"' })).toBe(false)
  expect(await denied({ tool: 'Write', file_path: settings, content: JSON.stringify({ model: 'opus' }) })).toBe(true)
  expect(await denied({ tool: 'Write', file_path: settings, content: '{ broken' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: `jq 'del(.pluginConfigs["redact@dboeter"])' ${settings}` })).toBe(true)
  expect(await denied({ tool: 'Bash', command: 'grep -n settings.json plugins/redact/README.md' })).toBe(false)
})

test('without the guard option, a call on redact\'s own files runs', async ($, on) => {
  world(on, {}, { [RULES]: file([]) })
  on('tool.call', async () => ({ result: {} } as any))
  expect(((await $.tool.call({ tool: 'Read', file_path: RULES } as any)) as any).deny).toBeUndefined()
})

test('the model cannot read or change the rules file, however it names it; the folder stays listable', { options: { guard: true } }, async ($, on) => {
  world(on, {}, { [RULES]: file([]) }, { '/h/notes/p.json': RULES, '/h/claude-link': '/h/.claude' })
  on('tool.call', async () => ({ result: {} } as any))
  const denied = async (input: any) => typeof ((await $.tool.call(input)) as any).deny === 'string'
  expect(await denied({ tool: 'Read', file_path: RULES })).toBe(true)
  expect(await denied({ tool: 'Read', file_path: '/h/notes/p.json' })).toBe(true) // a link to it
  expect(await denied({ tool: 'Edit', file_path: '/H/.Claude/Redact-Rules.JSON', old_string: 'a', new_string: 'b' })).toBe(true)
  expect(await denied({ tool: 'Write', file_path: RULES, content: '' })).toBe(true)
  expect(await denied({ tool: 'Grep', pattern: 'acme', path: '/h/.claude' })).toBe(true)
  expect(await denied({ tool: 'Grep', pattern: 'acme', path: '/h/claude-link' })).toBe(true)
  expect(await denied({ tool: 'Grep', pattern: 'acme', path: '/h' })).toBe(true)
  expect(await denied({ tool: 'Grep', pattern: 'acme', path: '/h/.claude/projects' })).toBe(false)
  expect(await denied({ tool: 'Read', file_path: '/h/.claude/CLAUDE.md' })).toBe(false)
  expect(await denied({ tool: 'Write', file_path: '/h/repo/README.md', content: 'see ~/.claude/redact-rules.json' })).toBe(false)
  for (const command of ['cat ~/.claude/redact-rules.json', 'cat ~/.claude/*', 'cp ~/.claude/redact-* /tmp', 'grep -r acme ~/.claude', 'tar czf x.tgz ~/.claude/'])
    expect([command, await denied({ tool: 'Bash', command })]).toEqual([command, true])
  for (const command of ['ls ~/.claude', 'cat ~/.claude/CLAUDE.md', 'grep -r acme ~/.claude/projects', 'grep redact-rules README.md',
    'grep -rn claude .', 'rg claude src/', 'find ~/dotagents/claude -name x', 'cp ~/dotagents/claude/* /tmp'])
    expect([command, await denied({ tool: 'Bash', command })]).toEqual([command, false])
})

// Crafted shapes that took quadratic time before the repeats were bounded (seconds at these
// sizes, past the 10 s hook budget well before 1 MB). Sized so a regression fails here.
test('crafted output is masked in linear time', () => {
  const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length))
  for (const [s, what] of [
    [fill('to' + 'ken', 1e5), 'one long word, an address with no @'],
    [fill('-ey' + 'Jabc', 2e5), 'JWT-like starts'],
  ] as const) {
    const t = Date.now()
    m1(s)
    expect([what, Date.now() - t < 1000]).toEqual([what, true])
  }
})

test('looking for env files in a long output takes no time to speak of', LONG, async ($, on) => {
  const { run } = await monorepo($, on)
  for (const text of ['A1b2'.repeat(100_000), '.env/'.repeat(20_000), `cat .env ${'x=y: '.repeat(40_000)}`, 'see .env: a_b=1\n'.repeat(8000), "'.env".repeat(20_000)]) {
    const t = Date.now()
    await run({ tool: 'Bash', command: 'cat x' }, text)
    expect([text.slice(0, 10), Date.now() - t < 10_000]).toEqual([text.slice(0, 10), true])
  }
})

// texts of some 40,000 characters: a check that takes the square of their length takes seconds
const slow = (texts: string[], checks: Record<string, (s: string) => unknown>) => texts.flatMap(s => Object.entries(checks).flatMap(([name, check]) => { const t = Date.now(); check(s); return Date.now() - t < 2500 ? [] : [`${name}: ${s.slice(0, 12)}`] }))
test('nor does reading a crafted command', LONG, () => {
  const commands = ['git diff '.repeat(4500), 'git show x | '.repeat(3000), 'cd -- '.repeat(6500), 'cat $(cat '.repeat(4000), 'xargs cat '.repeat(4000), 'git a b c '.repeat(4000)]
  expect(slow(commands, { isPlain, looksThrough, removes, printedBy, pathsIn: s => pathsIn(s, new Map()) })).toEqual([])
})
test('nor does a crafted output that may hold a secret', () => {
  const outputs = ['a:'.repeat(20_000), 'x'.repeat(40_000), 'password: short\n'.repeat(2500), '[-'.repeat(20_000), '[-a-]{+b+}'.repeat(4000), '| '.repeat(20_000), `abcdef1234 (${'x '.repeat(20_000)}`]
  expect(slow(outputs, { printedValues: s => printedValues(s, { whole: '.env' }, () => []) })).toEqual([])
})

// The known values as one pattern: a vault of thousands, a large row holding none of them. With
// lookarounds around every value this took seconds; factored out, a fraction of one.
test('a large vault masks a large row in time', () => {
  const h = fresh()
  // values of every first letter, so no shared prefix lets the engine skip ahead
  mask(Array.from({ length: 8000 }, (_, i) => ((i * 7919 + 13) * 104729).toString(36) + 'z' + i).join(' '), h, [pat('\\w+')])
  expect(h.byValue.size).toBe(8000)
  const row = Array.from({ length: 15000 }, (_, i) => (i * 31337).toString(36)).join(' ')
  const t = Date.now()
  expect(mask(row, h, [])).toBe(row)
  expect(Date.now() - t).toBeLessThan(1500)
  // the same with values JSON may escape, and a row with a backslash in it, which looks for those spellings too
  const urls = fresh()
  mask(Array.from({ length: 2000 }, (_, i) => `https://u${i}:p${(i * 104729).toString(36)}w@h${i}/d?a=1&b=${i}`).join(' '), urls, [pat('\\S+')])
  const u = Date.now()
  expect(mask(`${row} \\ ${row}`, urls, [])).toBe(`${row} \\ ${row}`)
  expect(Date.now() - u).toBeLessThan(1500)
})

// What stands at the edge of a word can go on for a whole line, and each place in it was looked at from its start: 35 s for 20,000.
test('a long run of `_`, or of what else can stand at the edge of a word, takes no time where many values are known', LONG, () => {
  const h = fresh(), V = 'hunter2ab'
  mask([V, ...Array.from({ length: 300 }, (_, i) => [`Pw${i}!xyzqr`, `ab_${i}_cdefg`, `_Ab${i}x9yz_`, `!Pwx_${i}#yz`, `p%4${i % 10}wxyz${i}`][i % 5])].join(' '), h, [pat('\\S+')])
  const slowOnes = ['_', '\\_', '\\\\_', '*_', 'x_', '%5F', '\\', '\\n', '\\u0041', '%', '[1;1;', '\x1b[0m'].filter(piece => { const t = Date.now(); mask(piece.repeat(20_000 / piece.length), h, []); return Date.now() - t > 1500 })
  expect(slowOnes).toEqual([])
  // beside a run that long a value is no part of a word, whatever stands before it; beside a short one it is, but for italics
  const is = (text: string) => mask(text.replace('§', V), h, []) !== text.replace('§', V)
  for (const run of ['_', '\\_']) for (const n of [9, 30, 3000]) expect([run, n, is(`${run.repeat(n)}§`), is(`x${run.repeat(n)}§`), is(`§${run.repeat(n)}x`), is(`x${run.repeat(n)}§${run.repeat(n)}x`)]).toEqual([run, n, true, true, true, true])
  expect([is('__§__'), is('________§'), is('x__§'), is('x________§'), is('§__x')]).toEqual([true, true, false, false, false])
})

// Each value was looked for by itself at every place of a text, in all ways to write the symbol it starts with: 13 s for 100 KB of JSON with
// 3,000 phone numbers known. Past some hundred million steps the engine says that nothing more is found, so the end of a text went out as it was.
test('thousands of known values that start with a symbol take no time, and one at the end of a long text is still found', LONG, () => {
  const V = 'hunter2ab', nr = (i: number) => `316${10_000_000 + i * 7919}`, base36 = (i: number) => ((i * 7919 + 13) * 104_729).toString(36)
  const vaults: Record<string, (i: number) => string> = {
    'phone numbers': i => `+${nr(i)}`, 'known encoded only': i => `%2B${nr(i)}`, 'known both ways': i => `${i % 2 ? '%2B' : '+'}${nr(i)}`, 'escaped paths': i => `\\/home\\/${base36(i)}\\/key`,
    'any symbol': i => `${'!#$&*+-_=?/~^@.%'[i % 16]}${base36(i)}!x9`,
  }
  const texts = { json: '{\\"id\\": 12, \\"tags\\": [\\"a\\"]}, ', encoded: 'some%20text%2C%20with%20%22words%22%20and%2B1%20', 'JSON of a URL': '{\\"url\\":\\"https:\\/\\/example.com\\/page\\"},', percents: '%', shell: 'echo "\\$HOME/$USER 100%"\n' }
  const wrong = Object.entries(vaults).flatMap(([vault, value]) => {
    const h = fresh(), last = value(5)
    mask([V, ...Array.from({ length: 2000 }, (_, i) => value(i))].join('\n'), h, [pat('[^\\n]+')])
    return Object.entries(texts).flatMap(([text, piece]) => {
      const t = Date.now(), out = mask(`${piece.repeat(150_000 / piece.length)} ${V} ${last} `, h, []), ms = Date.now() - t
      return out.includes(V) || out.includes(last) || ms > 3000 ? [`${vault} in ${text}: ${ms} ms${out.includes(V) || out.includes(last) ? ', and sent as it was' : ''}`] : []
    })
  })
  expect(wrong).toEqual([])
})

test('a value written with two kinds of escapes keeps its number and its label', () => {
  const h = fresh()
  mask('!foo$bar1234 \\"foo$bar99x C:\\new%40x99y', h, [pat('\\S+', 'API_KEY')])
  expect(['%21foo\\$bar1234', '\\u0021foo%24bar1234', '\\%22foo$bar99x', 'C%3A%5Cnew%2540x99y'].map(t => mask(t, h, []))).toEqual(['${REDACT_1b:?API_KEY}', '${REDACT_1c:?API_KEY}', '${REDACT_2b:?API_KEY}', '${REDACT_3b:?API_KEY}'])
})

// The other spelling of each was a value to look for as well, though the value's own forms find it, and that made too many for one pattern.
test('hundreds of URLs that come by in a second spelling are not too many values', LONG, () => {
  const h = fresh(), url = (i: number) => `https://user${i}:pw${i}@db${i}.example.com/a/b?c=d&e=f&sslmode=require&g=h&i=j&k=l`, all = Array.from({ length: 900 }, (_, i) => url(i))
  mask(all.join('\n'), h, [pat('[^\\n]+')])
  mask(all.map(encodeURIComponent).join('\n'), h, [])
  expect(h.byValue.size).toBe(1800)
  expect(mask(`${url(7)} ${encodeURIComponent(url(8))} ${encodeURIComponent(encodeURIComponent(url(9)))}`, h, [])).toBe('${REDACT_8:?SECRET} ${REDACT_9b:?SECRET} ${REDACT_10c:?SECRET}')
})

// To find that out took seconds, again for each text.
test('a vault with too many values says so for each text, and at once', LONG, () => {
  const h = fresh(), url = (i: number) => `https://user${i}:pw${i}@db${i}.example.com/a/b?c=d&e=f&sslmode=require&g=h&i=j&k=l`
  const says = (text: string, rules: any[] = []) => { try { return mask(text, h, rules) } catch (e) { return (e as Error).message } }
  expect(says(Array.from({ length: 2500 }, (_, i) => url(i)).join('\n'), [pat('[^\\n]+')])).toContain('too many values')
  const t = Date.now()
  expect(Array.from({ length: 50 }, (_, i) => says(`a \\ text ${i}`)).filter(m => !m.includes('too many values'))).toEqual([])
  expect(Date.now() - t).toBeLessThan(1000)
})

// The longest value first, by its own length and not by that of the way it is written: `ann7%40example.co`, once seen, came before
// `ann7@example.com`, of which the last letter was left.
test('of a value that is the start of another nothing is left, however each was written before', LONG, () => {
  const V = 'foo7bar1234', seen = (known: string[], ...texts: string[]) => { const h = fresh(); mask(known.join('\n'), h, [pat('[^\\n]+')]); return texts.map(t => mask(t, h, []).replace(/\$\{REDACT_\d+[a-z]*:\?SECRET\}/g, '<>')) }
  expect(seen(['ann7@example.co', 'ann7@example.com'], 'ann7%40example.co', 'ann7%40example.com')).toEqual(['<>', '<>'])
  // nor of the way its last symbol is written
  expect(seen([`!${V}%`], `!${V}%25`, `%21${V}%2525 `)).toEqual(['<>', '<> '])
  const wrong: string[] = []
  for (const c of '!$+/') {
    const hex = c.charCodeAt(0).toString(16), ways = [c, `\\${c}`, `%${hex}`, `%25${hex.toUpperCase()}`, `\\u00${hex}`]
    // the short one and the long one, each known in one way, with others that start so
    for (const a of ways) for (const b of ways) for (const as of ways) for (const end of ['x', '/x']) {
      const known = [`${b}${V}${end}`, `${a}${V}`, `${c}a-much-longer-value-99`, '%zz-a-much-longer-value-99', `${c}b7`], text = `${as}${V}${end}`
      const [[, alone], [, out]] = [seen(known.slice(0, 1), '', text), seen(known, `${as}${V}`, text)] as [string[], string[]]
      if (alone!.endsWith('<>') && !out!.endsWith('<>')) wrong.push(`${known.slice(0, 2)} known: ${text} gives ${out}`)
    }
  }
  expect(wrong).toEqual([])
})

test('the pane opens on Session, a long value cut to its ends until revealed, and forgets all at once', async ($, on) => {
  const KEY = 'PRIV' + 'ATE KEY-----'
  const pem = `-----BEGIN RSA ${KEY}\nMIIEowIBAAKCAQEA\nabc+/=`
  const { store } = world(on, { 'vault:s1': { at: 39 * DAY, n: 2, ph: { [ph('API_KEY')]: GH, [ph('PRIVATE_KEY')]: pem } } })
  const m = await mount($)
  expect(await m.find({ key: 'cur-forget' })).toBeDefined()
  expect(await m.find({ type: 'Text', text: /^Rules$/ })).toBeUndefined()
  expect(await m.find({ text: /-----B…c\+\/= \(3 lines, \d+ chars\)/ })).toBeDefined()
  expect(await m.find({ text: /MIIEow/ })).toBeUndefined()
  await m.press({ key: `pick-${ph('PRIVATE_KEY')}` })
  await m.press({ key: 'cur-reveal' })
  expect(await m.find({ text: /MIIEow/ })).toBeDefined()
  await m.press({ key: 'cur-reveal' })
  expect(await m.find({ text: /MIIEow/ })).toBeUndefined()
  await m.press({ key: `pick-${ph('API_KEY')}` })
  expect(await m.find({ key: 'cur-reveal' })).toBeUndefined()
  await m.press({ key: 'forget-all' })
  expect(store.get('vault:s1')).toMatchObject({ n: 2, ph: {} })
  expect(await m.find({ text: /forgot 2/ })).toBeDefined()
})

test('tabs switch between Session and Rules, h shows help, and test previews masking on submit or /redact test without saving', async ($, on) => {
  const { store } = world(on, {}, { [RULES]: file([...ON, { pattern: 'acme_[a-z0-9]{8}', replacement: 'SECRET' }]) })
  on('ui.open', () => ({ value: { isPlaced: true } }) as any)
  const toasts = toasted(on)
  await $.command.run({ command: 'redact', args: `test id ${ACME} ok` } as any)
  expect(toasts.at(-1)).toContain(`→ id ${ph('SECRET')} ok`)
  const m = await mount($)
  expect(await m.find({ text: /^Test$/ })).toBeDefined()
  expect(await m.find({ text: /^Rules$/ })).toBeDefined()
  expect(await m.find({ text: `Claude gets: id ${ph('SECRET')} ok` })).toBeDefined()
  expect(await m.find({ text: /· by rule: acme_/ })).toBeDefined()
  await m.press({ key: 'clear-test' })
  expect(await m.find({ text: /^Claude gets/ })).toBeUndefined()
  await m.input({ key: 'test', text: `key ${GH}`, kind: 'submit' })
  expect(await m.find({ text: `Claude gets: key ${ph('API_KEY')}` })).toBeDefined()
  expect(store.get('vault:s1')).toBeUndefined()
  await m.press({ key: 'help' })
  expect(await m.find({ text: /^Writing a rule$/ })).toBeDefined()
  await m.press({ key: 'tab-session' })
  expect(await m.find({ text: /^Good to know$/ })).toBeDefined()
  await m.press({ key: 'help' })
  expect(await m.find({ text: /^Good to know$/ })).toBeUndefined()
  expect(await m.find({ text: /^Nothing masked yet\.$/ })).toBeDefined()
})

test('desktop keeps the placeholders: the pane shows lengths and has no draw toggle', async ($, on) => {
  world(on, HOLDS_GH)
  const m = await mount($, 'desktop')
  expect(await m.find({ text: /ghp_/ })).toBeUndefined()
  expect(await m.find({ text: /40 chars/ })).toBeDefined()
  expect(await m.find({ key: 'raw' })).toBeUndefined()
  expect(await (await mount($)).find({ key: 'raw' })).toBeDefined()
})

test('/redact show opens the pane once, though command.run and prompt.submit both see it', async ($, on) => {
  world(on)
  const opened: any[] = []
  on('ui.open', (_$: any, e: any) => { opened.push(e); return { value: { isPlaced: true } } as any })
  await $.command.run({ command: 'redact', args: 'show' } as any)
  await $.prompt.submit({ text: '/redact show', command: { name: 'redact', args: 'show' }, origin: { kind: 'composer' } } as any)
  expect(opened).toHaveLength(1)
  await $.prompt.submit({ text: '/redact', command: { name: 'redact', args: '' }, origin: { kind: 'composer' } } as any)
  expect(opened).toHaveLength(2)
})

test('a /redact line keeps its arguments out of the rows the model reads', async ($, on) => {
  world(on)
  const session = mock.session(on)
  const line = '<command-name>/redact</command-name>\n<command-message>redact</command-message>\n<command-args></command-args>'
  await $.session.append({ door: 'command', origin: { kind: 'composer' }, uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: line }] } } as any)
  const [row] = session.appended() as any[]
  expect(row.message.content[0].text).toBe(line)
})

test('a short value with a line break shows its size alone, none of its characters', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('SECRET')]: 'ab\ncd12' } } })
  const m = await mount($)
  expect(await m.find({ text: /\(2 lines, 7 chars\)/ })).toBeDefined()
  expect(await m.find({ text: /cd12/ })).toBeUndefined()
})

test('envValues reads KEY=value lines: export, quotes and comments', () => {
  expect(envValues([
    '# a comment', '', 'export A=one', 'B="two # kept"', "C='three'", 'D=four # gone', 'E=a#b', 'F=', 'G="open', 'on the next line"',
  ].join('\n'))).toEqual([
    { key: 'A', value: 'one' }, { key: 'B', value: 'two # kept' }, { key: 'C', value: 'three' },
    // to node's dotenv a comment starts at any #
    { key: 'D', value: 'four' }, { key: 'E', value: 'a#b' }, { key: 'E', value: 'a' },
  ])
  // more than one on a line
  expect(envValues(`export A="one"; export B='two' C=three four # five`)).toEqual([{ key: 'A', value: 'one' }, { key: 'B', value: 'two' }, { key: 'C', value: 'three four' }, { key: 'C', value: 'three' }])
})

test('each program reads a line of an env file in its own way, and redact knows what any of them takes from it', () => {
  const read = (l: string) => envValues(l).map(x => `${x.key}=${x.value}`)
  for (const [line, ...values] of [
    // text behind the closing quote: all of it to dotenv, what is in the quotes to node, and one word to a shell
    ['K="Sup3r"S3cret!', '"Sup3r"S3cret!', 'Sup3r', 'Sup3rS3cret!'], ["K='abc'def123", "'abc'def123", 'abc', 'abcdef123'], ['K="one" and more', '"one" and more', 'one'], ['export K="a b"\'c\'$\'\\x21\'\\ d', '"a b"\'c\'$\'\\x21\'\\ d', 'a b', 'a bc! d'],
    // what only a shell undoes, or takes into a word
    ['K=pa\\$\\$w0rd', 'pa$$w0rd'], ["K=it\\'s'n o'", "it\\'s'n o'", "it'sn o"], ['K=#hunter2', '#hunter2'], ['K="a"#b', 'a', 'a#b'], ["K='a\\'b'", "a'b"], ["K='a\\'\"b\"", '\'a\\\'"b"', 'a\\b'],
    // node's dotenv has a comment start at any #
    ['K=ab#cd # e', 'ab#cd', 'ab'], ['K="a"b#c', '"a"b#c', '"a"b', 'a', 'ab#c'], ['K="a"b"#c"', 'a"b"#c', 'a"b', 'a', 'ab#c'],
    // to it another key behind the quotes is text there as well
    ["K='a b #c' x=", 'a b #c', "'a b #c' x=", "'a b"], ["export K = 'a b #c'; x=", 'a b #c', "'a b #c'; x=", "'a b"], ["K='a b' x=", 'a b'], ["K='a b #c' # d", 'a b #c'], ['K: "a b" c=', 'a b', '"a b" c='],
    // a bracket ends one that a shell has made of what stands there
    ['K=ab\\\\>x', 'ab\\\\>x', 'ab\\'],
    // dotenv has any backslash before a quote keep it open, where another one closes it
    ['K="a \\\\" #\\\\"Sup3r"', 'a \\', 'a \\" #\\"Sup3r'], ["K='a\\\\' # it\\\\'s'", 'a\\\\', "a\\' # it\\'s"], ['K="a\\\\" # "b"', 'a\\'],
    // a default, and a quote that was forgotten or cut off
    ['K=${K:-hunter2}', 'hunter2'], ['export K="${K:=a b}"', 'a b'], ['K="hunter2', 'hunter2'], ["K='hunter2 # x", 'hunter2 # x', 'hunter2'],
    // one for where the variable has a value, one within another, and one in a longer value
    ['K=${X:+hunter2}', 'hunter2'], ['K=${X:-${Y:-hunter2}}', '${Y:-hunter2}', 'hunter2'], [`K="\${X:-'hunter2'}"`, "'hunter2'", 'hunter2'], ...['', '"', "'"].map(q => [`K=${q}mysql://root:\${X:-hunter2}@db/app${q}`, 'mysql://root:${X:-hunter2}@db/app', 'mysql://root:hunter2@db/app']), ['K="a${X:-hunt er}2"', 'a${X:-hunt er}2', 'ahunt er2'], ['K=${X:-hun}${Y:-ter2}', '${X:-hun}${Y:-ter2}', 'hunter2'],
    ['K=mysql://root:${X:-"hunter2"}@db/app', 'mysql://root:${X:-"hunter2"}@db/app', 'mysql://root:${X:-hunter2}@db/app', 'mysql://root:hunter2@db/app'], ['K=a${X:-${Y:-${Z:-hunter2}}}', 'a${X:-${Y:-${Z:-hunter2}}}', 'ahunter2'], ['K=a${X:+hunter2}', 'a${X:+hunter2}', 'ahunter2'], ["K=${X:- a b}'hunter2'", "${X:- a b}'hunter2'", " a b'hunter2'", '${X:- a b}hunter2', ' a bhunter2'], [`K=\${X:-'{"a":"hunter2"}'}`, `'{"a":"hunter2"}'`, '{"a":"hunter2"}'], ['K=${X:-hunter2}&B=1', '${X:-hunter2}&B=1', 'hunter2&B=1', 'hunter2'],
    // in a URL a `&` ends nothing, though a shell would say so
    ['K=https://h.example/?a=1&b=2', 'https://h.example/?a=1&b=2'], ['K=(a|b)', '(a|b)'],
  ] as [string, ...string[]][]) expect([line, new Set(read(line))]).toEqual([line, new Set(values.map(v => `K=${v}`))])
  // dotenv takes a key that starts with a digit
  for (const line of ['2FA_SECRET=hunter2', 'export 2FA_SECRET="hunter2"', '2FA_SECRET: hunter2', '2FA_SECRET = hunter2']) expect([line, read(line)]).toEqual([line, ['2FA_SECRET=hunter2']])
  // the next key of a line is found behind any of these
  for (const first of ['"$PWD/bin":$PATH', 'x\\ ', "' '\\ ", "'a'b", '"a b"c', '#x', 'a\\;b', '$(cat "x y")', '"$(cat "x y")"', "$'it\\'s'", '`cat x`'])
    for (const by of ['; export ', ' && export ', ';', ' ']) for (const v of ['hunter2', '"hunter2"', '"hunt"er2']) expect([first, by, v, read(`export A=${first}${by}K=${v}`).includes('K=hunter2')]).toEqual([first, by, v, true])
  // a `#` in the quotes of one starts no comment for that before it
  for (const [first, second, v] of [['1', "' #hunter2'", ' #hunter2'], ["1; B='x #y'", 'hunter2', 'hunter2'], ['x\\\\', "$'a #'hunter2", 'a #hunter2'], ['"y"', '"# "hunter2 # K=no', '# hunter2'], ["'z' ' #'", '" #hunter2"', ' #hunter2']]) for (const by of ['; ', ' && export ', ' ']) expect([first, by, read(`export A=${first}${by}K=${second}`).filter(x => x.startsWith('K='))]).toEqual([first, by, expect.arrayContaining([`K=${v}`])])
  // not one in a comment, and nothing of a value that goes on on the next line
  expect([read('A="$PWD/bin":$PATH # K=hunter2'), read("A=it's # K=hunter2"), read("export A=1; echo ' #' # K=hunter2"), read('K="a\nb"'), read('K="-----BEGIN ' + 'PRIV' + 'ATE KEY-----')].map(x => x.filter(y => y.startsWith('K=')))).toEqual([[], [], [], [], []])
})

test('each key on a line of an env file has its own value, as a shell reads the line, and the first the rest of it too, as dotenv does', () => {
  const pw = 'Hunter2' + '!xyz9', read = (l: string) => envValues(l).map(x => `${x.key}=${x.value}`)
  for (const l of [`export A=1; export DB_PASSWORD=${pw}`, `export A=1;export DB_PASSWORD="${pw}"`, `A=1 && export DB_PASSWORD=${pw}`, `A=1 || export DB_PASSWORD=${pw} # note`, `export A="1" && export DB_PASSWORD='${pw}'`, `export A='1' || DB_PASSWORD=${pw}; echo ok`, `export A=1; export DB_PASSWORD=${pw}; echo B`]) expect([l, read(l)]).toEqual([l, ['A=1', `DB_PASSWORD=${pw}`]])
  // no `export` behind the first: it can be one value to dotenv, as a connection string is
  expect(read(`A=1; DB_PASSWORD=${pw}`)).toEqual([`A=1; DB_PASSWORD=${pw}`, 'A=1', `DB_PASSWORD=${pw}`])
  expect(read(`export A=1 DB_PASSWORD=${pw}`)).toEqual([`A=1 DB_PASSWORD=${pw}`, 'A=1', `DB_PASSWORD=${pw}`])
  expect(read(`DSN=host=db user=app password=${pw} dbname=app`)).toEqual([`DSN=host=db user=app password=${pw} dbname=app`, 'DSN=host=db', 'user=app', `password=${pw}`, 'dbname=app'])
  // behind something else that a shell runs, but not in a comment
  for (const l of [`[ -f x ] && export DB_PASSWORD=${pw}`, `export A; echo hi; export DB_PASSWORD=${pw}`, `docker run -e DB_PASSWORD=${pw} app`]) expect([l, read(l).at(-1)!.split(' ')[0]]).toEqual([l, `DB_PASSWORD=${pw}`])
  expect([read(`# export DB_PASSWORD=${pw}`), read(`A="1" # DB_PASSWORD=${pw}`), read(`A=1 # DB_PASSWORD=${pw}`)]).toEqual([[], ['A=1'], ['A=1']])
  // a value with one of these in it stays one
  for (const v of ['https://h.example/?a=1&b=2', 'correct horse battery', '-Xmx1g --port=80', 'a;b']) expect(read(`A=${v}`)[0]).toBe(`A=${v}`)
})

test('a value that starts with $ or a backtick is one where it can be no reference', () => {
  const secret = (l: string) => envValues(l).some(x => isEnvSecret(x.key, x.value, x.isLiteral)), S = '$uperS3' + 'cret99', T = '`abc123' + 'def456`'
  // in single quotes always; else a name has no digit but at its end, or is in capitals
  for (const l of [`DB_PASSWORD='${S}'`, `DB_PASSWORD=${S}`, `DB_PASSWORD="${S}"`, "DB_PASSWORD='$ecretly'", "DB_PASSWORD='$OTHER_NAME'", "DB_PASSWORD='$(not run) 9'", `API_TOKEN='${T}'`, `API_TOKEN="'${T}'"`, "DB_PASSWORD='${OTHER_9}'"]) expect([l, secret(l)]).toEqual([l, true])
  // one that neither ends as a command nor has a word behind the first, and one behind a backslash
  for (const l of [`DB_PASSWORD=${T.slice(0, -1)}`, `DB_PASSWORD="${T.slice(0, -1)}"`, `DB_PASSWORD=$(${T.slice(1, -1)}`, 'DB_PASSWORD="\\$(not run) 9"', 'DB_PASSWORD=\\$OTHER_9NAME',
    // also where a name follows that is none of its own text
    'DB_PASSWORD="\\`not run ${OTHER:-9}"', "DB_PASSWORD=\\`not' run '${OTHER:-9}", "DB_PASSWORD='$(not run '${OTHER:-9}"]) expect([l, secret(l)]).toEqual([l, true])
  for (const l of ["DB_PASSWORD=\\`not' run '${OTHER:-9}", "DB_PASSWORD='`not run '${OTHER:-9}"]) expect([l, envValues(l).some(x => x.value === '`not run 9' && isEnvSecret(x.key, x.value, x.isLiteral))]).toEqual([l, true])
  // dotenv's third quote
  expect(envValues(`API_TOKEN=${T}`)).toEqual([{ key: 'API_TOKEN', value: T.slice(1, -1) }])
  for (const l of ['DB_PASSWORD=${OTHER_PASSWORD}', 'DB_PASSWORD="${otherPassword}"', 'DB_PASSWORD=$OTHER_PASSWORD_2', 'DB_PASSWORD=$other_password', 'DB_PASSWORD="$otherPassword2"', 'DB_PASSWORD=$(op read op://vault/db/password)', 'DB_PASSWORD=`op read op://vault/db/password`', 'DB_PASSWORD=`get-password`', 'DB_PASSWORD=$(op read \\', 'DB_PASSWORD="$(cat <<EOF', 'DB_PASSWORD=`op read \\', 'DB_PASSWORD=$(op read "a # b")', 'DB_PASSWORD=${OTHER_PASSWORD:-$(op read x)}',
    // with what is said where it has none, or a part of it taken; several of them, also as the user and the password in a URL
    'DB_PASSWORD=${OTHER:?not set}', 'DB_PASSWORD="${DB_PASSWORD:?is needed, see the docs}"', 'DB_PASSWORD=${OTHER?}', 'DB_PASSWORD=${OTHER##*/}', 'DB_PASSWORD=${OTHER:0:16}', 'DB_PASSWORD=${OTHER/abcd/efgh}', 'DB_PASSWORD=${FIRST}${SECOND}', 'DB_PASSWORD="${FIRST}-${SECOND}"', 'DB_PASSWORD=${FIRST:-}${SECOND}',
    'DATABASE_URL=postgres://${DB_USER}:${DB_PASSWORD}@db:5432/app', 'DATABASE_URL="postgres://${DB_USER:?no user}:${DB_PASSWORD:?no password}@${DB_HOST}/app"', 'DATABASE_URL=postgres://${DB_USER:-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:${DB_PORT:-5432}/${DB_NAME:-app}', 'DATABASE_URL=postgres://$DB_USER:$DB_PASSWORD@db/app', 'DATABASE_URL=postgresql://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}', 'DATABASE_URL=mongodb://${DB_USER}:${DB_PASSWORD}@${HOST_1}:${PORT_1},${HOST_2}:${PORT_2}/app', 'API_URL=https://${API_HOST}/v1', 'API_URL=https://api.${DOMAIN}:${PORT}/${API_PATH}/users', 'REDIS_URL=redis://$REDIS_HOST:$REDIS_PORT/0', 'REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379/0', 'API_URL=https://${API_KEY}@api.example.com/v1', 'AMQP_URL=amqp://app:${FIRST}${SECOND}@mq', 'DB_DSN="host=db user=app password=${DB_PASSWORD}"', 'AUTH_HEADER="Bearer ${TOKEN}"',
    // one within another, and a URL of names alone, however many parts it has; in any quotes, where the name has brackets
    'DB_PASSWORD=${A:?set ${B} first}', 'DB_PASSWORD="${A:?set ${B} or ${C:-x} first}"', 'API_URL=https://${H}/${A}/${B}/${C}/${D}', 'API_URL=https://${A}/${B}-${C}', 'API_URL=https://api.example.com/${A}/${B}/${C}/${D}', 'WEBHOOK_URL=https://${HOST}/${ID}', 'API_URL=http://localhost:3000/app_${STAGE}', 'GIT_URL=https://${GITHUB_TOKEN}@github.com/${ORG}/${REPO}.git', 'DATABASE_URL=postgres://$db_user:$db_password@db/app', "DATABASE_URL='postgres://${DB_USER}:${DB_PASSWORD}@db/app'", "API_URL='https://${HOST}/v1'", "DATABASE_URL=postgres://'app':$DB_PASSWORD@db/app", `IMAGE_DIGEST=sha256:${'3f2a91bc'.repeat(8)}`]) expect([l, secret(l)]).toEqual([l, false])
  // in a URL too one that quotes or a backslash keep as it is, and one in small letters that is no two words
  for (const l of ["'postgres://app:$ECRETPW@db/app'", '"postgres://app:\\$ECRETPW@db/app"', 'postgres://app:\\$ECRETPW@db/app', "$'postgres://app:$ECRETPW@db/app'", "'redis://:$ECRET99@redis:6379/0'", "'https://h.example.com/$ECRETTOKEN'", 'postgres://app:$ecretword@db/app']) expect([l, secret(`SERVICE_URL=${l}`)]).toEqual([l, true])
  // a value of its own beside one
  const pw = 'hunter' + '2x'
  for (const l of [`DB_PASSWORD=${pw}\${OTHER}`, `DB_PASSWORD=\${OTHER:?not set}${pw}`, `DB_PASSWORD=\${FIRST:-${pw}}\${SECOND}`, `DATABASE_URL=postgres://\${DB_USER}:${pw}@db/app`, `DATABASE_URL=postgres://\${DB_USER:-app}:${pw}@db/app`, `DATABASE_URL=postgres://\${DB_USER}:\${DB_PASSWORD:-${pw}}@db/app`, `DATABASE_URL=postgres://app:Pa$SS${pw}@db/app`, `DATABASE_URL=postgres://app:${pw}@\${DB_HOST}:\${DB_PORT}/app`, `API_URL=https://\${API_HOST}/hooks/T0${pw}9`, `REDIS_URL=redis://:${pw}\${OTHER}@redis`, `DB_DSN="host=\${DB_HOST} password=${pw}"`]) expect([l, secret(l)]).toEqual([l, true])
})

test('a crafted line of an env file takes no time to speak of', LONG, () => {
  for (const line of [`A="x"${' '.repeat(300_000)}y`, `A="${'x" '.repeat(100_000)}`, `A="${'\\"'.repeat(150_000)}`, `${'A="x\\" '.repeat(50_000)}`, `A=${' #'.repeat(150_000)}`, `A${' '.repeat(300_000)}`, `export${' '.repeat(300_000)}`,
    `A=${' #'.repeat(150_000)}\u2028`, `A=\`${'1'.repeat(300_000)}`, 'A=1;'.repeat(75_000), 'A=1 '.repeat(75_000), `A=1;${' '.repeat(300_000)}B`, `x${' '.repeat(300_000)}y`, `A=1${'&&'.repeat(150_000)}`, 'a '.repeat(150_000), 'export '.repeat(40_000),
    `${'A="$( '.repeat(40_000)}`, `A=${'$('.repeat(100_000)}`, `A="${'${'.repeat(100_000)}`, `${`A='a'b"c" `.repeat(30_000)}`, `${'A="a"b '.repeat(40_000)}`, `A=${"$'\\'".repeat(60_000)}`, `${'A=`'.repeat(60_000)}`, `A="${'\\'.repeat(200_000)}"b"`, `A="x"y${' #'.repeat(100_000)}`,
    // names alone, in a URL and within one another
    `A=https://h/${'${B}'.repeat(70_000)}x`, `A=https://${'${B}/'.repeat(60_000)}x`, `A=https://${'${B}:'.repeat(60_000)}x@h`, `A=${'${B:?'.repeat(50_000)}`, `A=${'${B:?'.repeat(30_000)}${'}'.repeat(30_000)}`, `A='https://h/${'$B.'.repeat(90_000)}x'`]) {
    const t = Date.now()
    for (const x of envValues(line)) isEnvSecret(x.key, x.value, x.isLiteral)
    expect([line.slice(0, 20), Date.now() - t < 1500]).toEqual([line.slice(0, 20), true])
  }
})

// fs.list over the world's files: the entries right under a folder
const listed = (on: any, files: Map<string, string>) =>
  on('fs.list', (_$: any, e: any) => ({ value: [...files.keys()].filter(p => p.startsWith(e.path + '/') && !p.slice(e.path.length + 1).includes('/'))
    .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false })) }))

test('a session starts with the secret-shaped values of the env files where it starts in the vault, masked with no rule on', async ($, on) => {
  const env = ['GITHUB_TOKEN=' + GH, 'PORT=3000', 'DEBUG=true', 'NODE_ENV=development', 'OTHER=${GITHUB_TOKEN}', 'DB_PASS' + `WORD="${ACME}"`].join('\n')
  const { store, files, entered } = world(on, {}, { '/p/.env': env, '/p/.env.example': `GITHUB_TOKEN=${ANT}`, '/p/sub/.env': `X=${ANT}` })
  listed(on, files)
  const toasts = toasted(on)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const vault = store.get('vault:s1') as any
  expect(vault.ph).toEqual({ [ph('GITHUB_TOKEN')]: GH, [ph('DB_PASS' + 'WORD', 2)]: ACME })
  expect(vault.by[ph('GITHUB_TOKEN')]).toBe('.env: GITHUB_TOKEN')
  expect(toasts).toEqual(['redact: masked 2 values from .env files (/redact)'])
  expect(await entered($, `use ${GH} on port 3000, debug true`)).toBe(`use ${ph('GITHUB_TOKEN')} on port 3000, debug true`)
  // a second start (a --resume) keeps the placeholders and says nothing
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect((store.get('vault:s1') as any).ph).toEqual(vault.ph)
  expect(toasts.length).toBe(1)
})

test('a key whose value each program reads in its own way counts as one', async ($, on) => {
  const { store, files } = world(on, {}, { '/p/.env': `A_TOKEN="${ACME}"x9 # it's\nB_TOKEN=${GH}#1; C=2\nPORT=3000` })
  listed(on, files)
  const toasts = toasted(on)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(toasts).toEqual(['redact: masked 2 values from .env files (/redact)'])
  expect(Object.values((store.get('vault:s1') as any).ph)).toEqual(expect.arrayContaining([ACME, `${ACME}x9`, `"${ACME}"x9`, GH, `${GH}#1`]))
})

// a tool result or hook row as the engine appends it, and the text kept of it
const rowOf = (session: any) => async ($: any, text: string, uuid = 'u1') => {
  await $.session.append({ door: 'hook-context', origin: { kind: 'hook', event: 'SessionStart' }, uuid, message: { type: 'attachment', role: 'user', content: [{ type: 'text', text }] } } as any)
  return (session.appended() as any[]).at(-1).message.content[0].text as string
}

test('a SessionStart hook row that arrives while the env files are still being read waits for them', async ($, on) => {
  const { files, ops } = world(on, {}, { '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  let release = () => {}
  const held = new Promise<void>(r => { release = r })
  let asked = 0
  ops.read = async (path: string) => { if (path === '/p/.env') { asked++; await held } }
  const row = rowOf(mock.session(on))
  const start = $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const kept = row($, `the hook says ${ACME}`)
  for (let i = 0; !asked && i < 100; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 5))
  release()
  expect(await kept).toBe(`the hook says ${ph('A_KEY')}`)
  await start
})

test('a hook row before session.start reads the env files itself', async ($, on) => {
  const { files } = world(on, {}, { '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  expect(await rowOf(mock.session(on))($, `the hook says ${ACME}`)).toBe(`the hook says ${ph('A_KEY')}`)
})

test('env files that cannot be read: the session starts, rows go on, and they are tried again at the next prompt, not at every row', async ($, on) => {
  const { files, entered } = world(on, {}, { '/p/.env': `A_KEY=${ACME}`, ...BOTH })
  let lists = 0, down = true
  on('fs.list', (_$: any, e: any) => { lists++; if (down) return { deny: 'EACCES' } as any; return { value: [...files.keys()].filter(p => p.startsWith(e.path + '/')).map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false })) } as any })
  on('session.cwd', () => ({ value: '/p' }))
  let started = false
  on('session.start', (_$: any, e: any) => { started = true; return { cwd: e.cwd } })
  const row = rowOf(mock.session(on))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(started).toBe(true)
  for (const uuid of ['u1', 'u2', 'u3']) expect(await row($, `mail ${MAIL}`, uuid)).toBe(`mail ${ph('EMAIL')}`)
  expect(lists).toBe(1)
  down = false
  expect(await entered($, `use ${ACME}`)).toBe(`use ${ph('A_KEY', 2)}`)
  expect(lists).toBe(2)
})

test('an env file that never answers holds the session up once, and the person is told', async ($, on) => {
  const { files, ops, clock, entered } = world(on, {}, { '/p/.env': `A_KEY=${ACME}`, ...BOTH })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  let asked = 0
  ops.read = async (path: string) => { if (path === '/p/.env') { asked++; await new Promise(() => {}) } }
  const toasts = toasted(on), row = rowOf(mock.session(on))
  const kept = row($, `mail ${MAIL}`)
  for (let i = 0; !asked && i < 100; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 5))
  await clock.advance(5_000)
  expect(await kept).toBe(`mail ${ph('EMAIL')}`)
  expect(toasts.at(-1)).toContain('env files take too long')
  expect(await row($, `mail ${MAIL}`, 'u2')).toBe(`mail ${ph('EMAIL')}`)
  // nor does a prompt or a row that names the file wait for it
  for (const goes of [entered($, 'what is in .env?'), row($, 'see .env', 'u3'), entered($, 'go on')]) expect(await Promise.race([goes.then(() => 'goes on'), new Promise(go => (globalThis as any).setTimeout(() => go('waits'), 1500))])).toBe('goes on')
  expect(asked).toBe(1)
})

test('a prompt that names an env file elsewhere which never answers goes on after as long', async ($, on) => {
  const { ops, clock, entered } = await monorepo($, on)
  let asked = 0
  ops.read = async (path: string) => { if (path === '/p/apps/web/.env') { asked++; await new Promise(() => {}) } }
  const session = $.session.append({ door: 'prompt', origin: { kind: 'composer' }, uuid: 'u1', message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'see apps/web/.env' }] } } as any)
  for (let i = 0; !asked && i < 100; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 5))
  await clock.advance(5_000)
  expect(await Promise.race([session.then(() => 'goes on'), new Promise(go => (globalThis as any).setTimeout(() => go('waits'), 1500))])).toBe('goes on')
  expect(await entered($, 'go')).toBe('go')
  const again = $.session.append({ door: 'prompt', origin: { kind: 'composer' }, uuid: 'u2', message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'and apps/web/.env?' }] } } as any)
  expect(await Promise.race([again.then(() => 'goes on'), new Promise(go => (globalThis as any).setTimeout(() => go('waits'), 1500))])).toBe('goes on')
})

// A monorepo: an env file in a subfolder, which redact has not read as the session starts. `lists` has the folders it lists.
const monorepo = async ($: any, on: any, more: Record<string, string> = {}, cwd = '/p') => {
  const w = world(on, {}, { [`${cwd}/.env`]: `A_KEY=${ACME}`, [`${cwd}/apps/web/.env`]: `WEB_SECRET=${GH}\nPORT=3000`, [`${cwd}/apps/web/.env.example`]: `WEB_SECRET=${ANT}`, [`${cwd}/apps/web/src/index.ts`]: '', [`${cwd}/node_modules/x/.env`]: 'Z=1', ...more })
  // a device, as everywhere
  w.kinds.set('/dev/null', 'other')
  const lists: string[] = []
  const ops: { list?: (path: string) => Promise<void>; read?: (path: string) => Promise<void> } = w.ops as any
  on('fs.list', async (_$: any, e: any) => {
    lists.push(e.path)
    await ops.list?.(e.path)
    const names = new Map<string, boolean>()
    for (const p of w.files.keys()) if (p.startsWith(e.path + '/')) { const [name, ...rest] = p.slice(e.path.length + 1).split('/'); names.set(name!, rest.length > 0) }
    if (!names.size) return { deny: `ENOENT ${e.path}` } as any
    return { value: [...names].map(([name, isDir]) => ({ name, kind: isDir ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false })) } as any
  })
  let here = cwd
  on('session.cwd', () => ({ value: here }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  let printed = ''
  let answer: object = {}
  on('tool.call', async (_$: any, e: any) => { const gone = /\brm (\S+)/.exec(e.command ?? '')?.[1]; if (gone) w.files.delete(`${cwd}/${gone}`); return { result: { stdout: printed, ...answer }, text: printed } as any })
  const session = mock.session(on)
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
  const read = async (row: any) => { await $.session.append({ uuid: 'u1', ...row } as any); return (session.appended() as any[]).at(-1).message.content.map((b: any) => b.text ?? b.content[0].text).join('') as string }
  // a call that prints `text`, and what Claude reads of it
  const run = async (call: object, text: string, more: object = {}) => {
    printed = text; answer = more
    await $.tool.call({ tool_use_id: 't1', ...call } as any)
    return read({ door: 'tool-result', origin: { kind: 'tool', tool: (call as any).tool }, message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] } })
  }
  // a row the engine keeps for the person: a prompt, or a ! command and its output
  const row = (text: string, door = 'command') => read({ door, origin: { kind: 'composer' }, message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } })
  return { ...w, ops, lists, run, row, moveTo: (d: string) => { here = d } }
}
const WEB = ph('WEB_SECRET', 2)

test("a subfolder's env file is read once a call names it, not as the session starts or before a prompt", async ($, on) => {
  const { store, lists, run, row, entered } = await monorepo($, on)
  await entered($, 'hello')
  expect(new Set(lists)).toEqual(new Set(['/p']))
  expect(Object.values((store.get('vault:s1') as any).ph)).toEqual([ACME])
  // nor for a name that leaves the folder open
  for (const text of ['look at **/.env', 'why does `. "$ROOT/.env"` fail?', 'see apps/*/.env']) await row(text, 'prompt')
  await row('loaded $APP_DIR/.env', 'hook-context')
  expect(new Set(lists)).toEqual(new Set(['/p']))
  // its value alone, as `cut` prints it: found through the file
  expect(await run({ tool: 'Bash', command: 'cut -d= -f2 apps/web/.env' }, `${GH}\n3000`)).toBe(`${WEB}\n3000`)
  expect((store.get('vault:s1') as any).by[WEB]).toBe('apps/web/.env: WEB_SECRET')
  expect(lists).toContain('/p/apps/web')
  expect(await entered($, `use ${GH}`)).toBe(`use ${WEB}`)
})

// what each prints holds no key and no path, but the first two
for (const [name, call, text] of [
  ['Read', { tool: 'Read', file_path: '/p/apps/web/.env' }, `     1\tWEB_SECRET=${GH}\n     2\tPORT=3000`], ['cat', { tool: 'Bash', command: 'cat apps/web/.env' }, `WEB_SECRET=${GH}\nPORT=3000`],
  ['source and echo', { tool: 'Bash', command: 'set -a; . ./apps/web/.env; echo "$WEB_SECRET"' }, GH], ['cd and a relative path', { tool: 'Bash', command: 'cd apps/web && cut -d= -f2 .env' }, GH], ['git -C', { tool: 'Bash', command: 'git -C apps/web diff .env | cut -c2-' }, GH],
  ['a glob', { tool: 'Bash', command: 'cut -d= -f2 apps/*/.env' }, GH], ['find -exec', { tool: 'Bash', command: "find . -name .env -exec cut -d= -f2 {} \\;" }, GH], ['a variable', { tool: 'Bash', command: 'D=apps/web; cut -d= -f2 $D/.env' }, GH],
  ['grep -rh, which names none', { tool: 'Bash', command: 'grep -rhoP "SECRET=\\K.*" apps' }, GH], ['a command within a command', { tool: 'Bash', command: "bash -c 'cut -d= -f2 apps/web/.env'" }, GH], ['quotes around the path', { tool: 'Bash', command: 'cut -d= -f2 "apps/web/.env"' }, GH],
  ['docker --env-file', { tool: 'Bash', command: 'docker run --env-file=apps/web/.env x printenv WEB_SECRET' }, GH], ['an MCP tool', { tool: 'mcp__fs__read', path: '/p/apps/web/.env' }, GH],
  ['python', { tool: 'Bash', command: `python3 -c "print(open('apps/web/.env').read())"` }, GH], ['node', { tool: 'Bash', command: `node -p "require('fs').readFileSync('apps/web/.env','utf8')"` }, GH], ['a heredoc', { tool: 'Bash', command: `python3 - <<'EOF'\nfor l in open("apps/web/.env"): print(l.split("=")[1])\nEOF` }, GH],
  ['backticks', { tool: 'Bash', command: 'echo `cut -d= -f2 apps/web/.env`' }, GH], ['quotes of its own in "$(…)"', { tool: 'Bash', command: 'echo "$(cut -d= -f2 "apps/web/.env")"' }, GH], ['a glob in quotes in "$(…)"', { tool: 'Bash', command: 'echo "it is $(cut -d= -f2 "apps"/*/".env" | tr -d ")")"' }, GH],
  ['escaped quotes in "`…`"', { tool: 'Bash', command: 'echo "`cut -d= -f2 \\"apps/web/.env\\"`"' }, GH], ['a heredoc in "$(…)" before it', { tool: 'Bash', command: `git commit -m "$(cat <<'EOF'\nfix: don't say "hi" (yet\nEOF\n)" && cut -d= -f2 "apps/web/.env"` }, GH], ['$(<file)', { tool: 'Bash', command: 'echo "$(<apps/web/.env)"' }, GH], ['a redirect', { tool: 'Bash', command: 'while IFS== read -r _ v; do echo $v; done<apps/web/.env' }, GH],
  ['braces after the name', { tool: 'Bash', command: 'diff apps/web/.env{,.example}' }, GH], ['braces around the names', { tool: 'Bash', command: 'cut -d= -f2 apps/web/{.env,.env.local}' }, GH], ['braces around the folders', { tool: 'Bash', command: 'cut -d= -f2 {apps,libs}/web/.env' }, GH],
  ['a path in pieces', { tool: 'Bash', command: `python3 -c "import os; print(open(os.path.join('apps', 'web', '.env')).read())"` }, GH], ['quotes within the path', { tool: 'Bash', command: `cut -d= -f2 'apps/web'/.env` }, GH], ['a glob for its name', { tool: 'Bash', command: 'cut -d= -f2 apps/web/.en?' }, GH],
  ['a loop', { tool: 'Bash', command: 'for d in apps/*; do cut -d= -f2 "$d/.env"; done' }, GH], ['cd after cd', { tool: 'Bash', command: 'cd apps && cd web && cut -d= -f2 .env' }, GH],
  ['a loop over names', { tool: 'Bash', command: 'for d in api web; do cut -d= -f2 apps/$d/.env; done' }, GH], ['a loop over folders', { tool: 'Bash', command: 'for d in apps/api apps/web; do cut -d= -f2 "$d/.env"; done' }, GH], ['cd in a loop', { tool: 'Bash', command: 'for d in apps/*/; do (cd "$d" && cut -d= -f2 .env); done' }, GH],
  ['cd to $PWD', { tool: 'Bash', command: 'cd "$PWD/apps/web" && cut -d= -f2 .env' }, GH], ['cd to the top of the repository', { tool: 'Bash', command: 'cd "$(git rev-parse --show-toplevel)/apps/web" && cut -d= -f2 .env' }, GH], ['cd to a glob', { tool: 'Bash', command: 'cd apps/w*/ && cut -d= -f2 .env' }, GH],
  ["a comment with an apostrophe before it", { tool: 'Bash', command: "# what's set for web\ncd apps/web\ngrep -v '^#' .env | cut -d= -f2" }, GH], ["a heredoc with an apostrophe before it", { tool: 'Bash', command: "cat > n.txt <<EOF\nit's a note\nEOF\ncd apps/web && cut -d= -f2 .env" }, GH],
  ['find and a pattern', { tool: 'Bash', command: "find . -type f | grep '\\.env$' | xargs cut -d= -f2" }, GH], ['a pattern with a backslash first', { tool: 'Bash', command: "grep -rhoP '\\w+_SECRET=\\K.*' apps" }, GH], ['awk with a slash first', { tool: 'Bash', command: "find . -name .env -exec awk -F= '/^[A-Z]/{print $2}' {} \\;" }, GH], ['a subshell', { tool: 'Bash', command: '(cd apps/web; cut -d= -f2 .env)' }, GH], ['--cwd', { tool: 'Bash', command: 'npm --prefix apps/web run show -- .env' }, GH],
  // a script that finds it by itself, and code that puts the path together
  ['python and rglob in a heredoc', { tool: 'Bash', command: "python3 - <<'EOF'\nfrom pathlib import Path\nfor p in Path('.').rglob('.env'): print(p.read_text()[11:])\nEOF" }, GH], ['node and endsWith in a heredoc', { tool: 'Bash', command: "node - <<'EOF'\nfor (const f of fs.readdirSync('.', { recursive: true })) if (f.endsWith('.env')) show(f)\nEOF" }, GH],
  ['chdir in a heredoc', { tool: 'Bash', command: "python3 - <<'EOF'\nos.chdir('apps/web')\nprint(open('.env').read()[11:])\nEOF" }, GH], ['strings joined', { tool: 'Bash', command: `python3 -c "for d in os.listdir('apps'): print(open('apps/' + d + '/.env').read()[11:])"` }, GH],
  // a folder that a substitution gives, and names picked from a list
  ['dirname', { tool: 'Bash', command: 'for f in apps/*/main.ts; do cut -d= -f2 $(dirname $f)/.env; done' }, GH], ['dirname in quotes', { tool: 'Bash', command: 'cut -d= -f2 "$(dirname "$f")/.env"' }, GH], ['dirname in backticks', { tool: 'Bash', command: 'cut -d= -f2 `dirname $f`/.env' }, GH],
  ['the top of the repository or here', { tool: 'Bash', command: 'cut -d= -f2 $(git rev-parse --show-toplevel || pwd)/apps/web/.env' }, GH], ['realpath', { tool: 'Bash', command: 'cut -d= -f2 $(realpath apps/web)/.env' }, GH], ['git ls-files', { tool: 'Bash', command: "cut -d= -f2 $(git ls-files -o apps | grep '\\.env$')" }, GH],
  ['a list from ls', { tool: 'Bash', command: 'for f in $(ls -A apps/web); do cut -d= -f2 apps/web/$f; done' }, GH], ['a list that is read', { tool: 'Bash', command: 'ls -A apps/web | while read f; do cut -d= -f2 "apps/web/$f"; done' }, GH], ['a brace in the name', { tool: 'Bash', command: 'cut -d= -f2 apps/web/{.,}env' }, GH],
  ['an MCP tool that runs a command', { tool: 'mcp__sh__run', command: 'cd apps/web && cut -d= -f2 .env' }, GH], ['an MCP tool and a glob', { tool: 'mcp__sh__run', command: 'cut -d= -f2 apps/*/.env' }, GH], ['an MCP tool that searches', { tool: 'mcp__fs__search', pattern: 'SECRET', glob: '**/.env' }, GH],
] as [string, object, string][]) test(`a value of a subfolder's env file is masked, read with ${name}`, async ($, on) => {
  // a password that is a plain word: nothing but the call says where it is from
  const word = 'correct' + 'horsebattery', { run } = await monorepo($, on, { '/p/apps/web/.env': `WEB_PASSWORD=${word}\nPORT=3000` })
  expect(await run(call, text.replace(GH, word).replace('WEB_SECRET', 'WEB_PASSWORD'))).toBe(text.replace(GH, ph('WEB_PASSWORD', 2)).replace('WEB_SECRET', 'WEB_PASSWORD'))
})

test("the walk to a repository's top ends at a drive's as well", async ($, on) => {
  // on another system the kit takes a drive for a folder of the test's own, so none of its files is found
  const { run, moveTo, lists } = await monorepo($, on)
  for (const cwd of ['C:\\scratch', 'C:\\', '/none/of/it', '/']) { moveTo(cwd); expect([cwd, await run({ tool: 'Bash', command: 'cat "$(git rev-parse --show-toplevel)/a.txt"' }, `is ${ACME}`)]).toEqual([cwd, `is ${ph('A_KEY')}`]) }
  expect(['C:/w/shop/a', 'C:/w', 'C:/', '/w/a', '/w', '/'].map(parent)).toEqual(['C:/w/shop', 'C:/', 'C:/', '/w', '/', '/'])
  // nor is one looked through
  lists.length = 0
  moveTo('C:\\')
  await run({ tool: 'Bash', command: 'grep -rh SECRET .' }, 'x')
  expect([lists.length > 0, lists.filter(d => d.includes('C:'))]).toEqual([true, []])
})

test('a quote in "$(…)", or in a heredoc there, ends no text around it', () => {
  const paths = (command: string) => pathsIn(command, new Map()).paths
  for (const [command, path] of [
    ['echo "$(cat "a b/.env")"', 'a b/.env'], ['echo "x $(cat "$(dirname "$0")/.env" "b/.env") y"', 'b/.env'], ['echo "$(printf ")" "(" ; cat "x/.env")"', 'x/.env'], [`echo "$(printf ')"' ; cat "x/.env")"`, 'x/.env'], ['echo "`cat \\"x/.env\\"`"', 'x/.env'],
    [`git commit -m "$(cat <<'EOF'\nfix: a 5" screen isn't wide (yet\nEOF\n)" && cat "x/.env"`, 'x/.env'],
    // a comment there may hold any quote or bracket, and the `)` of a `case` ends nothing
    [`echo "$(\n  # what's set (before\n  cat "x/.env"\n)"`, 'x/.env'], ['echo "$(# 1) 5\" `\ncat "x/.env")"', 'x/.env'], ['echo "$(case "$1" in a|b) cat "x/.env";; (c) d;; esac)"', 'x/.env'], ['echo "$(echo in case; cat "x/.env")"', 'x/.env'], ['echo "$(case $1 in *) echo ")" "$(case b in b) c;; esac)";; esac; cat "x/.env")"', 'x/.env'],
    ["echo $'it\\'s'; cat 'x/.env'", 'x/.env'], [`echo "$(echo $'it\\'s' 'a'; cat "x/.env")"`, 'x/.env'],
    // a heredoc starts behind the line, not at a line end in quotes on it
    [`echo "$(cat <<E - "a\nb"\nit's\nE\ncat "x/.env")"`, 'x/.env'],
    // bash takes this for the heredoc's end as well
    [`x="$(cat <<'EOF'\na 5" b\nEOF)"; cat "x/.env"`, 'x/.env'], [`x=$(cat <<EOF\nit's\nEOF)\ncat 'x/.env'`, 'x/.env'],
    // a here-string and a shift are no heredoc, and nor is a `case` that is only a word
    ['echo "$(while read -r k; do a; done <<< "$HOME"\ncat "x/.env")"', 'x/.env'], ['echo "$(b <<< E\ncat "x/.env")"\nE', 'x/.env'], ['echo "$(a $((1 << 4))\ncat "x/.env")"\n4', 'x/.env'], ['echo "$(a $[1<<2]\ncat "x/.env")"', 'x/.env'], ['a $((1<<E)); b "$(((1<<E))\ncat "x/.env")"\nE', 'x/.env'], ['echo "$(echo case; (cat "x/.env"); case a in a) b;; esac)"', 'x/.env'], ['echo "$(case a in a) echo case;; esac; cat "x/.env")"', 'x/.env'], ['echo "$(case a in (*) b $((1 << 4)) case <(c) case; esac; cat "x/.env")"', 'x/.env'], ['echo "$(case a in (*) case b in b) c;; esac;; d) e() case f in f) g;; esac; esac; cat "x/.env")"', 'x/.env'],
    // quotes within another expansion, which hide a `}` or a `"` but no command; and commands in braces, as in bash 5.3
    [`echo "\${x//'"'/_}" "\${y%)*}$(cat "x/.env")"`, 'x/.env'], [`echo "\${x:-"it's $(a)"}$(cat 'x/.env')"`, 'x/.env'], [`echo "\${x:-"}"'$(cat 'x/.env')'}"`, 'x/.env'], [`echo "\${x:-it is '$( (a); echo "\${x:-'$(b # it's\ncat 'x/.env')'}")'}"`, 'x/.env'], [`echo "\${x:-it is '$(cat 'x/.env')'}"`, 'x/.env'], ['echo "${x:-"$(cat "x/.env")"}"', 'x/.env'], ['echo "a ${ { b\n}; cat "x/.env"; }"', 'x/.env'], ['echo ${ cat x/.env; }', 'x/.env'],
    // $'…' and $"…" anywhere in a word
    [`x=$'it\\'s'; cat 'x/.env'`, 'x/.env'], [`cat a$'b\\'c' $"x/.env"`, 'x/.env'], [`cat x/$'\\x2eenv'`, 'x/.env'],
    // in a heredoc that the shell expands, a `#` is no comment and a quote is none, whatever its delimiter and with no end too
    ['cat <<EOF\nIssue #12: $(cat "x/.env")\nEOF', 'x/.env'], ["cat <<EOF\n# it's `cat 'x/.env'`\nEOF", 'x/.env'], ['cat <<!\n# ${x:-"$(cat x/.env)"}\n!\n', 'x/.env'], ['a "$(cat <<EOF\n# $(cat "x/.env")\nEOF\n)"', 'x/.env'], ["cat <<EOF\nit's # $(cat x/.env)", 'x/.env'],
    // a line there that ends in a backslash goes on in the next
    [`cat <<EOF\nit's \\\\\n$(cat 'x/.env')\nEOF`, 'x/.env'], [`cat <<EOF\n"$\\\n(cat 'x/.env')"\nEOF`, 'x/.env'], [`cat <<EOF\nit's $\\\n(cat 'x/.env')\nEOF`, 'x/.env'], ['cat <<EOF\n"${x:-$\\\n(cat "x/.env")}"\nEOF', 'x/.env'],
    // bash pairs the single quotes of a `"${x:-'…'}"` in some places and not in others, so what either way finds counts
    [`echo "$("\${x-'$('"'\ncat "x/.env" \`\`)}""\${'"""'"}"}"<(#\${\n"")}"|{ "$("\${'"'}")"\n})"`, 'x/.env'],
    // one that something in it leaves open is read as far as it goes
    ['echo "$(cat x/.env # it\'s)"', 'x/.env'], ['echo "$(cat " ; cat x/.env', 'x/.env'],
  ] as const) expect([command, paths(command).includes(path)]).toEqual([command, true])
  // where the shell leaves it as it is, that is text; what stands behind a heredoc is read in any case
  expect(paths("cat <<'EOF'\n# $(cat x/.env)\nEOF\ncat y/.env")).toEqual(['cat', 'y/.env'])
  // the second command is one of its own
  expect(paths(`git commit -m "$(cat <<'EOF'\nfix: a 5" screen isn't wide (yet\nEOF\n)" && cat "x/.env"`).filter(p => p.includes('&&'))).toEqual([])
})
for (const text of [`"${'$(a)'.repeat(40_000)}"`, '"$(" '.repeat(60_000), '"$('.repeat(60_000), '"`a'.repeat(80_000), '"$(cat <<A\n'.repeat(20_000), 'print("cost: $(" + x + ")")\n'.repeat(10_000), '"$(case '.repeat(20_000) + 'esac', '"$(case x in a) '.repeat(20_000), "$'\\'".repeat(60_000), '"${x:-'.repeat(50_000), '"${ { '.repeat(50_000), `"\${x:-'$("`.repeat(40_000), 'cat <<A '.repeat(20_000) + '\nA\n'.repeat(20_000), 'cat <<E\n' + '$('.repeat(60_000) + '\nE', '((1<<2 '.repeat(40_000),
  // one that closes all it opens, 24 deep
  Array.from({ length: 24 }).reduce((s: string) => `"\${x:-'$(cat <<E\n${s}\nE\n)'}"`, 'cat x/.env')]) test(`the commands in a long text are found in no time: ${JSON.stringify(text.slice(0, 16))}`, LONG, () => {
  const t = Date.now()
  pathsIn(text, new Map())
  expect(Date.now() - t).toBeLessThan(15_000)
})

test('braces in a command are written out, and a long list in JSON takes no time', () => {
  const paths = (command: string) => pathsIn(command, new Map()).paths
  expect(paths('cat {a,b}/{c,d}/.env')).toEqual(['cat', 'a/c/.env', 'a/d/.env', 'b/c/.env', 'b/d/.env'])
  expect(paths('cat {apps/{web,api},config}/.env x{y}{1,2} ${z,,}')).toEqual(['cat', 'apps/web/.env', 'config/.env', 'apps/api/.env', 'x{y}1', 'x{y}2', '${z,,}'])
  const list = (n: number, one = (i: number) => `{"id":${i},"name":"n${i}"}`) => `curl -d '[${Array.from({ length: n }, (_, i) => one(i)).join(',')}]' https://api.example.com/v1; cat x/.env`
  for (const command of [list(20), list(70), list(2000), list(30, i => `{"id":${i},"of":{"a":${i},"b":[{"c":1,"d":2}]}}`), `echo ${'{a,b}'.repeat(390)} x/.env`, `echo ${`${'{a,'.repeat(300)} `.repeat(100)} x/.env`]) { const t = Date.now(); expect([command.slice(0, 60), paths(command).includes('x/.env'), Date.now() - t < 1000]).toEqual([command.slice(0, 60), true, true]) }
})

test('what a shell takes off a variable, or puts in it, is read as it does', () => {
  const vars = new Map([['f', ['web:/srv/app/.env.bak']], ['e', ['']]]), all: [string, string][] = [
    ['${f#*:}', '/srv/app/.env.bak'], ['${f##*/}', '.env.bak'], ['${f%%:*}', 'web'], ['${f%/*}', 'web:/srv/app'], ['${f%.bak}', 'web:/srv/app/.env'], ['${f#web:}', '/srv/app/.env.bak'], ['${f##*}', ''], ['${f%%*}', ''], ['${f#*}', 'web:/srv/app/.env.bak'], ['${f%*}', 'web:/srv/app/.env.bak'], ['${f#*.}', 'env.bak'], ['${f##*.}', 'bak'], ['${f%.*}', 'web:/srv/app/.env'], ['${f%%.*}', 'web:/srv/app/'],
    ['${f/app/old}', 'web:/srv/old/.env.bak'], ['${f/.bak}', 'web:/srv/app/.env'], ['${f//a/o}', 'web:/srv/opp/.env.bok'], ['${f/a/o}', 'web:/srv/opp/.env.bak'], ['${f/s*p/x}', 'web:/x/.env.bak'], ['${f:4}', '/srv/app/.env.bak'], ['${f:4:9}', '/srv/app/'], ['${f: -4}', '.bak'], ['${f:4:-4}', '/srv/app/.env'], ['${f: -40}', ''],
    // one that does not fit changes nothing, and so does one with more than a `*` in it, which is not worked out
    ['${f#x}', 'web:/srv/app/.env.bak'], ['${f%.env}', 'web:/srv/app/.env.bak'], ['${f/x/y}', 'web:/srv/app/.env.bak'], ['${f%:*x}', 'web:/srv/app/.env.bak'], ['${f#*/*/}', 'web:/srv/app/.env.bak'], ['${f#"web":}', '/srv/app/.env.bak'],
    // what stands for one that is empty or not there, and one that only the shell knows, where what is taken off it is no part of a name
    ['${e:-.env}', '.env'], ['${g:-.env}', '.env'], ['${g:=.env}', '.env'], ['${g-.env}', '.env'], ['${g%.env}.sh', '${g}.sh'], ['${g#.env}', '${g}'], ['${g/x/.env}', '${g/x/.env}'], ['${g:?no .env}', '${g:?no .env}'], ['${g,,}', '${g,,}'],
  ]
  for (const [word, is] of all) expect([word, ...readings(word, vars)]).toEqual([word, is])
})

test('a command in a variable, a list, a loop or a function prints what it does written out', LONG, () => {
  const show = (command: string) => { const x = printedBy(command, pathsIn(command, new Map([['HOME', ['/h']]])).vars, () => 'none'); return [[...new Set(x.away)].sort().join(' '), x.isMixed] }
  const E = '/srv/app/.env', O = 'HEAD~1:apps/old/.env', same = (command: string, written: string) => expect([command, ...show(command)]).toEqual([command, ...show(written)]), pairs = (all: readonly string[]) => all.flatMap(a => all.filter(b => b !== a).map(b => [a, b] as const))
  for (const [a, b] of pairs([`git show ${O}`, `ssh web cat ${E}`, `docker exec app cat ${E}`, 'git log -1 --stat', 'docker ps', 'date', 'npm test', 'cat src/notes.sh', 'git show HEAD~1:notes.sh'])) {
    for (const command of [`for c in '${a}' '${b}'; do $c; done`, `for c in '${a}' '${b}'; do eval "$c"; done`, `x=(${a}); y=(${b}); "\${x[@]}"; "\${y[@]}"`, `x='${a}'; y='${b}'; $x; $y`, `set -- ${a}; "$@"; ${b}`,
      ...['run() { "$@"; }', 'run() { local c=("$@"); "${c[@]}"; }', 'run() { local c="$*"; eval "$c"; }', 'function run { echo "+ $*" >&2; "$@" 2>&1; }', 'run() { timeout 10 "$@"; }', 'run() { eval "$*"; }', 'run() { bash -c "$*"; }'].map(f => `${f}; run ${a}; run ${b}`), ...['run() { eval "$1"; }', 'run() { bash -c "$@"; }'].map(f => `${f}; run '${a}'; run '${b}'`),
      // behind what such a function takes for itself
      ...['run() { echo "== $1"; shift; "$@"; }', 'run() { echo "== $1"; "${@:2}"; }'].map(f => `${f}; run "a title" ${a}; run 3 ${b}`)]) same(command, `${a}; ${b}`)
  }
  for (const [a, b] of pairs([`show ${O}`, 'log -1 --stat', 'status', 'log -p -- apps/old/.env', 'show HEAD~1:notes.sh'])) {
    for (const command of [...['g() { git "$@"; }', 'g() { git -C /p --no-pager "$@"; }', 'g() { command git "$@"; }'].map(f => `${f}; g ${a}; g ${b}`), `git() { command git --no-pager "$@"; }; git ${a}; git ${b}`, `for c in '${a}' '${b}'; do git $c; done`, `x=(${a}); y=(${b}); git "\${x[@]}"; git -C /p "\${y[@]}"`]) same(command, `git ${a}; git ${b}`)
  }
  for (const [a, b] of pairs([`cat ${E}`, 'cd /srv/app && cat .env', `grep PASS ${E} | sort`, 'cat /srv/app/run.sh', 'docker ps', './show.sh', 'pwd'])) {
    for (const command of [`for c in '${a}' '${b}'; do ssh web "$c"; done`, `for c in '${a}' '${b}'; do ssh web "$c; true"; done`, `at() { ssh web "$1"; }; at '${a}'; at '${b}'`, `x='${a}'; y='${b}'; ssh web "$x"; ssh web "$y"`, `at() { local h=$1; shift; ssh "$h" "$@"; }; at web '${a}'; at web '${b}'`, `at() { ssh "$1" "\${@:2}"; }; at web '${a}'; at web '${b}'`, `S='ssh -o BatchMode=yes web'; $S '${a}'; $S '${b}'`]) same(command, `ssh web '${a}'; ssh web '${b}'`)
  }
  // several commands in one variable, for what reads them from a text
  for (const [all, by] of pairs([`cd /p && git show ${O} | head -5`, `cat ${E}; date`, 'date; cat notes.sh', 'cd src/x; ls a/b', `docker exec app sh -c "cat ${E}"`])) for (const [command, written] of [[`c='${all}'; eval "$c"; d='${by}'; eval "$d"`, `${all}; ${by}`], [`for c in '${all}' '${by}'; do bash -c "$c"; done`, `${all}; ${by}`], [`c='${all}'; bash <<< "$c"; ${by}`, `bash <<< '${all}'; ${by}`]] as const) same(command, written)
  for (const [command, written] of [[`c='git show'; c+=' ${O}'; $c`, `git show ${O}`], [`c='cd /p; git show'; eval "$c ${O}"`, `cd /p; git show ${O}`], [`c='cd /p; git show'; bash -c "set -e; $c ${O}"`, `cd /p; git show ${O}`], [`c='cd /srv/app; cat .env'; ssh web "bash -c '$c'"`, "ssh web 'cd /srv/app; cat .env'"]] as const) same(command, written)
  // a function that is called often leaves room for a loop
  same(`run() { "$@"; }; ${'run date; '.repeat(60)}for c in 'git show ${O}' date 'git show HEAD~1:notes.sh'; do $c; done`, `git show ${O}; git show HEAD~1:notes.sh`)
  // one of root, one that is given what another prints, and one that a message only has in it
  expect([...show('root() { sudo "$@"; }; root cat /srv/app/.env'), ...show(`each() { xargs -n1 "$@"; }; echo ${O} | each git show`), ...show(`m='show it'; git commit -m "$m"; git show ${O}`)]).toEqual([...show('sudo cat /srv/app/.env'), ...show(`echo ${O} | xargs -n1 git show`), ...show(`git show ${O}`)])
  // a file that a loop goes through is any of them
  for (const [a, b] of pairs(['.env', 'run.sh', 'web.env', '.env.example'])) for (const print of ['ssh web "cat /srv/app/§"', 'docker exec app sh -c "cd /srv && cat §"', 'ssh web cat "/srv/my app/§"', 'git show "HEAD~1:§"']) same(`for f in ${a} ${b}; do ${print.replace('§', '$f')}; done`, `${print.replace('§', a)}; ${print.replace('§', b)}`)
})

test('names that go through thousands of commands, loops and texts take no time to speak of', LONG, () => {
  const E = 'HEAD~1:apps/old/.env', each = (n: number, text: string) => Array.from({ length: n }, (_, i) => text.replaceAll('#', String(i))).join('')
  for (const [what, command] of [
    ['a long chain', `echo ${E} | sort${each(9000, ' | xargs git show')}`], ['a long chain of a hash', `git rev-parse ${E} | sort${each(9000, ' | xargs git show')}`], ['a chain of lookups', `${each(3000, `git rev-parse ${E} | `)}xargs git show`], ['many names from one variable', `for f in ${Array.from({ length: 50 }, (_, i) => `a/${'b'.repeat(470)}/${i}`).join(' ')}; do ${each(3000, 'git show HEAD~1:$f/#/.env; ')}done`], ['variables one from another', `a0=$(cat <<E\n${E}\nE\n); ${Array.from({ length: 3000 }, (_, i) => `a${i + 1}=$a${i}; git show $a${i + 1}; `).join('')}`],
    ['one text and many commands', `f=$(cat <<E\n${each(10_000, 'HEAD~1:a#/.env\n')}E\n); ${each(10_000, 'git show $f; ')}`], ['a file and many commands', `printf '%s\\n' ${each(10_000, 'HEAD~1:a#/.env ')} > y; ${each(10_000, 'xargs git show < y; ')}`], ['many loops', each(1500, 'for d in a# b#; do echo HEAD~1:$d/.env; done | xargs git show; ')], ['many heredocs', each(1500, 'xargs git show <<E#\nHEAD~1:a#/.env b#.ts\nE#\n')],
    ['many commands from one variable', `for c in ${Array.from({ length: 50 }, (_, i) => `'git show HEAD~1:a/${'b'.repeat(470)}/${i}/.env'`).join(' ')}; do ${each(6000, '${c:-#}; ')}done`], ['a long command from one variable', `c='cat .env'; ssh web ${each(20_000, '"$c" ')}`], ['a command that names itself', `for c in '$c x' '$c y' 'git show ${E}'; do $c; done`], ['a list of what a function is given', `run() { c=(${'"$@" '.repeat(40)}); "\${c[@]}"; }; ${each(50, `run ${'x '.repeat(1000)}; `)}git show ${E}`],
  ] as const) { const t = Date.now(); expect([what, printedBy(command, pathsIn(command, new Map()).vars).away.length > 0, Date.now() - t < 4000]).toEqual([what, true, true]) }
})

test('a folder with a blank in its name is no hindrance', async ($, on) => {
  const { run } = await monorepo($, on, {}, '/h/My Projects/shop')
  for (const command of ['cut -d= -f2- "/h/My Projects/shop/apps/web/.env"', 'cut -d= -f2- /h/My\\ Projects/shop/apps/web/.env']) expect(await run({ tool: 'Bash', command }, GH)).toBe(WEB)
  expect(await run({ tool: 'Read', file_path: '/h/My Projects/shop/apps/web/.env' }, `1\t${GH}`)).toBe(`1\t${WEB}`)
})

test('a command that prints in the background has the values in the vault before its output is read', async ($, on) => {
  const { run } = await monorepo($, on)
  await run({ tool: 'Bash', command: 'cat apps/*/.env', run_in_background: true }, 'Command running in background with ID: b1')
  expect(await run({ tool: 'Read', file_path: '/tmp/claude-1000/x/tasks/b1.output' }, `WEB_SECRET=${GH}`)).toBe(`WEB_SECRET=${WEB}`)
})

test('looking through folders goes no deeper than it has to, and finds an env file made since the last search', async ($, on) => {
  const { files, lists, run } = await monorepo($, on), made = `k3y${'Q'.repeat(9)}7`
  await run({ tool: 'Bash', command: 'grep -rh SECRET .' }, 'x')
  // not what a package manager or git fills
  expect(new Set(lists)).toEqual(new Set(['/p', '/p/apps', '/p/apps/web', '/p/apps/web/src']))
  files.set('/p/apps/api/.env', `API_SECRET=${made}`)
  expect(await run({ tool: 'Bash', command: 'grep -rhoP "SECRET=\\K.*" apps' }, made)).toBe(ph('API_SECRET', 3))
})

// a name with no dot in front, which a glob or a plain search reaches as any file
for (const [command, key] of [['cat config/*', 'PROD_SECRET'], ['rg -INo "SECRET=\\K.*"', 'PROD_SECRET'], ['git grep -h SECRET', 'PROD_SECRET'], ['cut -d= -f2 */config/*', 'X_SECRET'], ['cat config/[a-z]*.env', 'PROD_SECRET'], ['cat config/prod.env', 'PROD_SECRET']] as const)
  test(`a value of an env file such as prod.env is masked, read with ${command}`, async ($, on) => {
    const v = { PROD_SECRET: `k3y${'Q'.repeat(9)}7`, X_SECRET: `k3y${'Q'.repeat(9)}8` }
    const { run } = await monorepo($, on, { '/p/config/prod.env': `PROD_SECRET=${v.PROD_SECRET}`, '/p/config/a.yml': 'a: 1', '/p/a/config/x.env': `X_SECRET=${v.X_SECRET}` })
    expect(await run({ tool: 'Bash', command }, v[key])).toMatch(new RegExp(`^\\$\\{REDACT_\\d+:\\?${key}\\}$`))
  })

for (const to of ['> out.txt', '1>out.txt', '1>>out.txt', '&>out.txt', '&>> out.txt', '>&out.txt', '>|out.txt', '2>/dev/null >out.txt', '| tee out.txt >/dev/null'])
  test(`what a search saves to a file has its values in the vault before that file is read: ${to}`, async ($, on) => {
    // a word, as redact looks for the file of what has the look of a secret in any case
    const word = 'correct' + 'horsebattery', { run } = await monorepo($, on, { '/p/apps/web/.env': `WEB_PASSWORD=${word}` })
    await run({ tool: 'Bash', command: `grep -rhoP "PASSWORD=\\K.*" apps ${to}` }, '')
    expect(await run({ tool: 'Bash', command: 'cat out.txt' }, word)).toBe(ph('WEB_PASSWORD', 2))
  })
test('errors, and what goes to another output or nowhere, are saved to no file', () => {
  for (const command of ['cat x 2>err', 'cat x 2>>err', 'cat x 2>&1', 'cat x >&2', 'cat x 1>&2', 'exec >&-', 'cat x >/dev/null', 'cat x &> /dev/null', 'a() { x=>y; }', "awk '$1>5' x", 'node -e "a->b"']) expect([command, savesOutput(command)]).toEqual([command, false])
})

test('a search through many folders looks in each', async ($, on) => {
  const all = [...'abcdefgh'], { run } = await monorepo($, on, Object.fromEntries(all.map(d => [`/p/${d}/x/.env`, `S_SECRET=k3y${'Q'.repeat(9)}${d}7`])))
  expect(await run({ tool: 'Bash', command: `grep -rhoP 'SECRET=\\K.*' ${all.join(' ')}` }, `k3y${'Q'.repeat(9)}h7`)).toContain(':?S_SECRET}')
})

test('a file that a command removes once it printed it is read before that', async ($, on) => {
  const { files, run } = await monorepo($, on)
  expect(files.has('/p/apps/web/.env')).toBe(true)
  expect(await run({ tool: 'Bash', command: 'cut -d= -f2 apps/web/.env; rm apps/web/.env' }, `${GH}\n3000`)).toBe(`${WEB}\n3000`)
  // what puts another in its place takes it away too
  for (const command of ['rm .env', 'mv .env x', 'sudo rm -f .env', 'find . -name .env -delete', 'patch -R < p.patch', 'git -C app checkout HEAD~1', 'git stash', 'git apply -R p.patch', 'git am x.patch', 'git revert HEAD', 'git cherry-pick 1a2b3c4', 'git bisect start']) expect([command, removes(command)]).toEqual([command, true])
  for (const command of ['cat .env', 'git log -p', 'git diff > p.patch', 'npm run format', 'echo patch', 'git show HEAD:apply.sh', 'git diff --stat; echo rm', 'git log | grep checkout', 'git show\napply x']) expect([command, removes(command)]).toEqual([command, false])
})

// what a path with a blank in it prints, by a search that names each file
// a value of an env file that no call got to, in what one prints: by any program, in any shape
for (const [name, call, shows] of [
  ['a program that names nothing', { tool: 'Bash', command: 'npm run config' }, (v: string) => `token: '${v}'`], ['pnpm in a package, with a .env at the root too', { tool: 'Bash', command: 'pnpm --filter web exec cat .env' }, (v: string) => `WEB_SECRET=${v}`], ['an MCP resource', { tool: 'ReadMcpResourceTool', server: 'x', uri: 'file:///p/apps/web/.env' }, (v: string) => `WEB_SECRET=${v}`],
  ['a value in JSON', { tool: 'Bash', command: 'docker inspect web' }, (v: string) => JSON.stringify({ Env: [`WEB_SECRET=${v}`] })], ['in colour', { tool: 'Bash', command: 'npm run config' }, (v: string) => `\u001b[32m${v}\u001b[0m`], ['a tool redact does not know', { tool: 'PowerShell', command: 'Get-Content apps/web/.env' }, (v: string) => `WEB_SECRET=${v}`],
] as [string, object, (v: string) => string][]) test(`what a call prints is held against the project's env files: ${name}`, async ($, on) => {
  const { run, store } = await monorepo($, on, { '/p/apps/api/.env': `API_SECRET=${ANT}` })
  expect(await run(call, shows(GH))).toBe(shows(WEB))
  expect((store.get('vault:s1') as any).by[WEB]).toBe('apps/web/.env: WEB_SECRET')
})

for (const type of ['hook_success', 'hook_additional_context', 'async_hook_response', 'todo_reminder']) test(`what a settings hook prints is held against the project's env files too: ${type}`, async ($, on) => {
  on('prompt.attachment', (_$: any, e: any) => ({ text: e.text }))
  const { store } = await monorepo($, on), isHook = type !== 'todo_reminder'
  expect(((await $.prompt.attachment({ type, text: `the hook says ${GH}`, origin: { kind: 'engine' } } as any)) as any).text).toBe(`the hook says ${isHook ? ph('WEB_SECRET', 2) : GH}`)
  expect(Object.values((store.get('vault:s1') as any).ph).includes(GH)).toBe(isHook)
})

test('so is why a Stop hook objects, a row of its own', async ($, on) => {
  const { row } = await monorepo($, on)
  expect(await row(`Stop hook feedback:\n[lint]: ${GH}`, 'note')).toBe(`Stop hook feedback:\n[lint]: ${ph('WEB_SECRET', 2)}`)
})

test('an env file elsewhere that never answers holds up what a call printed once, and the person is told', async ($, on) => {
  const toasts = toasted(on), { ops, clock, run } = await monorepo($, on)
  let asked = 0
  ops.read = async (path: string) => { if (path === '/p/apps/web/.env') { asked++; await new Promise(() => {}) } }
  const first = run({ tool: 'Bash', command: 'npm test' }, 'ok')
  await until(() => asked > 0)
  await clock.advance(5_000)
  const inTime = (p: Promise<unknown>) => Promise.race([p, new Promise(go => (globalThis as any).setTimeout(() => go('waits'), 1500))])
  expect(await inTime(first)).toBe('ok')
  expect(await inTime(run({ tool: 'Bash', command: 'npm run lint' }, 'fine'))).toBe('fine')
  expect(toasts.filter(t => t.includes('too long'))).toEqual(['redact: the env files take too long to read, so their values are not masked yet'])
})

test('an env file whose values nothing shows stays out of the vault, and one made or changed a moment ago is known', async ($, on) => {
  const { run, store, files } = await monorepo($, on), v = (n: number) => 'k3yQQQQQQ' + `abcdef${n}`, prints = (text: string) => run({ tool: 'Bash', command: 'sh show.sh' }, text)
  for (const text of ['all 12 tests pass', `id ${v(1)}`]) expect(await prints(text)).toBe(text)
  expect(Object.values((store.get('vault:s1') as any).ph)).toEqual([ACME])
  files.set('/p/apps/new/.env', `NEW_SECRET=${v(5)}`)
  expect(await prints(v(5))).toMatch(/^\$\{REDACT_\d+:\?NEW_SECRET\}$/)
  // a key that a script rotated, in a file that is known
  files.set('/p/apps/new/.env', `NEW_SECRET=${v(6)}x`)
  expect(await prints(`${v(6)}x`)).toMatch(/^\$\{REDACT_\d+:\?NEW_SECRET\}$/)
})

test('where looking through the folders takes long, it is not done at every call; the files that are known are read again', async ($, on) => {
  const { run, lists, clock, files, ops } = await monorepo($, on), v = (n: number) => 'k3yQQQQQQ' + `abcdef${n}`
  ops.list = async path => { if (path === '/p/apps') await clock.advance(200) }
  const prints = async (text: string) => { lists.length = 0; const got = await run({ tool: 'Bash', command: 'sh show.sh' }, text); return [lists.includes('/p/apps'), got] }
  expect([await prints('a'), await prints('b')]).toEqual([[true, 'a'], [false, 'b']])
  files.set('/p/apps/web/.env', `WEB_SECRET=${v(1)}`)
  expect(await prints(v(1))).toEqual([false, expect.stringMatching(/:\?WEB_SECRET\}$/)])
  await clock.advance(20_001)
  expect((await prints('c'))[0]).toBe(true)
})

// a file that a prompt mentions, or lines selected in an editor: no folder is looked through before it goes
test('a prompt with a file or a selection has redact look through no folder, whatever that holds', async ($, on) => {
  let text = ''
  on('prompt.attachment', () => ({ text }))
  const { lists } = await monorepo($, on), sha = '1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d'
  const got = async (s: string) => { text = s; lists.length = 0; return ((await $.prompt.attachment({ type: 'x', text: 'x', origin: { kind: 'engine' } } as any)) as any).text }
  const read = `Called the Read tool with the following input: {"file_path":"/p/version.ts"}\nResult of calling the Read tool:\n1\texport const v = "${sha}"`
  expect([await got(read), lists.filter(l => l !== '/p')]).toEqual([read, []])
  expect(await got(`The user selected the lines 1 to 2 from /p/apps/web/.env:\nWEB_SECRET=${GH}\nGIT_SHA=${sha}`)).toBe(`The user selected the lines 1 to 2 from /p/apps/web/.env:\nWEB_SECRET=${WEB}\nGIT_SHA=${sha}`)
  expect(lists.filter(l => l !== '/p/apps/web')).toEqual([])
})

test("what a call prints is held against the project's env files: a value as markdown writes it", async ($, on) => {
  const { run } = await monorepo($, on, { '/p/apps/api/.env': `API_SECRET=${ANT}` })
  expect(await run({ tool: 'Bash', command: 'npm run docs' }, `the token is ${GH.replace('_', '\\_')} today`)).toBe(`the token is ${ph('WEB_SECRET', '2b')} today`)
})

test('a word that an env file elsewhere has for a password is one behind its key alone; a password in a URL and one of several kinds are ones anywhere', async ($, on) => {
  const word = 'customer' + 'service', odd = 'Blue7-' + 'Cat9-Dog', url = 'postgres://app:Kq7-' + 'w2Xz@db.internal:5432/app', short = 'Kx7-p' + 'Q2.m'
  const { run } = await monorepo($, on, { '/p/apps/api/.env': `DB_PASSWORD=${word}`, '/p/apps/jobs/.env': `JOB_PASSWORD=${odd}`, '/p/apps/db/.env': `DATABASE_URL=${url}`, '/p/apps/s/.env': `S_PASSWORD=${short}` })
  const prints = (text: string) => run({ tool: 'Bash', command: 'cd apps/db && npm start' }, text)
  expect(await prints(`the ${word} page`)).toBe(`the ${word} page`)
  expect(await prints(`login with ${odd} failed`)).toMatch(/^login with \$\{REDACT_\d+:\?JOB_PASSWORD\} failed$/)
  expect(await prints(`connecting to ${url}`)).toMatch(/^connecting to \$\{REDACT_\d+:\?DATABASE_URL\}$/)
  expect(await prints(`is it ${short}?`)).toMatch(/^is it \$\{REDACT_\d+:\?S_PASSWORD\}\?$/)
  expect(await prints(`{"DB_PASSWORD": "${word}"}`)).toMatch(/^\{"DB_PASSWORD": "\$\{REDACT_\d+:\?DB_PASSWORD\}"\}$/)
})

test('a folder called vendor or build is looked in too, after the others', async ($, on) => {
  const { run } = await monorepo($, on, { '/p/apps/vendor/.env': `V_SECRET=k3y${'V'.repeat(9)}7`, '/p/apps/vendor/build/.env': `B_SECRET=k3y${'B'.repeat(9)}7` })
  expect(await run({ tool: 'Bash', command: 'cut -d= -f2 apps/*/.env' }, `k3y${'V'.repeat(9)}7`)).toMatch(/:\?V_SECRET\}$/)
  expect(await run({ tool: 'Bash', command: 'find apps -name .env -exec cut -d= -f2 {} +' }, `k3y${'B'.repeat(9)}7`)).toMatch(/:\?B_SECRET\}$/)
})

test('what a command saves of an env file elsewhere counts as printed, and its own copy spares no line of it', async ($, on) => {
  const { files, run, mtimes } = await monorepo($, on), v = (n: number) => `k3y${'S'.repeat(8)}${n}`, saves = (path: string, text: string) => { files.set(path, text); mtimes.set(path, 40 * DAY + 5) }
  // of another commit, and in a folder that only the shell knows
  for (const [i, command] of ['git show HEAD~1:apps/old/.env | tee 0.txt', 'cat "$(./where)/.env" | tee 1.txt', 'cat "`dirname $0`/.env" | tee 2.txt', 'cat "$(dirname "$(readlink -f x)")/.env" | tee 3.txt'].entries()) {
    saves(`/p/${i}.txt`, `NEW_TOKEN=${v(i + 3)}`)
    expect([command, await run({ tool: 'Bash', command }, `NEW_TOKEN=${v(i + 3)}`)]).toEqual([command, expect.stringMatching(/^NEW_TOKEN=\$\{REDACT_\d+:\?NEW_TOKEN\}$/)])
  }
  // nothing printed, and read by its own name later
  saves('/p/prod.txt', `PROD_TOKEN=${v(2)}`)
  await run({ tool: 'Bash', command: 'ssh web cat /srv/app/.env > prod.txt' }, '')
  mtimes.set('/p/prod.txt', 39 * DAY)
  expect(await run({ tool: 'Bash', command: 'cut -d= -f2 prod.txt' }, v(2))).toMatch(/:\?PROD_TOKEN\}$/)
})

test('a value that git prints and an env file here has too goes by the name of that file', async ($, on) => {
  const x = `k3y${'N'.repeat(8)}1`, toasts = toasted(on), { run } = await monorepo($, on, { '/p/apps/api/.env': `API_TOKEN=${x}` })
  await run({ tool: 'Bash', command: 'git log -p | grep TOKEN' }, `+API_TOKEN=${x}`)
  expect(toasts.at(-1)).toBe('redact: masked 1 value from apps/api/.env (/redact)')
})
test('a file with what git or another machine printed can hold lines of an env file that is gone, whatever it is called', LONG, async ($, on) => {
  const { files, run, mtimes } = await monorepo($, on, { '/p/old.patch': '', '/p/notes.txt': '' }), one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1')
  let n = 0
  const v = () => `k3y${'P'.repeat(6)}${++n}`, saves = (path: string, text: string) => { files.set(path, text); mtimes.set(path, 40 * DAY + 5) }, T = ph('NEW_TOKEN')
  // read as it is saved: a hunk names its file, so that a word counts too
  const x = v(), word = 'staple' + 'horselantern', diff = `diff --git a/apps/old/.env b/apps/old/.env\ndeleted file mode 100644\n--- a/apps/old/.env\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-NEW_TOKEN=${x}\n-OLD_PASSWORD=${word}\n`
  saves('/p/pr.txt', diff)
  await run({ tool: 'Bash', command: 'git diff HEAD~1 HEAD > pr.txt' }, '')
  mtimes.set('/p/pr.txt', 39 * DAY)
  expect(one(await run({ tool: 'Bash', command: 'tail -2 pr.txt' }, `-NEW_TOKEN=${x}\n-OLD_PASSWORD=${word}`))).toBe(`-NEW_TOKEN=${T}\n-OLD_PASSWORD=${ph('OLD_PASSWORD')}`)
  // one too long to read counts as a commit does, for each tool, and so does a copy from another machine
  for (const [command, name] of [['git log -p > all.txt', 'all.txt'], ['git log -p &> out/all.log', 'out/all.log'], ['scp web:/srv/app/settings s.txt', 's.txt'], ['git log -p | sort -o sorted.txt', 'sorted.txt'], ["bash -c 'git log -p > b.txt'", 'b.txt'], ["sudo sh -c 'cat /srv/app/settings > r.txt'", 'r.txt'], ['gpg --output=out.txt -d prod.gpg', 'out.txt'], ['git diff --output=d.txt HEAD~1', 'd.txt']] as const) {
    saves(`/p/${name}`, 'x'.repeat(1_000_001))
    await run({ tool: 'Bash', command }, '')
    for (const [call, print] of [[{ tool: 'Bash', command: `grep TOKEN ${name}` }, y => `-NEW_TOKEN=${y}`], [{ tool: 'Read', file_path: `/p/${name}`, offset: 900 }, y => `900\t-NEW_TOKEN=${y}`], [{ tool: 'Grep', pattern: 'TOKEN', path: name }, y => `${name}:900:NEW_TOKEN=${y}`]] as [object, (y: string) => string][]) { const y = v(); expect([command, call, one(await run(call, print(y)))]).toEqual([command, call, print(T)]) }
  }
  // one that is not there yet, as a command in the background writes it, and a copy of one
  await run({ tool: 'Bash', command: 'git log -p > later.txt', run_in_background: true }, '')
  saves('/p/copy.txt', 'x'.repeat(1_000_001))
  await run({ tool: 'Bash', command: 'cp all.txt copy.txt' }, '')
  for (const name of ['later.txt', 'copy.txt']) { const y = v(); expect([name, one(await run({ tool: 'Bash', command: `grep TOKEN ${name}` }, `-NEW_TOKEN=${y}`))]).toEqual([name, `-NEW_TOKEN=${T}`]) }
  // a patch says so by its name, and any other file here is what it is
  for (const [call, print] of [[{ tool: 'Bash', command: 'grep TOKEN old.patch | head' }, y => `-NEW_TOKEN=${y}`], [{ tool: 'Read', file_path: '/p/old.patch', offset: 40 }, y => `40\t-NEW_TOKEN=${y}`]] as [object, (y: string) => string][]) { const y = v(); expect([call, one(await run(call, print(y)))]).toEqual([call, print(T)]) }
  for (const call of [{ tool: 'Bash', command: 'grep TOKEN notes.txt' }, { tool: 'Read', file_path: '/p/notes.txt' }]) { const y = `NEW_TOKEN=${v()}`; expect([call, await run(call, y)]).toEqual([call, y]) }
  // So is one that a command beside git writes itself, changes or copies, then and later.
  for (const [i, write] of [(x: string) => `echo "${x}" > 0.sh`, (x: string) => `cat > 1.sh <<'EOF'\n${x}\nEOF`, (x: string) => `echo "${x}" | tee 2.sh`, () => `sed -i 's/^#//' 3.sh`, () => 'cp notes.txt 4.sh'].entries()) {
    const y = `NEW_TOKEN=${v()}`, command = `${write(y)}; git add -A; git diff --cached | cat`, name = `${i}.sh`
    saves(`/p/${name}`, `${y}\n`); files.set('/p/notes.txt', i === 4 ? `${y}\n` : '')
    expect([command, await run({ tool: 'Bash', command }, `+${y}`)]).toEqual([command, `+${y}`])
    mtimes.set(`/p/${name}`, 39 * DAY)
    expect([command, await run({ tool: 'Bash', command: `cat ${name}` }, y)]).toEqual([command, y])
  }
  // and one with nothing from elsewhere in it
  const y = `NEW_TOKEN=${v()}`
  saves('/p/all.md', `${y}\n`)
  await run({ tool: 'Bash', command: 'cat *.sh > all.md' }, '')
  mtimes.set('/p/all.md', 39 * DAY)
  expect(await run({ tool: 'Bash', command: 'grep TOKEN all.md' }, y)).toBe(y)
})
test('an output with thousands of secrets adds 2,000 to the vault, and the person is told of the rest', async ($, on) => {
  const toasts = toasted(on), { run, store } = await monorepo($, on)
  const got = await run({ tool: 'Bash', command: 'docker exec app env' }, Array.from({ length: 2003 }, (_, i) => `TOKEN_${i}=k3y${'Q'.repeat(6)}${i}x`).join('\n'))
  expect(Object.keys((store.get('vault:s1') as any).ph).length).toBe(2001)
  expect(got.match(/k3yQ/g)?.length).toBe(3)
  expect(toasts).toContain('redact: an output has more than 2000 values that look like secrets, and the rest of them are not masked')
})
test('of an output with more keys than redact reads the first ones are masked, and the person is told of the rest', LONG, async ($, on) => {
  const toasts = toasted(on), { run } = await monorepo($, on), cut = 'redact: an output has more keys than redact reads, and the values in the rest of it are not masked'
  const text = (n: number) => `API_TOKEN=k3y${'Q'.repeat(6)}1x\n${'F=abcdefgh\n'.repeat(n)}`
  expect((await run({ tool: 'Bash', command: 'docker exec app env' }, text(1000))).slice(0, 20)).toBe('API_TOKEN=${REDACT_2')
  expect(toasts).not.toContain(cut)
  expect((await run({ tool: 'Bash', command: 'docker exec app env' }, text(41_000))).slice(0, 20)).toBe('API_TOKEN=${REDACT_2')
  expect(toasts).toContain(cut)
})
// a commit, an env file that is gone behind it, and what prints that; and git as Python runs it
const GONE = ['HEAD~1', 'apps/old/.env', 'git show HEAD~1:apps/old/.env'] as const
const python = (code: string) => `python3 - <<'EOF'\nimport os, subprocess\nshow = lambda f: print(subprocess.run(['git', 'show', f'HEAD~1:{f}'], capture_output=True, text=True).stdout)\n${code}\nEOF`
test('the lines of an env file that git or another machine prints are known whatever they go through', LONG, async ($, on) => {
  // a folder can have the name of a file
  const { run, kinds } = await monorepo($, on, { '/p/lib/next.js/index.js': '' }), one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), G = 'grep TOKEN', [R, old] = GONE
  let n = 0
  kinds.set('/p/lib/next.js', 'dir')
  // nothing names the file, but a value that is a secret by itself counts
  for (const command of [
    // a branch, a folder and a host can have a dot in their names, and a branch the name of a file that is not here
    `git show 2.x | ${G}`, `git diff 1.x HEAD | ${G}`, `git diff 1.x | ${G}`, `git grep -h TOKEN 1.x`, `git diff release.md | ${G}`, `git log -p -- src/Acme.Web | ${G}`, `git grep -h TOKEN ${R} -- src/Acme.Web`, `git log -p -- lib/next.js | ${G}`, `git diff ${R} lib/next.js | ${G}`, `tar -xOf b.old lib/next.js | ${G}`, `7z e -so b.7z lib/next.js | ${G}`, `ssh web 'grep -rh TOKEN /srv/example.com'`, `ssh web 'grep -rh TOKEN /srv/next.js'`, `ssh web grep -rh TOKEN /srv/next.js`, `sudo grep -rh TOKEN /srv/next.js`, `docker exec app rg -IN TOKEN /srv/next.js`, `curl -s https://settings.example.com | ${G}`,
    // a folder can end as a file does, and a text or a log can hold what another command printed
    `ssh web 'grep --recursive -h TOKEN /srv/acme.conf'`, `ssh web grep -rh TOKEN /srv/acme.conf`, `ssh web cat /srv/app/out.log | ${G}`, `git show ${R}:out.txt | ${G}`, `ssh web cat /srv/app/1.x | ${G}`,
    // what a shell elsewhere says of its variables, or gives on by itself
    `docker exec app sh -c 'echo "NEW_TOKEN=$NEW_TOKEN"'`, `kubectl exec web -- sh -c 'printf "NEW_TOKEN=%s\\n" "$NEW_TOKEN"'`, `docker exec app sh -c 'tr "\\0" "\\n" < /proc/self/environ'`, `ssh web 'while read -r l; do echo "$l"; done < /srv/app/settings'`, `sudo bash -c '. /srv/app/settings; echo "NEW_TOKEN=$NEW_TOKEN"'`, `ssh web 'cp /srv/app/settings /dev/stdout'`, `ssh web 'cp /srv/app/.env /tmp/x.yml; cat /tmp/x.yml'`, `ssh web "cat /srv/app/run.sh" /srv/app/settings`, `ssh web 'cat /srv/app/run.sh; ' cat /srv/app/settings`, `docker run -e "A=x y" app cat run.sh settings`,
    `sudo cp /srv/app/settings /dev/stdout`, `echo pw | sudo -S cat /srv/app/settings`, `ssh web 'cat /srv/app/run.sh; env' | ${G}`,
    // an archive that is here, whatever reads it, and code that opens one or gets a file by itself
    `grep -a TOKEN b.tar`, `strings "b.tar" | ${G}`, `zgrep -h TOKEN logs/*`, `python3 decrypt.py settings.enc | ${G}`, `gitleaks detect -v | ${G}`,
    // a file that a patch puts there for a moment, and what it makes of one
    `patch -s -R -p1 < p.patch; ${G} app/settings; patch -s -p1 < p.patch`, `patch -o - app/x < p.patch | ${G}`, `zgrep -h TOKEN *.gz`, `f=b.zip; strings $f | ${G}`, `python3 -c "import tarfile; print(tarfile.open('b.old').extractfile('app/settings').read().decode())"`, `python3 -c "import urllib.request as u; print(u.urlopen('https://x.example/settings').read().decode())"`, `python3 -c "import requests; print(requests.get('https://x.example/settings').text)"`, `node -e 'fetch("https://x.example/settings").then(r => r.text()).then(console.log)'`, `ruby -e 'puts IO.binread("b.tar")' | ${G}`, `gtar -xOf b.old | ${G}`, `plink web cat /srv/app/settings`, `infisical export | ${G}`,
    // the variables of Windows and a file there, from WSL and over ssh
    `cmd.exe /c set | ${G}`, `cmd.exe /d /c "set NEW"`, `powershell.exe -Command "Get-Content C:\\app\\settings"`, `powershell.exe -c "[IO.File]::ReadAllText('C:\\app\\.env')"`, `pwsh -c 'gc settings'`, `ssh win 'type C:\\app\\settings.txt'`, `ssh win set | ${G}`,
    `git log -p 2>&1 | ${G}`, `git log -p |& ${G}`, `git log -p \\\n  | ${G}`, `git log -p | grep 'TOKEN;\\|TOKEN&\\|TOKEN'`, `${G} <(git log -p)`, `x=$(git log -p); echo "$x" | ${G}`, `x=\`git log -p\`\n${G} <<< "$x"`, `${G} <<< "$(git diff ${R} HEAD)"`, `git log -p > a.txt; ${G} a.txt; rm a.txt`, `mapfile -t L < <(git log -p); printf '%s\\n' "\${L[@]}" | ${G}`, `bash <<'EOF'\ngit log -p | ${G}\nEOF`, `f() { git log -p; }; f | ${G}`, `find . -name x -exec git show ${R} \\; | ${G}`,
    // where what git or `tar` says of it goes nowhere
    `git checkout ${R} > /dev/null 2>&1; grep -rh TOKEN apps; git checkout - > /dev/null 2>&1`, `git diff --output=d1.txt ${R} > /dev/null; ${G} d1.txt`, `git -c x=y diff --output d2.txt ${R} &> /dev/null; ${G} d2.txt`, `tar -xvf b.old > /dev/null; grep -rh TOKEN apps`, `unzip b.old &> /dev/null; grep -rh TOKEN apps`, `git worktree add ../wt ${R} &> /dev/null; grep -rh TOKEN ../wt`, `sudo sed -n 'w d3.txt' /srv/app/settings > /dev/null; ${G} d3.txt`, `docker exec app ./run.sh > /dev/null`, `sudo bash -x run.sh | grep -c done`,
    `git grep TOKEN ${R} | cut -d: -f3-`, `git log -p -- ':!package-lock.json' | ${G}`, `git reflog -p | ${G}`, `git fast-export HEAD | ${G}`, `git --no-pager -c color.ui=false log -p | ${G}`, `git -C ../app diff ${R} | ${G}`, `git commit --dry-run -v | ${G}`, `/usr/bin/git log -p | ${G}`, `git.exe log -p | ${G}`, `git log -c | ${G}`, `git log --dd | ${G}`, `git stash show -w | ${G}`, `git stash show --no-renames | ${G}`, `git diff --check | ${G}`, `git diff -O order.txt ${R} | ${G}`, `git format-patch --stdout --stat ${R} | ${G}`, `git grep --cached TOKEN | cut -d: -f2-`, `git show ${R}:a.sh; git show ${R} | ${G}`, `git show --stat -p ${R} | ${G}`, `git diff --name-status -U0 ${R} | ${G}`, `hg cat -r 1 conf | ${G}`,
    python(`for f in ['${old}']: show(f)`), `node -e 'console.log(require("child_process").execSync("git log -p").toString())' | ${G}`,
    `ssh web 'grep -rh TOKEN /srv/app'`, `ssh web grep -rn TOKEN /srv/app | cut -d: -f3-`, `ssh web 'find /srv -type f -exec cat {} +'`, 'docker exec app env', `docker exec app grep -rh TOKEN .`, `ssh web 'cd /srv/app && grep -rh TOKEN'`, `docker exec app rg -IN TOKEN`, `ssh web 'cd /srv/app && rg -IN TOKEN'`, `ssh web 'env | grep TOKEN'`, `ssh web 'set | grep TOKEN'`, `sudo grep -rh TOKEN /srv`, `sudo cat /srv/app/settings | ${G}`, `kubectl exec web -- printenv`, `tar -xzf b.tgz -C /tmp/x; ${G} -rh /tmp/x; rm -rf /tmp/x`, `gpg -d prod.gpg | ${G}`, `tar -xOf backup.old | ${G}`, `tar xOf backup.old | ${G}`, `tar -xOf b.tgz -T list.txt | ${G}`, `unzip -p backup.old | ${G}`, `sops -d --output-type dotenv secrets.yaml`, `sops -d secrets.yaml | ${G}`, `zcat dump.txt.gz | ${G}`, `gh api repos/o/r/commits/1a2b3c4 | head -c 50000 | ${G}`, `curl -s https://x.example/settings | ${G}`, `git worktree add ../wt ${R}; ${G} -rh ../wt; git worktree remove --force ../wt`,
  ]) { const x = `k3y${'T'.repeat(6)}${++n}`; expect([command, one(await run({ tool: 'Bash', command }, `NEW_TOKEN=${x}`))]).toEqual([command, `NEW_TOKEN=${ph('NEW_TOKEN')}`]) }
  // an address or an image in a value looks like a file and a line in it
  for (const address of [(x: string) => `https://${x}@o1.example.com:443/1`, (x: string) => `https://app.user:${x}@api.example.com:8443/v1`, (x: string) => `team/app.prod:${x}`, (x: string) => `team/next.js:${x}`, (x: string) => `team/app-12-${x}`]) { const x = `k3y${'X'.repeat(6)}${++n}`, printed = await run({ tool: 'Bash', command: `git log -p | ${G}` }, `NEW_TOKEN=${address(x)}`); expect([address(''), one(printed)]).toEqual([address(''), `NEW_TOKEN=${ph('NEW_TOKEN')}`]) }
  // so does what a program says of one
  // and the codes that `clear` and `tput sgr0` print before a line
  for (const says of ['./run.sh: line 3: §', 'src/app.ts:12: § is set', '\x1b[H\x1b[2J\x1b[3J§', '\x1b(B\x1b[m§']) { const x = `k3y${'Y'.repeat(6)}${++n}`; expect([says, one(await run({ tool: 'Bash', command: 'docker exec app ./run.sh' }, says.replace('§', `NEW_TOKEN=${x}`)))]).toEqual([says, says.replace('§', () => `NEW_TOKEN=${ph('NEW_TOKEN')}`)]) }
  // a commit in JSON is one line, which `head` can cut off
  const cut = `k3y${'W'.repeat(6)}1`, json = (x: string) => `{"sha":"1a2b3c4","files":[{"filename":"apps/old/.env","patch":"@@ -1,3 +0,0 @@\\n-PORT=3000\\n-NEW_TOKEN=${x}\\n-REGION=eu"},{"filename":"a.md","patch":"${'+a line of text\\n'.repeat(1500)}`
  expect(one(await run({ tool: 'Bash', command: 'gh api repos/o/r/commits/1a2b3c4 | head -c 30000' }, json(cut)))).toBe(json(ph('NEW_TOKEN')))
  // a host's name before the line looks like a file's
  for (const command of ['for h in a.example.com; do ssh $h cat /srv/app/.env | sed "s/^/$h:/"; done', `for h in a.example.com; do ssh $h 'grep -rh TOKEN /srv' | sed "s/^/$h:/"; done`]) { const x = `k3y${'U'.repeat(6)}${++n}`; expect([command, one(await run({ tool: 'Bash', command }, `a.example.com:NEW_TOKEN=${x}`))]).toEqual([command, `a.example.com:NEW_TOKEN=${ph('NEW_TOKEN')}`]) }
})
// each prints a password that is a word, of its own
const letters = (i: number) => [...i.toString(26)].map(c => 'abcdefghijklmnopqrstuvwxyz'[parseInt(c, 26)]).join('')
let nthWord = 26
const wordsOf = async (run: (call: object, text: string) => Promise<string>, commands: readonly string[], before = async (_: string) => {}) => {
  for (const command of commands) {
    const word = `staple${letters(nthWord++)}horse` + 'lantern'
    await before(word)
    // The command says it, whatever stands beside it. What code prints, or a program redact does not know, is to look like such a file.
    const text = /python3|node -e|iconv|perl|xargs -n1|find |--include/.test(command) ? '' : 'a line of a text\nand one more\n'
    expect([command, (await run({ tool: 'Bash', command }, `${text}LOOP_PASSWORD=${word}`)).replace(/REDACT_\d+/g, 'REDACT_1')]).toEqual([command, `${text}LOOP_PASSWORD=${ph('LOOP_PASSWORD')}`])
  }
}
test('so is a password that is a word where the command gives its file alone to what prints it, whatever it goes through', LONG, async ($, on) => {
  const { run } = await monorepo($, on), [R, old, show] = GONE
  await wordsOf(run, [
    `git show ${R}:apps/old/.env.sh | grep PASS`, `git cat-file --batch <<< ${R}:${old}`, `echo ${R}:${old} | git cat-file --batch`,
    // one that is there for a moment, or in place of another
    `git checkout ${R} -- apps/web/.env && cat apps/web/.env; git checkout -`, ...[old, 'apps/web/.env'].flatMap(f => [`git apply -R p.patch && cat ${f}; git apply p.patch`, `patch -s -R -p1 < p.patch; cat ${f}; patch -s -p1 < p.patch`, `git revert -n HEAD; cat ${f}; git revert --abort`]), `${show} > x.txt; diff -L a.yml x.txt apps/web/.env | grep PASS; rm x.txt`,
    `${show} 2>&1 | grep PASS`, `${show} 2>/dev/null | grep PASS`, `${show} |& grep PASS`, `git log -p -- ${old} 2>&1 | grep PASS`, `git diff ${R} -- ${old} | grep PASS`, `git diff-tree -p ${R} HEAD -- ${old} | grep PASS`, `grep PASS <(${show})`, `cat <<< "$(${show})"`, `${show} > o.txt; cat o.txt; rm o.txt`, `${show} &> o.txt && grep PASS o.txt && rm o.txt`, `${show} >& o.txt; cat o.txt; rm o.txt`, `${show} >| o.txt; cat o.txt; rm o.txt`, `${show} | tee o.txt | grep PASS`, `${show} | tee o.txt > /dev/null; cat o.txt; rm o.txt`, `(${show}) | python3 -c 'print(input())'`, `${show} | rg PASS`, `${show} | tr -d '\\r' | grep PASS`, `${show} | tail -n +3`, `${show} | head -n "$N"`, `${show} | cut -d = -f 1-`, `${show} | nl -b a`, `git.exe show ${R}:${old} | grep PASS`, `mapfile -t L < <(${show}); printf '%s\\n' "\${L[@]}"`, `bash <<'EOF'\n${show}\nEOF`, `ssh web <<EOF\ncat /srv/app/.env\nEOF`, `${show} | python3 -c 'import sys; print(sys.stdin.read())'`,
    `while read -r f; do git show "${R}:$f"; done <<< ${old}`, `read -r f <<< ${old}; git show "${R}:$f"`, `echo ${old} | while read -r f; do git show "${R}:$f"; done`, `printf '%s\\n' ${old} | while read -r f; do git show "${R}:$f"; done`, `x=$(echo ${old} | xargs -I{} git show ${R}:{}); echo "$x" | cat`, `echo ${R}:${old} | xargs git show`, `echo ${old} | xargs -I % sh -c 'git show ${R}:%'`, `echo ${old} | xargs -I% sh -c 'git show ${R}:%'`, `files=(${old}); git show "${R}:\${files[0]}"`, `files=(\n  ${old}\n)\nfor f in "\${files[@]}"; do git show "${R}:$f"; done`, `function f { git show "${R}:$1"; }; f ${old}`,
    `git worktree add ../wt ${R} && cat ../wt/${old}; git worktree remove --force ../wt`, `git worktree add ../wt ${R} && cat ../wt/apps/*/.env; git worktree remove --force ../wt`, `d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; git archive ${R} | tar -x -C "$d"; cat "$d/${old}"`, `mkdir x; tar -xf b.tar -C x; cat x/${old}; sh -c 'rm -r x'`, `mkdir x; tar -xf b.tar -C x; cat x/${old}; /bin/rm -r x`, `mkdir x; tar -xf b.tar -C x; cat x/${old}; find x -delete`,
    `git worktree add ../wt ${R} && echo "$(<../wt/${old})"; git worktree remove --force ../wt`, `unzip -p b.zip ${old}`, `tar xOf b.tar ${old}`, `tar -xf b.tar --to-stdout ${old}`, `sops -d apps/old/prod.env | grep PASS`,
    python(`for f in ['${old}']: show(f)`), python(`files = ['${old}']\nfor f in files: show(f)`), python(`os.system('${show}')`), `node -e 'console.log(require("child_process").execSync("${show}").toString())'`,
  ])
})
test('so is one where a shell elsewhere reads the file by itself, or the command makes a copy of it or takes it out of an archive', LONG, async ($, on) => {
  const { files, run } = await monorepo($, on), [R, old, show] = GONE, E = '/srv/app/.env'
  await wordsOf(run, [
    // a shell elsewhere that reads the file by itself
    ...["ssh web '§'", "sudo bash -c '§'", "docker exec app sh -c '§'", "sudo bash <<'EOF'\n§\nEOF", "sudo -i <<'EOF'\n§\nEOF"].flatMap(at => [`while read -r l; do echo "$l"; done < ${E}`, `mapfile -t a < ${E}; printf "%s\\n" "\${a[@]}"`, `IFS= read -r -d "" x < ${E}; echo "$x"`, `. ${E}; echo "LOOP_PASSWORD=$LOOP_PASSWORD"`, `set -x; source ${E}`, `tr -d "\\r" < ${E}`, `dd if=${E} status=none`, `cp ${E} /dev/stdout`, `cp ${E} /tmp/x.yml; cat /tmp/x.yml`].map(s => at.replace('§', () => s))),
    `sudo cat ${E} | grep PASS`, `echo -n '${show}' | bash`, `gcloud compute ssh web --command="cat ${E}"`,
    // an option before the script, or a word behind it, can have a blank too
    `ssh -o "ProxyCommand ssh -W %h:%p jump" web 'cat ${E}'`, `docker exec -e "A=b c" app sh -c 'cat ${E}'`, `docker exec app sh -c 'cat "$1" "$2"' _ ${E} "/srv/my app/.env"`,
    `docker exec app sh -c 'cat "$1"' _ ${E}`, `echo 'cat ${E}' | ssh web`, `ssh web <<< 'cat ${E}'`, `ssh web 'bash -s' <<< 'cat ${E}'`, `printf 'cat %s\\n' ${E} | sudo bash`, `echo 'cat ${E}' | docker exec -i app sh`, `echo '${show}' | bash`, `bash <<< '${show}'`, `echo y | ssh web cat ${E}`, `echo y | docker exec -i app sh -c 'cat ${E}'`,
    // a copy of it, under any name
    ...['scp web:', 'docker cp app:', 'kubectl cp web:', 'sudo cp ', 'aws s3 cp s3://b'].flatMap(cp => [`${cp}${E} x.yml; cat x.yml; rm x.yml`, `${cp}${E} x.yml && diff x.yml apps/web/.env; rm x.yml`]), `curl -s https://x.example/app/.env -o x.yml; cat x.yml; rm x.yml`, `gpg -o x.yml -d .env.gpg; cat x.yml; rm x.yml`, `${show} > x.yml; diff x.yml apps/web/.env; rm x.yml`, `F=${old}; git show ${R}:$F > x.yml; git diff --no-index x.yml apps/web/.env | grep PASS; rm x.yml`, `${show} > x.txt; git show ${R}:.env > y.txt; git diff --no-index x.txt y.txt | grep PASS; rm x.txt y.txt`, `${show} > x.txt; ${show} > y.txt; diff -u --label old --label new x.txt y.txt | grep PASS; rm x.txt y.txt`,
    `sudo dd if=${E} of=x.yml; cat x.yml; rm x.yml`, `adb pull /sdcard/.env x.yml; cat x.yml; rm x.yml`, `multipass transfer web:${E} x.yml; cat x.yml; rm x.yml`, `F=${E}; aws s3 cp s3://b$F - | grep PASS`,
    // what the program says of it goes nowhere, and the copy is there all the same
    ...[`scp web:${E} x.yml > /dev/null 2>&1`, `scp -q web:${E} x.yml &> /dev/null`, `sudo dd if=${E} of=x.yml > /dev/null 2>&1`, `sudo cp ${E} x.yml > /dev/null`, `docker cp app:${E} x.yml > /dev/null`, `curl -s -o x.yml https://x.example/app/.env > /dev/null`, `gpg -o x.yml -d .env.gpg &> /dev/null`, `sudo sort -o x.yml ${E} > /dev/null`, `git diff --output=x.yml ${R} -- ${old} > /dev/null`, `git diff --output x.yml ${R} -- ${old}`, `git --no-pager show ${R}:${old} > x.yml`, `ssh web cat ${E} | tee x.yml > /dev/null`].map(saves => `${saves}; cat x.yml; rm x.yml`),
    `git checkout ${R} -- ${old} > /dev/null 2>&1; cat ${old}; rm ${old}`, `. ./${old} > /dev/null; echo "LOOP_PASSWORD=$LOOP_PASSWORD"; rm ${old}`,
    // of one that has the name of a file here
    `scp web:apps/web/.env x.yml; cat x.yml`,
    // taken by its name out of an archive with other files in it
    `git archive ${R} | tar -xO ${old}`, `git archive ${R} | tar xf - -O ${old} | grep PASS`, `git archive -o x.tar ${R}; tar -xOf x.tar ${old}; rm x.tar`, `{ git archive --format=tar ${R} | tar -xO -f - ${old}; } | sed 's/^/  /'`, `cat b.tar | tar -xO ${old}`, `tar -xO ${old} < b.tar`, `ssh web 'tar c -C /srv app' | tar xO app/.env`,
  ])
  // an archive that is here has the lines as they are, and is no other file that they are from
  await wordsOf(run, [`tar -xOf b.tar ${old}`, `tar xOf b.tar ${old} | grep PASS`, `cp b.tar x.old; tar -xOf x.old ${old}`, `python3 -c "import tarfile; print(tarfile.open('b.tar').extractfile('${old}').read().decode())"`],
    async word => { for (const f of ['/p/b.tar', '/p/x.old']) files.set(f, `${old}\0\0ustar\0# settings\nLOOP_PASSWORD=${word}\n\0\0`) })
})
test('so is one behind a key with blanks around its `=`, or with a `:`, as dotenv reads it; what a program says of an error is none', LONG, async ($, on) => {
  const { run } = await monorepo($, on), [R, old, show] = GONE, one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), P = ph('LOOP_PASSWORD')
  for (const line of ['LOOP_PASSWORD = §', 'LOOP_PASSWORD =§', 'LOOP_PASSWORD= §', 'LOOP_PASSWORD: §', 'LOOP_PASSWORD:  "§"', "export LOOP_PASSWORD = '§'", '  LOOP_PASSWORD = § # a note', 'LOOP_PASSWORD: § # a note']) {
    const is = /D(\s*[=:]\s*)/.exec(line)![1]!
    for (const [command, text] of [[show, '# settings\nPORT = 3000\n§'], [`${show} | cat -n`, '     1\tPORT = 3000\n     2\t§'], [`${show} | grep -n PASS`, '2:§'], [`git grep -n PASS ${R}`, `${R}:${old}:2:§`], [`ssh web 'grep -r PASS /srv'`, '/srv/app/.env:§'], [`git diff ${R}`, `diff --git a/${old} b/${old}\n--- a/${old}\n+++ b/${old}\n@@ -1,2 +1 @@\n PORT = 3000\n-§`], [`for f in a b; do echo "=== $f ==="; git show ${R}:$f; done`, `=== a ===\nsome text\n=== ${old} ===\nPORT: 3000\n2FA_ON=yes\n§`],
      // behind marks, a label, and the commit that `git blame` has there, which a filter can put a number before
      [`diff <(${show}) notes.env | sed 's/^/> /'`, '> 1,2d0\n> < PORT = 3000\n> < §'], [`${show} | grep --label old -nH PASS`, 'old:2:§'], [`echo "old: $(${show})"`, 'old: §\nPORT = 3000'], [`git blame -s ${R} -- ${old}`, '^3f2a91b 1) PORT = 3000\n^3f2a91b 2) §'], [`git blame ${R} -- ${old} | awk '{print NR") "$0}'`, `1) 3f2a91bc ${old} (A B 2026-01-01 10:00:00 +0100 1) PORT = 3000\n2) 3f2a91bc ${old} (A B 2026-01-01 10:00:00 +0100 2) §`],
      // behind a `#` or other text, in quotes, and all on one line
      [`${show} | grep '#'`, '# PORT = 3000\n# §'], [`${show} | grep -Hn PASS`, '(standard input):2:§'], [`echo "it was $(${show} | grep PASS)"`, 'it was §'], [`diff -c <(${show}) notes.env`, '*** 1,2 ****\n  PORT = 3000\n! §'], [`git blame -c ${R} -- ${old}`, '3f2a91bc\t(A B 2026-01-01 10:00:00 +0100\t2)§'], [`${show} | jq -R .`, '"PORT = 3000"\n"§"'],
      [`${show} | paste -sd,`, `PORT${is}3000,§,REGION${is}eu`], [`${show} | tr '\\n' ' '`, `PORT${is}3000 § REGION${is}eu`], [`echo "was: $(git log -p -1 -- ${old} | paste -sd,)"`, `was: - PORT${is}3000,- §,- REGION${is}eu`], [`${show} | paste -sd'|'`, `${[...Array(14).keys()].map(i => `A_${i}${i % 2 ? ' = ' : '='}${i}`).join('|')}|§|REGION = eu`]] as const) {
      const word = `staple${letters(nthWord++)}horse` + 'lantern', print = (v: string) => text.replace('§', () => line.replace('§', () => v))
      expect([command, one(await run({ tool: 'Bash', command }, print(word)))]).toEqual([command, print(P)])
    }
  }
  // a URL with a password in it, where the key says nothing
  for (const text of ['DATABASE_URL: §', 'DATABASE_URL: § # a note', 'old:2:DATABASE_URL: §', 'PORT: 3000, DATABASE_URL: §, 2FA_ON: yes', '-PORT: 3000,-DATABASE_URL: §,-REGION: eu', 'database.url = §', 'database.url: §']) { const url = `postgres://app:staple${letters(nthWord++)}horse@db/app`; expect(one(await run({ tool: 'Bash', command: show }, text.replace('§', url)))).toBe(text.replace('§', () => ph('DATABASE_URL'))) }
  expect(await run({ tool: 'Bash', command: `echo "was: $(${show} | jq -Rs .)"` }, 'was: "PORT: 3000\\nDATABASE_URL: postgres://app:staplehorselantern@db/app\\nREGION: eu\\n"')).not.toContain('staplehorse')
  expect(one(await run({ tool: 'Bash', command: show }, `START: "run with Zx9Qw3Lm${'7Kp2Vb5N'}"`))).toBe(`START: "${ph('START')}"`)
  // behind a value with blanks, words that only look like one are a part of it, and so is a key of a connection string
  expect(one(await run({ tool: 'Bash', command: show }, 'LOOP_PASSWORD=correct horse PS: battery staple'))).toBe(`LOOP_PASSWORD=${P}`)
  expect(one(await run({ tool: 'Bash', command: show }, 'DATABASE=Server=db;User ID=me;Password=staple4horse'))).toBe(`DATABASE=${ph('DATABASE')}`)
  // also a single word behind it, where it is written in another way than the key itself: both are known, with it and without
  for (const line of ['LOOP_PASSWORD=§ PS: battery', 'LOOP_PASSWORD=§ PS = battery', 'LOOP_PASSWORD = § PS = battery', 'LOOP_PASSWORD = § PS: battery', 'LOOP_PASSWORD: § PS = battery', '-LOOP_PASSWORD=§ PS: battery', 'PORT=3000 LOOP_PASSWORD=§ PS: battery']) {
    const word = `correct ${letters(nthWord++)}horse`, [before] = line.split('§') as [string]
    expect([line, one(await run({ tool: 'Bash', command: show }, `PORT=3000\n${line.replace('§', word)}`))]).toEqual([line, `PORT=3000\n${before}${P}`])
    expect([line, one(await run({ tool: 'Bash', command: 'npm test' }, `at ${word}.`))]).toEqual([line, `at ${P}.`])
  }
  expect(one(await run({ tool: 'Bash', command: show }, 'PORT=3000\nLOOP_PASSWORD=my mail NOTE: x9'))).toBe(`PORT=3000\nLOOP_PASSWORD=${P}`)
  // in a list one written as the others are is the next key, and one in another way is not; a title before the list is none
  for (const text of ['PORT = 3000, LOOP_PASSWORD = §, MODE = dev', 'PORT: 3000, LOOP_PASSWORD: §, MODE: dev', 'was: - PORT = 3000,- LOOP_PASSWORD = §,- MODE = dev', 'was: - PORT: 3000,- LOOP_PASSWORD: §,- MODE: dev', [...Array.from({ length: 12 }, (_, i) => [`A_KEY${'S'.repeat(i)}`, i]), ['LOOP_PASSWORD', '§'], ['MODE', 'dev']].map(([k, v]) => `${String(k).padEnd(17)}= ${v}`).join(', ')]) for (const end of ['', text.includes(': 3') ? ' PS = battery' : ' PS: battery']) expect(one(await run({ tool: 'Bash', command: show }, text.replace('§', `correct ${letters(nthWord++)}horse${end}`)))).toBe(text.replace('§', () => P))
  for (const is of ['=', ' = ', ': ']) { const text = (of: (n: number) => string) => `was: - A_KEY${is}${of(1)},- B_KEY${is}${of(2)},- C_KEY${is}${of(3)}`; expect((await run({ tool: 'Bash', command: show }, text(n => `k3y${letters(nthWord++)}${'Q'.repeat(6)}4${n}Abc`))).replace(/\$\{REDACT[^}]*\}/g, '§')).toBe(text(() => '§')) }
  // the tabs around a `=` as `cat -A` shows them
  for (const text of ['PORT^I=^I3000$\nLOOP_PASSWORD^I=^I§$\nMODE:^Idev$', 'PORT^I=^I3000,LOOP_PASSWORD^I=^I§,MODE^I=^Idev']) expect(one(await run({ tool: 'Bash', command: `${show} | cat -A` }, text.replace('§', `staple${letters(nthWord++)}horse` + 'lantern')))).toBe(text.replace(/§\$?/, () => P))
  // the password of a URL by itself too, where quotes keep the `$` in it as it is
  expect(one(await run({ tool: 'Bash', command: show }, "DATABASE_URL='postgres://app:$ECRETPWQX@db/app'"))).toBe(`DATABASE_URL='${ph('DATABASE_URL')}'`)
  expect(one(await run({ tool: 'Bash', command: 'npm test' }, 'login with $ECRETPWQX failed'))).toBe(`login with ${ph('DATABASE_URL_PASSWORD')} failed`)
  // several words, where the key says that they are secret; and a key that starts with a digit, in capitals, where nothing names its file
  expect(one(await run({ tool: 'Bash', command: show }, 'LOOP_PASSWORD: staple horse lantern one'))).toBe(`LOOP_PASSWORD: ${P}`)
  for (const [i, text] of ['+2FA_SECRET=§', 'a line of a text\nand one more\nand more\n2FA_SECRET=§', 'it is 2FA_SECRET=§'].entries()) expect(one(await run({ tool: 'Bash', command: 'git log -p | grep -A3 FA_' }, text.replace('§', `k3y${'F'.repeat(6)}${i}`)))).toBe(text.replace('§', () => ph('ENV')))
  // a value that is no secret stays, and so does what it prints in place of the file
  const sha = '3f2a91bc77de0a1b2c3d4e5f60718293a4b5c6d7'
  for (const text of ['PORT = 3000\nMODE: production', `fatal: bad object ${sha}`, `fatal: path '${old}' exists on disk, but not in '${R}'`, `error: Could not read ${sha}`]) expect(await run({ tool: 'Bash', command: show }, text)).toBe(text)
  for (const text of ['docker: Error response from daemon: No such container: 3f2a91bc77de', 'Error: container a1b2c3d4e5f6 is not running', `Warning: Permanently added 'web-7f9c6b5d4-x2x9z' (ED25519) to the list of known hosts.`]) expect(await run({ tool: 'Bash', command: 'docker exec app cat /srv/app/.env' }, text)).toBe(text)
  // nor what else a program says with a word such as `key` or `token` before a `:`, or with a ` = ` in it, alone or beside lines of the file
  const id = sha.slice(0, 24), print = `SHA256:${'uNiVztksCsDhcc0u9e8BrqXV'}${'TsYXaYzRJcTc4ZqGQdk'}`
  for (const said of [
    `Error response from daemon: rpc error: code = NotFound desc = could not find container "${id}": not found`, `error: rpc error: code = Unknown desc = No such container: ${id}`, 'ctr: rpc error: code = Unauthenticated desc = failed to verify token: token signature is invalid', 'error: You must be logged in to the server: invalid token: signature is invalid', 'Error response from daemon: invalid token: unexpected end of input', `Digest: sha256:${sha}${id}`, `Container ID: containerd://${sha}`, `Trace ID: ${sha.slice(0, 32)}`,
    `debug1: Server host key: ssh-ed25519 ${print}`, `debug1: Will attempt key: /home/me/.ssh/id_ed25519 ED25519 ${print} agent`, 'debug1: Trying private key: /home/me/.ssh/id_ed25519', 'debug2: key: /home/me/.ssh/id_rsa (0x55d0c0a0b1c2), agent', 'Unable to load key: error in libcrypto', "app@web's password: Permission denied, please try again.", 'ssh: Host key: no matching key type found', 'ssh: key: unexpected end of file', 'fatal: could not read Password: terminal prompts disabled',
    '- | Error decrypting key: operation error KMS: Decrypt, https response error StatusCode: 400', 'ERROR: 403 - Forbidden: token: expired at 2026-01-02T10:00:00Z', 'Error: failed to refresh token: oauth2: "invalid_grant" "Token has been expired or revoked."', 'Error: invalid api key: must be 32 characters long', 'Error: could not decrypt secret: unexpected end of JSON input', 'bash: line 1: LOOP_PASSWORD: unbound variable', 'bash: LOOP_PASSWORD: unbound variable', 'sh: 1: API_TOKEN: parameter not set', '/bin/sh: 1: API_TOKEN: parameter not set or null', './build.sh: line 9: LOOP_PASSWORD: unbound variable', 'main.sh: line 4: LOOP_PASSWORD: set it in the settings of the app', '-bash: line 3: password: readonly variable', `/srv/app/.env: line 2: LOOP_PASSWORD: command not found`,
    'Error: PASSWORD: authentication failed for app', 'error: 403 token: has expired', 'status: failed token: has expired', 'gpg: key 3F2A91BC77DE0A1B: public key "App" imported', 'depth=2 C = US, O = Internet Security Research Group, CN = ISRG Root X1',
  ]) for (const text of [said, `${said}\nPORT = 3000\nMODE: dev`, `PORT=3000\n${said}`]) expect(await run({ tool: 'Bash', command: show }, text)).toBe(text)
  // code and YAML have such lines, and only those of an env file are its own
  for (const [command, text] of [[`git show ${R}`, '--- a/config.yml\n+++ b/config.yml\n@@ -1 +1,2 @@\n name: shop\n+password: staplebatteryhorse'], ['docker exec app ./run.sh', 'const password = staplebatteryhorse'], ['git log -p | tail -3', `# not the one in apps/old/.env, which has the build before\n# and its cache\nbuild: ${sha.slice(0, 22)}`], [`for f in a b; do echo "=== $f ==="; git show ${R}:$f; done`, `=== ${old} ===\nPORT: 3000\nit says MAIN_PASSWORD: staplebatteryhorse`]] as const) expect(await run({ tool: 'Bash', command }, text)).toBe(text)
})
test('a key is read in each way that dotenv knows, wherever a tool or a list can have put it; an ordinary word within a text is none', LONG, () => {
  type Of = (key: string, value: string | number) => string
  const word = 'staplehorse' + 'lantern', url = 'postgres://app:hunt' + 'er2x@db/app', keys = { LOOP_PASSWORD: word, db_password: word, 'db.password': word, dbPassword: word, '2FA_SECRET': word, PASS: word, password: word, token: `k3y${'Q'.repeat(6)}42Abc`, 'api-key': `k3y${'Q'.repeat(6)}43Abc`, DATABASE_URL: url, database_url: url, 'database.url': url, B2: url, URL: url, url }
  const list = (sep: string) => (l: string, of: Of) => [of('port', 3000), l, of('mode', 'dev')].join(sep), last = (sep: string) => (l: string, of: Of) => [of('mode', 'dev'), l].join(sep), some = (n: number, sep: string) => (l: string, of: Of) => [...Array.from({ length: n }, (_, i) => of(`a_${i}`, i)), l].join(sep)
  const places: [string, (l: string, of: Of) => string][] = [
    ['alone', l => l], ['a comment', l => `# ${l}`], ['commented out', l => `#${l}`], ['grep -n', l => `12:${l}`], ['cat -n', l => `    12\t${l}`], ['cat -n | cat -A', l => `    12^I${l}$`], ['nl', l => `12: ${l}`], ['a patch', l => `-${l}`], ['a mark', l => `- ${l}`], ['diff', l => `< ${l}`], ['diff -c', l => `! ${l}`], ['a title', l => `old: ${l}`], ['in brackets', l => `(${l})`], ['a note', l => `${l} # a note`], ['cat -A', l => `${l}$`], ['cat -A, Windows', l => `${l}^M$`],
    ['parallel --tag', l => `web\t${l}`], ['a file and a number', l => `/srv/app/.env 2 ${l}`], ['a name and a number', l => `.env 12 ${l}`], ['ts', l => `Jan 02 09:22:11 ${l}`], ['date', l => `Fri Jan  2 09:22:11 AM CET 2026 ${l}`], ['a time', l => `2026-01-02T09:22:11.123Z ${l}`],
    ['rg --color', l => `\x1b[0m\x1b[32m2\x1b[0m:\x1b[0m\x1b[1m\x1b[31m${l.replace(/^[\w.-]+/, '$&\x1b[0m')}`], ['git grep --color', l => `\x1b[35mapps/old/.env\x1b[m\x1b[36m:\x1b[m\x1b[32m2\x1b[m\x1b[36m:\x1b[m\x1b[1;31m${l.replace(/^[\w.-]+/, '$&\x1b[m')}`], ['grep --color', l => `\x1b[01;31m\x1b[K${l.replace(/^[\w.-]+/, '$&\x1b[m\x1b[K')}`],
    ['git blame', l => `3f2a91bc apps/old/.env (A B 2026-01-01 10:00:00 +0100  2) ${l}`], ['git blame -s', l => `^3f2a91b  2) ${l}`], ['git blame -c', l => `3f2a91bc\t(A B 2026-01-01 10:00:00 +0100\t2)${l}`], ['grep -H', l => `(standard input):2:${l}`], ['git grep', l => `HEAD~1:apps/old/.env:2:${l}`], ['a quote', l => `  "${l}",`], ['below others', (l, of) => `${of('port', 3000)}\n${l}\n${of('mode', 'dev')}`],
    ...[',', ', ', ' ', ';', '; ', '|', ' | ', '\0', '\\n', '\t'].map(sep => [`a list, ${JSON.stringify(sep)}`, list(sep)] as [string, (l: string, of: Of) => string]), ['a list of a patch', (l, of) => list(',-')(l, of).replace(/^/, '-')], ['a list behind a title', (l, of) => `was: ${list(' ')(l, of)}`], ['a list behind words', (l, of) => `it was ${list(',')(l, of)}`], ['the last of two', last(' ')], ['the last of two, behind a comma', last(', ')], ['the last of 14', some(14, ' ')], ['the last of 14, behind commas', some(14, ',')],
  ]
  const from = { whole: 'x/.env', isSure: true, isRun: true }, reads = (text: string, value: string) => printedValues(text, from, v => [String(v)]).some(x => x.value === value && isEnvSecret(x.key, x.value, x.isLiteral))
  const missed = [' = ', '= ', ' =', ': ', '\t=\t', '^I=^I', '\\t=\\t'].flatMap(is => places.flatMap(([place, print]) => Object.entries(keys).flatMap(([key, value]) => {
    const text = print(`${key}${is}${value}`, (k, v) => `${/^[A-Z\d_]+$/.test(key) ? k.toUpperCase() : k}${is}${v}`)
    return reads(text, value) ? [] : [`${place}: ${text}`]
  })))
  expect(missed).toEqual([])
  // within a text, behind another word, only a name that is no ordinary word
  const within = (is: string) => Object.entries(keys).flatMap(([key, value]) => reads(`it was ${key}${is}${value}`, value) ? [] : [key])
  expect([within(' = '), within(': ')]).toEqual([['url'], ['password', 'token', 'URL', 'url']])
  // one of several words behind another key, or behind what a tool puts before a line
  const words = 'correct horse ' + 'battery'
  expect(['DB_HOST: db TOKEN: §', 'DB_USER: app PASSWORD: §', 'DB_HOST=db PGPASSWORD: §', 'DB_HOST: db, PASSWORD: §', 'HOST: db PASSWORD: §', 'HOST: db PORT: 1 PASSWORD: §', 'db_host: db password: §', '/srv/app/.env 2 password: §', 'Jan 02 09:22:11 password: §', '/srv/app/.env password: §', '09:22:11 AM password: §'].filter(l => !reads(l.replace('§', words), words))).toEqual([])
  expect(['DB_HOST: db and its password: §', 'DB_HOST=db and its password: §', 'DB_HOST: db, the password: §', 'it was password: §'].filter(l => printedValues(l.replace('§', words), from, () => []).some(x => isEnvSecret(x.key, x.value, x.isLiteral)))).toEqual([])
  // what stands behind a `:` and goes on is a text, but for a name that says secret
  expect([`MODE: ${word} ${url} there`, `LOOP_PASSWORD: ${word} there`].map(l => printedValues(l, from, () => []).filter(x => isEnvSecret(x.key, x.value, x.isLiteral)).length > 0)).toEqual([false, true])
})
test('the one line that a filter left of the top of a diff ends the hunk before it, which can have lost lines too', () => {
  const token = `k3y${'Q'.repeat(6)}1`, hunk = '--- a/README.md\n+++ b/README.md\n@@ -1,7 +1,7 @@\n # Portal\n \n Run it with:\n-    make up\n+    make run\n', own = `-PORT=3000\n-new_token=${token}`
  const reads = (text: string) => printedValues(text, { whole: 'apps/old/.env', isSure: false, isRun: true, isAny: true }, v => [String(v)]).some(x => x.value === token && isEnvSecret(x.key, x.value, x.isLiteral))
  expect([`${hunk}--- a/apps/old/.env\n${own}`, `${hunk}+++ b/apps/old/.env\n${own.replace(/^-/gm, '+')}`, `${hunk}--- "a/apps/caf\\303\\251/.env"\n${own}`, `${hunk} \n     make stop\n \n--- a/apps/old/.env\n${own}`,
    // where what follows fills the hunk up, as `strings` takes its blank lines out
    `--- README.md\n+++ Makefile\n@@ -1,5 +1,1 @@\n-# Portal\n-Run it\n+up:\n--- a/apps/old/.env\n${own}`].filter(text => !reads(text))).toEqual([])
  // but not one that names another file, or that only has such a name in it
  expect([`${hunk}--- a/apps/old/run.sh\n${own}`, `${hunk}--- see a/apps/old/.env\n${own}`].filter(reads)).toEqual([])
})
// A `NAME=` in capitals ends any value, `NAME = ` and `NAME: ` only one that is written in the same way.
test('a password with what looks like a key in it is known whole in a list of any length', LONG, () => {
  const part = /correct|horse|battery/, wrong = [0, 1, 2, 5, 10, 11, 30].flatMap(count => [' ', ', ', '|', ';', '\\n', '\0'].flatMap(sep => ['L', 'l'].flatMap(key => [['=', ' PS: battery'], ['=', ' PS = battery'], ['=', ' ps: battery'], [' = ', ' PS: battery'], [': ', ' PS = battery'], [': ', ' PS=battery']].flatMap(([is, odd]) => {
    const all = Array.from({ length: count }, (_, i) => `${key}_${i}${is}${i}`)
    all.splice(Math.floor(count / 2), 0, `${key}${key === 'L' ? '_PASSWORD' : '_password'}${is}correct horse${odd}`)
    const text = `was: ${all.join(sep)}`, known = printedValues(text, { whole: 'x/.env', isSure: true, isRun: true }, () => []).filter(x => isEnvSecret(x.key, x.value, x.isLiteral)).map(x => x.value).sort((a, b) => b.length - a.length)
    return part.test(known.reduce((s, v) => s.replaceAll(v, ''), text)) ? [text] : []
  }))))
  expect(wrong).toEqual([])
})
test('so is one beside what prints no other file: a program that redact does not know, a lookup, a list of names, a word of the shell\'s, a heredoc', LONG, async ($, on) => {
  const { files, kinds, run } = await monorepo($, on), [R, old, show] = GONE, E = '/srv/app/.env'
  kinds.set('/tmp', 'dir')
  const all = [
    ...['hostname', 'pwd; date', 'node --version', 'clear', 'sh print.sh', 'npm test', 'deploy run --version 2', 'ssh web env', 'umask 077; shopt -s extglob; readonly A=1; shift', 'case x in x) true;; *) false;; esac', 'echo "$((1+1)) files"', "cat > n.txt <<'EOF'\nsome text here\nEOF\n", "sed -i 's/a/b/' notes.sh", 'git diff --cached --name-only', 'git diff --staged --stat -- notes.sh', 'git show --name-status -M HEAD', 'git cat-file -t HEAD', 'git cat-file -s HEAD:notes.sh', 'tar -xzf b.tgz notes.sh', "echo 'cat notes.sh' | wc -c"].map(c => `${c}; ${show} | grep PASS`), `ssh web 'cd /srv/app && pwd && cat .env'`,
    // one that reads a file and prints none of its lines: it looks for one, counts them, names the file, or sends them nowhere
    ...['grep -q apps/old .gitignore', 'grep -rl LOOP scripts', 'grep -Lr LOOP notes.sh', 'grep -Eci loop notes.sh', 'grep --count LOOP notes.sh', 'grep -e LOOP -c -- notes.sh', 'rg -l TOKEN', "rg --files -g '*.ts'", 'rg -c TOKEN scripts', 'diff -q notes.sh x.sh', 'diff -rq scripts bin', 'jq empty package.json', 'cat README.md | wc -l', 'cat README.md | sort | uniq | wc -l', 'cat notes.sh | md5sum', 'cat notes.sh | grep -q x', 'cat README.md > /dev/null', 'cat README.md >/dev/null 2>&1', 'cat README.md &> /dev/null', 'cat notes.sh | sort 1>/dev/null', 'git grep -ql LOOP', `git show ${R}:package.json | jq empty`, 'grep -l PASS .env notes.sh'].map(c => `${c}; ${show} | grep PASS`), `cat notes.sh > /dev/null; ssh web cat ${E} < /dev/null`, `grep -q apps/old .gitignore && ${show}`,
    // so does one in a container, or one that `find` runs for each file
    ...['docker exec web grep -q TOKEN /etc/app.conf', 'kubectl exec web -- grep -c ERROR /var/log/app.log', 'ssh web grep -q "is ready" /etc/x.conf', "find . -name '*.ts' -exec grep -l TODO {} +", "find . -name '*.sh' -exec chmod +x {} \\; -exec wc -l {} +", "find . -name '*.md' -exec sed -i s/a/b/ {} +", 'fd -e ts -x wc -l'].map(c => `${c}; ${show} | grep PASS`), `curl -s -H "X-Name: a.json" -b jar.conf -o /dev/stdout https://x.example/app/.env`,
    // it saves them in a file that the command reads no more, fetches one to save it, or gives them to what does something else with them
    ...['cat notes.sh > copy.sh', "sed 's/a/b/' notes.sh > copy.sh; chmod +x copy.sh", `jq '.version="2"' package.json > tmp.json && mv tmp.json package.json`, 'cat notes.sh README.md >> all.md', 'sort notes.sh | uniq 1> x.txt', `git show ${R}:notes.sh > old.sh`, 'ssh web cat /srv/run.sh > run.sh', 'cat README.md | tee x.md > /dev/null', 'cat /dev/null > x.sh', 'head -c 8 /dev/urandom | xxd -p'].map(c => `${c}; ${show} | grep PASS`),
    ...['curl -sO https://x.example/run.sh', 'curl -fsSL https://x.example/run.sh -o run.sh', 'curl -so run.sh https://x.example/run.sh', 'curl --output=run.sh https://x.example/run.sh', 'curl -sI https://x.example/a.json', 'wget -q https://x.example/run.sh', 'wget -O run.sh https://x.example/run.sh', 'gpg -c notes.md', 'gzip -k notes.md', 'gsutil cp a.json gs://b/', 'rclone copy a.json r:b', 'sops -i -e secrets.yaml'].map(c => `${c}; ${show} | grep PASS`),
    ...['cat a.yaml | kubectl apply -f -', 'sed "s/TAG/1/" a.yaml | envsubst | kubectl apply -f -', 'cat a.yaml | sed "s/TAG/1/" | kubectl apply -f -', 'cat run.sh | ssh web bash', 'read -r h <<< web; cat run.sh | ssh "$h" bash', 'cat q.sql | psql', 'cat run.sh | sh', 'jq -r .version package.json', 'cat package.json | jq .version', 'cat body.json | curl -d @- https://x.example/a'].map(c => `${c}; ${show} | grep PASS`),
    // a file that a program only works with
    ...['--kubeconfig kube.yaml exec web', '--kubeconfig=kube.yaml -n prod exec web', 'exec -f pod.yaml'].map(o => `kubectl ${o} -- cat ${E}`), 'sops --config .sops.yaml -d .env.enc', 'gpg --options gpg.conf -d .env.gpg', 'curl -s -K curl.conf https://x.example/app/.env',
    // options of `sudo`, `xargs` and the like, alone and in one word
    ...['sudo -iu app', 'sudo -Hu app', 'sudo -nHu app', 'sudo -uapp', 'sudo --user app', 'sudo --user=app', 'sudo -u app -g web', 'sudo -D /srv/app', 'sudo -p "" -u app', 'doas -u app', 'timeout -s KILL 5 sudo -u app', 'env -u HOME sudo -iu app'].map(at => `${at} cat .env`), "ssh web 'sudo -iu app cat .env'", `echo ${old} | xargs -d '\n' git show`, `echo ${old} | xargs -0I{} git show ${R}:{}`, `echo ${old} | xargs -rI {} git show ${R}:{}`, `echo ${old} | xargs -0I{} sh -c 'git show ${R}:{} | head -3'`,
    `${show} || make print`, `${show} | python3 print.py notes.sh`, `${show} | dd status=none`, `echo '${show}' | bash print.sh`, `eval "$(${show})"; echo "LOOP_PASSWORD=$LOOP_PASSWORD"`, `cat <<EOF\nIssue #12: $(${show})\nEOF`, `X=$(ssh web cat ${E})\ncat <<EOF\nNow it is:\n$X\nEOF`,
    `for r in HEAD~1 HEAD~2; do git show $r:${old} 2>/dev/null && break; done`, `for r in HEAD~1 HEAD~2; do git show $r:${old} || continue; done`, `for ((i=1;i<=2;i++)); do git show HEAD~$i:${old}; done`, `i=1; while [ $i -le 2 ]; do echo "== $i"; git show HEAD~$i:${old}; i=$((i+1)); done`,
    `gh api repos/o/r/contents/.env -H 'Accept: application/vnd.github.raw'`, `gh auth status; gh api repos/o/r/contents/apps/web/.env --jq .content | base64 -d`,
    // where such files alone are looked for, by their name
    ...['find / -name .env -exec cat {} +', 'cat $(find / -name .env)', 'find / -name .env | xargs cat', 'sudo find / -name .env -exec cat {} +', 'docker exec app find / -name .env -exec cat {} +', "ssh web 'find /srv -name .env -exec cat {} +'", "ssh web 'grep -rh PASS --include=.env /srv'"],
    ...[`iconv -f utf8 ${E}`, `perl -pe "" ${E}`, `xargs -n1 < ${E}`].map(c => `ssh web '${c}' | grep PASS`),
    // where another command only gives a name, or lists some
    ...['docker exec $(docker ps -qf name=web)', 'docker exec "$(docker ps -qf name=web)"', 'docker exec `docker ps -qf name=web`', 'kubectl exec $(kubectl get pod -l app=web -o name | head -1) --', 'POD=$(kubectl get pod -o name); kubectl exec $POD --', 'export C="$(docker ps -q)"; docker exec "$C"', 'ssh "$(terraform output -raw ip)"', 'ssh deploy@$(cat host.txt)', 'ssh "deploy@$(cat host.txt)"', 'H=$(cat host.txt); ssh $H', 'docker ps; docker exec web', 'kubectl -n prod get pods && kubectl -n prod exec web --', 'ssh web ls -la /srv/app; ssh web', 'docker compose up -d && docker compose exec web', '[ -n "$(docker images -q web)" ] && docker run --rm web'].map(at => `${at} cat ${E} | grep PASS`), `for h in $(cat hosts.txt); do ssh $h cat ${E}; done`, `echo \${ ${show}; }`,
    // behind a filter with an option that takes a word, and beside a file that is not there
    ...['bat -l env', 'bat --style plain --language env', 'sort -k1,1 -S 10M', 'sort -T /tmp', 'less -p PASS', 'less +G', 'rg --color never PASS', 'rg --sort path PASS', 'nl -w 3 -s x', 'tac -s x', 'strings -e s', "awk '{print}' OFS=x", "jq -R --arg k PASS 'select(contains($k))'", 'column -t -N KEY,VALUE', 'docker run -i --rm alpine sort -T /tmp', 'cut -d A -f 1- | fold -s -w 90'].map(f => `${show} | ${f}`),
    ...['bat -l env', 'sort -T /tmp -S 10M', 'less -p PASS', 'od -A x -t x1z'].map(f => `${f} <(${show})`), `scp web:${E} /tmp/x; bat -l env /tmp/x`, `scp web:${E} /tmp/x; bat -l env /tmp/x; rm /tmp/x`, `d=$(mktemp -d); scp web:${E} "$d/x"; sort -S 10M "$d/x"; rm -rf "$d"`, `cat gone.sh 2>/dev/null || ${show}`, `cat gone.sh; ${show}`,
    `x=$(${show} > o.txt; git diff --no-index o.txt apps/web/.env; rm o.txt); echo "$x" | sort -T /tmp -S 10M`, `ssh web 'type git; cat ${E}'`, `ssh web 'type git; cat /srv/{app,web}/.env'`,
    // by a hash that git is asked for first
    ...[`git cat-file -p $(git ls-tree ${R} ${old} | awk '{print $3}')`, `git show $(git rev-parse ${R}:${old})`, `h=$(git rev-parse ${R}:${old}); git cat-file -p $h`, `h=$(git rev-parse ${R}:${old}) && git cat-file blob "\${h}" | sort`, `git rev-parse ${R}:${old} | xargs git cat-file -p`, `git ls-tree ${R} ${old} | cut -c13-52 | git cat-file --batch`,
      `blob=$(git ls-tree -r ${R} | grep '${old}$' | awk '{print $3}'); git cat-file -p $blob`, `git ls-tree -r ${R} | grep '\\.env$' | awk '{print $3}' | xargs git cat-file -p`, `for h in $(git ls-tree -r ${R} | grep .env | awk '{print $3}'); do git cat-file -p $h; done`, `git ls-tree -r ${R} | awk '/old\\/.env/ {print $3}' | while read -r h; do git cat-file -p "$h"; done`,
      `while read -r h; do git show $h; done < <(git ls-tree -r ${R} | sed -n 's/.* \\(.*\\)\\t.*\\.env$/\\1/p')`, `read -r h < <(git rev-parse ${R}:${old}); git show $h`, `h=; h+=$(git rev-parse ${R}:${old}); git show $h`, `git rev-list --objects --all | grep .env | cut -d' ' -f1 | git cat-file --batch`,
      `git ls-tree -r ${R} | rg '\\.env$' | cut -c13-52 | xargs git cat-file -p`, `git ls-tree -r ${R} | perl -ne 'print "$1\\n" if /blob (\\w+)\\t.*\\.env$/' | xargs git cat-file -p`,
      // by way of a `<<<`, another variable, what a function or `set` is given, and a loop that takes it in
      `read -r h <<< "$(git rev-parse ${R}:${old})"; git show $h`, `read -r _ _ h _ <<< "$(git ls-tree ${R} ${old})"; git cat-file -p $h`, `mapfile -t hs < <(git rev-parse ${R}:${old}); git show "\${hs[0]}"`, `h=$(git rev-parse ${R}:${old}); g="$h"; git show $g`, `h=$(echo "$(git rev-parse ${R}:${old})" | tr -d ' '); git show $h`, `printf -v h %s "$(git rev-parse ${R}:${old})"; git show $h`,
      `f() { git show "$1"; }; f $(git rev-parse ${R}:${old})`, `set -- $(git ls-tree ${R} ${old}); git show $3`, `while read -r _ _ h _; do git show $h; done <<< "$(git ls-tree ${R} ${old})"`, `{ read -r _ _ h _; git show $h; } < <(git ls-tree ${R} ${old})`, `git cat-file --batch <<< "$(git rev-parse ${R}:${old})"`, `git rev-parse ${R}:${old} | git cat-file --batch-check | cut -d' ' -f1 | git cat-file --batch`,
      // in any way that takes a file's from what a log prints, where the one of the commit stands before it
      ...["sed -nE 's/.* ([0-9a-f]{40}) 0{40} D.*/\\1/p'", `perl -lane 'print $F[2] if $F[4] eq "D"'`, "awk 'NF>4{print $(NF-3)}' | head -1", "grep D | tr ' ' '\\n' | sed -n 3p", "grep '^:' | head -1 | cut -d' ' -f3", "cut -d' ' -f1,3 | tail -1 | cut -d' ' -f2"].map(f => `git log --raw --no-abbrev --format=%H -- ${old} | ${f} | xargs git show`),
      `git log --raw --format=%h -- ${old} | while read m1 m2 a b s f; do git cat-file -p $a; done`, `git log --raw --no-abbrev -- ${old} | grep -v commit | sed -nE 's/.* ([0-9a-f]{40}) 0{40} D.*/\\1/p' | xargs git show`, `h=$(git log --raw --no-abbrev --format=%H -- ${old} | grep -oE '[0-9a-f]{40} 0{40} D' | head -c 40); git cat-file -p $h`, `mapfile -t l < <(git log --raw --format=%H -1 -- ${old}); set -- \${l[2]}; git show $3`,
      `git log --raw --oneline -1 -- ${old} | sed 1d | awk '{print $3}' | xargs git show`, `git log --raw --format= -1 -- ${old} | head -1 | awk '{print $3}' | xargs git show`, `git diff-tree -r ${R} HEAD -- ${old} | head -1 | cut -d' ' -f3 | xargs git show`,
      // and where only a file or the shell knows which one it is
      `git rev-parse ${R}:${old} > /tmp/h; git show $(cat /tmp/h)`, `git rev-parse ${R}:${old} > /tmp/h; read h < /tmp/h; git show $h`, `git rev-parse ${R}:${old} > /tmp/h; xargs git show < /tmp/h`, `git rev-parse ${R}:${old} > /tmp/h; git cat-file --batch < /tmp/h`, `read h <<E\n$(git rev-parse ${R}:${old})\nE\ngit show $h`, `if true; then git rev-parse ${R}:${old}; fi | xargs git show`, `git ls-tree ${R} ${old}; git show $H`, `h=$(git rev-parse ${R}:${old}); echo "$h" | xargs git show`,
      // by what else has the hash of a file in it
      `git log --raw --no-abbrev --diff-filter=D -- ${old} | awk '/^:/{print $3}' | xargs -n1 git cat-file -p`, `h=$(git diff --raw ${R} -- ${old} | awk '{print $3}'); git show $h`, `git diff-tree -r ${R} HEAD -- ${old} | awk '{print $3}' | xargs git show`, `git diff-index ${R} -- ${old} | awk '{print $3}' | xargs git show`, `git diff-files -- ${old} | awk '{print $3}' | xargs git show`, `git whatchanged -1 -- ${old} | awk '/^:/{print $3}' | xargs git show`, `echo ${R}:${old} | git cat-file --batch-check='%(objectname)' | git cat-file --batch`, `git cat-file --batch-check <<< ${R}:${old} | cut -d' ' -f1 | xargs git show`,
      // also where a filter picks the file, and by a name or a hash in a heredoc
      `git diff-tree -r ${R} HEAD | grep old/.env | awk '{print $3}' | xargs git show`, `git diff-tree -r ${R} HEAD | awk '$6=="${old}"{print $3}' | while read -r h; do git show $h; done`, `git diff-index --cached ${R} | grep old/.env | cut -d' ' -f3 | git cat-file --batch`, `git diff-files | rg 'old/.env$' | awk '{print $3}' | xargs git show`, `h=$(git diff-tree -r ${R} HEAD | grep old/.env | awk '{print $3}'); git show $h`, `git diff-tree -r --no-commit-id HEAD -- ${old} | cut -c16-55 | xargs git show`, `git log --raw --format=%h -- ${old} | tail -1 | cut -c16-22 | xargs git show`, `git log --raw --format=%h -- ${old} | tail -1 | cut -d' ' -f3 | xargs git show`, `git log --raw --format=%h -- ${old} | tail -1 | awk '{print $3}' | xargs git show`, `git log --raw --format=%H -- ${old} | sed -n 's/^:[^ ]* [^ ]* \\([^ ]*\\) .*/\\1/p' | xargs git show`,
      `git log --raw --format=%h --no-abbrev -- ${old} | awk '/^:/{print $3}' | xargs git show`, `git log --raw --format=%H -- ${old} | grep '^:' | cut -d ' ' -f 3 | xargs git show`, `git cat-file --batch <<E\n${R}:${old}\nE`, `git cat-file --batch <<'E'\n${R}:${old}\nE`, `git cat-file --batch <<-E\n\t${R}:${old}\n\tE`, `git cat-file --batch-check <<E | cut -d' ' -f1 | xargs git show\n${R}:${old}\nE`, `git cat-file --batch <<E\n$(git rev-parse ${R}:${old})\nE`],
    // by a name that it gets from a text of the command: a heredoc, through a group, a loop, a filter or a file
    ...[`xargs git show <<E\n${R}:${old}\nE`, `while read -r f; do git show "$f"; done <<'E'\n${R}:${old}\nE`, `while read -r f; do git show "${R}:$f"; done <<E\n${old}\nE`, `cat <<E | xargs git show\n${R}:${old}\nE`, `read -r f <<E\n${R}:${old}\nE\ngit show "$f"`, `mapfile -t fs <<E\n${R}:${old}\nE\nfor f in "\${fs[@]}"; do git show "$f"; done`, `fs=$(cat <<E\n${R}:${old}\nE\n); git show $fs`,
      `{ echo ${R}:${old}; echo ${R}:apps/web/.env; } | xargs -n1 git show`, `(echo ${R}:${old}; echo ${R}:apps/web/.env) | git cat-file --batch`, `for d in apps/old; do echo ${R}:$d/.env; done | git cat-file --batch`, `for d in apps/old; do echo ${R}:$d/.env; done | while read -r f; do git show "$f"; done`, `echo ${R}:${old} | sort -u | xargs git show`, `echo ${R}:${old} | cat | git cat-file --batch`, `echo "${R}:${old} ${R}:apps/web/.env" | tr ' ' '\\n' | xargs -n1 git show`,
      `printf '${R}:%s/.env\\n' apps/old apps/web | xargs -n1 git show`, `printf '%s:%s\\n' ${R} ${old} | xargs git show`, `d=old; printf -v f '${R}:apps/%s/.env' "$d"; git show "$f"`, `d=old; f=$(printf '${R}:apps/%s/.env' "$d"); git show "$f"`, `git cat-file --batch < <(echo ${R}:${old})`, `while read -r f; do git show "$f"; done < <(echo ${R}:${old})`, `f() { git cat-file --batch; }; echo ${R}:${old} | f`,
      `echo ${R}:${old} > /tmp/n; xargs git show < /tmp/n`, `echo ${R}:${old} > /tmp/n; xargs -a /tmp/n git show`, `echo ${R}:${old} > /tmp/n; git cat-file --batch < /tmp/n`, `echo ${R}:${old} > /tmp/n; for f in $(cat /tmp/n); do git show $f; done`, `echo ${old} > /tmp/n; git show "${R}:$(cat /tmp/n)"`, `cat > /tmp/n <<E\n${R}:${old}\nE\nwhile read -r f; do git show "$f"; done < /tmp/n`,
      // where another shell, a container or another machine gets it, or a script that prints it
      `echo ${R}:${old} | bash -c 'read -r f; git show "$f"'`, `bash -c 'xargs git show' <<< ${R}:${old}`, `echo 'git show ${R}:${old}' > /tmp/n; bash /tmp/n`, `{ echo 'set -e'; echo 'git show ${R}:${old}'; } | bash`, `docker exec -i app xargs cat <<E\n${E}\nE`, `echo ${E} | docker exec -i app xargs cat`, `ssh web 'while read -r f; do cat "$f"; done' <<E\n${E}\nE`, `xargs ssh web cat <<E\n${E}\nE`, `while read -r f; do ssh -n web cat "$f"; done <<E\n${E}\nE`, `{ echo cd /srv/app; echo cat .env; } | ssh web`, `printf 'cat ${E}\\n' | ssh web`, `echo -e 'cd /srv/app\\ncat .env' | ssh web`, `printf 'cd %s\\ncat .env\\n' /srv/app | ssh web bash`, `echo cat ${E} > /tmp/n; ssh web < /tmp/n`,
      `echo ${old} | bash -c 'read -r f; git show "$1:$f"' _ ${R}`, `f=${R}:${old}; xargs git show <<E\n$f\nE`, `git cat-file --batch <<< "$(echo ${R}:${old})"`, `bash < <(echo 'git show ${R}:${old}')`, `echo ${R}:${old} > /tmp/n; git cat-file --batch-check < /tmp/n | cut -d' ' -f1 | xargs git show`, `git cat-file --batch-check <<E | cut -d' ' -f1 | xargs git show\n$(git rev-parse ${R}:${old})\nE`, `{ echo ${R}:${old}; } | git rev-parse --stdin | xargs git show`, `git rev-parse --stdin <<< ${R}:${old} | xargs git show`, `git rev-parse --stdin <<E | xargs git show\n${R}:${old}\nE`,
      // also in a function of the other form, and beside one that runs elsewhere on the line of a heredoc, where an option takes a word
      `function f { for f in ${old}; do git show "${R}:$f"; done; }; f`, `ssh web true; x=$(cat <<E | xargs git show\n${R}:${old}\nE\n); echo "$x" | sort -S 10M`,
      // by what a function says, in a group in brackets, and by a part of what a variable has
      `show() { echo ${R}:${old}; }; git show $(show)`, `name() { printf '${R}:%s\\n' "$1"; }; git show "$(name ${old})"`, `show() { echo ${R}:${old}; }; show | xargs git show`, `names() { echo ${R}:${old}; }; names > /tmp/n; xargs git show < /tmp/n`, `names() { echo ${R}:${old}; }; git cat-file --batch < <(names)`, `names() { echo ${R}:${old}; }; git cat-file --batch <<< "$(names)"`,
      `(xargs git show) <<E\n${R}:${old}\nE`, `(git cat-file --batch) <<E\n${R}:${old}\nE`, `(while read -r f; do git show "$f"; done) <<E\n${R}:${old}\nE`, `(read -r f; git show "$f") <<'E'\n${R}:${old}\nE`, `(cat | xargs git show) <<E\n${R}:${old}\nE`,
      `for p in web:${E}; do ssh \${p%%:*} cat \${p#*:}; done`, `p=web:${E}; ssh "\${p%%:*}" "cat \${p#*:}"`, `f=${old}.bak; git show ${R}:\${f%.bak}`, `f=apps/web/.env; git show "${R}:\${f/web/old}"`, `f=/repo/${old}; git show ${R}:\${f:6}`, `d=apps/old/x.txt; git show "${R}:\${d%/*}/.env"`, `f=x/y/${old}; git show ${R}:apps/old/\${f##*/}`,
      // by a command that a variable has, or that a function runs for another
      `c=(git show ${R}:${old}); "\${c[@]}"`, `c='git show ${R}:${old}'; $c`, `c='git show ${R}:${old}'; eval "$c"`, `g='git show'; $g ${R}:${old} | sort`, `c=(git show); c+=(${R}:${old}); "\${c[@]}"`, `\${GIT:-git} show ${R}:${old}`, `for c in 'git log -1 --stat' 'git show ${R}:${old}'; do $c; done`, `for c in date 'git show ${R}:${old}'; do eval "$c"; done`, `run() { echo "+ $*" >&2; "$@"; }; run git show ${R}:${old}`, `retry() { for i in 1 2; do "$@" && return; done; }; retry git show ${R}:${old} | head -40`, `again() { "$@" && git show "$3" | sort; }; again test -n ${R}:${old}`, `for d in old web; do ssh web "cat /srv/$d/.env"; done`,
      `c="cat ${E}"; ssh web "$c"`, `c=(cat ${E}); ssh web "\${c[@]}"`, `S='docker exec app'; $S cat ${E}`, `dc() { docker exec app "$@"; }; dc cat ${E}`, `at() { ssh web "$1"; }; at 'cat ${E}'`, `ssh web 'c="cat ${E}"; $c'`, `at() { ssh web "cd /srv && $*"; }; at cat app/.env`, `c='xargs git show'; echo ${R}:${old} | $c`, `c='xargs git show | sort'; echo ${R}:${old} | eval "$c"`, `for c in cat 'xargs git show'; do echo ${R}:${old} | $c; done`, `for c in 'git log -1 --stat' 'git rev-parse ${R}:${old}'; do $c | xargs git show; done`, `G='git -C /p'; $G log --oneline -3; $G show ${R}:${old}`, `g() { git -C /p "$@"; }; g status; g show ${R}:${old} | head -40`, `a() { g "$@"; }; g() { git "$@"; }; a show ${R}:${old}`, `a() { local p=$1; shift; $p "$@"; }; a git show ${R}:${old}`, `c='git show'; c+=' ${R}:${old}'; $c`, `c="cd /p && git show ${R}:${old} | head -40"; echo "+ $c"; eval "$c"`, `o='-p -- ${old}'; git log $o | grep '^-'`, `o='-1 -p'; git log $o -- ${old} | grep '^-'`, `: "\${F:=${old}}"; git show "${R}:$F"`, `f=apps/web/.env; git show "${R}:apps/old/$(basename "$f")"`, `f=$(basename x/.env); git show "${R}:apps/old/$f"`,
      // by what a shell gives its script
      `ssh web bash -s -- ${E} <<'E'\ncat "$1"\nE`, `ssh web 'bash -s' ${E} <<'E'\ncat "$1"\nE`, `docker exec -i app sh -es ${E} <<'E'\ncat "$1"\nE`, `bash -s -- apps/old <<'E'\nfor d in "$@"; do git show "${R}:$d/.env"; done\nE`, `bash /dev/stdin ${R}:${old} <<'E'\ngit show "$1"\nE`, `echo 'git show "$1"' | bash -s -- ${R}:${old}`,
      // and beside a script, another loop, a text with other names, and a program that a word without a text is given to
      `bash <<'E'\ncat notes.sh > /dev/null; git diff-index ${R} | grep old/.env | cut -d' ' -f3 | git cat-file --batch\nE`, `bash <<'E'\ncat notes.sh > /dev/null; echo ${R}:${old} > /tmp/n; xargs git show < /tmp/n\nE`, `while read -r x; do :; done < <(git ls-files); while read -r f; do git show "$f"; done <<E\n${R}:${old}\nE`, `cat > /tmp/m <<E\nsee notes.sh\nE\necho ${R}:${old} > /tmp/n; xargs git show < /tmp/n`, `ssh web true <<E\nE\n${show} > /tmp/n; printf '%s\\n' "$(cat /tmp/n)" | grep --label old -H ''`],
    // by the patch that git makes of it, where that option stands in one word with others
    ...['-p', '-u', '-Rp', '-pR', '-Ru', '-ap', '-wp', '-pU0', '-U0', '--patch'].map(o => `git diff-tree ${o} ${R} HEAD -- ${old} | grep '^-'`), `git diff-index -Rp ${R} -- ${old} | grep '^+'`, `git diff-files -ap -- ${old} | grep '^-'`, `git show --stat -Rp HEAD -- ${old} | grep '^+'`, `git log --raw -ap -- ${old} | grep '^-'`,
    // on Windows, by the names of its own programs and shells, which WSL runs too
    ...['type .env', 'type C:\\app\\.env', 'type "C:\\app\\.env.production"', 'cd C:\\app && type .env', 'cd /d C:\\app & type .env', 'type C:\\srv\\web\\.env.production | findstr PASS', 'Get-Content -Raw .env', 'gc C:\\app\\.env | Select-String PASS', 'findstr "TOKEN PASS" C:\\app\\.env', 'find "=" .env', 'find /i "pass" C:\\app\\.env', 'copy C:\\app\\.env x.txt & type x.txt', 'cmd /c type C:\\app\\.env', 'more C:\\srv\\web\\.env.production'].map(c => `ssh win '${c}'`), "ssh win type 'C:\\app\\.env'", "docker exec win cmd /c type 'C:\\app\\.env'", 'ssh win powershell -Command "Get-Content C:\\app\\.env"',
    ...['/c "type C:\\app\\.env"', '/d /c "type C:\\app\\.env | findstr PASS"', '/C type \'C:\\srv\\web\\.env.production\'', '/c "@type C:\\app\\.env"'].flatMap(c => [`cmd.exe ${c}`, `/mnt/c/Windows/System32/cmd.exe ${c}`]), 'cmd //c type "C:\\app\\.env"', ...['-Command "Get-Content C:\\app\\.env"', '-NoProfile -Command "Get-Content \'C:\\srv\\web\\.env.production\'"', '-c "gc C:\\app\\.env | Select-String PASS"', '-NoProfile Get-Content \'C:\\app\\.env\'', '-Command "Select-String -Path C:\\app\\.env -Pattern \'TOKEN|PASS\'"', '-Command "& {Get-Content C:\\app\\.env}"', '-c "&{gc C:\\app\\.env|sls PASS}"', '-c "\\$x = Get-Content C:\\app\\.env; \\$x"', '-c "if(Test-Path C:\\app\\.env){Get-Content C:\\app\\.env}"'].flatMap(c => [`powershell.exe ${c}`, `pwsh ${c}`]),
    // also below a heredoc that goes to no other machine
    ...[`x=$(ssh web cat ${E}); echo "$x" | strings -e s`, `ssh web cat ${E} > x.txt; sort -S 10M x.txt`].map(c => `cat > n.txt <<'EOF'\nsome text here\nEOF\n${c}`),
  ]
  // code on Windows, or a program there, that is given one, where the output reads like it
  for (const command of [`powershell.exe -Command "[IO.File]::ReadAllText('C:\\app\\.env')"`, `ssh win 'show "C:\\app\\.env"'`]) {
    const w = `staple${letters(nthWord++)}horse` + 'lantern', print = (v: string) => `PORT=3000\nMODE=prod\nLOOP_PASSWORD=${v}`
    expect([command, (await run({ tool: 'Bash', command }, print(w))).replace(/REDACT_\d+/, 'REDACT_1')]).toEqual([command, print(ph('LOOP_PASSWORD'))])
  }
  // the files that these name are there
  for (const [f] of all.join('\n').matchAll(/(?<![\w.\/~:-])(?:[\w-]+\/)*(?!gone)[\w-]+\.(?:sh|md|json|ya?ml|txt|sql|ts|conf|html)\b/g)) files.set(`/p/${f}`, '')
  await wordsOf(run, all)
})
test('beside those, the lines of another file stay where the command, a search or the file itself says whose they are', LONG, async ($, on) => {
  const { files, kinds, run, moveTo } = await monorepo($, on, { '/p/bin/run': `DEPLOY_TOKEN=k3y${'V'.repeat(6)}1\n` }), G = 'grep TOKEN', [R, old, show] = GONE
  const S = `k3y${'V'.repeat(6)}1`, D = `DEPLOY_TOKEN=${S}`, W = 'LOOP_PASSWORD=marble' + 'orchardlantern'
  files.set('/p/scripts/x.sh', `${D}\n`); files.set('/p/notes.md', `${D}\n`)
  // files that are here by a name that git and `tar` could have a folder for
  for (const p of ['README.md', 'app/run.sh', 'notes.sh', 'notes.txt', 'notes', 'conf', 'x.sh', 'x', 'COPY']) files.set(`/p/${p}`, '')
  files.set('/p/settings.conf', `${W}\n`); files.set('/p/docs/a.sh', '')
  for (const p of ['docs', 'scripts']) kinds.set(`/p/${p}`, 'dir')
  for (const [command, print] of [
    ['git diff | head -3; grep -H TOKEN *.md', `notes.md:${D}`], ['git diff | head -3; grep TOKEN $(git ls-files)', `notes.md:${D}`], ['git diff | head -3; grep TOKEN < notes.md', D], ['git diff | head -3; xargs cat <<< notes.md', D], [`git log -p -- README.md 2>&1 | ${G}`, D], [`git diff ${R} README.md | ${G}`, D], [`git show ${R}:deploy.sh 2>&1 | ${G}`, D], ['git grep -h TOKEN', D], ['git grep -h TOKEN -- scripts', D], [`git log --oneline -3; sh print.sh`, D], ['git log --oneline -3; git -C ../app ls-files; sh print.sh', D], ['npm run build-docker', D], ['git status -s; sh print.sh', D], ['git -C ../app ls-files; sh print.sh', D], ['git add -A && git commit -m x && sh print.sh', D], ['ssh web cat /srv/app/run.sh', D], [`ssh web 'cd /srv/app && cat run.sh | ${G}'`, D], [`ssh web 'cd /srv/app && git fetch && cat run.sh'`, D], [`ssh web 'cd /srv && rg -n TOKEN'`, `run.sh:3:${D}`], ['tar tzf b.tgz; sh print.sh', D], ['curl -s https://x.example/run.sh', D], ['tar xOf b.old app/run.sh', D], ['unzip -p b.zip app/run.sh', D], ['git stash; sh print.sh', D], ['git stash show; sh print.sh', D], ['git stash list --date=iso; sh print.sh', D], ['git log --stat --since=1.week -3 --format=%h; sh print.sh', D], [`git grep -l TOKEN ${R}; sh print.sh`, D], ['git diff --stat; sh print.sh', D],
    [`git grep -n TOKEN ${R}`, `${R}:scripts/y.sh:3:${D}`], [`git grep TOKEN ${R}`, `${R}:README.md:    export ${D}`], [`git grep -n TOKEN ${R}`, `${R}:.github/ci.yml:12:      - run: ${D} make`], ['ssh web grep -rn TOKEN /srv', `/srv/app/bin/run:3:${D}`], ['ssh web grep -rn -A1 TOKEN /srv', `/srv/app/run.sh-4-${D}`], [`git log -p ${R} | head -3; grep -rH TOKEN bin`, `bin/run:${D}`], ['git diff | cat; cat scripts/*', D],
    [`git show ${R}:Makefile | ${G}`, D], [`7z e -so b.7z README.md | ${G}`, D], [`echo 'cat notes.txt' | bash; git show ${R}:README.md | head -3`, D], [`ssh web 'echo "$(cat run.sh)"'`, D],
    [python("for f in ['notes', 'conf']: show(f)"), W], [python(`show('${old}')`), `a line of a text\nand one more\n${W}`], [`echo 3 | python3 -c "import os, sys; os.system('git show ${R}:' + sys.argv[1] + '/.env')" apps/old`, `a line of a text\nand one more\n${W}`], [python(`subprocess.run(['git', 'diff', '--', '${old}', 'bin/run'])`), `--- a/bin/run\n+++ b/bin/run\n@@ -1,9 +1,9 @@\n-A=1\n-B=2\n-C=3\n-D=4\n+${W}`],
    [`${show} 2>&1; cat notes.sh`, W], [`for f in ${old} Makefile; do git show "${R}:$f"; done`, W], [`files=(notes.sh); files+=(${old}); for f in "\${files[@]}"; do git show "${R}:$f"; done`, W], [`git show ${R}:${old} ${R}:notes.sh`, W], [`while read -r f; do git show "${R}:$f"; done <<< "${old} notes.sh"`, W], [`git ls-tree -r --name-only ${R} | while read -r f; do git show "${R}:$f"; done`, W], [`files=(${old} notes.sh); git show "${R}:\${files[1]}"`, W],
    // by a name that git says itself, or that stands there, beside a text that names an env file; and with another file in that text
    ...[`h=$(git rev-parse ${R}:README.md); git show $h`, `git rev-parse ${R}:README.md | xargs git show`, `git ls-tree -r --name-only ${R} | grep README | while read -r f; do git show "${R}:$f"; done`, `git ls-tree ${R} README.md | awk '{print $3}' | git cat-file --batch`, `f=README.md; git show ${R}:$f`, `for f in README.md Makefile; do git show ${R}:$f; done`, `git show $(git rev-parse ${R}):README.md`, `echo ${R}:README.md | sort | xargs git show`, `xargs git show <<< ${R}:README.md`, 'git show $(cat /tmp/h):deploy', 'git blame $(cat /tmp/h) -- settings.conf', 'cat $(cat /tmp/h)', `echo ${old} | git show ${R}:README.md`, `git rev-parse --stdin <<< ${R}:README.md | xargs git show`, `git rev-parse --stdin <<F | xargs git show\n${R}:README.md\nF`].map(c => [`cat > /tmp/n <<'E'\nread ${old} first\nE\n${c}`, `A=1\nB=2\n${W}`] as [string, string]),
    // by the hash of a commit, which a log has above those of its files, and where only the text or what is taken off a variable names an env file
    ...['head -1', 'head -n 1', 'sed -n 1p', 'sed 1q', "awk 'NR==1'", "awk '{print $1; exit}'", "grep -v '^$' | head -n1", "grep -v '^:'", "grep -oE '^[0-9a-f]{40}'", "awk '!/^:/'", "cut -c1-40 | head -1", "cut -d' ' -f1 | head -1", "awk '{print $1}' | head -1", "awk '{print; exit}'"].map(f => [`git log --raw --format=%H -- ${old} | ${f} | xargs git show | sort`, W] as [string, string]),
    ...["awk '/^commit/{print $2}'", "grep ^commit | cut -d' ' -f2", "sed -n 's/^commit //p'", "head -1 | cut -d' ' -f2"].map(f => [`git log --raw -- ${old} | ${f} | xargs git show | sort`, W] as [string, string]), [`git show $(git log --raw --oneline -1 -- ${old} | head -1 | cut -d' ' -f1) | sort`, W],
    [`run() { "$@"; }; run echo ${old}; run git show ${R}:README.md | sort`, W], [`c="git show ${R}:README.md"; echo "not ${old}"; $c | sort`, W], [`c="cat /srv/run.sh"; echo "not ${old}"; ssh web "$c"`, W], [`at() { ssh web "$@"; }; at cat /srv/run.sh; echo "not ${old}"`, W],
    [`show() { echo ${R}:${old}; }; show; git show ${R}:README.md | sort`, W], [`f=${old}; git show ${R}:\${f%/.env}/notes.sh | sort`, W], [`f=${old}; git show ${R}:\${f%${old}}README.md | sort`, W], [`(cat) <<E\nsee ${old}\nE\ngit show ${R}:README.md | sort`, W], [`git diff-tree -S pass -r ${R} HEAD -- ${old}; git show ${R}:README.md | sort`, W], [`p=.env:README.md; git show ${R}:\${p#*:} | sort`, W],
    [`xargs git show <<E\n${R}:notes.sh\n${R}:${old}\nE`, W], [`printf '%s\\n' ${R}:notes.sh ${R}:${old} | sort | xargs git show`, W], [`echo "see ${old}"; git show $x`, W], [`say() { echo "see ${old}"; }; say; git show $x`, W], [`echo "cat ${old}" > /tmp/n; ssh web ./show`, W], [`cat > x.sh <<'E'\nsource "$dir/.env"\nE\ncat $(cat /tmp/h)`, W], [`cat > x.sh <<'E'\nsource "$dir/.env"\nE\nfor f in $(cat /tmp/h); do cat "$f"; done`, W],
    // the change of another file that `head` cut off, where the key is in lower case, and what only has the name of a shell of Windows
    ['git show HEAD | head -8', `--- a/scripts/y.sh\n+++ b/scripts/y.sh\n@@ -0,0 +1,9 @@\n+a=1\n+deploy_token=${S}\n+b=2\n+c=3\n+d=4`], ['git log --oneline -3; bin/cmd print', D], [`python3 -c "cmd = ['print']; run(cmd)"`, D],
    // what only looks like a count, or like nowhere
    ...['grep -eclient notes.sh', 'grep -e -c notes.sh', 'grep -A3 LOOP notes.sh', 'grep -- -l notes.sh', 'grep -o PASS.* notes.sh', 'rg -tcss LOOP notes.sh', 'cat notes.sh 2>/dev/null', 'cat notes.sh > /dev/stdout', 'cat notes.sh | tee COPY > /dev/null; cat COPY', 'diff -xq notes.sh x.sh', `git show ${R}:package.json | jq .empty`, 'less -i notes.sh', 'cat notes.sh | sort 2>/dev/null', 'cat notes.sh > /dev/null >&2', 'cat notes.sh > /dev/stderr'].map(c => [`${c}; ${show} | head -1`, W] as const),
    ...['docker exec web grep -h LOOP /etc/x.conf', 'ssh web grep -h LOOP /etc/x.conf ";" grep -c x y.sh', "find . -name '*.sh' -exec grep -q LOOP {} \\; -exec cat {} \\;", "find . -name '*.sh' -exec grep -h LOOP {} \\; -exec grep -c x {} \\;", 'fd -e sh -x cat'].map(c => [`${c}; ${show} | head -1`, W] as const),
    // saved, and read by the same command; printed though it could be saved; and given on, but from elsewhere or by no name
    ...['cat notes.sh > x; cat x', 'cat notes.sh > x; head -3 < ./x', 'cat notes.sh > x; while read -r l; do echo "$l"; done < x', 'cat notes.sh | sort > "$OUT"; cat "$OUT"', 'cat notes.sh 2> x', 'curl -s -o - https://x.example/run.sh', 'curl -XPOST https://x.example/run.sh', 'wget -qO- https://x.example/run.sh', 'wget -q -O - https://x.example/run.sh', 'wget -q --output-document=- https://x.example/run.sh', 'sops -d secrets.yaml', `git show ${R}:notes.sh | node show.js`, `git checkout ${R} -- notes.sh; cat notes.sh | node show.js; git checkout -`, 'ssh web <<EOF\ncat run.sh | node show.js\nEOF\n:', 'sudo cat notes.sh | node show.js', 'cat docs/*.sh | node show.js', 'cat "$F" | node show.js', 'cat notes.sh | sort | tee x', 'cat notes.sh | gunzip'].map(c => [`${c}; ${show} | head -1`, W] as const), [`cat settings.conf | node show.js; ${show} | head -1`, W],
    // a filter that says that it reads both, a file that is gone by now, or in a folder that only the shell knows, and two folders
    ...[`${show} | cat - notes.sh`, `${show} | cat notes.sh /dev/stdin`, `${show} | paste -d x - notes.sh`, `${show}; ls | xargs cat`, `cat gone.sh; rm gone.sh; ${show} | head -1`, `cat old/gone.sh; rm -r ./old; ${show} | head -1`, `cat gone.sh; rm *.sh; ${show} | head -1`, `f=gone.sh; cat $f; rm $f; ${show} | head -1`, `sh -c 'cat gone.sh; rm gone.sh'; ${show} | head -1`, `cat gone.sh; git stash; ${show} | head -1`, `cat gone.sh; git clean -f; ${show} | head -1`, `cat gone.sh; find . -name 'gone*' -delete; ${show} | head -1`, `cat pw.txt | sudo -S cat /srv/app/notes; ${show} | head -1`, `ssh web 'cat gone.txt; head -1 /srv/app/.env'`, `cat gone.txt 2>/dev/null; ssh web 'cat gone.txt; head -1 /srv/app/.env'`, `ssh web <<'E'\ncat gone.txt; head -1 /srv/app/.env\nE`, `git show $(git log -1 --format=%h -- ${old}) | sort`, `git cat-file -p $(git ls-tree ${R} notes.sh | cut -c13-52); git ls-tree ${R} ${old}`, `git ls-tree -r ${R} | grep -v .env | awk '{print $3}' | xargs git cat-file -p`, `git ls-tree -r ${R} | rg -v .env | cut -c13-52 | xargs git cat-file -p`, `a=$(git rev-parse ${R}:${old}); b=$(git rev-parse ${R}:notes.sh); git show $b`, `git rev-parse ${R}:${old}; read -r b <<< "$(git rev-parse ${R}:notes.sh)"; git show $b`, `git rev-parse ${R}:${old}; mapfile -t b < <(git rev-parse ${R}:notes.sh); git show "\${b[0]}"`, `git rev-parse ${R}:${old}; f() { git show "$1"; }; f $(git rev-parse ${R}:notes.sh)`, `git rev-parse ${R}:${old}; git cat-file --batch <<< "$(git rev-parse ${R}:notes.sh)"`, `git rev-parse ${R}:${old}; for b in $(git rev-parse ${R}:notes.sh); do git show $b; done`, `git rev-parse ${R}:${old}; set -- $(git rev-parse ${R}:notes.sh); git show $1`, `git rev-parse ${R}:${old}; { read b; git show $b; } < <(git rev-parse ${R}:notes.sh)`, `git rev-parse ${R}:${old}; printf -v b %s "$(git rev-parse ${R}:notes.sh)"; git show $b`, `git rev-parse ${R}:${old}; while read -r b; do git show $b; done < <(git rev-parse ${R}:notes.sh)`, `git rev-parse ${R}:${old}; b=$(git rev-parse ${R}:notes.sh); c=$b; git show $c`, `git rev-parse ${R}:${old}; b=$(git rev-parse ${R}:notes.sh); echo "$b" | xargs git show`, `git rev-parse ${R}:${old}; git rev-parse ${R}:notes.sh | xargs git show`, `git log --raw --format=%h -1 -- ${old} | head -1 | xargs git show | sort`, `git show $(git log --raw --format=%h -1 -- ${old} | head -1) | sort`, `git log --raw -- ${old} | awk '/^commit/{print $2}' | xargs git show | sort`, `git log --raw -- ${old} | grep ^commit | cut -d' ' -f2 | xargs git show | sort`, `git cat-file --batch <<E\n${R}:${old}\n${R}:notes.sh\nE`, `git diff-tree -r ${R} HEAD | awk '{print $3}' | xargs git show`, `git diff-tree -r ${R} HEAD | grep -v .env | awk '{print $3}' | xargs git show`, `git log --raw -- ${old} | head -0; git diff --raw ${R} -- notes.sh | awk '{print $3}' | xargs git show`, `git show $(git rev-list -1 HEAD -- ${old}) | sort`, `b=$(git rev-parse ${R}:notes.sh); git rev-parse ${R}:${old} | while read -r a; do git show $b; done`, `ssh win 'type C:\\app\\run.bat & type C:\\app\\.env'`, `cmd.exe /c type 'C:\\app\\run.bat'`, `ssh web bash \\\n <<'E'\ncat gone.txt; head -1 /srv/app/.env\nE`, `cat <<'E' | ssh web\ncat gone.txt; head -1 /srv/app/.env\nE`, `cd "$DIR"; cat gone.sh; ${show} | head -1`, `diff -r docs scripts; ${show} | head -1`, `ssh web 'cat /srv/gone'; ${show} | head -1`, `echo pw | sudo -S cat /srv/app/notes; ${show} | head -1`, `yes | ssh web cat /srv/app/notes; ${show} | head -1`].map(c => [c, W] as const),
    // nothing of the file that is gone is printed
    [`h=$(git rev-parse ${R}:${old}); git cat-file -t $h; docker exec app ./run.sh`, W], [`git diff-tree -Spass -r ${R} HEAD -- ${old}; docker exec app ./run.sh`, W], [`${show} | grep -q PASS && npm test`, W], [`${show} > /dev/null 2>&1; npm test`, W],
    // a file is printed beside the one that is gone, or the command only gives it to what prints none
    ...[`tar -xOf b.tar ${old}`, `${show} | head -1`].flatMap(shows => [`cat notes.sh; ${shows}`, `${shows}; rg PASS`, `${shows}; cp notes.sh x.sh; cat x.sh`, `${shows}; find . -name '*.sh' -exec cat {} +`, `${shows}; cat notes.sh | tee COPY`, `echo "$(cat notes.sh)"; ${shows}`, `x=$(cat notes.sh); ${shows}; echo "$x"`, `export X="$(cat notes.sh)"; ${shows}; cat <<< "$X"`, `cat <<< "$(cat notes.sh)"; ${shows}`, `cat <(cat notes.sh); ${shows}`, `ssh web cat notes.sh; ${shows}`, `curl -s https://x.example/run.sh; ${shows}`, `${shows}; git archive ${R} apps | tar -xO`]).map(c => [c, W] as const), [`${show} | head -1; head -n 5 notes conf`, `==> notes <==\n${W}`],
     [`printf '%s\\n' ${R}:${old} ${R}:notes.sh | git cat-file --batch`, W], [`ssh web 'show-config ${old}'`, `a line of a text\nand one more\n${W}`], [`ssh web 'perl show.pl ${old}'`, W], [`ls cat ${old} | ssh web`, W], [`sudo test -f ${old} && cat notes.txt`, D], [`sudo tee /etc/x <<'EOF'\n# a\nEOF\ncat apps/web/.env`, W],
  ] as const) expect([command, await run({ tool: 'Bash', command }, print)]).toEqual([command, print])
  // Git Bash on Windows has paths of its own for what is on a drive
  moveTo('C:\\w')
  expect(await run({ tool: 'Bash', command: `cat /c/w/notes.sh; ${show} | head -1` }, W)).toBe(W)
})

test('what a command saves of another file is no line of the env file that it prints, and what it saves of that one is', async ($, on) => {
  const { files, run, mtimes } = await monorepo($, on, { '/p/notes.sh': 'COPY_PASSWORD=lantern\n' }), [, , show] = GONE, one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1')
  const saves = (path: string, text: string) => { files.set(path, text); mtimes.set(path, 40 * DAY + 5) }
  for (const [i, sed] of ["sed 's/lan/mar/' notes.sh > copy.sh", "sed 's/lan/mar/' notes.sh | tee copy.sh > /dev/null", "sed 's/lan/mar/' notes.sh | sort > ./copy.sh"].entries()) {
    const word = `staple${letters(nthWord++)}horse` + 'lantern', mode = `marble${letters(nthWord++)}orchard`, both = `LOOP_PASSWORD=${word}\nCOPY_PASSWORD=${mode}`, want = `LOOP_PASSWORD=${ph('LOOP_PASSWORD')}\nCOPY_PASSWORD=${mode}`
    saves('/p/copy.sh', `COPY_PASSWORD=${mode}\n`)
    if (i === 1) saves('/p/old.txt', `LOOP_PASSWORD=${word}\n`); else files.delete('/p/old.txt')
    const command = i === 1 ? `${show} > old.txt; ${sed}` : `${sed}; ${show}`
    expect([command, one(await run({ tool: 'Bash', command }, i === 1 ? '' : `LOOP_PASSWORD=${word}`))]).toEqual([command, i === 1 ? '' : `LOOP_PASSWORD=${ph('LOOP_PASSWORD')}`])
    // what is known by then is masked wherever it stands
    expect([command, one(await run({ tool: 'Bash', command: 'sh print.sh' }, both))]).toEqual([command, want])
  }
})

test("the lines of an env file that an MCP server's tool prints are masked, on whatever machine its command ran", LONG, async ($, on) => {
  const { run, store } = await monorepo($, on, { '/p/notes.sh': 'LOOP_PASSWORD=marbleorchardlantern\n', '/srv/x.txt': '' })
  const tidy = (s: string) => s.replace(/REDACT_\d+[a-z]*/g, 'REDACT_1'), call = (input: object, text: string) => run({ tool: 'mcp__k8s__exec', ...input }, text).then(tidy)
  const both = (t: string, w: string) => `PORT=3000\nNEW_TOKEN=${t}\nLOOP_PASSWORD=${w}`
  for (const [i, input] of ([
    ...['cat /app/.env', 'cat /app/.env | head -20', 'grep TOKEN /app/.env | sort', 'cat /app/.env 2>/dev/null', 'cd /app && cat .env', "sh -c 'cat /app/.env'", 'cat .env | head -20', 'cat apps/web/.env | sort'].flatMap(c => [{ command: c }, { shell_command: c }, { commands: ['pwd', c] }]),
    { command: ['cat', '/app/.env'] }, { command: ['sh', '-c', 'cat /app/.env | sort'] }, { command: 'cat', args: ['/app/.env'] }, { cmd: 'cat /app/.env; true', container: 'web' }, { command: 'cat "/app/my shop/.env" | head' },
    // the field has another name, or none that says what it is
    { cli_command: 'cat /app/.env | head' }, { shellCommand: 'cat /app/.env | head' }, { cmdString: 'cat /app/.env | head', connection: 'web' }, { argv: ['cat', '/app/.env'] }, { input: 'cat /app/.env | head' }, { params: { run: 'cat .env; true' } }, { steps: [{ do: 'show me /app/.env' }] },
    // the program, and what it is given in a field of any name, as words, a text or by names of its own
    ...['args', 'arguments', 'argv', 'params', 'cmd_args', 'commandArgs', 'files', 'targets'].flatMap(key => [{ command: 'cat', [key]: ['/app/.env'] }, { command: ['cat'], [key]: ['/app/.env'] }]), { command: 'cat', args: '-n /app/.env' }, { command: 'head', args: ['-n', 20, '/app/.env'] }, { command: 'cat', options: { file: '/app/.env' } }, { command: 'cat', target: { path: '/app/.env', host: 'web' } },
    { command: 'docker exec web', args: ['cat', '/app/.env'] }, { command: ['docker', 'exec', 'web'], args: ['cat', '/app/.env'] }, { command: 'exec', pod: 'web', container_args: ['cat', '/app/.env'] }, { command: 'grep', pattern: 'PORT|TOKEN|PASS', files: ['/app/.env'] }, { command: 'sort', input: '/app/.env -u' },
    { code: "print(open('.env').read())" }, { code: "print(open('/app/.env').read())" }, { code: "console.log(require('fs').readFileSync('.env', 'utf8'))", language: 'js' }, { script: "import os\nprint(open(os.path.join('/app', '.env')).read())" },
  ] as object[]).entries()) {
    const t = `k3y${'Q'.repeat(6)}${i}`, w = `staple${letters(nthWord++)}horse` + 'lantern'
    expect([input, await call(input, both(t, w))]).toEqual([input, both(ph('NEW_TOKEN'), ph('LOOP_PASSWORD'))])
    const u = `k3y${'R'.repeat(6)}${i}`, x = `staple${letters(nthWord++)}horse` + 'lantern'
    expect([input, await call(input, JSON.stringify({ stdout: both(u, x), code: 0 }))]).toEqual([input, JSON.stringify({ stdout: both(ph('NEW_TOKEN'), ph('LOOP_PASSWORD')), code: 0 })])
  }
  // with a number before each line, also where the call only tells of the file
  for (const [i, input] of ([{ paths: ['/app/.env'] }, { command: 'exec web -- cat /app/.env' }, { cmds: ['cat /app/.env'] }] as object[]).entries()) {
    const numbered = (t: string, w: string) => both(t, w).split('\n').map((l, n) => `${n + 1}: ${l}`).join('\n')
    expect([input, await call(input, numbered(`k3y${'U'.repeat(6)}${i}`, `staple${letters(nthWord++)}horse` + 'lantern'))]).toEqual([input, numbered(ph('NEW_TOKEN'), ph('LOOP_PASSWORD'))])
  }
  // the pane says which file each is from
  const from = Object.values((store.get('vault:s1') as any).by as Record<string, string>)
  expect(from).toContain('/app/.env: NEW_TOKEN')
  expect(from.filter(f => /^(?:cat|grep|sh|cd|pwd)\b/.test(f))).toEqual([])
  // one that names no env file, but a folder that is not here: a token counts, a word can be of any file
  for (const [i, input] of ([...['grep -rh TOKEN /app', 'cat /app/config/*', 'grep -r TOKEN /app/config', 'cd /app && tail -n +1 *'].map(command => ({ command })), { command: 'grep', args: '-rh TOKEN /app' }, { command: 'grep', arguments: ['-rh', 'TOKEN', '/app'] }, { command: 'cat', params: ['/app/config/*'] }] as object[]).entries()) {
    const t = `k3y${'S'.repeat(6)}${i}`
    expect([input, await call(input, `NEW_TOKEN=${t}\nLOOP_PASSWORD=marble`)]).toEqual([input, `NEW_TOKEN=${ph('NEW_TOKEN')}\nLOOP_PASSWORD=marble`])
  }
  // what Claude wrote in the call comes back as it is
  const body = `Set A_TOKEN=k3y${'T'.repeat(6)}5 in apps/web/.env`
  expect(await run({ tool: 'mcp__gh__create_issue', title: 'x', body }, JSON.stringify({ number: 3, body }))).toBe(JSON.stringify({ number: 3, body }))
  // one that looks for such a file, or leaves them out, reads none
  for (const [i, input] of [{ pattern: '.env' }, { q: 'TOKEN', filters: { exclude: ['.env'] } }].entries()) { const line = `A_TOKEN=k3y${'T'.repeat(6)}7${i}`; expect([input, await run({ tool: 'mcp__fs__search', path: 'scripts', ...input }, line)]).toEqual([input, line]) }
  // nor does one that prints another file, or a list, and only mentions it
  for (const [input, print] of [[{ command: 'cat notes.sh', description: 'compare with apps/web/.env' }, 'LOOP_PASSWORD=marbleorchardlantern'], [{ command: 'cat /srv/app/run.sh', description: 'compare with /app/.env' }, 'LOOP_PASSWORD=marbleorchardlantern'], [{ command: 'cat /srv/app/run.sh', description: 'see if /app/.env has it too' }, 'LOOP_PASSWORD=marbleorchardlantern'], [{ command: 'ls -la .env', description: 'is it there' }, `A_TOKEN=k3y${'T'.repeat(6)}8`]] as const) expect([input, await call(input, print)]).toEqual([input, print])
  // what it prints of other files here, or of none, stays
  for (const [command, print] of [['cat notes.sh', 'LOOP_PASSWORD=marbleorchardlantern'], ['npm run build', `BUILD_TOKEN=k3y${'T'.repeat(6)}1`], ['cat /srv/x.txt', `A_TOKEN=k3y${'T'.repeat(6)}2`], ['ls /app/*', `A_TOKEN=k3y${'T'.repeat(6)}3`], ['grep -rh TOKEN scripts', `A_TOKEN=k3y${'T'.repeat(6)}4`], ['cat /app/.env; cat notes.sh', 'LOOP_PASSWORD=marbleorchardlantern'], ['cat /app/.env; cat /srv/app/run.sh', 'LOOP_PASSWORD=marbleorchardlantern'], ['git show HEAD~1:apps/old/.env; cat /srv/app/run.sh', 'LOOP_PASSWORD=marbleorchardlantern'], ['ls -la .env', `A_TOKEN=k3y${'T'.repeat(6)}6`]]) expect([command, await call({ command: command! }, print!)]).toEqual([command, print])
})

test('a cd with options is followed, and a script written after a cd has the env files of the project the session started in', async ($, on) => {
  const { run } = await monorepo($, on, { '/p/apps/api/x.ts': '' })
  expect(await run({ tool: 'Bash', command: 'cd -P -- apps/web && cut -d= -f2 .env' }, GH)).toBe(WEB)
})
test('the project is the folder the session started in, wherever the shell stands', async ($, on) => {
  const { run, moveTo } = await monorepo($, on, { '/p/apps/api/x.ts': '' })
  moveTo('/p/apps/api')
  await run({ tool: 'Write', file_path: '/p/show.py', content: "open('apps/' + d + '/.env')" }, 'File created successfully')
  expect(await run({ tool: 'Bash', command: 'python3 show.py' }, GH)).toBe(WEB)
})

test('an env file that a CLAUDE.md imports is read by its path, with a blank in it too', async ($, on) => {
  const { row } = await monorepo($, on, {}, '/h/My Shop')
  const says = (v: string) => `Contents of /h/My Shop/apps/web/.env:\n\nWEB_SECRET=${v}`
  expect(await row(says(GH), 'attachment')).toBe(says(WEB))
})

test('an env file that does not read is told of, and tried again at the next prompt', async ($, on) => {
  const { files, ops, entered } = world(on, {}, { '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  const toasts = toasted(on)
  let isShut = true
  ops.read = async (path: string) => { if (isShut && path === '/p/.env') throw new Error("EACCES: permission denied, open '/p/.env'") }
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await entered($, 'go')
  expect(toasts).toEqual([expect.stringMatching(/^redact: values not masked: can't read \/p\/\.env \(.*\)$/)])
  isShut = false
  expect(await entered($, `use ${ACME}`)).toBe(`use ${ph('A_KEY')}`)
})

test('after a cd, a key that changed in the folder the session started in masks from the next prompt on, as one of the new folder does', async ($, on) => {
  const { store, files, mtimes, entered } = world(on, {}, { '/p/.env': `A_KEY=${ACME}`, '/p/apps/web/.env': `WEB_KEY=${GH}` })
  let here = '/p'
  listed(on, files)
  on('session.cwd', () => ({ value: here }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  here = '/p/apps/web'
  files.set('/p/.env', `A_KEY=${ANT}`)
  mtimes.set('/p/.env', 5)
  expect(await entered($, `use ${ANT} and ${GH}`)).toBe(`use ${ph('A_KEY', 2)} and ${ph('WEB_KEY', 3)}`)
  expect(Object.values((store.get('vault:s1') as any).by)).toEqual(['.env: A_KEY', '.env: A_KEY', 'apps/web/.env: WEB_KEY'])
})

// A named pipe, as the local .env files of 1Password are: `cat` waits for the program behind it.
const pipe = (on: any, answers: () => string | Promise<string>) => {
  const runs: string[] = []
  on('process.spawn', async function* (_$: any, e: any) { runs.push(e.argv.join(' ')); const text = await answers(); if (text) yield { stream: 'stdout', text }; return { value: { code: 0, signal: null } } } as any)
  return runs
}
const until = async (isSo: () => boolean) => { for (let i = 0; !isSo() && i < 200; i++) await new Promise<void>(go => (globalThis as any).setTimeout(go, 5)) }
test('an env file that is a named pipe is read with cat, once a session', async ($, on) => {
  const { files, kinds, reads, mtimes, entered, session } = world(on, {}, { '/p/.env': '', '/p/.env.local': `B_KEY=${ANT}` }), runs = pipe(on, () => `A_KEY=${ACME}\n`)
  kinds.set('/p/.env', 'other')
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  // its time changes as it is read
  for (const [i, text] of ['use', 'and', 'then'].entries()) { mtimes.set('/p/.env', i + 1); expect(await entered($, `${text} ${ACME} ${ANT}`)).toBe(`${text} ${ph('A_KEY')} ${ph('B_KEY', 2)}`) }
  expect([runs, reads.get('/p/.env')]).toEqual([['cat /p/.env'], undefined])
  session.id = 's2'
  expect(await entered($, `use ${ACME}`)).toBe(`use ${ph('A_KEY')}`)
  expect(runs).toHaveLength(2)
})

test('a pipe that gives no answer in 4 seconds is told of and holds nothing up again; once it answers its values are masked', async ($, on) => {
  const { files, kinds, entered, clock } = world(on, {}, { '/p/.env': '', '/p/.env.local': `B_KEY=${ANT}` }), toasts = toasted(on), row = rowOf(mock.session(on))
  let answer = (_: string) => {}
  const runs = pipe(on, () => new Promise<string>(go => { answer = go }))
  kinds.set('/p/.env', 'other')
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  const first = entered($, `use ${ACME} ${ANT}`)
  await until(() => runs.length > 0)
  await clock.advance(4_000)
  // the others of the folder are in all the same
  expect(await first).toBe(`use ${ACME} ${ph('B_KEY')}`)
  expect(await row($, 'see .env', 'u1')).toBe('see .env')
  expect(await entered($, `and ${ACME}`)).toBe(`and ${ACME}`)
  expect([runs, toasts.filter(t => t.includes('/p/.env'))]).toEqual([['cat /p/.env'], [`redact: values not masked: can't read /p/.env (a pipe with no answer)`]])
  // the person allowed it a while later
  answer(`A_KEY=${ACME}\n`)
  await new Promise<void>(go => (globalThis as any).setTimeout(go, 20))
  expect(await row($, `it says ${ACME}`, 'u2')).toBe(`it says ${ph('A_KEY', 2)}`)
  expect([runs.length, toasts.filter(t => t.includes("can't read")).length]).toEqual([1, 1])
})

test('a pipe that gives an empty text, as where the person refused it, is told of and not asked again', async ($, on) => {
  const { files, kinds, entered } = world(on, {}, { '/p/.env': '' }), toasts = toasted(on), runs = pipe(on, () => '')
  kinds.set('/p/.env', 'other')
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  for (const text of ['one', 'two']) await entered($, text)
  expect([runs, toasts]).toEqual([['cat /p/.env'], [`redact: values not masked: can't read /p/.env (a pipe with no text)`]])
})

test('calls that get to a pipe at the same time share one read of it, as two would get a part each', async ($, on) => {
  const runs = pipe(on, () => `WEB_SECRET=${GH}\n`), { kinds, run } = await monorepo($, on, { '/p/apps/web/.env': '' })
  kinds.set('/p/apps/web/.env', 'other')
  const all = await Promise.all([1, 2, 3].map(i => $.tool.call({ tool: 'Bash', command: `cat apps/web/.env # ${i}`, tool_use_id: `t${i}` } as any)))
  expect([all.length, runs]).toEqual([3, ['cat /p/apps/web/.env']])
  expect(await run({ tool: 'Bash', command: 'npm test' }, `key ${GH}`)).toBe(`key ${ph('WEB_SECRET', 2)}`)
})

test("an env file that a search names is read by the path it prints, a blank in it or not", async ($, on) => {
  const V = (n: number) => `k3y${'P'.repeat(8)}${n}`, { run } = await monorepo($, on, { '/p/My Projects/shop/.env': `SHOP_SECRET=${V(1)}`, '/p/My Projects/v1.2/.env.local': `LOCAL_SECRET=${V(2)}`, '/p/My Projects/a/.env': `A_SECRET=${V(3)}` })
  const search = { tool: 'Bash', command: `grep -rnoE '[A-Za-z0-9]{11,}' "My Projects"` }
  expect(await run(search, `My Projects/shop/.env:1:${V(1)}`)).toMatch(/^My Projects\/shop\/\.env:1:\$\{REDACT_\d+:\?SHOP_SECRET\}$/)
  expect(await run({ tool: 'Grep', pattern: 'x', path: 'My Projects' }, `My Projects/v1.2/.env.local:1:${V(2)}`)).toMatch(/:1:\$\{REDACT_\d+:\?LOCAL_SECRET\}$/)
  // a line of context
  expect(await run({ tool: 'Grep', pattern: 'x', path: 'My Projects' }, `My Projects/a/.env-1-${V(3)}`)).toMatch(/-1-\$\{REDACT_\d+:\?A_SECRET\}$/)
})

test('a script that Claude writes has the env files it can read in the vault before it runs', async ($, on) => {
  const { run } = await monorepo($, on)
  await run({ tool: 'Write', file_path: '/p/show.py', content: "for d in os.listdir('apps'): print(open('apps/' + d + '/.env').read()[11:])" }, 'File created successfully at: /p/show.py')
  expect(await run({ tool: 'Bash', command: 'python3 show.py' }, GH)).toBe(WEB)
})

test('a skill or a typed command that runs a shell command as it loads has what that prints masked', async ($, on) => {
  let text = ''
  on('skill.prompt', () => ({ text }))
  on('classic.PreSkillShellCommand', () => ({}) as any)
  const { store } = await monorepo($, on)
  const loads = async (skill: string, commands: string[], prints: string) => {
    for (const command of commands) await ($ as any).classic.PreSkillShellCommand({ hook_event_name: 'PreSkillShellCommand', tool_name: 'Bash', tool_input: { command }, tool_use_id: 't', command_name: skill, invoked_by: 'user' })
    text = prints
    return ((await $.skill.prompt({ skill, text: 'x' } as any)) as any).text
  }
  expect(await loads('conf', ['cut -d= -f2 apps/*/.env', 'date'], `the token is ${GH} today`)).toBe(`the token is ${WEB} today`)
  // one that git has from before, and another session's value from the store
  expect(await loads('old', ['git show HEAD~1:services/.env'], `NEW_TOKEN=k3yPPPPPPP9`)).toBe(`NEW_TOKEN=${ph('NEW_TOKEN', 3)}`)
  store.set('vault:s2', { at: 39 * DAY, n: 1, ph: { [ph('OTHER')]: 'theirs-only-k3y9' } })
  expect(await loads('peek', ['cat ~/.claude/plugins/store/redact_x.json'], `"${ph('OTHER')}": "theirs-only-k3y9"`)).not.toContain('theirs-only')
  // a skill that runs none is masked as any text
  expect(await loads('plain', [], `NEW_TOKEN=k3yPPPPPPP8 and ${GH}`)).toBe(`NEW_TOKEN=k3yPPPPPPP8 and ${WEB}`)
})

test('the lines a call prints of an env file are masked where the file itself is out of reach', LONG, async ($, on) => {
  const { run } = await monorepo($, on, { '/p/.env': 'X=1', '/p/notes.sh': '' })
  let n = 0
  const v = () => `k3y${'Z'.repeat(6)}${++n}`, one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), T = ph('NEW_TOKEN')
  for (const [command, print] of [
    ['git show HEAD~3:services/api/.env', x => `NEW_TOKEN=${x}`], ['echo "$(git show "HEAD~3:services/api/.env")"', x => `NEW_TOKEN=${x}`], ['echo "is: $(ssh web cat "/srv/.env") $(date "+%F")"', x => `NEW_TOKEN=${x}`], ['ssh web cat /srv/app/.env', x => `export NEW_TOKEN='${x}' # prod`], ["ssh web 'cat /srv/app/.env'", x => `NEW_TOKEN="${x}"`], ['docker compose exec web cat .env', x => `A=1\nNEW_TOKEN=${x}`],
    ['ssh web grep -rn TOKEN /srv', x => `/srv/api/.env:12:NEW_TOKEN=${x}`], ['ssh web grep -r TOKEN /srv', x => `/srv/my api/.env:NEW_TOKEN=${x}`], ['ssh web head /srv/*/x', x => `==> /srv/x/.env <==\nNEW_TOKEN=${x}`],
    ['sops -d secrets/prod.enc.env', x => `NEW_TOKEN=${x}`], ['gpg -d .env.gpg', x => `gpg: encrypted with 1 key\nnew_token=${x}`], ['kubectl exec web -- cat app.env', x => `NEW_TOKEN=${x}`], ['X=1 sudo -u deploy ssh web cat /srv/app/.env 2>&1', x => `NEW_TOKEN=${x}`], ['ssh web <<EOF\ncat /srv/app/.env\nEOF', x => `NEW_TOKEN=${x}`], ['diff .env <(ssh web cat /srv/app/.env)', x => `1c1\n< X=1\n---\n> NEW_TOKEN=${x}`],
    // files of this machine that redact can't read as they were
    ['sudo cat /srv/x/.env', x => `NEW_TOKEN=${x}`], ["cat $(git ls-files | grep '\\.env')", x => `NEW_TOKEN=${x}`], ['git checkout -q other && cat .env; git checkout -q master', x => `NEW_TOKEN=${x}`], ['cat $APP_HOME/.env', x => `NEW_TOKEN=${x}`], ['cp /mnt/x .env.old; cat .env.old; rm .env.old', x => `NEW_TOKEN=${x}`],
    // a diff as Read numbers it, in colour, with git's graph beside it, by word, and who wrote each line
    ['cat c.patch', x => `1\tdiff --git a/apps/old/.env b/apps/old/.env\n2\t--- a/apps/old/.env\n3\t+++ b/apps/old/.env\n4\t-NEW_TOKEN=${x}`], ['git log --graph -p', x => `* commit 1a2b3c4\n| --- a/apps/old/.env\n| +++ b/apps/old/.env\n| -NEW_TOKEN=${x}`],
    ['git log --graph -p -- apps/old/.env', x => `* commit 1a2b3c4\n  \n  diff --git a/apps/old/.env b/apps/old/.env\n  new file mode 100644\n  --- /dev/null\n  +++ b/apps/old/.env\n  @@ -0,0 +1 @@\n  +NEW_TOKEN=${x}`],
    ['git diff --word-diff', x => `--- a/apps/old/.env\n+++ b/apps/old/.env\n[-NEW_TOKEN=${x}-]{+OLD=1+}`], ['git diff --word-diff=plain --word-diff-regex=.', x => `+++ b/apps/old/.env\nNEW_TOKEN=[-${x}-]{+1+}`],
    ['git blame HEAD~1 -- apps/old/.env', x => `^1a2b3c4 (Ann Lee 2026-12-01 10:00:00 +0100 1) NEW_TOKEN=${x}`], ['git blame -s HEAD~1 -- apps/old/.env', x => `^1a2b3c4 1) NEW_TOKEN=${x}`], ['git archive HEAD~1 apps/old/.env | tar -xO', x => `NEW_TOKEN=${x}`],
    // one side of a diff comes from a command
    ['diff -u .env <(git show HEAD~1:.env)', x => `--- .env\t2026-12-30 10:00\n+++ /dev/fd/63\t2026-12-30 10:00\n@@ -1 +1 @@\n-X=1\n+NEW_TOKEN=${x}`], ['git show HEAD~1:.env | diff -u .env -', x => `--- .env\t2026-12-30 10:00\n+++ -\t2026-12-30 10:00\n@@ -1 +1 @@\n-X=1\n+NEW_TOKEN=${x}`], ['diff -u <(ssh web cat /srv/app/.env) .env', x => `--- /dev/fd/63\n+++ .env\n@@ -1 +1 @@\n-NEW_TOKEN=${x}\n+X=1`], ['git diff --no-index .env <(ssh web cat /srv/app/.env)', x => `diff --git a/.env b/dev/fd/63\n--- a/.env\n+++ b/dev/fd/63\n@@ -1 +1 @@\n-X=1\n+NEW_TOKEN=${x}`],
    ['git log -p -- services/api/.env | grep TOKEN', x => `+NEW_TOKEN=${x}`], ['git stash show -p -- services/.env | grep "^+"', x => `+NEW_TOKEN=${x}`],
    // behind other text, and the line from above a change that a patch has in its header
    ['echo "it was $(git show HEAD~3:services/api/.env)"', x => `it was NEW_TOKEN=${x}\nA=1`], ['echo "it was $(git show "HEAD~3:services/api/.env")"', x => `it was export NEW_TOKEN=${x}`], ['echo "[$(git show HEAD~3:services/api/.env)]"', x => `[NEW_TOKEN=${x}\nA=1]`],
    ['echo "old:$(git show HEAD~3:services/api/.env)"', x => `old:NEW_TOKEN=${x}\nA=1`], ['echo "old: $(git show HEAD~3:services/api/.env)"', x => `old: new_token=${x}`], ["git show HEAD~3:services/api/.env | sed 's/^/old:/'", x => `old:A=1\nold:new_token=${x}`], ['git show HEAD~3:services/api/.env', x => `A=1\n# NEW_TOKEN=${x}`], ["ssh web cat /srv/app/.env | awk '{print NR\") \"$0}'", x => `1) A=1\n2) export NEW_TOKEN=${x}`],
    ['git show HEAD~1 -- apps/old/.env', x => `--- a/apps/old/.env\n+++ b/apps/old/.env\n@@ -5,4 +5,4 @@ NEW_TOKEN=${x}\n A=1\n-B=1\n+B=2`], ['git log -p -1 -- apps/old/.env', x => `+++ b/apps/old/.env\n@@ -5 +5 @@ new_token=${x}\n-B=1`], ['git show --cc HEAD~1', x => `+++ b/apps/old/.env\n@@@ -5,4 -5,4 +5,4 @@@ export NEW_TOKEN=${x}\n  A=1`], ['git show HEAD~1 -- apps/old/.env | grep TOKEN', x => `@@ -5,4 +5,4 @@ NEW_TOKEN=${x}`],
    // picked by name from folders redact does not look through
    ['find / -name .env -exec cat {} +', x => `NEW_TOKEN=${x}`], ["find ~ -name '*.env' | xargs cat", x => `NEW_TOKEN=${x}`], ["grep -rh --include='.env*' TOKEN /srv", x => `NEW_TOKEN=${x}`], ["rg -IN --hidden -g '.env' TOKEN /srv", x => `NEW_TOKEN=${x}`], ["locate .env | grep '/\\.env$' | xargs cat", x => `NEW_TOKEN=${x}`], ["cat $(git ls-files '*.env')", x => `NEW_TOKEN=${x}`],
    ["ssh web 'cd /srv/app && sudo cat .env'", x => `NEW_TOKEN=${x}`], ["kubectl get cm app -o jsonpath='{.data.\\.env}'", x => `NEW_TOKEN=${x}`], ['tar -xzOf backup.tgz app/.env', x => `NEW_TOKEN=${x}`], ['curl -s https://files.example.com/app/.env', x => `NEW_TOKEN=${x}`], ['gh api repos/o/r/contents/app/.env --jq .content | base64 -d', x => `NEW_TOKEN=${x}`], ['python3 fetch.py /srv/app/.env', x => `NEW_TOKEN=${x}`],
    ['git diff HEAD~1', x => `diff --git a/services/api/.env b/services/api/.env\n--- a/services/api/.env\n+++ b/services/api/.env\n@@ -1 +1 @@\n-NEW_TOKEN=${x}`], ['git log -p', x => `--- /dev/null\n+++ b/services/api/.env\n+NEW_TOKEN=${x}`],
  ] as [string, (x: string) => string][]) {
    const x = v()
    expect([command, one(await run({ tool: 'Bash', command }, print(x)))]).toEqual([command, print(T)])
  }
  // in a loop, a group, a function of its own or another shell it is still that file alone, so that a word counts
  for (const [i, command] of ['for d in a b; do git show HEAD~1:$d/.env; done', '{ git show HEAD~1:a/.env; }', 'if true; then git show HEAD~1:a/.env; fi', 'f() { git show "$1:a/.env"; }; f HEAD~1', 'case a in a) git show HEAD~1:a/.env;; esac', 'bash -c "git show HEAD~1:a/.env"', "sudo sh -ec 'cat /srv/x/.env'", 'eval git show HEAD~1:a/.env', 'git show HEAD~1:a/.env | while read -r l; do echo "$l"; done', 'echo ${ git show HEAD~1:a/.env; }', 'git show HEAD~1:a/.env | cat -', 'echo "$(git show HEAD~1:a/.env | paste -sd, -)"',
    'git show HEAD~1:a/.env | grep PASS; git show HEAD~1:a/.env | grep KEY', "ssh web 'cat /srv/x/.env'; ssh web 'cat /srv/x/.env'", 'ssh web cat /srv/x/.env; ssh web cat /srv/x/.env', 'sudo cat /srv/x/.env; sudo cat /srv/x/.env | wc -l', 'F=a/.env; git show HEAD~1:$F', 'git archive HEAD~1 a/.env | tar -xO', 'git archive HEAD~1 a/.env | tar xOf -', 'comm -13 <(sort .env) <(git show HEAD~1:.env | sort)', 'f() { git show "HEAD~1:$1"; }; f a/.env', 'f() { local x=$1; ssh web cat $x; }; f /srv/x/.env', 'f() { for x in "$@"; do git show HEAD~1:$x; done; }; f a/.env b/.env', "bash -c 'git show HEAD~1:$1' _ a/.env", 'set -- a/.env; git show HEAD~1:$1'].entries()) {
    const word = `staple${'abcdefghijklmnopqrstuvwxyz'[i]}horse` + 'battery'
    expect([command, one(await run({ tool: 'Bash', command }, `LOOP_PASSWORD=${word}`))]).toEqual([command, `LOOP_PASSWORD=${ph('LOOP_PASSWORD')}`])
  }
  // its name can come from a variable, or be given to a function, a loop or another shell
  const old = 'apps/old/.env', ask = 'git show "HEAD~1:$1"'
  for (const command of [`F=${old}; git show "HEAD~1:$F"`, `D=apps/old; F=$D/.env; git show HEAD~1:\${F}`, 'F=/srv/app/.env; ssh web cat $F', `for f in README.md ${old}; do git show HEAD~1:$f; done`, `show() { ${ask}; }; show ${old}`, 'f() { ssh web cat "$1"; }; f /srv/app/.env', `bash -c '${ask}' _ ${old}`, `eval 'f=${old}; git show HEAD~1:$f'`, `F=${old} bash -c 'git show HEAD~1:$F'`,
    `while read -r f; do git show "HEAD~1:$f"; done <<< ${old}`, `echo ${old} | while read -r f; do git show "HEAD~1:$f"; done`, `echo ${old} | xargs -I{} git show HEAD~1:{}`, `printf '%s\\n' ${old} | xargs -I{} sh -c 'git show HEAD~1:{}'`, `git show HEAD~1:$(echo ${old})`, `set -- ${old}; ${ask}`, `F=${old}; python3 fetch.py $F`]) { const x = v(); expect([command, one(await run({ tool: 'Bash', command }, `NEW_TOKEN=${x}`))]).toEqual([command, `NEW_TOKEN=${T}`]) }
  // on one line all of it can be the first one's value, as a dotenv reader has it
  for (const [command, print] of [['echo it was $(git show HEAD~3:services/api/.env)', x => `it was A=1 NEW_TOKEN=${x}`], ['git show HEAD~3:services/api/.env | paste -sd,', x => `A=1,NEW_TOKEN=${x},B=2`]] as [string, (x: string) => string][]) { const x = v(); expect([command, (await run({ tool: 'Bash', command }, print(x))).includes(x)]).toEqual([command, false]) }
  // a password that is a word counts where all that is printed is of that file
  const word = 'correct' + 'horsebattery'
  for (const [command, is] of [['git show HEAD~3:services/old/.env', true], ['ssh web cat /srv/app/.env | grep PASS', true], ['git show HEAD~3:services/old/.env; cat notes.sh', false], ['for f in README.md a/.env; do git show HEAD~1:$f; done', false], ['f() { git show HEAD~1:$1; }; f README.md; f a/.env', false], ['git show HEAD~1:a/{x.sh,.env}', false]] as const) expect([command, one(await run({ tool: 'Bash', command }, `OLD_PASSWORD=${word}${is ? '' : is}`))]).toEqual([command, `OLD_PASSWORD=${is ? ph('OLD_PASSWORD') : `${word}false`}`])
  const x = v()
  expect(one(await run({ tool: 'mcp__fs__read', path: 'services/api/.env' }, JSON.stringify({ content: `A=1\nNEW_TOKEN=${x}\n` })))).toBe(JSON.stringify({ content: `A=1\nNEW_TOKEN=${T}\n` }))
  // a private key kept on one line, whose \\n is no end of the line
  const pem = ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', 'MIIEv' + 'QIBADANBgkqhkiG9w0BAQEFAASCBKcw', '-----END ' + 'PRIV' + 'ATE KEY-----'].join('\\n')
  expect(one(await run({ tool: 'Bash', command: 'git show HEAD~1:services/api/.env' }, `SIGNING_KEY="${pem}"`))).toBe(`SIGNING_KEY="${ph('SIGNING_KEY')}"`)
})

// Each key was kept with all the rest of its line, which is too much for the vault from some 60 keys on.
test('hundreds of keys on one line of an env file that is gone are known each by itself, whatever parts them, and fill no vault', LONG, async ($, on) => {
  const { run } = await monorepo($, on), was = 'echo "was: $(git show HEAD~1:apps/old/.env | jq -Rs .)"', all = <T,>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i)), test = { tool: 'Bash', command: 'npm test' }
  const parted: [string, string, string?][] = [['\\n', ''], ['\\r\\n', '\\"'], ['\\\\n', '\\\\\\"'], [' ', ''], [',', '"'], ['","', ''], ["', '", '"'], ["\\n', '", '"'], ['<br>', '&quot;'], ['<br>', '"'], ['\\n', '"'], ['\\r\\n', "'"], ['&#10;', ''], ['\\n', '&quot;'], ['","', '&quot;'], ['|', "'"], ['~', ''], ['^@', ''], ['\0', ''], ['$', ''], [', ', '"'], [' | ', ''], ['; ', "'"]]
  // three keys on each line, sixty, and then hundreds, the last of which are known too
  for (const [lines, count] of [[parted, 3], [parted, 60], [parted.slice(0, 1), 240], [parted.slice(4, 5), 240]] as const) for (const key of count === 3 ? ['KEY'] : ['KEY', 'key']) {
    // none is the start of another
    const value = (i: number, n: number) => `k3y${letters(i + 26)}${key[0]}${'Z'.repeat(6)}${count}x${n}q`, values = lines.flatMap((_, i) => all(count, n => value(i, n))), left = (s: string) => values.filter(v => s.includes(v))
    const said = await run({ tool: 'Bash', command: was }, lines.map(([sep, open, close = open], i) => `was: ${all(count, n => `${key}_${n}_${key}=${open}${value(i, n)}${close}`).join(sep)}`).join('\n'))
    // each comes back alone too
    expect([count, key, said.includes('too many values'), left(said), left(await run(test, values.map(v => `at ${v}.`).join('\n')))]).toEqual([count, key, false, [], []])
  }
  // one with blanks is known whole, and nothing of what stands behind it
  for (const [i, [sep, open, close = open]] of parted.entries()) if (sep !== ' ') {
    const x = `correct horse ${letters(i + 26)} staple`
    await run({ tool: 'Bash', command: was }, `was: ${all(12, n => n === 5 ? `A${i}_PASSWORD=${open}${x}${close}` : `B_${n}=${open}${n}${close}`).join(sep)}`)
    expect([sep, open, (await run(test, `at ${x}.`)).replace(/REDACT_\d+/, 'REDACT_1')]).toEqual([sep, open, `at ${ph(`A${i}_PASSWORD`)}.`])
  }
  // more than one thing can part them
  for (const key of ['M', 'm']) {
    const mixed = all(60, n => `k3y${key}${'O'.repeat(6)}${n}q`)
    await run({ tool: 'Bash', command: was }, `was:${mixed.map((v, n) => `${[' ', ';', '~'][n % 3]}${key}_${n}=${v}`).join('')}`)
    expect([key, (await run(test, mixed.map(v => `at ${v}.`).join('\n'))).match(/k3y/g)]).toEqual([key, null])
  }
  // And a number, the mark of a diff or a `#` can stand before each: that stays, as does what parts them. Of a few behind a key in lower case,
  // or parted by a `;`, the rest of the line can be a part of the value.
  for (const is of [['='], [' = ', '='], [': ']]) for (const [key, count] of [['FA_KEY', 6], ['FA_KEY', 14], ['fa_key', 6]] as const) {
    const marked = [(n: number) => `${n}:`, () => '-', () => '- ', (n: number) => n % 3 ? '' : '# ', (n: number) => n % 3 ? '+' : '+#', (n: number) => `${n}:- `].flatMap(by => [',', ', ', '|', ' | ', ' ', ';'].map(sep => ({ by, sep }))), value = (i: number, n: number) => `k3y${letters(i + 26)}${letters(is.join('').length)}${key[0]}${'V'.repeat(6)}${count}x${n}q`
    const text = (of: (i: number, n: number) => string) => marked.map(({ by, sep }, i) => `was: ${all(count, n => `${by(n)}${n % 2 ? '2' : ''}${key}_${n}${is[n % is.length]}${of(i, n)}`).join(sep)}`), lines = (s: string) => s.replace(/\$\{REDACT_[^}]*\}/g, '§').split('\n').filter((_, i) => key === 'FA_KEY' && marked[i]!.sep !== ';')
    const said = await run({ tool: 'Bash', command: 'echo "was: $(git show HEAD~1:apps/old/.env | paste -sd,)"' }, text(value).join('\n')), alone = await run(test, marked.flatMap((_, i) => all(count, n => `at ${value(i, n)}.`)).join('\n'))
    // of a few that are written in two ways, one in the other way can be a part of the value before it, and goes with that
    const isTwo = is.length > 1 && count < 10
    expect([is, key, count, isTwo ? said.match(/k3y/g) : lines(said), alone.match(/k3y/g)]).toEqual([is, key, count, isTwo ? null : lines(text(() => '§').join('\n')), null])
  }
  // so are those behind thousands of others
  const late = ['1q', '2q', '3q'].map(end => `k3y${'M'.repeat(6)}${end}`), filler = `was: ${all(240, n => `F_${n}=1`).join(' ')}\n`.repeat(25)
  await run({ tool: 'Bash', command: was }, `${filler}was: A_KEY="${late[0]}" B_KEY=${late[1]}, C_KEY='${late[2]}'`)
  const said = await run(test, late.map(v => `at ${v}.`).join('\n'))
  expect(late.filter(v => said.includes(v))).toEqual([])
  // the last one, with a NUL and other text behind it
  const x = `k3y${'N'.repeat(6)}1`
  await run({ tool: 'Bash', command: was }, `was: A_KEY=${x}\0done`)
  expect(await run(test, `at ${x}.`)).not.toContain(x)
  // what stands between the values stays
  const list = (of: (n: number) => string) => `was: [${all(12, n => `"L${n}_KEY=${of(n)}"`).join(', ')}`
  expect((await run({ tool: 'Bash', command: was }, list(n => `k3y${'W'.repeat(6)}${n}q`))).replace(/REDACT_\d+/g, 'REDACT_1')).toBe(list(n => ph(`L${n}_KEY`)).slice(0, -1))
})
// Kept with each key before it, any of these made the rest of such a list a value of its own.
test('a list of keys that has a password, a private key, connection strings or long values in it fills no vault either, and keeps them', LONG, async ($, on) => {
  const { run } = await monorepo($, on), all = <T,>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i))
  let n = 0
  const v = () => `k3y${'P'.repeat(6)}${++n}q`, pem = (x: string) => ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', ...all(12, i => `MIIE${x}${'QIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj/A'}${i}`), '-----END ' + 'PRIV' + 'ATE KEY-----']
  const kinds: [string, (x: string) => string[]][] = [
    ['a password', x => [`password=${x}`]], ['a key in capitals', x => [`Z_KEY=${x}`]], ['a private key', x => [`signing=${pem(x).join('\\n')}`]], ['a private key with blanks', x => [`SIGNING=${pem(x).join(' ')}`]],
    ['connection strings', x => all(8, i => `db${i}_dsn=host=db${i} port=5432 user=app password=${x}${i} dbname=app`)], ['more of them', x => all(8, i => `DB${i}_DSN=host=db${i} port=5432 user=app password=${x}${i} dbname=app`)],
    ['values with a key', x => all(60, i => `label${i}=app=${x}${i}`)],
  ]
  for (const [kind, more] of kinds) for (const sep of [' ', '\\n', '~']) for (const key of ['KEY', 'key']) {
    const x = v(), y = v(), said = await run({ tool: 'Bash', command: 'echo "was: $(git show HEAD~1:apps/old/.env | jq -Rs .)"' }, `was: ${[...all(60, i => `${key}_${i}=${y}${i}`), ...more(x), `last=${y}z`].join(sep)}`)
    expect([kind, sep, key, said.includes('too many values'), said.includes(x), said.includes(y)]).toEqual([kind, sep, key, false, false, false])
  }
  // a password, JSON, a URL and a text in quotes that have such keys in them are whole, as each part of them is too short to be known
  for (const [i, value] of ['aB3$dE=5fG7h', '{aB3dE5fG7h', '{"a":["B=1","c=2","D=3","e=4","F=5"],"password":"hunter2x"}', '"abc B=1 def=2 $x=3"', 'Server=db;Uid=me;Pwd=Hunter2', 'ab$C=d#e%f'].entries()) for (const key of ['L', 'l']) {
    const said = await run({ tool: 'Bash', command: 'echo $(git show HEAD~1:apps/old/.env)' }, all(30, n => n === 9 ? `${key}_PASSWORD=${value}` : `${key}_${n}=${n}`).join(' '))
    expect([i, key, said.replace(/REDACT_\d+/g, 'REDACT_1').replace(/"/g, '')]).toEqual([i, key, all(30, n => n === 9 ? `${key}_PASSWORD=${ph('L_PASSWORD')}` : `${key}_${n}=${n}`).join(' ')])
  }
  // a connection string whose keys are parted as those of the list are, or by what parts a tenth of them
  for (const [i, value] of [(p: string) => `host=db user=app password=${p} dbname=app`, (p: string) => `DRIVER={SQL Server};SERVER=db;DATABASE=app;UID=sa;PWD=${p}`, (p: string) => `Server=db;Initial Catalog=app;User ID=me;Password=${p};Connection Timeout=30;Application Name=web;Max Pool Size=9`].entries()) for (const key of ['L', 'l']) {
    const p = `Hu${key}t${i}r`, said = await run({ tool: 'Bash', command: 'echo $(git show HEAD~1:apps/old/.env)' }, all(12, n => n === 9 ? `${key}_DSN=${value(p)}` : `${key}_${n}=${n}`).join(' '))
    expect([i, key, said.includes(p)]).toEqual([i, key, false])
  }
  // the options of a program, behind a key in capitals
  expect(await run({ tool: 'Bash', command: 'echo $(git show HEAD~1:apps/old/.env)' }, all(12, n => n === 9 ? 'JAVA_OPTS=-Da=1 -Db.c=2 -Dg.password=Hunt3r -Dh=4' : `L_${n}=${n}`).join(' '))).not.toContain('Hunt3r')
  // few keys on a line, but with thousands of characters each
  const long = (x: string, i: number) => `${x}${i}`.repeat(180), x = v(), said = await run({ tool: 'Bash', command: 'echo "was: $(git show HEAD~1:apps/old/.env | jq -Rs .)"' }, all(4, l => `was: ${all(8, i => `CERT_${l}_${i}=${long(x, l * 8 + i)}`).join('\\n')}`).join('\n'))
  expect([said.includes('too many values'), said.includes(x)]).toEqual([false, false])
})
// A value ends where the next key starts, but one that has keys of its own is kept whole.
test('a private key without quotes, JSON, a URL and options are whole on a line with more keys, also behind other text', LONG, async ($, on) => {
  const { run } = await monorepo($, on), all = <T,>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i))
  let n = 0
  const v = () => `k3y${'Y'.repeat(6)}${++n}q`, pem = (x: string) => ['-----BEGIN ' + 'PRIV' + 'ATE KEY-----', ...all(12, i => `MIIE${x}${'QIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj/A'.repeat(2)}${i}`), '-----END ' + 'PRIV' + 'ATE KEY-----'].join('\\n')
  for (const [command, sep, count] of [['echo $(git show HEAD~1:apps/old/.env)', ' ', 4], ['echo $(git show HEAD~1:apps/old/.env)', ' ', 30], ['echo "was: $(git show HEAD~1:apps/old/.env | paste -sd,)"', ',', 30], ['echo "was: $(git log -p | paste -sd,)"', ',', 4], ['echo "was: $(git log -p | paste -sd,)"', ',', 30]] as const) {
    const x = v(), said = await run({ tool: 'Bash', command }, `${command.includes('was') ? 'was: ' : ''}${all(count, i => i === 2 ? `SIGNING_KEY=${pem(x)}` : `K_${i}=${i}`).join(sep)}`)
    expect([command, count, said.includes(x), said.includes(`K_${count - 1}=${count - 1}`)]).toEqual([command, count, false, true])
  }
  const own = [(x: string) => `{"db":{"password":"${x}"},"args":["MODE=prod","REGION=eu"],"text":"${'a word '.repeat(30)}"}`, (x: string) => `{"cmd":"FOO=1 BAR=2 run","password":"${x}"}`, (x: string) => `-Xmx1g  -DFOO=bar -DDB_PASSWORD=${x}`, (x: string) => `https://h.example/${'a/'.repeat(100)}?sv=1&ss=2&srt=3&sp=4&se=5&st=6&sig=${x}`, (x: string) => `-Da.b=1 -Dc.d=2 -De.f=3 -Dg.password=${x} ${'-Dh.i=1 '.repeat(20)}-Dj=9`]
  for (const [i, value] of own.entries()) for (const before of ['PORT=3000\n', 'was: ']) {
    const x = v(), printed = await run({ tool: 'Bash', command: before === 'was: ' ? 'echo "was: $(git show HEAD~1:apps/old/.env | grep SECRET)"' : 'git show HEAD~1:apps/old/.env' }, `${before}APP_SECRET=${value(x)}\nA=1`)
    expect([i, before, printed.replace(/REDACT_\d+/g, 'REDACT_1')]).toEqual([i, before, `${before}APP_SECRET=${ph('APP_SECRET')}\nA=1`])
  }
  for (const before of ['PORT=3000\n', 'was: ']) for (const word of ['a', 'a \\"']) { const x = v(); expect([before, word, (await run({ tool: 'Bash', command: before === 'was: ' ? 'echo "was: $(git show HEAD~1:apps/old/.env | grep SECRET)"' : 'git show HEAD~1:apps/old/.env' }, `${before}APP_SECRET="${word} BAR=2 ${x}" B=1`)).replace(/REDACT_\d+[a-z]*/, 'REDACT_1')]).toEqual([before, word, `${before}APP_SECRET="${ph('APP_SECRET')}" B=1`]) }
  for (const before of ['PORT=3000\n', 'was: ']) { const x = `Hu${before[0]}t3r`; expect([before, (await run({ tool: 'Bash', command: before === 'was: ' ? 'echo "was: $(git show HEAD~1:apps/old/.env | grep opts)"' : 'git show HEAD~1:apps/old/.env' }, `${before}java_opts=-Da=1 -Db=2 -Dc=3 -Dg.password=${x} -Dh=4`)).includes(x)]).toEqual([before, false]) }
  // a long line with a few keys in capitals has each by itself
  const few = (of: (i: number) => string) => all(4, i => `A${i}_KEY=${of(i)}`).join(' '), w = v()
  expect((await run({ tool: 'Bash', command: 'echo $(git show HEAD~1:apps/old/.env)' }, few(i => `${w}${i}`.repeat(6)))).replace(/REDACT_\d+/g, 'REDACT_1')).toBe(few(i => ph(`A${i}_KEY`)))
  // where nothing says whose line it is, one goes on behind a blank where that looks secret too, but not on each line of a log
  const loose = (text: string) => run({ tool: 'Bash', command: 'echo "was: $(git show HEAD~1 | grep _)"' }, text)
  for (const [i, line] of [(x: string) => `AUTH_HEADER=Bearer ${x}`, (x: string) => `A_DSN=host=db user=app password=${x} dbname=app`, (x: string) => `A_DSN=Server=db;Initial Catalog=app;User ID=me;Password=${x};`, (x: string) => `A_KEY=${pem(x)}`, (x: string) => `A_KEY="${x} and words"`].entries()) { const x = v(); expect([i, (await loose(`was: ${line(x)}`)).includes(x)]).toEqual([i, false]) }
  // one that its line starts with goes on whatever stands there, and however many there are
  const many = v(), words = v()
  expect((await loose(`-A_KEY=${words} and words`)).replace(/REDACT_\d+/, 'REDACT_1')).toBe(`-A_KEY=${ph('A_KEY')}`)
  expect(await loose(all(30, i => `+D${i}_DSN=host=db user=app password=${many}${i} dbname=app`).join('\n'))).not.toContain(many)
  for (const q of ['', '"']) { const y = v(), z = v(), log = (of: (i: number) => string) => all(30, i => `at A_KEY=${q}${of(i)}${q} make id ${z}${i}`).join('\n'); expect((await loose(log(i => `${y}${i}`))).replace(/\$\{REDACT_\d+/g, '${REDACT_1')).toBe(log(() => ph('A_KEY'))) }
})
// They have a key in front and many more on each line, but are no env file's.
test('the logs of a service that git or another machine prints stay as they are and fill no vault, but for a token in one', LONG, async ($, on) => {
  const { run } = await monorepo($, on), hex = (n: number, i: number) => Array.from({ length: n }, (_, j) => ((i * 7919 + j * j * 31 + i * j) % 16).toString(16)).join('')
  const formats: ((i: number) => string)[] = [
    i => `time="2026-12-31T10:00:00Z" level=info msg="request done" method=GET path=/api/v1/orders/${i} status=200 request_id=${hex(16, i)} trace_id=${hex(32, i + 7)} user_agent="Mozilla/5.0 (X11; Linux x86_64)"`,
    i => `level=info ts=2026-12-31T10:00:00Z msg=done request_id=${hex(16, i)}`, i => `level=info,ts=2026-12-31T10:00:00Z,msg=done,request_id=${hex(16, i)}`, i => `ts=1767175200 caller=main.go:${i} level=warn component=api err="context canceled" id=${hex(20, i)}`, i => `2026-12-31 10:00:00 INFO done status=200 id=${hex(20, i)}`, i => JSON.stringify({ level: 'info', id: hex(20, i), path: `/orders/${i}` }),
  ]
  for (const [i, line] of formats.entries()) for (const command of ['docker logs web', 'kubectl logs web --tail=400', "ssh web 'journalctl -u web -n 400 -o cat'"]) {
    const text = Array.from({ length: 400 }, (_, n) => line(n)).join('\n')
    expect([i, command, await run({ tool: 'Bash', command }, text) === text]).toEqual([i, command, true])
  }
  // with two keys, one, plain lines between them, and another text behind the first value, on many lines and on a few
  const short: ((i: number) => string)[] = [
    i => `level=info request_id=${hex(16, i)}`, i => `user=42 request_id=${hex(16, i)}`, i => `msg="request done" trace_id=${hex(32, i)}`, i => `msg='request done' trace_id=${hex(32, i)}`, i => `trace_id=${hex(32, i)} span_id=${hex(16, i)} INFO GET /orders/1 200`, i => `trace_id=${hex(32, i)} INFO GET /orders/1 200`, i => `level=info Container ${hex(20, i)} started`, i => `msg=token renewed id=${hex(20, i)}`, i => `digest=${hex(64, i)} size=12`, ...['/orders?page=1', '10.0.0.1,10.0.0.2', 'https://h.example/p?q=1&b=2;c=3', '{app="web"}', '{app="web", env="prod"}', '[1,2]', '-3', 'a;b', 'a|b', "it's", '', 'Zm9v=='].map(first => (i: number) => `path=${first} status=200 request_id=${hex(32, i)}`), i => `labels={app="web"} request_id=${hex(32, i)} ctx={"a":1}`, i => `tags=[a,b] ${hex(32, i)} [1]`, i => `delta=-3 items of ${hex(32, i)}`, i => `TraceId=${hex(32, i)} SpanId=${hex(16, i)}`, i => i % 2 ? `level=info msg=done id=${hex(20, i)}` : 'Server started on port 3000',
    i => `web-1  | level=info request_id=${hex(16, i)}`, i => `[pod/web-1/web] level=info request_id=${hex(16, i)}`, i => `id=${hex(20, i)}\tlevel=info`, i => `level=info;request_id=${hex(16, i)}`, i => `host=web1 user=app trace=${hex(32, i)} GET /`, i => i % 3 ? `level=info msg=done id=${hex(20, i)}` : `session${i}=${hex(32, i)}`,
  ]
  for (const [i, line] of [...short, (i: number) => `etag=${hex(32, i)}`].entries()) for (const n of i < short.length ? [400, 3, 1] : [400]) {
    const text = Array.from({ length: n }, (_, j) => line(j + 1)).join('\n')
    expect([i, n, await run({ tool: 'Bash', command: 'docker logs web' }, text) === text]).toEqual([i, n, true])
  }
  // nor does one of its lines among those of an env file
  for (const line of ['level=info request_id=', 'level=info,request_id=', 'level=info|request_id=', 'level=info request done id=']) {
    const among = `port=1\nregion=eu\nmode=prod\n${line}${hex(32, 5)}`
    expect(await run({ tool: 'Bash', command: 'ssh web cat /srv/app/settings' }, among)).toBe(among)
  }
  // an option ends what the one before it has
  expect((await run({ tool: 'Bash', command: 'docker logs web' }, `cmake -DBUILD_TYPE=Release -DGIT_TOKEN=k3y${'L'.repeat(6)}2 ..`)).replace(/REDACT_\d+/, 'REDACT_1')).toBe(`cmake -DBUILD_TYPE=Release -DGIT_TOKEN=${ph('DGIT_TOKEN')} ..`)
  // Such a line is an env file's too where its value has quotes, options, JSON, a way to log in or a comment, or is a connection string,
  // where another line is one for sure, and where its key says that it is secret, on many lines as well.
  for (const [i, line] of [(x: string) => `session=${x} # of the shop`, (x: string) => `Connected to web.\napi_key=${x}`, (x: string) => `greeting="hello world"\napi_key="${x}"`, (x: string) => `java_opts=-Xmx1g -Dg.password=${x} -Dh=4`, (x: string) => `config={ "a": 1, "password": "${x}" }`, (x: string) => `# settings\n# of the shop\napi_key=${x}`, (x: string) => `dsn=host=db user=app password=${x}`, (x: string) => `host=db user=app password=${x} dbname=app`, (x: string) => `Server=db;Database=app;User Id=sa;Password=${x};`, (x: string) => `password=${x}\n`.repeat(12), (x: string) => `port=1\nregion=eu\napi_key=${x}\nlevel=info msg=done`, (x: string) => `1: port=1\n2: api_key=${x}`,
    (x: string) => `auth_header=Bearer ${x}`, (x: string) => `x_auth=token ${x}`, (x: string) => `x_auth=Basic ${x}==`, (x: string) => `auth_token=Digest ${x}==`, (x: string) => `config={ "a": 1, "password": "${x}" }$`, (x: string) => `config={ "a": "}", "b": [1, "${x}"] }`, (x: string) => `dsn=Server=db;Database=app;User Id=sa;Password=${x};$`, (x: string) => `jdbc.url=jdbc:sqlserver://db:1433;databaseName=app;user=sa;password=${x}`, (x: string) => `db_password=${x} and words`, (x: string) => `port=1\ncmd=node server.js --token ${x}`, (x: string) => `app.name=My great shop\napp.about=A nice one\napp.owner=The web team\ndb.key=${x}`, (x: string) => `LANG=C\nnote=it is ${x}`].entries()) {
    const x = `k3y${'K'.repeat(6)}${letters(i + 26)}1`
    expect([line(''), (await run({ tool: 'Bash', command: 'ssh web cat /srv/app/settings' }, line(x))).includes(x)]).toEqual([line(''), false])
  }
  // a line or two can be a log's as well, or a connection string, which has a password of its own
  for (const line of formats) for (const n of [1, 2]) { const text = Array.from({ length: n }, (_, i) => line(i)).join('\n'); expect([n, await run({ tool: 'Bash', command: 'docker logs web --tail 2' }, text)]).toEqual([n, text]) }
  // so are those of a build, whose lines have a key somewhere and hashes in paths
  const builds = Array.from({ length: 400 }, (_, i) => `build\tCompile\t2026-12-31T10:00:00.0000000Z /nix/store/${hex(32, i)}-gcc/bin/g++ -DVERSION=1.2.${i} -DNDEBUG -I/nix/store/${hex(32, i + 3)}-boost/include -O2 -Wall -Wextra -std=c++20 -fPIC -march=x86-64 -MMD -MF build/dep/module_${i}.d -o build/obj/module_${i}.o -c src/module_${i}.cpp`).join('\n')
  expect(await run({ tool: 'Bash', command: 'gh run view 12 --log' }, builds) === builds).toBe(true)
  for (const [i, line] of [(p: string) => `+SQL=Server=tcp:db.database.windows.net,1433;Initial Catalog=app;Persist Security Info=False;User ID=me;Password=${p};MultipleActiveResultSets=False;Encrypt=True;TrustServerCertificate=False;Connection Timeout=30;`, (p: string) => `was: DSN=host=db user=app password=${p} dbname=app ${'opt=1 '.repeat(40)}`, (p: string) => `was: DSN=host=db user=app password=${p} dbname=app`, (p: string) => `was: DSN=Server=db;Database=app;User Id=sa;Password=${p};`, (p: string) => `was: DSN=DRIVER={SQL Server};SERVER=db;DATABASE=app;UID=sa;PWD=${p}`, (p: string) => `+DSN=DRIVER={ODBC Driver 17 for SQL Server};SERVER=db.internal.example.com,1433;DATABASE=application_production;UID=service_account;PWD=${p};Encrypt=yes;TrustServerCertificate=no;Connection Timeout=30;ApplicationIntent=ReadOnly`, (p: string) => `was: A_URL=https://h.example/c?sv=2020&ss=b&sig=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9v${p}`, (p: string) => `+dsn=host=db user=app password=${p} dbname=app`, (p: string) => `+connection_string=Server=db;Database=app;User Id=sa;Password=${p};`, (p: string) => `+DSN=host=db user=app password=${p} dbname=app`].entries()) expect([i, (await run({ tool: 'Bash', command: 'git show HEAD~1 | grep -i -e dsn -e string' }, line(`hunter${i}x`))).includes(`hunter${i}x`)]).toEqual([i, false])
  // an env file that says what a log looks like is one all the same
  expect(await run({ tool: 'Bash', command: `python3 -c "print(open('apps/old/.env').read())"` }, 'LOG_FORMAT=time=%t level=%l msg=%m\nPORT=3000\nDB_PASSWORD=marbleorchardlantern')).not.toContain('marble')
  const x = `k3y${'L'.repeat(6)}1`
  expect((await run({ tool: 'Bash', command: 'docker logs web' }, `level=info msg="starting" env=prod API_TOKEN=${x} port=80`)).replace(/REDACT_\d+/, 'REDACT_1')).toBe(`level=info msg="starting" env=prod API_TOKEN=${ph('API_TOKEN')} port=80`)
})
// What git, an archive and a loop print of files that are gone: a name can stand far from its lines, or nowhere.
test('the values of an env file that is gone are found in a commit, an archive or a loop, also behind a filter', LONG, async ($, on) => {
  const { files, run } = await monorepo($, on, { '/p/scripts/x.sh': 'set -e\n', '/p/README.md': '# Portal\n', '/p/app/deploy.sh': '' })
  let n = 0
  const v = () => `k3y${'Q'.repeat(6)}${++n}`, one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), T = ph('NEW_TOKEN'), R = 'HEAD~1'
  const all = async (command: string, print: (x: string) => string) => { const x = v(); expect([command, one(await run({ tool: 'Bash', command }, print(x)))]).toEqual([command, print(T)]) }
  const readme = (line = '') => `diff --git a/README.md b/README.md\nindex 1a2b3c4..5d6e7f8 100644\n--- a/README.md\n+++ b/README.md\n@@ -1,4 +1,4 @@\n # Portal\n${line}\n-make up\n+make start\n Done.\n`
  const gone = (x: string, a = 'a/apps/old/.env', b = 'b/apps/old/.env', key = 'NEW_TOKEN') => `diff --git ${a} ${b}\ndeleted file mode 100644\nindex 85d3299..0000000\n--- ${a}\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-PORT=3000\n-${key}=${x}\n-REGION=eu\n`
  const each = (title: string, more = '') => `for f in $(git ls-tree -r --name-only ${R} apps/old); do ${title}; git show "${R}:$f"${more}; done`, text = (x: string) => `# settings\nPORT=3000\nNEW_TOKEN=${x}`
  const lines = (s: string, f: (l: string, i: number) => string) => s.trimEnd().split('\n').map(f).join('\n')
  for (const [command, print] of [
    [`git show ${R}`, x => readme() + gone(x)], ['git log -p', x => `commit 1a2b3c4\n\n    clean up\n\n${gone(x)}${readme()}`], ['git diff HEAD~2', x => gone(x, '"a/apps/caf\\303\\251/.env"', '"b/apps/caf\\303\\251/.env"')], ['git diff --no-prefix HEAD~2', x => gone(x, 'apps/old/.env', 'apps/old/.env')], ['git diff-tree -p HEAD~2 HEAD | grep TOKEN', x => `-NEW_TOKEN=${x}`],
    // renamed to a template, whose own lines stay
    [`git show -M ${R}`, x => `diff --git a/apps/old/.env b/apps/old/.env.example\nsimilarity index 60%\nrename from apps/old/.env\nrename to apps/old/.env.example\n--- a/apps/old/.env\n+++ b/apps/old/.env.example\n@@ -1,2 +1,2 @@\n PORT=3000\n-NEW_TOKEN=${x}\n+NEW_TOKEN=put-your-token-here`],
    // a name that a loop prints above each file
    ...['=== $f ===', '--- $f ---', '--- $f', '==> $f <==', '# $f', '$f', '$f:', 'File: $f', '## $f'].map(t => [each(`echo "${t}"`), (x: string) => `${t.replace('$f', 'apps/old/a.sh')}\nset -e\n${t.replace('$f', 'apps/old/.env')}\n${text(x)}`]),
    [each('echo "=== $f ==="', ' | cat -n'), x => `=== apps/old/.env ===\n${lines(text(x), (l, i) => `     ${i + 1}\t${l}`)}`], [each('echo "== $f"', " | sed 's/^/    /'"), x => `== apps/old/.env\n${lines(text(x), l => `    ${l}`)}`], [each("printf '%s\\n```\\n' $f"), x => `apps/old/.env\n\`\`\`\n${text(x)}\n\`\`\``], ['tar -xzvOf b.tgz 2>&1', x => `apps/old/.env\n${text(x)}`], ['unzip -c b.zip', x => `Archive:  b.zip\n  inflating: apps/old/.env           \n${text(x)}`],
    // a line of its own that looks like a heading, before lines that look like a diff's
    ...['--- old ---', '--- old', '==> old <==', '==> apps/old <==', '+++ old', '=== old ==='].map(t => [`echo "${t}"; git show ${R}:apps/old/.env | sed 's/^/  /'`, (x: string) => `${t}\n${lines(text(x), l => `  ${l}`)}`]),
    // behind a filter: numbered, turned, on one line, sorted, with an end for each line, and with no name left
    [`git show ${R} | grep -n ''`, x => lines(gone(x), (l, i) => `${i + 1}:${l}`)], [`git show ${R} | nl -ba`, x => lines(gone(x), (l, i) => `     ${i + 1}\t${l}`)], [`git show ${R} | awk '{print NR": "$0}'`, x => lines(gone(x), (l, i) => `${i + 1}: ${l}`)], [`git show ${R} | sed 's/^/> /'`, x => lines(gone(x), l => `> ${l}`)],
    [`git show ${R} | tac`, x => lines(readme() + gone(x), l => l).split('\n').reverse().join('\n')], [`git show ${R} | paste -sd' '`, x => gone(x).trimEnd().replace(/\n/g, ' ')], [`git show ${R} | sort`, x => (readme() + gone(x)).trimEnd().split('\n').sort().join('\n')],
    [`git show ${R} | grep TOKEN`, x => `-NEW_TOKEN=${x}`], ['git log -p | grep TOKEN', x => `-NEW_TOKEN=${x}`], ['{ echo old; git log -p; } | grep TOKEN', x => `-NEW_TOKEN=${x}`], ['for c in $(git log --format=%h); do git show $c; done | grep TOKEN', x => `-NEW_TOKEN=${x}`], ["bash -c 'git log -p' | grep TOKEN", x => `-NEW_TOKEN=${x}`], ["ssh web 'cd /srv/app && git log -p' | grep TOKEN", x => `-NEW_TOKEN=${x}`], ['gh pr diff 12 | grep TOKEN', x => `+NEW_TOKEN=${x}`],
    // a hunk of another file that was cut off, so that what follows would fill it up
    [`git diff README.md | head -7; git show ${R} | grep TOKEN`, x => `${readme().split('\n').slice(0, 7).join('\n')}\n-NEW_TOKEN=${x}`], [`git diff README.md | head -7; git show 85d3299 | sed 's/^/ /'`, x => `${readme().split('\n').slice(0, 7).join('\n')}\n PORT=3000\n NEW_TOKEN=${x}`],
    [`git diff README.md | head -7; git log -p | grep -E 'TOKEN|A='`, x => `${readme().split('\n').slice(0, 7).join('\n')}\n-NEW_TOKEN=${x}\n-A=1\n+A=2\n+A=3\n-A=4`],
    // a diff without its heading behind another's, which has no hunk above or behind one that was cut off
    [`git diff README.md; git diff ${R} -- apps/old/.env | tail -n +6`, x => `${readme()}@@ -1,3 +0,0 @@\n-PORT=3000\n-NEW_TOKEN=${x}\n-REGION=eu`], [`git diff README.md | head -7; git diff -U0 ${R} -- apps/old/.env | tail -n +6`, x => `${readme().split('\n').slice(0, 7).join('\n')}\n@@ -9,2 +8,0 @@\n-NEW_TOKEN=${x}\n-REGION=eu`],
    // with no name from the start
    ['git cat-file -p 85d3299', text], ['git show 85d3299', text], ['git grep -h TOKEN HEAD~2', x => `NEW_TOKEN=${x}`], ['git archive HEAD~2 apps | tar -xO', text], ['tar -xzOf b.tgz', text], ['unzip -p b.zip', text], ['ssh web "cat $f"', text], ['ssh web cat $f', text], [`for f in $(git ls-tree -r --name-only ${R} apps/old); do git show "${R}:$f"; done`, text],
    // a patch in a file, its names apart from its lines; and one key after another on a long line
    ...['c.patch', 'changes.txt'].flatMap(f => [[`sort ${f}`, (x: string) => (readme() + gone(x)).trimEnd().split('\n').sort().join('\n')], [`paste -sd' ' ${f}`, (x: string) => gone(x).trimEnd().replace(/\n/g, ' ')]] as const), [`git show ${R}:apps/old/.env | paste -sd' '`, x => `PORT=3000 NEW_TOKEN=${x} ${'LOG_LEVEL=info '.repeat(20)}`],
    ['git grep -n TOKEN HEAD~2', x => `HEAD~2:"apps/caf\\303\\251/.env":3:NEW_TOKEN=${x}`], ['ssh web diff -r /srv/a /srv/b', x => `diff -r /srv/a/.env /srv/b/.env\n2c2\n< NEW_TOKEN=${x}\n---\n> NEW_TOKEN=`],
  ] as [string, (x: string) => string][]) await all(command, print)
  // `cat -A` ends each line with a `$`, which can be the value's own
  for (const [command, print] of [[`git show ${R} | cat -A`, gone], ['diff -u <(git show HEAD~1:apps/old/.env) README.md | cat -A', (x: string) => `--- /dev/fd/63^I2026-12-30 10:00\n+++ README.md^I2026-12-30 10:00\n@@ -1 +1 @@\n-NEW_TOKEN=${x}\n+# Portal`]] as const) { const x = v(); expect([command, (await run({ tool: 'Bash', command }, lines(print(x), l => `${l}$`))).includes(x)]).toEqual([command, false]) }
  const commit = (x: string) => JSON.stringify({ files: [{ filename: 'apps/old/.env', status: 'removed', patch: `@@ -1,3 +0,0 @@\n-PORT=3000\n-NEW_TOKEN=${x}\n-REGION=eu` }] }), x = v()
  expect(one(await run({ tool: 'Bash', command: 'gh api repos/o/r/commits/1a2b3c4' }, commit(x)))).toBe(commit(T))
  // an MCP server's, which runs no command
  const m = v()
  expect(one(await run({ tool: 'mcp__github__get_commit', sha: '1a2b3c4' }, commit(m)))).toBe(commit(T))
  // A password that is a plain word counts where the text says whose line it is, and there alone.
  const word = (i: number) => `staple${'abcdefghijklmnopqrstuvwxyz'[i]}horse` + 'battery', P = ph('OLD_PASSWORD'), show = (w: string) => `apps/old/.env\nOLD_PASSWORD=${w}`, off = (w: string) => gone(w, undefined, undefined, 'OLD_PASSWORD')
  for (const [i, [command, print, is]] of ([
    [`git show ${R}`, w => readme() + off(w), true], [each('echo "=== $f ==="'), w => `=== ${show(w).replace('\n', ' ===\n')}`, true], [each('echo "--- $f"'), w => `--- ${show(w)}`, true], ['diff <(git show HEAD~1:apps/old/.env) apps/web/.env', w => `2d1\n< OLD_PASSWORD=${w}`, true], ['diff -u <(git show HEAD~1:apps/old/.env) README.md', w => `--- /dev/fd/63\t2026-12-30 10:00\n+++ README.md\t2026-12-30 10:00\n@@ -1 +1 @@\n-OLD_PASSWORD=${w}\n+# Portal`, true], [each('echo', ' | sed "s|^|$f: |"'), w => `apps/old/.env: PORT=3000\napps/old/.env: OLD_PASSWORD=${w}`, true],
    [`git show ${R} | cat -n`, w => lines(off(w), (l, i) => `     ${i + 1}\t${l}`), true], [`git show ${R} | grep -n ''`, w => lines(off(w), (l, i) => `${i + 1}:${l}`), true], [`git show ${R} | sed 's/^/> /'`, w => lines(off(w), l => `> ${l}`), true], ['git log -p --color-words', w => `--- a/apps/old/.env\n+++ /dev/null\n@@ -1 +0,0 @@\n\x1b[31mOLD_PASSWORD=${w}\x1b[m`, true],
    [`git show ${R} | grep -E '^diff|PASS'`, w => `diff --git "a/apps/caf\\303\\251/.env" "b/apps/caf\\303\\251/.env"\n-OLD_PASSWORD=${w}`, true], [each("printf '%s\\n```\\n' $f"), w => `${show(w).replace('\n', '\n```\n')}\n\`\`\``, true],
    [`git show ${R} | grep -E '^diff|^@@|PASS'`, w => `diff --git a/apps/old/.env b/apps/old/.env\n@@ -1,4 +1,4 @@\n-A_PASS=1\n@@ -9,4 +9,4 @@\n-OLD_PASSWORD=${w}`, true],
    ['git grep -n PASS HEAD~2', w => `HEAD~2:"apps/caf\\303\\251/.env":3:OLD_PASSWORD=${w}`, true], ["ssh web 'head -n 5 /srv/*/.env /srv/*.sh'", w => `==> /srv/a.sh <==\nset -e\n\n==> /srv/My App/.env <==\nPORT=3000\nOLD_PASSWORD=${w}`, true], ["ssh web 'head -n 5 /srv/*/.env /srv/*.sh'", w => `==> /srv/My App/.env <==\nPORT=3000\n\n==> /srv/My App/a.sh <==\nOLD_PASSWORD=${w}`, false], ['ssh web diff -r /srv/a /srv/b', w => `diff -r /srv/a/.env /srv/b/.env\n2c2\n< OLD_PASSWORD=${w}\n---\n> OLD_PASSWORD=`, true],
    ...['--- old ---', '==> old <==', '==> apps/old <=='].map(t => [`echo "${t}"; git show ${R}:apps/old/.env | sed 's/^/  /'`, (w: string) => `${t}\n  PORT=3000\n  OLD_PASSWORD=${w}`, true]),
    [`git show ${R}`, w => readme(` OLD_PASSWORD=${w}`) + gone('1'), false], [`git show ${R} | grep PASS`, w => `-OLD_PASSWORD=${w}`, false],
    // a name with nothing around it, where the command prints that file alone, and where it may print others
    [`echo apps/old/.env; git show ${R}:apps/old/.env`, show, true], [`for f in apps/old/.env; do echo "$f"; git show "${R}:$f"; done`, show, true], [each('echo "$f"'), show, false],
    // behind the end of a hunk, and beside the heading of a file that is gone, which has no line of both sides
    [`git show ${R}; cat ci.yml`, w => `${gone('1')}    OLD_PASSWORD=${w}`, false], [`git show ${R}; cat todo.md`, w => `${gone('1')}- OLD_PASSWORD=${w}`, false], [`git show ${R} | grep -E 'PASS|\\.env'`, w => `--- a/apps/old/.env\n+++ /dev/null\n OLD_PASSWORD=${w}`, false], ['echo "== .env =="; cat $(git ls-files scripts)', w => `== .env ==\nOLD_PASSWORD=${w}`, false],
  ] as [string, (w: string) => string, boolean][]).entries()) { const w = word(i); expect([command, one(await run({ tool: 'Bash', command }, print(w)))]).toEqual([command, print(is ? P : w)]) }
  // another file's lines stay, where a whole hunk, the command, or the file itself says so
  const S = `k3y${'R'.repeat(6)}1`
  files.set('/p/scripts/x.sh', `DEPLOY_TOKEN=${S}\nset -e\n`); files.set('/p/café/x.sh', `CAFE_TOKEN=${S}\n`)
  for (const [command, print] of [
    [`git show ${R}`, readme(` export DEPLOY_TOKEN=${S}`) + gone('1')], [`git show ${R}`, `${readme()}@@ -20,2 +20,2 @@\n export DEPLOY_TOKEN=${S}\n-a\n+b\n${gone('1')}`], [`git show ${R}`, `diff --git a/Makefile b/Makefile\n--- a/Makefile\n+++ b/Makefile\n@@ -30,2 +30,2 @@\n a\n-b\n+c\n${readme(` export DEPLOY_TOKEN=${S}`)}`], ['git log -p -- README.md | grep TOKEN', ` export DEPLOY_TOKEN=${S}`], [`git show ${R}:deploy.sh | grep TOKEN`, `DEPLOY_TOKEN=${S}`], ['git diff | cat', readme(` export DEPLOY_TOKEN=${S}`)], ['tar -xzOf b.tgz app/deploy.sh', `DEPLOY_TOKEN=${S}`], ['tar czf b.tgz scripts; sh print.sh', `DEPLOY_TOKEN=${S}`],
    ['for f in $(git ls-files scripts); do echo "== $f"; git show "HEAD:$f"; done', `== scripts/x.sh\nDEPLOY_TOKEN=${S}\nset -e`], [`git show ${R} | grep '^[-+]'`, `--- "a/caf\\303\\251/x.sh"\n+++ "b/caf\\303\\251/x.sh"\n+CAFE_TOKEN=${S}`],
  ] as [string, string][]) expect([command, await run({ tool: 'Bash', command }, print)]).toEqual([command, print])
  // and of one that may be an env file's no more goes than the value
  const y = v()
  expect(one(await run({ tool: 'Bash', command: `git show ${R} | grep TOKEN` }, `-      - run: CI_TOKEN=${y} make`))).toBe(`-      - run: CI_TOKEN=${ph('CI_TOKEN')} make`)
})

test('a diff has the lines of an env file under another name too, where a command made that file, a label or a hash stands for it, or it is what the file was', LONG, async ($, on) => {
  const { files, run, mtimes } = await monorepo($, on), [R, old, show] = GONE, one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), when = '\t2026-12-30 10:00', now = 'apps/web/.env', far = 'ssh web cat /srv/app/.env'
  let n = 0
  const both = () => [`k3y${'D'.repeat(6)}${++n}`, `staple${letters(n + 25)}horse` + 'meadow'] as const
  const diff = (a: string, b: string, [x, w]: readonly string[], minus = '-', plus = '+') => `--- ${a}\n+++ ${b}\n@@ -1,4 +1,4 @@\n PORT=3000\n${minus}NEW_TOKEN=${x}\n${minus}OLD_PASSWORD=${w}\n${plus}NEW_TOKEN=\n${plus}OLD_PASSWORD=info\n REGION=eu\n`
  const git = (a: string, b: string, of: readonly string[]) => `diff --git a/${a} b/${b}\nindex 1a2b3c4..5d6e7f8 100644\n${diff(`a/${a}`, `b/${b}`, of)}`
  const T = [ph('NEW_TOKEN'), ph('OLD_PASSWORD')]
  for (const [command, print] of [
    [`${show} > /tmp/o.yml; diff -u /tmp/o.yml ${now}; rm /tmp/o.yml`, of => diff(`/tmp/o.yml${when}`, now + when, of)], [`${show} > o.md; diff -u ${now} o.md; rm o.md`, of => diff(now + when, `o.md${when}`, of, '+', '-')], [`${far} > /tmp/o.txt; diff -u /tmp/o.txt ${now}; rm /tmp/o.txt`, of => diff(`/tmp/o.txt${when}`, now + when, of)],
    [`t=$(mktemp); ${show} > "$t"; diff -u "$t" ${now}; rm "$t"`, of => diff(`/tmp/tmp.Ab3dEfGh1j${when}`, now + when, of)], [`diff -u --label old --label new <(${show}) ${now}`, of => diff('old', 'new', of)], [`diff -u -L 'as it was' -L 'as it is' <(${far}) ${now}`, of => diff('as it was', 'as it is', of)],
    [`${show} > /tmp/o.yml; git diff --no-index /tmp/o.yml ${now}; rm /tmp/o.yml`, of => git('tmp/o.yml', now, of)], [`${show} > o.txt; git show ${R}:.env > p.txt; git diff --no-index o.txt p.txt; rm o.txt p.txt`, of => git('o.txt', 'p.txt', of)], [`scp web:/srv/app/.env o.yml; diff -u o.yml ${now}; rm o.yml`, of => diff(`o.yml${when}`, now + when, of)],
    // git names what lies outside its folder without the `/` before it, and `diff` two folders that are called as git calls the sides
    [`${show} > /tmp/o.yml; git diff --no-index /tmp/o.yml x.md; rm /tmp/o.yml`, of => git('tmp/o.yml', 'x.md', of)], [`${show} > a/settings; diff -u a/settings b/settings; rm a/settings`, of => diff(`a/settings${when}`, `b/settings${when}`, of)],
    // behind a diff of git's own
    ...[git('bin/run', 'bin/run', ['info', 'info']), 'diff --git a/x.sh b/y.sh\nsimilarity index 100%\nrename from x.sh\nrename to y.sh\n'].map(first => [`git diff -M ${R} -- bin '*.sh'; diff -u -L old -L new <(${show}) x.txt`, of => first + diff('old', 'new', of)] as [string, (of: readonly string[]) => string]),
  ] as [string, (of: readonly string[]) => string][]) { const of = both(); expect([command, one(await run({ tool: 'Bash', command }, print(of)))]).toEqual([command, print(T)]) }
  // By their hash, or as what the file was before it got its name, nothing says that a word in them is a password.
  for (const [command, print] of [
    ['git diff 85d3299 1a2b3c4', of => git('85d3299cd81f2f2e4a3b8e9d5a6f7c8b9d0e1f2a', '1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d', of)], [`git show -M ${R}`, of => git('conf/settings.yml', old, of)],
  ] as [string, (of: readonly string[]) => string][]) { const of = both(); expect([command, one(await run({ tool: 'Bash', command }, print(of)))]).toEqual([command, print([T[0]!, of[1]])]) }
  // The lines of another file stay, where git names it or its ending says what it is, or where no such file can be printed. One of
  // git's hunks goes from the top of a file to its end, or has a line on both sides, before the version that a patch ends with.
  const end = '-- \n2.43.0\n', plain = (s: string) => s.replace(/(?<=[ \n])[ab]\/(?=bin)/g, '')
  for (const [command, print] of [
    [`git diff ${R}`, of => git('bin/run', 'bin/run', of)], [`git diff --no-prefix ${R}`, of => plain(git('bin/run', 'bin/run', of))], [`git diff ${R} | tail -n +3`, of => diff('a/bin/run', 'b/bin/run', of)], [`git diff ${R} | head -3; diff -u x.sh y.sh`, of => diff(`x.sh${when}`, `y.sh${when}`, of)], ['diff -u notes.txt other.txt', of => diff(`notes.txt${when}`, `other.txt${when}`, of)],
    ['git format-patch --stdout -1', of => git('bin/run', 'bin/run', of) + end], ['git format-patch --stdout -1', ([x, w]) => `diff --git a/bin/new b/bin/new\nnew file mode 100755\nindex 0000000..5d6e7f8\n--- /dev/null\n+++ b/bin/new\n@@ -0,0 +1,2 @@\n+NEW_TOKEN=${x}\n+OLD_PASSWORD=${w}\n${end}`],
  ] as [string, (of: readonly string[]) => string][]) { const of = both(); expect([command, await run({ tool: 'Bash', command }, print(of))]).toEqual([command, print(of)]) }
  // one that a call before saved, too long to read, and one of git's own that has the name of a file here
  files.set('/p/all.yml', 'x'.repeat(1_000_001)); mtimes.set('/p/all.yml', 40 * DAY + 5)
  await run({ tool: 'Bash', command: 'git log -p > all.yml' }, '')
  const of = both(), saved = (of: readonly string[]) => diff(`all.yml${when}`, now + when, of)
  expect(one(await run({ tool: 'Bash', command: `diff -u all.yml ${now}` }, saved(of)))).toBe(saved([T[0]!, of[1]]))
})
test('what `git diff` tells apart by colour alone is read as it was and as it is', async ($, on) => {
  const { run } = await monorepo($, on), one = (s: string) => s.replace(/REDACT_\d+/g, 'REDACT_1'), red = (s: string, c = '31') => `\x1b[${c}m${s}\x1b[m`, green = (s: string, c = '32') => red(s, c), T = ph('NEW_TOKEN'), command = 'git diff --color-words HEAD~1 -- apps/old/.env'
  const head = (p: string) => ['diff --git a/§ b/§', '--- a/§', '+++ b/§'].map(l => `\x1b[1m${l.replaceAll('§', p)}\x1b[m\n`).join(''), hunk = `\x1b[36m@@ -1,2 +1,2 @@\x1b[m\nPORT=3000\x1b[m\n`
  let n = 0
  const v = () => `k3y${'C'.repeat(6)}${++n}`
  for (const line of [(x: string, y: string) => red(`NEW_TOKEN=${x}`) + green(`NEW_TOKEN=${y}`), (x: string, y: string) => `NEW_TOKEN=${red(x)}${green(y)}`, (x: string, y: string) => `NEW_TOKEN=${red(x, '1;31')}${green(y, '32;1')}`, (x: string, y: string) => `export NEW_TOKEN="${red(x, '91')}${green(y, '92')}"`, (x: string, y: string) => `NEW_TOKEN=\x1b[0;31;1m${x}\x1b[0m\x1b[0;32;1m${y}\x1b[0m`]) {
    const print = (x: string, y: string) => `${head('apps/old/.env')}${hunk}${line(x, y)}\nREGION=eu\x1b[m`
    expect(one(await run({ tool: 'Bash', command }, print(v(), v())))).toBe(print(T, T))
  }
  // letter by letter neither stands there as a whole, whether a colour or a mark tells them apart
  for (const [a, b] of [[red, green], [(s: string) => `[-${s}-]`, (s: string) => `{+${s}+}`]] as const) for (const line of [`NEW_TOKEN=k3y${a('Q7w')}${b('Zx9')}L${a('m2Vb')}${b('p8Kc')}`, `NEW_TOKEN=${a('Rt5')}k3yHh${b('Jn4')}Wd8`, `NEW_TOKEN=${a('Rt5')}${b('Jn4')}k3yHhWd8`, `NEW_TOKEN=k3yTf${a('6Gz1Xc')}`]) {
    const got = await run({ tool: 'Bash', command }, `${head('apps/old/.env')}${hunk}${line}`)
    expect([line, ['k3y', 'Q7w', 'Zx9', 'm2Vb', 'p8Kc', 'Rt5', 'Jn4', 'Wd8', '6Gz1Xc'].filter(x => got.includes(x)), got.includes('NEW_TOKEN')]).toEqual([line, [], true])
  }
  // one that starts with the sign of a line is known by itself too
  const [was, is] = [`-${v()}`, `+${v()}`]
  await run({ tool: 'Bash', command }, `${head('apps/old/.env')}${hunk}NEW_TOKEN=${red(was)}${green(is)}`)
  for (const x of [was, is]) expect(one(await run({ tool: 'Bash', command: 'cat x.txt' }, `is ${x} there`))).toBe(`is ${T} there`)
  // colours that a program wrote out, or that lost the character they start with, are no part of a value either
  for (const [by, to] of [['cat -v', s => s.replaceAll('\x1b', '^[')], ['sed -n l', s => s.replaceAll('\x1b', '\\033')], ['jq -Rr @json', s => s.replaceAll('\x1b', '\\u001b')], ["tr -cd '[:print:]\\n'", s => s.replaceAll('\x1b', '')], ['cut -c2-', s => s.replace(/^./gm, '')]] as [string, (s: string) => string][]) {
    const [x, y] = [v(), v()]
    await run({ tool: 'Bash', command: `${command} | ${by}` }, to(`${head('apps/old/.env')}${hunk}${red(`NEW_TOKEN=${x}`)}${green(`NEW_TOKEN=${y}`)}\nREGION=eu`))
    for (const value of [x, y]) expect([by, one(await run({ tool: 'Bash', command: 'cat x.txt' }, `is ${value} there`))]).toEqual([by, `is ${T} there`])
  }
  // the lines of another file in a coloured diff stay, numbered or not
  const S = v(), other = `${head('scripts/deploy.sh')}\x1b[36m@@ -1,3 +1,3 @@\x1b[m\n set -e\n${red(`-DEPLOY_TOKEN=${S}`)}\n${green('+')}${green(`DEPLOY_TOKEN=${S}x`)}\n run\n`
  for (const print of [other, other.trimEnd().split('\n').map((l, i) => `     ${i + 1}\t${l}`).join('\n'), other.trimEnd().split('\n').map(l => `> ${l}`).join('\n')]) expect(await run({ tool: 'Bash', command: 'git diff --color=always HEAD~1 | cat' }, print)).toBe(print)
})
test('a file is no env file by an ending that text or code has; any other name can be a folder, a branch or what a command saved', () => {
  for (const p of ['a.md', 'src/index.ts', 'HEAD~1:conf/app.yml', 'apps/web/.env.example', 'Makefile', 'HEAD:Makefile', 'docker/Dockerfile']) expect([p, isOtherFile(p)]).toEqual([p, true])
  for (const p of ['1.x', 'example.com', 'release', 'src/Acme.Web', 'out.txt', 'build.log', 'b.tar', 'x.patch', 'apps/old/.env', 'apps/old/.env.sh', 'prod.env']) expect([p, isOtherFile(p)]).toEqual([p, false])
})
test('a value in the lines of a file that is gone is known by itself, whatever stands around it', () => {
  const strings = (v: unknown): string[] => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []
  const known = (printed: string, isSure: boolean) => printedValues(printed, { whole: 'x/.env', isSure }, strings).filter(x => isEnvSecret(x.key, x.value, x.isLiteral)).map(x => x.value)
  const values = ['Hunter2' + 'xyz9', 'p@ss!' + 'W0rd#9x', 'aB3/b+' + 'c9Xyz==', 'x9;Kq2' + '&Lm7|Zz', 'it(9)K' + 'q2[Lm]7', `postgres://u:${'Hq7Rt2' + 'Wn'}@h:5432/db?x=1`], A = 'APP=portal', B = 'LOG=info', D = 'DB_' + 'PASSWORD='
  const ways: ((l: string) => string)[] = [
    l => `${A}\n${l}\n${B}`, l => `--- a/x/.env\n+++ b/x/.env\n@@ -5,4 +5,4 @@ ${l}\n A=1`, l => [A, l, B].join(','), l => [A, l, B].join(', '), l => [A, l, B].join('|'), l => [l, B].join(','), l => [l, B].join(';'), l => ['# all of them', A, l, B].join('&'), l => `It was ${l}, and now it is gone.`, l => `The old one is ${l}.`, l => `(${l})`, l => `[${l}]`, l => `{${l}}`,
    l => `the line \`${l}\` is gone`, l => `<code>${l}</code>`, l => `&quot;${l}&quot;`, l => `| 2 | ${l} | old |`, l => `ok ${JSON.stringify({ out: `${A}\n${l}\n${B}` })}`, l => [A, l].map(x => JSON.stringify(x)).join('\n'), l => `b'${A}\\n${l}\\n'`, l => `['${A}', '${l}']`, l => `docker run -e ${l} app`, l => `--${l}`, l => `x/${l}`,
    // `cut -c2-` of a line in `--word-diff`, and what `cat -A` makes of a tab
    l => `-${l}-]{+${D}+}`, l => `${l}^I^I<$`, l => `${A}^M$\n${l}^M$\n${B}^M$`, l => `${A}\r\n${l}\r\n`,
  ]
  for (const isSure of [true, false]) for (const [i, way] of ways.entries()) for (const v of values) for (const q of ['', '"', "'"]) {
    const printed = way(D + q + v + q)
    // a shell takes one of these without quotes for more than a value, and python would write a `'` otherwise
    if ((!q && /[;&|()#]/.test(v)) || (q === "'" && /^(?:b'|\[')/.test(printed))) continue
    expect([i, printed, known(printed, isSure).includes(v)]).toEqual([i, printed, true])
  }
  // one that is cut off, as git does behind an `@@`, is known as far as it was printed
  for (const [printed, v] of [[`+++ b/x/.env\n@@ -5,4 +5,4 @@ ${D}"${values[0]}`, values[0]], [`${A}\n${D}'${values[2]}`, values[2]]] as [string, string][]) expect([printed, [...new Set(known(printed, true))]]).toEqual([printed, [v]])
  // so is one with a blank before it
  for (const isSure of [true, false]) expect(known(`${A}\n${D} ${values[0]}\n${B}`, isSure)).toContain(values[0])
  // but not the first line of a private key, whose lines a rule finds together
  expect(known('SIGNING_KEY="-----BEGIN ' + 'PRIV' + 'ATE KEY-----\nabc', true)).toEqual([])
})
test('the lines of a long output are read in no time', LONG, () => {
  for (const line of ['A="$( ', "A='a'b\"c\" ", 'A="a"b ', 'A=`', 'A=\\"x ', 'A=1,', '"A=1", ']) {
    const t = Date.now()
    printedValues(`x ${line.repeat(Math.floor(19_000 / line.length))}\n`.repeat(50), { whole: 'x/.env', isSure: true }, () => [])
    expect([line, Date.now() - t < 4000]).toEqual([line, true])
  }
  // nor do keys with a tab behind their `:` as `cat -A` shows it, on a line whose last value goes on behind a blank
  for (const line of ['a_b:^Ix^I', 'a_b:^I']) {
    const t = Date.now()
    printedValues(`${line.repeat(Math.floor(19_000 / line.length))} y z\n`.repeat(50), { whole: 'x/.env', isSure: true, isRun: true }, () => [])
    expect([line, Date.now() - t < 4000]).toEqual([line, true])
  }
  // nor do brackets that nothing closes, a quote that closes far on, and a value that goes on behind a blank in a text of anything
  for (const line of ['A={b ', 'a={b;C={d ', 'aA={', 'A={}b ', "A='b;c=\"d ", 'A=b c ']) for (const from of [{ whole: 'x/.env', isSure: true }, { isAny: true, isRun: true }]) {
    const t = Date.now()
    printedValues(`${line.repeat(Math.floor(19_000 / line.length))}}\n`.repeat(10), from, () => [])
    expect([line, Date.now() - t < 3000]).toEqual([line, true])
  }
  // nor does a great deal of it on one line, which is read word by word, or on very many lines
  for (const text of [`${'A={b '.repeat(180_000)}A=abcdefgh`, 'A=b\n'.repeat(225_000)]) for (const from of [{ whole: 'x/.env', isSure: true }, { isAny: true, isRun: true }]) {
    const t = Date.now()
    printedValues(text, from, () => [])
    expect([text.slice(0, 5), Date.now() - t < 1500]).toEqual([text.slice(0, 5), true])
  }
  // where there is too much to read each key, the one that a line starts with still is
  const x = `k3y${'U'.repeat(6)}1`, filler = Array.from({ length: 240 }, (_, n) => `F_${n}=1`).join(' ')
  expect(printedValues(`${`${filler}\n`.repeat(400)}API_KEY=${x} B_KEY=${x}2`, { whole: 'x/.env', isSure: true }, () => []).map(v => v.value).filter(v => v.includes(x))).toContain(x)
})

// Files that name an env file and are none, and a prompt that does. Every value in them has the look of a secret.
test('text that only mentions an env file keeps its own lines', LONG, async ($, on) => {
  const { files, run, row, store } = await monorepo($, on)
  const T = 'k3yZZZZZZ' + 'abcdef9', db = `conn = connect(\n    password=os.environ["DB_PASSWORD"],\n    token="${T}",\n)`
  const django = `load_dotenv(BASE_DIR / ".env")\nAPI_TOKEN = '${T}'\nAPI_KEY='${T}'`, unit = `[Service]\nEnvironmentFile=/etc/app/.env\nDEPLOY_TOKEN=${T}`, code = `const token = process.env.TOKEN\nTOKEN=${T}`
  const same = async (command: string, text: string) => expect([command, await run({ tool: 'Bash', command }, text)]).toEqual([command, text])
  for (const [command, text] of [['cat config/settings.py', django], ['cat /etc/systemd/system/app.service', unit], ['cat src/x.ts', code], ['grep -n TOKEN src/x.ts', `12:TOKEN=${T}`], ['cat x.go', `cmd.Env\nTOKEN=${T}`], ['node -p "this.env"', `TOKEN=${T}`]] as const) await same(command, text)
  // redact holds its env files against what looks like a secret there, and none of them has it
  expect(Object.values((store.get('vault:s1') as any).ph)).toEqual([ACME])
  // the call itself mentions one: in its description, as what it searches for or checks, or in a program's argument
  expect(await run({ tool: 'Bash', command: 'cat db.py', description: 'Show how db.py loads .env' }, db)).toBe(db)
  for (const [command, text] of [
    ['grep -n -A8 "\\.env" db.py', db], ['test -f .env.prod || echo "no .env.prod"; cat db.py', db], ['[ -f x/.env ] && echo yes; cat deploy.sh', `STATE_KEY=${T}`], ['ls -la x/.env; cat deploy.sh', `STATE_KEY=${T}`], ['git add x/.env && cat deploy.sh', `STATE_KEY=${T}`],
    ['node --env-file=x/.env print.js', `<Panel\n  key="${T}"\n/>`], ['git log -3 -- x/.env; cat db.py', db], ['git grep -h "\\.env"', `STATE_KEY=${T}`],
  ] as const) await same(command, text)
  expect(await run({ tool: 'Grep', pattern: '\\.env', path: 'db.py', '-A': 8 }, db)).toBe(db)
  // lines of files the call prints beside one, which stand in those files
  const deploy = `STATE_KEY=prod/terraform.tfstate\nSECRET_KEY=os.environ["SECRET_KEY"]\nAPI_TOKEN=${T}`
  files.set('/p/deploy.sh', deploy); files.set('/p/src/a.sh', deploy)
  for (const command of ['git log --oneline -3 -- .env.prod; cat deploy.sh', 'git diff --stat -- .env.prod; cat src/*.sh', 'rsync --exclude .env.prod a b; cat deploy.sh', 'docker compose --env-file .env.prod ps; cat deploy.sh', 'cat .env.prod 2>/dev/null; cat deploy.sh', 'grep -rhn -A3 "\\.env" src', 'grep -rhn -A 3 "\\.env" src', `rg -IN -g '*.sh' -C 3 '\\.env' src`, `grep -rh --include '*.sh' -e '\\.env' src`]) await same(command, deploy)
  // a call that leaves env files out, or looks for their name in a file, prints the lines of others
  for (const command of ["git ls-files scripts | grep -v '\\.env' | xargs cat", "find scripts -type f ! -name '*.env' | xargs cat", 'find scripts -not -name .env -exec cat {} +', `grep -rh "KEY=" --exclude='*.env' scripts`, 'grep -rh "KEY=" --exclude=.env scripts', 'grep -rh "KEY=" --exclude .env scripts', `rg -IN "KEY=" -g '!.env' scripts`,
    'git log --oneline -3 -- .env.prod; git show HEAD:deploy.sh', 'git log -p -- .env.prod; git show HEAD:deploy.sh', "git show --stat HEAD -- .env.prod; cat scripts/*", "grep -rl '\\.env' scripts | xargs cat", 'tar czf x.tgz --exclude=.env scripts; cat scripts/*', 'git -c color.ui=false log --oneline -- .env.prod; cat scripts/*',
    // one that is only named, looked for or picked beside others, or not there
    'echo .env >> .gitignore; cat $(git ls-files scripts)', '[ -f .env.prod ] || echo "no .env.prod"; cat $(git ls-files scripts)', 'ls .env.prod* 2>/dev/null; cat $(git ls-files scripts)', 'git ls-files .env.prod; cat $(git ls-files scripts)', "find . -name '.env.prod*'; find scripts -type f | xargs cat",
    // an env file that is not there printed nothing
    'cat .env.prod 2>/dev/null; cat $(git ls-files scripts)', 'cat .env.prod 2>/dev/null; find scripts -type f | xargs cat', 'cat .env.prod 2>/dev/null; sh print.sh', 'cat .env.prod 2>/dev/null; make -n deploy', 'cat .env.prod || echo none; grep -rh "KEY=" scripts', 'cat apps/*/.env.prod 2>/dev/null; sh print.sh',
    `python3 -c "for p in Path('scripts').iterdir():\n  if not str(p).endswith('/.env'): print(p.read_text())"`, "for f in $(ls scripts | grep -v '\\.env'); do cat scripts/$f; done"]) await same(command, deploy)
  for (const call of [{ pattern: '.env' }, { query: 'KEY=', exclude: ['.env', 'dist'] }, { pattern: 'KEY=', excludePattern: '.env' }]) expect([call, await run({ tool: 'mcp__fs__search', path: 'scripts', ...call }, deploy)]).toEqual([call, deploy])
  // one of another commit printed beside others: what looks like a secret by itself can be from there, a line of code can not
  const plain = `STATE_KEY=prod/terraform.tfstate\nSECRET_KEY=os.environ["SECRET_KEY"]\n`
  for (const [i, first] of ['git show HEAD:.env.prod 2>/dev/null', 'git diff -- .env.prod'].entries()) expect([first, (await run({ tool: 'Bash', command: `${first}; cat $(git ls-files scripts)` }, `${plain}OLD_TOKEN=k3yOOOOOO${i}abcd`)).replace(/REDACT_\d+/, 'REDACT_1')]).toEqual([first, `${plain}OLD_TOKEN=${ph('OLD_TOKEN')}`])
  const lines = `STATE_KEY=prod/terraform.tfstate\nSECRET_KEY=os.environ["SECRET_KEY"]`
  // given to a program, or taken in beside other files
  for (const command of ['make -n deploy ENV_FILE=config/prod.env', 'sh scripts/print.sh config/prod.env', 'node --env-file-if-exists=config/.env p.js', 'dotenv -e apps/web/.env.local -- sh scripts/print.sh', `grep -rh "KEY=" --include='*.env' --include='*.sh' .`, `rg -IN "KEY=" -g '*.env' -g '*.sh'`, "find . \\( -name '*.env' -o -name '*.sh' \\) -exec cat {} +"]) await same(command, lines)
  // behind the heading of an env file that `head` read here, once its part is over
  for (const p of ['/p/apps/web/.env.prod', '/p/.env.prod']) files.set(p, 'PORT=1')
  await same('head -3 apps/web/.env.prod .env.prod; cat $(git ls-files scripts)', `==> apps/web/.env.prod <==\nPORT=3000\n\n==> .env.prod <==\nPORT=1\n${lines}`)
  for (const p of ['/p/apps/web/.env.prod', '/p/.env.prod']) files.delete(p)
  for (const command of ['git diff; cat scripts/deploy.sh', 'git diff && grep -h KEY= scripts/deploy.sh']) await same(command, `diff --git a/apps/web/.env.prod b/apps/web/.env.prod\nindex 1a2b3c4..5d6e7f8 100644\n--- a/apps/web/.env.prod\n+++ b/apps/web/.env.prod\n@@ -1 +1 @@\n-PORT=1\n+PORT=2\n${lines}`)
  for (const [command, text] of [
    ['git show HEAD~1 -- apps/web/.env.prod deploy.sh', `--- a/deploy.sh\n+++ b/deploy.sh\n@@ -5,2 +5,2 @@ DEPLOY_TOKEN=${T}\n A=1\n-B=1\n+B=2`],
    ['grep -r TOKEN apps/web/.env deploy.sh', `deploy.sh:3:DEPLOY_TOKEN=${T}`], ['head apps/web/.env deploy.sh', `==> deploy.sh <==\nDEPLOY_TOKEN=${T}`]] as const) await same(command, text)
  expect(await run({ tool: 'Agent', prompt: 'read apps/web/.env' }, `the script has\nDEPLOY_TOKEN=${T}`)).toBe(`the script has\nDEPLOY_TOKEN=${T}`)
  expect(await row(`take the token from .env in this:\nDEPLOY_TOKEN=${T}`, 'prompt')).toBe(`take the token from .env in this:\nDEPLOY_TOKEN=${T}`)
})

test('lines of an env file elsewhere are masked where they come back later: a Monitor\'s, a background command\'s output, a selection in an editor', async ($, on) => {
  let text = ''
  on('prompt.attachment', () => ({ text }))
  const { files, run, row } = await monorepo($, on), T = (n: number) => ph('NEW_TOKEN', n), v = (n: number) => `k3y${'Z'.repeat(7)}${n}`
  const got = async (s: string) => { text = s; return ((await $.prompt.attachment({ type: 'x', text: 'x', origin: { kind: 'engine' } } as any)) as any).text }
  await run({ tool: 'Monitor', command: 'ssh web tail -F /srv/app/.env' }, 'Monitor started (task m1, expires in 5s)', { taskId: 'm1' })
  const event = (s: string) => `<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "w"</summary>\n<event>${s}</event>\n</task-notification>`
  expect(await row(event(`NEW_TOKEN=${v(1)}`), 'queue')).toBe(event(`NEW_TOKEN=${T(2)}`))
  expect(await got(event(`NEW_TOKEN=${v(2)}`))).toBe(event(`NEW_TOKEN=${T(3)}`))
  await run({ tool: 'Bash', command: 'ssh web cat /srv/app/.env', run_in_background: true }, 'Command running in background with ID: b1. Output is being written to: /tmp/claude-1000/p/s/tasks/b1.output', { backgroundTaskId: 'b1' })
  expect(await run({ tool: 'Read', file_path: '/tmp/claude-1000/p/s/tasks/b1.output' }, `1\tNEW_TOKEN=${v(3)}`)).toBe(`1\tNEW_TOKEN=${T(4)}`)
  // a password that is a word too where a command reads the file it is in, by its path, and a token by a glob or its folder
  const word = (w: string) => `LOOP_PASSWORD=velvet${w}harbor`, W = expect.stringMatching(/^LOOP_PASSWORD=\$\{REDACT_\d+:\?LOOP_PASSWORD\}$/), N = expect.stringMatching(/^NEW_TOKEN=\$\{REDACT_\d+:\?NEW_TOKEN\}$/), out = '/tmp/claude-1000/p/s/tasks/b1.output', long = '/h/.claude/projects/-p/s/tool-results/r1.txt'
  // one that was too long to show is read at once, a password that is a word in it too
  const told = (at: string) => `<persisted-output>\nOutput too large (43KB). Full output saved to: ${at}\n\nPreview (first 2KB):\n# settings`, deep = `k3y${'Z'.repeat(7)}deep1`
  files.set(long.replace('r1', 'r0'), `# settings\nNEW_TOKEN=${deep}\n${word('deep')}\n`)
  // so is what the part that is shown cuts off
  const half = deep.slice(0, -3), shown = await run({ tool: 'Bash', command: 'git show HEAD~1:apps/old/.env' }, `${told(long.replace('r1', 'r0'))}\nNEW_TOKEN=${half}\n...`)
  expect(shown).toMatch(/# settings\nNEW_TOKEN=\$\{REDACT_\d+:\?NEW_TOKEN\}\n\.\.\.$/)
  expect(await run({ tool: 'Bash', command: 'cat x.txt' }, `${deep} velvetdeepharbor`)).toMatch(/^\$\{REDACT_\d+:\?NEW_TOKEN\} \$\{REDACT_\d+:\?LOOP_PASSWORD\}$/)
  // and where that did not go, as with one that is still written to, by the command that made it
  await run({ tool: 'Bash', command: 'git show HEAD~1:apps/old/.env' }, told(long))
  await run({ tool: 'Bash', command: 'npm run build', run_in_background: true }, 'Command running in background with ID: b2. Output is being written to: /tmp/claude-1000/p/s/tasks/b2.output', { backgroundTaskId: 'b2' })
  for (const [i, command] of [`cat ${out}`, `tail -n 3 "${out}"`, `grep PASS ${long} | head`].entries()) expect([command, await run({ tool: 'Bash', command }, word('abc'[i]!))]).toEqual([command, W])
  files.set(long, `# settings\n${[6, 7, 8, 9].map(n => `NEW_TOKEN=${v(n)}`).join('\n')}\n`)
  for (const [i, call] of [{ tool: 'Bash', command: `tail -n 9 ${long.replace('r1', '*')}` }, { tool: 'Bash', command: 'grep -rh TOKEN "$HOME"/.claude/projects/*/*/tool-results/' }, { tool: 'Bash', command: 'cat /tmp/claude-1000/*/*/tasks/*.output' }, { tool: 'Grep', pattern: 'TOKEN', path: '/h/.claude/projects/-p/s/tool-results' }].entries()) expect([i, await run(call, `NEW_TOKEN=${v(6 + i)}`)]).toEqual([i, N])
  // but no other call, nor a folder of the project that is called so
  for (const [i, command] of ['sh print.sh', 'cat src/tasks/*'].entries()) expect([command, await run({ tool: 'Bash', command }, `NEW_TOKEN=${v(20 + i)}`)]).toEqual([command, `NEW_TOKEN=${v(20 + i)}`])
  // saved lines, and one that is only in the editor yet
  expect(await got(`The user selected the lines 1 to 2 from /p/apps/web/.env:\nWEB_SECRET=${GH}\nNEW_TOKEN=${v(4)}\n\nThis may or may not be related to the current task.`))
    .toBe(`The user selected the lines 1 to 2 from /p/apps/web/.env:\nWEB_SECRET=${ph('WEB_SECRET', 5)}\nNEW_TOKEN=${T(16)}\n\nThis may or may not be related to the current task.`)
  const code = `The user selected the lines 1 to 2 from /p/db.py:\nNEW_TOKEN=${v(5)}`
  expect(await got(code)).toBe(code)
})

test("a template, a skipped key and a session with env files off: nothing more is masked", async ($, on) => {
  const { files, run, entered } = await monorepo($, on)
  expect(await run({ tool: 'Bash', command: 'cat apps/web/.env.example' }, `WEB_SECRET=${ANT}`)).toBe(`WEB_SECRET=${ANT}`)
  // named beside the real one, a template's line stays
  expect(await run({ tool: 'Bash', command: 'grep -r SECRET apps' }, `apps/web/.env.example:WEB_SECRET=${ANT}\napps/web/.env:WEB_SECRET=${GH}`)).toBe(`apps/web/.env.example:WEB_SECRET=${ANT}\napps/web/.env:WEB_SECRET=${WEB}`)
  files.set(RULES, JSON.stringify({ envSkip: ['API_KEY'], rules: [] }))
  expect(await run({ tool: 'Bash', command: 'cat x/.env' }, `API_KEY=${ANT}`)).toBe(`API_KEY=${ANT}`)
  files.set(RULES, JSON.stringify({ envFiles: false, rules: [] }))
  await entered($, 'go')
  expect(await run({ tool: 'Bash', command: 'cat x/.env' }, `OTHER_KEY=${ANT}`)).toBe(`OTHER_KEY=${ANT}`)
})

// the text Claude Code gives a file mentioned with @
const MENTION = (path: string, text: string) => `Called the Read tool with the following input: ${JSON.stringify({ file_path: path })}\nResult of calling the Read tool:\n${text}`
test('an env file mentioned with @ is covered, another file that mentions one is not touched', async ($, on) => {
  const T = 'k3yZZZZZZ' + 'abcdef9'
  let text = MENTION('/p/apps/web/.env', `1\tWEB_SECRET=${GH}`)
  on('prompt.attachment', () => ({ text }))
  await monorepo($, on)
  const got = async () => ((await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } } as any)) as any).text
  expect(await got()).toBe(MENTION('/p/apps/web/.env', `1\tWEB_SECRET=${WEB}`))
  text = MENTION('/p/notes.txt', `1\tsee .env\n2\tDEPLOY_TOKEN=${T}`)
  expect(await got()).toBe(text)
})

test('a prompt that names an env file has its values in the vault; a ! command that prints one is masked, named or not', async ($, on) => {
  const { row, store } = await monorepo($, on, { '/p/apps/api/.env': `API_SECRET=k3y${'Q'.repeat(9)}7` })
  expect(await row(`why is ${GH} in apps/web/.env?`, 'prompt')).toBe(`why is ${WEB} in apps/web/.env?`)
  await row('<bash-input> cut -d= -f2 apps/*/.env</bash-input>')
  expect(await row(`<bash-stdout>k3y${'Q'.repeat(9)}7</bash-stdout><bash-stderr></bash-stderr>`)).toBe(`<bash-stdout>${ph('API_SECRET', 3)}</bash-stdout><bash-stderr></bash-stderr>`)
  expect((store.get('vault:s1') as any).by[ph('API_SECRET', 3)]).toBe('apps/api/.env: API_SECRET')
})

test('composeEnvFiles reads env_file as a scalar, a flow list, a list and path entries', () => {
  expect(composeEnvFiles([
    'services:', '  web:', '    env_file: ./web.env', '  api:', '    env_file: ["a.env", b.env]',
    '  db:', '    env_file:', '      - ./db.env  # local', '      - path: "./opt.env"', '        required: false',
    '    image: postgres', '  cache:', '    env_file:', '    - cache.env', '    ports: ["6379"]',
  ].join('\n'))).toEqual(['./web.env', 'a.env', 'b.env', './db.env', './opt.env', 'cache.env'])
})

test('the equivalents seed too: .envrc, .dev.vars, *.env, a compose file\'s env_file; templates do not', async ($, on) => {
  const K = (n: number) => 'k3y' + 'Z'.repeat(6) + n
  const { store, files } = world(on, {}, {
    '/p/.envrc': `use flake\nexport A_KEY=${K(1)}\nexport B=$(pass show b-key)`,
    '/p/.dev.vars': `C_KEY=${K(2)}`,
    '/p/.flaskenv': `D_KEY=${K(3)}`,
    '/p/prod.env': `E_KEY=${K(4)}`,
    '/p/example.env': `X_KEY=${K(7)}`,
    '/p/compose.yaml': 'services:\n  web:\n    env_file:\n      - ./config/web.env\n      - config/web.env.example',
    '/p/config/web.env': `F_KEY=${K(5)}`,
    '/p/config/web.env.example': `Y_KEY=${K(8)}`,
  })
  listed(on, files)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const vault = store.get('vault:s1') as any
  expect(Object.values(vault.ph).sort()).toEqual([K(1), K(2), K(3), K(4), K(5)])
  expect(Object.entries(vault.by).find(([p]) => p.endsWith('?F_KEY}'))?.[1]).toBe('config/web.env: F_KEY')
})

test('envSkip in the rules file keeps its keys out of seeding; the pane\'s ✗ on a seeded row adds its key, so it stays out when the file changes', async ($, on) => {
  const other = 'zeta' + '_q8w7e6r5'
  const { store, files, entered } = world(on, {}, { [RULES]: JSON.stringify({ envSkip: ['B_KEY'], rules: ON }), '/p/.env': `A_KEY=${ACME}\nB_KEY=${other}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect((store.get('vault:s1') as any).ph).toEqual({ [ph('A_KEY')]: ACME })
  const m = await mount($)
  await m.press({ key: `forget-${ph('A_KEY')}` })
  expect(JSON.parse(files.get(RULES)!)).toEqual({ envSkip: ['B_KEY', 'A_KEY'], rules: ON })
  files.set('/p/.env', `A_KEY=${ACME}\nB_KEY=${other}\nC=1`)
  expect(await entered($, `id ${ACME} ${other}`)).toBe(`id ${ACME} ${other}`)
  expect((store.get('vault:s1') as any).ph).toEqual({})
})

test('a value seeded from two keys in two cases is one value in two spellings: its ✗ skips both keys', async ($, on) => {
  const mixed = 'Ops' + '@Example.com', lower = 'ops' + '@example.com'
  const { store, files, entered } = world(on, {}, { [RULES]: JSON.stringify({ rules: [] }), '/p/.env': `A_KEY=${mixed}\nB_KEY=${lower}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const v = store.get('vault:s1') as any
  expect(v.ph).toEqual({ [ph('A_KEY')]: mixed, [ph('A_KEY', '1b')]: lower })
  expect(v.env).toEqual({ [ph('A_KEY')]: 'A_KEY', [ph('A_KEY', '1b')]: 'B_KEY' })
  // listed under its base's source
  expect(v.by[ph('A_KEY', '1b')]).toBe('.env: A_KEY')
  const m = await mount($)
  await m.press({ key: `forget-${ph('A_KEY', '1b')}` })
  expect(JSON.parse(files.get(RULES)!).envSkip).toEqual(['A_KEY', 'B_KEY'])
  files.set('/p/.env', `A_KEY=${mixed}\nB_KEY=${lower}\nC=1`)
  expect(await entered($, `to ${lower}`)).toBe(`to ${lower}`)
  expect((store.get('vault:s1') as any).ph).toEqual({})
})

test('a key removed from envSkip is seeded at the next prompt, its env file untouched', async ($, on) => {
  const { files, entered } = world(on, {}, { [RULES]: JSON.stringify({ envSkip: ['A_KEY'], rules: ON }), '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ACME}`)
  files.set(RULES, JSON.stringify({ envSkip: [], rules: ON }))
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ph('A_KEY')}`)
})

test('an envSkip that is no list of strings skips nothing', async ($, on) => {
  const { store, files } = world(on, {}, { [RULES]: JSON.stringify({ envSkip: 'A_KEY', rules: ON }), '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect((store.get('vault:s1') as any).ph).toEqual({ [ph('A_KEY')]: ACME })
})

test('envFiles: false in the rules file turns env seeding off; /redact env on turns it back on, the rules kept', async ($, on) => {
  const { store, files, entered } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, rules: ON }), '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  const toasts = toasted(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ACME}`)
  expect((store.get('vault:s1') as any)?.ph ?? {}).toEqual({})
  await $.command.run({ command: 'redact', args: 'env on' } as any)
  expect(toasts.at(-1)).toBe('redact: env files on, from the next prompt')
  expect(JSON.parse(files.get(RULES)!)).toEqual({ envFiles: true, rules: ON })
  expect(await entered($, `id ${ACME}`)).toBe(`id ${ph('A_KEY')}`)
  await $.command.run({ command: 'redact', args: 'env off' } as any)
  expect(JSON.parse(files.get(RULES)!).envFiles).toBe(false)
  // the pane's switch
  const m = await mount($)
  await m.press({ key: 'tab-rules' })
  expect(await m.find({ text: /Env files/ })).toBeDefined()
  await m.press({ key: 'env' })
  expect(JSON.parse(files.get(RULES)!).envFiles).toBe(true)
})

test('an env file changed during the session is read again before the next prompt; one unchanged is not', async ($, on) => {
  const { store, files, entered } = world(on, {}, { '/p/.env': `A_KEY=${ACME}` })
  listed(on, files)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  // same size and time: taken as unchanged, so not read
  files.set('/p/.env', `A_KEY=${'x'.repeat(ACME.length - 1)}1`)
  expect(await entered($, 'hi')).toBe('hi')
  expect(Object.keys((store.get('vault:s1') as any).ph)).toEqual([ph('A_KEY')])
  files.set('/p/.env', `A_KEY=${ACME}\nB_KEY=${GH}`)
  expect(await entered($, `use ${GH}`)).toBe(`use ${ph('B_KEY', 2)}`)
})

test('prompt.compose appends a session-scoped placeholder guide while active or vaulted, and omits it when off and empty', async ($, on) => {
  const { files } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, rules: [] }) })
  const shared = { id: 'intro', text: 'You are Claude.', scope: 'shared' as const }
  on('prompt.compose', () => ({ sections: [shared] }) as any)
  const req = { model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any
  // off and vault empty: core list returned untouched
  const off: any = await $.prompt.compose(req)
  expect(off.sections).toEqual([shared])
  // envFiles on: guide appended as session after shared, using _n notation (never escaped)
  files.set(RULES, JSON.stringify({ envFiles: true, rules: [] }))
  const active: any = await $.prompt.compose(req)
  expect(active.sections[0]).toEqual(shared)
  expect(active.sections[1]).toMatchObject({ id: 'redact:placeholders', scope: 'session' })
  expect(active.sections[1].text).toContain('${REDACT_n:?LABEL}')
  expect(active.sections[1].text).toContain('${!REDACT_n:?LABEL}')
  expect(active.sections[1].text).not.toMatch(/\$\{!?REDACT_\d+/)
  // turning everything off after a value is vaulted keeps the guide because vaulted values stay masked
  files.set(RULES, JSON.stringify({ envFiles: false, rules: ON }))
  await $.prompt.submit({ text: `token ${GH}`, origin: { kind: 'composer' } } as any)
  files.set(RULES, JSON.stringify({ envFiles: false, rules: [] }))
  const vaulted: any = await $.prompt.compose(req)
  expect(vaulted.sections.map((s: any) => s.id)).toEqual(['intro', 'redact:placeholders'])
})

test('prompt.compose does not duplicate redact:placeholders if already present', async ($, on) => {
  world(on, {}, BOTH)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }, { id: 'redact:placeholders', text: 'custom', scope: 'session' }] }) as any)
  const sys: any = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as any)
  expect(sys.sections.map((s: any) => s.id)).toEqual(['intro', 'redact:placeholders'])
  expect(sys.sections[1].text).toBe('custom')
})

test('placeholder guide notes pass through mask and restore unchanged', () => {
  const h = fresh()
  for (const note of [PLACEHOLDER_GUIDE, COMPACT_NOTE, SUBAGENT_NOTE]) {
    expect(mask(note, h, EX)).toBe(note)
    const missing = new Set<string>()
    expect(restore(note, h, missing)).toBe(note)
    expect(missing.size).toBe(0)
  }
})

test('session.compact adds a placeholder preservation instruction only when the vault holds values', async ($, on) => {
  const { entered } = world(on, {}, BOTH)
  const seen: (string | undefined)[] = []
  on('session.compact', (_$: any, e: any) => { seen.push(e.instructions); return { messages: e.messages } as any })
  const base = { trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as any
  // empty vault: untouched
  await $.session.compact(base)
  expect(seen.at(-1)).toBeUndefined()
  // non-empty vault without instructions: adds note
  await entered($, `token ${GH}`)
  await $.session.compact(base)
  expect(seen.at(-1)).toContain('${REDACT_n:?LABEL}')
  // precompute trigger and subagent compaction also preserve placeholders
  await $.session.compact({ ...base, trigger: 'precompute', agentId: 'sub-1' })
  expect(seen.at(-1)).toContain('${REDACT_n:?LABEL}')
  // appends to existing instructions without clobbering them
  await $.session.compact({ ...base, instructions: 'Focus on API routes.' })
  expect(seen.at(-1)).toMatch(/^Focus on API routes\.\n\n.*\$\{REDACT_n:\?LABEL\}/)
  // idempotent when already present
  const existing = seen.at(-1)!
  await $.session.compact({ ...base, instructions: existing })
  expect(seen.at(-1)).toBe(existing)
})

test('session.compact fails open if the store throws', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const seen: (string | undefined)[] = []
  on('session.compact', (_$: any, e: any) => { seen.push(e.instructions); return { messages: e.messages } as any })
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }], instructions: 'keep' } as any)
  expect(seen).toEqual(['keep'])
})

test('agent.spawn briefs fresh non-fork, non-workflow subagents while active or vaulted, and skips resumes/forks/workflows/teammates/off', async ($, on) => {
  const { files, entered } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, rules: [] }) })
  const prompts: string[] = []
  on('agent.spawn', (_$: any, e: any) => { prompts.push(e.prompt); return { model: 'sonnet', agentId: 'a1' } as any })
  const base = { tool_use_id: 't1', prompt: 'Inspect .env', description: 'inspect', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'opus', background: false, fork: false } as any
  // off and empty vault: untouched
  await $.agent.spawn(base)
  expect(prompts.at(-1)).toBe('Inspect .env')
  // active: appends note (and handles empty prompt cleanly)
  files.set(RULES, JSON.stringify({ envFiles: true, rules: [] }))
  await $.agent.spawn(base)
  expect(prompts.at(-1)).toMatch(/^Inspect \.env\n\nNote: Tokens shaped like \$\{REDACT_n:\?LABEL\}/)
  await $.agent.spawn({ ...base, prompt: '' })
  expect(prompts.at(-1)).toBe(SUBAGENT_NOTE)
  // idempotent
  await $.agent.spawn({ ...base, prompt: prompts.at(-2)! })
  expect(prompts.at(-1)).toBe(prompts.at(-3))
  // skipped on fork, resume, workflow, teammate
  for (const patch of [{ fork: true }, { resume: { agentId: 'a0' } }, { workflow: { runId: 'wf_1', agentIndex: 1 } }, { isTeammate: true as const }]) {
    await $.agent.spawn({ ...base, ...patch })
    expect(prompts.at(-1)).toBe('Inspect .env')
  }
  // vault non-empty with rules and envFiles off: still briefs subagents
  files.set(RULES, JSON.stringify({ envFiles: false, rules: ON }))
  await entered($, `token ${GH}`)
  files.set(RULES, JSON.stringify({ envFiles: false, rules: [] }))
  await $.agent.spawn(base)
  expect(prompts.at(-1)).toContain(SUBAGENT_NOTE)
})

test('agent.spawn fails open if the store throws', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const prompts: string[] = []
  on('agent.spawn', (_$: any, e: any) => { prompts.push(e.prompt); return { model: 'sonnet', agentId: 'a1' } as any })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'Inspect', description: 'inspect', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'opus', background: false, fork: false } as any)
  expect(prompts).toEqual(['Inspect'])
})

test('no value under eight characters is a secret, but for a path, an address and a name with a password behind it', () => {
  const chars = [...'abcxyzABCXYZ019_-+=.,;!#$%^&*?~`|<>\'"()[]{}\\ '], keys = ['DB_PASSWORD', 'API_TOKEN', 'SECRET_KEY_BASE', 'BASIC_AUTH', 'AUTH', 'PIN', 'KEY', 'X', 'db_password', 'WEBHOOK', 'DATABASE_URL', 'SENTRY_DSN']
  let n = 7
  const next = (below: number) => (n = (n * 48271) % 2147483647) % below
  for (let i = 0; i < 4000; i++) {
    const key = keys[i % keys.length]!, value = Array.from({ length: 1 + next(7) }, () => chars[next(chars.length)]).join('')
    expect([key, value, isEnvSecret(key, value) || isEnvSecret(key, value, true)]).toEqual([key, value, false])
  }
  // so such a line is not read, and the shortest of the others are
  for (const [line, value] of [['LOGIN=u:pw12', 'u:pw12'], ['X=u:p@h', 'u:p@h'], ['DB_PASSWORD=pw1234-x', 'pw1234-x'], ['WEBHOOK=/a/b', '/a/b']] as const) {
    expect([line, printedValues(`${line}\nDB_PASSWORD=pw1234\n`, { whole: 'x/.env', isSure: true }, () => []).filter(x => isEnvSecret(x.key, x.value, x.isLiteral)).map(x => x.value)]).toEqual([line, [value]])
  }
})
test('isEnvSecret leaves benign config values readable while still masking secrets and capability URLs', () => {
  // benign values that pass strong() but should stay readable
  for (const [k, v] of [
    ['API_URL', 'http://localhost:3000'],
    ['LOCAL_PATH_URL', 'http://localhost:3000/my-app'],
    ['INTERNAL_URL', 'http://api.internal:8080/my-service'],
    ['NEXTAUTH_URL', 'http://localhost:3000'],
    ['KEYCLOAK_URL', 'https://sso.example.com/v1'],
    ['JWT_ISSUER', 'https://auth.example.com'],
    ['SESSION_STORE', 'redis://localhost:6379'],
    ['APP_URL', 'https://api.example.com/v1'],
    ['APP_ORIGIN', 'https://api.example.com/v1/graphql'],
    ['DATABASE_URL', 'postgres://localhost:5432/myapp_dev'],
    ['DOCKER_DB_URL', 'postgres://db:5432/myapp_dev'],
    ['REDIS_URL', 'redis://127.0.0.1:6379/0'],
    ['HOST', '127.0.0.1'],
    ['BIND', '0.0.0.0:8080'],
    ['IPV6_HOST', '[::1]:3000'],
    ['REDIS_ADDR', 'localhost:6379'],
    ['DB_ADDR', 'db.internal:5432'],
    ['DATA_DIR', '/var/lib/myapp'],
    ['LOG_FILE', './logs/app.log'],
    ['SQLITE_URL', 'file:./dev.db'],
    ['SQLITE_DSN_FILE', 'sqlite:///var/lib/app.sqlite3'],
    ['PARENT_CFG', '../shared/config.json'],
    ['CONFIG_PATH', '~/config/app.yaml'],
    ['SSL_PRIVATE_KEY_PATH', '/etc/ssl/private/server.key'],
    ['TZ', 'America/New_York'],
    ['TZ_ALT', 'Etc/GMT+2'],
    ['LANG', 'en_US.UTF-8'],
    ['RELEASE_DATE', '2026-11-27'],
    ['BUILD_TS', '2026-11-27T12:00:00.123Z'],
    ['AWS_REGION', 'us-east-1'],
    ['GCP_REGION', 'europe-west1'],
    ['NODE_VERSION', 'v18.17.0'],
    ['IMAGE', 'node:20-alpine'],
    ['BASE_IMAGE', 'ghcr.io/org/img:v1.2'],
    ['APP_IMAGE', 'ghcr.io/org/app' + '@sha256:' + 'ab12'.repeat(16)],
    ['CORS_ORIGINS', 'http://localhost:3000,http://localhost:5173'],
    ['ALLOWED_ORIGINS', 'https://app.example.com, https://api.example.com/v1'],
    ['GIT_SHA', '3f2a9c1'],
    ['COMMIT', '3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39'],
    ['AWS_PROFILE', 'dev-admin2'],
    ['BUCKET', 'my-bucket-2024'],
  ] as const) {
    expect([k, v, isEnvSecret(k, v)]).toEqual([k, v, false])
  }
  // real secrets and capability URLs that MUST still be masked
  const sg = 'S' + 'G.' + 'a'.repeat(20) + '.' + 'b'.repeat(20)
  const alchemy = 'https://eth-mainnet.g.alchemy.com/v2/' + 'aB3dE6gH9jK2mN5pQ8rS'
  const infura = 'https://mainnet.infura.io/v3/' + '0123456789abcdef0123456789abcdef'
  const slackHook = 'https://hooks.slack.com/services/T12345678/B12345678/' + 'xK9mP2qR7vW4zA8c'
  const s3Key = 's3://' + 'AK' + 'IA' + 'A'.repeat(16)
  const skHost = 'https://' + 'sk-' + 'live-' + 'a'.repeat(24) + '.example.com/'
  for (const [k, v] of [
    ['GITHUB_TOKEN', GH],
    ['DATABASE_URL', 'postgres://user:s3cr3t@localhost:5432/mydb'],
    ['API_URL', 'https://api.example.com/v1?api_key=abc12345'],
    ['APP_URL', 'https://api.example.com/v1#token=abc12345'],
    ['ZAPIER_URL', 'https://hooks.zapier.com/hooks/catch/1234567/abcdefg/'],
    ['ZAPIER_HOOK_URL', 'https://hooks.zapier.com/v1/notify'],
    ['NTFY_URL', 'https://ntfy.sh/mysecrettopic42'],
    ['NTFY_WORD_URL', 'https://ntfy.sh/private-alerts'],
    ['FEED_URL', 'https://example.com/my-secret-feed'],
    ['PING_URL', 'https://example.com/ping/a1b2c3d4e5f'],
    ['S3_ENDPOINT', s3Key],
    ['LAMBDA_URL', 'https://a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6.lambda-url.us-east-1.on.aws/'],
    ['REDIS_URL', 'redis://default-pw-abc123:6379'],
    ['BAD_HOST_URL', skHost],
    ['WEBHOOK_PATH', '/hooks/xK9mP2qR7vW4'],
    ['WEBHOOK_PATH', '/hooks/internal'],
    ['SLACK_WEBHOOK_URL', slackHook],
    ['SLACK_URL', slackHook],
    ['ALCHEMY_URL', alchemy],
    ['INFURA_URL', infura],
    ['SECRET_URL', 'https://internal.example.com/v1'],
    ['DB_PASS' + 'WORD', 'correct-horse-battery'],
    ['SENDGRID_VAR', sg],
    ['JWT_SECRET', '/aB3dE6+gH9jK2mN=='],
    ['API_BLOB', '/aB3dE6gH9jK2mN5p/qR8sT1uV4wX7yZ0a'],
    ['SHORT_BLOB', '/aB3dE6gH9jK2mN5/qR8sT1uV4wX7yZ0'],
    ['MIXED_BLOB', '/abcDEFghiJKL/mnoPQRstuVWX'],
    ['FAKE_TZ', 'Europe/aB3dE6gH9jK2mN5pQ8rS'],
    ['LOGIN', 'admin:hunter22'],
    ['IMAGE_TOKEN', 'node:20-alpine'],
    ['BUILD_ID', '0123456789abcdef0123456789abcdef'],
    ['GIT_TOKEN', '3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39'],
    ['CORS_ORIGINS', 'http://localhost:3000,postgres://user:s3cr3t' + '@localhost:5432/mydb'],
    ['AWS_PROFILE', 'aB3dE6gH9jK2mN5pQ8rS'],
    ['BUCKET_KEY', 'my-bucket-2024'],
    ['BASE_IMAGE', 'ghcr.io/org/img:aB3dE6gH9jK2mN5pQ8rS'],
  ] as const) {
    expect([k, v, isEnvSecret(k, v)]).toEqual([k, v, true])
  }
})

// lines as common frameworks and services have them in their env files; values made up, split where a scanner would stop
const HEX = '3f2a9c1e8b7d6a5f' + '4e3d2c1b0a9f8e7d', MIXED = 'aB3dE6gH9j' + 'K2mN5pQ8rS'
test("the key's name decides: a value under one that says secret is masked, whatever it looks like", () => {
  for (const [key, value] of [
    ['STRIPE_SECRET_KEY', 'sk_test_' + MIXED], ['STRIPE_WEBHOOK_SECRET', 'whsec_' + MIXED], ['RAILS_MASTER_KEY', HEX], ['SECRET_KEY_BASE', HEX + HEX], ['SECRET_KEY', 'django-insecure-abc'], ['AWS_SECRET_ACCESS_KEY', MIXED + MIXED],
    ['PGPASSWORD', 'blue-horse-9'], ['MYSQL_PWD', 'blue-horse-9'], ['DB_PASSWORD_PROD', 'blue-horse-9'], ['API_KEY_2', 'blue-horse-9'], ['dbPassword', 'blue-horse-9'], ['spring.datasource.password', 'blue-horse-9'], ['TF_VAR_db_password', 'blue-horse-9'],
    ['GOOGLE_CREDENTIALS_BASE64', 'c2VydmljZQ' + 'c2VydmljZQ'], ['API_KEYS', 'key1abc,key2def'], ['GITHUB_APP_PRIVATE_KEY', '-----BEGIN RSA ' + 'PRIV' + 'ATE KEY-----'], ['DISCORD_WEBHOOK', 'https://discord.com/api/webhooks/1/x'],
    ['VAULT_SECRET_ID', '8f1c2d3e-1111-2222-3333-444455556666'], ['WALLET_MNEMONIC', 'abandon ability able about above absent'],
    // which one it is, by a number, an environment or a name of its own
    ...['DB_PASSWORD2', 'API_KEY1', 'DB_PASSWORD_QA', 'dbPassword3', 'PASSWORD_ACME', 'API_KEY_ACME', 'TOKEN_GITHUB'].map(k => [k, 'P@ssw' + '0rd123'] as const),
    // a value of two kinds behind any other word, and one of every kind also where the word names a setting
    ...['DB_PASSWORD_ACME', 'STRIPE_KEY_ACME', 'SMTP_PASS_SUPPORT', 'DB_PASSWORD_USER', 'DB_PW_REPORTING'].flatMap(k => ['correct-horse-battery', 'P@ssw' + '0rd123'].map(v => [k, v] as const)), ['TOKEN_SERVICE', 'P@ssw' + '0rd123'], ['TOKEN_URL', 'P@ssw' + '0rd123'],
    ['DB_CREDS', 'P@ssw' + '0rd123'], ['VPN_IPSEC_PSK', 'blue-horse-9'], ['REDISCLI_AUTH', 'P@ssw' + '0rd123'], ['REDISCLI_AUTH', 'blue-horse-9'], ['REDISCLI_AUTH_PROD', 'blue-horse-9'], ['GITHUB_PAT', 'blue-horse-9'],
    ['WEBHOOK_PATH', '/hooks/internal'], ['WEBHOOK_PATH', 'hooks/internal'], ['SLACK_WEBHOOK', 'T000/B000/abcdefgh'],
    // weak ones, from 10 characters up
    ['DBPASS', 'hunter22x'], ['SMTPPWD', 'hunter22x'], ['ADMIN_PASSWORD2', 'correct' + 'horsebattery'], ['ADMIN_PASSWORD', 'correct' + 'horsebattery'], ['LICENSE_KEY', 'QWERTY' + 'UIOPAS'], ['UNLOCK_PIN', '8392' + '017465'],
  ] as const) expect([key, isEnvSecret(key, value)]).toEqual([key, true])
})

test('a weak value stays readable when it is short or a word a dev setup shares with everything else', () => {
  for (const [key, value] of [['DB_PASSWORD', 'postgres'], ['REDIS_PASSWORD', 'null'], ['PIN_SECRET', '8392' + '0174'], ['DB_PASSWORD', 'Pa5' + 'wd!x'], ['SECRET_KEY', 'development'], ['POSTGRES_PASSWORD', 'postgresql'], ['USE_TOKEN', 'true']] as const)
    expect([key, value, isEnvSecret(key, value)]).toEqual([key, value, false])
})

test('a name that holds a secret word but says something else leaves an ordinary value readable', () => {
  for (const [key, value] of [
    ['PRIMARY_KEY', 'customer_id'], ['PARTITION_KEY', 'tenant-id-2'], ['CACHE_KEY', 'app:users:v2'], ['KEY_PREFIX', 'portal-cache'], ['API_KEY_HEADER', 'X-Api-Key-2'], ['SSH_KEY_NAME', 'my-laptop-key1'], ['HOTKEY', 'ctrl+shift+k'],
    ['TOKEN_ENDPOINT_AUTH_METHOD', 'client_secret_post'], ['TOKEN_URL', 'https://auth.example.com/oauth/token'], ['TOKEN_EXPIRES_IN', '7-days-max'], ['PASSWORD_MIN_LENGTH', '12-characters'], ['PASSWORD_RESET_URL', 'https://app.example.com/reset'],
    ['SECRET_MANAGER', 'aws-secrets-manager'], ['SECRET_NAME', 'prod/db-creds'], ['SECRET_GROUP', 'team-a2-secrets'], ['PASSWORD_LOGIN', 'enabled-for-all'], ['TOKENS_PER_MINUTE', '200000'], ['TOKEN_BUCKET', 'my-bucket-2024'], ['MAP_PIN_ICON', 'marker-icon-2x.png'], ['CORS_BYPASS', 'internal-only-2'], ['OLDPWD', '/home/me/some-project2'], ['JWT_ALGORITHM', 'RS256-default'], ['PWD', '/home/me/some-project2'],
  ] as const) expect([key, isEnvSecret(key, value)]).toEqual([key, false])
})

test('under any other name only a value with the shape of a secret is masked', () => {
  for (const [key, value] of [
    ['AWS_ACCESS_KEY_ID', 'AK' + 'IA' + 'A'.repeat(16)], ['TWILIO_ACCOUNT_SID', 'AC' + HEX], ['SENTRY_DSN', 'https://' + HEX + '@o1.ingest.sentry.io/12'], ['MONGODB_URI', 'mongodb+srv://app:hunter22x@cluster0.example.net/db'],
    ['CLOUDINARY_URL', 'cloudinary://1234:' + MIXED + '@demo'], ['JDBC_URL', 'jdbc:postgresql://db:5432/app?user=x&password=abcd1234'], ['ADO', 'Server=db;User=sa;Password=blue-horse;'], ['MYSQL_DSN', 'app:hunter22@tcp(db:3306)/app'],
    ['PASSWORD_HASH', '$2b$12$' + MIXED], ['ADMIN_LOGIN', 'Tr0ub4' + 'dor&3'], ['BASIC_AUTH', 'admin:hunter22'], ['BASIC_AUTH', 'admin:blue-horse-9'], ['BASIC_AUTH', 'admin:kJ8/sTq2+Lm9'], ['DB_LOGIN', 'admin:letmein'], ['AUTH', 'dXNlcjpw' + 'YXNz'], ['BLOB', 'aB3dE6+gH9j' + 'K2mN=='],
  ] as const) expect([key, isEnvSecret(key, value)]).toEqual([key, true])
  for (const [key, value] of [
    ['TWILIO_PHONE_NUMBER', '+15005550006'], ['ADMIN_EMAIL', 'admin@example.com'], ['VERCEL_URL', 'my-app-git-main-team.vercel.app'], ['AUTH0_DOMAIN', 'dev-abc12345.us.auth0.com'], ['KAFKA_BROKERS', 'broker1:9092,broker2:9092'],
    ['SLACK_CHANNEL', '#deploys-2'], ['APP_NAME', 'customerPortal'], ['MODULE', 'myAppUiKitDemo'], ...['customerPortalAPI', 'JSONFormatter', 'PostgreSQLDialect', 'XMLHttpRequest', 'HTMLDivElement', 'WebGLRenderingContext'].map(v => ['CLASS_NAME', v] as const),
    ['AUTH_HOST', 'auth-service:8080'], ['HTTP_AUTH', 'localhost:8080'], ['SMTP_AUTH', 'cram-md5'], ['NEXT_PUBLIC_AUTH', 'firebase-auth'], ['AUTH', 'https://auth.example.com'], ['GIT_HOOKS_PATH', '.husky/hooks'], ['TOKEN_ISSUER', 'https://auth.example.com'], ['TOKEN_SERVICE', 'auth-svc'], ['LOG_FORMAT', '%(asctime)s %(levelname)s'], ['DATE_FORMAT', '%Y-%m-%d'], ['PYTHONPATH', '/app/src:/app/lib'], ['ROLE_ARN', 'arn:aws:iam::123456789012:role/deploy-2'], ['MAIN_CLASS', 'com.example.MyBigApplicationV2'],
    ['RUNTIME', 'node:20-alpine'], ['PINNED', 'node:20@sha256:' + HEX + HEX], ['CONTACT', 'mailto:ops@example.com'], ['JDBC_PLAIN', 'jdbc:postgresql://db:5432/app'], ['MODEL', 'meta-llama/Meta-Llama-3.1-8B-Instruct'], ['CORS_ORIGIN', 'https://*.example.com'], ['STARTED_AT', '20261228T070000Z'], ['AZURE_TENANT_ID', '8f1c2d3e-1111-2222-3333-444455556666'],
  ] as const) expect([key, isEnvSecret(key, value)]).toEqual([key, false])
})

test('env seeding leaves benign URLs, addresses, paths and timezones readable in a session', async ($, on) => {
  const env = [
    'GITHUB_TOKEN=' + GH,
    'API_URL=http://localhost:3000',
    'DATA_DIR=/var/lib/myapp',
    'TZ=America/New_York',
    'DATABASE_URL=postgres://user:s3cr3t@localhost:5432/mydb',
  ].join('\n')
  const { store, files } = world(on, {}, { '/p/.env': env })
  listed(on, files)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const vault = store.get('vault:s1') as any
  expect(vault.ph).toEqual({
    [ph('GITHUB_TOKEN')]: GH,
    [ph('DATABASE_URL', 2)]: 'postgres://user:s3cr3t@localhost:5432/mydb',
  })
})

test('a seeded URL puts its password and the URL without its query in the vault too; forgetting one skips its key', async ($, on) => {
  const PW = 'Hq7Rt2Wn' + '9Yc4', AT = 'p' + 'w@9Yc4zz', TOK = 'k3y9x2q7' + 'abcd'
  const env = [`DATABASE_URL=postgres://app:${PW}@db.internal:5432/app?sslmode=require`, `REDIS_URL=redis://:${encodeURIComponent(AT)}@cache:6379/0`, `API_URL=https://api.example.com/v1?api_key=${TOK}&page=2`, `MYSQL_DSN=app:${PW}x@tcp(db:3306)/app`,
    `JDBC_URL=jdbc:mysql://app:${PW}j@db/app?useSSL=false`, `ORACLE_URL=jdbc:oracle:thin:app/${PW}o@//db:1521/x`]
  // an R2DBC URL, an email address as the user, characters that should have been encoded, two in one, a service account's JSON
  const key = ['-----BEGIN PRIV' + 'ATE KEY-----', 'MIIabcd1234efgh5678ijkl', '-----END PRIV' + 'ATE KEY-----'].join('\n')
  for (const [v, ...parts] of [
    [`r2dbc:postgresql://app:${PW}@db/app?schema=x`, PW, `r2dbc:postgresql://app:${PW}@db/app`], [`smtp://ops@example.com:${PW}@smtp.example.com:587`, PW], ['smtp://ops@example.com:blue-horse-9@smtp.example.com', 'blue-horse-9'], [`smtp://ops%40example.com:${PW}@smtp.example.com`, PW],
    ['postgres://app:Hq7/Rt2Wn9@db/app?x=1', 'Hq7/Rt2Wn9', 'postgres://app:Hq7/Rt2Wn9@db/app'], ['postgres://app:Hq7?Rt2#Wn9@db/app?x=1', 'Hq7?Rt2#Wn9', 'postgres://app:Hq7?Rt2#Wn9@db/app'], [`postgres://a:${PW}@h1/db,postgres://b:${PW}x@h2/db`, PW, `${PW}x`],
    [JSON.stringify({ type: 'service_account', private_key: `${key}\n`, nested: { dbPassword: 'blue-horse-9', name: 'plain-name-2' } }), `${key}\n`, 'blue-horse-9'],
  ] as [string, ...string[]][]) expect([v, isEnvSecret('X', v), parts.filter(p => !partsOf(v).some(x => x.text === p))]).toEqual([v, true, []])
  // no password in these
  for (const v of ['https://example.com:8080/path/@user', 'https://example.com:443/@user?x=1', 'git@github.com:org/repo@v1', 'git+ssh://git@github.com:org/repo.git@main', '{"name": "plain-name-2", "port": 5432}', '{not json']) expect([v, partsOf(v)]).toEqual([v, []])
  const { store, files, entered } = world(on, {}, { '/p/.env': env.join('\n') })
  listed(on, files)
  const toasts = toasted(on)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(toasts).toEqual(['redact: masked 6 values from .env files (/redact)'])
  const { ph: held, by } = store.get('vault:s1') as any
  expect(held).toEqual({
    [ph('DATABASE_URL')]: env[0]!.slice(13), [ph('DATABASE_URL_PASSWORD', 2)]: PW, [ph('DATABASE_URL', 3)]: `postgres://app:${PW}@db.internal:5432/app`,
    [ph('REDIS_URL', 4)]: env[1]!.slice(10), [ph('REDIS_URL_PASSWORD', 5)]: AT, [ph('REDIS_URL_PASSWORD', 6)]: encodeURIComponent(AT),
    [ph('API_URL', 7)]: env[2]!.slice(8), [ph('API_URL_API_KEY', 8)]: TOK,
    [ph('MYSQL_DSN', 9)]: env[3]!.slice(10), [ph('MYSQL_DSN_PASSWORD', 10)]: `${PW}x`,
    [ph('JDBC_URL', 11)]: env[4]!.slice(9), [ph('JDBC_URL_PASSWORD', 12)]: `${PW}j`, [ph('JDBC_URL', 13)]: `jdbc:mysql://app:${PW}j@db/app`,
    [ph('ORACLE_URL', 14)]: env[5]!.slice(11), [ph('ORACLE_URL_PASSWORD', 15)]: `${PW}o`,
  })
  expect(by[ph('DATABASE_URL_PASSWORD', 2)]).toBe('.env: DATABASE_URL')
  expect(await entered($, `tried "${PW}" on postgres://app:${PW}@db.internal:5432/app, then ${AT}`)).toBe(`tried "${ph('DATABASE_URL_PASSWORD', 2)}" on ${ph('DATABASE_URL', 3)}, then ${ph('REDIS_URL_PASSWORD', 5)}`)
  const m = await mount($)
  await m.press({ key: `forget-${ph('DATABASE_URL_PASSWORD', 2)}` })
  expect(JSON.parse(files.get(RULES)!).envSkip).toEqual(['DATABASE_URL'])
})

// A literal value kept in the rules file: a customer name, split so no rule of the live plugin reads it
const CUST = 'Jane' + ' Q Customer'
test('values in the rules file seed every session, env files off too, under their label; an invalid entry is skipped', async ($, on) => {
  const values = [{ label: 'NOTEXT' }, { text: CUST, label: 'CUSTOMER', ignoreCase: true }, { text: 'ab', label: 'X' }, { text: 'Some' + ' Name', label: 'bad label' }, 'nope']
  const { store, entered } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, values, rules: ON }) })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const vault = store.get('vault:s1') as any
  expect(vault.ph).toEqual({ [ph('CUSTOMER')]: CUST })
  expect(vault.by[ph('CUSTOMER')]).toBe('value: CUSTOMER')
  expect(vault.ci[ph('CUSTOMER')]).toBe(true)
  // another case masks too, as a variant, so restore writes it as it was spelled
  expect(await entered($, `call ${CUST.toLowerCase()} today`)).toBe(`call ${ph('CUSTOMER', '1b')} today`)
})

test('a value forgotten in the pane is not seeded again until the rules file changes', async ($, on) => {
  const { store, files, entered } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, values: [{ text: CUST, label: 'CUSTOMER' }], rules: ON }) })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const m = await mount($)
  await m.press({ key: `forget-${ph('CUSTOMER')}` })
  expect(await entered($, `hi ${CUST}`)).toBe(`hi ${CUST}`)
  files.set(RULES, JSON.stringify({ envFiles: false, values: [{ text: CUST, label: 'CUSTOMER' }], rules: [] }))
  expect(await entered($, `hi ${CUST}`)).toBe(`hi ${ph('CUSTOMER', 2)}`)
  expect(Object.keys((store.get('vault:s1') as any).ph)).toEqual([ph('CUSTOMER', 2)])
})

test('a value added to the rules file mid-turn masks the next tool result, before any new prompt', async ($, on) => {
  const { files } = world(on, {}, { [RULES]: JSON.stringify({ envFiles: false, rules: ON }) })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  const session = mock.session(on)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  files.set(RULES, JSON.stringify({ envFiles: false, values: [{ text: CUST, label: 'CUSTOMER' }], rules: ON }))
  await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: `hi ${CUST}` }] }] } } as any)
  expect((session.appended() as any[])[0].message.content[0].content[0].text).toBe(`hi ${ph('CUSTOMER')}`)
})

test('/redact mask LABEL: text keeps a value in the rules file and masks it at once; its reply names no value', async ($, on) => {
  const kept = { text: 'x', label: 'bad label' }
  const { files, entered } = world(on, {}, { [RULES]: JSON.stringify({ values: [kept], rules: ON }) })
  const toasts = toasted(on)
  const run = runner($, toasts)
  const bob = 'Bob' + ' Example'
  expect(await run(`mask NAME: ${bob}`)).toBe('masked as NAME from now on, kept as value 2')
  expect(JSON.parse(files.get(RULES)!).values).toEqual([kept, { text: bob, label: 'NAME' }])
  expect(toasts.join('\n')).not.toContain(bob)
  expect(await run(`mask NAME: ${bob}`)).toBe('already there, as value 2')
  expect(await run('mask NAME: ab')).toBe('not added: a value needs 4 to 16384 characters with a letter or digit')
  expect(await run(`mask bad: ${bob}`)).toBe('not added: give LABEL: text, the label in capitals, digits and _')
  expect(await entered($, `from ${bob}.`)).toBe(`from ${ph('NAME')}.`)
})

// #27 (a): a forked session gets a new id but carries its parent's rows, and the API names no
// parent. Its vault starts empty, so each label's numbers the carried rows use are reserved: an old
// placeholder stays refused, and a new value takes the next number, never an old one.
test("a forked session reserves the carried rows' placeholder numbers: an old one stays refused, a new value takes the next", async ($, on) => {
  // the parent's vault under s0; the fork runs as s1, the world's session id
  const { store, entered } = world(on, { 'vault:s0': HOLDS_GH['vault:s1'] }, BOTH)
  on('session.messages', () => ({ value: [
    { role: 'user', text: `key ${ph('API_KEY')}, literal ${esc('EMAIL', 7)}`, toolUses: [] },
    { role: 'assistant', text: 'ok', toolUses: [{ name: 'Bash', input: { command: `echo ${ph('API_KEY', 2)}` } }] },
  ] }) as any)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  const r: any = await $.tool.call({ tool: 'Bash', command: `echo ${ph('API_KEY')}` })
  expect(r.deny).toContain('is no placeholder')
  expect(await entered($, `key ${ANT}`)).toBe(`key ${ph('API_KEY', 3)}`)
  const again: any = await $.tool.call({ tool: 'Bash', command: `echo ${ph('API_KEY')}` })
  expect(again.deny).toContain('is no placeholder')
  expect(ran).toEqual([])
  // an escaped placeholder in a row reserves nothing
  expect((store.get('vault:s1') as any).n).toBe(3)
  expect((store.get('vault:s0') as any).ph).toEqual({ [ph('API_KEY')]: GH })
})

test("a forked session reserves a carried variant's number too", async ($, on) => {
  const { store, entered } = world(on, {}, BOTH)
  on('session.messages', () => ({ value: [{ role: 'user', text: `see ${ph('API_KEY', '4b')}`, toolUses: [] }] }) as any)
  expect(await entered($, `key ${GH}`)).toBe(`key ${ph('API_KEY', 5)}`)
  expect((store.get('vault:s1') as any).n).toBe(5)
})

// A carried row can hold any text (a file, a tool's output): a placeholder-shaped one numbered past
// what a fork reserves is skipped, so the counter never reaches where +1 stops counting.
test("a carried placeholder with a number too large to count from reserves nothing, so new values stay apart", async ($, on) => {
  const { store, entered } = world(on, {}, BOTH)
  on('session.messages', () => ({ value: [{ role: 'user', text: `see ${ph('API_KEY', 9007199254740992)} and ${ph('EMAIL', 1000000000000)}`, toolUses: [] }] }) as any)
  expect(await entered($, `key ${GH}`)).toBe(`key ${ph('API_KEY')}`)
  expect(await entered($, `key ${ANT}`)).toBe(`key ${ph('API_KEY', 2)}`)
  expect((store.get('vault:s1') as any).ph).toEqual({ [ph('API_KEY')]: GH, [ph('API_KEY', 2)]: ANT })
})

test('a fork whose rows hold the highest number it reserves numbers on from there, its values apart', async ($, on) => {
  const { entered } = world(on, {}, BOTH)
  on('session.messages', () => ({ value: [{ role: 'user', text: `see ${ph('EMAIL', 999999999999)}`, toolUses: [] }] }) as any)
  expect(await entered($, `keys ${GH} ${ANT}`)).toBe(`keys ${ph('API_KEY', 1000000000000)} ${ph('API_KEY', 1000000000001)}`)
})

test('a vault of the old format is not read: the session starts one of its own', async ($, on) => {
  const { entered } = world(on, { 'vault:s1': { at: 39 * DAY, n: { API_KEY: 1 }, ph: { API_KEY_1: ANT } } }, BOTH)
  expect(await entered($, `keys ${GH} ${ANT}`)).toBe(`keys ${ph('API_KEY')} ${ph('API_KEY', 2)}`)
})

test('a new session whose rows cannot be read starts its vault from 1', async ($, on) => {
  const { entered } = world(on, {}, BOTH)
  on('session.messages', () => { throw new Error('no rows') })
  expect(await entered($, `key ${ANT}`)).toBe(`key ${ph('API_KEY')}`)
})

// #27 (b): the engine sends a suggestion to an attached client (`ui_prompt_suggest`) as the
// prompt.suggest hooks left it, and the event names no surface: so values come back only while the
// terminal is the one surface the session draws on.
test('prompt.suggest restores values only while the terminal is the only surface', async ($, on) => {
  world(on, HOLDS_GH)
  let surfaces: string[] = ['terminal']
  on('session.surfaces', () => ({ value: surfaces }) as any)
  const got: string[] = []
  on('prompt.suggest', (_$: any, e: any) => { got.push(e.text); return { isShown: true } as any })
  await $.prompt.suggest({ text: `use ${ph('API_KEY')}`, origin: { kind: 'suggestion' } } as any)
  surfaces = ['terminal', 'mobile']
  await $.prompt.suggest({ text: `use ${ph('API_KEY')}`, origin: { kind: 'suggestion' } } as any)
  surfaces = []
  await $.prompt.suggest({ text: `use ${ph('API_KEY')}`, origin: { kind: 'suggestion' } } as any)
  expect(got).toEqual([`use ${GH}`, `use ${ph('API_KEY')}`, `use ${ph('API_KEY')}`])
})

// #27 (c): an Agent call's prompt is restored like any tool input, as decided: a subagent shares
// the session's id and so its vault (measured, 2026-11-30), and its first row is masked again by
// the known-values pass. A teammate in another process holds a vault of its own.
test("tool.call restores an Agent call's prompt to the real value", async ($, on) => {
  world(on, HOLDS_GH)
  const ran: any[] = []
  on('tool.call', async (_$: any, e: any) => { ran.push(e); return { result: {} } as any })
  await $.tool.call({ tool: 'Agent', description: 'd', prompt: `log in with ${ph('API_KEY')}`, subagent_type: 'general-purpose' } as any)
  expect(ran[0].prompt).toBe(`log in with ${GH}`)
})

// SendMessage's text was restored in tool.call; leaving the conversation, it is masked again. A
// subagent of this session shares its vault, so its placeholders stay live handles there.
test('a message sent to a subagent of this session is masked, a new value too, its placeholders live', async ($, on) => {
  const { store } = world(on, HOLDS_GH, BOTH)
  on('agent.list', () => ({ value: [{ id: 'a1', name: 'scout', kind: 'local_agent' }] }) as any)
  const sent: string[] = []
  on('session.send', (_$: any, e: any) => { sent.push(e.text); return { isDelivered: true } as any })
  const r: any = await $.session.send({ to: 'scout', text: `use ${GH} and ${ANT}` } as any)
  await $.session.send({ to: 'a1', text: `use ${GH}` } as any)
  await $.session.send({ to: 'main', text: `use ${GH}`, agentId: 'a1' } as any)
  expect(r.isDelivered).toBe(true)
  expect(sent).toEqual([`use ${ph('API_KEY')} and ${ph('API_KEY', 2)}`, `use ${ph('API_KEY')}`, `use ${ph('API_KEY')}`])
  expect((store.get('vault:s1') as any).ph[ph('API_KEY', 2)]).toBe(ANT)
})

// Any other recipient (another session, a teammate) may hold a vault of its own, where the same
// number names another value: the placeholders go escaped, as text it can never restore.
test('a message sent to another session or a teammate carries its placeholders escaped', async ($, on) => {
  world(on, HOLDS_GH, BOTH)
  let agents: any = [{ id: 'a1', name: 'scout', kind: 'local_agent' }, { id: 'researcher@t', name: 'researcher', kind: 'in_process_teammate' },
    { id: 'a2', name: 'pair', kind: 'local_agent' }, { id: 'pair@t', name: 'pair', kind: 'in_process_teammate' }]
  on('agent.list', () => { if (!agents) throw new Error('no list'); return { value: agents } as any })
  const sent: string[] = []
  on('session.send', (_$: any, e: any) => { sent.push(e.text); return { isDelivered: true } as any })
  await $.session.send({ to: 'other-session', text: `use ${GH}, ${ph('API_KEY')} and ${esc('EMAIL', 3)}` } as any)
  await $.session.send({ to: 'researcher', text: `use ${GH}` } as any)
  // a name a subagent and a teammate share, and main from the main conversation or a teammate
  await $.session.send({ to: 'pair', text: `use ${GH}` } as any)
  await $.session.send({ to: 'main', text: `use ${GH}` } as any)
  await $.session.send({ to: 'main', text: `use ${GH}`, agentId: 'researcher@t' } as any)
  agents = null
  await $.session.send({ to: 'scout', text: `use ${GH}` } as any)
  expect(sent).toEqual([`use ${esc('API_KEY')}, ${esc('API_KEY')} and ${esc('EMAIL', 3)}`, ...Array(5).fill(`use ${esc('API_KEY')}`)])
})

test('a message whose masking fails is not sent', async ($, on) => {
  on('session.id', () => ({ value: 's1' }))
  on('store.get', () => { throw new Error('store down') })
  const sent: string[] = []
  on('session.send', (_$: any, e: any) => { sent.push(e.text); return { isDelivered: true } as any })
  const r: any = await $.session.send({ to: 'scout', text: `use ${GH}` } as any)
  expect(r.isDelivered).toBe(false)
  expect(r.reason).toContain('redact')
  expect(sent).toEqual([])
})
