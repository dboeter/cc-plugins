// An env file and the ways its values come back in ordinary output, for ../hooks/gaps.test.ts and live.mjs. The values are
// made up. They are split where a secret scanner, or redact itself, would take them for real ones (see redact.test.ts).
export const PW = 'Zx9Qw3Lm7Kp2Vb5N'
const URL_PW = 'Hq7Rt2Wn9Yc4'
const DB_URL = 'postgres://app:' + URL_PW + '@db.internal:5432/app?sslmode=require&pool=5'
const BODY = ['MIIabcd1234efgh5678ijkl', 'QRSTuvwx9012yzab3456cdef']
const PEM = ['-----BEGIN PRIVATE' + ' KEY-----', ...BODY, '-----END PRIVATE' + ' KEY-----']
const SLASHED = 'kJ8/sTq2+Lm9/Xw3Rt=='
const QUOTED = 'Pa$$w0rd`x`"q7'
const QUEUE_URL = 'amqp://app:Kd3%40Vn8Zb5@mq.internal:5672/'
const PERCENT = 'Rf6/Ty3Gh8Bn1%'
const PHRASE = 'my long secret 9x'
const TOKEN = 'tk_live.7Gd-Rs4Np8Wc1'

const WORD = 'correct' + 'horsebattery'
// short ones that hold what a text also writes around a value: an escape, and a _ at the edge
const SHORT = 'Rf6%41Ty3', EDGE = 'Ab3xyz9_'
// short ones that start with a symbol, or have one that a URL encodes
const START = '!Pw5Tz8Kq', AT = 'Gm@7xRv2c'

export const ENV = `DB_PASSWORD=${PW}
DATABASE_URL=${DB_URL}
SIGNING_KEY="${PEM.join('\\n')}\\n"
QUOTED_PASSWORD='${QUOTED}'
APP_KEY=base64:${SLASHED}
QUEUE_URL=${QUEUE_URL}
PERCENT_PASSWORD='${PERCENT}'
PHRASE_PASSWORD='${PHRASE}'
API_TOKEN=${TOKEN}
ADMIN_PASSWORD=${WORD}
SHORT_PASSWORD=${SHORT}
EDGE_PASSWORD=${EDGE}
START_PASSWORD='${START}'
AT_PASSWORD='${AT}'
`

// `raw` must not reach Claude. Where it still does, `gap` names what describes that: a Roadbook ticket or a file here.
export type Shape = { name: string; raw: string; text: string; gap?: string }
export const SHAPES: Shape[] = [
  { name: 'on its own', raw: PW, text: `password is ${PW}` },
  { name: 'in the whole URL', raw: URL_PW, text: `url=${DB_URL}` },
  { name: 'as a private key on one line', raw: BODY[0]!, text: `key="${PEM.join('\\n')}\\n"` },
  { name: 'after a colour code', raw: PW, text: `\u001b[32m${PW}\u001b[0m` },
  { name: 'after \\n in JSON', raw: PW, text: JSON.stringify({ log: `connecting\n${PW}\nok` }) },
  { name: 'after \\t in JSON', raw: PW, text: JSON.stringify({ log: `pw\t${PW}` }) },
  { name: 'as mysql takes it, -pVALUE', raw: PW, text: `mysql -u root -p${PW} -h db` },
  { name: 'after %3D', raw: PW, text: `GET /login?next=x%26password%3D${PW}` },
  { name: 'after tok_', raw: PW, text: `tok_${PW}` },
  { name: 'after a word', raw: PW, text: `config${PW}` },
  { name: 'before a letter', raw: PW, text: `${PW}x` },
  { name: 'with & as \\u0026, as Go writes JSON', raw: URL_PW, text: JSON.stringify({ Env: [`DATABASE_URL=${DB_URL}`] }).replace('&', '\\u0026') },
  { name: 'with / as \\/, as PHP writes JSON', raw: 'sTq2+Lm9', text: JSON.stringify({ key: 'base64:' + SLASHED }).replaceAll('/', '\\/') },
  { name: 'with " as \\" in JSON', raw: QUOTED.split('"')[0]!, text: JSON.stringify({ pw: QUOTED }) },
  { name: 'with " in JSON within JSON', raw: QUOTED.split('"')[0]!, text: JSON.stringify({ log: JSON.stringify({ pw: QUOTED }) }) },
  { name: 'as a private key over several lines', raw: BODY[0]!, text: PEM.join('\n') },
  { name: 'as a private key with line numbers', raw: BODY[1]!, text: PEM.map((l, i) => `${i + 1}\t${l}`).join('\n') },
  { name: 'as a private key after other text in a JSON string', raw: BODY[0]!, text: JSON.stringify({ msg: `signing key loaded\n${PEM.join('\n')}\n` }) },
  { name: 'as a private key in a coloured diff', raw: BODY[1]!, text: PEM.map(l => `\u001b[32m+\u001b[m\u001b[32m${l}\u001b[m`).join('\n') },
  { name: 'as a private key that Node prints', raw: BODY[1]!, text: `{\n  key: '${PEM.map(l => `${l}\\n'`).join(" +\n    '")}\n}` },
  { name: "as a private key that Python's pprint prints", raw: BODY[1]!, text: `{'key': '${PEM.map(l => `${l}\\n'`).join("\n        '")}}` },
  { name: 'as a private key in YAML that PyYAML writes', raw: BODY[1]!, text: `key: '${PEM.join('\n\n  ')}\n\n  '` },
  { name: 'with a part of it marked, as grep --color does', raw: PW.slice(6), text: `password is ${PW.slice(0, 3)}\u001b[01;31m\u001b[K${PW.slice(3, 6)}\u001b[m\u001b[K${PW.slice(6)}` },
  { name: 'with a %40 of its own, encoded once more', raw: 'Vn8Zb5', text: `GET /connect?url=${encodeURIComponent(QUEUE_URL)}` },
  { name: 'with a % at its end, URL-encoded', raw: 'Ty3Gh8Bn1', text: `GET /login?password=${encodeURIComponent(PERCENT)}&x=1` },
  { name: 'with a % at its end, in the URL of a database', raw: 'Ty3Gh8Bn1', text: `connecting to postgres://app:${encodeURIComponent(PERCENT)}@db.internal:5432/app` },
  { name: 'with blanks, in a form within a URL', raw: 'secret%2B9x', text: `GET /sso?next=${encodeURIComponent(`/login?password=${PHRASE.replaceAll(' ', '+')}`)}` },
  { name: 'as a private key in JSON that PHP writes', raw: BODY[1]!, text: JSON.stringify({ key: PEM.join('\n') + '\n' }).replaceAll('/', '\\/') },
  { name: 'with _ as \\_, as markdown writes it', raw: 'Rs4Np8Wc1', text: `| token | ${TOKEN.replaceAll('_', '\\_')} | see db\\_docs |` },
  { name: 'with its symbols behind backslashes, as in a regex', raw: 'Rs4Np8Wc1', text: `grep -E '^token=${TOKEN.replace(/\W/g, '\\$&')}$' a\\.log` },
  { name: 'that is a word, after \\n in JSON', raw: WORD, text: JSON.stringify({ log: `logging in with\n${WORD}\nok` }) },
  { name: 'that is a word, after %3D', raw: WORD, text: `GET /login?next=x%26password%3D${WORD}%26y%3D1` },
  { name: 'that is a word, in italics', raw: WORD, text: `The password is _${WORD}_, **_not ${WORD}_** and \\_${WORD}\\_` },
  { name: 'that is a word, in italics in JSON', raw: WORD, text: JSON.stringify({ md: `It is now\n_${WORD}_\n` }) },
  { name: 'that is short with a %41 of its own, after \\n in JSON', raw: SHORT, text: JSON.stringify({ log: `logging in with\n${SHORT}\nok` }) },
  { name: 'that is short with a %41 of its own, in italics', raw: SHORT, text: `The password is _${SHORT}_` },
  { name: 'that is short with a %41 of its own, encoded once more', raw: '2541Ty3', text: `GET /login?next=x%3D${encodeURIComponent(SHORT)}` },
  { name: 'that is short and ends in _, after \\n in JSON', raw: EDGE, text: JSON.stringify({ log: `logging in with\n${EDGE}\nok` }) },
  { name: 'that is short and ends in _, in italics', raw: EDGE, text: `The password is _${EDGE}_, not **${EDGE}**` },
  { name: 'that is short and starts with a !, after \\n in JSON', raw: START, text: JSON.stringify({ log: `logging in with\n${START}\nok` }) },
  { name: 'that is short with an @, after %3D and encoded twice', raw: '7xRv2c', text: `GET /login?next=x%3Fpassword%3D${encodeURIComponent(encodeURIComponent(AT))}` },
  { name: 'as the password of its URL alone', raw: URL_PW, text: `FATAL: password authentication failed, tried "${URL_PW}"` },
  { name: 'in the URL without its query', raw: URL_PW, text: `connecting to ${DB_URL.split('?')[0]}` },
  // app:PW in base64
  { name: 'in a Basic auth header', raw: 'YXBwOlp4OVF3M0xtN0twMlZiNU4', text: '> Authorization: Basic YXBwOlp4OVF3M0xtN0twMlZiNU4=', gap: 'ROADMAP.md' },
]
