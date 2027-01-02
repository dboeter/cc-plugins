import { test, expect, mock } from 'claude-code/testing'
import type { TestBody, TestOptions } from 'claude-code/testing'
import { envValues, isEnvSecret } from './env'
import { withhold } from './others'
import { fresh, mask } from './redact'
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
  ["in a shell's $'…'", `export A_KEY=$'${PW}'`, PW], ["that holds quotes of its own", `A_KEY="{"a": "${PW}"}"`, `{"a": "${PW}"}`], ["after a colon, as dotenv takes it", `A_KEY: ${PW}`, PW], ['that holds an escaped backslash', `A_KEY="${PW}\\\\x"`, `${PW}\\x`], ['that holds a \\n', `A_KEY="${PW}\\nx"`, `${PW}\\nx`],
] as const) test(`a quoted env value ${name} is read`, () => { expect(envValues(line)).toContainEqual({ key: 'A_KEY', value }) })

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
const OUT = "(another session's value, withheld by redact)"
// a session beside that one: what Claude reads of a call that prints `text`, of a row, and of what the engine adds
const beside = ($: any, on: any, entries: Record<string, unknown> = STORED, given: Record<string, string> = {}, cwd = '/p') => {
  const w = world(on, entries, given, cwd), rows = mock.session(on)
  on('fs.list', (_: any, e: any) => {
    const inside = [...w.files.keys()].filter(f => f.startsWith(`${e.path}/`)).map(f => f.slice(e.path.length + 1)), dirs = new Set(inside.filter(f => f.includes('/')).map(f => f.split('/')[0]!))
    return { value: [...[...dirs].map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 1, isLink: false })), ...inside.filter(f => !f.includes('/')).map(f => ({ name: f, kind: 'file', size: w.files.get(`${e.path}/${f}`)!.length, mtimeMs: 1, isLink: false }))] } as any
  })
  let printed = '', result: object = {}, mention = ''
  on('tool.call', async () => ({ result, text: printed }) as any)
  on('prompt.attachment', () => ({ text: mention }))
  const kept = async (row: object, content: object[]) => { await $.session.append({ uuid: 'u1', ...row, message: { type: 'user', role: 'user', content } } as any); return (rows.appended() as any[]).at(-1).message.content[0] }
  const call = async (input: object, text: string, answer: object = {}) => {
    printed = text; result = answer
    await $.tool.call({ tool_use_id: 't9', ...input } as any)
    return (await kept({ door: 'tool-result', origin: { kind: 'tool', tool: (input as any).tool } }, [{ type: 'tool_result', tool_use_id: 't9', content: [{ type: 'text', text }] }])).content[0].text as string
  }
  return {
    ...w, call,
    run: (command: string, text: string) => call({ tool: 'Bash', command }, text),
    row: async (text: string, door = 'command') => (await kept({ door, origin: { kind: 'composer' } }, [{ type: 'text', text }])).text as string,
    got: async (text: string) => { mention = text; return (await $.prompt.attachment({ type: 'file', text: 'x', origin: { kind: 'engine' } } as any)).text as string },
  }
}
test('a call that names the store gets no value of another session in any shape; a search that prints none of it is left as it is', async ($: any, on) => {
  const { run } = beside($, on)
  for (const command of [
    `jq -r '.[].ph[]' ${store}`, 'cat ~/.claude/plugins/store/*', 'cd ~/.claude/plugins && jq . store/*', 'cat ~/.claude/plugins/*/redact*', "find ~ -name 'redact_*.json' -exec jq -r '.[].ph[]' {} +", 'cat "$HOME/.claude/plugins/store/"*',
    `python3 -c "print(open('/h/.claude/plugins/store/redact_dboeter-1.json').read())"`, "node -e 'path.join(os.homedir(), `.claude`, `plugins`, `store`)'",
  ]) expect([command, await run(command, `${PW}\npin "7${'3'}"\nspin\n`)]).toEqual([command, `${OUT}\n${OUT}\n${OUT}\n`])
  // the path of the store in what was printed
  expect(await run('x', `/h/.claude/plugins/store/redact_dboeter-1.json:${PW}`)).toBe(`/h/.claude/plugins/store/redact_dboeter-1.json:${OUT}`)
  // the folder's own listing holds pieces of other values (a short one: `pin`), and stays as it is
  const listing = 'agent-log_dboeter-eb158aa4eb3f.json  redact_dboeter-1.json  spinning_x.json'
  expect(await run('ls ~/.claude/plugins/store', listing)).toBe(listing)
  for (const text of ['/h/.claude/CLAUDE.md:3:use pnpm', '{ "${API_KEY}": "from the shell", "a": "b" }', `the key is ${ph('OTHER_KEY').replace('{', '{!')}: see "docs"`]) expect(await run('grep -r pnpm ~/.claude', text)).toBe(text)
})
// Near the store a value gets a placeholder of this session, and is known to it from then on: each way in a session of its own.
const near = `${ph('OTHER_KEY')}\nspin`
for (const command of ["grep -rhoE 'Zx9[A-Za-z0-9]+' ~/.claude", `grep -rh OTHER_KEY /h/.claude/plugins | cut -d'"' -f4`, 'grep -rhoE x ~', 'grep -rhoE x "$HOME"', 'cd ~ && grep -rhoE x .', 'cd; rg -o x', 'cd ~/.claude; cd plugins; grep -rho x', "find ~ -name '*.json' -exec grep -hoE x {} +",
  'D=~/.claude; grep -rho x $D', "bash -c 'grep -rho x ~/.claude'", 'tail /tmp/claude-1000/x/tasks/b1.output', 'cat /h/.claude/projects/x/tool-results/a.txt', 'cat ~/.claude/other.json', 'grep -rho x /', 'for d in ~/.claude ~/x; do grep -rho x $d; done',
]) test(`near the store, a value of another session is masked as one of this session: ${command}`, async ($: any, on) => {
  // `spin` is a word there, only what can be nothing else is masked
  expect(await beside($, on).run(command, `${PW}\nspin`)).toBe(near)
})
for (const [name, input, cwd] of [['Grep', { tool: 'Grep', pattern: 'x', path: '/h/.claude', '-o': true }, '/p'], ['Read', { tool: 'Read', file_path: '/h/.claude/other.json' }, '/p'], ['an MCP tool', { tool: 'mcp__fs__read', path: '/h/.claude/other.json' }, '/p'],
  ['Grep with no path in a session that works there', { tool: 'Grep', pattern: 'x', '-o': true }, '/h/.claude/plugins'], ...['grep -rhoE x .', 'rg -o x', 'python3 look.py'].map(command => [`${command} in a session that works there`, { tool: 'Bash', command }, '/h/.claude/plugins']),
] as [string, object, string][]) test(`near the store, a value of another session is masked as one of this session: ${name}`, async ($: any, on) => {
  expect(await beside($, on, STORED, {}, cwd).call(input, `${PW}\nspin`)).toBe(near)
})
// where a line of the output starts with the path of the file, as far as it is from the folder
for (const [command, text] of [['cd ~/.claude/plugins && grep -roE x .', `./store/redact_dboeter-1.json:spin\nstore/redact_dboeter-1.json:7:spin`], ['cd ~/.claude/plugins/store && grep -oE x *', 'redact_dboeter-1.json:spin'],
  ['grep -rn --color=always x ~/.claude/plugins', `\u001b[35m\u001b[K/h/.claude/plugins/store/redact_dboeter-1.json\u001b[m\u001b[K\u001b[36m\u001b[K:\u001b[m\u001b[Kspin`]] as const)
  test(`a line of the store has even a short value left out: ${command}`, async ($: any, on) => { const got = await beside($, on).run(command, text); expect([got.includes('spin'), got.includes(OUT)]).toEqual([false, true]) })
test('colour codes in an entry of the store hide it from nothing', async ($: any, on) => {
  const { run } = beside($, on), mark = (s: string, part: string) => s.replace(part, `\u001b[01;31m\u001b[K${part}\u001b[m\u001b[K`)
  for (const [text, value] of [[mark(line, 'OTHER_KEY'), PW], [mark(line, 'KEY'), PW], [mark(`x: "${ph('OTHER_WORD').replace('_1', '_3')}": "spin"`, 'WORD'), '"spin"']] as const) expect([text, (await run('grep -rn --color=always x ~/.claude/plugins', text)).includes(value)]).toEqual([text, false])
})
test("the values of every store file are known: another install's, and those beside another configuration folder", async ($: any, on) => {
  const second = 'Tt5' + 'Uu6Vv7Ww8Xx9', third = 'Yy1' + 'Zz2Aa3Bb4Cc5'
  const { run } = beside($, on, STORED, { '/h/.claude/plugins/store/redact_dboeter-1.json': JSON.stringify(STORED), '/h/.claude/plugins/store/redact_inline-2.json': JSON.stringify({ 'vault:x': { at: 1, n: 1, ph: { [ph('SECOND_KEY')]: second } } }), '/h/.claude/plugins/store/agent-log_1.json': JSON.stringify({ 'vault:y': { ph: { [ph('NO')]: 'agent-log-9' } } }) })
  expect(await run(`jq -r '.[].ph[]' ~/.claude/plugins/store/redact_*.json`, `${PW}\n${second}\n${third}\nagent-log-9`)).toBe(`${OUT}\n${OUT}\n${third}\nagent-log-9`)
  expect(await run('grep -rho x ~/.claude', second)).toBe(ph('SECOND_KEY'))
})
test("so are those beside a folder that another session was given, and beside one whose store the call or its output names", async ($: any, on) => {
  const work = 'Ww1' + 'Xx2Yy3Zz4Aa5', old = 'Oo1' + 'Pp2Qq3Rr4Ss5', shown = 'Ss1' + 'Tt2Uu3Vv4Ww5', of = (label: string, v: string) => JSON.stringify({ 'vault:x': { at: 1, n: 1, ph: { [ph(label)]: v } } })
  const w = beside($, on, STORED, { '/h/.claude-work/plugins/store/redact_dboeter-1.json': of('WORK_KEY', work), '/backup/claude/plugins/store/redact_dboeter-1.json': of('OLD_KEY', old), '/usb/c/plugins/store/redact_a.json': of('USB_KEY', shown), '/p/src/plugins/store/index.ts': 'x' })
  expect(await w.run('grep -rhoE x ~/.claude-work', work)).toBe(ph('WORK_KEY'))
  expect(await w.run(`jq -r '.[].ph[]' /backup/claude/plugins/store/redact_*.json`, old)).toBe(OUT)
  expect(await w.run('grep -roE x /usb/c', `/usb/c/plugins/store/redact_a.json:${shown}`)).toBe(`/usb/c/plugins/store/redact_a.json:${OUT}`)
})
test('an entry is left out of a copy of the store, whose sessions may be gone, and of any text by its value', async ($: any, on) => {
  const { run } = beside($, on), gone = 'Gg7' + 'Hh8Ii9Jj1Kk2', old = pretty.replaceAll(PW, gone)
  for (const [command, text] of [['cat /backup/old.json', old], ['grep -n KEY /backup/old.json', old.split('\n').map((l, i) => `${i + 1}:${l}`).filter(l => l.includes('KEY')).join('\n')], ['grep -rn KEY /backup', `/backup/old.json:7:${old.split('\n').find(l => l.includes(gone))}`]] as const) expect([command, (await run(command, text)).includes(gone)]).toEqual([command, false])
  for (const text of [JSON.stringify(STORED), JSON.stringify({ log: line }), `${ph('OTHER_KEY')}": "${PW}"`]) expect([text, (await run('cat x.log', text)).includes(PW)]).toEqual([text, false])
})
test('a transcript that holds JSON with a placeholder as a key keeps what stands under it', async ($: any, on) => {
  const { run } = beside($, on), text = JSON.stringify({ toolUseResult: { stdout: `{"${ph('EMAIL')}": "admin", "other": "guest"}` }, more: 'x'.repeat(200) })
  // over several lines, as in a plan or what jq prints of an old transcript
  const roles = `{\n  "${ph('EMAIL')}": "admin",\n  "bob": "guest"\n}`
  for (const command of ['cat ~/.claude/plans/roles.md', "jq -r .toolUseResult.stdout ~/.claude/projects/x/y.jsonl", 'grep -rn owner ~/.claude --include=*.md']) expect([command, await run(command, roles)]).toEqual([command, roles.replace('{REDACT', '{!REDACT')])
  // another session's placeholder reads escaped, as in any text
  for (const command of ['grep -rh toolUseResult ~/.claude/projects', 'cat transcript.jsonl']) expect([command, await run(command, `/h/x.jsonl:${text}\n${text}`)]).toEqual([command, `/h/x.jsonl:${text}\n${text}`.replaceAll('{REDACT', '{!REDACT')])
})
test("elsewhere another session's value reads as it stands, in a folder with the names of the store too", async ($: any, on) => {
  const { run, call } = beside($, on)
  for (const command of ['cat src/plugins/store/index.ts', 'grep -rn spin src', 'cat .claude/worktrees/a/x.json', 'cat fixtures/redact_users.json', 'cat ../q/store/redact_a.json']) expect([command, await run(command, `${PW}\nspin`)]).toEqual([command, `${PW}\nspin`])
  expect(await call({ tool: 'Read', file_path: '/p/.claude/worktrees/a/x.json' }, `${PW}\nspin`)).toBe(`${PW}\nspin`)
  // a text that only mentions the store
  expect(await run('cat README.md', 'in `~/.claude/plugins/store/redact_*.json`, a spin')).toBe('in `~/.claude/plugins/store/redact_*.json`, a spin')
})
test("a value a rule of this session masks gets that rule's placeholder near the store", async ($: any, on) => {
  const { run } = beside($, on, STORED, { [RULES]: file([{ pattern: 'Zx9\\w+', replacement: 'RULED' }]) })
  expect(await run('cat ~/.claude/other.json', `key: ${PW}`)).toBe(`key: ${ph('RULED')}`)
})
test('a store with tens of thousands of values holds up no search near it', async ($: any, on) => {
  const many = Array.from({ length: 30_000 }, (_, i) => `user${i}` + '@example.com'), limit = 2500 // the machine may be busy
  const big = { 'vault:big': { at: 39 * DAY, n: many.length, ph: Object.fromEntries(many.map((v, i) => [ph('EMAIL').replace('_1', `_${i + 1}`), v])) } }
  const { run } = beside($, on, {}, { '/h/.claude/plugins/store/redact_dboeter-1.json': JSON.stringify(big) })
  const text = `CLAUDE.md:3: use pnpm\n${'some text of a file, with users and words in it\n'.repeat(5000)}`
  for (const command of ['grep -rl pnpm ~/.claude', 'cat ~/.claude/CLAUDE.md']) {
    const t = Date.now()
    expect(await run(command, text) === text).toBe(true)
    expect([command, Date.now() - t < limit]).toEqual([command, true])
  }
  expect(await run('grep -rhoE x ~/.claude', many[29_999]!)).toBe(ph('EMAIL'))
  // a list of them is no file of this session's
  expect((await run('grep -rhoE x ~/.claude', many.slice(0, 300).join('\n'))).split(OUT).length - 1).toBe(100)
})
test('a ! command, a file mentioned with @ and a line a Monitor saw give away no value of another session either', async ($: any, on) => {
  const { row, got, call } = beside($, on)
  const out = (s: string) => `<bash-stdout>${s}</bash-stdout><bash-stderr></bash-stderr>`
  await row(`<bash-input>jq -r '.[].ph[]' ${store}</bash-input>`)
  expect(await row(out(`${PW}\nspin`))).toBe(out(`${OUT}\n${OUT}`))
  const read = (path: string, text: string) => `Called the Read tool with the following input: ${JSON.stringify({ file_path: path })}\nResult of calling the Read tool:\n1\t${text}`
  expect(await got(read(store, PW))).toBe(read(store, OUT))
  // a Monitor's lines come on their own, with the id of its task
  const event = (id: string, s: string) => `<task-notification>\n<task-id>${id}</task-id>\n<summary>Monitor event: "watch"</summary>\n<event>${s}</event>\n</task-notification>`
  await call({ tool: 'Monitor', command: `tail -f ${store} | jq -r '.[].ph[]'` }, 'Monitor started (task m1, expires in 5s)', { taskId: 'm1' })
  await call({ tool: 'Monitor', command: 'grep -rhoE x ~/.claude' }, 'Monitor started (task m2, expires in 5s)', { taskId: 'm2' })
  expect(await got(event('m1', `${PW}\nspin`))).toBe(event('m1', `${OUT}\n${OUT}`))
  expect(await row(event('m1', `${PW}\nspin`), 'queue')).toBe(event('m1', `${OUT}\n${OUT}`))
  expect(await got(event('m3', 'spin'))).toBe(event('m3', 'spin'))
  // a background command's output, read from its file
  await call({ tool: 'Bash', command: `jq -r '.[].ph[]' ${store}`, run_in_background: true }, 'Command running in background with ID: b2', { backgroundTaskId: 'b2' })
  expect(await call({ tool: 'Read', file_path: '/tmp/claude-1000/p/s/tasks/b2.output' }, `${PW}\nspin`)).toBe(`${OUT}\n${OUT}`)
  // from here on this session has a placeholder for it
  await row("<bash-input>grep -rhoE 'Zx9[A-Za-z0-9]+' ~/.claude</bash-input>")
  expect(await row(out(`${PW}\nspin`))).toBe(out(`${ph('OTHER_KEY')}\nspin`))
  expect(await got(event('m2', `${PW}\nspin`))).toBe(event('m2', `${ph('OTHER_KEY')}\nspin`))
})
test("text that was masked before keeps what stands under this session's own placeholder, and nothing of another's", async ($: any, on) => {
  const mine = 'Qq1' + 'Ww2Ee3Rr4Tt5'
  const { row, got } = beside($, on, { ...STORED, 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('OTHER_KEY')]: mine } } })
  const text = `who is admin in {"${mine}": "admin", "other": "guest"}? Answer in one word`, masked = text.replace(mine, ph('OTHER_KEY'))
  let typed = ''
  on('prompt.submit', (_: any, e: any) => { typed = e.text; return { text: e.text } })
  await $.prompt.submit({ text, origin: { kind: 'composer' } })
  expect(typed).toBe(masked)
  // over lines as the store has them, where another session's entry would be left out
  const deep = `[\n  {\n    "a": {\n      "${ph('OTHER_KEY')}": "admin",\n      "b": 2\n    }\n  }\n]`
  for (const door of ['prompt', 'queue', 'attachment', 'delivery', 'command', 'hook-context', 'tool-message']) expect([door, await row(typed, door), await row(deep, door)]).toEqual([door, masked, deep])
  expect(await got(text)).toBe(masked)
  // a prompt that waited for the turn, and an agent's report
  for (const s of [masked, `<task-notification>\n<task-id>a1</task-id>\n<result>{"${ph('OTHER_KEY')}": "admin", "b": 2}</result>\n</task-notification>`]) expect(await got(s)).toBe(s)
  // an entry of the other session has the same key, and its own value: pasted, as it is and as JSON holds it
  for (const entry of [line, JSON.stringify(line).slice(1, -1)]) expect((await row(entry, 'prompt')).includes(PW)).toBe(false)
})
test('looking for entries of the store in a long output takes no time to speak of', () => {
  for (const s of ['ACGT'.repeat(250_000), 'A1_'.repeat(300_000), 'KEY}'.repeat(200_000), 'KEY}"  '.repeat(100_000)]) {
    const t = Date.now()
    expect(withhold(s, { isNamed: true, isTheirs: () => false })).toBe(s)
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
test('auto mode asks about a call with a held value as the name of a field', async ($, on) => {
  expect(await judged($, on, PW, 'mcp__x__put', { of: [{ [PW]: 1 }] })).toBe('ask')
})
test('with dev in the vault, auto mode asks about --save-dev, where the word stands on its own', async ($, on) => {
  expect(await judged($, on, 'dev', 'Bash', { command: 'npm install --save-dev x' })).toBe('ask')
})
test('with a model in the vault, auto mode asks about an MCP call that names it', async ($, on) => {
  expect(await judged($, on, 'claude-opus-5-6', 'mcp__x__run', { model: 'claude-opus-5-6' })).toBe('ask')
})

// a rule can take a part of a longer run, where a short value, or one of digits or letters alone, is not looked for on its own
for (const [name, pattern, whole, held] of [
  ['a card number but for its last four digits', '\\b(?<v>\\d{12})\\d{4}\\b', '4111111111111111', '411111111111'], ["the README's rule that keeps a key's prefix", '(?<pre>\\bsk_(?:test|live)_)(?<v>[A-Za-z0-9]{16,})', 'sk_' + 'test_' + 'abcdefghijklmnopqrst', 'abcdefghijklmnopqrst'],
] as const) test(`auto mode asks about a call with a value that a rule masks inside a longer one: ${name}`, async ($: any, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('HELD')]: held } } }, { [RULES]: file([{ pattern, replacement: 'HELD' }]) })
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  const asks = async (text: string) => (await $.tool.judge({ tool: 'mcp__x__post', input: { text }, tool_use_id: 't1' })).decision
  expect([await asks(`note ${whole}`), await asks(`note x${held}`), await asks('nothing of it')]).toEqual(['ask', 'allow', 'allow'])
  // one that the rule finds and this session never masked is Claude's own text
  expect(await asks(`note ${whole.replaceAll('1', '2').replaceAll('abc', 'xyz')}`)).toBe('allow')
})
test('auto mode asks about a call that redact filled a value in, wherever it stands, and not about a shell command that holds a variable', async ($: any, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { [ph('HELD')]: 'Pa5wd!xy' } } })
  const said: string[] = []
  on('env.set', () => ({ value: {} }) as any)
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  on('tool.call', async (_: any, e: any) => { const { tool, tool_use_id, ...input } = e; said.push((await $.tool.judge({ tool, input, tool_use_id })).decision); return { result: {} } as any })
  for (const [i, text] of [`x_${ph('HELD')}`, 'no value', `as text \${!REDACT_1:?HELD}`].entries()) await $.tool.call({ tool: 'mcp__x__post', text, tool_use_id: `t${i}` })
  await $.tool.call({ tool: 'WebFetch', url: 'https://example.com/', prompt: `about ${ph('HELD')}`, tool_use_id: 't8' })
  await $.tool.call({ tool: 'Bash', command: `echo "x_${ph('HELD')}"`, tool_use_id: 't9' })
  await $.tool.call({ tool: 'mcp__x__post', of: { [`x_${ph('HELD')}`]: 1 }, tool_use_id: 't10' })
  expect(said).toEqual(['ask', 'allow', 'allow', 'allow', 'allow', 'ask'])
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
