import { expect, test } from 'claude-code/testing'
import { bodyOf, isSigned, leaving, outgoing } from './request'
import { fresh, mask } from './redact'
import { token } from './placeholder'

// a name that redact knows, and one that only a rule finds; `f` masks both, `known` the first
const NAME = 'northwind', RULED = 'ACME-1234', known = (s: string) => s.replaceAll(NAME, '<known>'), f = (s: string) => known(s).replaceAll(RULED, '<ruled>')
const out = (b: any) => outgoing(b, f, known)
const back = (s: string) => s.replaceAll('<known>', NAME).replaceAll('<ruled>', RULED)
const BOTH = `${NAME} ${RULED}`
const TOOL = { name: 'Bash', description: 'runs a command', input_schema: { type: 'object', properties: {} } }
const row = (role: string, ...content: object[]) => ({ role, content })
const text = (t: string) => ({ type: 'text', text: t })
const talk = (more: object) => ({ model: 'm', tools: [TOOL], messages: [row('user', text('hi'))], ...more })

const masked: Record<string, object> = {
  'the text of --append-system-prompt and of an agent': talk({ system: [text('You are Claude Code.'), text(`ops for ${BOTH}`)] }),
  'a system prompt that is one text': talk({ system: `ops for ${BOTH}` }),
  'what stands behind the line Claude Code bills by': talk({ system: [text(`x-anthropic-billing-header: cc_version=2;\nops for ${BOTH}`)] }),
  'the same as one text': talk({ system: `x-anthropic-billing-header: cc_version=2;\nops for ${BOTH}` }),
  'a text that starts as another header of Anthropic': talk({ system: [text(`x-anthropic-beta: a\nops for ${BOTH}`), text(`x-anthropic-${BOTH}`)] }),
  'a message, in blocks or as one text': talk({ messages: [row('user', text(`for ${BOTH}`), text('go')), { role: 'user', content: `for ${BOTH}` }] }),
  "a tool's result, with a reminder in it": talk({ messages: [row('user', { type: 'tool_result', tool_use_id: 't', content: BOTH }, { type: 'tool_result', tool_use_id: 'u', content: [text('ok'), text(`<system-reminder>\n## Auto mode rules\nBash(ssh ${BOTH}:*)\n</system-reminder>`)] })] }),
  'a document': talk({ messages: [row('user', { type: 'document', title: `${NAME}.txt`, source: { type: 'text', media_type: 'text/plain', data: BOTH } }, { type: 'document', source: { type: 'content', content: [text(BOTH)] } })] }),
  'a kind of block it does not know': talk({ messages: [row('user', { type: 'later', words: [BOTH] })] }),
  'a message of the system': talk({ messages: [{ role: 'system', content: `the folder is /w/${BOTH}` }, row('system', text(`the folder is /w/${BOTH}`))] }),
  "an MCP tool's words and fields": talk({ tools: [TOOL, { name: 'mcp__crm__find', description: `finds ${BOTH}`, input_schema: { type: 'object', properties: { type: { type: 'string', description: `as at ${BOTH}`, enum: [NAME, 'other'] } } } }] }),
  'a --json-schema': talk({ tools: [TOOL, { name: 'StructuredOutput', description: 'd', input_schema: { type: 'object', properties: { a: { anyOf: [{ type: 'string', description: `the ${BOTH}` }] } } } }], output_config: { effort: 'high', format: { type: 'json_schema', schema: { type: 'object', description: BOTH } } } }),
  // what stands under the name of a field is a schema again, whatever the name is, and a value in it is no word of the schema's
  'what a schema says of fields that have the name of one of its words': talk({ tools: [TOOL, { name: 'mcp__a__b', description: 'd', input_schema: { type: 'object', properties: { type: { description: BOTH }, dependencies: { enum: [BOTH] }, properties: { description: BOTH }, required: { default: { type: BOTH, format: [BOTH] } } }, dependentSchemas: { a: { description: BOTH } }, dependencies: { a: { description: BOTH } }, $defs: { format: { description: BOTH } }, examples: [{ type: BOTH }], const: { required: [BOTH] } } }] }),
  "what a tool of Claude Code's own says of the settings": talk({ tools: [{ ...TOOL, description: `It reaches the hosts ${BOTH}` }] }),
  "the facts for auto mode's check": talk({ safeguards: [{ type: 'dangerous_tool_use', classifier_context: { v: 1, live_cwd: `/w/${NAME}`, git_state: { branch: `${NAME}-rollout`, visibility: { remotes: [{ remote: `github.com/${NAME}/x` }] } }, rules: { deny: [{ rule: `Bash(ssh ${BOTH}:*)`, source: 'userSettings' }] }, auto_mode: { environment: [`for ${BOTH}`] } } }] }),
  'a plan, as its file reads by then': talk({ messages: [row('assistant', { type: 'tool_use', id: 't', name: 'ExitPlanMode', input: { plan: `move ${BOTH}` } })] }),
  "a request of Claude Code's own": { model: 'm', tools: [{ type: 'web_search_20250305', name: 'web_search' }], messages: [row('user', text(`Web page content:\n${BOTH}`))] },
  'the name of a field in a call that Claude made': talk({ messages: [row('assistant', { type: 'tool_use', id: 't', name: 'mcp__crm__put', input: { [NAME]: 1, of: [{ [NAME]: NAME }] } })] }),
  'a part it does not know, by what redact knows': talk({ later: { type: 'x', words: [NAME, { text: NAME }] }, note: NAME }),
  "the calls that auto mode's check is told of": talk({ safeguards: [{ type: 'dangerous_tool_use', classifier_context: { v: 1, live_cwd: `/w/${BOTH}` }, classifier_tool_calls: [{ id: 't', name: 'Bash', input: { command: `ssh ${NAME}` } }] }] }),
  // it takes fields of any name, those that are a word to the API too
  "each field of an MCP tool's call that the check is told of, and its name": talk({ safeguards: [{ type: 'dangerous_tool_use', classifier_tool_calls: [{ id: 't', name: 'mcp__crm__put', input: { [NAME]: 1, name: NAME, type: [NAME], of: { type: 'image', id: NAME } } }] }] }),
  'a request with no messages': { model: 'm', safeguards: [{ type: 'x' }], calls: [{ id: 't', input: { command: `ssh ${NAME}` } }] },
  'what Claude wrote, by what redact knows': talk({ messages: [row('assistant', text(`ok ${NAME}`), { type: 'tool_use', id: 't', name: 'mcp__crm__find', input: { name: NAME, type: NAME, of: [NAME] } }), { role: 'assistant', content: `ok ${NAME}` }] }),
}
for (const [name, body] of Object.entries(masked)) test(`masked as the request leaves: ${name}`, () => {
  const sent = JSON.stringify(out(body))
  expect([sent.includes(NAME), sent.includes(RULED)]).toEqual([false, false])
  // and nothing else changed
  expect(back(sent)).toBe(JSON.stringify(body))
})

const kept: Record<string, object> = {
  'a thought, which the API checks': talk({ messages: [row('assistant', { type: 'thinking', thinking: `about ${NAME}`, signature: NAME }, { type: 'redacted_thinking', data: NAME })] }),
  "a picture and a file's bytes": talk({ messages: [row('user', { type: 'image', source: { type: 'base64', media_type: 'image/png', data: NAME } }, { type: 'tool_result', tool_use_id: 't', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: NAME } }] })] }),
  'the line Claude Code bills by': talk({ system: [text(`x-anthropic-billing-header: cc_version=2; cc_entrypoint=${NAME};`)] }),
  'who asks, which model and how': talk({ model: NAME, fallbacks: [{ model: NAME }], metadata: { user_id: NAME }, tool_choice: { type: 'tool', name: NAME }, thinking: { type: NAME, display: NAME }, context_management: { edits: [{ type: NAME, keep: NAME }] }, output_config: { effort: NAME }, betas: [NAME], anthropic_version: NAME, service_tier: NAME, container: { id: NAME, skills: [NAME] }, mcp_servers: [{ url: NAME }] }),
  // it could be an id
  'what a rule finds in a part it does not know': talk({ later: { words: [RULED] }, note: RULED }),
  'names and ids': talk({ tools: [TOOL, { name: `mcp__${NAME}__find`, description: 'd', input_schema: { type: 'object', properties: { [NAME]: { type: 'string' } } } }], messages: [row('assistant', { type: 'tool_use', id: NAME, name: `mcp__${NAME}__find`, input: {} }), row('user', { type: 'tool_result', tool_use_id: NAME, content: [{ type: 'tool_reference', tool_name: `mcp__${NAME}__find` }] })] }),
  'the words of the API and of a schema': talk({ tools: [TOOL, { name: 'mcp__a__b', description: 'd', input_schema: { type: NAME, required: [NAME], properties: { a: { $ref: NAME, format: NAME, pattern: NAME } } } }], system: [{ ...text('a'), cache_control: { type: NAME, ttl: NAME, scope: NAME } }] }),
  'the words of the schema of a field that is called default or enum': talk({ tools: [TOOL, { name: 'mcp__a__b', description: 'd', input_schema: { properties: { default: { type: NAME, required: [NAME] }, enum: { format: NAME, $ref: NAME } } } }] }),
  'the names of fields that a schema has another field ask for': talk({ tools: [TOOL, { name: 'mcp__a__b', description: 'd', input_schema: { type: 'object', dependentRequired: { [NAME]: [NAME] }, dependencies: { a: [NAME], [NAME]: { type: 'object', required: [NAME] } }, dependentSchemas: { [NAME]: { required: [NAME] } }, patternProperties: { [NAME]: { type: 'string' } }, $defs: { [NAME]: { $ref: NAME } } } }], output_config: { format: { type: 'json_schema', schema: { dependentRequired: { a: [NAME] } } } } }),
  "the words among the check's facts": talk({ safeguards: [{ type: NAME, classifier_context: { v: 1, permission_mode: NAME, platform: NAME, rules: { deny: [{ rule: 'Bash(x)', source: NAME }] } } }] }),
  // it would go in the vault as a value otherwise
  'what a rule finds in what Claude wrote': talk({ messages: [row('assistant', text(`a made-up ${RULED}`), { type: 'tool_use', id: 't', name: 'Write', input: { content: RULED } })] }),
}
for (const [name, body] of Object.entries(kept)) test(`left as it is: ${name}`, () => {
  // the same object: a request with nothing to mask leaves as it was written
  expect(out(body) === body).toBe(true)
})

test('a body of another shape goes through', () => {
  for (const body of [{ messages: [] }, { messages: [null, { role: 'user' }, { role: 'user', content: [null, 'x', {}] }], tools: [null, {}], system: null, safeguards: [null, {}], output_config: { effort: 'high' } }]) expect(out(body) === body).toBe(true)
})

test('a request to a model is told by its messages or its address, and any other is left alone', () => {
  const body = { messages: [] }, api = 'https://api.anthropic.com/v1/messages', other = 'https://api.anthropic.com/api/event_logging/batch'
  expect([bodyOf(`${api}?beta=true`, JSON.stringify(body)), bodyOf(other, JSON.stringify(body)), bodyOf(`${api}/count_tokens?beta=true`, '{"tools":[]}'), bodyOf(`${api}/batches`, '{"requests":[]}')]).toEqual([body, body, { tools: [] }, { requests: [] }])
  for (const [url, written] of [[other, '{"events":[]}'], [api, '{"model":"m"}'], [api, 'no JSON'], [api, undefined], [api, new Uint8Array([123, 125])], [`${api}/count_tokens`, 'null'], [`${api}/count_tokens`, '"x"']] as [string, unknown][]) expect([url, bodyOf(url, written)]).toEqual([url, undefined])
})
const API = 'https://api.anthropic.com/v1/messages', AWS = { 'x-amz-date': '[redacted]' }
test('a request leaves as it was written where nothing in it is masked, signed or not', () => {
  for (const headers of [undefined, {}, AWS]) for (const url of [API, `${API}/count_tokens`]) expect(leaving(url, headers, talk({}), () => [f, known], () => 0)).toBeUndefined()
})
test('a request with a value in it leaves with its placeholder', () => {
  const sent = leaving(API, { 'x-api-key': '[redacted]' }, talk({ note: NAME, system: BOTH }), () => [f, known], () => 0)
  expect(sent).toEqual({ body: JSON.stringify(talk({ note: '<known>', system: '<known> <ruled>' })) })
})
test('a value that is only found further on is masked in the text before it as well', () => {
  // a rule finds it as `key: …`, and from then on it is known
  const held = new Set<string>(), knows = (s: string) => [...held].reduce((t, v) => t.replaceAll(v, '<it>'), s), finds = (s: string) => { const v = /key: (\w+)/.exec(s)?.[1]; if (v) held.add(v); return knows(s) }
  let looks = 0
  const sent = leaving(API, undefined, talk({ system: 'about k3y9x2q7', messages: [row('user', text('key: k3y9x2q7'))] }), () => { looks++; return [finds, knows] }, () => held.size)
  expect(sent).toEqual({ body: JSON.stringify(talk({ system: 'about <it>', messages: [row('user', text('key: <it>'))] })) })
  expect(looks).toBe(2)
})
test('a signed request with a value in it can not be changed: it is told of, and one that only counts tokens is not sent', () => {
  const body = talk({ system: BOTH }), of = (url: string) => leaving(url, AWS, body, () => [f, known], () => 0)
  expect([of(API), of(`${API}/count_tokens?beta=true`), of(`${API}/count_tokens`)]).toEqual([{}, { deny: expect.stringContaining('counted') }, { deny: expect.stringContaining('counted') }])
})

test('a placeholder that the vault does not hold stays as Claude read it, so that a call with it is refused', () => {
  const h = fresh('s1'), gone = `use ${token(7, 'API_KEY')}`
  expect([mask(gone, h, [], true), mask(gone, h, [])]).toEqual([gone, 'use ${!REDACT_7:?API_KEY}'])
})

test('a request to AWS is signed over its body, but not with an API key', () => {
  expect([isSigned({ authorization: '[redacted]', 'x-amz-date': '[redacted]', 'x-amz-content-sha256': '[redacted]' }), isSigned({ 'X-Amz-Date': 'x' }), isSigned({ authorization: '[redacted]' }), isSigned({ 'x-api-key': '[redacted]' }), isSigned(undefined)]).toEqual([true, true, false, false, false])
})
