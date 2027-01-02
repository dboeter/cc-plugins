// Random Bash commands, to compare how redact reads them with what bash does. live.mjs runs this as `shell`.
//
// `fuzz`, for ../hooks/shell.ts: where it is sure, a command must print the same with its value in a variable, with its value
// typed in and quoted, and with a plain word in its place, that word then swapped for the value. An escaped placeholder must
// come out as text. `unseen`, for ../hooks/words.ts: it must find each command that bash runs. `misread`, for ../hooks/env.ts:
// of a line of an env file it must know each value that bash, node, dotenv or python takes from it.
import { execFile, spawn } from 'node:child_process'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'

// the plugin's files import each other without an extension
registerHooks({ resolve: (name, context, next) => next(/^\.\/[\w-]+$/.test(name) ? `${name}.ts` : name, context) })

const PH = '${' + 'REDACT_7:?KEY}', ESC = '${!' + 'REDACT_7:?KEY}'
// values that mean something to bash, or run on into what stands before them
const VALUES = ['W0rd-9x', "it's-4Secret", 'Pa$$w0rd9x', 'ab$HOME-12cd', 'ab"cd-12ef', 'ab\\\\cd-12ef', 'x$(echo RAN)9a', 'x$(kill -9 $$)9a', 'x[$(kill -9 $$)]', 'x`kill -9 $$`9a', 'x`kill -9 $$ #', '1)) ; echo RAN; ((1', 'a`echo RAN`b', `it's"$x`, 'a b  c', '*', '[a-z]*', 'x;y&z|a>b<c(d)', '#x y', '{a,b}', '~', 'E', 'a\nE\necho RAN\nb', 'X\necho RAN', 'echo RAN\nE', 'E) ; echo RAN; (true', 'X) ; echo RAN; (true', 'E \\\nX\necho RAN', 'a\\\nb', 'x\\', '-x\t1', '!!', '41', '5', 'ot', 'a.b+c', 'p(1|^x$', 'p&q', '%p[1]s?', 'x=1', 'a+=b', 'dG9rZW4x==', 'abc', '-eq', 'then', 'export', 'let', 'readonly', `it's"\\`]
// The word in a value's place, a dot in front so bash reads none of it as part of the `$x`, `$$` or `~` before it. Behind a
// backslash it has a `$` in front, as the placeholder has: outside single quotes the backslash goes with it.
const WORD = '.WORD.', BEHIND = '$.BEHIND.'
const typed = (cmd, p) => cmd.split(p).reduce((a, b) => a + (/\\*$/.exec(a)[0].length % 2 ? BEHIND : WORD) + b)
const swapped = (out, v) => out.replaceAll(BEHIND, () => v).replaceAll(WORD, () => v)
const WORDS = ['a', 'b1', '-x', '=', 'k:', '#', 'a#b', '', ' ', '\\ ', '\\$', '\\\\', '\\"', "\\'", '\\\n', '$', '$$', '$x', '${x}', '${x:-"d e"}', "${x:-'d'}", '${x:-${HOME}}', '${HOME//\\//_}', "${x:-it's}", '$((1+2))', '$((1 << 4))', '\\', '{a,b}', '~', '%s', '\t', '!', 'E', 'X', '\\x4', '\\u12', '{1..', '~ro', '$${']

// a linear congruential generator, so a seed gives the same commands every time
export const random = seed => {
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
      () => ` ${pick(['', '1', word()])}${p}${pick(['', '2'])}${pick(['>', '>>'])}/dev/stdout `,
      // in a pattern, and in what takes the place of what one finds
      () => `; y=a${p}Q; echo "\${y/${p}/_} \${y#a${p}} \${y%"${p}"Q} \${y/Q/${p}}"; echo `,
      // a value is text behind `=~` too, so it matches itself
      () => `; [[ "a${p}b" =~ ${pick(['', 'a', '^a'])}${p}${pick(['', 'b', 'b$'])} ]] && echo same || echo other; echo `,
      () => whole ? `"\`echo ${part(p, 3)}\`"` : `\`echo ${part(p, 3)}\``,
      // as the word of another expansion, which bash uses or leaves out
      () => { const of = pick([p, `a${p}`, `${p}b`, `"${p}"`, `"${some(p, 2).replaceAll('"', '')}"`, `\${y:-${p}}`, `"$(echo ${part(p, 3)})"`]), use = `\${${pick(['x:-', 'x-', whole ? 'x:-' : 'y:=', 'HOME:+', 'HOME:-'])}${of}}`; return upTo(2) ? `"${use}"` : use },
      () => `; case ${pick(['a', p, `"${p}"`])} in ${pick(['', '('])}${pick(['b', "b|'a) c'", p, `"${p}"`, 'a'])}) echo ${part(p, depth + 1)}${pick([';;', ' ;;', '\n;;'])} ${pick(['*', '(*', 'a|b1'])}) echo ${part(p, depth + 1)}${pick(['', ';;', '\n'])}\n esac; echo `,
      () => `; if ((1 << 2 > 3)); then echo ${part(p, depth + 1)}; fi; echo `,
      // the index of an array, and what else bash works out as arithmetic, or may
      () => { const at = pick([p, `"${p}"`, `'${p}'`, `1+${p}`, `$'${p}'`, 'x', "'k y'", `$(echo ${part(p, 3)})`]), to = pick(['1', part(p, 3), `"${p}"`]); return pick([`; a[${at}]=${to}; echo \${#a[@]} `, `; a[${at}]+=${to}; echo `, `; a=([${at}]=${to}); echo \${#a[@]} `, `; declare -A a; a[${at}]=${to}; echo `, `$[1+${at}]`, `"$[${at}]"`, `$((1+${at}))`, ` \${a[${at}]} `, `; [[ ${at} -eq 1 ]] && echo `, `; let "n=${p}"; echo `, `; declare -i n=${at}; echo $n`]) },
      // a list, also within a substitution, where bash 5.3 takes a backslash outside quotes for nothing
      () => { const list = `z=(${pick(['', '1 ', "'a b' "])}${pick(['', '$', '$', 'a', "'a'$"])}${pick([p, p, `"${p}"`, `'a${p}'`, `"a$${p}"`])}${pick(['', ' b'])}); printf '<%s>' "\${z[@]}"`; return pick([`; ${list}; echo `, `"$(${list})"`, `"$(y="$(${list})"; echo "$y")"`, `; cat <(${list}); echo `]) },
      // What takes the name of a variable, with an index in it, and what reads a text as a number, a name or a prompt once a variable
      // has it. The word `sum` marks it for the check, twice, as a character may be put in the middle of one.
      () => {
        const n = pick([`a[${pick([p, `x${p}`, `1+${p}`, `${p}${p}`, '$x'])}]`, p])
        return `; : sum sum; x=${part(p, 3)}; ${pick([`unset "${n}"`, `read -r "${n}" <<< 1`, `printf -v "${n}" %s 1`, `declare "${n}=1"`, `f() { local "${n}=1"; }; f`, `[ -v "${n}" ]`, `[[ ! -v ${n} ]]`, `wait -n -p "${n}"`, `n="${n}"; echo "\${!n}"`, `n="${n}"; echo $((n))`, `declare -n r="${n}"; echo "$r"`,
          'echo $((x))', 'a=([$x]=1)', 'a=([ $x ]=1)', 'a+=(b [$x]=1)', 'echo "${a[$x]}"', `a=(1 2); echo "\${${pick(['HOME', 'a[0]', 'a[@]', 'a[-1]', '1', '@', '*', '#', '?', '$', '-', '_'])}${pick([':x', ':0:x', ': -x', ':$x'])}}"`, 'echo "${x@P}"', 'for ((i=x; i<1; i++)); do :; done', 'OPTIND=$x', 'PS4=$x; set -x; :; set +x', 'compgen -W "$x" z'])}; echo `
      },
      // where bash tells by the letters of a word what it is, before it puts in what a variable holds
      () => { const at = pick(['', '', 'a', '-', p]); return pick([`; ${at}${p}${pick(['', '=1', '+=1', '[0]=1', 'b', '/x=1'])} echo hi; echo `, `; y=1 ${at}${p} echo hi; echo `, `; (${at}${p}${pick(['', ' '])}() { echo in; }; abc; aabc); echo `, `; (function ${p} { echo in; }; abc); echo `, `; for ${p} in 1 2; do echo in; done; echo `, `; [[ ${pick(['1 ', ''])}${at}${p}${pick([' 1', ''])} ]] && echo same; echo `, `; y='1 2'; export ${at}${p}=$y; echo `, `; y='1 2'; ${at}${p} n=$y; echo "[$n]"; echo `, `; ${at}${p} n=(1 2); echo "\${n[1]}"; echo `, `; if ${p} echo hi; then echo in; fi; echo `, `; z=(${at}${p} b); echo \${#z[@]}; echo `]) },
      // a `$$` before a bracket, which bash reads on past in quotes
      () => `"${pick(['$$', '$$$$', 'a$$', '\\$$', '$$\\\n'])}${pick(['{x:-', '{1..', '(echo ', '((1+', '[1+'])}${pick(['', '"', "'"])}${p}${pick(['', '"', "'"])}${pick(['}', ')', '))', ']', ''])}"`,
      () => { const q = whole ? '"' : ''; return pick([`${q}$((echo ${part(p, 3)}) | cat)${q}`, `; ((echo ${part(p, 3)}) | cat); echo `, `${q}$((cat <<E\n${some(p, 2)}\nE\n) | cat)${q}`]) },
    ]
    return kinds[upTo(depth > 2 ? 6 : kinds.length)]()
  }
  return (p, isWhole) => {
    whole = isWhole
    const cmd = 'echo ' + Array.from({ length: 1 + upTo(4) }, () => part(p)).join('')
    if (upTo(6)) return cmd
    // nothing that takes the quotes off a substitution in a whole one
    const at = upTo(cmd.length), c = pick(['"', "'", '\\', '\n', ' '])
    return isWhole && (cmd[at - 1] === '$' || /["'\\]/.test(c)) ? cmd : cmd.slice(0, at) + c + cmd.slice(at)
  }
}

// The folder bash works in here. No file can be made in it, as a `>` in a command would do.
const NOWHERE = '/proc/self/fdinfo'
// what a command prints and its exit code, with bash's process number taken out, as `$$` prints another one each time
const run = (cmd, value = '') => new Promise((done, fail) => {
  const bash = execFile('bash', ['-c', cmd], { env: { PATH: '/usr/bin:/bin', REDACT_7: value, HOME: '/h' }, cwd: NOWHERE, timeout: 20_000 }, (e, out) => {
    if (e?.killed || typeof e?.code === 'string') fail(new Error(`bash did not finish: ${e.message}`))
    else done({ out: out.replaceAll(bash.pid, 'PID'), code: e ? e.code ?? e.signal : 0 })
  })
  bash.stdin.end()
})

// all of these at once, as many as there are processors
export const inTurn = (todo, each) => Promise.all(Array.from({ length: os.availableParallelism() }, async () => { while (todo.length) await each(todo.pop()) }))

// whether a bare `declare` or `export` printed all variables: one has the value, and one the text of the command, which differs between the
// ways to run it
const isListing = ran => /^BASH_EXECUTION_STRING=|declare -x PATH=/m.test(ran?.out ?? '')

// the commands shell.ts reads otherwise than bash does, and how many it was sure of
export async function fuzz({ plugin, seed, count }) {
  const { asText, expands, filledIn, typedIn, withVars } = await import(pathToFileURL(path.join(plugin, 'hooks/shell.ts')))
  const make = maker(seed), wrong = [], sure = { asWritten: 0, inVariable: 0, typedIn: 0, plain: 0, escaped: 0 }
  const checks = []
  for (let i = 0; i < count; i++) {
    const p = i % 4 === 3 ? ESC : PH, v = VALUES[i % VALUES.length], cmd = make(p, /[\s*?[\]]/.test(v))
    // a break or a backslash put in the middle of a placeholder leaves another expansion of its variable
    if (!cmd.includes(p) || cmd.replaceAll(p, '').replaceAll('\\', '').includes('REDACT_7')) continue
    // one in the middle of `export` leaves `ex`, an editor that waits for its user
    if (/(?<![\w-])ex(?![\w=])/.test(cmd)) continue
    // bash 5.3 splits what a substitution prints otherwise with a bare `$` after it in the same word, as the plain word has it
    if (/[)`]\S*\$\$+\{!?REDACT/.test(cmd)) continue
    // a value is the same behind a backslash as elsewhere, which a `case` and a pattern can tell, while the plain word is not
    if (/; case |=~ |; y=/.test(cmd) && typed(cmd, p).includes(BEHIND)) continue
    if (p === ESC) {
      const text = asText(cmd)
      // `${x@P}` and an index are there to have bash expand a text
      if (text === undefined || /\bsum\b/.test(cmd)) continue
      sure.escaped++
      checks.push(async () => { const [a, b] = await Promise.all([run(text, 'LEAKED'), run(typed(cmd, ESC), 'LEAKED')]); return a.out === swapped(b.out, PH) ? [] : [{ cmd, text, got: a.out, want: swapped(b.out, PH) }] })
      continue
    }
    const held = () => v
    // `plain`: in a command that redact can't read
    const forms = { inVariable: withVars(cmd, held, () => 'REDACT_7'), typedIn: filledIn(cmd, held), plain: typedIn(cmd, held) }
    if (expands(cmd)) sure.asWritten++
    for (const how of Object.keys(forms)) if (forms[how] !== undefined) sure[how]++
    if (Object.values(forms).every(f => f === undefined)) continue
    // In arithmetic, as an array's index, the plain word is worked out as another text than the value. The command as it is written
    // tells there what a value gives, where redact runs it like that, and else only that nothing in it runs. So it does of a value that is a
    // command of bash's own, which no plain word is.
    const isSum = /^(?:export|let|readonly)$/.test(v) || /(?:let "|declare -i )n=[^\n]*REDACT/.test(cmd.replaceAll('\\', '')) || /\bsum\b[^]*REDACT|(?:[ ;{]a\[|=\(\[|\$\[|\[\[ (?![^\]\n]*=~))[^\]\n]*REDACT|\$\(\(\s*(?:1\+[^)\n]*|[(]?(?:echo|cat)[^]*)REDACT|\$\[1\+(?:\n|\$\()[^]*REDACT/.test(cmd)
    if (isSum) {
      checks.push(async () => {
        const want = forms.inVariable === cmd ? await run(cmd, v) : undefined
        if (isListing(want)) return []
        const all = await Promise.all(Object.entries(forms).filter(([, f]) => f !== undefined).map(async ([how, f]) => ({ how, f, ...await run(f, how === 'inVariable' ? v : 'NOT HERE') })))
        return all.filter(g => g.code === 'SIGKILL' || /^RAN$|xRAN9a/m.test(g.out) || (want && (g.out !== want.out || g.code !== want.code))).map(g => ({ cmd, value: v, [g.how]: g.f, got: g.out, code: g.code, want: want?.out }))
      })
      continue
    }
    checks.push(async () => {
      const want = await run(typed(cmd, PH))
      if (isListing(want)) return []
      const got = await Promise.all(Object.entries(forms).filter(([, f]) => f !== undefined).map(async ([how, f]) => ({ how, f, ...await run(f, how === 'inVariable' ? v : 'NOT HERE') })))
      // a command of the name `%1` is a job that is not there, and any other is a command that is not there
      const odd = got.filter(g => g.out !== swapped(want.out, v) || (g.code !== want.code && !(v[0] === '%' && g.code === 1 && want.code === 127)))
      // A quote put in the middle of a command can leave a substitution without its own: bash splits what that prints at the value's
      // blanks, as it splits the plain word at its W where that is what words end at.
      if (odd.length && /[\s*?[\]]/.test(v) && (await run(`IFS=W\n${typed(cmd, PH)}`)).out !== want.out) return []
      return odd.map(g => ({ cmd, value: v, [g.how]: g.f, got: g.out, want: swapped(want.out, v) }))
    })
  }
  await inTurn(checks, async c => { wrong.push(...(await c()).map(w => JSON.stringify(w))) })
  return { wrong, sure }
}

// Commands with a `cat` of a file here and there, among quotes, comments, heredocs and what else can hide one.
const catter = seed => {
  const { upTo, pick } = random(seed)
  const NOISE = ['a', "'b c'", `'it said "'`, `"it's"`, '\\"', "\\'", '\\(', '")"', "'('", '${x:-d}', "$'it\\'s'", "a$'\\'b'", '$"a b"', '$((1+2))', '$((1 << 4))', '$((1<<E))', '$[1<<2]', 'a#b', '#no', 'case', 'esac', '${x%)*}', '${x#(}', `"\${x//'"'/_}"`, `"\${x:-"it's"}"`, '"${x:-\'"\'}"'], NOTE = ["it's", 'say "', '1) x', '(', '`', '$(', 'x\\', '<<E', 'case', '${']
  let nth = 0
  const file = () => `f${nth++}/.env`, cat = () => { const f = file(); return `cat ${pick([f, `"${f}"`, `'${f}'`, `-- $'${f}'`])}` }
  const list = depth => Array.from({ length: 1 + upTo(3) }, () => one(depth)).join(pick(['; ', '\n', ' && ', '\n', ' & ', ' || ', ' | ']))
  const one = depth => {
    // a body that bash expands, and one that it leaves as it is
    const line = () => pick(["it's", 'say "', '1) x', '#', '# a', 'plain', `$x "a'`]), more = () => list(depth + 1), kinds = [cat, cat, () => `echo ${pick(NOISE)} ${pick(NOISE)}`, () => `${pick(['', 'echo a '])}# ${pick(NOTE)}\n${cat()}`, () => `x=${pick(NOISE)}\n${cat()}`, () => `cat <<< ${pick(['"$x"', 'E', "'E'", '"a b"', '$x'])}\n${cat()}`, ...depth > 2 ? [] : [
      () => `echo "${pick(['', 'x ', "it's ", '# '])}$(${more()})${pick(['', "'"])}"`, () => `x="$(\n${more()}\n)"`, () => `echo $(${more()})`, () => `echo <(${more()})`, () => `(${more()})`, () => `if true; then ${more()}; fi`, () => { const f = `g${nth++}`; return `${f}() { ${more()}\n}; ${f}` }, () => `{ ${more()}\n}`, () => `a=(b "c d" $(${more()}))`, () => `for i in 1; do ${more()}\ndone <<< "$x"`, () => `[[ a == "a" ]] && ${more()}`,
      () => `case a in ${pick(['', '('])}${pick(['*', 'b|*'])}) ${more()}${pick([';;', '\n;;', ''])}\nesac`,
      () => `cat <<${pick(['', '-'])}${pick(["'E'", '\\E', '"E X"', "'!'"])}\n${line()}\nE\nE X\n!\n${cat()}`,
      () => `cat <<${pick(['E', '-E', ' E', '!'])}\n${line()} $(${more()})\n${line()} \`cat ${file()}\`\nE\n!\n${cat()}`, () => `cat <<A <<B\n${line()}\nA\n${line()} $(${more()})\nB\n${cat()}`,
      () => `echo ${pick(['${ ', '"${ ', '"a ${ '])}${more()}\n}`.replace(/^echo ("?)[^]*$/, (all, quote) => all + quote), () => `echo "\${x:-${pick(['', "it is '", '"'])}$(${more()})`.replace(/(:-(?:it is )?(['"]?)[^]*)$/, (all, _, quote) => `${all}${quote}}"`),
      () => `echo "\`cat ${file()}\`"`, () => `echo "\`cat \\"${file()}\\"\`"`, () => `echo \`cat '${file()}'\``]]
    return kinds[upTo(kinds.length)]()
  }
  // with a blank between two brackets, as bash may read them as arithmetic
  return () => { nth = 0; return (list(0) + (upTo(8) ? '' : `\ncat <<Z\n# $(${list(2)}) it's`)).replace(/\((?=\((?!1))/g, '( ') }
}
// the files of these that bash gets to
const got = cmd => new Promise(done => {
  const bash = spawn('bash', ['-c', `cat() { local a; for a; do [[ $a == f*/.env ]] && builtin echo "$a" >&3; done; }\n${cmd}`], { env: { PATH: '/usr/bin:/bin' }, cwd: NOWHERE, stdio: ['ignore', 'ignore', 'ignore', 'pipe'], timeout: 20_000 })
  let out = ''
  bash.stdio[3].on('data', d => { out += d })
  bash.on('close', () => done(out.split('\n').filter(Boolean)))
})
const isValid = cmd => new Promise(done => execFile('bash', ['-n', '-c', cmd], { cwd: NOWHERE, timeout: 20_000 }, (e, _, err) => done(!e && !err)))
export async function unseen({ plugin, seed, count }) {
  const { commandsIn } = await import(pathToFileURL(path.join(plugin, 'hooks/words.ts')))
  const make = catter(seed), missed = []
  let ran = 0
  await inTurn(Array.from({ length: count }, make), async cmd => {
    const files = await got(cmd), seen = new Set(commandsIn(cmd).filter(c => c.words.includes('cat')).flatMap(c => c.words)), not = files.filter(f => !seen.has(f))
    ran += files.length
    // Of one with an error in it, bash runs what it still can, as if the rest had ended. And in a `"${x:-'$(…)'}"` it takes the `$'` of a `$'\''`
    // for a `$` and a quote.
    if (not.length && !/:-[^}]*'\$\([^]*\$'[^']*\\'/.test(cmd) && await isValid(cmd)) missed.push(JSON.stringify({ cmd, not }))
  })
  return { missed, ran }
}

// Lines with one or two keys, their values made of quotes, escapes, comments and what else a reader may stop at.
const liner = seed => {
  const { upTo, pick } = random(seed)
  const BITS = ['abc', 'Sup3rS3cr', 'X9y8Z7', 'hunter', '-', '/', '.', ',', '!', '=', ':', '#', ' #', ' ', '  ', ';', '; ', ' && ', '&', '|', '(', ')', '<', '>', '\\', '\\\\', '\\"', "\\'", '\\$', '\\ ', '\\`', '"', "'", '`', '$', '{', '}', '*', '\t']
  const bits = (max, but = /^$/) => Array.from({ length: 1 + upTo(max) }, () => pick(BITS)).filter(b => !but.test(b)).join('')
  // a variable that has no value, each another one, with a text for it
  let nth = 0
  const given = () => `\${X${nth++ % 90}${pick([':-', '-', ':=', ':-', ':?'])}${bits(2, /["'`{}$\\]/)}}`
  const piece = () => pick([() => bits(3), () => bits(3), given, () => `"${bits(1, /^"$/)}${given()}"`, () => `"${bits(4, /^"$/)}"`, () => `'${bits(4, /^\\?'$/)}'`, () => `$'${bits(3, /^(?:'|\\)$/)}'`])()
  const one = key => `${pick(['', '', 'export '])}${key}${pick(['=', '=', '=', '=', '= ', ' = ', ': '])}${Array.from({ length: 1 + upTo(3) }, piece).join('')}`
  return () => one('KEY') + (upTo(4) ? '' : pick(['; ', ' ', ' && ', ';']) + one('OTHER'))
}
// the dotenv package's pattern for a line, and what it does with the value
const DOTENV = /^\s*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/
const dotenv = line => { const m = DOTENV.exec(line); return m ? { [m[1]]: (m[2] ?? '').trim().replace(/^(['"`])([\s\S]*)\1$/, '$2') } : {} }
// Python's: a quoted value ends the line but for a comment, and one without quotes at a blank and a `#`. What it takes from
// `KEY= # comment` is left out, as that is mostly one.
const python = line => {
  const m = /^\s*(?:export[ \t]+)?([^=#\s]+)[ \t]*=[ \t]*(.*)$/.exec(line), v = m?.[2] ?? '', q = /^(?:'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)")[ \t]*(?:#.*)?$/.exec(v)
  return !m || v[0] === '#' || (/^['"]/.test(v) && !q) ? {} : { [m[1]]: q ? (q[1]?.replace(/\\([\\'])/g, '$1') ?? q[2].replace(/\\([\\'"])/g, '$1')) : v.replace(/\s+#.*/, '').trimEnd() }
}
// What bash has under each key once it ran a line, all of them in one go. Each answer has the number of its line, as a crafted one can
// have bash answer twice.
const sourced = lines => new Promise(done => {
  const bash = spawn('bash', ['-c', `PATH=/none; n=0; while IFS= read -r -d '' line; do ( trap 'printf "%s\\0" "$n" "\${KEY-}" "\${OTHER-}" >&3' EXIT; eval "$line" ); ((n++)); done`], { env: { PATH: '/usr/bin:/bin' }, cwd: NOWHERE, stdio: ['pipe', 'ignore', 'ignore', 'pipe'], timeout: 60_000 })
  let out = ''
  bash.stdio[3].on('data', d => { out += d })
  bash.on('close', () => { const all = out.split('\0'), by = lines.map(() => ({})); for (let i = 0; i + 2 < all.length; i += 3) by[all[i]] = { KEY: all[i + 1], OTHER: all[i + 2] }; done(by) })
  bash.stdin.end(lines.map(l => `${l}\0`).join(''))
})
export async function misread({ plugin, seed, count }) {
  const { envValues, isEnvSecret } = await import(pathToFileURL(path.join(plugin, 'hooks/env.ts')))
  const make = liner(seed), lines = Array.from({ length: count }, make), byBash = await sourced(lines), wrong = [], read = { bash: 0, node: 0, dotenv: 0, python: 0 }
  lines.forEach((line, i) => {
    const known = envValues(line)
    // Whether the values redact knows leave no more of one than its quotes, the name of a variable and a letter or two. A known value is found
    // with backslashes in it too.
    const bare = s => s.replaceAll('\\', '').replace(/\$\{X\d+/g, '${')
    const isKnown = (key, value) => known.filter(x => x.key === key && isEnvSecret('PASSWORD', x.value, x.isLiteral)).map(x => bare(x.value)).sort((a, b) => b.length - a.length).reduce((rest, x) => rest.split(x).join('\n'), bare(value)).replace(/[^A-Za-z0-9]/g, '').length < 3
    // A `$` or a backtick that no quotes keep is another text once bash ran the line, one that a backslash ends goes on on the next,
    // and `KEY = a` runs a command. What stands for a `>(…)` is a file that bash makes. Of a `${…}` behind a backslash or in single quotes
    // beside one that is not, redact knows no text in which the one is as it stands and the other worked out.
    const own = line.replace(/\$\{X\d+:?[-=][^{}$`]*\}/g, 'x'), isLive = /[<>]\(|\\\$\{X|'[^']*\$\{X[^]*\$\{X|\$\{X[^]*'[^']*\$\{X/.test(line) || /[$`]/.test(own.includes('"') ? own : own.replace(/\\[^]|\$'(?:[^'\\]|\\.)*'|'[^']*'/g, '')) || /\\$/.test(line) || !/KEY=\S/.test(line)
    // Two keys on a line, a `;` or what looks like a key behind quotes, and a `$'…'` are a shell's alone. A backtick that nothing closes
    // starts a command, or a text in quotes, and redact takes it for one of them by the blanks in it, as it does what looks like a `$(…)`.
    const others = /OTHER|\$'|KEY=.*['"]\s+\w+=|['"`]\s*(?:;|&&|\|\|)|[=:]\s*["']?(?:`|\$\()/.test(line) ? {} : { node: parseEnv(line), dotenv: dotenv(line), python: python(line) }
    for (const [by, got] of Object.entries({ bash: isLive ? {} : byBash[i], ...others })) for (const key of ['KEY', 'OTHER']) {
      const value = got[key]
      // node ends a value at an escaped quote, and leaves its backslash; in a URL a `&` or a bracket ends none, as it does in bash,
      // which takes a bracket at the start for an array
      if ((by === 'node' && value?.endsWith('\\')) || (by === 'bash' && (/^[&|<>()]/.test(line.split(`${key}=${value}`)[1] ?? '') || line.includes(`${key}=(`)))) continue
      if (!value || value.includes('\n') || /^\$[A-Za-z_]+$/.test(value) || !isEnvSecret('PASSWORD', value.replace(/\$\{X\d+:\?[^}]*\}|\$\{X\d+|\W/g, ''))) continue
      read[by]++
      if (!isKnown(key, value)) wrong.push(JSON.stringify({ line, by, key, value, known: known.filter(x => x.key === key).map(x => x.value) }))
    }
  })
  return { wrong, read }
}
