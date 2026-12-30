import { test, expect } from 'claude-code/testing'
import { fresh, mask } from './redact'
import { EXAMPLES } from './rules'
import { canMiss } from './repeats'

const V = 'Zx9Qw3Lm' + '7Kp2Vb5N'
// what each masks behind long text: a pattern canMiss warns about may lose the value there, any other must not
const LINES = ['the quick brown fox jumps over the lazy dog again and again and then some more words follow on this line. ', 'a'.repeat(60) + '! ', '1234567890'.repeat(5) + '; ', 'a.b-c_d '.repeat(20) + '! ']
const masks = (src: string, text: string) => !mask(text, fresh(), [{ re: new RegExp(src, 'gd'), label: 'X' }]).includes(V)

// group in which each repeats, and a text it matches
const LOOSE: [string, string][] = [
  ['(?:\\w+\\s?)+=\\s*(?<v>\\S+)', 'password = '], ['(?:\\w{2,}\\s?)+=(?<v>\\S+)', 'password='], ['(?:\\w{1,3}\\s?){1,20}=(?<v>\\S+)', 'password='],
  ['(?:(?:\\w+,?)*\\s)+=(?<v>\\S+)', 'a,b password ='], ['(\\w+)+=(?<v>\\S+)', 'password='], ['(?:\\w+)*=(?<v>\\S+)', 'password='], ['(?:\\s*\\w+)*=(?<v>\\S+)', 'my password='],
  // the repeat in a group of its own, with flags, in a lookahead; and ones that no look at the pattern alone tells
  ['(?:(\\w+)\\s?)+=\\s*(?<v>\\S+)', 'password = '], ['(?:(?:\\w+)\\s?)+=\\s*(?<v>\\S+)', 'password = '], ['(?i:\\w+\\s?)+=\\s*(?<v>\\S+)', 'password = '], ['(?=(?:\\w+\\s?)+=)\\w+\\s*=\\s*(?<v>\\S+)', 'password = '],
  ['(?:\\w+\\s|\\w)+=(?<v>\\S+)', 'password='], ['(?:\\w+-?\\w*\\s)+=(?<v>\\S+)', 'password ='], ['(?:\\w+_?\\w+\\s)+=(?<v>\\S+)', 'password ='], ['(?:\\w+\\s?){1,3}=(?<v>\\S+)', 'password='], ['(?:\\S+\\s*){1,3}=(?<v>\\S+)', 'password='],
  // in either case by its flags, and a \k that is the letter
  ['(?i:(?:[A-Z]+\\s?)+=)(?<v>\\S+)', 'password='], ['(?i:(?:[A-Z][a-z]+)+Key=)(?<v>\\S+)', 'AccessKey='], ['(?:\\k+ ?)+=\\S+', 'kk k='],
  ['(?:\\w|\\d)+=(?<v>\\S+)', 'password='], ['(?:\\d+\\w)+=(?<v>\\S+)', '1a='], ['(?:[\\w-]+|\\s+)+=(?<v>\\S+)', 'my pass='], ['(?:\\S+\\s*)+=(?<v>\\S+)', 'my pass ='],
]
const TIGHT: [string, string][] = [
  ['(?:\\w+\\s)+=\\s*(?<v>\\S+)', 'my password = '], ['[\\w-]+(?:\\.[\\w-]+)*=(?<v>\\S+)', 'a.b.c='], ['(?:(?:\\w+,)*\\w+\\s)+=(?<v>\\S+)', 'a,b password ='], ['(?:[a-z]+[ -])*key=(?<v>\\S+)', 'my key='],
  ['"(?:[^"\\\\]|\\\\.)*"\\s*:\\s*"(?<v>[^"]+)"', '"k": "'], ['(?:\\w{4})+=(?<v>\\S+)', 'password='], ['(?:\\w+\\b\\s?)+=(?<v>\\S+)', 'my password='], ['(?:[a-z]|\\d|\\s)+=(?<v>\\S+)', 'password='],
  // told apart by case
  ['(?:[A-Z][a-z]+)+Key=(?<v>\\S+)', 'AccessKey='], ['(?:[a-z]+[A-Z])+=(?<v>\\S+)', 'accessKeyX='], ['(?:(?-i:[a-z]+)[A-Z])+=(?<v>\\S+)', 'accessK='], ['\\key=\\S+', 'key='],
  ['(?:foo\\d+|bar)+=(?<v>\\S+)', 'foo1bar='], ['(?:(?!=).)*=(?<v>\\S+)', 'password='], ['(?:.*\\n)*pw=(?<v>\\S+)', 'a\nb\npw='], ['\\bpw\\W{0,4}(?<v>\\S+)', 'pw: '], ['(?<=ACME_KEY=)\\S+', 'ACME_KEY='],
]
for (const [src] of LOOSE) test(`a rule that can miss is found: ${src}`, () => { expect(canMiss(src)).toBe(true) })
for (const [src, before] of TIGHT) test(`one that can't is left alone, and masks behind long lines: ${src}`, () => {
  expect(canMiss(src)).toBe(false)
  for (const line of LINES) expect([line.slice(0, 20), masks(src, `${line}${before}${V}"`)]).toEqual([line.slice(0, 20), true])
})
test('a rule that ignores case is judged as one', () => {
  for (const src of ['(?:[A-Z][a-z]+)+Key=(?<v>\\S+)', '(?:[a-z]+[A-Z])+=(?<v>\\S+)']) expect([src, canMiss(src), canMiss(src, true), canMiss(src)]).toEqual([src, false, true, false])
  expect([canMiss('(?:(?-i:[a-z]+)-)+=\\S+', true), canMiss('(?:x+X)+=\\S+'), canMiss('(?:x+X)+=\\S+', true)]).toEqual([false, false, true])
  // where only the pattern can tell: one that starts at the text's start can't be tried behind another text
  const src = '(?:[A-Z][a-z]+)+Key='
  expect([canMiss(`^${src}\\S+`), canMiss(`^${src}\\S+`, true), canMiss(`^(?i:${src})\\S+`), canMiss(`^(?-i:${src})\\S+`, true)]).toEqual([false, true, true, false])
  // and it does miss then
  const lost = (flags: string) => mask(`${LINES[1]}AccessKey=${V}`, fresh(), [{ re: new RegExp('(?:[A-Z][a-z]+)+Key=(?<v>\\S+)', flags), label: 'X' }]).includes(V)
  expect([lost('gd'), lost('gdi')]).toEqual([false, true])
})
test('some that are found do miss, so the warning is about something real', () => {
  const lost = LOOSE.filter(([src, before]) => LINES.some(line => !masks(src, line + before + V)))
  expect(lost.length).toBeGreaterThan(LOOSE.length / 2)
  for (const [src, before] of LOOSE) expect([src, masks(src, before + V)]).toEqual([src, true])
})
test('the form the README gives finds its value behind any length of text', () => {
  const src = '(?:\\w+\\s){1,20}=\\s*(?<v>\\S+)', lost = '(?:\\w+\\s?)+=\\s*(?<v>\\S+)'
  expect(canMiss(src)).toBe(false)
  for (const before of ['word '.repeat(9000), 'a '.repeat(15_000), 'the quick brown fox jumps over the lazy dog '.repeat(1000), 'x'.repeat(50_000) + ' ']) expect([before.slice(0, 9), masks(src, `${before}! my password = ${V}`), masks(src, `${before}password = ${V}`)]).toEqual([before.slice(0, 9), true, true])
  expect(masks(lost, `the quick brown fox jumps over the lazy dog and more! password = ${V}`)).toBe(false)
})
test('telling takes no time to speak of, for a long pattern too', () => {
  for (const src of [LOOSE[0]![0], '(?:a|b|c|d|e|f)+='.repeat(30), '(?:(?:(?:\\w+,)*\\w+;)*\\w+\\s)+=', '(?:[a-z]{1,9}[-_ ]?){2,40}:'.repeat(8)]) { const t = Date.now(); canMiss(src); expect([src.slice(0, 20), Date.now() - t < 1000]).toEqual([src.slice(0, 20), true]) }
})
test("redact's own examples and the README's rules can't miss", () => {
  for (const { pattern } of EXAMPLES) expect([pattern, canMiss(pattern)]).toEqual([pattern, false])
  for (const src of ['(?<v>[\\w.%+-]+)@[\\w-]+(?:\\.[\\w-]+)*\\.[A-Za-z]{2,}', '(?<pre>\\bsk_(?:test|live)_)(?<v>[A-Za-z0-9]{16,})', '(?<=ACME_KEY=)\\S+', '\\be\\d{6}\\b']) expect([src, canMiss(src)]).toEqual([src, false])
})
test('a pattern that does not compile, or an odd one, is no trouble', () => {
  for (const src of ['(', ')', '[', '(?:', 'a{2', '\\', '(?<n>a)\\k<n>+', '[\\]a-]+', '\\u0041+', 'a|', '', '\\key', 'a\\k', '\\k<a>', '[\\k]', '\\k<n>(?<n>a)']) expect(typeof canMiss(src)).toBe('boolean')
})
