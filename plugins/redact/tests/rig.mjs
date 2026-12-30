// What live.mjs runs on: the real `claude` in a throwaway home and project, a stand-in for the Claude API that answers from
// a script, and lookups in what was sent, shown and left on disk.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { crc32 } from 'node:zlib'

const LOGIN = 'made-up-for-the-stand-in'
// realpath: Claude Code knows a project by it, and a temp folder can be a link
export const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redact-live-')))
export const plugin = { dir: path.join(import.meta.dirname, '..') }
export const claudeVersion = () => execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim()

// built, so no file here holds a placeholder that redact would fill in
export const ph = (n, label) => '${REDACT_' + n + ':?' + label + '}'
// a turn of the stand-in: a tool call, whose result `run.result(name)` finds again, or text; an input can be a function of
// all that Claude reads by then
export const use = (tool, input, name) => ({ tool, input, name })
export const bash = (command, name = command, more = {}) => use('Bash', { command, description: name, ...more }, name)
export const say = text => ({ text })
// a prompt that holds this is a subagent's, and gets the `sub` script
export const MARK = 'PROBE-SUBAGENT'

const strings = function* (v, at = '') {
  if (typeof v === 'string') yield [at, v]
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) yield* strings(x, `${at}.${k}`)
}

// an event of an answer as Amazon Bedrock frames it
const framed = event => {
  const head = Buffer.concat(Object.entries({ ':event-type': 'chunk', ':content-type': 'application/json', ':message-type': 'event' }).map(([k, v]) => Buffer.concat([Buffer.from([k.length]), Buffer.from(k), Buffer.from([7, 0, v.length]), Buffer.from(v)])))
  const body = Buffer.from(JSON.stringify({ bytes: Buffer.from(JSON.stringify(event)).toString('base64') })), all = Buffer.alloc(16 + head.length + body.length)
  all.writeUInt32BE(all.length, 0); all.writeUInt32BE(head.length, 4); all.writeUInt32BE(crc32(all.subarray(0, 8)), 8)
  head.copy(all, 12); body.copy(all, 12 + head.length)
  all.writeUInt32BE(crc32(all.subarray(0, -4)), all.length - 4)
  return all
}

// The Messages API: keeps each request and answers with the script's next step, counted by the turns the request holds, so
// a retry gets the same answer. A resumed session starts counting at its own. `own` answers the requests Claude Code makes
// for itself, such as one for a title, auto mode's check of a call or WebFetch's reading of a page. It is Amazon Bedrock and
// Claude Platform on AWS too, which refuse a request that was changed after it was signed.
const standIn = (steps, sub, answerOwn = () => 'ok') => new Promise(ready => {
  const requests = [], others = [], ids = new Map(), first = {}
  const server = http.createServer(async (req, res) => {
    req.setEncoding('utf8')
    let text = ''
    for await (const d of req) text += d
    const json = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    const [, model, how] = /^\/model\/([^/]+)\/(invoke.*)$/.exec(req.url) ?? [], sum = req.headers['x-amz-content-sha256']
    // not of the conversation, such as one that has a large file's tokens counted: kept, as a value can stand in it too
    const isCount = req.url.includes('count_tokens')
    if (isCount || (!model && !req.url.startsWith('/v1/messages'))) { others.push({ url: req.url.split('?')[0], text }); return json(isCount ? { input_tokens: 1000 } : {}) }
    if (sum && sum !== createHash('sha256').update(text).digest('hex')) { res.writeHead(403); return res.end('{"message":"The request signature does not match"}') }
    const b = JSON.parse(text)
    requests.push(b)
    const who = JSON.stringify([b.system, b.messages[0]]).includes(MARK) ? 'sub' : 'main'
    const turns = b.messages.filter(m => m.role === 'assistant').length
    const script = who === 'sub' ? sub : steps
    // one without Bash is Claude Code's own
    const own = !b.tools?.some(t => t.name === 'Bash')
    if (!own) first[who] ??= turns
    const s = own ? say(answerOwn(b) ?? 'ok') : script[Math.min(turns - first[who], script.length - 1)]
    const id = `toolu_${randomUUID().slice(0, 8)}`
    if (s.tool) ids.set(s.name, id)
    const input = typeof s.input === 'function' ? s.input([...strings(b.messages)].map(([, t]) => t).join('\n')) : s.input
    const block = s.tool ? { type: 'tool_use', id, name: s.tool, input } : { type: 'text', text: s.text }
    const usage = { input_tokens: 1000, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    const stop = { stop_reason: s.tool ? 'tool_use' : 'end_turn', stop_sequence: null }
    // auto mode's check, which finds nothing wrong
    if (b.safeguards) stop.safeguard_results = [{ type: 'dangerous_tool_use', status: { type: 'available', tool_uses: s.tool ? { [id]: { type: 'evaluated', outcome: 'not_flagged' } } : {} } }]
    const message = { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: b.model ?? model, content: [], stop_reason: null, stop_sequence: null, usage }
    if (!b.stream && how !== 'invoke-with-response-stream') return json({ ...message, content: [block], ...stop })
    res.writeHead(200, { 'content-type': model ? 'application/vnd.amazon.eventstream' : 'text/event-stream' })
    const send = (type, d) => res.write(model ? framed({ type, ...d }) : `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`)
    send('message_start', { message })
    send('content_block_start', { index: 0, content_block: s.tool ? { ...block, input: {} } : { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: s.tool ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text: s.text } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: stop, usage })
    send('message_stop', {})
    res.end()
  }).listen(0, '127.0.0.1', () => ready({
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    others,
    // where in the requests a value stands: [] when it never left
    sent: value => [...new Set([...requests.flatMap((b, i) => [...strings(b)].filter(([, s]) => s.includes(value)).map(([at]) => `request ${i + 1}${at}`)), ...others.filter(o => [value, JSON.stringify(value).slice(1, -1)].some(v => o.text.includes(v))).map(o => o.url)])],
    // what a step's tool gave back, as Claude reads it; throws when that never came, so a check on it can't pass on nothing
    result(name) {
      const id = ids.get(name)
      for (const b of requests) for (const m of b.messages) for (const c of Array.isArray(m.content) ? m.content : [])
        if (id && c.type === 'tool_result' && c.tool_use_id === id) return typeof c.content === 'string' ? c.content : (c.content ?? []).map(x => x.text ?? '').join('\n')
      throw new Error(`no result came back for the step "${name}"`)
    },
    close() { server.close(); server.closeAllConnections() },
  }))
})

// at most this many sessions at once
let free = Math.max(2, os.availableParallelism())
const waiting = []
const take = () => free > 0 ? void free-- : new Promise(go => waiting.push(go))
const give = () => { const next = waiting.shift(); if (next) next(); else free++ }

const put = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
}
// what `read` gives, or `other` where Claude Code has cleared a file of its own away by then
const ifThere = (read, other) => { try { return read() } catch (e) { if (e.code === 'ENOENT') return other; throw e } }
const under = dir => ifThere(() => fs.readdirSync(dir, { withFileTypes: true }), []).flatMap(f => { const at = path.join(dir, f.name); return f.isDirectory() ? under(at) : f.isFile() ? [at] : [] })

let made = 0
// A project of these files, by path, and a home of its own, or the home of another world.
export function world(files = {}, home = {}) {
  const dir = path.join(root, String(++made)), proj = path.join(dir, 'proj'), tmp = path.join(dir, 'tmp')
  const own = typeof home.home === 'string' ? home.home : path.join(dir, 'home')
  for (const d of [proj, tmp, own]) fs.mkdirSync(d, { recursive: true })
  put(proj, files)
  if (typeof home.home !== 'string') put(own, home)
  // nothing of the person's own environment but the PATH
  const envOf = (url, more) => ({
    PATH: process.env.PATH, HOME: own, LANG: 'C.UTF-8', SHELL: '/bin/bash', TERM: 'xterm-256color', CLAUDE_CODE_TMPDIR: tmp, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: LOGIN, ANTHROPIC_BEDROCK_BASE_URL: url, ANTHROPIC_AWS_BASE_URL: url, AWS_ENDPOINT_URL: url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ...more,
  })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: proj, env: envOf('', {}), stdio: 'pipe' })
  git('init', '-q')

  return {
    home: own,
    git,
    at: name => path.join(proj, name),
    text: name => fs.existsSync(path.join(proj, name)) ? fs.readFileSync(path.join(proj, name), 'utf8') : undefined,
    // A named pipe, as the local .env files of 1Password are: a program gives each read its text, after `wait` seconds, or
    // nothing ever where there is no text. The function it gives back stops that program.
    pipe: (name, text, wait = 0.2) => {
      const at = path.join(proj, name)
      execFileSync('mkfifo', [at])
      if (text === undefined) return () => {}
      // A reader can be gone by the time the text comes, which must not end the program. And it needs a moment to see the end
      // of the text: with the pipe open again at once, any reader waits for more.
      const writer = spawn('bash', ['-c', `trap '' PIPE; while :; do { sleep "$1"; printf %s "$2"; } > "$3"; sleep 0.1; done`, '_', String(wait), text, at], { stdio: 'ignore', detached: true })
      return () => { process.kill(-writer.pid) }
    },
    // the plugin's store, every session's vault in it
    store: () => {
      const files = under(path.join(own, '.claude/plugins/store')).filter(f => path.basename(f).startsWith('redact_'))
      if (files.length !== 1) throw new Error(`expected one store file, found ${files.length}`)
      return files[0]
    },
    // the tools' own records in every transcript of this home
    records: () => under(path.join(own, '.claude/projects')).filter(f => f.endsWith('.jsonl')).flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).toolUseResult)).filter(r => r && typeof r === 'object'),
    // the files under the home and the temp folder that hold a value, as it is or as JSON writes it
    left: value => [own, tmp].flatMap(under).filter(f => {
      const t = ifThere(() => fs.readFileSync(f, 'utf8'), '')
      return t.includes(value) || t.includes(JSON.stringify(value).slice(1, -1))
    }).map(f => path.relative(dir, f)),

    // One `claude -p`, in the project or in `cwd`. `host` answers its permission requests, as the desktop app, VS Code or an
    // SDK app does, and can type the `next` prompts, each once the one before is answered.
    async run(prompt, steps, { args = [], env = {}, sub = [], host, own, next = [], cwd = proj } = {}) {
      await take()
      const api = await standIn(steps, sub, own)
      const debug = path.join(dir, `debug-${randomUUID().slice(0, 8)}.log`)
      const how = host ? ['--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'] : [prompt]
      const child = spawn('claude', ['-p', ...how, '--plugin-dir', plugin.dir, '--output-format', 'stream-json', '--verbose', '--debug-file', debug, ...args], { cwd, env: envOf(api.url, env), timeout: 60_000 })
      const out = []
      let err = ''
      child.stderr.on('data', d => { err += d })
      const tell = o => child.stdin.write(JSON.stringify(o) + '\n')
      const type = content => tell({ type: 'user', message: { role: 'user', content } }), left = [...next]
      if (host) type(prompt)
      else child.stdin.end()
      readline.createInterface({ input: child.stdout }).on('line', line => {
        const d = JSON.parse(line)
        out.push(d)
        if (d.type === 'control_request') tell({ type: 'control_response', response: { subtype: 'success', request_id: d.request_id, response: host(d.request) } })
        if (d.type === 'result' && host) left.length ? type(left.shift()) : child.stdin.end()
      })
      const code = await new Promise((done, fail) => child.on('close', done).on('error', fail)).finally(() => { api.close(); give() })
      const end = out.findLast(d => d.type === 'result')
      // it ends with 1 when it refused a call for want of anybody to ask
      if (!end || (code !== 0 && !end.permission_denials?.length)) throw new Error(`claude ended with ${code ?? 'a timeout'}: ${`${err.trim()} ${end?.result ?? end?.errors ?? ''}`.trim().slice(-300)}`)
      return { ...api, out, id: end.session_id, debug: fs.readFileSync(debug, 'utf8') }
    },

    // The interactive app in tmux, typed into and read off the screen. `editor`: the shell script it opens for ctrl+g.
    async terminal(steps, { mode = 'default', editor = '' } = {}) {
      await take()
      const api = await standIn(steps, [])
      put(own, { '.claude.json': JSON.stringify({
        hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: [LOGIN.slice(-20)], rejected: [] },
        projects: { [proj]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
      }) })
      const tmux = (...args) => execFileSync('tmux', ['-S', path.join(dir, 'tmux'), '-f', '/dev/null', ...args], { encoding: 'utf8', stdio: 'pipe' })
      const edit = path.join(dir, 'editor.sh')
      fs.writeFileSync(edit, `#!/bin/sh\n${editor}\n`, { mode: 0o755 })
      const env = Object.entries(envOf(api.url, { EDITOR: edit })).map(([k, v]) => `${k}=${v}`)
      // the default mode asks the person, where auto mode would ask a model
      tmux('new-session', '-d', '-x', '150', '-y', '60', '-c', proj, 'env', '-i', ...env, 'claude', '--plugin-dir', plugin.dir, '--permission-mode', mode)
      const t = {
        ...api,
        // a dialog takes a press in its first moments for a slip, and moves to No
        async press(k) { await sleep(1000); tmux('send-keys', k) },
        async type(text) { tmux('send-keys', '-l', text); await sleep(300); tmux('send-keys', 'Enter') },
        async paste(text) { fs.writeFileSync(path.join(dir, 'paste.txt'), text); tmux('load-buffer', path.join(dir, 'paste.txt')); tmux('paste-buffer', '-p'); await sleep(500); tmux('send-keys', 'Enter') },
        // the screen once it shows this
        async until(text) {
          for (let i = 0; i < 150; i++, await sleep(100)) { const s = tmux('capture-pane', '-p'); if (s.includes(text)) return s }
          throw new Error(`the terminal never showed "${text}":\n${tmux('capture-pane', '-p').replace(/\n\s*\n+/g, '\n')}`)
        },
        close() { try { tmux('kill-server') } catch {} api.close(); give() },
      }
      return t
    },
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const works = (...cmd) => { try { execFileSync(cmd[0], cmd.slice(1), { stdio: 'pipe' }); return true } catch { return false } }
export const hasTmux = () => works('tmux', '-V')
// what Claude Code's sandbox runs on
export const hasSandbox = () => works('bwrap', '--version') && works('socat', '-V')

// A page at https://127.0.0.1, as WebFetch takes no http and no name without a dot: its address, and the certificate file
// Claude Code has to trust for it. Undefined without openssl to make one.
export const page = async html => {
  const key = path.join(root, 'page.key'), cert = path.join(root, 'page.crt')
  if (!works('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1')) return undefined
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html) })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { url: `https://127.0.0.1:${server.address().port}/`, cert, close() { server.close(); server.closeAllConnections() } }
}
