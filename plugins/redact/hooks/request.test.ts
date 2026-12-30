import { expect, test } from 'claude-code/testing'
import { isSigned, outgoing } from './request'

// a name to mask, what it becomes, and `f` as redact's masking does it
const NAME = 'northwind', MASKED = '<masked>', f = (s: string) => s.replaceAll(NAME, MASKED)
const TOOL = { name: 'Bash', description: 'runs a command', input_schema: { type: 'object', properties: {} } }
const row = (role: string, ...content: object[]) => ({ role, content })
const text = (t: string) => ({ type: 'text', text: t })
// a request of the conversation: Claude's tools are with it
const talk = (more: object) => ({ model: 'm', tools: [TOOL], messages: [row('user', text('hi'))], ...more })
const reminder = `<system-reminder>\n## Auto mode rules\nBash(ssh ${NAME}:*)\n</system-reminder>`

const added: Record<string, object> = {
  'the text of --append-system-prompt and of an agent': talk({ system: [text('You are Claude Code.'), text(`ops for ${NAME}`)] }),
  'a system prompt that is one text': talk({ system: `ops for ${NAME}` }),
  'a reminder': talk({ messages: [row('user', text(reminder), text('go'))] }),
  'a reminder within a result': talk({ messages: [row('user', { type: 'tool_result', tool_use_id: 't', content: [text('ok'), text(reminder)] })] }),
  'a message of the system': talk({ messages: [{ role: 'system', content: `the folder is /w/${NAME}` }] }),
  'one in blocks': talk({ messages: [row('system', text(`the folder is /w/${NAME}`))] }),
  "an MCP tool's words": talk({ tools: [TOOL, { name: 'mcp__crm__find', description: `finds ${NAME}`, input_schema: { type: 'object', properties: {} } }] }),
  "an MCP tool's fields": talk({ tools: [TOOL, { name: 'mcp__crm__find', description: 'finds', input_schema: { type: 'object', properties: { type: { type: 'string', description: `as at ${NAME}`, enum: [NAME, 'other'] } } } }] }),
  'a --json-schema': talk({ tools: [TOOL, { name: 'StructuredOutput', description: 'd', input_schema: { type: 'object', properties: { a: { anyOf: [{ type: 'string', description: `the ${NAME}` }] } } } }] }),
  "the facts for auto mode's check": talk({ safeguards: [{ type: 'dangerous_tool_use', classifier_context: { v: 1, live_cwd: `/w/${NAME}`, git_state: { branch: `${NAME}-rollout`, visibility: { remotes: [{ remote: `github.com/${NAME}/x` }] } }, rules: { deny: [{ rule: `Bash(ssh ${NAME}:*)`, source: 'userSettings' }] }, auto_mode: { environment: [`for ${NAME}`] } } }] }),
  'a plan, as its file reads by then': talk({ messages: [row('assistant', { type: 'tool_use', id: 't', name: 'ExitPlanMode', input: { plan: `move ${NAME}` } })] }),
  'the page that WebFetch has a model read': { model: 'm', messages: [row('user', text(`Web page content:\n${NAME}`))] },
  'a request of its own with a server tool': { model: 'm', tools: [{ type: 'web_search_20250305', name: 'web_search' }], messages: [row('user', text(`search for ${NAME}`))] },
  'one that is a text, holds a result or a document': { model: 'm', messages: [{ role: 'user', content: `name this: ${NAME}` }, row('user', { type: 'tool_result', tool_use_id: 't', content: [text(NAME)] }, { type: 'document', source: { type: 'text', media_type: 'text/plain', data: NAME } })] },
}
for (const [name, body] of Object.entries(added)) test(`masked as the request leaves: ${name}`, () => {
  const sent = JSON.stringify(outgoing(body, f))
  expect(sent.includes(NAME)).toBe(false)
  // and nothing else changed
  expect(sent.replaceAll(MASKED, NAME)).toBe(JSON.stringify(body))
})

const kept: Record<string, object> = {
  // these went by a hook of their own as they came in, and stand as Claude read them
  'the rows of the conversation': talk({ messages: [row('user', text(`for ${NAME}`)), row('assistant', text(`ok ${NAME}`), { type: 'tool_use', id: 't', name: 'Bash', input: { command: `ssh ${NAME}` } }), row('user', { type: 'tool_result', tool_use_id: 't', content: NAME })] }),
  'a thought, which the API checks': talk({ messages: [row('assistant', { type: 'thinking', thinking: `about ${NAME}`, signature: NAME }, { type: 'redacted_thinking', data: NAME })] }),
  'a thought and a picture in a request of its own': { model: 'm', messages: [row('assistant', { type: 'thinking', thinking: NAME, signature: NAME }), row('user', { type: 'image', source: { type: 'base64', media_type: 'image/png', data: NAME } })] },
  'the line Claude Code bills by': talk({ system: [text(`x-anthropic-billing-header: cc_version=2; cc_entrypoint=${NAME};`)] }),
  "Claude Code's own tools": talk({ tools: [{ ...TOOL, description: NAME }] }),
  'who asks, and which model': talk({ model: NAME, metadata: { user_id: NAME } }),
  'names': talk({ tools: [TOOL, { name: `mcp__${NAME}__find`, description: 'd', input_schema: { type: 'object', properties: { [NAME]: { type: 'string' } } } }] }),
  'the words of a schema': talk({ tools: [TOOL, { name: 'mcp__a__b', description: 'd', input_schema: { type: NAME, required: [NAME], properties: { a: { $ref: NAME, format: NAME, pattern: NAME } } } }] }),
  "the words among the check's facts": talk({ safeguards: [{ type: NAME, classifier_context: { v: 1, permission_mode: NAME, platform: NAME, rules: { deny: [{ rule: 'Bash(x)', source: NAME }] } } }] }),
}
for (const [name, body] of Object.entries(kept)) test(`left as it is: ${name}`, () => {
  // the same object: a request with nothing to mask leaves as it was written
  expect(outgoing(body, f) === body).toBe(true)
})

test('a body of another shape goes through', () => {
  for (const body of [{ messages: [] }, { messages: [null, { role: 'user' }, { role: 'user', content: [null, 'x', {}] }], tools: [null, {}], system: null, safeguards: [null, {}] }]) expect(outgoing(body, f) === body).toBe(true)
})

test('a request to Bedrock is signed over its body, but not with an API key', () => {
  expect([isSigned({ authorization: '[redacted]', 'x-amz-date': '[redacted]', 'x-amz-content-sha256': '[redacted]' }), isSigned({ 'X-Amz-Date': 'x' }), isSigned({ authorization: '[redacted]' }), isSigned({ 'x-api-key': '[redacted]' }), isSigned(undefined)]).toEqual([true, true, false, false, false])
})
