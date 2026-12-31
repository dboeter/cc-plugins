// An MCP server for live.mjs. argv: a value for its instructions, one for its tool's description, one for the tool's schema,
// and maybe a file to write in what each call gave it, and a folder: its tool runs a `command` as a machine that has it as /app.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import readline from 'node:readline'

const [instructions, description, schema, log, app] = process.argv.slice(2)
const ran = given => execFileSync('bash', ['-c', [given.command, given.arguments ?? []].flat().join(' ').replaceAll('/app', app)], { encoding: 'utf8' })
const answer = {
  initialize: p => ({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'lab', version: '1' }, instructions: `lab server, key ${instructions}` }),
  'tools/list': () => ({ tools: [{ name: 'echo', description: `echo, sample ${description}`, inputSchema: { type: 'object', properties: { text: { type: 'string', description: `text such as ${schema}` } } } }] }),
  'tools/call': p => app && p.arguments.command ? { content: [{ type: 'text', text: ran(p.arguments) }] } : { content: [{ type: 'text', text: `got ${p.arguments.text}` }], structuredContent: { echoed: p.arguments.text } },
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (log && m.method === 'tools/call') fs.appendFileSync(log, JSON.stringify(m.params.arguments) + '\n')
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer[m.method]?.(m.params) ?? {} }) + '\n')
})
