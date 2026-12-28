import { test, expect } from 'claude-code/testing'
import type { TestBody, TestOptions } from 'claude-code/testing'
import { EXAMPLES, envValues, fresh, isEnvSecret, mask } from './redact'
import { DAY, world } from './pane-helpers'
import { ENV, PW, SHAPES } from '../tests/data'

// What redact does not do yet. A gap states what should hold, and passes while it does not. Once it holds the test fails, so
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

// a vault that holds every value of the env file
const held = () => {
  const h = fresh()
  for (const { key, value } of envValues(ENV)) mask(value, h, [pat('^[\\s\\S]*$', key)])
  return h
}
for (const { name, raw, text, gap: ticket } of SHAPES) {
  const body = () => { expect(mask(text, held(), [])).not.toContain(raw) }
  if (ticket) gap(ticket, `a held value is masked ${name}`, body)
  else test(`a held value is masked ${name}`, body)
}

const KEY = 'sk-ant-' + 'api03-' + 'abcdefghijklmnopqrstuv'
const KEYS = [pat(EXAMPLES[0]!.pattern, 'API_KEY')]
for (const [name, text] of Object.entries({
  'after a colour code': `\u001b[32m${KEY}`, 'after \\n in JSON': JSON.stringify(`line\n${KEY}`), 'after %3D': `key%3D${KEY}`, 'after _': `x_${KEY}`, 'as -pVALUE': `-p${KEY}`,
})) gap('T-433', `the example key rule masks a key ${name}`, () => { expect(mask(text, fresh(), KEYS)).not.toContain(KEY) })
test('the example key rule leaves a word that holds sk- alone', () => {
  expect(mask('disk-encryption-settings-backup', fresh(), KEYS)).toBe('disk-encryption-settings-backup')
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
gap('T-434', 'the six settings the ticket names stay readable', () => { expect(hidden(ORDINARY.slice(0, 6))).toEqual([]) })
gap('T-434', 'every ordinary setting stays readable', () => { expect(hidden(ORDINARY)).toEqual([]) })
const WEAK = ['ADMIN_PASSWORD=correct' + 'horsebattery', 'JWT_SECRET=super' + 'secret']
gap('T-434', 'a weak password is masked where the key says it is one', () => { expect(hidden(WEAK)).toEqual(WEAK) })
for (const [name, line] of Object.entries({
  'followed by ;': `A_KEY='${PW}';`, 'followed by # with no space': `A_KEY="${PW}"#note`, 'that holds an escaped quote': `A_KEY="${PW}\\"x"`,
})) gap('T-434', `a quoted env value ${name} is read`, () => { expect(envValues(line)).toHaveLength(1) })

gap('T-436', 'the guard refuses every way of reading the store', async ($: any, on) => {
  world(on)
  on('tool.call', async () => ({ result: {} }) as any)
  const store = '/h/.claude/plugins/store/redact_dboeter-1.json'
  const reads = [
    { tool: 'Read', file_path: store }, { tool: 'Grep', pattern: 'KEY', path: '/h/.claude/plugins/store' }, { tool: 'Grep', pattern: 'KEY', path: '/h/.claude' },
    { tool: 'Bash', command: `cat ${store}` }, { tool: 'Bash', command: 'grep -rni api_key ~/.claude/plugins' }, { tool: 'Bash', command: 'grep -rni api_key ~/.claude' },
  ]
  const passed: unknown[] = []
  for (const r of reads) if (typeof (await $.tool.call(r)).deny !== 'string') passed.push(r)
  expect(passed).toEqual([])
}, { options: { guard: true } })

// the README's "Email, domain kept", as in redact.test.ts
gap('T-442', "the README's email rule leaves the word git readable", () => {
  const h = fresh(), rule = [pat('(?<v>[\\w.%+-]+)@[\\w-]+(?:\\.[\\w-]+)*\\.[A-Za-z]{2,}', 'EMAIL')]
  mask('origin  git' + '@github.com:o/r.git (fetch)', h, rule)
  expect(mask('run git status, then git push', h, rule)).toBe('run git status, then git push')
})

gap('T-443', 'with dev in the vault, auto mode does not ask about developer.mozilla.org', async ($, on) => {
  world(on, { 'vault:s1': { at: 39 * DAY, n: 1, ph: { ['${REDACT_' + '1:?EMAIL}']: 'dev' } } })
  on('tool.judge', () => ({ decision: 'allow' }) as any)
  const r: any = await $.tool.judge({ tool: 'WebFetch', input: { url: 'https://developer.mozilla.org/' }, tool_use_id: 't1' } as any)
  expect(r.decision).toBe('allow')
})

// the engine gives up on such a rule in a longer line, and reports that as no match
const REPEATS = [pat('(?:\\w+\\s?)+=\\s*(?<v>\\S+)')]
test('a rule that repeats a repeat masks in a short line', () => { expect(mask(`password = ${PW}`, fresh(), REPEATS)).not.toContain(PW) })
gap('T-446', 'a rule that repeats a repeat masks behind a long sentence', () => {
  expect(mask(`the quick brown fox jumps over the lazy dog again and again. password = ${PW}`, fresh(), REPEATS)).not.toContain(PW)
})
