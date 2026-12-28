// Random Bash commands, to compare how ../hooks/shell.ts reads them with what bash does. Where it is sure, a command with the
// value in a variable must print what the same command prints with the value typed in, and an escaped placeholder must come
// out as text. live.mjs runs this as `shell`.
import { execFile } from 'node:child_process'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// the plugin's files import each other without an extension
registerHooks({ resolve: (name, context, next) => next(/^\.\/[\w-]+$/.test(name) ? `${name}.ts` : name, context) })

const PH = '${' + 'REDACT_7:?KEY}', ESC = '${!' + 'REDACT_7:?KEY}'
// a dot in front, so bash reads none as part of the `$x`, `$$` or `~` before it. BEHIND stands in behind a backslash, which
// quotes drop before a placeholder's `$` and keep before a dot
const VALUE = '.VALUE', TEXT = '.TEXT', BEHIND = '$.BEHIND'
const typed = cmd => cmd.split(ESC).reduce((a, b) => a + (/\\*$/.exec(a)[0].length % 2 ? BEHIND : TEXT) + b)
const WORDS = ['a', 'b1', '-x', '=', 'k:', '#', 'a#b', '', ' ', '\\ ', '\\$', '\\\\', '\\"', "\\'", '\\\n', '$$', '$x', '${x}', '$((1+2))', '{a,b}', '~', '%s', '\t', '!']

// T-459: bash pairs a lone `$` with the placeholder's own, and shell.ts does not see it, so these are left out
const BEHIND_DOLLAR = /(?<![\\$])(?:\\\\)*(?:\\\$)?(?:\$\$)+\{!?REDACT/

// a linear congruential generator, so a seed gives the same commands every time
const maker = seed => {
  let n = seed
  const upTo = max => (n = Math.imul(n, 1103515245) + 12345 & 0x7fffffff, (n >> 8) % max)
  const pick = a => a[upTo(a.length)]
  const word = () => pick(WORDS)
  const some = (p, max) => Array.from({ length: 1 + upTo(max) }, () => upTo(2) ? p : word()).join('')
  const part = (p, depth = 0) => {
    const kinds = [
      () => p,
      () => `'${some(p, 3).replaceAll("'", '')}'`,
      () => `"${some(p, 3).replace(/(?<!\\)"/g, '')}"`,
      () => word() + p,
      // a lone quote in the comment on either side, which read as code would turn the quoting between them around
      () => { const lone = pick(['', "it's ", 'say "']); return ` # ${lone}${p} ${word()}\n echo ${part(p, depth + 1)} # ${lone}\n echo ` },
      () => `\\${p}`,
      () => `$(echo ${part(p, depth + 1)})`,
      () => `"$(echo ${part(p, depth + 1)})"`,
      () => `$'${some(p, 3).replaceAll("'", '')}'`,
      () => `; (echo ${part(p, depth + 1)}); echo `,
      () => ` <<< ${part(p, depth + 1)}`,
      () => { const end = pick(["'E'", '"E"', '\\E', 'E', 'E']), dash = pick(['', '-']); return `; cat <<${dash}${end}\n${pick(['', '\t'])}${some(p, 3)}\n${dash && upTo(2) ? '\t' : ''}E\necho ` },
      () => ` ${word()} `,
    ]
    return kinds[upTo(depth > 2 ? 6 : kinds.length)]()
  }
  return p => {
    const cmd = 'echo ' + Array.from({ length: 1 + upTo(4) }, () => part(p)).join('')
    if (upTo(6)) return cmd
    const at = upTo(cmd.length)
    return cmd.slice(0, at) + pick(['"', "'", '\\', '\n', ' ']) + cmd.slice(at)
  }
}

// what a command prints and its exit code, with bash's process number taken out, as `$$` prints another one each time
const run = cmd => new Promise((done, fail) => {
  const bash = execFile('bash', ['-c', cmd], { env: { PATH: '/usr/bin:/bin', REDACT_7: VALUE, HOME: '/h' }, cwd: '/', timeout: 20_000 }, (e, out) => {
    if (e?.killed || typeof e?.code === 'string') fail(new Error(`bash did not finish: ${e.message}`))
    else done({ out: out.replaceAll(bash.pid, 'PID'), code: e?.code ?? 0 })
  })
  bash.stdin.end()
})

// the commands shell.ts reads otherwise than bash does, and how many it was sure of
export async function fuzz({ plugin, seed, count }) {
  const { expands, quoteEscaped } = await import(pathToFileURL(path.join(plugin, 'hooks/shell.ts')))
  const make = maker(seed), wrong = [], sure = { variable: 0, escaped: 0 }
  const checks = []
  for (let i = 0; i < count; i++) {
    const p = i % 2 ? PH : ESC, cmd = make(p)
    if (!cmd.includes(p) || BEHIND_DOLLAR.test(cmd)) continue
    if (p === PH) {
      if (!expands(cmd)) continue
      sure.variable++
      checks.push(async () => { const [a, b] = await Promise.all([run(cmd), run(cmd.replaceAll(PH, VALUE))]); return a.out === b.out && a.code === b.code || cmd })
    } else {
      const quoted = quoteEscaped(cmd)
      if (quoted === undefined) continue
      sure.escaped++
      checks.push(async () => { const [a, b] = await Promise.all([run(quoted.replaceAll(ESC, PH)), run(typed(cmd))]); return a.out.replaceAll(PH, TEXT) === b.out.replaceAll(BEHIND, TEXT) || cmd })
    }
  }
  await Promise.all(Array.from({ length: os.availableParallelism() }, async () => {
    for (let c; (c = checks.pop());) { const r = await c(); if (r !== true) wrong.push(JSON.stringify(r)) }
  }))
  return { wrong, sure }
}
