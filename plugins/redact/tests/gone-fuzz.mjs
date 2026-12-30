// Random mixes of what real git, tar, diff and a loop print of env files that are gone, each with something printed before it and
// a filter behind it. live.mjs runs this as `shell`. For ../hooks/printed.ts, and `printedBy` in ../hooks/calls.ts: the name of
// such a file can stand far from its lines, or nowhere, and every token in them still has to be known. A plain word of another
// file has to stay, where nothing filters what is printed.
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { inTurn, random } from './shell-fuzz.mjs'

// each file's token, and a password that is a plain word
const GONE = { old: ['Zx9Qw3Lm7Kp2Vb5N', 'staplehorsecorrect'], moved: ['Yt8Rf4Jn6Hs1Wd3C', 'batteryharborlemon'], cafe: ['Pk5Vz2Gb9Tm4Xq7L', 'violetanchormeadow'], web: ['Mj7Cn3Fw8Rd6Bs2H', 'coppertinselharvest'] }, OTHER = 'marbleorchardlantern'
const envOf = ([token, word], port = 3000) => `# settings\nPORT=${port}\nLOG_LEVEL=info\nNEW_TOKEN=${token}\nDB_PASSWORD=${word}\nAPP_NAME=portal\nREGION=eu-west-1\nCACHE_TTL=300\n`
const NOW = { 'apps/web/.env': 'PORT=3000\nLOG_LEVEL=info\nAPP_NAME=portal\nREGION=eu-west-1\n', 'apps/api/.env': 'PORT=4000\nLOG_LEVEL=debug\n' }

const FIRST = ['', '', 'echo ---; ', 'echo "--- old ---"; ', 'echo "==> old <=="; ', 'echo "==> apps/old <=="; ', 'echo "=== old ==="; ', 'echo "+++ old"; ', 'git diff START HEAD -- README.md; ', 'git diff START HEAD -- README.md | head -7; echo "--- old ---"; ', 'head -3 README.md Makefile; ', 'head -3 apps/web/.env apps/api/.env; ', 'cat README.md; ', 'git log --oneline -3; ', 'diff -u README.md Makefile; ']
const each = (title, then = '') => `for f in $(git ls-tree -r --name-only START apps/old); do ${title}; git show "START:$f"${then}; done`
const SHOW = ['git show START:apps/old/.env', 'git cat-file -p START:apps/old/.env', 'git cat-file -p HASH', 'git show HEAD~1', 'git show HEAD~1 -- apps/old/.env', 'git log -p', 'git log -p -- apps/old', 'git log --graph -p', 'git log -p --reverse', 'git diff START HEAD', 'git diff -R START HEAD', 'git diff -U0 START', 'git diff --no-prefix START', 'git -c diff.mnemonicPrefix=true diff START', 'git diff --no-renames START', 'git diff --word-diff START', 'git diff --color=always START', 'git diff --stat -p START', 'git diff-tree -p START HEAD', 'git format-patch --stdout -1 HEAD~1',
  'git blame START -- apps/old/.env', 'git blame -s START -- apps/old/.env', 'git grep -n TOKEN START', 'git grep -h TOKEN START', 'git archive START apps/old/.env | tar -xO', 'git archive START apps | tar -xvO 2>&1', 'diff <(git show START:apps/old/.env) apps/web/.env', 'diff -u <(git show START:apps/old/.env) README.md', 'diff -c <(git show START:apps/old/.env) apps/web/.env', 'diff -y <(git show START:apps/old/.env) apps/web/.env', 'head README.md <(git show START:apps/old/.env)',
  each('echo "=== $f ==="'), each('echo "--- $f"'), each('echo "==> $f <=="'), each('echo "# $f"'), each('echo "$f:"'), each('echo "$f"'), each("printf '%s\\n```\\n' \"$f\""), each('echo "== $f"', " | sed 's/^/    /'"), 'for c in $(git rev-list --all); do echo "== $c"; git show $c; done', 'show() { git show "START:$1"; }; show apps/old/.env', 'git ls-tree -r --name-only START apps/old | while read -r f; do git show "START:$f"; done']
const THEN = ['', '', '', " | sed 's/^/  /'", " | sed 's/^/> /'", ' | cat -n', " | grep -n ''", " | grep -E 'TOKEN|PASS'", " | grep -nE 'TOKEN|PASS|\\.env'", " | grep -B3 -E 'TOKEN|PASS'", " | grep --color=always TOKEN", " | grep '^[-+]'", ' | tac', ' | sort -u', ' | head -400', ' | cut -c1-90', ' | cut -c2-', " | paste -sd' '", " | tr '\\n' ';'", " | awk '{print NR\": \"$0}'", " | sed 's/^ *//'", ' | cat -A', " | awk '/TOKEN/'"]

export async function unlearnt({ plugin, seed, count }) {
  const load = f => import(pathToFileURL(path.join(plugin, 'hooks', f))), { pathsIn, printedBy } = await load('calls.ts'), { printedValues } = await load('printed.ts'), { isEnvSecret } = await load('env.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-gone-')), env = { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x.example', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x.example' }
  const git = (...args) => String(execFileSync('git', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'] })).trim()
  const put = files => { for (const [p, s] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), s) } }
  const commit = message => { git('add', '-A'); git('commit', '-qm', message) }
  const readme = (port, more) => `# Portal\n\nRun it with:\n\n    make up\n\nPORT=${port} is the default.\n\n    export API_PASSWORD=${OTHER}\n\n## Notes\n\n${more}\n`
  try {
    git('init', '-q', '-b', 'main')
    put({ 'README.md': readme(3000, 'None.'), Makefile: 'up:\n\tdocker compose up\n', 'apps/old/.env': envOf(GONE.old), 'apps/old/deploy.sh': '#!/bin/sh\nset -e\nSTAGE=prod\n./run.sh "$STAGE"\n', 'apps/moved/.env': envOf(GONE.moved), 'apps/café/.env': envOf(GONE.cafe), ...NOW, 'apps/web/.env': envOf(GONE.web) })
    commit('first')
    const start = git('rev-parse', 'HEAD'), hash = git('rev-parse', 'HEAD:apps/old/.env')
    git('rm', '-rq', 'apps/old', 'apps/café'); git('mv', 'apps/moved/.env', 'apps/moved/.env.example')
    put({ 'apps/moved/.env.example': envOf(['', 'your-password-here']), ...NOW, 'README.md': readme(3001, 'More soon.') })
    commit('clean up')
    put({ Makefile: 'up:\n\tdocker compose up -d\n' })
    commit('start')
    const { upTo, pick } = random(seed), missed = [], hidden = []
    let printed = 0, others = 0
    await inTurn(Array.from({ length: count }, () => {
      const first = pick(FIRST), show = pick(SHOW), then = pick(THEN), isAll = first && then && upTo(2)
      return { command: (isAll ? `{ ${first}${show}; }${then}` : first + show + then).replaceAll('START', start.slice(0, 9)).replaceAll('HASH', hash), isWhole: !then }
    }), async ({ command, isWhole }) => {
      const output = await new Promise(done => execFile('bash', ['-c', `exec 2>&1; ${command}`], { cwd: dir, env, maxBuffer: 1 << 26 }, (_, out) => done(out)))
      // as redact.tsx asks for them
      const by = printedBy(command, pathsIn(command, new Map()).vars), whole = by.away[0] ?? by.maybe.find(p => !(p in NOW))
      const known = printedValues(output, { whole, isSure: !by.isMixed && by.away.length > 0, isAny: by.isAny, isRun: true, isHere: p => p in NOW }, () => []).filter(x => (x.isSure || isEnvSecret('X', x.value, x.isLiteral)) && isEnvSecret(x.key, x.value, x.isLiteral)).map(x => x.value)
      const left = [...new Set(known)].sort((a, b) => b.length - a.length).reduce((s, v) => s.replaceAll(v, ''), output.replace(/\x1b\[[\d;]*[mK]/g, ''))
      for (const [token] of Object.values(GONE)) if (output.includes(token)) { printed++; if (left.includes(token)) missed.push(command) }
      if (isWhole && output.includes(OTHER)) { others++; if (!left.includes(OTHER)) hidden.push(command) }
    })
    return { missed: [...new Set(missed)], hidden, printed, others }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
