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
  ['(?:\\w+\\s|\\w)+=(?<v>\\S+)', 'password='], ['(?:\\w+-?\\w*\\s)+=(?<v>\\S+)', 'password ='], ['(?:\\w+_?\\w+\\s)+=(?<v>\\S+)', 'password ='], ['(?:\\w+\\s?){1,3}=(?<v>\\S+)', 'password='],
  ['(?:\\w|\\d)+=(?<v>\\S+)', 'password='], ['(?:\\d+\\w)+=(?<v>\\S+)', '1a='], ['(?:[\\w-]+|\\s+)+=(?<v>\\S+)', 'my pass='], ['(?:\\S+\\s*)+=(?<v>\\S+)', 'my pass ='],
]
const TIGHT: [string, string][] = [
  ['(?:\\w+\\s)+=\\s*(?<v>\\S+)', 'my password = '], ['[\\w-]+(?:\\.[\\w-]+)*=(?<v>\\S+)', 'a.b.c='], ['(?:(?:\\w+,)*\\w+\\s)+=(?<v>\\S+)', 'a,b password ='], ['(?:[a-z]+[ -])*key=(?<v>\\S+)', 'my key='],
  ['"(?:[^"\\\\]|\\\\.)*"\\s*:\\s*"(?<v>[^"]+)"', '"k": "'], ['(?:\\w{4})+=(?<v>\\S+)', 'password='], ['(?:\\w+\\b\\s?)+=(?<v>\\S+)', 'my password='], ['(?:[a-z]|\\d|\\s)+=(?<v>\\S+)', 'password='],
  ['(?:foo\\d+|bar)+=(?<v>\\S+)', 'foo1bar='], ['(?:(?!=).)*=(?<v>\\S+)', 'password='], ['(?:.*\\n)*pw=(?<v>\\S+)', 'a\nb\npw='], ['\\bpw\\W{0,4}(?<v>\\S+)', 'pw: '], ['(?<=ACME_KEY=)\\S+', 'ACME_KEY='],
]
for (const [src] of LOOSE) test(`a rule that can miss is found: ${src}`, () => { expect(canMiss(src)).toBe(true) })
for (const [src, before] of TIGHT) test(`one that can't is left alone, and masks behind long lines: ${src}`, () => {
  expect(canMiss(src)).toBe(false)
  for (const line of LINES) expect([line.slice(0, 20), masks(src, `${line}${before}${V}"`)]).toEqual([line.slice(0, 20), true])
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
  for (const src of ['(', ')', '[', '(?:', 'a{2', '\\', '(?<n>a)\\k<n>+', '[\\]a-]+', '\\u0041+', 'a|', '']) expect(typeof canMiss(src)).toBe('boolean')
})
