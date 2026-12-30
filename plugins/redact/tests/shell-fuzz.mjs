// Random Bash commands, to compare how redact reads them with what bash does. live.mjs runs this as `shell`.
//
// `fuzz`, for ../hooks/shell.ts: where it is sure, a command must print the same with its value in a variable, with its value
// typed in and quoted, and with a plain word in its place, that word then swapped for the value. An escaped placeholder must
// come out as text. `unseen`, for ../hooks/calls.ts: it must find each command that bash runs.
import { execFile, spawn } from 'node:child_process'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// the plugin's files import each other without an extension
registerHooks({ resolve: (name, context, next) => next(/^\.\/[\w-]+$/.test(name) ? `${name}.ts` : name, context) })

const PH = '${' + 'REDACT_7:?KEY}', ESC = '${!' + 'REDACT_7:?KEY}'
// values that mean something to bash, or run on into what stands before them
const VALUES = ['W0rd-9x', "it's-4Secret", 'Pa$$w0rd9x', 'ab$HOME-12cd', 'ab"cd-12ef', 'ab\\\\cd-12ef', 'x$(echo RAN)9a', 'a`echo RAN`b', `it's"$x`, 'a b  c', '*', '[a-z]*', 'x;y&z|a>b<c(d)', '#x y', '{a,b}', '~', 'E', 'a\nE\necho RAN\nb', 'X\necho RAN', 'echo RAN\nE', 'E) ; echo RAN; (true', 'X) ; echo RAN; (true', 'E \\\nX\necho RAN', 'a\\\nb', 'x\\', '-x\t1', '!!']
// The word in a value's place, a dot in front so bash reads none of it as part of the `$x`, `$$` or `~` before it. Behind a
// backslash it has a `$` in front, as the placeholder has: outside single quotes the backslash goes with it.
const WORD = '.WORD.', BEHIND = '$.BEHIND.'
const typed = (cmd, p) => cmd.split(p).reduce((a, b) => a + (/\\*$/.exec(a)[0].length % 2 ? BEHIND : WORD) + b)
const swapped = (out, v) => out.replaceAll(BEHIND, () => v).replaceAll(WORD, () => v)
const WORDS = ['a', 'b1', '-x', '=', 'k:', '#', 'a#b', '', ' ', '\\ ', '\\$', '\\\\', '\\"', "\\'", '\\\n', '$', '$$', '$x', '${x}', '${x:-"d e"}', "${x:-'d'}", '${x:-${HOME}}', '${HOME//\\//_}', "${x:-it's}", '$((1+2))', '$((1 << 4))', '\\', '{a,b}', '~', '%s', '\t', '!', 'E', 'X']

// a linear congruential generator, so a seed gives the same commands every time
const random = seed => {
  let n = seed
  const upTo = max => (n = Math.imul(n, 1103515245) + 12345 & 0x7fffffff, (n >> 8) % max)
  return { upTo, pick: a => a[upTo(a.length)] }
}
const maker = seed => {
  const { upTo, pick } = random(seed), word = () => pick(WORDS)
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
      // its delimiter may be made of a value and the text beside it, and another one stand in it
      () => {
        const end = pick(['E', 'EX', 'EX', 'E X']), dash = pick(['', '-']), word = pick([`'${end}'`, `"${end}"`, ...end.includes(' ') ? [] : [`\\${end}`, end, end]])
        return `; cat <<${dash}${word}\n${pick(['', '\t', 'E', 'E\\\n', 'E \\\n'])}${upTo(3) ? some(p, 3) : `a $(echo ${part(p, depth + 1)}) b`}${pick(['', '', 'X'])}\n${dash && upTo(2) ? '\t' : ''}${end}\necho `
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

// all of these at once, as many as there are processors
const inTurn = (todo, each) => Promise.all(Array.from({ length: os.availableParallelism() }, async () => { while (todo.length) await each(todo.pop()) }))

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
    // a value is the same behind a backslash as elsewhere, which a `case` can tell, while the plain word is not
    if (cmd.includes('; case ') && typed(cmd, p).includes(BEHIND)) continue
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
  await inTurn(checks, async c => { wrong.push(...(await c()).map(w => JSON.stringify(w))) })
  return { wrong, sure }
}

// Commands with a `cat` of a file here and there, among quotes, comments, heredocs and what else can hide one.
const catter = seed => {
  const { upTo, pick } = random(seed)
  const NOISE = ['a', "'b c'", `'it said "'`, `"it's"`, '\\"', "\\'", '\\(', '")"', "'('", '${x:-d}', "$'it\\'s'", '$((1+2))', 'a#b', '#no'], NOTE = ["it's", 'say "', '1) x', '(', '`', '$(', 'x\\']
  let nth = 0
  const file = () => `f${nth++}/.env`, cat = () => { const f = file(); return `cat ${pick([f, `"${f}"`, `'${f}'`, `-- $'${f}'`])}` }
  const list = depth => Array.from({ length: 1 + upTo(3) }, () => one(depth)).join(pick(['; ', '\n', ' && ']))
  const one = depth => {
    const more = () => list(depth + 1), kinds = [cat, cat, () => `echo ${pick(NOISE)} ${pick(NOISE)}`, () => `${pick(['', 'echo a '])}# ${pick(NOTE)}\n${cat()}`, ...depth > 2 ? [] : [
      () => `echo "${pick(['', 'x ', "it's "])}$(${more()})${pick(['', "'"])}"`, () => `x="$(\n${more()}\n)"`, () => `echo $(${more()})`, () => `echo <(${more()})`, () => `(${more()})`, () => `if true; then ${more()}; fi`,
      () => `case a in ${pick(['', '('])}${pick(['*', 'b|*'])}) ${more()}${pick([';;', '\n;;', ''])}\nesac`, () => `cat <<${pick(['E', "'E'"])}\n${pick(NOTE.slice(0, 4))}\nE\n${cat()}`,
      () => `echo "\`cat ${file()}\`"`, () => `echo "\`cat \\"${file()}\\"\`"`, () => `echo \`cat '${file()}'\``]]
    return kinds[upTo(kinds.length)]()
  }
  // with a blank between two brackets, as bash may read them as arithmetic
  return () => { nth = 0; return list(0).replace(/\((?=\((?!1))/g, '( ') }
}
// the files of these that bash gets to
const got = cmd => new Promise(done => {
  const bash = spawn('bash', ['-c', `cat() { local a; for a; do [[ $a == f*/.env ]] && builtin echo "$a" >&3; done; }\n${cmd}`], { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], timeout: 20_000 })
  let out = ''
  bash.stdio[3].on('data', d => { out += d })
  bash.on('close', () => done(out.split('\n').filter(Boolean)))
})
export async function unseen({ plugin, seed, count }) {
  const { commandsIn } = await import(pathToFileURL(path.join(plugin, 'hooks/calls.ts')))
  const make = catter(seed), missed = []
  let ran = 0
  await inTurn(Array.from({ length: count }, make), async cmd => {
    const files = await got(cmd), seen = new Set(commandsIn(cmd).filter(words => words.includes('cat')).flat()), not = files.filter(f => !seen.has(f))
    ran += files.length
    if (not.length) missed.push(JSON.stringify({ cmd, not }))
  })
  return { missed, ran }
}
