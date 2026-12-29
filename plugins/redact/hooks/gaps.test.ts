import { test, expect, mock } from 'claude-code/testing'
import type { TestBody, TestOptions } from 'claude-code/testing'
import { envValues, isEnvSecret } from './env'
import { fresh, mask, withhold } from './redact'
import { EXAMPLES } from './rules'
import { DAY, RULES, file, mount, world } from './pane-helpers'
import { ENV, PW, SHAPES } from '../tests/data'

// What redact did not do at first, and what it does not do yet. A gap states what should hold, and passes while it does not. Once it holds the test fails, so
// the fix makes it a plain test. The ids are Roadbook tickets. ../tests/live.mjs checks the same in a real Claude Code.
const gap = (ticket: string, name: string, body: TestBody, options: TestOptions = {}) =>
  test(`open gap, ${ticket}: ${name}`, options, async ($, on) => {
    try { await body($, on) } catch (e) {
      if ((e as Error).name === 'AssertionError') return
      throw e
    }
    throw new Error(`${ticket}: this holds now, make it a plain test`)
  })
const pat = (src: string, label = 'SECRET') => ({ re: new RegExp(src, 'gd'), label })
const ph = (label: string) => '${REDACT_' + `1:?${label}}`

// gives what Claude reads of a tool's output; made before the first use of `$`, as the kit wants its mocks
const reader = (on: any) => {
  const session = mock.session(on)
  return async ($: any, text: string, tool = 'Bash'): Promise<string> => {
    await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool }, uuid: 'u1',
      message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] } })
    return (session.appended() as any[]).at(-1).message.content[0].content[0].text
  }
}

// the env file's values, held as a session holds them that starts beside it
for (const { name, raw, text, gap: ticket } of SHAPES) {
  const body: TestBody = async ($: any, on) => {
    world(on, {}, { '/p/.env': ENV })
    const read = reader(on)
    on('fs.list', () => ({ value: [{ name: '.env', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] }) as any)
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }) as any)
    await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
    expect(await read($, text)).not.toContain(raw)
  }
  if (ticket) gap(ticket, `a held value is masked ${name}`, body)
  else test(`a held value is masked ${name}`, body)
}

const KEY = 'sk-ant-' + 'api03-' + 'abcdefghijklmnopqrstuv'
const KEYS = [pat(EXAMPLES[0]!.pattern, 'API_KEY')]
for (const [name, text] of Object.entries({
  'after a colour code': `\u001b[32m${KEY}`, 'after \\n in JSON': JSON.stringify(`line\n${KEY}`), 'after %3D': `key%3D${KEY}`, 'after _': `x_${KEY}`, 'as -pVALUE': `-p${KEY}`,
  'after \\u003d in JSON': `key\\u003d${KEY}`, 'after a colour code with two numbers': `\u001b[1;32m${KEY}`,
})) test(`the example key rule masks a key ${name}`, () => { expect(mask(text, fresh(), KEYS)).toBe(text.replace(KEY, ph('API_KEY'))) })
test('the example key rule leaves a word that holds sk- alone', () => {
  for (const s of ['disk-encryption-settings-backup', '"\\ndisk-encryption-settings-backup"', '--ask-for-confirmation-every-time', 'C:\\task-runner-output-directory-x', 'mask%20risk-assessment-for-this-quarter'])
    expect(mask(s, fresh(), KEYS)).toBe(s)
})

// settings that are no secret, as env files hold them; the first six are the ones T-434 names
const ORDINARY = `APP_NAME=customer-portal
DB_HOST=db.internal
DB_NAME=app_production
LOG_FORMAT=json-pretty
MODEL=claude-opus-5-6
PRIMARY_KEY=customer_id
APP_NAME="My Shop 2"
COMPOSE_PROJECT_NAME=customer-portal
DB_HOST=postgres.default.svc.cluster.local
DB_DATABASE=customer_portal
DB_USERNAME=app_user
POSTGRES_USER=app_user
POSTGRES_DB=customer_portal
POSTGRES_HOST_AUTH_METHOD=scram-sha-256
MAIL_HOST=smtp.mailgun.org
MAIL_FROM_NAME="Customer Portal"
QUEUE_NAME=email-queue
QUEUE_CONNECTION=redis_queue
SERVICE_NAME=billing-api
OTEL_SERVICE_NAME=billing-api
LOG_CHANNEL=daily_file
NODE_OPTIONS=--max-old-space-size=4096
JAVA_OPTS=-Xmx512m
OPENAI_MODEL=gpt-5-mini
ANTHROPIC_MODEL=claude-sonnet-5-6
EMBEDDING_MODEL=text-embedding-3-small
NEXT_PUBLIC_SITE_URL=https://www.customer-portal.nl/nl
NEXT_PUBLIC_API_URL=https://api.customer-portal.nl/customers
ALLOWED_HOSTS=localhost,127.0.0.1
CORS_ORIGIN=*.customer-portal.nl
DOMAIN=customer-portal.nl
DEFAULT_LOCALE=nl-NL.UTF8
FEATURE_FLAGS=new-checkout,dark-mode
CACHE_PREFIX=portal_cache
SESSION_DRIVER=database2
KEYCLOAK_REALM=customer-portal
KEYCLOAK_CLIENT_ID=portal-frontend
AZURE_TENANT_ID=8f1c2d3e-1111-2222-3333-444455556666
AWS_DEFAULT_REGION=eu-west-1
RAILS_ENV=production
DJANGO_SETTINGS_MODULE=portal.settings.prod
CRON_SCHEDULE="*/5 * * * *"
BUILD_DATE=20261228T0700
VITE_APP_VERSION=1.24.0-beta.1
GIT_BRANCH=feature/new-checkout
NPM_CONFIG_REGISTRY=https://registry.npmjs.org/
KEY_PREFIX=portal-cache
TOKEN_ENDPOINT_AUTH_METHOD=client_secret_post`.split('\n')
const hidden = (lines: string[]) => lines.filter(l => envValues(l).some(x => isEnvSecret(x.key, x.value)))
test('every ordinary setting stays readable', () => { expect(hidden(ORDINARY)).toEqual([]) })
for (const [key, value] of [['ADMIN_PASSWORD', 'correct' + 'horsebattery'], ['JWT_SECRET', 'super' + 'secret'], ['API_KEY', 'QWERTY' + 'UIOPAS']] as const)
  test(`the weak value of ${key} is masked, as its key says what it is`, () => { expect(isEnvSecret(key, value)).toBe(true) })
for (const [name, line, value] of [
  ['followed by ;', `A_KEY='${PW}';`, PW], ['followed by # with no space', `A_KEY="${PW}"#note`, PW], ['with a comment that has quotes', `A_KEY="${PW}" # it's "x"`, PW],
  ['that holds an escaped quote', `A_KEY="${PW}\\"x"`, `${PW}"x`], ['in single quotes that holds an escaped one', `A_KEY='${PW}\\'x'`, `${PW}'x`], ['that ends in a backslash', `A_KEY="${PW}\\"`, `${PW}\\`], ['in single quotes that ends in a backslash', `A_KEY='${PW}\\'`, `${PW}\\`],
  ["that holds quotes of its own", `A_KEY="{"a": "${PW}"}"`, `{"a": "${PW}"}`], ["after a colon, as dotenv takes it", `A_KEY: ${PW}`, PW], ['that holds an escaped backslash', `A_KEY="${PW}\\\\x"`, `${PW}\\x`], ['that holds a \\n', `A_KEY="${PW}\\nx"`, `${PW}\\nx`],
] as const) test(`a quoted env value ${name} is read`, () => { expect(envValues(line)).toEqual([{ key: 'A_KEY', value }]) })

// Another session's vault in the store, printed in every way a tool prints a file: whether redact refuses the call or masks
// what comes back.
const STORED = { 'vault:other': { at: 39 * DAY, n: 2, ph: { [ph('OTHER_KEY')]: PW, [ph('OTHER_PIN').replace('_1', '_2')]: 'pin "7' + '3"', [ph('OTHER_WORD').replace('_1', '_3')]: 'spin' }, by: { [ph('OTHER_KEY')]: '.env: OTHER_KEY' } } }
const store = '/h/.claude/plugins/store/redact_dboeter-1.json'
const pretty = JSON.stringify(STORED, null, 2), line = pretty.split('\n').find(l => l.includes(PW))!
for (const guard of [false, true]) test(`with the guard ${guard ? 'on' : 'off'}, another session's value stays out of every way to read the store`, { options: { guard } }, async ($: any, on) => {
  const { store: vaults } = world(on, STORED)
  const read = reader(on)
  on('tool.call', async () => ({ result: {} }) as any)
  // the file's own text
  const reads = [
    { tool: 'Read', file_path: store }, { tool: 'Grep', pattern: 'KEY', path: '/h/.claude/plugins/store' }, { tool: 'Grep', pattern: 'KEY', path: '/h/.claude' },
    ...[`cat ${store}`, 'cat ~/.claude/plugins/store/redact_*.json', 'grep -rni api_key ~/.claude/plugins', 'grep -rni api_key ~/.claude'].map(command => ({ tool: 'Bash', command })),
  ]
  const texts = [pretty, JSON.stringify(STORED), line, `12\t${line}`, `store/redact_x.json:7:${line}`, line.slice(0, -5), line.slice(line.indexOf('OTHER')), JSON.stringify({ out: pretty }), line.replaceAll('"', "'"),
    JSON.stringify(Object.entries(STORED['vault:other'].ph).map(([key, value]) => ({ key, value })), null, 2)]
  const raw: unknown[] = []
  for (const r of reads) for (const t of texts) {
    if (typeof (await $.tool.call(r)).deny === 'string') continue
    const got = await read($, t, r.tool)
    if (got.includes(PW) || got.includes(PW.slice(0, 11)) || got.includes('7' + '3')) raw.push([r, t, got])
  }
  expect(raw).toEqual([])
  expect(vaults.get('vault:other')).toEqual(STORED['vault:other'])
})
test('a call that names the store gets no value of another session in any shape; a search that prints none of it is left as it is', async ($: any, on) => {
  world(on, STORED)
  const rows = mock.session(on)
  let printed = ''
  on('tool.call', async () => ({ result: {}, text: printed }) as any)
  const run = async (command: string, text: string) => {
    printed = text
    await $.tool.call({ tool: 'Bash', command, tool_use_id: 't9' })
    await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1',
      message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't9', content: [{ type: 'text', text }] }] } })
    return (rows.appended() as any[]).at(-1).message.content[0].content[0].text as string
  }
  // the values alone, as jq or a script prints them
  expect(await run(`jq -r '.[].ph[]' ${store}`, `${PW}\npin "7${'3'}"\n`)).toBe("(another session's value, withheld by redact)\n(another session's value, withheld by redact)\n")
  // over the whole of Claude Code's folder, with no key and no path in what comes back: only what can be nothing else
  for (const command of ["grep -rhoE 'Zx9[A-Za-z0-9]+' ~/.claude", `grep -rh OTHER_KEY /h/.claude/plugins | cut -d'"' -f4`, "grep -rhoE 'Zx9[A-Za-z0-9]+' ~", 'tail /tmp/claude-1000/x/tasks/b1.output', 'cat /h/.claude/projects/x/tool-results/a.txt'])
    expect([command, await run(command, `${PW}\nspin`)]).toEqual([command, "(another session's value, withheld by redact)\nspin"])
  // the path of the store in what was printed
  expect(await run('x', `/h/.claude/plugins/store/redact_dboeter-1.json:${PW}`)).toBe("/h/.claude/plugins/store/redact_dboeter-1.json:(another session's value, withheld by redact)")
  // the folder's own listing holds pieces of other values (a short one: `pin`), and stays as it is
  const listing = 'agent-log_dboeter-eb158aa4eb3f.json  redact_dboeter-1.json  spinning_x.json'
  expect(await run('ls ~/.claude/plugins/store', listing)).toBe(listing)
  for (const text of ['/h/.claude/CLAUDE.md:3:use pnpm', '{ "${API_KEY}": "from the shell", "a": "b" }', `the key is ${ph('OTHER_KEY').replace('{', '{!')}: see "docs"`]) expect(await run('grep -r pnpm ~/.claude', text)).toBe(text)
})
test('a ! command and a file mentioned with @ give away no value of another session either', async ($: any, on) => {
  world(on, STORED)
  const rows = mock.session(on), OUT = "(another session's value, withheld by redact)"
  let mention = ''
  on('prompt.attachment', () => ({ text: mention }))
  const row = async (text: string) => { await $.session.append({ door: 'command', origin: { kind: 'composer' }, uuid: 'u1', message: { type: 'user', role: 'user', content: [{ type: 'text', text }] } }); return (rows.appended() as any[]).at(-1).message.content[0].text as string }
  const out = (s: string) => `<bash-stdout>${s}</bash-stdout><bash-stderr></bash-stderr>`
  await row(`<bash-input>jq -r '.[].ph[]' ${store}</bash-input>`)
  expect(await row(out(`${PW}\nspin`))).toBe(out(`${OUT}\n${OUT}`))
  await row("<bash-input>grep -rhoE 'Zx9[A-Za-z0-9]+' ~/.claude</bash-input>")
  expect(await row(out(`${PW}\nspin`))).toBe(out(`${OUT}\nspin`))
  await row('<bash-input>cat notes.txt</bash-input>')
  expect(await row(out(`${PW}\nspin`))).toBe(out(`${PW}\nspin`))
  const got = async (text: string) => { mention = text; return (await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } })).text }
  const file = (path: string, text: string) => `Called the Read tool with the following input: ${JSON.stringify({ file_path: path })}\nResult of calling the Read tool:\n1\t${text}`
  expect(await got(file('/h/.claude/projects/x/tool-results/a.txt', PW))).toBe(file('/h/.claude/projects/x/tool-results/a.txt', OUT))
  expect(await got(file('/p/notes.txt', PW))).toBe(file('/p/notes.txt', PW))
})
test('looking for entries of the store in a long output takes no time to speak of', () => {
  for (const s of ['ACGT'.repeat(250_000), 'A1_'.repeat(300_000), 'KEY}'.repeat(200_000), 'KEY}"  '.repeat(100_000)]) {
    const t = Date.now()
    expect(withhold(s)).toBe(s)
    expect([s.slice(0, 6), Date.now() - t < 1000]).toEqual([s.slice(0, 6), true])
  }
})
test("a JSON file keyed by a value this session masks keeps what stands under that key", async ($: any, on) => {
  const mail = 'ann' + '@example.com'
  world(on, { ...STORED, 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('EMAIL')]: mail } } })
  const rows = mock.session(on), text = `{"${mail}": "admin", "b": 2}`
  on('tool.call', async (_: any, e: any) => ({ result: { stdout: text }, text, ref: 1 }) as any)
  for (const command of ['cat users.json', 'cat ~/.claude/users.json']) {
    // Claude Code makes the row from the record, once a hook changed that
    const r = await $.tool.call({ tool: 'Bash', command, tool_use_id: 't1' })
    expect(r.result.stdout).toBe(text.replace(mail, ph('EMAIL')))
    await $.session.append({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' }, uuid: 'u1', message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: r.result.stdout }] }] } })
    expect((rows.appended() as any[]).at(-1).message.content[0].content[0].text).toBe(text.replace(mail, ph('EMAIL')))
  }
})
test("a JSON a subagent reports keeps a value whose key is one of this session's placeholders", async ($: any, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('EMAIL')]: 'ann' + '@example.com' } } })
  const read = reader(on)
  const text = `{ "${ph('EMAIL')}": "Ann" }`
  expect(await read($, text, 'Agent')).toBe(text)
})

// who decides a call in auto mode with this value in the vault: 'allow' is the classifier's, 'ask' goes to the person
const judged = async ($: any, on: any, held: string, tool: string, input: object) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('HELD')]: held } } })
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  return (await $.tool.judge({ tool, input, tool_use_id: 't1' })).decision
}
test('with dev in the vault, auto mode does not ask about developer.mozilla.org', async ($, on) => {
  expect(await judged($, on, 'dev', 'WebFetch', { url: 'https://developer.mozilla.org/' })).toBe('allow')
})
for (const { name, text, gap: ticket } of SHAPES) if (!ticket) test(`auto mode asks about a call that carries a held value ${name}`, async ($: any, on) => {
  world(on, {}, { '/p/.env': ENV })
  on('fs.list', () => ({ value: [{ name: '.env', kind: 'file', size: 0, mtimeMs: 0, isLink: false }] }) as any)
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }) as any)
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect((await $.tool.judge({ tool: 'Write', input: { file_path: '/p/a', content: text }, tool_use_id: 't1' })).decision).toBe('ask')
})
test('with dev in the vault, auto mode asks about --save-dev, where the word stands on its own', async ($, on) => {
  expect(await judged($, on, 'dev', 'Bash', { command: 'npm install --save-dev x' })).toBe('ask')
})
test('with a model in the vault, auto mode asks about an MCP call that names it', async ($, on) => {
  expect(await judged($, on, 'claude-opus-5-6', 'mcp__x__run', { model: 'claude-opus-5-6' })).toBe('ask')
})

const REPEATS = '(?:\\w+\\s?)+=\\s*(?<v>\\S+)'
test('a rule that repeats a repeat misses behind a long sentence, where the regex engine gives up and reports no match', () => {
  expect(mask(`password = ${PW}`, fresh(), [pat(REPEATS)])).not.toContain(PW)
  expect(mask(`the quick brown fox jumps over the lazy dog again and again. password = ${PW}`, fresh(), [pat(REPEATS)])).toContain(PW)
})
const warned = async ($: any, on: any, rules: object[]) => {
  const { files } = world(on, {}, { [RULES]: file(rules) }), said: string[] = []
  on('ui.toast', (_: any, e: any) => { said.push(e.text); return { value: undefined } as any })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }) as any)
  const pane = async () => { const m = await mount($); await m.press({ key: 'tab-rules' }); const all = JSON.stringify(await m.drawn()); await m.unmount(); return all }
  return { files, said, pane, start: () => $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true }) }
}
test('redact warns that such a rule can miss as it is added, once, and marks it in the pane', async ($: any, on) => {
  const { files, said, pane, start } = await warned($, on, [{ pattern: 'x_[0-9]+' }])
  await $.command.run({ command: 'redact', args: `add ${REPEATS}` })
  expect(files.get(RULES)).toContain(JSON.stringify(REPEATS))
  expect(said).toEqual(['redact: added as rule 2. It can miss a match in long text and give no error: a group in it repeats, with a repeat inside'])
  await start()
  expect(said).toHaveLength(1)
  expect((await pane()).split('can miss a match').length - 1).toBe(1)
})
test('it warns of one a session loads, by its number and no text of it, and not of one that is off', async ($: any, on) => {
  const { said, pane, start } = await warned($, on, [{ pattern: 'x_[0-9]+' }, { pattern: REPEATS }, { pattern: `y${REPEATS}`, enabled: false }])
  await start()
  await $.prompt.submit({ text: 'go', origin: { kind: 'composer' } })
  expect(said.filter(t => /miss/.test(t))).toEqual([expect.stringMatching(/^redact: rule 2 can miss a match in long text/)])
  expect(said.join()).not.toContain('\\w')
  expect((await pane()).split('can miss a match').length - 1).toBe(1)
})
test('it warns of one from settings too', { options: { patterns: ['ACME: acme_\\w+', `ASSIGNED: ${REPEATS}`] } }, async ($: any, on) => {
  const { said, pane, start } = await warned($, on, [])
  await start()
  expect(said.filter(t => /miss/.test(t))).toEqual([expect.stringContaining('pattern #2 from settings can miss')])
  expect((await pane()).split('can miss a match').length - 1).toBe(1)
})
test('no warning for a rule that has one way to split a text', async ($: any, on) => {
  const { said, pane, start } = await warned($, on, [{ pattern: '(?:\\w+\\s)+=(?<v>\\S+)' }])
  await start()
  expect(said.join() + await pane()).not.toContain('miss')
})
