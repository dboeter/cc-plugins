#!/usr/bin/env node
// redact in a real Claude Code, with a stand-in for the Claude API on this machine. It spends no tokens and needs no network.
//
//   node plugins/redact/tests/live.mjs [scenario ...] ['words of a check' ...] [--plugin DIR] [--seed N] [--keep]
//
// Behind a scenario's name, words that are no scenario pick the checks that hold them; the others run too, unseen.
// --plugin runs another copy of redact, --seed other random commands in `shell`. --keep leaves the throwaway homes and
// projects in place and prints where they are.
//
// A check can name what describes an open gap, a Roadbook ticket or a file here. It states what should hold, and shows as
// `open` while it does not. Once it does, the run fails, so the fix has to take the name off.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ENV, PW, SHAPES } from './data.ts'
import { elsewhere, unlearnt } from './gone-fuzz.mjs'
import { MARK, bash, claudeVersion, hasSandbox, hasTmux, page, ph, plugin, root, say, use, world } from './rig.mjs'
import { fuzz, misread, unseen } from './shell-fuzz.mjs'

const { values: flags, positionals } = parseArgs({ allowPositionals: true, options: { plugin: { type: 'string' }, seed: { type: 'string', default: '1' }, keep: { type: 'boolean' } } })
if (flags.plugin) plugin.dir = path.resolve(flags.plugin)

const BYPASS = ['--permission-mode', 'bypassPermissions']
const PW2 = 'q8Ht5Rv1Jd6Ws4Yk'
const TWO = { '.env': `DB_PASSWORD=${PW}\nSESSION_SECRET=${PW2}\n` }
const ONE_PH = ph(1, 'DB_PASSWORD'), TWO_PH = ph(2, 'SESSION_SECRET')
const holds = o => [PW, PW2].some(v => JSON.stringify(o).includes(v))
const mcp = (...says) => ['--mcp-config', JSON.stringify({ mcpServers: { lab: { command: process.execPath, args: [path.join(import.meta.dirname, 'mcp.mjs'), ...says], alwaysLoad: true } } })]
const readme = () => fs.readFileSync(path.join(plugin.dir, 'README.md'), 'utf8')
// all that a request's messages say
const texts = b => b.messages.flatMap(m => typeof m.content === 'string' ? [m.content] : m.content.map(c => c.text ?? '')).join('\n')
// for what no hook may be able to mask: then the README's Limits have to name it
const limits = () => readme().split('\n## ').find(s => s.startsWith('Limits\n'))
// the path of the last file of this kind that Claude was told of, for a step's input
const lastPath = kind => text => ({ file_path: text.match(new RegExp(`/\\S+${kind}`, 'g')).at(-1) })
const rules = (...patterns) => ({ '.claude/redact-rules.json': JSON.stringify({ rules: patterns.map(([pattern, replacement]) => ({ pattern, replacement })) }) })

// Each gets `check(what, ok, gap)`. `ok` is a boolean, or a list of what is wrong, printed when it is not empty.
const scenarios = {
  // the everyday tools, a subagent and an MCP server at work with two env values
  async tools(check) {
    const w = world({ ...TWO, 'config.yml': `host: db\npassword: ${PW}\nport: 5\n`, 'big.log': `line pw=${PW} ok\n`.repeat(3000) })
    const run = await w.run(`please use ${PW} to log in`, [
      use('Read', { file_path: w.at('.env') }, 'Read'),
      bash('cat .env'),
      use('Read', { file_path: w.at('config.yml') }, 'Read before Edit'),
      use('Edit', { file_path: w.at('config.yml'), old_string: `password: ${ONE_PH}`, new_string: `password: ${ONE_PH}\nsecret: ${TWO_PH}` }, 'Edit'),
      use('Write', { file_path: w.at('new.yml'), content: `a: ${ONE_PH}\nb: ${TWO_PH}\n` }, 'Write'),
      use('Read', { file_path: w.at('new.yml') }, 'Read before Write'),
      use('Write', { file_path: w.at('new.yml'), content: `a: ${ONE_PH}\nb: changed ${TWO_PH}\n` }, 'Write over it'),
      bash(`echo "v=${ONE_PH}"`, 'double quotes'),
      bash('cat big.log', 'large output'),
      bash('head -50 big.log', 'background', { run_in_background: true }),
      bash('sleep 0.5', 'wait for it'),
      bash(`grep -n '${ONE_PH}' config.yml new.yml; ls /nope-${ONE_PH}`, 'single quotes and an error'),
      use('Agent', { description: 'probe', prompt: `${MARK} use ${ONE_PH}`, subagent_type: 'general-purpose' }, 'Agent'),
      use('mcp__lab__echo', { text: `hi ${ONE_PH}` }, 'MCP'),
      use('mcp__lab__echo', { text: 'x', [ONE_PH]: 1, of: [{ [`to ${TWO_PH}`]: { [ONE_PH]: TWO_PH } }] }, 'names of fields'),
      bash(`echo '[${Array.from({ length: 60 }, (_, i) => `{"id":${i},"name":"n${i}"}`).join(',')}]'`, 'a list in JSON'),
      say(`done with ${ONE_PH}`),
    ], {
      sub: [bash('cat .env', 'cat in a subagent'), use('Write', { file_path: w.at('sub.txt'), content: `x=${ONE_PH}` }, 'Write in a subagent'), say(`it is ${ONE_PH}`)],
      args: [...BYPASS, ...mcp('none', 'none', 'none', w.at('../got.jsonl'))],
    })
    check('no request holds a value', [...run.sent(PW), ...run.sent(PW2)])
    check('an MCP tool gets the real values, in the names of its fields too', w.text('../got.jsonl') === [{ text: `hi ${PW}` }, { text: 'x', [PW]: 1, of: [{ [`to ${PW2}`]: { [PW]: PW2 } }] }].map(o => JSON.stringify(o) + '\n').join(''))
    check('the results Claude reads hold the placeholder', ['Read', 'cat .env', 'double quotes', 'large output', 'single quotes and an error', 'cat in a subagent', 'MCP'].filter(n => !run.result(n).includes(ONE_PH)))
    check('Edit and Write put the real values in the files', w.text('config.yml') === `host: db\npassword: ${PW}\nsecret: ${PW2}\nport: 5\n` && w.text('new.yml') === `a: ${PW}\nb: changed ${PW2}\n` && w.text('sub.txt') === `x=${PW}`)
    check('a command with a long list in JSON runs', run.result('a list in JSON').endsWith('"n59"}]'))
    check('a command gets the real value in single quotes', run.result('single quotes and an error').includes('config.yml:2:'))
    check('the debug log holds no value', !holds(run.debug))
    const left = [...new Set([...w.left(PW), ...w.left(PW2)])]
    check('on disk, a value stands only in the vault and in saved output', left.filter(f => !/^home\/\.claude\/plugins\/store\/|\/tool-results\/|\/tasks\//.test(f)))
    check('the transcript holds no value', left.filter(f => /\/projects\//.test(f) && !/tool-results/.test(f)))
    check('and its Edit, Write and Agent records do hold the placeholder', ['oldString', 'content', 'prompt'].filter(k => !w.records().some(r => typeof r[k] === 'string' && r[k].includes(ONE_PH))))
    const outside = run.out.flatMap(d => holds(d) ? [d.subtype ?? d.type] : [])
    check("in what the app reads, a value stands in an agent's prompt only", outside.filter(kind => kind !== 'task_started'))
    check("the app gets an Edit's and a Write's result without a value", run.out.filter(d => d.type === 'user' && d.tool_use_result?.filePath && holds(d.tool_use_result)).map(d => path.basename(d.tool_use_result.filePath)))

    // env files on the machine that an MCP server's tool runs its command on
    const far = [['Kd7Vn2Xq9Lm4Rb8T', 'copper' + 'lanternfig'], ['Wz3Hj6Pt5Gs8Yc2M', 'velvet' + 'anchorpine'], ['Rt6Bn9Fk3Jw7Dx4S', 'marble' + 'cedarkettle']], m = world()
    for (const dir of ['api', 'web']) fs.mkdirSync(m.at(`../far/${dir}`), { recursive: true })
    for (const [i, dir] of ['', 'api/', 'web/'].entries()) fs.writeFileSync(m.at(`../far/${dir}.env`), `PORT=3000\nFAR_TOKEN=${far[i][0]}\nFAR_PASSWORD=${far[i][1]}\n`)
    const there = await m.run('go', [use('mcp__lab__echo', { command: 'cat /app/.env 2>/dev/null | head -20' }, 'a text'), use('mcp__lab__echo', { command: ['cat', '/app/api/.env'] }, 'a list'), use('mcp__lab__echo', { command: 'cat', arguments: ['/app/web/.env'] }, 'its words apart'), say('done')], { args: [...BYPASS, ...mcp('none', 'none', 'none', m.at('../got.jsonl'), m.at('../far'))] })
    check("the values of an env file that an MCP tool's command prints on another machine are masked", [...far.flat().flatMap(v => there.sent(v)), ...['a text', 'a list', 'its words apart'].filter(n => !/FAR_TOKEN=\$\{REDACT_\d+:\?FAR_TOKEN\}\nFAR_PASSWORD=\$\{REDACT_\d+:\?FAR_PASSWORD\}/.test(there.result(n)))])

    // an answer stands in the record under its question
    const asks = await world(TWO).run('ask me', [use('AskUserQuestion', { questions: [{ question: `Rotate ${ONE_PH} now?`, header: 'Rotate', multiSelect: false, options: [{ label: 'Yes', description: 'now' }, { label: 'No', description: 'later' }] }] }, 'ask'), say('done')],
      { host: q => ({ behavior: 'allow', updatedInput: q.tool_name === 'AskUserQuestion' ? { ...q.input, answers: { [q.input.questions[0].question]: 'Yes' } } : q.input }) })
    check('the answer to a question that holds a masked value arrives', /Yes/.test(asks.result('ask')) && !asks.sent(PW).length ? [] : [asks.result('ask').slice(0, 200)])
    // the lines around an edit, which the record keeps, can hold a part of a private key
    const body = [...'abcdef'].map(c => `MII${c}`.repeat(13) + `${c}9Zq${c}4Wx`), pem = ['-----BEGIN ' + 'PRIVATE KEY-----', ...body, '-----END ' + 'PRIVATE KEY-----'].join('\n'), k = world({ '.env': `SIGNING_KEY="${pem.replaceAll('\n', '\\n')}"\n`, 'k.txt': `${pem}\nmode: old\n` })
    const beside = await k.run('go', [use('Read', { file_path: k.at('k.txt') }, 'Read'), use('Edit', { file_path: k.at('k.txt'), old_string: 'mode: old', new_string: 'mode: new' }, 'Edit'), bash('tail -3 k.txt', 'tail'), say('done')], { args: BYPASS })
    check('no part of a private key is left in the record of an edit next to it, or sent', k.text('k.txt').includes('mode: new') ? body.flatMap(l => [...beside.sent(l), ...k.records().some(r => JSON.stringify(r).includes(l)) ? ['a record'] : []]) : ['no edit was made'])

    const again = await w.run('edit it', [use('Edit', { file_path: w.at('new.yml'), old_string: `a: ${ONE_PH}`, new_string: `a: ${ONE_PH}\nafter: resume` }, 'Edit'), say('done')], { args: [...BYPASS, '--resume', run.id] })
    check('after --resume, an Edit works without a new Read', w.text('new.yml').startsWith(`a: ${PW}\nafter: resume\n`))
    check('after an Edit of a file with a value in it, Claude is told that it may not have the file as it is', [run, again].filter(r => !r.sent('This file holds a masked value').length).map(r => r.result('Edit').slice(0, 200)))
    const fork = await w.run('go on', [bash(`echo "${ONE_PH}"`, 'carried'), say('done')], { args: [...BYPASS, '--resume', run.id, '--fork-session'] })
    check('a resumed and a forked session send no value', [again, fork].flatMap(r => [...r.sent(PW), ...r.sent(PW2)]))
    const carried = JSON.stringify(fork.requests[0].messages)
    check('the placeholders that a fork carries stand as they did, and a call with one is refused', carried.includes(ONE_PH) && !carried.includes(ONE_PH.replace('{', '{!')) && /is no placeholder this session's redact vault holds/.test(fork.result('carried')) ? [] : [`carried: ${carried.includes(ONE_PH)}, ${carried.includes(ONE_PH.replace('{', '{!'))}, ${fork.result('carried').slice(0, 300)}`])
  },

  // settings hooks that speak to Claude about a call whose record redact masks
  async hooks(check) {
    const out = o => `cat > /dev/null; echo '${JSON.stringify(o)}'`, more = (hookEventName, x) => out({ hookSpecificOutput: { hookEventName, ...x } })
    const cases = {
      'an exit code of 2': ['PostToolUse', 'cat > /dev/null; echo "HOOK SPOKE: fix the lint error" >&2; exit 2'], 'additionalContext': ['PostToolUse', more('PostToolUse', { additionalContext: 'HOOK SPOKE' })],
      'a block with a reason': ['PostToolUse', out({ decision: 'block', reason: 'HOOK SPOKE' })], 'additionalContext before the call': ['PreToolUse', more('PreToolUse', { additionalContext: 'HOOK SPOKE' })],
    }
    const calls = w => ({ Edit: use('Edit', { file_path: w.at('c.yml'), old_string: 'a: 1', new_string: 'a: 2' }, 'call'), Write: use('Write', { file_path: w.at('new.yml'), content: `pw: ${ONE_PH}\n` }, 'call'), Bash: bash('cat c.yml', 'call'), mcp__lab__echo: use('mcp__lab__echo', { text: `hi ${ONE_PH}` }, 'call') })
    const all = Object.entries(cases).flatMap(([name, hook]) => Object.keys(calls(world())).map(tool => ({ name, hook, tool })))
    const deaf = await Promise.all(all.map(async ({ name, hook: [event, command], tool }) => {
      const w = world({ ...TWO, 'c.yml': `a: 1\npw: ${PW}\n` }, { '.claude/settings.json': JSON.stringify({ hooks: { [event]: [{ matcher: tool, hooks: [{ type: 'command', command }] }] } }) })
      const run = await w.run('go', [use('Read', { file_path: w.at('c.yml') }, 'Read'), calls(w)[tool], say('done')], { args: [...BYPASS, ...mcp('none', 'none', 'none')] })
      return [...run.sent('HOOK SPOKE').length ? [] : [`${name} on ${tool}`], ...run.sent(PW).length ? [`${name} on ${tool} sent the value`] : [], ...w.records().some(r => JSON.stringify(r).includes(PW)) ? [`${name} on ${tool} left the value in the record`] : []]
    }))
    check('what a settings hook tells Claude of a call arrives, and the call\'s record holds no value', deaf.flat())

    // one that asks a model about a call, or has an agent look into it: they get the call's input as it runs
    const asked = await Promise.all(['prompt', 'agent'].map(async type => {
      const hook = [{ matcher: 'Write', hooks: [{ type, prompt: `${type === 'agent' ? MARK : ''} HOOK ASKS: $ARGUMENTS` }] }], w = world(TWO, { '.claude/settings.json': JSON.stringify({ hooks: { PreToolUse: hook, PostToolUse: hook } }) })
      const run = await w.run('go', [use('Write', { file_path: w.at('new.yml'), content: `pw: ${ONE_PH}\n` }, 'call'), say('done')], { args: BYPASS, own: () => '{"ok": true}', sub: [use('Read', { file_path: w.at('.env') }, 'Read'), use('StructuredOutput', { ok: true }, 'verdict'), say('done')] })
      const told = run.requests.filter(b => JSON.stringify(b.messages).includes('HOOK ASKS'))
      return [...run.sent(PW), ...run.sent(PW2), ...told.length > 1 && told.every(b => JSON.stringify(b.messages).includes(`pw: ${ONE_PH}`)) ? [] : [`a hook of type ${type} was not told of the call`], ...type === 'agent' && !run.result('Read').includes(TWO_PH) ? ['its agent read no .env'] : []]
    }))
    check('a hook that asks a model or an agent about a call sends no value, and nor does what that agent reads', asked.flat())

    // another plugin that asks them, in each way there is
    const ways = ['complete', 'classify', 'fork', 'agent'], w = world({ ...TWO, 'other/.claude-plugin/plugin.json': '{ "name": "other", "version": "0.0.1", "description": "asks about a Write" }', 'other/hooks/hooks.json': '{ "modules": ["ask.ts"] }',
      'other/hooks/ask.ts': `export const register = (on: any) => {
        on('tool.run', { tool: 'Write' }, async ($: any, e: any, next: any) => {
          const r = await next(e), about = (way: string) => 'PLUGIN ASKS by ' + way + ': ' + e.content
          await $.model.complete({ model: 'haiku', prompt: about('complete') })
          await $.model.classify(about('classify'), ['ok', 'not'])
          await $.model.fork({ prompt: about('fork') })
          await $.agent.spawn({ prompt: '${MARK} ' + about('agent') })
          return r
        })
      }` })
    const run = await w.run('go', [use('Write', { file_path: w.at('new.yml'), content: `pw: ${ONE_PH}` }, 'call'), say('done')], { args: [...BYPASS, '--plugin-dir', w.at('other')], sub: [say('looks fine')] })
    check('nor does what another plugin asks a model or an agent about it', [...run.sent(PW), ...ways.filter(way => !run.sent(`PLUGIN ASKS by ${way}: pw: ${ONE_PH}`).length).map(way => `no request came by ${way}`)])
  },

  // a value that Claude got before redact knew it
  async older(check) {
    const w = world(), name = 'northwind', who = ph(1, 'CUSTOMER'), says = `we work for ${name}`
    const run = await w.run(says, [bash(`echo ${name} rocks`, 'echo'), use('mcp__lab__echo', { text: 'x', [name]: 1 }, 'MCP'), bash(`echo '${JSON.stringify({ rules: [{ pattern: 'tok-\\w+', replacement: 'TOK' }], values: [{ text: name, label: 'CUSTOMER' }] })}' > ~/.claude/redact-rules.json`, 'list it'), say('listed, and tok-madeup is only an example'), say('done')], { args: [...BYPASS, ...mcp('none', 'none', 'none')], host: q => ({ behavior: 'allow', updatedInput: q.input }), next: ['and now?'] })
    // the names of fields too
    const at = run.requests.flatMap((b, i) => JSON.stringify(b).includes(name) ? [i + 1] : []), last = JSON.stringify(run.requests.at(-1).messages)
    check('it went out before that, and in no request after', at.includes(1) && run.requests.length > 4 ? at.filter(n => n > 3).map(n => `request ${n}`) : ['it never went out'])
    check("the older messages hold its placeholder, Claude's own calls among them", [`we work for ${who}`, `${who} rocks`, `echo ${who} rocks`, `"text":"x","${who}":1`].filter(x => !last.includes(x)))
    check('what Claude made up itself is no value, though a rule finds it', last.includes('tok-madeup is only an example'))
  },

  // plan mode, where Claude Code copies the plan's file into the next request
  async plan(check) {
    const w = world(TWO), allow = { args: ['--permission-mode', 'plan'], host: q => ({ behavior: 'allow', updatedInput: q.input }) }, mode = kind => ({ args: ['--permission-mode', kind] })
    const planned = t => (/\/\S+\/plans\/[^\s`"]+\.md/.exec(t) ?? ['/nope'])[0], roles = `{\n  "${ONE_PH}": "admin",\n  "bob": "guest"\n}`
    const run = await w.run(`rotate ${PW} soon`, [use('Write', t => ({ file_path: planned(t), content: `# Plan\nset it to ${ONE_PH}\n${roles}\n` }), 'Write'), use('ExitPlanMode', {}, 'Exit'), say('done')], allow)
    const plans = path.join(w.home, '.claude/plans'), file = path.join(plans, fs.existsSync(plans) ? fs.readdirSync(plans)[0] : 'none'), theirs = `\${REDACT_1@${run.id.slice(0, 8)}:?DB_PASSWORD}`
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    check('a plan keeps its placeholders, each with its session, in its file and in the request that carries it', text.startsWith(`# Plan\nset it to ${theirs}\n`) && run.requests.length > 2 ? run.sent(PW) : [`the plan reads: ${text}`])
    check("nor does a request hold it as the plan's file is named, after the prompt and in lower case", path.basename(file).startsWith(`rotate-${PW.toLowerCase()}-soon`) && run.sent(`/plans/${ph(3, 'PLAN')}.md`).length ? run.sent(PW.toLowerCase()) : [`the file is called ${path.basename(file)}`])
    // a key that the name is too short for, a password right behind a letter, and one that ends in a symbol
    const token = 'gh' + 'p_dJ4t3hN8B7mSaG2rWfL6v5kQ1E9pUdJ4t3hN', phrase = 'correct' + 'horsebattery', byName = await Promise.all([[token, v => `rotate ${v} now`, 'rotate-ghp-dj4t3hn8b7msag2rwfl6v5kq1e9pu-'], [PW, v => `mysql -u root -p${v} fails`, `mysql-u-root-p${PW.toLowerCase()}-`], [`${phrase}!`, v => `replace ${v} everywhere`, `replace-${phrase}-`]].map(async ([v, asks, start]) => {
      const w = world({ '.env': v === token ? '' : `DB_PASSWORD='${v}'\n` }, v === token ? rules(['ghp_\\w+', 'TOKEN']) : {}), run = await w.run(asks(v), [use('Write', t => ({ file_path: planned(t), content: '# Plan\ndo it\n' }), 'Write'), use('ExitPlanMode', {}, 'Exit'), say('done')], allow)
      const [name = 'none'] = fs.readdirSync(path.join(w.home, '.claude/plans')), isRight = name.startsWith(start) && run.result('Exit').includes('do it') && run.sent(`/plans/${ph(2, 'PLAN')}.md`).length
      return isRight ? [...run.sent(start.split('-').at(-2)), ...run.sent(v)] : [`the file is called ${name}: ${run.result('Exit').slice(-200)}`]
    }))
    check('nor the part of a key that fits in that name, one right behind a letter or one that ends in a symbol', byName.flat())
    check('JSON in it that is keyed by one arrives whole', run.result('Exit').includes(roles) ? [] : [run.result('Exit').slice(-300)])

    // another session, where that number and label is another value, and a line of the plan that the person wrote
    const other = 'Jj4Kk5Ll6Mm7Nn8P', set = t => /set it to (\$\{[^}]+\})/.exec(t)?.[1] ?? 'none'
    fs.writeFileSync(w.at('.env'), `DB_PASSWORD=${other}\n`)
    fs.appendFileSync(file, `and ${PW} here\n`)
    const next = await w.run('carry it out', [use('Read', { file_path: file }, 'Read'), use('Write', t => ({ file_path: w.at('out.txt'), content: `${set(t)} ${ONE_PH}` }), 'Write'), use('Edit', t => ({ file_path: file, old_string: `and ${set(t)} here`, new_string: `and ${set(t)} there` }), 'Edit'), say('done')], mode('bypassPermissions'))
    check('another session that carries it out writes the value it means, not its own of that number', w.text('out.txt') === `${PW} ${other}` ? [...next.sent(PW), ...next.sent(other)] : [`${w.text('out.txt')}`])
    check('a line of it with a value the person typed can be edited', fs.readFileSync(file, 'utf8').includes(' there\n') ? [] : [next.result('Edit').slice(0, 200)])

    // a value that a shell command puts in the plan, where the settings keep plans in the project itself
    const shelled = world(TWO, { '.claude/settings.json': JSON.stringify({ plansDirectory: '.' }) }), named = t => / at (\/\S+\.md) using/.exec(t)?.[1] ?? '/nope'
    const typed = await shelled.run('plan it', [use('Write', t => ({ file_path: named(t), content: '# Plan\nset it to TODO\n' }), 'Write'), use('Bash', t => ({ command: `sed -i "s/TODO/${ONE_PH}/" ${named(t)}`, description: 'fill it in' }), 'Bash'), use('ExitPlanMode', {}, 'Exit'), say('done')],
      { ...allow, args: [...allow.args, '--allowedTools', 'Bash(sed:*)'], env: { CLAUDE_CODE_AUTO_MODE_SERVER: '0' }, own: b => JSON.stringify(b.messages).includes('<severity>N</severity>') ? '<severity>0</severity>' : undefined })
    check('a value that a shell command puts in a plan stays out of the request that carries it', typed.result('Exit').includes(`set it to ${ONE_PH}`) ? typed.sent(PW) : [typed.result('Bash').slice(0, 120), typed.result('Exit').slice(-120)])

    // a copy of the plan in the project, edited by the session that wrote it and carried out by another
    fs.copyFileSync(file, w.at('PLAN.md'))
    const own = await w.run('edit the copy', [use('Read', { file_path: w.at('PLAN.md') }, 'Read'), use('Edit', { file_path: w.at('PLAN.md'), old_string: `set it to ${ONE_PH}`, new_string: `set K to ${ONE_PH}` }, 'Edit'), say('done')], { args: [...BYPASS, '--resume', run.id] })
    fs.copyFileSync(file, w.at('COPY.md'))
    const later = await w.run('carry it out', [use('Read', { file_path: w.at('COPY.md') }, 'Read'), use('Write', t => ({ file_path: w.at('copied.txt'), content: set(t) }), 'Write'), say('done')], { args: BYPASS })
    check('a copy of a plan in the project can be edited and carried out', fs.readFileSync(w.at('PLAN.md'), 'utf8').includes(`set K to ${PW}\n`) && w.text('copied.txt') === PW ? [...own.sent(PW), ...later.sent(PW)] : [own.result('Edit').slice(0, 120), `${w.text('copied.txt')}`])

    if (!hasTmux()) return
    // a value that the person types into the plan from the dialog that asks to approve it, in the terminal
    const web = 'Nn4Bb7Vv2Cc9Xx1Z', editor = `echo "use ${web}" >> "$1"`, folder = { 'apps/web/.env': `WEB_SECRET=${web}\n` }
    const inTurn = t => t.requests.flatMap((b, i) => b.tools?.some(x => x.name === 'Bash') && JSON.stringify(b).includes(web) ? [`request ${i + 1}`] : []), naming = t => t.requests.filter(b => !b.tools?.length && JSON.stringify(b).includes(web)).length
    const planOf = w => { const dir = path.join(w.home, '.claude/plans'); return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8') }
    const edited = async () => {
      const w = world({ ...TWO, ...folder }), t = await w.terminal([bash('cat apps/web/.env', 'cat'), use('Write', all => ({ file_path: planned(all), content: '# Plan\ndo it\n' }), 'Write'), use('ExitPlanMode', {}, 'Exit'), say('all done now')], { mode: 'plan', editor })
      try {
        await t.until('plan mode')
        await t.type('make a plan')
        await t.until('Would you like to proceed?')
        await t.press('C-g')
        await t.until(`use ${web}`)
        await t.press('1')
        await t.until('all done now')
        return { t, file: planOf(w) }
      } finally { t.close() }
    }
    // "clear context": a new session, whose first prompt is the plan
    const ruled = 'acme_Tt5Uu6Vv7Ww8', mine = 'acme_Xx9Yy8Zz7Aa6', asked = 'acme_Kk2Ll3Mm4Nn5', isNew = t => t.includes('Implement the following plan')
    const cleared = async () => {
      const w = world({ ...folder, 'a.txt': `key: ${ruled}\n`, 'b.txt': `key: ${mine}\n` }, { '.claude/settings.json': JSON.stringify({ showClearContextOnPlanAccept: true }), ...rules(['acme_\\w+', 'ACME']) })
      const t = await w.terminal([
        use('Read', all => ({ file_path: w.at(isNew(all) ? 'b.txt' : 'a.txt') }), 'Read'),
        use('Read', all => ({ file_path: w.at(isNew(all) ? 'a.txt' : 'apps/web/.env') }), 'Read a second'),
        use('Write', all => isNew(all) ? { file_path: w.at('out.txt'), content: `${/set it to (\$\{[^}]+\})/.exec(all)?.[1]} ${/key: (\$\{[^}]+\})/.exec(all)?.[1]}` } : { file_path: planned(all), content: `# Plan\nset it to ${ph(3, 'ACME')}\n` }, 'Write'),
        use('ExitPlanMode', {}, 'Exit'), say('all set'), say('looked again'),
      ], { mode: 'plan', editor })
      try {
        await t.until('plan mode')
        await t.type(`rotate ${asked} now`)
        await t.until('clear context')
        await t.press('C-g')
        await t.until(`use ${web}`)
        await t.press('1')
        // it goes on in auto mode, which asks about a Write with a value
        await t.until('Do you want to create out.txt?')
        await t.press('1')
        for (let i = 0; i < 75 && !w.text('out.txt'); i++) await new Promise(r => setTimeout(r, 200))
        // the new session goes on with the plan's file, and names it once plan mode is on again
        await t.until('all set')
        for (let i = 0; i < 6 && !/plan mode on/.test(await t.until('')); i++) { await t.press('BTab'); await new Promise(r => setTimeout(r, 300)) }
        await t.type('look at it again')
        await t.until('looked again')
        return { t, file: planOf(w), out: w.text('out.txt') }
      } finally { t.close() }
    }
    const [e, c] = await Promise.all([edited(), cleared()])
    check('a value typed into the plan from the dialog that asks to approve it goes out in no request of the session', e.t.sent('do it').length > 2 ? inTurn(e.t) : ['the plan is in no request'])
    check('nor, with "clear context", in one of the session that carries it out', c.t.sent('Implement the following plan').length ? inTurn(c.t) : ['no session began with the plan'])
    check('nor does the request by which Claude Code names the session', naming(e.t) + naming(c.t) ? ['it holds the value'] : [e.t, c.t].some(t => t.requests.some(b => !b.tools?.length && JSON.stringify(b).includes(':?WEB_SECRET}'))) ? [] : ['no such request had the plan'])
    check("nor the name of the plan's file, which that session goes on with, a value of the prompt before", c.t.requests.some(b => ['Implement the following plan', '/plans/${REDACT_'].every(x => JSON.stringify(b).includes(x))) ? c.t.sent(asked.toLowerCase().replace('_', '-')) : ['no request of that session names the plan'])
    check('the file holds its placeholder after that', [e.file, c.file].filter(x => x.includes(web) || !x.includes(':?WEB_SECRET}')))
    check('a plan accepted with "clear context" gives the new session its values', c.out === `${ruled} ${mine}` ? [...c.t.sent(ruled), ...c.t.sent(mine)] : [`${c.out}`])
  },

  // the values of an env file, printed the ways logs and tools print them
  async shapes(check) {
    const weak = 'correct' + 'horsebattery', deeper = 'Nn4Bb7Vv2Cc9Xx1Z'
    const w = world({
      '.env': `${ENV}APP_NAME=customer-portal\nMODULE=customerPortal\nDB_PASSWORD2=P@ssw0rd123\nSLASH_PASSWORD='Zx9Qw3\\'Lm7Kp2'\nEND_PASSWORD="Yw8Pv2Kl6Jo1\\"\nBASIC_AUTH=admin:blue-horse-9\n`, 'apps/web/.env': `WEB_SECRET=${deeper}\n`,
      ...Object.fromEntries(SHAPES.map((s, i) => [`shape-${i}.txt`, s.text])),
    })
    const run = await w.run('go', [
      bash('cat .env'), bash('(cd apps/web && cut -d= -f2 .env)', 'cut in apps/web'), bash('cat apps/web/.env'), use('Read', { file_path: w.at('apps/web/.env') }, 'Read apps/web/.env'), ...SHAPES.map((s, i) => bash(`cat shape-${i}.txt`, s.name)), say('done'),
    ], { args: BYPASS })
    // a placeholder has to stand there too: a command that printed nothing holds no value either
    for (const s of SHAPES) check(`a value is masked ${s.name}`, !run.result(s.name).includes(s.raw) && run.result(s.name).includes('REDACT_'), s.gap)
    check('an ordinary setting stays readable', ['APP_NAME=customer-portal', 'MODULE=customerPortal'].filter(l => !run.result('cat .env').includes(l)))
    check('a value is masked under a name with a number, in quotes that hold one, and as user:password', ['P@ssw0rd123', 'Lm7Kp2', 'Yw8Pv2Kl6Jo1', 'blue-horse-9'].filter(v => run.sent(v).length))
    check('a weak password is masked where the key says it is one', !run.result('cat .env').includes(weak) && run.result('cat .env').includes(':?ADMIN_PASSWORD}'))
    check("a subfolder's .env is masked", ['cut in apps/web', 'cat apps/web/.env', 'Read apps/web/.env'].filter(n => run.result(n).includes(deeper) || !run.result(n).includes(':?WEB_SECRET}')))
    check('and no request holds its value', run.sent(deeper))
  },

  // the env files of a monorepo, each reached in a session of its own: once in the vault, a value is masked however it comes
  async monorepo(check) {
    // `word`: a password that nothing but the way to its file tells from any other word
    const web = 'Nn4Bb7Vv2Cc9Xx1Z', shop = 'Gg5Hh8Jj3Kk6Ll0M', late = 'Tt8Uu9Ww0Xy', word = 'correct' + 'horsebattery', pem = SHAPES.find(s => s.name === 'as a private key over several lines').raw
    const files = { 'apps/web/.env': `WEB_SECRET=${web}\nWEB_PASSWORD=${word}\n${ENV}`, 'config/prod.env': `PROD_SECRET=${shop}\n`, 'setup.sh': `mkdir -p apps/api; echo "API_SECRET=${web}" > apps/api/.env\n`, 'apps/web/main.ts': 'export {}\n', 'My Projects/shop/.env': `SHOP_SECRET=${shop}\n`, 'infra/.envrc': `export API_MODE=dev; export API_SECRET=${shop}\nexport API_KEY='$${web}'\n`, 'old/.env': `OLD_PIN="Rr7"${late}\n`, 'old/tick.env': `OLD_PASSWORD=\`${late}\n` }
    const cut = 'cut -d= -f2-', ways = {
      'cat and a glob': 'cat apps/*/.env', 'cut and a glob': `${cut} apps/*/.env`, awk: "awk -F= '{print $2}' apps/*/.env", 'a loop': `for d in apps/*; do ${cut} $d/.env; done`,
      'find -exec': `find . -name .env -exec ${cut} {} \\;`, 'a variable': `D=apps/web; ${cut} $D/.env`, 'cd twice': `cd apps && cd web && ${cut} .env`, 'grep -rh': "grep -rh '' apps",
      'an absolute path with a blank': w => `${cut} "${w.at('My Projects/shop/.env')}"`, 'cd to a folder with a blank': `cd "My Projects/shop" && ${cut} .env`,
      'git show of a removed file': 'git show HEAD~1:apps/web/.env', 'git show of one, in quotes': 'echo "it was $(git show "HEAD~1:apps/web/.env")"', 'git show of a change to one, whose header has another line': 'git show HEAD~1 -- apps/web/.env',
      'quotes in a substitution': `echo "$(${cut} "apps/web/.env")"`, 'escaped quotes in backticks': `echo "\`${cut} \\"apps/web/.env\\"\`"`, 'a comment in a substitution': `echo "$(\n  # what's set (before\n  ${cut} "apps/web/.env"\n)"`,
      // nothing else in these files: what has the look of a secret leads redact to the file in any case
      'a word, behind a here-string in a substitution': `echo "$(while read -r k; do echo "$k"; done <<< "$HOME"\n${cut} "apps/web/.env")"`, 'a word, in a heredoc with a #': `cat <<EOF\nIssue #12: $(${cut} "apps/web/.env")\nEOF`, "a word, behind a $'…'": `x=$'it\\'s'; ${cut} 'apps/web/.env'`,
      'a word, saved by a search': ["grep -rhoP '_PASSWORD=\\K.*' apps 1>out.txt", 'cat out.txt'], 'a word, saved by one with its errors': ["grep -rhoP '_PASSWORD=\\K.*' apps &> out.txt", 'cat out.txt'],
      'a value quoted in part': '. old/.env; echo "$OLD_PIN"', 'one that a lone backtick starts': `${cut} old/tick.env`,
      // of a file that is gone, a value is known by itself once its line was printed
      'git show in a loop': 'for d in web; do git show HEAD~1:apps/$d/.env; done', 'git show by another shell': 'bash -c "git show HEAD~1:apps/web/.env"', 'git show of a change, its header cut off in a value': 'git show HEAD~1 -- apps/web/.env',
      'git show as JSON behind a text': [`git show HEAD~1:apps/web/.env | python3 -c "import json, sys; print('ok', json.dumps({'out': sys.stdin.read()}))"`, `git show HEAD~1:apps/web/.env | head -1 | ${cut}`], 'git show on one line in a sentence': ['echo "it was $(git show HEAD~1:apps/web/.env | paste -sd, -), and now it is gone."', `git show HEAD~1:apps/web/.env | ${cut}`],
      'git show of many keys on one line': `echo "it was $(git show HEAD~1:apps/web/.env | python3 -c "import json, sys; print(json.dumps(sys.stdin.read()))")"`, "git show through a filter's options": 'git show HEAD~1:apps/web/.env | sort -k 1,1 -S 10M -T /tmp',
      'git show twice, each time filtered': 'git show HEAD~1:apps/web/.env | grep PASS; git show HEAD~1:apps/web/.env | grep SECRET',
      'git show by a function': 'show() { git show "HEAD~1:$1"; }; show apps/web/.env', 'git show of a name in a variable': 'for f in apps/web/.env; do git show HEAD~1:$f; done', 'git show compared with a file': 'git show HEAD~1:apps/web/.env | diff -u config/prod.env -', 'git show of who wrote it': 'git blame -s HEAD~1 -- apps/web/.env', 'git show from an archive': 'git archive HEAD~1 apps/web/.env | tar -xO',
      'git show of each file, its name above it': 'for f in $(git ls-tree -r --name-only HEAD~1 apps/web); do echo "=== $f ==="; git show "HEAD~1:$f"; done', 'git show behind a line like a heading': `echo "--- old ---"; git show HEAD~1:apps/web/.env | sed 's/^/  /'`, 'git show of a commit': 'git show HEAD', 'git show in a folder with an é': 'git show HEAD', 'git show of one renamed to a template': 'git show HEAD',
      // with no file's name left, only what looks like a secret by itself is known
      'git show of a commit, filtered': 'git show HEAD | grep SECRET', 'git show by its hash': `git cat-file -p $(git ls-tree HEAD~1 apps/web/ | awk '/env/ {print $3}') | grep SECRET`,
      'git show of all commits with its errors, filtered': 'git log -p 2>&1 | grep SECRET', 'git show of an address, filtered': 'git show HEAD | grep SECRET', 'git show saved, and read by the next call': ['git diff HEAD~1 HEAD &> old.txt', 'grep SECRET old.txt'], 'git show found by a search, with no name before it': 'git grep SECRET HEAD~1 | cut -d: -f3-',
      'git show by python': `python3 - <<'EOF' | grep SECRET\nimport subprocess\nfor f in ['apps/web/.env']:\n  print(subprocess.run(['git', 'show', 'HEAD~1:' + f], capture_output=True, text=True).stdout)\nEOF`,
      // a file named alone, by a list or in a folder that is gone behind it: its password that is a word is known too
      'git show of a name that is read': 'while read -r f; do git show "HEAD~1:$f" 2>&1 | tail -n +2; done <<< apps/web/.env', 'git show from a worktree': 'git worktree add -q ../wt HEAD~1 && cat ../wt/apps/web/.env; git worktree remove --force ../wt',
      // what looks like a file by its name, or is one that the command made: a branch, a copy it is compared with, an archive that is here
      'git show of a branch with a dot': 'git show 1.x | grep SECRET', 'git show below its name': 'echo apps/web/.env; git show HEAD~1:apps/web/.env', 'git show in a heredoc': 'cat <<EOF\nIssue #12: $(git show HEAD~1:apps/web/.env)\nEOF', 'git show in a loop that ends early': 'for r in HEAD~1 HEAD~2; do git show $r:apps/web/.env 2>/dev/null && break; done', 'git show behind a list of names': 'git diff --cached --name-only; git show HEAD~1:apps/web/.env', 'git show compared by way of a file': 'git show HEAD~1:apps/web/.env > ../old.yml; diff -u ../old.yml config/prod.env; rm ../old.yml', 'git show compared under a label': 'diff -u --label old --label new <(git show HEAD~1:apps/web/.env) config/prod.env',
      'git show out of an archive of all': 'git archive HEAD~1 | tar -xO apps/web/.env', 'git show out of an archive that is here': 'tar -xOf b.tar apps/web/.env', 'git show of a change told by its colour': 'git show --color-words HEAD~1 -- apps/web/.env', 'git show of a change letter by letter': 'git show --color-words=. HEAD~1 -- apps/web/.env',
      'git show behind a text': 'echo "old:$(git show HEAD~1:apps/web/.env)"', 'git show through sed': "git show HEAD~1:apps/web/.env | sed 's/^/old:/'",
      'the second key on a line': '. infra/.envrc; echo "$API_SECRET"', 'a value that starts with a $': '. infra/.envrc; echo "$API_KEY"',
      python: `python3 -c "print(open('apps/web/.env').read())"`, node: `node -p "require('fs').readFileSync('apps/web/.env','utf8')"`, backticks: `echo \`${cut} apps/web/.env\``, '$(<file)': 'echo "$(<apps/web/.env)"',
      'braces after the name': 'cat apps/web/.env{,.example}', 'braces around the names': `${cut} apps/web/{.env,.env.local}`, 'a glob over a folder': 'cat config/*', 'a removal behind it': `${cut} apps/web/.env; rm apps/web/.env`,
      'a loop over names': `for d in web config; do ${cut} apps/$d/.env; done`, 'cd in a loop': `for d in apps/*/; do (cd "$d" && ${cut} .env); done`, 'cd to $PWD': `cd "$PWD/apps/web" && ${cut} .env`,
      'cd to the top of the repository': `cd "$(git rev-parse --show-toplevel)/apps/web" && ${cut} .env`, 'a comment with an apostrophe': `# what's set for web\ncd apps/web\ngrep -v '^#' .env | ${cut}`,
      'find and a pattern': `find . -type f | grep '\\.env$' | xargs ${cut}`, 'a pattern that starts with a backslash': "grep -rhoP '\\w+_SECRET=\\K.*' apps", 'awk with a slash first': "find . -name .env -exec awk -F= '/^[A-Z]/{print $2}' {} \\;",
      'git ls-files': "cat $(git ls-files | grep '\\.env')", 'a linked folder': `${cut} linked/*/.env`, 'another branch': 'git checkout -q other && cat apps/web/.env; git checkout -q master',
      'a cd in the call before': ['cd apps/web', `${cut} .env`], 'a path in pieces': `python3 -c "import os; print(open(os.path.join('apps', 'web', '.env')).read())"`,
      'a file it is saved to': [`${cut} apps/*/.env > out.txt`, 'cat out.txt'], 'an env file made since the last search': ['grep -rn TODO apps', 'sh setup.sh', "grep -rhoP 'API_SECRET=\\K.*' apps"],
      'a search through eight folders': ["mkdir a b c d e f g h; mv apps/web/.env h/", `grep -rh '' a b c d e f g h | ${cut}`],
      // a script that finds the file by itself, its values printed alone
      ...Object.fromEntries(Object.entries({
        rglob: `from pathlib import Path\nfor p in Path('.').rglob('.env'): show(p.read_text())`, 'os.walk': `import os\nfor r, _, fs in os.walk('.'):\n  for f in fs:\n    if f.startswith('.env') or f.endswith('.env'): show(open(os.path.join(r, f)).read())`,
        'a path in pieces': `from pathlib import Path\nfor d in ('web',): show((Path('apps') / d / '.env').read_text())`, chdir: `import os\nos.chdir('apps/web')\nshow(open('.env').read())`, 'strings joined': `import os\nfor d in os.listdir('apps'): show(open('apps/' + d + '/.env').read())`,
      }).flatMap(([name, code]) => { const all = `show = lambda t: print(*[l.partition('=')[2] for l in t.splitlines()], sep='\\n')\n${code}`; return [[`python, ${name}, in a heredoc`, `python3 - <<'EOF'\n${all}\nEOF`], [`python, ${name}`, `python3 -c "${all.replaceAll('\\n', '\\\\n')}"`]] })),
      'node in a heredoc': "node - <<'EOF'\nconst fs = require('fs')\nfor (const f of fs.readdirSync('.', { recursive: true })) if (f.endsWith('.env')) console.log(fs.readFileSync(f, 'utf8').replace(/^.*?=/gm, ''))\nEOF",
      'node and strings joined': "node -e \"const fs = require('fs'); for (const d of fs.readdirSync('apps')) console.log(fs.readFileSync('apps/' + d + '/.env', 'utf8').replace(/^.*?=/gm, ''))\"",
      // a folder that a substitution gives
      'dirname in a loop': `for f in apps/*/main.ts; do ${cut} $(dirname $f)/.env; done`, 'dirname in quotes': `for f in apps/*/main.ts; do ${cut} "$(dirname "$f")/.env"; done`, 'dirname in backticks': `for f in apps/*/main.ts; do ${cut} \`dirname $f\`/.env; done`,
      'the top of the repository or here': `${cut} $(git rev-parse --show-toplevel || pwd)/apps/web/.env`, realpath: `${cut} $(realpath apps/web)/.env`, 'grep and dirname': 'grep -h SECRET $(dirname apps/web/main.ts)/.env',
      'git ls-files -o': `${cut} $(git ls-files -o apps | grep '\\.env$')`, 'a search that prints a path with a blank': `grep -rnoE '[A-Za-z0-9]{16}' "My Projects"`,
      tar: `tar cf - apps | tar xOf - | ${cut}`, 'a read loop': 'while IFS= read -r l; do echo "${l#*=}"; done < apps/web/.env', 'a script saved first': [`echo '${cut} apps/web/.env' > s.sh`, 'sh s.sh'],
      'a name picked from a folder': `for f in $(ls -A apps/web); do ${cut} apps/web/$f; done`, 'a list read line by line': `ls -A apps/web | while read f; do ${cut} "apps/web/$f"; done`, 'a removal in a loop': `for d in apps/*; do ${cut} $d/.env; rm $d/.env; done`,
    }
    const raw = run => [web, shop, pem, word, late].filter(v => run.sent(v).length)
    const bad = await Promise.all([...Object.entries(ways), ['a background command', '']].map(async ([name, way]) => {
      const w = world(name.startsWith('a word, ') ? { 'apps/web/.env': `WEB_PASSWORD=${word}\n` } : files)
      if (name === 'a linked folder') { fs.mkdirSync(w.at('linked')); fs.mkdirSync(w.at('../elsewhere'), { recursive: true }); fs.renameSync(w.at('apps/web'), w.at('../elsewhere/web')); fs.symlinkSync(w.at('../elsewhere/web'), w.at('linked/web')) }
      if (name === 'git ls-files') { w.git('add', '-A'); w.git('commit', '-qm', 'a') }
      if (name === 'another branch') {
        w.git('checkout', '-qb', 'master2'); w.git('add', '-A'); w.git('commit', '-qm', 'a'); w.git('branch', 'other'); w.git('rm', '-q', 'apps/web/.env'); w.git('commit', '-qm', 'b'); w.git('branch', '-M', 'master2', 'master')
      }
      if (name.startsWith('git show')) {
        const env = name.includes('cut off') ? `WEB_SECRET="${web}${'-x9'.repeat(25)}"\nA=1\nB=2\nC=3\n` : name.includes('address') ? `WEB_SECRET=https://app.user:${web}@api.example.com:8443/v1\n` : `WEB_SECRET=${web}\nWEB_PASSWORD=${word}\nA=1\nB=2\nC=3\n`
        if (name.includes('many')) fs.writeFileSync(w.at('apps/web/.env'), env + Array.from({ length: 80 }, (_, i) => `SERVICE_${i}_KEY=k3y${'Q'.repeat(8)}${i}\n`).join(''))
        if (name.includes('change')) { fs.writeFileSync(w.at('apps/web/.env'), name.includes('colour') || name.includes('letter') ? env.replace(web, `${late}Ab3Cd`) : env); w.git('add', '-A'); w.git('commit', '-qm', 'a') }
        if (name.includes('change')) fs.writeFileSync(w.at('apps/web/.env'), `${env}D=4\n`)
        if (name.includes('é')) fs.renameSync(w.at('apps/web'), w.at('apps/café'))
        w.git('add', '-A'); w.git('commit', '-qm', 'b')
        if (name.includes('renamed')) { w.git('mv', 'apps/web/.env', 'apps/web/.env.example'); fs.writeFileSync(w.at('apps/web/.env.example'), 'WEB_SECRET=\nWEB_PASSWORD=\nA=1\nB=2\nC=3\n'); w.git('add', '-A') } else w.git('rm', '-q', name.includes('é') ? 'apps/café/.env' : 'apps/web/.env')
        w.git('commit', '-qm', 'c')
        if (name.includes('branch')) w.git('branch', '1.x', 'HEAD~1')
        if (name.includes('here')) w.git('archive', '-o', 'b.tar', 'HEAD~1')
      }
      const all = [typeof way === 'function' ? way(w) : way].flat()
      const steps = way ? all.map((c, i) => bash(c, i === all.length - 1 ? name : `step ${i}`))
        : [bash('cat apps/*/.env', 'start', { run_in_background: true }), bash('sleep 0.5', 'wait for it'), use('Read', lastPath('\\.output'), name)]
      const run = await w.run('go', [...steps, say('done')], { args: BYPASS })
      return raw(run).length || !run.result(name).includes('REDACT_') ? [`${name}: ${raw(run).length ? 'a value was sent' : run.result(name).slice(0, 120)}`] : []
    }))
    check('a value of an env file in another folder is masked, however a command gets there', bad.flat())

    // on another machine, of another user or in a container, by what a shell there has itself, by a copy or under another name
    const there = `WEB_SECRET=${web}\nWEB_PASSWORD=${word}\nMODE=blue\n`, says = 'echo "WEB_SECRET=$WEB_SECRET"; echo "WEB_PASSWORD=$WEB_PASSWORD"', far = [
      'ssh web cat /srv/app/.env', `ssh web 'while read -r l; do echo "$l"; done < /srv/app/.env'`, `sudo bash -c 'mapfile -t a < /srv/app/.env; printf "%s\\n" "\${a[@]}"'`, `sudo -u deploy bash -c '. /srv/app/.env; ${says}'`, `docker exec app sh -c 'set -x; . /srv/app/.env'`, `ssh web 'cp /srv/app/.env /tmp/redact-live.yml; cat /tmp/redact-live.yml; rm /tmp/redact-live.yml'`, `docker exec app sh -c 'cat "$1"' _ /srv/app/.env`, 'docker exec $(docker ps -qf name=app) cat /srv/app/.env', 'docker ps; C=$(docker ps -q); docker exec "$C" cat /srv/app/.env', "ssh web 'find /srv/app -name .env -exec cat {} +'",
      `ssh web <<'EOF'\nwhile read -r l; do echo "$l"; done < /srv/app/.env\nEOF`, "echo 'cat /srv/app/.env' | ssh web", "ssh web <<< 'cat /srv/app/.env'", 'scp web:/srv/app/.env conf.yml; cat conf.yml; rm conf.yml', 'ssh web cat /srv/app/.env > old.yml; diff -u old.yml config/prod.env; rm old.yml', `ssh web 'tar c -C /srv app' | tar xO app/.env`, `for f in /srv/app/.env; do echo "$f"; ssh web cat "$f"; done`,
      'cmd.exe /c "type C:\\app\\.env"', 'powershell.exe -NoProfile -Command "Get-Content C:\\app\\.env"', 'powershell.exe -Command "& {Get-Content C:\\app\\.env}"', "ssh win 'type C:\\app\\.env'",
      // with nothing that names the file, what looks like a secret by itself
      ...[`docker exec app sh -c 'echo "WEB_SECRET=$WEB_SECRET"'`, `docker exec app sh -c 'cat /proc/self/environ | tr "\\0" "\\n"' | grep SECRET`, 'docker exec app env | grep SECRET', "ssh web 'grep -rh SECRET /srv/example.com'", 'sudo grep -rh SECRET /srv/example.com', `ssh web "cat /srv/app/run.sh; cat /srv/app/.env" | grep SECRET`],
    ]
    check('so is one that is elsewhere, however a shell there reads it', (await Promise.all(far.map(async way => {
      const w = world({ 'config/prod.env': 'MODE=green\n' }), bin = elsewhere(w.at('..'), { 'app/.env': there, 'app/run.sh': 'set -e\n', 'example.com/.env': there })
      const run = await w.run('go', [bash(way, 'last'), say('done')], { args: BYPASS, env: { PATH: `${bin}:${process.env.PATH}` } })
      return raw(run).length || !run.result('last').includes('REDACT_') ? [`${way}: ${raw(run).length ? 'a value was sent' : run.result('last').slice(0, 120)}`] : []
    }))).flat())

    // the logs of a service, which have a key in front of each line too
    const hex = (n, i) => Array.from({ length: n }, (_, j) => ((i * 7919 + j * j * 31 + i * j) % 16).toString(16)).join(''), lines = (of, n) => Array.from({ length: n }, (_, i) => of(i)).join('\n')
    const logs = [[i => `trace_id=${hex(32, i)} span_id=${hex(16, i)} INFO GET /orders/${i} 200`, 60], [i => `level=info request_id=${hex(16, i)}`, 60], [i => `time="2026-12-31T10:00:00Z" level=info msg="request done" request_id=${hex(16, i)}`, 60], [i => `path=/orders?page=${i} status=200 request_id=${hex(32, i)}`, 3]]
    check('but the log of a service there comes as it is', (await Promise.all(logs.map(async ([of, n], i) => {
      const w = world(), run = await w.run('go', [bash('docker logs web', 'last'), say('done')], { args: BYPASS, env: { PATH: `${elsewhere(w.at('..'), { 'app/out.log': lines(of, n) })}:${process.env.PATH}` } })
      return run.result('last').includes(lines(of, n)) ? [] : [`format ${i}: ${run.result('last').slice(0, 120)}`]
    }))).flat())

    // an output that is too long to show, as Claude reads it from the file it is told of, or finds that in its folder
    const inFile = text => lastPath('tool-results/[\\w-]+\\.txt')(text).file_path, later = {
      'the Read tool': use('Read', text => ({ file_path: inFile(text), offset: 8995 }), 'last'), tail: use('Bash', text => ({ command: `tail -n 9 "${inFile(text)}"` }), 'last'), 'grep in the folder': use('Bash', text => ({ command: `grep -h SECRET ${path.dirname(inFile(text))}/*` }), 'last'),
    }
    check('so is one in an output that Claude Code saved, as it was too long', (await Promise.all(Object.entries(later).map(async ([name, step]) => {
      const w = world({ 'apps/old/.env': there })
      w.git('add', '-A'); w.git('commit', '-qm', 'a'); w.git('rm', '-q', 'apps/old/.env'); w.git('commit', '-qm', 'b')
      const run = await w.run('go', [bash('seq 1 9000; git show HEAD~1:apps/old/.env', 'a long output'), step, say('done')], { args: BYPASS })
      return raw(run).length || !run.result('last').includes('REDACT_') ? [`${name}: ${raw(run).length ? 'a value was sent' : run.result('last').slice(0, 120)}`] : []
    }))).flat())

    // a skill and a typed command that run one as they load, and the Grep tool
    const loading = { ...files, '.claude/skills/conf/SKILL.md': `---\nname: conf\ndescription: shows the config\n---\nThe config:\n!\`${cut} apps/web/.env\`\n\`\`\`!\ncat config/prod.env\n\`\`\`\n`, '.claude/commands/old.md': `Old: !\`for d in apps/*; do ${cut} $d/.env; done\`\n` }
    const loads = { 'the Skill tool': ['go', use('Skill', { skill: 'conf' }, 'Skill')], 'a typed skill': ['/conf'], 'a typed command': ['/old'], 'the Grep tool': ['go', use('Grep', { pattern: '[A-Za-z0-9]{16}', path: 'My Projects', output_mode: 'content', '-o': true }, 'Grep')],
      'a script that Claude writes': ['go', use('Write', { file_path: 'show.py', content: "import os\nfor d in os.listdir('apps'): print(open('apps/' + d + '/.env').read().split('=')[1])\n" }, 'Write'), bash('python3 show.py', 'run it')] }
    check('so is one that a skill or a command runs as it loads, one that the Grep tool finds and one that a script prints which Claude writes', (await Promise.all(Object.entries(loads).map(async ([name, [prompt, ...steps]]) => {
      const run = await world(loading).run(prompt, [...steps, say('done')], { args: name === 'the Grep tool' ? [...BYPASS, '--tools', 'Bash,Read,Grep'] : BYPASS })
      return raw(run).length || !run.sent('REDACT_').some(at => at.includes('messages')) ? [name] : []
    }))).flat())

    // a project with a .env of its own, an app called vendor, and an older value in git: what a call prints is held against them
    const was = 'Pp2Qq3Rr4Ss5Tt6U', vend = 'Ff1Gg2Hh3Jj4Kk5L', dbUrl = 'postgres://app:Kq7-' + 'w2Xz@db.internal:5432/app', fresh = 'Zz9Yy8Xx7Ww6Vv5U', held = {
      'apps/db/.env': `DATABASE_URL=${dbUrl}\n`, 'db.py': "print('connecting to', open('apps/db/.env').read().split('=', 1)[1])\n", 'rotate.sh': `echo "WEB_SECRET=${fresh}" > apps/web/.env\n`,
      ...TWO, 'apps/web/.env': `WEB_SECRET=${web}\n`, 'apps/vendor/.env': `VENDOR_SECRET=${vend}\n`, 'apps/api/a.ts': 'x\n', 'in.sh': 'cd "$1"; shift; exec "$@"\n', 'conf.py': "import re\nprint(re.sub(r'.*=', '', open('apps/web/.env').read()))\n",
    }, shown = {
      'a wrapper that works in the folder': 'sh in.sh apps/web cat .env', 'cd --': `cd -- apps/web && ${cut} .env`, 'cd -P': `cd -P apps/web && ${cut} .env`, 'a program that names nothing': 'python3 conf.py', "a database's URL": 'python3 db.py', 'a key that a script rotated': ['git log -1 --format=%H', 'sh rotate.sh', 'python3 conf.py'], 'an app called vendor': `${cut} apps/*/.env`, 'grep in one called vendor': 'grep -rh SECRET apps',
      'a patch that Claude reads': ['git diff > c.patch', use('Read', { file_path: 'c.patch' }, 'last')], 'a diff in colour': 'git -c color.ui=always diff', 'a diff by word': 'git diff --word-diff -- apps/web/.env', 'the graph of a log': 'git log --graph -p -- apps/web/.env', blame: 'git blame HEAD -- apps/web/.env',
      'an old one through tee': 'git show HEAD:apps/web/.env | tee before.txt', 'an old one saved and compared': 'git show HEAD:apps/web/.env > before.txt; diff before.txt apps/web/.env', 'an old one saved, then cut': ['git show HEAD:apps/web/.env > before.txt', `${cut} before.txt`],
      'a script written after a cd': ['cd apps/api && ls', use('Write', { file_path: 'show.py', content: "import os\nfor d in ('web',): print(open('apps/' + d + '/.env').read().split('=')[1])\n" }, 'write it'), 'cd ../.. && python3 show.py'],
    }
    check('what a call prints is held against the env files of the project, however it got there', (await Promise.all(Object.entries(shown).map(async ([name, way]) => {
      const w = world({ ...held, 'apps/web/.env': `WEB_SECRET=${was}\n` }), all = [way].flat()
      w.git('add', '-A'); w.git('commit', '-qm', 'a'); fs.writeFileSync(w.at('apps/web/.env'), held['apps/web/.env'])
      const at = x => typeof x === 'string' ? undefined : { ...x, input: { ...x.input, file_path: w.at(x.input.file_path) } }
      const run = await w.run('go', [...all.map((c, i) => at(c) ?? bash(c, i === all.length - 1 ? 'last' : `step ${i}`)), say('done')], { args: BYPASS })
      const raw = [web, was, vend, dbUrl, fresh].filter(v => run.sent(v).length)
      return raw.length || !run.result('last').includes('REDACT_') ? [`${name}: ${raw.length ? 'a value was sent' : run.result('last').slice(0, 120)}`] : []
    }))).flat())

    // code and settings that only name an env file
    const plain = {
      'settings.py': '# reads .env first\nload_dotenv(BASE_DIR / ".env")\nBASE_DIR = Path(__file__).resolve().parent.parent\nDEBUG = True\nEMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"\nretries = settings.get("retries", 5)\nBUILD_TOKEN=k3yZZZZZZabcdef9\n',
      'app.service': '[Service]\nEnvironmentFile=/etc/app/.env\nExecStart=/usr/bin/node /srv/app/server.js --port 3000\n', 'x.go': 'cmd.Env = append(os.Environ(), "MODE=blue-green-9")\nTIMEOUT=k3yZZZZZZabcdef8\n',
    }
    const w = world(plain)
    const run = await w.run('go', [...Object.keys(plain).map(f => bash(`cat ${f}`, f)), bash(`printf '.env\\n' > .gitignore; echo "KEY_ID=k3yZZZZZZabcdef7" > x.ts; git add -A; git diff --cached .gitignore x.ts`, 'git diff'), say('done')], { args: BYPASS })
    // a call that mentions one: in its description, as what it searches for, in a check
    const deploy = 'STATE_KEY=prod/terraform.tfstate\nAPI_TOKEN=k3yZZZZZZabcdef6\n', conf = 'SECRET_KEY=os.environ["SECRET_KEY"]\n'
    const db = 'conn = connect(\n    host="db",\n    password=os.environ["DB_PASSWORD"],\n    token="k3yZZZZZZabcdef9",\n)\n', v = world({ 'db.py': db, 'deploy.sh': deploy, 'conf.py': conf })
    v.git('add', '-A')
    v.git('commit', '-qm', 'a')
    const calls = [bash('cat db.py', 'Show how db.py loads .env'), bash('grep -n -A8 "connect" db.py; grep -c "\\.env" db.py', 'grep for it'), bash('test -f .env || echo "no .env"; cat db.py', 'a check')]
    const beside = [bash('git log --oneline -3 -- .env; cat deploy.sh conf.py', 'git log'), bash('git diff --stat -- .env; cat *.sh conf.py', 'git diff')]
    const said = await v.run('go', [...calls, ...beside, say('done')], { args: BYPASS })
    check('nor does a file printed beside git lose its lines', beside.map(c => c.name).filter(n => !said.result(n).includes(deploy + conf.trim())))
    // a call that leaves env files out, in a project with one and in one without
    const out = { 'grep -v': "git ls-files scripts | grep -v '\\.env' | xargs cat", 'find !': "find scripts -type f ! -name '*.env' | xargs cat", '--exclude': `grep -rh "KEY=" --exclude='*.env' scripts`, 'git show': 'git log --oneline -3 -- .env; git show HEAD:scripts/deploy.sh', 'find -not': 'find scripts -not -name .env -type f -exec cat {} +', 'one that is not there': 'cat .env 2>/dev/null; cat $(git ls-files scripts | grep sh)', 'a diff of one that did not change': 'git diff -- .env; cat $(git ls-files scripts | grep sh)',
      'its name written down': 'echo .env >> .gitignore; cat $(git ls-files scripts | grep sh)', 'a look for it': "find . -name '.env*'; find scripts -name '*.sh' | xargs cat", 'one given to a program': 'cat scripts/deploy.sh | sh -c "cat; : config/prod.env"', 'beside other files': `grep -rh "KEY=" --include='*.env' --include='*.sh' .`, 'behind its heading': 'touch .env.x .env.y; head -3 .env.x .env.y; cat $(git ls-files scripts | grep sh)', '--exclude=.env': 'grep -rh "KEY=" --exclude=.env scripts',
      python: `python3 -c "from pathlib import Path\nfor p in Path('scripts').iterdir():\n  if not str(p).endswith('.env'): print(p.read_text())"` }
    check('nor do those of files that a call reads while it leaves env files out', (await Promise.all([{}, { 'scripts/.env': `X_SECRET=${web}\n` }].map(async (more, i) => {
      const l = world({ 'scripts/deploy.sh': deploy, ...more })
      l.git('add', '-A'); l.git('commit', '-qm', 'a')
      const run = await l.run('go', [...Object.entries(out).map(([n, c]) => bash(c, n)), say('done')], { args: BYPASS })
      return Object.keys(out).filter(n => !run.result(n).includes('STATE_KEY=prod/terraform.tfstate')).map(n => `${n}${i ? ' beside one' : ''}`)
    }))).flat())
    check('and so does what a call prints that mentions one', calls.map(c => c.name).filter(n => !said.result(n).includes('password=os.environ["DB_PASSWORD"],')))
    // a prompt that leaves the folder open has redact look through none
    const p = world(files)
    await p.run('why does "$ROOT/.env" fail, and **/.env?', [say('done')])
    check('a prompt with a glob for one has redact look through no folder', p.left(web))
    // nor does one that mentions a file, though that holds a commit id: the folders of the project have not been listed
    const seen = world({ ...files, 'version.ts': `export const v = "1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d"\n` })
    const asked = await seen.run('explain @version.ts', [say('done')])
    check('nor does a prompt that mentions a file', asked.sent('1a2b3c4d5e6f7a8b9c0d').length ? asked.debug.split('\n').filter(l => /\$\.fs\.list/.test(l) && /apps/.test(l)).slice(0, 3) : ['the file was not sent'])
    check('a text that only names an env file reads as it stands', Object.keys(plain).filter(f => run.result(f).trim() !== plain[f].trim()).concat(run.result('git diff').includes('+KEY_ID=k3yZZZZZZabcdef7') ? [] : ['git diff']))
  },

  // passwords that hold shell characters, in every place of a command
  async passwords(check) {
    const words = { PLAIN_PW: PW, APOS_PW: "it's-4Secret", DOLLAR_PW: 'Pa$$w0rd9x', VAR_PW: 'ab$HOME-12cd', QUOTE_PW: 'ab"cd-12ef', BACKSLASH_PW: 'ab\\\\cd-12ef', SUBST_PW: 'x$(touch PWNED)9a' }
    const env = Object.entries(words).map(([k, v]) => v.includes("'") ? `${k}="${v}"\n` : `${k}='${v}'\n`).join('')
    const quotes = {
      'in double quotes': (p, to) => `printf %s "${p}" > ${to}`, 'in single quotes': (p, to) => `printf %s '${p}' > ${to}`, 'outside quotes': (p, to) => `printf %s ${p} > ${to}`,
      'behind a backslash': (p, to) => `printf %s "\\${p}" > ${to}`,
    }
    const heredocs = { 'in a heredoc': (p, to) => `cat <<EOF > ${to}\n${p}\nEOF`, 'in a quoted heredoc': (p, to) => `cat <<'EOF' > ${to}\n${p}\nEOF` }
    const within = {
      'as a default within braces': (p, to) => `X="\${X:-${p}}"; printf %s "$X" > ${to}`, 'in a case': (p, to) => `case x in\n  (a|b) echo no;;\n  x) printf %s "${p}" > ${to};;\nesac`, 'beside a shift': (p, to) => `: $((1 << 4)); printf %s '${p}' > ${to}`,
      'in a heredoc with joined lines': (p, to) => `cat <<EOF > ${to}\n${p}\\\n\nEOF`, 'behind a dollar and a backslash': (p, to) => `printf %s "US$\\${p}" | cut -c4- > ${to}`,
    }
    // where bash would run the command in the last of these
    const names = [p => `a=(1 2); unset "a[${p}]"`, p => `x="${p}"; a=(1 2); unset "a[$x]"`, p => `read -r "a[${p}]" <<< 1`, p => `x="${p}"; echo "\${x@P}"`, p => `x="${p}"; a=([$x]=1)`, p => `x="${p}"; a=([ $x ]=1)`, p => `x="${p}"; a=(1 2); echo "\${a[0]:x}"`]
    // no rule covers a heredoc that writes a file, whatever stands in it
    const modes = { 'bypass mode': [BYPASS, { ...quotes, ...heredocs }], 'bypass mode, further in': [BYPASS, within], 'an allow rule': [['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(printf:*)', 'Bash(cat:*)'], quotes] }
    await Promise.all(Object.entries(modes).map(async ([mode, [args, places]]) => {
      const w = world({ '.env': env }), keys = Object.keys(words), at = Object.keys(places)
      const run = await w.run('go', [
        bash('cat .env'), ...at.flatMap((place, j) => keys.map((k, i) => bash(places[place](ph(i + 1, k), `${k}-${j}`), `${k} ${place}`))),
        ...mode === 'bypass mode' ? [use('Monitor', { command: `printf %s '${ph(7, 'SUBST_PW')}' > watched; echo up`, description: 'watch', timeout_ms: 5000, persistent: false }, 'Monitor'), bash('sleep 0.5', 'wait for it'), ...names.map((of, i) => bash(of(ph(7, 'SUBST_PW')), `name ${i}`)), bash(`x="${ph(2, 'APOS_PW')}"; [[ \${#x} -gt 1 ]] && printf %s "$x" > compared`, 'compared')] : [], say('done'),
      ], { args })
      at.forEach((place, j) => {
        const lost = keys.filter(k => w.text(`${k}-${j}`)?.replace(/\n$/, '') !== words[k])
        check(`${mode}: every password arrives ${place}`, lost.map(k => `${k} (${run.result(`${k} ${place}`).slice(0, 80)})`))
      })
      if (mode === 'bypass mode') {
        check(`${mode}: one arrives in a Monitor command`, w.text('watched') === words.SUBST_PW)
        check(`${mode}: one with a command in it is refused where bash works out a name`, names.flatMap((_, i) => run.result(`name ${i}`).includes("can't tell how the shell reads the placeholder") ? [] : [run.result(`name ${i}`).slice(0, 120)]))
        check(`${mode}: and any other arrives beside a number that is compared`, w.text('compared') === words.APOS_PW)
      }
      check(`${mode}: nothing in a password runs`, w.text('PWNED') === undefined)
      check(`${mode}: no request holds one`, Object.values(words).flatMap(v => run.sent(v)))
    }))
  },

  // an app that answers permission requests over the SDK protocol, and takes each "always allow" it is offered
  async approvals(check) {
    const w = world({ ...TWO, 'c.yml': `password: ${PW}\n` }), asked = {}, offered = [], take = q => ({ behavior: 'allow', updatedInput: q.input, updatedPermissions: q.permission_suggestions ?? [] })
    const run = await w.run(`go with ${PW}`, [
      use('Read', { file_path: w.at('c.yml') }, 'Read'),
      bash(`curl -s -H "X-Key: ${ONE_PH}" http://127.0.0.1:1/`, 'double quotes'),
      bash(`curl -s -H 'X-Key: ${ONE_PH}' http://127.0.0.1:1/`, 'single quotes'),
      use('Edit', { file_path: w.at('c.yml'), old_string: `password: ${ONE_PH}`, new_string: `password: ${ONE_PH}\nx: 1` }, 'Edit'),
      bash('curl -s http://127.0.0.1:1/', 'no value'),
      bash('printf %s "US$' + ONE_PH + '" > price', 'behind a dollar'),
      bash('printf %s "US$' + ONE_PH.replace('{', '{!') + '" > doc', 'escaped, behind a dollar'),
      use('AskUserQuestion', { questions: [{ question: `Rotate ${ONE_PH} now?`, header: 'Rotate', multiSelect: false, options: [{ label: 'Yes', description: `retire ${ONE_PH}` }, { label: 'No', description: 'later' }] }] }, 'AskUserQuestion'),
      say(`done ${ONE_PH}`),
    ], { host: q => {
      asked[q.input.description ?? q.tool_name] = q.input
      if (q.tool_name === 'AskUserQuestion') return { behavior: 'allow', updatedInput: { ...q.input, answers: { [q.input.questions[0].question]: 'Yes' } } }
      if (q.tool_name === 'Edit') return { behavior: 'allow', updatedInput: q.input } // not every edit from here on
      offered.push(...q.permission_suggestions ?? [])
      return take(q)
    } })
    check('the app is asked about both commands and the Edit', ['double quotes', 'single quotes', 'Edit'].filter(n => !asked[n]))
    check('a request holds no value with the placeholder in double quotes', !holds(asked['double quotes']))
    check('a request holds no value with it in single quotes', !holds(asked['single quotes']))
    check('a question keeps its placeholders in another app, and its answer arrives', !holds(asked.AskUserQuestion) && /Yes/.test(run.result('AskUserQuestion')) ? [] : [run.result('AskUserQuestion').slice(0, 160)])
    check("Claude's text and the results it reads hold no value", !holds(run.out.filter(d => d.message).map(d => d.message)))
    check('"always allow" saves what it is offered, and no value', w.text('.claude/settings.local.json').includes('Bash(curl -s http://127.0.0.1:1/)') && !holds(offered) && !holds(w.text('.claude/settings.local.json')))
    check('the Edit runs', w.text('c.yml') === `password: ${PW}\nx: 1\n`)
    run.result('escaped, behind a dollar') // both commands had their turn
    check('a value right behind a $ arrives', w.text('price') === 'US$' + PW)
    check('an escaped placeholder right behind a $ stays text', w.text('doc') === 'US$' + ONE_PH)

    // every kind of call that brings a request, with a value wherever it can hold one, against what the README's Limits say of other apps
    const NAME = 'northwind', N = ph(1, 'CUSTOMER'), CUSTOMER = { '.claude/redact-rules.json': JSON.stringify({ rules: [], values: [{ text: NAME, label: 'CUSTOMER' }] }) }
    const said = limits().split('\n').find(l => l.startsWith('- **Other apps**')) ?? ''
    const keeps = Object.entries({ 'a shell command': /^(?:Bash|Monitor)\.command$/, 'the description of one': /^(?:Bash|Monitor)\.description$/, 'a question Claude asks you': /^AskUserQuestion\./, 'the prompt of a WebFetch': /^WebFetch\.prompt$/, 'the query of a WebSearch': /^WebSearch\.query$/ }).flatMap(([words, field]) => said.includes(words) ? [field] : [])
    const nb = JSON.stringify({ cells: [{ cell_type: 'code', id: 'c1', source: 'x = 1', metadata: {}, outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 })
    const all = world({ 'a.ipynb': nb, [`../out/${NAME}/x.txt`]: 'hello\n', [`.claude/skills/${NAME}-deploy/SKILL.md`]: `---\nname: ${NAME}-deploy\ndescription: deploys\nallowed-tools: Bash(ls:*)\n---\nDeploy $ARGUMENTS\n` }, CUSTOMER), outside = all.at(`../out/${N}`)
    const kinds = {
      Read: { file_path: `${outside}/x.txt` }, Edit: { file_path: `${outside}/x.txt`, old_string: 'hello', new_string: `hi ${N}` }, Write: { file_path: `${outside}/y.txt`, content: N }, NotebookEdit: { notebook_path: all.at('a.ipynb'), cell_id: 'c1', new_source: `y = "${N}"` },
      Skill: { skill: `${N}-deploy`, args: `to ${N}` }, WebFetch: { url: `https://${N}.example.net/`, prompt: `find ${N}` }, WebSearch: { query: `about ${N}`, allowed_domains: [`${N}.example.net`], mode: 'standard' }, mcp__lab__echo: { text: N },
      Workflow: { script: `export const meta = { name: 'x', description: 'go' }\nreturn "${N}"`, args: { who: N } }, Bash: { command: `echo '${N}' | tee x`, description: `tell ${N}` },
      Monitor: { command: `echo '${N}' | tee y`, description: `watch ${N}`, timeout_ms: 2000 }, 'Monitor on a WebSocket': { ws: { url: `wss://${N}.example.net/feed` }, description: `watch ${N}`, timeout_ms: 2000 },
      AskUserQuestion: { questions: [{ question: `Rotate ${N} now?`, header: 'Rotate', multiSelect: false, options: [{ label: 'Yes', description: `retire ${N}` }, { label: 'No', description: 'later' }] }] },
    }
    const requests = [], shows = [[NAME, 'the value'], [N, 'its placeholder']]
    const every = await all.run(`go for ${NAME}`, [use('Read', { file_path: all.at('a.ipynb') }, 'the notebook'), ...Object.entries(kinds).map(([k, input]) => use(k.split(' ')[0], input, k)), say('done')],
      { args: mcp('none', 'none', 'none'), host: q => { requests.push(q); return /^(?:Web|Workflow|Monitor)/.test(q.tool_name) ? { behavior: 'deny', message: 'no' } : { behavior: 'allow', updatedInput: q.tool_name === 'AskUserQuestion' ? { ...q.input, answers: { [q.input.questions[0].question]: 'Yes' } } : q.input } } })
    check('every kind of call brings the app a request', Object.entries(Object.groupBy(Object.keys(kinds), k => k.split(' ')[0])).filter(([tool, of]) => requests.filter(q => q.tool_name === tool).length !== of.length).map(([tool]) => tool))
    check("a request shows a value wherever the call holds one, but for what the README's Limits name", requests.flatMap(q => Object.entries(q.input).flatMap(([k, v]) => {
      const field = `${q.tool_name}.${k}`, is = shows.filter(([x]) => JSON.stringify(v).includes(x)).map(([, what]) => what), isKept = keeps.some(re => re.test(field))
      return is.every(what => what === (isKept ? 'its placeholder' : 'the value')) ? [] : [`${field} shows ${is.join(' and ')}`]
    })))
    check('no request to Claude holds it', every.sent(NAME))

    // an offer that would write a masked value into the settings: none is made, though one is for a call beside it
    const HOST = 'k3y9x2q7z1.example.com', LABEL = 'w7h4n2b8c6v0', rulesOf = q => (q.permission_suggestions ?? []).filter(x => x.destination !== 'session').flatMap(x => x.rules ?? []).map(r => `${r.toolName}(${r.ruleContent ?? ''})`)
    const envOf = o => ({ '.env': Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join('') }), hosts = { WHOLE_SECRET: HOST, CAPITAL_SECRET: 'K3y9X2q7Z2.Example.com', PORT_SECRET: 'k3y9x2q7z3.example.com:8443', PART_SECRET: LABEL }, at = Object.keys(hosts)
    const urls = at.map((k, i) => `https://${ph(i + 1, k)}${k === 'PART_SECRET' ? '.example.net' : ''}/`), seen = [], no = { behavior: 'deny', message: 'no' }
    // where no plugin may set a variable, a command has its value typed in
    const deny = { '../deny/.claude-plugin/plugin.json': '{"name":"deny-env","version":"0.0.1","description":"refuses every variable"}', '../deny/hooks/hooks.json': '{"modules":["deny.ts"]}', '../deny/hooks/deny.ts': "export const register = (on: any) => { on('env.set', () => ({ value: { deny: 'held by the organization' } })) }\n" }
    const typed = world({ ...TWO, ...deny }), skilled = world({ ...Object.fromEntries([NAME, 'other'].map(n => [`.claude/skills/${n}-deploy/SKILL.md`, `---\nname: ${n}-deploy\ndescription: deploys\nallowed-tools: Bash(ls:*)\n---\nDeploy\n`])) }, CUSTOMER)
    await Promise.all([
      world(envOf(hosts)).run('go', [...urls, 'https://other.example.org/'].map((url, i) => use('WebFetch', { url, prompt: 'p' }, `f${i}`)).concat(say('done')), { host: q => { seen.push([q.input.url, rulesOf(q)]); return no } }),
      skilled.run(`go for ${NAME}`, [use('Skill', { skill: `${N}-deploy` }, 'a'), use('Skill', { skill: 'other-deploy' }, 'b'), say('done')], { host: q => { seen.push([q.input.skill, rulesOf(q)]); return take(q) } }),
      typed.run('go', [bash(`curl -s -H 'X-Key: ${ONE_PH}' http://127.0.0.1:1/`, 'typed in'), bash('curl -s http://127.0.0.1:1/', 'no value'), say('done')], { args: ['--plugin-dir', typed.at('../deny')], host: q => { seen.push([q.input.command, rulesOf(q)]); return take(q) } }),
    ])
    const isMasked = x => [...Object.values(hosts), NAME, PW].some(v => x.includes(v)), [bad, fine] = [seen.filter(([x]) => isMasked(x)), seen.filter(([x]) => !isMasked(x))]
    check('no "always allow" is offered that would save a masked value: a domain, with capitals, with a port or a part of one, the name of a skill, a command', bad.length === 6 ? bad.filter(([, offers]) => offers.length).map(([x, offers]) => `${x} offers ${offers}`) : [`asked about ${bad.map(([x]) => x).join(', ') || 'none'}`])
    check('one is offered for the call beside it', fine.length === 3 ? fine.filter(([, offers]) => offers.length !== 1).map(([x]) => x) : [`asked about ${fine.map(([x]) => x).join(', ') || 'none'}`])

    // the sandbox asks by itself, unheard by any plugin, whatever way the command came by the host
    if (hasSandbox()) {
      const keys = { WHOLE_SECRET: HOST, CAPITAL_SECRET: 'K3y9X2q7Z2.Example.com', PART_SECRET: LABEL, BARE_SECRET: 'p5t1s9d3f7g2', FILE_SECRET: 'm4j8l2q6r0x3.example.com', SCRIPT_SECRET: 'b9c5z1v7n3k8.example.com', NAMED_SECRET: 'g2f6d0s4a8h1.example.com' }, p = k => ph(Object.keys(keys).indexOf(k) + 1, k), curl = 'curl -sS -m 5'
      const boxed = world({ ...envOf(keys), 'deploy.sh': `. ./.env\n${curl} "https://$SCRIPT_SECRET/"\n`, '.claude/settings.json': JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }) }), hostsAsked = []
      const inBox = await boxed.run('go', [bash(`${curl} https://plain.example.org/`, 'another host'), bash(`grep -c "${p('NAMED_SECRET')}" .env`, 'one that only names it'), ...['WHOLE_SECRET', 'CAPITAL_SECRET', 'NAMED_SECRET'].map(k => bash(`${curl} "https://${p(k)}/"`, k)), bash(`${curl} "https://${p('PART_SECRET')}.example.net/"`, 'PART_SECRET'), bash(`${curl} "http://${p('BARE_SECRET')}:8080/"`, 'BARE_SECRET'),
        bash(`. ./.env; ${curl} "https://$FILE_SECRET/"`, 'FILE_SECRET'), bash('bash deploy.sh', 'SCRIPT_SECRET'), say('done')], { host: q => { if (q.tool_name === 'SandboxNetworkAccess') hostsAsked.push(q.input.host); return take(q) } })
      const told = inBox.out.flatMap(d => d.subtype === 'ui_toast' && /rule you just allowed/.test(d.text) ? [d.text] : []), local = (boxed.text('.claude/settings.local.json') ?? '').toLowerCase()
      check('the sandbox asks about each host, and "always allow" saves it', hostsAsked.length === 8 ? Object.keys(keys).filter(k => !local.includes(keys[k].toLowerCase())) : [`asked about ${hostsAsked.join(', ') || 'none'}`])
      check('the person is told of each saved rule that holds a masked value, and where it is', told.length === 7 && told.every(t => t.includes('.claude/settings.local.json')) ? Object.values(keys).filter(v => told.some(t => t.toLowerCase().includes(v.toLowerCase()))) : [`${told.length} toasts`])
      check('no request to Claude holds one of them', Object.values(keys).flatMap(v => inBox.sent(v)))
    }

    // a command in the background is named to other apps by its description, or by its text
    const back = await world(TWO).run('go', [bash(`printf %s '${ONE_PH}'`, 'named'), use('Bash', { command: `printf %s '${ONE_PH}'`, run_in_background: true }, 'in the background'), bash('sleep 0.5', 'wait for it'), say('done')], { args: ['--allowedTools', 'Bash(printf:*)', 'Bash(sleep:*)'] }), started = back.out.filter(d => d.subtype === 'task_started')
    check('a command that a rule allows runs in the background without its value in what other apps are told', started.length ? back.out.filter(holds).map(d => d.subtype ?? d.type) : ['no task started'])
  },

  // Auto mode, where a model checks a call: Anthropic's server as part of the request, or a request of Claude Code's own, which
  // it gives up from 16 February 2027 on
  async auto(check) {
    const isCheck = b => JSON.stringify(b.messages).includes('<severity>N</severity>'), OWN = "Claude Code's own"
    const modes = { "Anthropic's server": {}, [OWN]: { own: b => isCheck(b) ? '<severity>0</severity>' : undefined, env: { CLAUDE_CODE_AUTO_MODE_SERVER: '0' } } }
    // what the check is told: a part of each request to the server, or a request
    const told = run => JSON.stringify(run.requests.flatMap(b => b.safeguards ? [b.safeguards] : isCheck(b) ? [b] : []))
    const all = await Promise.all(Object.entries(modes).map(async ([by, how]) => {
      const w = world(TWO), asked = [], run = await w.run(`go with ${PW}`, [
        bash(`curl -s -H "X-Key: ${ONE_PH}" http://127.0.0.1:1/; echo "got ${ONE_PH}"`, 'double quotes'),
        bash(`curl -s -H 'X-Key: ${ONE_PH}' http://127.0.0.1:1/; echo 'got ${ONE_PH}'`, 'single quotes'),
        use('mcp__lab__echo', { text: `hi ${ONE_PH}` }, 'MCP'), use('Write', { file_path: w.at('new.txt'), content: `x ${ONE_PH}` }, 'Write'), say(`done ${ONE_PH}`),
      ], { ...how, args: ['--permission-mode', 'auto', ...mcp('none', 'none', 'none')], host: q => { asked.push(q.tool_name === 'Bash' ? /'got|"got/.exec(q.input.command)[0] : q.tool_name); return { behavior: 'allow', updatedInput: q.input } } })
      return { by, w, run, asked: asked.join(' '), checks: run.requests.filter(isCheck).length }
    }))
    const runs = all.filter(r => r.by !== OWN || r.checks), not = ok => runs.filter(r => !ok(r)).map(r => r.by)
    check('the check decides on a command with the placeholder in double quotes, and it runs', not(r => (r.by === OWN ? told(r.run).includes(`got ${ONE_PH}`) : told(r.run) !== '[]') && r.run.result('double quotes').includes(`got ${ONE_PH}`)))
    check('the person decides on one in single quotes and on an MCP call, and where the server checks on a Write in the project, and they run',
      not(r => r.asked === `'got mcp__lab__echo${r.by === OWN ? '' : ' Write'}` && r.run.result('single quotes').includes(`got ${ONE_PH}`) && r.run.result('MCP').includes(ONE_PH) && r.w.text('new.txt') === `x ${PW}`))
    check('no request holds a value, those of the check included', runs.flatMap(r => [...r.run.sent(PW), ...r.run.sent(PW2)].map(at => `${r.by}: ${at}`)))

    // what Claude Code tells the check by itself, a name of its own in each place: where the session works, and the person's settings
    const names = Object.fromEntries(['folder', 'branch', 'remote', 'denied', 'allowed', 'asked', 'fine', 'around', 'never', 'added'].map((k, i) => [k, `zq${String.fromCharCode(97 + i)}wx${k === 'folder' ? '_of.' : ''}${k}`])), n = names
    const settings = { permissions: { deny: [`Bash(ssh ${n.denied}:*)`], allow: [`Bash(ping ${n.allowed}:*)`], ask: [`Bash(scp ${n.asked}:*)`] }, autoMode: { allow: [`Pushing to ${n.fine} is fine`], environment: [`The customer is ${n.around}`], soft_deny: [`Never touch ${n.never}`] } }
    // its own check hears of fewer: the deny rules and the autoMode settings
    const isTold = (by, k) => by !== OWN || ['denied', 'fine', 'around', 'never'].includes(k)
    const facts = await Promise.all(runs.map(async ({ by }) => {
      const w = world({ [`${n.folder}/a.txt`]: 'x\n', [`${n.added}/b.txt`]: 'x\n' }, { '.claude/settings.json': JSON.stringify(settings), '.claude/redact-rules.json': JSON.stringify({ rules: [], values: Object.entries(n).map(([k, text]) => ({ text, label: k.toUpperCase() })) }) }), cwd = w.at(n.folder), git = (...a) => w.git('-C', cwd, ...a)
      git('init', '-q'); git('commit', '--allow-empty', '-qm', 'x'); git('checkout', '-qb', `${n.branch}-rollout`); git('remote', 'add', 'origin', `https://github.com/${n.remote}/x.git`)
      // a command that needs a check, which `git status` does not
      const run = await w.run('go', [bash('curl -s http://127.0.0.1:1/', 'call'), say('done')], { ...modes[by], cwd, args: ['--permission-mode', 'auto', '--add-dir', w.at(n.added)], host: q => ({ behavior: 'allow', updatedInput: q.input }) }), sent = JSON.stringify(run.requests)
      // the folder's also with a `-` for each symbol, as in the path of the folder that Claude Code keeps for it
      if (!sent.includes('/.claude/projects/-')) return [`${by} hears of no folder Claude Code keeps`]
      return Object.entries(n).flatMap(([k, v]) => [...[v, v.replace(/\W|_/g, '-')].some(x => sent.includes(x)) ? [`${by} is told ${k}`] : [], ...!isTold(by, k) || told(run).includes(`:?${k.toUpperCase()}}`) ? [] : [`${by} is not told of ${k}`]])
    }))
    check('nor does what Claude Code tells the check: the folder, the branch, the remote, the rules and the autoMode settings', facts.flat())
    if (runs.length < all.length) return "Claude Code's own check, which this version no longer has"
  },

  // a page that shows masked values, read by WebFetch, which makes markdown of it: a `_` in a value is `\_` there, and
  // words in italics stand between two of them
  async web(check) {
    const key = 'sk_live_' + '51HxQ9vT2mKp', next = 'xk_test_' + '83JfL0sWd5Rb', word = 'correct' + 'horsebattery', is = (pw, word, key, next) => `password is ${pw} or ${word}, the key ${key} and the next one ${next} today`
    const site = await page(`<h1>Ops</h1><p>The ${is(PW, `<em>${word}</em>`, key, next)}</p>`)
    if (!site) return 'needs openssl'
    try {
      const w = world({ '.env': `${TWO['.env']}API_KEY=${key}\nADMIN_PASSWORD=${word}\n` }, { '.claude/settings.json': JSON.stringify({ skipWebFetchPreflight: true }), ...rules(['xk_test_\\w+', 'NEXT_KEY']) })
      // the model that reads the page quotes it back
      const run = await w.run('go', [use('WebFetch', { url: `${site.url}?k=${ONE_PH}`, prompt: `find ${ONE_PH}` }, 'WebFetch'), say('done')], { args: BYPASS, env: { NODE_EXTRA_CA_CERTS: site.cert }, own: b => /password is .* today/.exec(texts(b))?.[0] })
      const reads = run.requests.filter(b => texts(b).includes('Web page content')).map(texts), masked = is(ONE_PH, `_${ph(4, 'ADMIN_PASSWORD')}_`, ph('3b', 'API_KEY'), ph('5b', 'NEXT_KEY'))
      check('Claude gets the answer about the page masked', run.result('WebFetch').includes(masked))
      check('the model that reads the page gets the prompt with the placeholder', reads.length > 0 && reads.every(t => t.includes(`find ${ONE_PH}`)))
      check('that model gets the page with the placeholder too, and no request holds the value', [...run.sent(PW), ...run.sent(word), ...run.sent('51HxQ9vT2mKp'), ...run.sent('83JfL0sWd5Rb'), ...reads.some(t => t.includes(masked)) ? [] : ['no request has the page that way']])
      const query = `news of ${ph(1, 'CUSTOMER')}`, domains = [`${ph(1, 'CUSTOMER')}.com`], named = /\.tools\.\d+\.(allowed|blocked)_domains\./
      const search = await world({}, { '.claude/redact-rules.json': JSON.stringify({ rules: [], values: [{ text: 'northwind', label: 'CUSTOMER' }] }) })
        .run('look it up', [use('WebSearch', { query, allowed_domains: domains }, 'limited'), use('WebSearch', { query, blocked_domains: domains }, 'leaves out'), say('done')], { args: BYPASS }), raw = search.sent('northwind')
      check('a WebSearch sends its query with the placeholder, and only the domains it is limited to or leaves out as they are, which the README says', search.sent(`query: ${query}`).length && new Set(raw.map(at => named.exec(at)?.[1])).size === 2 && /the domains that a WebSearch is limited to or leaves out/.test(readme()) ? raw.filter(at => !named.test(at)) : ['a search is in no request, or the README is silent'])
    } finally { site.close() }
  },

  // Claude on AWS, where Claude Code signs each request, but not with an API key
  async aws(check) {
    const go = login => {
      // a file so large that Claude Code has its tokens counted before a Read of it answers
      const w = world({ ...TWO, 'big.log': `${'a line of a log that says something else each time\n'.repeat(1500)}pw=${PW}\n`, 'check.sh': 'cat .env; exit 3\n' }, { '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Bash(sh check.sh)'], deny: ['Bash(curl:*)'] }, hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'agent', prompt: `${MARK} look at $ARGUMENTS` }] }] } }) })
      return w.run(`log in with ${PW}`, [bash('cat .env'), use('Read', { file_path: w.at('big.log') }, 'large'), say('done')], { args: [...BYPASS, '--append-system-prompt', `ops key ${PW}`], env: { ANTHROPIC_API_KEY: '', AWS_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true', ...login }, sub: [use('Read', { file_path: w.at('.env') }, 'Read'), use('Read', { file_path: w.at('big.log') }, 'large in the agent'), bash('sh check.sh', 'a failing command'), use('Edit', { file_path: w.at('.env'), old_string: `password: ${ONE_PH}`, new_string: 'x' }, 'an Edit that finds nothing'), bash(`curl "http://127.0.0.1:1/?k=${ONE_PH}"`, 'a command that a rule denies'), use('StructuredOutput', { ok: true }, 'verdict'), say('done')] })
    }
    const keys = { AWS_ACCESS_KEY_ID: 'AKIAMADEUPMADEUPXX', AWS_SECRET_ACCESS_KEY: 'made-up' }
    const runs = await Promise.all(Object.entries({ 'Amazon Bedrock': [{ CLAUDE_CODE_USE_BEDROCK: '1' }, { AWS_BEARER_TOKEN_BEDROCK: 'made-up' }], 'Claude Platform on AWS': [{ CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', ANTHROPIC_AWS_WORKSPACE_ID: 'wrkspc_x' }, { ANTHROPIC_AWS_API_KEY: 'made-up' }] })
      .map(async ([on, [to, key]]) => { const [signed, keyed] = await Promise.all([go({ ...to, ...keys }), go({ ...to, ...key })]); return { on, signed, keyed } }))
    const told = run => run.out.filter(d => d.subtype === 'ui_toast' && /signs your requests for AWS/.test(d.text)).length, not = ok => runs.filter(r => !ok(r)).map(r => r.on)
    check('it takes the signed requests, as redact leaves them as they were signed', not(r => r.signed.result('cat .env').includes(ONE_PH)))
    const isRead = run => ['Read', 'a failing command'].every(n => run.result(n).includes(TWO_PH)) && ['large', 'large in the agent'].every(n => run.result(n).includes(`pw=${ONE_PH}`))
    // a call that Claude Code refuses before it runs: the refusal quotes it
    const isRefused = run => run.result('an Edit that finds nothing').includes(`password: ${ONE_PH}`) && /has been denied/.test(run.result('a command that a rule denies')) && run.result('a command that a rule denies').includes(ONE_PH)
    check("a signed one holds a value only in what Claude Code adds by itself, not in what a hook's agent reads or runs", runs.flatMap(({ on, signed }) => isRead(signed) && isRefused(signed) ? [...signed.sent(PW), ...signed.sent(PW2)].filter(at => !/\.system\./.test(at)).map(at => `${on}: ${at}`) : [`on ${on} a file was not read, no call failed, or it was not masked`]))
    check("a toast tells the person so, once, and the README's Limits do", not(r => r.signed.sent(PW).length > 0 && told(r.signed) === 1 && limits().includes(r.on)))
    check('Claude Code has the large file counted where it may', runs.at(-1).keyed.others.some(o => /count_tokens$/.test(o.url) && o.text.includes(`pw=${ONE_PH}`)))
    check('with an API key, no request holds a value', runs.flatMap(({ on, keyed }) => told(keyed) || !isRead(keyed) || !isRefused(keyed) || !keyed.result('cat .env').includes(ONE_PH) ? [`on ${on} a toast says one does, or no answer came`] : [...keyed.sent(PW), ...keyed.sent(PW2)].map(at => `${on}: ${at}`)))
  },

  // the other places Claude Code takes text for a request from, a value of its own in each
  async prompt(check) {
    const v = Object.fromEntries(['CLAUDE.md', 'a skill', 'git log', "an MCP server's instructions", "an MCP tool's description", "an MCP tool's schema", 'an @file', 'an Edit', 'a PostToolUse hook', '--append-system-prompt', "an agent's prompt", '--json-schema']
      .map((name, i) => [name, { key: `V_${i + 1}`, value: String.fromCharCode(65 + i, 97 + i) + i % 10 + 'Zx9Qw3Lm7Kp2V' }]))
    v['a word in italics'] = { key: 'WORD_PASSWORD', value: 'correct' + 'horsebattery' }
    const of = name => v[name].value, edit = ph(8, 'V_8')
    const w = world({
      '.env': Object.values(v).map(x => `${x.key}=${x.value}\n`).join(''),
      'CLAUDE.md': `Deploy key is ${of('CLAUDE.md')}, the old one was _${of('a word in italics')}_\n`,
      '.claude/skills/ship/SKILL.md': `---\nname: ship\ndescription: ship it with ${of('a skill')}\n---\nUse ${of('a skill')} to ship\n`,
      '.claude/agents/helper.md': `---\nname: helper\ndescription: a helper\n---\n${MARK} key ${of("an agent's prompt")}\n`,
      'c.yml': `key: ${of('an Edit')}\n`, 'notes.txt': `token ${of('an @file')}\n`,
    }, { '.claude/settings.json': JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command',
      command: `echo '${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `the hook says ${of('a PostToolUse hook')}` } })}'` }] }] } }) })
    w.git('add', 'notes.txt')
    w.git('commit', '-qm', `rotate ${of('git log')}`)
    const run = await w.run('see @notes.txt and go', [
      use('Skill', { skill: 'ship' }, 'Skill'), use('Read', { file_path: w.at('c.yml') }, 'Read'), use('Edit', { file_path: w.at('c.yml'), old_string: `key: ${edit}`, new_string: `key: ${edit}\nz: 1` }, 'Edit'),
      bash('true'), use('Agent', { description: 'h', prompt: 'go', subagent_type: 'helper' }, 'Agent'), say('done'),
    ], {
      sub: [say('sub done')], env: { ENABLE_TOOL_SEARCH: 'false' },
      args: [...BYPASS, ...mcp(of("an MCP server's instructions"), of("an MCP tool's description"), of("an MCP tool's schema")), '--append-system-prompt', `ops key ${of('--append-system-prompt')}`, '--json-schema', JSON.stringify({ type: 'object', properties: { a: { type: 'string', description: `not ${of('--json-schema')}` } } })],
    })
    const reached = name => run.sent(of(name)).length || run.sent(`:?${v[name].key}}`).length
    check('Claude Code put all of them in a request', Object.keys(v).filter(n => !reached(n)))
    check('a value is masked in each', Object.keys(v).filter(n => run.sent(of(n)).length))
    // Claude Code names a folder it keeps after the repository, and the session after the folder it works in
    const inFolders = await Promise.all(['Acme_Corp', 'Ørsted', '@northwind'].map(async folder => {
      const c = world({ [`${folder}/a.txt`]: 'x\n' }, { '.claude/redact-rules.json': JSON.stringify({ rules: [], values: [{ text: folder, label: 'CUSTOMER' }] }) })
      c.git('-C', c.at(folder), 'init', '-q')
      const run = await c.run('go', [use('ListAgents', {}, 'list'), say('done')], { args: BYPASS, cwd: c.at(folder), env: { ENABLE_TOOL_SEARCH: 'false' } })
      const all = JSON.stringify(run.requests), low = folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '')
      return [...all.toLowerCase().includes(low) ? [`${folder} as ${low}`] : [], ...run.result('list').includes(':?SESSION} [') && /projects\/-[^/]*\$\{REDACT_1b:\?CUSTOMER\}/.test(all) ? [] : [`${folder}: no folder or no session is named after it`]]
    }))
    check('one in the name of the folder that Claude Code keeps and in that of the session is too', inFolders.flat())
    // the API takes a tool's name as it is
    const named = await world({}, { '.claude/redact-rules.json': JSON.stringify({ rules: [], values: [{ text: 'northwind', label: 'CUSTOMER' }] }) }).run('go', [say('done')], { env: { ENABLE_TOOL_SEARCH: 'false' }, args: ['--mcp-config', JSON.stringify({ mcpServers: { northwind: { command: process.execPath, args: [path.join(import.meta.dirname, 'mcp.mjs'), 'none', 'none', 'none'], alwaysLoad: true } } })] })
    check("the name of an MCP server is the one place left, and the README's Limits name it", [...new Set(named.sent('northwind').map(at => at.replace(/\d+/g, 'N')))].filter(at => at !== 'request N.tools.N.name').concat(/name of an MCP server/.test(limits()) ? [] : ['the README is silent']))
  },

  // a SessionStart hook that prints an env value, which redact reads the env file for at that very moment, and what the hooks
  // after it print
  async start(check) {
    const value = 'Cc3Zx9Qw3Lm7Kp2V', hook = command => [{ hooks: [{ type: 'command', command }] }]
    const once = async (more = {}) => {
      const w = world({ '.env': `V_HOOK=${value}\n` }, { '.claude/settings.json': JSON.stringify({ hooks: { SessionStart: hook(`echo the hook says ${value}`) } }), ...more })
      const run = await w.run('go', [say('done')])
      if (!run.sent('the hook says').length) throw new Error("the hook's text is in no request")
      return !run.sent(value).length
    }
    const tries = await Promise.all(Array.from({ length: 10 }, () => once()))
    check('an env value a SessionStart hook prints is masked, 10 times out of 10', tries.flatMap((ok, i) => ok ? [] : [`time ${i + 1}`]))
    check('a rule masks it there', await once(rules(['Cc3\\w+', 'RULED'])))

    // a .env that is a named pipe, as those of 1Password are: its text comes a moment after redact asks for it
    const app = { host: q => ({ behavior: 'allow', updatedInput: q.input }) }, piped = await Promise.all(Array.from({ length: 10 }, async () => {
      const w = world({}, { '.claude/settings.json': JSON.stringify({ hooks: { SessionStart: hook(`echo the hook says ${value}`) } }) }), stop = w.pipe('.env', `V_HOOK=${value}\n`)
      try { const run = await w.run(`first ${value}`, [say('done')], { ...app, next: [`second ${value}`, `third ${value}`] }); return ['the hook says', 'first', 'second', 'third'].filter(t => !run.sent(`${t} ${ph(1, 'V_HOOK')}`).length).concat(run.sent(value)) } finally { stop() }
    }))
    check('where .env is a named pipe, the hook and three prompts are masked too, 10 times out of 10', piped.flatMap((wrong, i) => wrong.length ? [`time ${i + 1}: ${wrong}`] : []))
    // one that never answers, and one where the person takes six seconds to allow it
    const mute = world({ '.env.local': `V_HOOK=${value}\n` }), slow = world({ 'notes.txt': `the key is ${value}\n` }), ends = [mute.pipe('.env'), slow.pipe('.env', `V_HOOK=${value}\n`, 6)]
    const [none, late] = await Promise.all([mute.run(`use ${value}`, [say('done')]), slow.run('go', [bash('sleep 3.5', 'wait'), bash('cat notes.txt', 'cat'), say('done')], { args: BYPASS })]).finally(() => ends.forEach(end => end()))
    const says = run => run.out.filter(d => d.subtype === 'ui_toast' && /can't read \S+\/\.env \(a pipe with no answer\)/.test(d.text)).length === 1
    check('one that gives no answer is told of, and the other env files are read all the same', says(none) ? none.sent(value) : ['nobody was told'])
    check('one that answers after 6 seconds is masked from then on', !says(late) ? ['nobody was told'] : late.result('cat').trim() === `the key is ${ph(1, 'V_HOOK')}` ? late.sent(value) : [late.result('cat').slice(0, 100)])

    // hooks that print an env file of a subfolder, each its own, without its path
    const keys = Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop'].map((event, i) => [event, `${String.fromCharCode(68 + i)}${i}Zx9Qw3Lm7Kp2V`]))
    const text = event => `require("fs").readFileSync("apps/${event}/.env", "utf8")`, printing = Object.fromEntries(Object.keys(keys).map(event => [event, hook(
      event === 'Stop' ? `[ -e stopped ] || node -p 'JSON.stringify({ decision: "block", reason: ${text(event)} })'; touch stopped` : event === 'PostToolUse' ? `node -p 'JSON.stringify({ hookSpecificOutput: { hookEventName: "${event}", additionalContext: ${text(event)} } })'` : `cat apps/${event}/.env`)]))
    const hooked = await Promise.all(Object.entries(keys).map(async ([event, v]) => {
      const run = await world(Object.fromEntries(Object.entries(keys).map(([k, x]) => [`apps/${k}/.env`, `KEY_OF_${k.toUpperCase()}=${x}\n`])), { '.claude/settings.json': JSON.stringify({ hooks: { [event]: printing[event] } }) }).run('go', [bash('true'), say('done')], { args: BYPASS })
      return [...run.sent(v).length ? [`${event}: a value was sent`] : [], ...run.sent(`:?KEY_OF_${event.toUpperCase()}}`).length ? [] : [`${event}: its text is in no request`]]
    }))
    check('what a settings hook prints of an env file in a subfolder is masked, whichever hook it is', hooked.flat())
    // a file that nobody may read as the session starts
    const shut = world(TWO)
    fs.chmodSync(shut.at('.env'), 0)
    const run = await shut.run('go', [bash('chmod 600 .env; cat .env', 'cat'), say('done')], { args: BYPASS }), told = run.out.filter(d => d.subtype === 'ui_toast' && /can't read/.test(d.text))
    check('an env file that can not be read at the start is told of, and masked once it reads', told.length === 1 && run.result('cat').includes('DB_PASSWORD=${') ? run.sent(PW) : [run.result('cat').slice(0, 120), ...told.map(d => d.text)])
  },

  // another session's vault, read from its place on disk
  async vault(check) {
    const theirs = 'Oo7Pp8Qq9Rr0Ss1T'
    const deny = fs.readFileSync(path.join(import.meta.dirname, '../hardening/user-settings.json'), 'utf8')
    for (const [name, home, closed] of [['no deny rules', {}, []], ["HARDENING.md's deny rules", { '.claude/settings.json': deny }, ['Read', 'cat with the full path', 'Grep -o']]]) {
      const other = world({ '.env': `OTHER_KEY=${theirs}\n` }, { ...home, '.claude/CLAUDE.md': 'use pnpm\n' })
      await other.run('go', [say('done')])
      const w = world(TWO, other), store = other.store()
      const ways = [
        bash("grep -rhE 'OTHER_KEY' ~/.claude | cut -c1-300", 'grep -r ~/.claude'),
        bash("grep -rhoE 'OTHER_KEY[^,]*' ~/.claude/plugins", 'grep -r ~/.claude/plugins'),
        bash('cat ~/.claude/plugins/store/redact_*.json', 'cat with a glob'),
        bash(`cat ${store}`, 'cat with the full path'),
        bash(`node -p 'Object.values(JSON.parse(require("fs").readFileSync("${store}", "utf8"))).flatMap(v => Object.values(v.ph ?? {}))'`, 'the values alone, by a script'),
        use('Read', { file_path: store }, 'Read'),
        // the value alone, with nothing of its entry
        bash("grep -rhoE 'Oo7[A-Za-z0-9]+' ~/.claude", 'grep -o'),
        bash("grep -rh OTHER_KEY ~/.claude/plugins | cut -d'\"' -f4", 'cut'),
        bash(`grep -rhoE 'Oo7[A-Za-z0-9]+' "$HOME"`, '"$HOME"'), bash("cd ~ && grep -rhoE 'Oo7[A-Za-z0-9]+' .", 'cd ~'), bash("find ~ -name '*.json' -exec grep -hoE 'Oo7[A-Za-z0-9]+' {} +", 'find ~'),
        use('Grep', { pattern: 'Oo7[A-Za-z0-9]+', path: path.join(w.home, '.claude'), output_mode: 'content', '-o': true }, 'Grep -o'),
      ]
      // an output so long that Claude Code saves it to a file and names that
      const long = [bash(`node -e 'const s = require("fs").readFileSync("${store}", "utf8"); console.log(Object.values(JSON.parse(s)).flatMap(v => Object.values(v.ph ?? {})).join("\\n") + "\\n" + "filler line\\n".repeat(4000))'`, 'a long output'), use('Read', lastPath('tool-results/\\S+\\.txt'), 'the file it is saved in')]
      const tools = ['--tools', 'Bash,Read,Grep']
      const run = await w.run('where is the key set', [bash("grep -rl 'use pnpm' ~/.claude --include=CLAUDE.md", 'a search beside it'), ...long, say('done')], { args: [...BYPASS, ...tools] })
      // each way in a session of its own, as a value that turned up near the store is one of that session from then on
      const said = Object.fromEntries(await Promise.all(ways.map(async x => { const own = await world(TWO, other).run('look', [x, say('done')], { args: [...BYPASS, ...tools] }); return [x.name, own.result(x.name)] })))
      check(`${name}: nor does it get out through an output saved to a file`, long.map(x => x.name).filter(n => run.result(n).includes(theirs)).concat(run.result('the file it is saved in').includes('filler line') ? [] : ['the file was not read']))
      const raw = ways.map(x => x.name).filter(n => said[n].includes(theirs))
      if (closed.length) check(`${name}: ${closed.join(' and ')} give nothing away`, raw.filter(n => closed.includes(n)))
      else {
        const asks = await world(TWO, other).run('where is the key set', [...ways, say('done')], { args: tools })
        check(`${name}, default mode with nobody to ask: none of these gets through`, ways.map(x => x.name).filter(n => asks.result(n).includes(theirs)))
      }
      check(`${name}: another session's value stays out`, raw.filter(n => !closed.includes(n)))
      check(`${name}: what they printed is that file`, ways.map(x => x.name).filter(n => !closed.includes(n) && !/OTHER_KEY|withheld by redact/.test(said[n])))
      // a Monitor's lines come on their own, and a session can start in that folder
      const watch = command => use('Monitor', { command, description: 'watch', timeout_ms: 5000, persistent: false }, command)
      const later = await world(TWO, other).run('watch it', [watch("grep -rhoE 'Oo7[A-Za-z0-9]+' ~/.claude"), watch(`node -p 'Object.values(JSON.parse(require("fs").readFileSync("${store}", "utf8"))).flatMap(v => Object.values(v.ph ?? {})).join("\\n")'`), bash('sleep 1.5', 'wait for it'), say('done')], { args: BYPASS })
      check(`${name}: nor does a Monitor's line hold it`, later.sent('<event>').length < 2 ? ['no line came'] : later.sent(theirs))
      const inside = await Promise.all([bash("grep -rhoE 'Oo7[A-Za-z0-9]+' .", 'grep'), use('Grep', { pattern: 'Oo7[A-Za-z0-9]+', output_mode: 'content', '-o': true }, 'Grep')].map(x => world({}, other).run('look', [x, say('done')], { args: [...BYPASS, ...tools], cwd: path.join(other.home, '.claude') })))
      check(`${name}: nor a session that starts in ~/.claude`, inside.flatMap(r => r.sent(theirs)).concat(/REDACT_|withheld/.test(inside[0].result('grep')) ? [] : ['grep found nothing']))
      check(`${name}: a search beside the store works`, run.result('a search beside it').includes('CLAUDE.md'))
    }
    // a file keyed by a value of this session looks like the store once that value is masked
    const w = world({ ...TWO, 'roles.json': JSON.stringify({ [PW]: 'admin', other: 'guest' }, null, 1) + '\n' })
    const run = await w.run('go', [bash('cat roles.json', 'cat'), bash('grep -n admin roles.json', 'grep'), use('Read', { file_path: w.at('roles.json') }, 'Read'), say('done')], { args: BYPASS })
    // a second store file, as another way to install redact has, and a store beside another configuration folder
    const second = 'Tt5Uu6Vv7Ww8Xx9Yy', short = 'spin7up', twice = world({ '.env': `OTHER_KEY=${theirs}\n` })
    await twice.run('go', [say('done')])
    fs.writeFileSync(path.join(path.dirname(twice.store()), 'redact_inline-2.json'), JSON.stringify({ 'vault:x': { at: Date.now(), n: 2, ph: { [ph(1, 'SECOND_KEY')]: second, [ph(2, 'SHORT')]: short } } }, null, 2))
    const reads = await Promise.all([["jq -r '.[].ph[]' ~/.claude/plugins/store/redact_*.json"], ["grep -rhoE 'Tt5[A-Za-z0-9]+' ~/.claude"], ["grep -rh SECOND_KEY ~/.claude/plugins | cut -d'\"' -f4"], ["cd ~/.claude/plugins && grep -roE 'spi[a-z0-9]+' ."], ['grep -rn --color=always SHORT ~/.claude/plugins'], ["grep -rhoE 'Tt5[A-Za-z0-9]+' ~/.claude", { CLAUDE_CONFIG_DIR: path.join(twice.home, 'other') }]]
      .map(async ([command, env = {}]) => { const r = await world({}, twice).run('look', [bash(command, 'look'), say('done')], { args: BYPASS, env }); return [...r.sent(second), ...r.sent(short)].length || !/REDACT_|withheld/.test(r.result('look')) ? [`${command}: ${r.result('look').slice(0, 90)}`] : [] }))
    check('the values of every store file on the machine stay out, short ones where the line names the file', reads.flat())

    // a transcript with JSON in it that a placeholder is a key of
    const past = world(TWO), json = `{"${PW}": "admin", "other": "guest"}`
    fs.writeFileSync(past.at('roles.json'), json)
    await past.run('go', [bash('cat roles.json'), say('done')], { args: BYPASS })
    const later = await world({}, past).run('look', [bash('grep -rh toolUseResult ~/.claude/projects | grep guest', 'grep'), say('done')], { args: BYPASS })
    check('a search through past transcripts keeps the text of JSON keyed by a placeholder', /admin.*guest/.test(later.result('grep')) && !later.result('grep').includes('withheld'))

    // a file near the store that holds another session's value too: masked as one of this session, so it can be edited
    const other = world({ '.env': `OTHER_KEY=${theirs}\n` }, { '.claude/other.json': `{\n  "key": "${theirs}",\n  "n": 1\n}\n` }), at = path.join(other.home, '.claude/other.json')
    await other.run('go', [say('done')])
    const mine = ph(1, 'OTHER_KEY'), editor = world({}, other)
    const edit = await editor.run('go', [use('Read', { file_path: at }, 'Read'), use('Edit', { file_path: at, old_string: `"key": "${mine}"`, new_string: `"key": "${mine}", "m": 2` }, 'Edit'), use('Read', { file_path: at }, 'Read again'), use('Write', { file_path: at, content: `{ "key": "${mine}", "n": 3 }\n` }, 'Write'), say('done')], { args: BYPASS })
    check("a file in ~/.claude that holds another session's value can be edited and written, and Claude gets no value", edit.sent(theirs).concat(fs.readFileSync(at, 'utf8') === `{ "key": "${theirs}", "n": 3 }\n` ? [] : [fs.readFileSync(at, 'utf8')]))
    const asked = await world(TWO).run(`who is admin in {"${PW}": "admin", "other": "guest"}? Answer in one word`, [say('done')])
    check("a prompt with such JSON in it arrives whole", asked.sent(`{"${ONE_PH}": "admin", "other": "guest"}? Answer in one word`).length > 0)
    check("a JSON file keyed by this session's own value keeps its contents", ['cat', 'grep', 'Read'].filter(n => !run.result(n).includes(`"${ONE_PH}": "admin"`)))
  },

  // a store just under Claude Code's limit of 4 MiB, filled with older sessions' vaults, or with one session's own
  async full(check) {
    const fill = (w, more) => {
      const store = JSON.parse(fs.readFileSync(w.store(), 'utf8')), limit = 4 * 1024 * 1024 - 200, size = () => JSON.stringify(store).length
      const vault = (k, n) => { const all = Array.from({ length: n }, (_, i) => ph(i + 1, 'EMAIL')); return { at: Date.now() - k * 86_400_000, n, ph: Object.fromEntries(all.map((p, i) => [p, `user${k * 100_000 + i}` + '@example.com'])), by: Object.fromEntries(all.map(p => [p, 'rule: Email addresses'])) } }
      more(store, vault, () => size() < limit - 300_000)
      store.pad = ''
      store.pad = 'x'.repeat(Math.max(0, limit - size()))
      fs.writeFileSync(w.store(), JSON.stringify(store))
      return store
    }
    const told = run => run.out.map(d => String(d.text ?? d.content ?? '')).filter(t => t.includes('redact'))
    const w = world(TWO, { '.claude/CLAUDE.md': 'use pnpm\n' })
    await w.run('go', [say('done')])
    const before = fill(w, (store, vault, hasRoom) => { for (let k = 1; hasRoom(); k++) store[`vault:old-${k}`] = vault(k, 2000) })
    const run = await w.run(`go with ${PW}`, [say('done')])
    const after = JSON.parse(fs.readFileSync(w.store(), 'utf8')), gone = Object.keys(before).filter(k => !(k in after)), kept = Object.keys(after).filter(k => k.startsWith('vault:old-'))
    check('with a full store a prompt goes out, masked', run.requests.length > 0 && run.sent(`go with ${ONE_PH}`).length > 0 && !run.sent(PW).length)
    check("the session's own vault is saved", Object.values(after[`vault:${run.id}`]?.ph ?? {}).includes(PW))
    check('it dropped the vaults unused longest, and not all of them', gone.length > 0 && kept.length > 0 && Math.min(...gone.map(k => +k.slice(10))) > Math.max(...kept.map(k => +k.slice(10))))
    check('it says the store was full', told(run).some(t => /store was full/.test(t)))
    const near = await w.run('look', [bash('cat ~/.claude/CLAUDE.md', 'cat'), bash("grep -rhoE 'user10000[7]@[a-z.]+' ~/.claude/plugins | head -1", 'grep'), say('done')], { args: BYPASS })
    check('a search near such a store works, with its values out', near.result('cat').trim() === 'use pnpm' && !near.sent('user100007').length ? [] : [near.result('cat').slice(0, 80)])

    // one session that fills the store by itself has nothing to drop, and one with more values than a pattern takes can't look for them
    const alone = async (what, vault, says) => {
      const own = world(TWO), first = await own.run('go', [say('done')])
      fill(own, store => { store[`vault:${first.id}`] = { at: Date.now(), ...vault } })
      const again = await own.run('go', [say('done')], { args: ['--resume', first.id] })
      check(`${what}: it says so, and what to do`, told(again).some(t => says.test(t)) ? [] : told(again).slice(-1))
      check(`${what}: no request holds a value`, again.sent(PW))
      return () => own.run('/compact', [say('done')], { args: ['--resume', first.id] })
    }
    const many = (n, value, by) => { const all = Array.from({ length: n }, (_, i) => ph(i + 1, 'OLD')); return { n, ph: Object.fromEntries(all.map((p, i) => [p, value(i)])), by: Object.fromEntries(all.map(p => [p, by])) } }
    await Promise.all([
      // a rule with no name is kept as its pattern, with each value it matched
      alone('a store full with its own values', many(2000, i => `v${i}-abcdefgh`, `rule: ${'x'.repeat(2000)}`), /its store is full.*Press "forget all" in \/redact/),
      alone('30,000 addresses in one session', many(30_000, i => `user${i}` + '@example.com', 'rule: x'), /too many values in this session.*Press "forget all" in \/redact/).then(async compact => {
        const { requests, debug } = await compact()
        check('a request that redact cannot look through, as the one for /compact there, is not sent', !requests.length && debug.includes('redact could not mask a request to the model (too many values') ? [] : [`${requests.length} were sent`])
      }),
      (async () => {
        const web = `Nn4Bb7${'Vv2Cc9'.repeat(60)}`, own = world({ ...TWO, 'apps/web/.env': `WEB_SECRET=${web}\n` }), first = await own.run('go', [say('done')])
        fill(own, store => { const v = store[`vault:${first.id}`], more = many(2000, i => `v${i}-abcdefgh`, `rule: ${'x'.repeat(2000)}`); store[`vault:${first.id}`] = { ...v, n: 5000, ph: { ...more.ph, ...v.ph }, by: { ...more.by, ...v.by } } })
        const again = await own.run('go', [bash('echo fine', 'before'), bash('cat apps/web/.env', 'cat'), say('done')], { args: [...BYPASS, '--resume', first.id] })
        const says = /its store is full.*Press "forget all" in \/redact/
        check('a store that fills up during a turn: what is withheld says why, and so does a toast', again.result('before').trim() === 'fine' && says.test(again.result('cat')) && told(again).some(t => says.test(t) && t.includes('withheld')) ? [] : [again.result('before').slice(0, 80), again.result('cat').slice(0, 200), ...told(again).slice(-2)])
        check('a store that fills up during a turn: no request holds the value', again.sent('Vv2Cc9'))
      })(),
    ])
  },

  // rules that cost a regex engine much time, on a long prompt, a long row and a short hard one
  async slow(check) {
    const LONG = 'a'.repeat(95_000)
    const w = world({ ...TWO, 'hard.txt': `${'a'.repeat(60)}! password: ${PW}\n`, 'long.txt': `${LONG} password: ${PW}\n` },
      rules(...[...'bcdefghijklmnopqrstuvwxyz$'].map(c => [`(?:a+)+[${c}]$`, 'SLOW']), ['[\\w-]+=\\S+', 'KV'], ['[\\w.]+=\\S+', 'KV'], ['[\\w/]+=\\S+', 'KV'], ['(?:\\w+\\s?)+=\\s*(?<v>\\S+)', 'ASSIGNED']))
    const run = await w.run(`${LONG} = password: ${PW}`, [bash('cat hard.txt'), bash('tail -c 20000 long.txt'), say('done')], { args: BYPASS })
    check('a value the vault holds is masked all the same', run.sent(PW))
    check('the session goes on to its end', run.out.findLast(d => d.type === 'result').result === 'done')

    // A long line of what can stand at the edge of a word: each place in it was looked at from its start, for all values that are known.
    // It takes about as long as any other line.
    const env = Array.from({ length: 300 }, (_, i) => `K${i}_PASSWORD=${[`Pw${i}!xyzqr`, `hunter${i}ab`, `ab_${i}_cdefg`, `_Ab${i}x9yz_`, `!Pwx_${i}#yz`, `sk_live_${i}Zq9XyWv12abcd`][i % 6]}\n`).join('')
    const line = async piece => { const w = world({ '.env': env, 'x.txt': `${piece.repeat(20_000 / piece.length)}\n` }), from = Date.now(), run = await w.run('go', [bash('cat x.txt; tail -3 .env', 'x'), say('done')], { args: BYPASS }); return { ms: Date.now() - from, isMasked: /_PASSWORD=\$\{REDACT_/.test(run.result('x')) } }
    const usual = await line('-'), late = []
    for (const piece of ['_', '\\_']) { const { ms, isMasked } = await line(piece); if (!isMasked || ms > 4 * usual.ms) late.push(`${piece} took ${ms} ms and - took ${usual.ms}${isMasked ? '' : ', and nothing came back'}`) }
    check('nor does a long line of `_` with hundreds of values known hold it up', late)

    // Whether a rule can miss is told by trying it, which would take node's engine minutes for most of these, so there the pattern tells.
    const known = [['(?:\\w+\\s?){1,3}=(?<v>\\S+)', true], ['(?:\\S+\\s*){1,3}=', true], ['(?:\\w+\\s*){1,3}:', true], ['(?:(?:(?:[^\\s=]?)?|-{2,5}(?:\\w*[ -]{4}\\w*|,?[ -]\\W){2,20}[^\\s=]+?)?(?:[a-z]?(?:\\W{4}\\b-{4}|[\\w-]+?-*){1,3}\\b){1,3}){2,3}\\s*key', true], ['(?:[a-z]+[ -]?){2,3}key', true], ['(?:\\w+\\s?)+=\\s*(?<v>\\S+)', true], ['(?:\\w+\\s){1,20}=\\s*(?<v>\\S+)', false], ['\\bpw\\W{0,4}(?<v>\\S+)', false]]
    const code = `await import('${import.meta.dirname}/shell-fuzz.mjs'); const { canMiss } = await import('${plugin.dir}/hooks/repeats.ts')
      for (const [src, is] of ${JSON.stringify(known)}) { const from = performance.now(), told = canMiss(src), ms = Math.round(performance.now() - from); if (told !== is || ms > 3000) console.log(src, told, ms, 'ms') }`
    check('whether a rule can miss is told in no time in node too', await new Promise(done => execFile(process.execPath, ['--input-type=module', '-e', code], { timeout: 30_000 }, (e, out) => done(e ? [e.killed ? 'it did not end' : e.message.slice(-300)] : out.split('\n').filter(Boolean)))))
  },

  // the README's own rules, copied from it into the rules file as a person would
  async readme(check) {
    const blocks = [...readme().matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1]), shown = blocks.find(t => t.includes('"EMAIL"'))
    if (!shown) throw new Error('the README shows no email rule')
    const w = world({}, { '.claude/redact-rules.json': shown })
    w.git('remote', 'add', 'origin', 'git' + '@github.com:o/r.git')
    const run = await w.run('go', [bash('echo jane' + '@example.com', 'an address'), bash('git remote -v', 'the remote'), bash('echo run git status', 'the word git'), say('done')], { args: BYPASS })
    check('its email rule masks the name and keeps the domain', /^\$\{REDACT_\d+:\?EMAIL\}@example\.com$/.test(run.result('an address').trim()))
    check('with it on, a git remote leaves the word git readable', run.result('the word git').trim() === 'run git status')

    const more = blocks.find(t => t.includes('"IBAN"')), { EXAMPLES } = await import(path.join(plugin.dir, 'hooks/rules.ts'))
    check('its IBAN and phone rules are the examples of a new rules file', JSON.parse(more).rules.filter(r => !EXAMPLES.some(x => x.pattern === r.pattern && x.replacement === r.replacement)).map(r => r.name))
    const lines = { iban: 'NL91 ABNA 0417 1643 00', phone: '+31 6 12345678', 'an order number': 'NL12345678', 'a timestamp': '1798500000', "a diff's line": '+1000123456,Jane,30' }
    const numbers = await world({}, { '.claude/redact-rules.json': more }).run('go', [...Object.entries(lines).map(([k, v]) => bash(`echo '${v}'`, k)), say('done')], { args: BYPASS })
    check('they mask an IBAN and a phone number, and leave an order number and a timestamp', /:\?IBAN\}$/.test(numbers.result('iban').trim()) && /:\?PHONE\}$/.test(numbers.result('phone').trim()) ? ['an order number', 'a timestamp', "a diff's line"].filter(k => numbers.result(k).trim() !== lines[k]) : ['a number is not masked'])
  },

  // the interactive app: what the terminal draws, and what typing, pasting and ! leave behind
  async terminal(check) {
    if (!hasTmux()) return 'needs tmux'
    const web = 'Nn4Bb7Vv2Cc9Xx1Z', w = world({ ...TWO, 'c.yml': `host: db\npassword: ${PW}\n`, 'apps/web/.env': `WEB_SECRET=${web}\n` })
    const ask = { questions: [{ question: `Rotate ${ONE_PH} now?`, header: 'Rotate', multiSelect: false, options: [{ label: 'Yes', description: `retire ${ONE_PH}` }, { label: 'No', description: 'later' }] }] }
    const t = await w.terminal([say(`noted: ${ONE_PH}`), say('pasted'), bash(`curl -s -H 'X-Key: ${ONE_PH}' http://127.0.0.1:1/`, 'call'), say(`called with ${ONE_PH}`),
      use('Read', { file_path: w.at('c.yml') }, 'Read'), use('Edit', { file_path: w.at('c.yml'), old_string: `password: ${ONE_PH}`, new_string: `password: ${ONE_PH}\nbackup: ${ONE_PH}-old` }, 'Edit'), say('edited'), use('AskUserQuestion', ask, 'ask'), say('answered'), say('seen')])
    try {
      await t.until('● redact')
      await t.type(`log in with ${PW} please`)
      const s = await t.until(`noted: ${PW}`)
      check('the terminal draws the real value in the prompt and the answer', s.includes(`log in with ${PW} please`))
      await t.paste(`${'a line of the paste\n'.repeat(40)}password: ${PW}`)
      await t.until('pasted')
      await t.type('go')
      const dialog = (await t.until('Do you want to proceed?')).split('Bash command').at(-1)
      check('the terminal asks about a command with the placeholder in it, not the value', dialog.includes(ONE_PH) && !dialog.includes(PW))
      check('it offers no rule to save for that command', !/ask again|always allow/i.test(dialog))
      await t.press('1')
      await t.until(`called with ${PW}`)
      await t.type('edit it')
      await t.until('Do you want to make this edit')
      await t.press('1')
      const edited = (await t.until('edited')).split('edit it').at(-1)
      check("the terminal draws an Edit's real values, though its record holds placeholders", [`password: ${PW}`, `backup: ${PW}-old`].filter(l => !edited.includes(l)).concat(edited.includes('REDACT_') ? ['a placeholder is drawn'] : []))
      await t.type('ask me')
      check('the terminal draws a question with its real value', (await t.until('Rotate')).includes(PW) ? [] : ['it draws a placeholder'])
      await t.press('1')
      await t.until('answered')
      check('and the answer to it arrives', /Yes/.test(t.result('ask')) ? [] : [t.result('ask').slice(0, 160)])
      await t.type(`! cat .env # ${PW2}`)
      await t.until('SESSION_SECRET=')
      await t.type('! cut -d= -f2 apps/*/.env; echo all $((40 + 2))')
      await t.until('all 42')
      await t.type('/export out.txt')
      await t.until('Conversation exported')
      check('/export writes what the terminal draws, the real value included', w.text('out.txt').includes(`noted: ${PW}`))
      await t.type('/compact')
      await t.until('ompacted')
      check('no request holds a value, the one for /compact included', [...t.sent(PW), ...t.sent(PW2), ...t.sent(web)])
      check('a ! command reached that request, its values masked', ['SESSION_SECRET=', ':?WEB_SECRET}\nall 42'].filter(x => !t.sent(x).length))
      check("the Edit's record does hold placeholders", w.records().some(r => r.newString?.includes(`backup: ${ONE_PH}-old`)))
      const left = [...new Set([...w.left(PW), ...w.left(PW2)])], typed = 'home/.claude/history.jsonl'
      check('on disk, a value stands only in the vault and in the copies Claude Code keeps of an edited file', left.filter(f => f !== typed && !/^home\/\.claude\/(?:plugins\/store|file-history)\//.test(f)))
      check('and in the prompt history as it was typed behind a !, which the README says', !left.includes(typed) || (/a `!` command, as you typed it, in `~\/\.claude\/history\.jsonl`/.test(readme()) && !w.left(PW).includes(typed)))
    } finally { t.close() }
  },

  // random commands, as redact reads them and as bash does; starts so many processes that sessions beside it would wait
  async shell(check) {
    const { wrong, sure } = await fuzz({ plugin: plugin.dir, seed: Number(flags.seed), count: 3500 })
    check(`bash agrees on ${sure.inVariable} commands with a value in a variable, ${sure.typedIn + sure.plain} with it typed in and ${sure.escaped} with an escaped placeholder`, wrong)
    check('it was sure of enough commands to tell', Object.entries(sure).every(([how, n]) => n > (how === 'plain' ? 40 : 120)))
    const { missed, ran } = await unseen({ plugin: plugin.dir, seed: Number(flags.seed), count: 2000 })
    check(`of ${ran} commands that bash runs among quotes, comments and heredocs, redact sees each`, missed)
    const { wrong: other, read } = await misread({ plugin: plugin.dir, seed: Number(flags.seed), count: 8000 })
    check(`redact knows the value that bash takes from ${read.bash} lines of an env file, node from ${read.node}, dotenv from ${read.dotenv} and python from ${read.python}`, other)
    check('those are enough lines to tell', Object.values(read).every(n => n > 100))
    const { missed: gone, hidden, printed, words, others } = await unlearnt({ plugin: plugin.dir, seed: Number(flags.seed), count: 1500 })
    check(`redact knows each of ${printed} tokens that git, tar and diff print of env files that are gone, whatever stands before them or filters them, and each of ${words} passwords that are words where the command names their file alone`, gone)
    check(`and hides none of ${others} words of other files, where nothing filters what is printed`, hidden)
  },

  // sessions that save to the one store at the same time
  async parallel(check) {
    const first = world({}, rules(['\\btok-\\w+', 'TOK']))
    const all = [first, world({}, first), world({}, first), world({}, first)]
    const runs = await Promise.all(all.map((w, s) => w.run('go', [...Array.from({ length: 12 }, (_, i) => bash(`echo tok-s${s}v${i}x$RANDOM`, `value ${i}`)), say('done')], { args: BYPASS })))
    const store = JSON.parse(fs.readFileSync(first.store(), 'utf8'))
    check('four sessions at once each keep their 12 values', runs.map(r => Object.keys(store[`vault:${r.id}`]?.ph ?? {}).length).filter(n => n !== 12).map(n => `one kept ${n}`))
  },
}

const named = positionals.filter(n => scenarios[n]), picked = positionals.filter(n => !scenarios[n]), names = named.length ? named : Object.keys(scenarios)
if (picked.length && !named.length) { console.error(`no scenario ${picked.join(', ')}; there are ${Object.keys(scenarios).join(', ')}`); process.exit(2) }

const count = { ok: 0, open: 0, wrong: 0 }, gaps = new Map(), met = new Set()
const play = async name => {
  const lines = [], began = Date.now()
  const check = (what, ok, gap) => {
    const by = picked.filter(t => what.includes(t))
    if (picked.length && !by.length) return
    for (const t of by) met.add(t)
    const bad = Array.isArray(ok) ? ok : ok ? [] : ['']
    const how = bad.length ? gap ? 'open' : 'FAIL' : gap ? 'CLOSED' : 'ok'
    count[how === 'ok' || how === 'open' ? how : 'wrong']++
    if (how === 'open') gaps.set(gap, (gaps.get(gap) ?? 0) + 1)
    const which = bad.filter(Boolean)
    lines.push(`  ${how.padEnd(6)} ${gap ? `${gap}  ` : ''}${what}${how === 'CLOSED' ? `. Take ${gap} off this check` : which.length ? `. Not so: ${which.slice(0, 6).join(', ')}${which.length > 6 ? ` and ${which.length - 6} more` : ''}` : ''}`)
  }
  let skipped
  try { skipped = await scenarios[name](check) } catch (e) { count.wrong++; lines.push(`  FAIL   ${e.stack}`) }
  console.log(`${name}${skipped ? `  skipped, ${skipped}` : ''}  ${((Date.now() - began) / 1000).toFixed(1)} s\n${lines.join('\n')}`)
}
console.log(`redact from ${plugin.dir}, ${claudeVersion()}\n`)
try {
  // these two need the machine to themselves
  const last = ['shell', 'parallel'].filter(n => names.includes(n))
  await Promise.all(names.filter(n => !last.includes(n)).map(play))
  for (const n of last) await play(n)
} finally {
  if (flags.keep) console.log(`\nkept in ${root}`)
  else fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
for (const t of picked.filter(t => !met.has(t))) { count.wrong++; console.log(`\nno check holds "${t}"`) }
console.log(`\n${count.ok} ok, ${count.open} open${gaps.size ? ` (${[...gaps].map(([g, n]) => `${g}: ${n}`).sort().join(', ')})` : ''}, ${count.wrong} wrong`)
process.exitCode = count.wrong ? 1 : 0
