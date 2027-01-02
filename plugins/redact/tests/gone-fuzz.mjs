// Random mixes of what real git, tar, diff and a loop print of env files that are gone, or stand-ins for ssh and the like of one
// elsewhere, each with something printed before it, a way it goes on (a variable, a file, a function, another shell) and a filter
// behind it. live.mjs runs this as `shell`. For
// ../hooks/printed.ts, and `printedBy` in ../hooks/calls.ts: the name of such a file can stand far from its lines, or nowhere, and
// every token in them still has to be known. So has a password that is a plain word where the command names that file and prints
// nothing else; one of another file has to stay, where nothing filters what is printed.
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { inTurn, random } from './shell-fuzz.mjs'

// Each file's token, and a password that is a plain word. The same letters turned round are a key and a password in two addresses,
// whose host and port can look like a file and a line in it.
const GONE = { old: ['Zx9Qw3Lm7Kp2Vb5N', 'staplehorsecorrect'], moved: ['Yt8Rf4Jn6Hs1Wd3C', 'batteryharborlemon'], cafe: ['Pk5Vz2Gb9Tm4Xq7L', 'violetanchormeadow'], web: ['Mj7Cn3Fw8Rd6Bs2H', 'coppertinselharvest'], next: ['Hd6Lk8Sv3Bw5Qz9T', 'magnetwillowcanyon'], far: ['Uf2Xc7Pn4Gj9Rb6M', 'saddlecometpepper'] }, OTHER = 'marbleorchardlantern'
const turned = word => [0, 6, 3].map(n => word.slice(n) + word.slice(0, n))
const secretsOf = token => [0, 5, 9].map(n => token.slice(n) + token.slice(0, n))
const envOf = ([token, word], port = 3000, is = '=', [, key, password] = secretsOf(token), [first, second, old] = turned(word)) => `# settings\nPORT=${port}\nLOG_LEVEL=info\nNEW_TOKEN=${token}\nDB_PASSWORD${is}${first}\n2FA_SECRET=${second}\n# OLD_PASSWORD${is}${old}\nDSN_TOKEN=https://${key}@o1.example.com:443/1\nTOKEN_URL=https://app.user:${password}@api.example.com:8443/v1\nAPP_NAME=portal\nREGION=eu-west-1\nCACHE_TTL=300\n`

// What gets at another machine, a container or another user, for tests: each runs its command in a folder under `top`, whose files it
// calls /srv/…, and `docker exec` has the values of its .env as variables. A shell of Windows, and `ssh win`, prints the file that its
// command ends with, `type C:\app\.env`, and `docker logs` the file out.log. The folder to put first on the PATH.
export const elsewhere = (top, files) => {
  const far = path.join(top, 'far'), bin = path.join(top, 'bin')
  for (const [p, s] of Object.entries(files)) { const at = path.join(far, 'srv', p); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, s) }
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/bash
far='${far}' name=\${0##*/}
win() { local f="$*"; f=\${f##* }; f=\${f//[\\"\\']/}; f=\${f//\\\\//}; f=\${f%\\}}; sed 's/$/\\r/' "$far/srv\${f#C:}"; exit; }
case "$name $*" in cmd.exe*|powershell.exe*|'ssh win type '*) win "$@";; 'docker logs '*) cat "$far/srv/app/out.log"; exit;; esac
if [ $name = scp ]; then from=\${1#*:}; exec cp "\${from//\\/srv/$far/srv}" "$2"; fi
[ "$name $1" = 'docker ps' ] && { echo app; exit; }
[ $name = docker ] && shift
while [[ $1 == -* ]]; do [[ $1 == -[oue] ]] && shift; shift; done
[ $name = sudo ] || shift
cd "$far/srv/app"
case $name in docker) set -a; . ./.env; set +a;; ssh) [ $# = 0 ] || set -- bash -c "$*";; esac
[ $# = 0 ] && set -- bash
case "$*" in *'< '*) "\${@//\\/srv/$far/srv}";; bash|sh|'bash -s'|'bash -c bash'|'bash -c bash -s'*|*xargs*|*'read -r'*) sed "s#/srv#$far/srv#g" | "\${@//\\/srv/$far/srv}";; *) "\${@//\\/srv/$far/srv}";; esac 2>&1 | sed "s#$far##g"
`, { mode: 0o755 })
  for (const n of ['sudo', 'docker', 'scp', 'cmd.exe', 'powershell.exe']) fs.symlinkSync('ssh', path.join(bin, n))
  return bin
}
const NOW = { 'apps/web/.env': 'PORT=3000\nLOG_LEVEL=info\nAPP_NAME=portal\nREGION=eu-west-1\n', 'apps/api/.env': 'PORT=4000\nLOG_LEVEL=debug\n' }

const FIRST = ['', '', 'echo ---; ', 'echo "--- old ---"; ', 'echo "==> old <=="; ', 'echo "==> apps/old <=="; ', 'echo "=== old ==="; ', 'echo "+++ old"; ', 'git diff START HEAD -- README.md; ', 'git diff START HEAD -- README.md | head -7; echo "--- old ---"; ', 'head -3 README.md Makefile; ', 'head -3 apps/web/.env apps/api/.env; ', 'cat README.md; ', 'git log --oneline -3; ', 'diff -u README.md Makefile; ']
// and what prints no other file
const BESIDE = ['', '', '', 'hostname; ', 'npm --version; ', 'umask 077; shopt -s extglob; ', 'i=$((1+1)); echo "$((i+1)) files"; ', 'case x in x) true;; *) false;; esac; ', 'for ((i=0;i<1;i++)); do echo "== $i"; continue; done; ', "cat > n.txt <<'E2'\nsome text here, and more\nE2\n", 'git diff --cached --name-only; ', 'git cat-file -t HEAD; ', 'git show --stat -M HEAD; ', "sed -i 's/a/b/' n.txt 2>/dev/null; ", 'wc -l README.md; ', 'docker ps; ', '[ -n "$(head -1 README.md)" ] && ', 'y=$(cat Makefile); ',
  // one that is read, but only counted, looked through, saved or given to what does something else with it
  'grep -q up Makefile && ', 'grep -rl Portal . ; ', 'grep -c . README.md; ', 'cat README.md | sort | wc -l; ', 'cat README.md > /dev/null; ', 'cat README.md &> /dev/null; ', "sed 's/a/b/' README.md > n.md; ", 'cat Makefile >> n.md; ', 'cat README.md | tee n.md > /dev/null; ', 'diff -q README.md Makefile; ', "find . -name '*.md' -exec grep -l Portal {} +; ", "find . -name '*.md' -exec wc -l {} \\;; ",
  'docker exec app grep -q set /srv/app/run.sh; ', 'ssh web grep -c set /srv/app/run.sh; ', "cat Makefile | ssh web 'cat > /dev/null'; ", 'cat Makefile | python3 -c "import sys; print(len(sys.stdin.read()))"; ', 'od -An -tx1 -N8 /dev/urandom; ', 'jq -n 1 2>/dev/null; ']
const each = (title, then = '') => `for f in $(git ls-tree -r --name-only START apps/old); do ${title}; git show "START:$f"${then}; done`
// those that name one file, and print that alone
const NAMED = ['git show START:apps/old/.env', 'git cat-file -p START:apps/old/.env', 'git show HEAD~1 -- apps/old/.env', 'git log -p -- apps/old/.env', 'git diff START HEAD -- apps/old/.env', 'git diff START HEAD -- apps/old/.env | tail -n +6', 'git blame START -- apps/old/.env', 'git blame -s START -- apps/old/.env', 'git blame -c START -- apps/old/.env', 'diff -c <(git show START:apps/old/.env) apps/web/.env', 'git archive START apps/old/.env | tar -xO', 'F=apps/old/.env; git show "START:$F"', 'show() { git show "START:$1"; }; show apps/old/.env', 'while read -r f; do git show "START:$f"; done <<< apps/old/.env',
  'echo apps/old/.env; git show START:apps/old/.env', 'git show 1.x:apps/old/.env', 'git archive START | tar -xO apps/old/.env', 'tar -xOf b.tar apps/old/.env',
  // one on another machine, of another user or in a container, by what the shell there has itself, and a copy of one
  'ssh web cat /srv/app/.env', "ssh web 'while read -r l; do echo \"$l\"; done < /srv/app/.env'", "sudo bash -c 'mapfile -t a < /srv/app/.env; printf \"%s\\n\" \"${a[@]}\"'", "docker exec app sh -c '. /srv/app/.env; echo \"NEW_TOKEN=$NEW_TOKEN\"; echo \"DB_PASSWORD=$DB_PASSWORD\"'", "echo 'cat /srv/app/.env' | ssh web", 'scp web:/srv/app/.env c.yml; cat c.yml; rm c.yml',
  `ssh -o "StrictHostKeyChecking no" web 'cat /srv/app/.env'`, `docker exec -e "A=b c" app sh -c 'cat /srv/app/.env'`, 'sudo dd if=/srv/app/.env of=c.txt status=none; cat c.txt; rm c.txt',
  // on Windows
  'cmd.exe /c "type C:\\app\\.env"', "cmd.exe /d /c type 'C:\\app\\.env'", 'powershell.exe -NoProfile -Command "Get-Content C:\\app\\.env"', "powershell.exe -c 'gc -Raw C:\\app\\.env'", "ssh win 'type C:\\app\\.env'", 'powershell.exe -Command "& {Get-Content C:\\app\\.env}"', 'cmd.exe /c "@type C:\\app\\.env"',
  // by a hash that git is asked for first
  "git ls-tree -r START | grep 'old/.env$' | awk '{print $3}' | xargs git cat-file -p", "for h in $(git ls-tree -r START | awk '/old\\/.env/ {print $3}'); do git show $h; done", 'while read -r h; do git cat-file -p $h; done < <(git rev-parse START:apps/old/.env)',
  "git cat-file -p $(git ls-tree START apps/old/.env | awk '{print $3}')", 'h=$(git rev-parse START:apps/old/.env); git show $h', 'git rev-parse START:apps/old/.env | git cat-file --batch',
  'read -r h <<< "$(git rev-parse START:apps/old/.env)"; git show $h', 'read -r _ _ h _ <<< "$(git ls-tree START apps/old/.env)"; git cat-file -p $h', 'mapfile -t hs < <(git rev-parse START:apps/old/.env); git show "${hs[0]}"', 'while read -r _ _ h _; do git show $h; done <<< "$(git ls-tree START apps/old/.env)"', 'git cat-file --batch <<< "$(git rev-parse START:apps/old/.env)"',
  'show() { git show "$1"; }; show $(git rev-parse START:apps/old/.env)', 'set -- $(git ls-tree START apps/old/.env); git show $3', 'git rev-parse START:apps/old/.env > c.txt; git show $(cat c.txt); rm c.txt', 'git rev-parse START:apps/old/.env > c.txt; xargs git show < c.txt; rm c.txt',
  "git log --raw --no-abbrev --diff-filter=D -- apps/old/.env | awk '/^:/{print $3}' | xargs -n1 git cat-file -p", "h=$(git diff --raw --no-abbrev START HEAD -- apps/old/.env | awk '{print $3}'); git show $h", "git diff-tree -r START HEAD -- apps/old/.env | awk '{print $3}' | xargs git show", "echo START:apps/old/.env | git cat-file --batch-check='%(objectname)' | git cat-file --batch",
  "git diff-tree -r START HEAD | grep old/.env | awk '{print $3}' | xargs git show", "git diff-index START | grep 'old/.env$' | cut -d' ' -f3 | git cat-file --batch", "git log --raw --no-abbrev --format=%h -- apps/old/.env | awk '/^:/{print $3}' | head -1 | xargs git show", 'b() { git cat-file --batch <<E2\nSTART:apps/old/.env\nE2\n}; b', "b() { git cat-file --batch-check <<'E2' | cut -d' ' -f1 | xargs git show\nSTART:apps/old/.env\nE2\n}; b",
  // by a name that it gets from a text: a heredoc, a group, a loop, a filter or a file in between
  'b() { xargs -n1 git show <<E2\nSTART:apps/old/.env\nE2\n}; b', "b() { while read -r f; do git show \"START:$f\"; done <<'E2'\napps/old/.env\nE2\n}; b", 'b() { cat <<E2 | sort -u | xargs git show\nSTART:apps/old/.env\nE2\n}; b', 'mapfile -t fs <<E2\nSTART:apps/old/.env\nE2\ngit show "${fs[0]}"', '{ echo START:apps/old/.env; } | git cat-file --batch', '(cd apps; echo START:apps/old/.env) | xargs git show', 'for d in old; do echo START:apps/$d/.env; done | while read -r f; do git show "$f"; done', 'echo START:apps/old/.env | sort | tr -d x | xargs -I% git show %',
  "printf 'START:apps/%s/.env\\n' old | xargs git show", "d=old; printf -v f 'START:apps/%s/.env' \"$d\"; git show $f", 'f=$(printf "%s:%s" START apps/old/.env); git show "$f"', 'echo apps/old/.env > c.txt; git show "START:$(cat c.txt)"; rm c.txt', 'echo START:apps/old/.env > c.txt; xargs -a c.txt git show; rm c.txt', 'git cat-file --batch < <(echo START:apps/old/.env)', "echo START:apps/old/.env | bash -c 'read -r f; git show \"$f\"'",
  'b() { docker exec -i app xargs cat <<E2\n/srv/app/.env\nE2\n}; b', "echo /srv/app/.env | ssh web 'while read -r f; do cat \"$f\"; done'", "{ echo 'cd /srv/app'; echo 'cat .env'; } | ssh web bash", "echo 'cat /srv/app/.env' > c.txt; ssh web bash < c.txt; rm c.txt",
  // by a hash that is taken from a log in any way, by what a function says, by a part of a variable, by what a script is given, and as a patch
  "git log --raw --no-abbrev --format=%H -- apps/old/.env | sed -nE 's/.* ([0-9a-f]{40}) 0{40} D.*/\\1/p' | xargs git show", "git log --raw --format=%h -- apps/old/.env | while read m1 m2 a b s f; do [ \"$s\" = D ] && git cat-file -p $a; done", "git log --raw --no-abbrev --oneline -1 -- apps/old/.env | sed 1d | awk '{print $3}' | xargs git show",
  'n() { echo START:apps/old/.env; }; git show $(n)', "n() { printf 'START:%s/.env' \"$1\"; }; n apps/old | xargs git show", 'b() { (xargs git show) <<E2\nSTART:apps/old/.env\nE2\n}; b', "b() { (while read -r f; do git show \"START:$f\"; done) <<'E2'\napps/old/.env\nE2\n}; b",
  'p=x:apps/old/.env.bak; p=${p%.bak}; git show "START:${p#*:}"', 'f=apps/web/.env; git show "START:${f/web/old}"', 'd=apps/old/x.txt; git show START:${d%/*}/.env', 'for p in web:/srv/app/.env; do ssh ${p%%:*} cat ${p#*:}; done', "b() { bash -s -- apps/old <<'E2'\ngit show \"START:$1/.env\"\nE2\n}; b", "b() { ssh web bash -s -- /srv/app/.env <<'E2'\ncat \"$1\"\nE2\n}; b",
  'c=(git show START:apps/old/.env); "${c[@]}"', "c='git show'; $c START:apps/old/.env", 'run() { "$@"; }; run git show START:apps/old/.env', 'dc() { docker exec app "$@"; }; dc cat /srv/app/.env', 'c="cat /srv/app/.env"; ssh web "$c"', 'git show "START:apps/old/$(basename x/.env)"',
  'n() { local n=$1; shift; for i in $(seq "$n"); do "$@" && break; done; }; n 3 git show START:apps/old/.env', 'n() { echo "== $1"; "${@:2}"; }; n old docker exec app cat /srv/app/.env', 'g() { git --no-pager "$@"; }; g log -1 --stat; g show START:apps/old/.env', 'n() { local h=$1; shift; ssh "$h" "$@"; }; n web cat /srv/app/.env', 'n() { eval "$*"; }; n git show START:apps/old/.env',
  'n() { local c=("$@"); "${c[@]}"; }; n git show START:apps/old/.env', "c='cd . && git show START:apps/old/.env'; eval \"$c\"", "c='git show'; c+=' START:apps/old/.env'; $c", "c='cd /srv/app; cat .env'; ssh web \"bash -c '$c'\"",
  "for c in 'git log -1 --stat' 'git show START:apps/old/.env'; do $c; done", "for c in 'ls /srv' 'cat /srv/app/.env'; do ssh web \"$c\"; done", "c='docker exec app'; $c cat /srv/app/.env", "c='show START:apps/old/.env'; git $c", 'c=(-p -- apps/old/.env); git log "${c[@]}"', "b() { set -- show START:apps/old/.env; git \"$@\"; }; b",
  'git diff-tree -Rp START HEAD -- apps/old/.env', "git diff-tree -ap START HEAD -- apps/old/.env | grep '^-'", 'git diff-index -pR START -- apps/old/.env',
  // where another command only gives a name, or lists some
  'docker exec $(docker ps -qf name=app) cat /srv/app/.env', 'C=$(docker ps -q | head -1); docker exec "$C" cat /srv/app/.env', 'docker ps; docker exec app cat /srv/app/.env', 'for h in $(head -1 <<< web); do ssh $h cat /srv/app/.env; done', 'ssh web ls -a /srv/app; ssh web cat /srv/app/.env',
  // held against another by way of a file or under a label
  'git show START:apps/old/.env > c.yml; diff -u c.yml apps/web/.env; rm c.yml', 't=$(mktemp); ssh web cat /srv/app/.env > "$t"; diff -u apps/web/.env "$t"; rm "$t"', 'diff -u --label old --label new <(git show START:apps/old/.env) apps/web/.env', 'git show START:apps/old/.env > c.txt; git diff --no-index c.txt apps/web/.env; rm c.txt',
  'echo apps/old/.env | xargs -I{} git show START:{}', 'files=(apps/old/.env); for f in "${files[@]}"; do git show "START:$f"; done', 'd=$(mktemp -d); git archive START | tar -x -C "$d"; cat "$d/apps/old/.env"; rm -rf "$d"', 'diff <(git show START:apps/old/.env) apps/web/.env',
  // saved, with nothing said of it
  'scp web:/srv/app/.env c.yml > /dev/null 2>&1; cat c.yml; rm c.yml', 'sudo dd if=/srv/app/.env of=c.txt &> /dev/null; cat c.txt; rm c.txt', 'sudo sort -o c.txt /srv/app/.env > /dev/null; sort -u c.txt; rm c.txt', 'ssh web cat /srv/app/.env | tee c.txt > /dev/null; cat c.txt; rm c.txt',
  'git archive -v -o c.tar START &> /dev/null; tar -xOf c.tar apps/old/.env; rm c.tar', 'git diff --output=c.txt START HEAD -- apps/old/.env > /dev/null; cat c.txt; rm c.txt', 'd=$(mktemp -d); tar -xvf b.tar -C "$d" > /dev/null; cat "$d/apps/old/.env"; rm -rf "$d"']
const SHOW = [...NAMED, 'git diff --no-prefix START HEAD', 'git -c diff.mnemonicPrefix=true diff START', 'git diff START HEAD -- Makefile README.md; diff -u --label old --label new README.md <(git show START:apps/old/.env)', 'git diff --color=always START HEAD', 'git show 1.x', 'git diff 1.x HEAD', 'git diff release.md', 'git grep -h TOKEN 1.x', 'git log -p -- apps/next.js', 'git diff --color-words START HEAD', 'git show --color-words HEAD~1', "ssh web 'grep -rh TOKEN /srv/example.com'", 'docker exec app env', "docker exec app sh -c 'echo \"NEW_TOKEN=$NEW_TOKEN\"'", 'grep -ah TOKEN b.tar', 'tar -xOf b.tar', 'git cat-file -p HASH', 'git show HEAD~1', 'git log -p', 'git log -p -- apps/old', 'git log --graph -p', 'git log -p --reverse', 'git diff START HEAD', 'git diff -R START HEAD', 'git diff -U0 START', 'git diff --no-prefix START', 'git -c diff.mnemonicPrefix=true diff START', 'git diff --no-renames START', 'git diff --word-diff START', 'git diff --color=always START', 'git diff --stat -p START', 'git diff-tree -p START HEAD', 'git format-patch --stdout -1 HEAD~1',
  'git grep -n TOKEN START', 'git grep -h TOKEN START', 'git grep TOKEN START | cut -d: -f3-', 'git reflog -p', 'git fast-export HEAD', 'git archive START apps | tar -xvO 2>&1', 'd=$(mktemp -d); git archive START | tar -x -C "$d"; grep -rh TOKEN "$d"; rm -rf "$d"', 'diff -u <(git show START:apps/old/.env) README.md', 'diff -c <(git show START:apps/old/.env) apps/web/.env', 'diff -y <(git show START:apps/old/.env) apps/web/.env', 'head README.md <(git show START:apps/old/.env)',
  each('echo "=== $f ==="'), each('echo "--- $f"'), each('echo "==> $f <=="'), each('echo "# $f"'), each('echo "$f:"'), each('echo "$f"'), each("printf '%s\\n```\\n' \"$f\""), each('echo "== $f"', " | sed 's/^/    /'"), 'for c in $(git rev-list --all); do echo "== $c"; git show $c; done', 'git ls-tree -r --name-only START apps/old | while read -r f; do git show "START:$f"; done']
// How what `s` prints gets to the filter `t` behind it, by way of a file `o` in some.
const ON = [(s, t) => s + t, (s, t) => s + t, (s, t) => s + t, (s, t) => `{ ${s}; } 2>&1${t}`, (s, t) => `(${s})${t}`, (s, t) => `f() { ${s}; }; f${t}`, (s, t) => `function f { ${s}; }; f${t}`, (s, t) => `x=$(${s}); echo "$x"${t}`, (s, t) => `x="$(${s} 2>&1)"\nprintf '%s\\n' "$x"${t}`, (s, t) => `cat <(${s})${t}`, (s, t) => `cat <<< "$(${s})"${t}`, (s, t) => `bash <<'E'${t}\n${s}\nE`,
  (s, t, o) => `{ ${s}; } > ${o}; cat ${o}${t}; rm ${o}`, (s, t, o) => `{ ${s}; } &> ${o} && cat ${o}${t} && rm ${o}`, (s, t, o) => `{ ${s}; } | tee ${o}${t}; rm ${o}`, (s, t) => `mapfile -t L < <(${s}); printf '%s\\n' "\${L[@]}"${t}`, (s, t) => `{ ${s}; } \\\n ${t}`]
// Joined by a `,`, a value is masked with what blame, `diff -c` or a search has put before the next line, and not known by itself.
const LISTED = ' | paste -sd,', isLabelled = show => /git blame|diff -c |git grep/.test(show)
const THEN = ['', '', '', ' | cat -v', " | sed -n 'l 0'", " | tr -cd '[:print:]\\n'", " | sed 's/^/  /'", " | sed 's/^/> /'", ' | cat -n', " | grep -n ''", " | grep -E 'TOKEN|PASS'", " | grep -nE 'TOKEN|PASS|\\.env'", " | grep -B3 -E 'TOKEN|PASS'", " | grep --color=always TOKEN", " | grep '^[-+]'", ' | tac', ' | sort -u', ' | head -400', ' | head -n 400', ' | tail -n +1', ' | cut -d = -f 1-', ' | sort -k 1', ' | cut -c1-90', ' | cut -c2-', " | paste -sd' '", " | tr '\\n' ';'", " | awk '{print NR\": \"$0}'", " | sed 's/^ *//'", ' | cat -A', " | awk '/TOKEN/'",
  // with an option that takes a word, and all on one line
  ' | sort -T /tmp -S 10M', ' | less -p PASS', " | nl -w 3 -s ': '", ' | strings -e s', " | awk '{print}' OFS=x", " | grep --label old -H ''", " | grep -Hn ''", ' | jq -R .', LISTED, " | tr '\\n' ' '", ' | cut -d x -f 1-', " | tr '\\n' '\\0'"]

export async function unlearnt({ plugin, seed, count }) {
  const load = f => import(pathToFileURL(path.join(plugin, 'hooks', f))), { isEnvPath, mayLose, pathsIn, printedBy } = await load('calls.ts'), { filesNamed, printedValues } = await load('printed.ts'), { isEnvSecret } = await load('env.ts')
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'redact-gone-')), dir = path.join(top, 'work'), bin = elsewhere(top, { 'app/.env': envOf(GONE.far), 'app/run.sh': 'set -e\n', 'example.com/.env': envOf(GONE.far) }), env = { PATH: `${bin}:${process.env.PATH}`, HOME: top, TMPDIR: top, LC_ALL: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x.example', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x.example' }
  const git = (...args) => String(execFileSync('git', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'] })).trim()
  const put = files => { for (const [p, s] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), s) } }
  const commit = message => { git('add', '-A'); git('commit', '-qm', message) }
  const readme = (port, more) => `# Portal\n\nRun it with:\n\n    make up\n\nPORT=${port} is the default.\n\n    export API_PASSWORD=${OTHER}\n\n## Notes\n\n${more}\n`
  try {
    fs.mkdirSync(dir)
    git('init', '-q', '-b', 'main')
    put({ 'README.md': readme(3000, 'None.'), Makefile: 'up:\n\tdocker compose up\n', 'apps/old/.env': envOf(GONE.old, 3000, [' = ', '\t=\t', '= ', ' ='][seed % 4]), 'apps/old/deploy.sh': '#!/bin/sh\nset -e\nSTAGE=prod\n./run.sh "$STAGE"\n', 'apps/moved/.env': envOf(GONE.moved, 3000, ': '), 'apps/café/.env': envOf(GONE.cafe), 'apps/next.js/.env': envOf(GONE.next), 'apps/next.js/index.js': 'export {}\n', '.gitignore': 'b.tar\n', ...NOW, 'apps/web/.env': envOf(GONE.web) })
    commit('first')
    // names that look like a file's, for a branch and a folder
    for (const name of ['1.x', 'release.md']) git('branch', name)
    git('archive', '-o', 'b.tar', 'HEAD')
    const start = git('rev-parse', 'HEAD'), hash = git('rev-parse', 'HEAD:apps/old/.env')
    git('rm', '-rq', 'apps/old', 'apps/café', 'apps/next.js/.env'); git('mv', 'apps/moved/.env', 'apps/moved/.env.example')
    put({ 'apps/moved/.env.example': envOf(['', 'your-password-here']), ...NOW, 'README.md': readme(3001, 'More soon.') })
    commit('clean up')
    put({ Makefile: 'up:\n\tdocker compose up -d\n' })
    commit('start')
    const { upTo, pick } = random(seed), missed = [], hidden = []
    let printed = 0, words = 0, others = 0
    await inTurn(Array.from({ length: count }, (_, i) => {
      // a third names its file, and prints nothing else
      const isAlone = !upTo(3), first = pick(isAlone ? BESIDE : FIRST), show = pick(isAlone ? NAMED : SHOW), by = pick(THEN), then = by === LISTED && isLabelled(show) ? '' : by, isAll = first && upTo(2), all = isAll ? first + show : show
      const command = (isAll ? '' : first) + pick(ON)(all, then, `o.${i}`)
      return { command: command.replaceAll('START', start.slice(0, 9)).replaceAll('HASH', hash).replace(/\bc\.(?=(?:yml|txt|tar)\b)/g, `c${i}.`), isWhole: !then, isAlone }
    }), async ({ command, isWhole, isAlone }) => {
      const output = await new Promise(done => execFile('bash', ['-c', `exec 2>&1; ${command}`], { cwd: dir, env, maxBuffer: 1 << 26, timeout: 60_000 }, (_, out) => done(out)).stdin.end())
      // as redact.tsx asks for them: a line that another file named has too is that one's, but for what another of these commands saved
      const { paths, vars } = pathsIn(command, new Map()), isLost = mayLose(command, vars, [dir]), by = printedBy(command, vars, p => { const st = fs.statSync(path.resolve(dir, p), { throwIfNoEntry: false }); return st?.isFile() ? 'file' : st?.isDirectory() ? 'dir' : st ? 'other' : isLost(p) ? undefined : 'none' }), saved = new Set([...by.into, ...by.taken]), whole = by.away[0] ?? by.here.find(p => p.includes('$')), other = by.maybe.find(p => !(p in NOW)), isKept = p => saved.has(p) || saved.has(`/${p}`)
      const read = p => { const at = path.resolve(dir, p); try { return fs.statSync(at).isFile() ? fs.readFileSync(at, 'utf8') : '' } catch { return '' } }, held = [...new Set([...paths, ...filesNamed(output)].flatMap(p => [p, p.replace(/^[^:]*:/, '')]))].filter(p => !isEnvPath(p) && !isKept(p) && !/^(?:\.\/)?(?:o\.|c)\d+/.test(p)).map(read).filter(t => t && !t.includes('\0'))
      const known = printedValues(output, { whole: whole ?? other, isSure: !by.isMixed && whole !== undefined, isAny: by.isAny, isRun: true, isHere: p => p in NOW, isKept }, () => []).filter(x => !(x.line && held.some(t => t.includes(x.line))) && (x.isSure || isEnvSecret('X', x.value, x.isLiteral)) && isEnvSecret(x.key, x.value, x.isLiteral)).map(x => x.value)
      const without = text => [...new Set(known)].sort((a, b) => b.length - a.length).reduce((s, v) => s.replaceAll(v, ''), text), left = without(output.replace(/\x1b\[[\d;]*[mK]/g, ''))
      // what stands right behind a value, such as a colour that `cat -v` wrote out, is no part of it: it can come back by itself
      const isLeft = x => left.includes(x) || (output.includes(`=${x}`) && without(x) === x)
      for (const token of Object.values(GONE).flatMap(([t]) => secretsOf(t))) if (output.includes(token)) { printed++; if (isLeft(token)) missed.push(command) }
      if (isAlone) for (const word of Object.values(GONE).flatMap(([, w]) => turned(w))) if (output.includes(word)) { words++; if (isLeft(word)) missed.push(command) }
      if (isWhole && output.includes(OTHER)) { others++; if (!left.includes(OTHER)) hidden.push(command) }
    })
    return { missed: [...new Set(missed)], hidden, printed, words, others }
  } finally { fs.rmSync(top, { recursive: true, force: true }) }
}
