// An MCP server for live.mjs. argv: a value for its instructions, one for its tool's description, one for the tool's schema.
import readline from 'node:readline'

const [instructions, description, schema] = process.argv.slice(2)
const answer = {
  initialize: p => ({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'lab', version: '1' }, instructions: `lab server, key ${instructions}` }),
  'tools/list': () => ({ tools: [{ name: 'echo', description: `echo, sample ${description}`, inputSchema: { type: 'object', properties: { text: { type: 'string', description: `text such as ${schema}` } } } }] }),
  'tools/call': p => ({ content: [{ type: 'text', text: `got ${p.arguments.text}` }], structuredContent: { echoed: p.arguments.text } }),
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: answer[m.method]?.(m.params) ?? {} }) + '\n')
})
