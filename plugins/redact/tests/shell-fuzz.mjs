// Random Bash commands, to compare how ../hooks/shell.ts reads them with what bash does. Where it is sure, a command must
// print the same with its value in a variable, with its value typed in and quoted, and with a plain word in its place, that
// word then swapped for the value. An escaped placeholder must come out as text. live.mjs runs this as `shell`.
import { execFile } from 'node:child_process'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// the plugin's files import each other without an extension
registerHooks({ resolve: (name, context, next) => next(/^\.\/[\w-]+$/.test(name) ? `${name}.ts` : name, context) })

const PH = '${' + 'REDACT_7:?KEY}', ESC = '${!' + 'REDACT_7:?KEY}'
// values that mean something to bash, or run on into what stands before them
const VALUES = ['W0rd-9x', "it's-4Secret", 'Pa$$w0rd9x', 'ab$HOME-12cd', 'ab"cd-12ef', 'ab\\\\cd-12ef', 'x$(echo RAN)9a', 'a`echo RAN`b', `it's"$x`, 'a b  c', '*', '[a-z]*', 'x;y&z|a>b<c(d)', '#x y', '{a,b}', '~', 'E', 'a\nE\necho RAN\nb', 'X\necho RAN', 'echo RAN\nE', 'E) ; echo RAN; (true', 'X) ; echo RAN; (true', 'x\\', '-x\t1', '!!']
// The word in a value's place, a dot in front so bash reads none of it as part of the `$x`, `$$` or `~` before it. Behind a
// backslash it has a `$` in front, as the placeholder has: outside single quotes the backslash goes with it.
const WORD = '.WORD.', BEHIND = '$.BEHIND.'
const typed = (cmd, p) => cmd.split(p).reduce((a, b) => a + (/\\*$/.exec(a)[0].length % 2 ? BEHIND : WORD) + b)
const swapped = (out, v) => out.replaceAll(BEHIND, () => v).replaceAll(WORD, () => v)
const WORDS = ['a', 'b1', '-x', '=', 'k:', '#', 'a#b', '', ' ', '\\ ', '\\$', '\\\\', '\\"', "\\'", '\\\n', '$', '$$', '$x', '${x}', '${x:-"d e"}', "${x:-'d'}", '${x:-${HOME}}', '${HOME//\\//_}', "${x:-it's}", '$((1+2))', '$((1 << 4))', '\\', '{a,b}', '~', '%s', '\t', '!', 'E', 'X']

// a linear congruential generator, so a seed gives the same commands every time
const maker = seed => {
  let n = seed
  const upTo = max => (n = Math.imul(n, 1103515245) + 12345 & 0x7fffffff, (n >> 8) % max)
  const pick = a => a[upTo(a.length)]
  const word = () => pick(WORDS)
  const some = (p, max) => Array.from({ length: 1 + upTo(max) }, () => upTo(2) ? p : word()).join('')
  // `whole`: no unquoted substitution, as bash would split what it prints at the value's blanks
  let whole = false
  const part = (p, depth = 0) => {
    const kinds = [
      () => p,
      () => `'${some(p, 3).replaceAll("'", '')}'`,
      () => `"${some(p, 3).replace(/(?<!\\)"/g, '')}"`,
      () => word() + p,
      // a lone quote in the comment on either side, which read as code would turn the quoting between them around
      () => { const lone = pick(['', "it's ", 'say "']); return ` # ${lone}${p} ${word()}\n echo ${part(p, depth + 1)} # ${lone}\n echo ` },
      () => `\\${p}`,
      () => whole ? `"$(echo ${part(p, depth + 1)})"` : `$(echo ${part(p, depth + 1)})`,
      () => `"$(echo ${part(p, depth + 1)})"`,
      () => `$'${some(p, 3).replaceAll("'", '')}'`,
      () => `; (echo ${part(p, depth + 1)}); echo `,
      () => ` <<< ${part(p, depth + 1)}`,
      // its delimiter may be made of a value and the text beside it
      () => {
        const end = pick(['E', 'EX']), dash = pick(['', '-']), word = pick([`'${end}'`, `"${end}"`, `\\${end}`, end, end])
        return `; cat <<${dash}${word}\n${pick(['', '\t', 'E'])}${upTo(3) ? some(p, 3) : `a $(echo ${part(p, 3)}) b`}${pick(['', '', 'X'])}\n${dash && upTo(2) ? '\t' : ''}${end}\necho `
      },
      () => ` ${word()} `,
      () => whole ? `"\`echo ${part(p, 3)}\`"` : `\`echo ${part(p, 3)}\``,
      // as the word of another expansion, which bash uses or leaves out
      () => { const of = pick([p, `a${p}`, `${p}b`, `"${p}"`, `"${some(p, 2).replaceAll('"', '')}"`, `\${y:-${p}}`, `"$(echo ${part(p, 3)})"`]), use = `\${${pick(['x:-', 'x-', whole ? 'x:-' : 'y:=', 'HOME:+', 'HOME:-'])}${of}}`; return upTo(2) ? `"${use}"` : use },
      () => `; case ${pick(['a', p, `"${p}"`])} in ${pick(['', '('])}${pick(['b', "b|'a) c'", p, `"${p}"`, 'a'])}) echo ${part(p, depth + 1)}${pick([';;', ' ;;', '\n;;'])} ${pick(['*', '(*', 'a|b1'])}) echo ${part(p, depth + 1)}${pick(['', ';;', '\n'])}\n esac; echo `,
      () => `; if ((1 << 2 > 3)); then echo ${part(p, depth + 1)}; fi; echo `,
    ]
    return kinds[upTo(depth > 2 ? 6 : kinds.length)]()
  }
  return (p, isWhole) => {
    whole = isWhole
    const cmd = 'echo ' + Array.from({ length: 1 + upTo(4) }, () => part(p)).join('')
    if (upTo(6)) return cmd
    const at = upTo(cmd.length)
    return cmd.slice(0, at) + pick(['"', "'", '\\', '\n', ' ']) + cmd.slice(at)
  }
}

// what a command prints and its exit code, with bash's process number taken out, as `$$` prints another one each time
const run = (cmd, value = '') => new Promise((done, fail) => {
  const bash = execFile('bash', ['-c', cmd], { env: { PATH: '/usr/bin:/bin', REDACT_7: value, HOME: '/h' }, cwd: '/proc/self/fdinfo', timeout: 20_000 }, (e, out) => {
    if (e?.killed || typeof e?.code === 'string') fail(new Error(`bash did not finish: ${e.message}`))
    else done({ out: out.replaceAll(bash.pid, 'PID'), code: e?.code ?? 0 })
  })
  bash.stdin.end()
})

// the commands shell.ts reads otherwise than bash does, and how many it was sure of
export async function fuzz({ plugin, seed, count }) {
  const { asText, expands, filledIn, withVars } = await import(pathToFileURL(path.join(plugin, 'hooks/shell.ts')))
  const make = maker(seed), wrong = [], sure = { asWritten: 0, inVariable: 0, typedIn: 0, escaped: 0 }
  const checks = []
  for (let i = 0; i < count; i++) {
    const p = i % 4 === 3 ? ESC : PH, v = VALUES[i % VALUES.length], cmd = make(p, /[\s*?[\]]/.test(v))
    // a break put in the middle of a placeholder leaves another expansion of its variable
    if (!cmd.includes(p) || cmd.replaceAll(p, '').includes('REDACT_7')) continue
    // bash 5.3 splits what a substitution prints otherwise with a bare `$` after it in the same word, as the plain word has it
    if (/[)`]\S*\$\$+\{!?REDACT/.test(cmd)) continue
    if (p === ESC) {
      const text = asText(cmd)
      if (text === undefined) continue
      sure.escaped++
      checks.push(async () => { const [a, b] = await Promise.all([run(text, 'LEAKED'), run(typed(cmd, ESC), 'LEAKED')]); return a.out === swapped(b.out, PH) ? [] : [{ cmd, text, got: a.out, want: swapped(b.out, PH) }] })
      continue
    }
    const held = () => v
    const forms = { inVariable: withVars(cmd, held, () => 'REDACT_7'), typedIn: filledIn(cmd, held) }
    if (expands(cmd)) sure.asWritten++
    for (const how of Object.keys(forms)) if (forms[how] !== undefined) sure[how]++
    if (Object.values(forms).every(f => f === undefined)) continue
    checks.push(async () => {
      const want = await run(typed(cmd, PH))
      const got = await Promise.all(Object.entries(forms).filter(([, f]) => f !== undefined).map(async ([how, f]) => ({ how, f, ...await run(f, how === 'inVariable' ? v : 'NOT HERE') })))
      return got.filter(g => g.out !== swapped(want.out, v) || g.code !== want.code).map(g => ({ cmd, value: v, [g.how]: g.f, got: g.out, want: swapped(want.out, v) }))
    })
  }
  await Promise.all(Array.from({ length: os.availableParallelism() }, async () => {
    for (let c; (c = checks.pop());) wrong.push(...(await c()).map(w => JSON.stringify(w)))
  }))
  return { wrong, sure }
}
