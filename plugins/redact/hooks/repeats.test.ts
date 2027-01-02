import { test, expect } from 'claude-code/testing'
import { fresh, mask } from './redact'
import { EXAMPLES } from './rules'
import { canMiss } from './repeats'

const V = 'Zx9Qw3Lm' + '7Kp2Vb5N'
// what each masks behind long text: a pattern canMiss warns about may lose the value there, any other must not
const LINES = ['the quick brown fox jumps over the lazy dog again and again and then some more words follow on this line. ', 'a'.repeat(60) + '! ', '1234567890'.repeat(5) + '; ', 'a.b-c_d '.repeat(20) + '! ', 'token: "' + '\\'.repeat(60) + '\n']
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
  // alternatives that take the same text, one of them or a few together
  ['token: "(?<v>(?:\\\\.|[^"\\n])+)"', 'token: "'], ['(?:\\w\\w|\\w)+=(?<v>\\S+)', 'password='], ['(?:aa|a)+=(?<v>\\S+)', 'aaa='], ['(?:\\r\\n|\\r|\\n)+=(?<v>\\S+)', '\r\n='], ['(?:ab|cd|abcd)+=(?<v>\\S+)', 'cdab='], ['(?:%[0-9A-F]{2}|\\S)+@(?<v>\\S+)', 'a%20b@'],
  ['(?:a{2}|a{3})+=(?<v>\\S+)', 'aaaaa='], ['(?:(?:x|y?)(?:x?|y)z)+=(?<v>\\S+)', 'xzyz='], ['(?:(?:a?|b?)c)+=(?<v>\\S+)', 'cc='],
  // with a \b or \B that leaves more than one way
  ['(?:a\\b-?|\\ba-?|-)+=(?<v>\\S+)', 'a-a='], ['(?:\\S+\\b\\s?)+=(?<v>\\S+)', 'my-pass='], ['(?:\\w+\\B\\w+\\s)+=(?<v>\\S+)', 'my pass ='],
  // beside long counts, and behind something that has to stand before it
  ['(?:\\w+\\s?)+(?:=|#\\w{400})(?<v>\\S+)', 'password='], ['(?:\\w+[a-z]{0,99}[A-Z]{0,99}\\d{0,99}-{0,99}\\.{0,99}:{0,99}\\s?)+=(?<v>\\S+)', 'password='], ['(?<=a)(?:\\w+\\s?){1,3}=(?<v>\\S+)', 'apassword='],
  ['(?:\\w|\\d)+=(?<v>\\S+)', 'password='], ['(?:\\d+\\w)+=(?<v>\\S+)', '1a='], ['(?:[\\w-]+|\\s+)+=(?<v>\\S+)', 'my pass='], ['(?:\\S+\\s*)+=(?<v>\\S+)', 'my pass ='],
]
const TIGHT: [string, string][] = [
  ['(?:\\w+\\s)+=\\s*(?<v>\\S+)', 'my password = '], ['[\\w-]+(?:\\.[\\w-]+)*=(?<v>\\S+)', 'a.b.c='], ['(?:(?:\\w+,)*\\w+\\s)+=(?<v>\\S+)', 'a,b password ='], ['(?:[a-z]+[ -])*key=(?<v>\\S+)', 'my key='],
  ['"(?:[^"\\\\]|\\\\.)*"\\s*:\\s*"(?<v>[^"]+)"', '"k": "'], ['(?:\\w{4})+=(?<v>\\S+)', 'password='], ['(?:\\w+\\b\\s?)+=(?<v>\\S+)', 'my password='], ['(?:[a-z]|\\d|\\s)+=(?<v>\\S+)', 'password='],
  // alternatives that start alike, or end alike, and still take each text in one way
  ['token: "(?<v>(?:\\\\.|[^"\\\\\\n])+)"', 'token: "'], ['(?:ab|cd|abd)+=(?<v>\\S+)', 'abdcdab='], ['(?:\\r?\\n|;)+=(?<v>\\S+)', '\r\n;='], ['(?:%[0-9A-F]{2}|[^\\s%])+@(?<v>\\S+)', 'a%20b@'], ['(?:a{2}b|a{3}b)+=(?<v>\\S+)', 'aabaaab='], ['(?:\\w{1,3}-){1,20}=(?<v>\\S+)', 'ab-c-='], ['(?:\\w+\\B\\w-)+=(?<v>\\S+)', 'pass-='],
  // a round that takes no text is none, and a count is as long as it says
  ['(?:(?:a?)*b)+=(?<v>\\S+)', 'abb='], ['(?:(?:a?){0,2}b)+=(?<v>\\S+)', 'abb='], ['(?:[0-9a-f]{40}\\n?)+=(?<v>\\S+)', `${'0f'.repeat(20)}=`],
  // told apart by case
  ['(?:[A-Z][a-z]+)+Key=(?<v>\\S+)', 'AccessKey='], ['(?:[a-z]+[A-Z])+=(?<v>\\S+)', 'accessKeyX='], ['(?:(?-i:[a-z]+)[A-Z])+=(?<v>\\S+)', 'accessK='], ['\\key=\\S+', 'key='],
  ['(?:foo\\d+|bar)+=(?<v>\\S+)', 'foo1bar='], ['(?:(?!=).)*=(?<v>\\S+)', 'password='], ['(?:.*\\n)*pw=(?<v>\\S+)', 'a\nb\npw='], ['\\bpw\\W{0,4}(?<v>\\S+)', 'pw: '], ['(?<=ACME_KEY=)\\S+', 'ACME_KEY='],
]
for (const [src] of LOOSE) test(`a rule that can miss is found: ${src}`, () => { expect(canMiss(src)).toBe(true) })
for (const [src, before] of TIGHT) test(`one that can't is left alone, and masks behind long lines: ${src}`, () => {
  expect(canMiss(src)).toBe(false)
  for (const line of LINES) expect([line.slice(0, 20), masks(src, `${line}${before}${V}"`)]).toEqual([line.slice(0, 20), true])
})
// Of every kind of bracket: it has the characters that the engine finds by it and no other, so a group of it and one of those splits a
// text in two ways, and a group of it and all others in one.
test('a bracket is read as the engine reads it, with an escape at either end of a range', { timeoutMs: 30_000 }, () => {
  for (const inner of ['\\x61-\\x7a', 'a-\\x7a', '\\x61-z', '\\u0061-\\u007a', '\\0-\\x1f', '\\t-\\r', '\\]-a', '\\^-\\x60', '\\--\\/', '\\x20-\\x21\\x23-\\x7e', '+--', '--/', 'a-c-e', 'a-', '-a', '\\-a', '\\w-a', 'a-\\d', '\\s-\\w', '\\b', '\\b-\\n', '\\101-\\132', '\\1-\\7', '\\cA-\\cZ', '\\x', '\\u{61}']) {
    const re = new RegExp(`^[${inner}]$`), list = (isIn: boolean) => Array.from({ length: 128 }, (_, i) => i).filter(i => re.test(String.fromCharCode(i)) === isIn).map(i => `\\x${i.toString(16).padStart(2, '0')}`).join('')
    expect([inner, canMiss(`^(?:[${inner}]|[${list(false)}])+=`), canMiss(`^(?:[^${inner}]|[${list(true)}])+=`), canMiss(`^(?:[${inner}]|[${list(true)}])+=`)]).toEqual([inner, false, false, true])
  }
  // one character by its number, or behind a \c, outside one too
  for (const [a, b] of [['\\x41', 'A'], ['\\u0041', 'A'], ['\\cI', '\\t'], ['\\012', '\\n'], ['\\0', '[\\0]']]) expect([a, canMiss(`^(?:${a}|${b})+=`), canMiss(`^(?:${a}|B)+=`)]).toEqual([a, true, false])
  // so the form for a text in quotes is fine where a backslash is none of the others in it, and not where it is
  for (const [set, is] of [['\\x20-\\x21\\x23-\\x7e', true], ['\\x20-\\x21\\x23-\\x5b\\x5d-\\x7e', false]] as const) expect([set, canMiss(`"(?<v>(?:\\\\.|[${set}])+)"`)]).toEqual([set, is])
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
  const lost = LOOSE.filter(([src, before]) => LINES.some(line => !masks(src, `${line}${before}${V}"`)))
  expect(lost.length).toBeGreaterThan(LOOSE.length / 2)
  for (const [src, before] of LOOSE) expect([src, masks(src, `${before}${V}"`)]).toEqual([src, true])
})
test('the pattern alone tells it, but for a group that repeats three times at most', () => {
  // one that starts at the text's start can't be tried behind another text
  for (const [src] of LOOSE) if (!src.includes('{1,3}=')) expect([src, canMiss(`^${src}`)]).toEqual([src, true])
  for (const [src] of TIGHT) expect([src, canMiss(`^${src}`)]).toEqual([src, false])
})
test('the form the README gives finds its value behind any length of text', () => {
  const src = '(?:\\w+\\s){1,20}=\\s*(?<v>\\S+)', lost = '(?:\\w+\\s?)+=\\s*(?<v>\\S+)'
  expect(canMiss(src)).toBe(false)
  for (const before of ['word '.repeat(9000), 'a '.repeat(15_000), 'the quick brown fox jumps over the lazy dog '.repeat(1000), 'x'.repeat(50_000) + ' ']) expect([before.slice(0, 9), masks(src, `${before}! my password = ${V}`), masks(src, `${before}password = ${V}`)]).toEqual([before.slice(0, 9), true, true])
  expect(masks(lost, `the quick brown fox jumps over the lazy dog and more! password = ${V}`)).toBe(false)
})
test('telling takes no time to speak of, for a long pattern too', { timeoutMs: 100_000 }, () => {
  const letters = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'].join('|'), keys = Array.from({ length: 300 }, (_, i) => `key${i}`).join('|')
  for (const [src, is] of [
    [LOOSE[0]![0], true], ['(?:a|b|c|d|e|f)+='.repeat(30), false], ['(?:(?:(?:\\w+,)*\\w+;)*\\w+\\s)+=', false], ['(?:[a-z]{1,9}[-_ ]?){2,40}:'.repeat(8), true],
    ['(?:a|b|c|d|e|f)+='.repeat(1000), false], ['(?:\\w{100000}-)+=', false], [`(?:${[1, 2, 3, 4, 5].map(n => `-(?:${letters})*${n}`).join('|')})+=`, false], [`(?: (?:${keys}))+=`, false],
    // a list of words in front of a group is none of it, and one in it is told like any other
    [`(?:${keys})\\s(?:\\w+\\s?)+=`, true], [`(?:${keys})\\s(?:\\w+\\s){1,20}=`, false], [`\\b(?:${keys})\\b(?:\\w+\\s?)+=`, true], [`(?:(?:${keys})=\\S+\\s)+end`, false], [`(?:(?:${keys})=\\S+\\s?)+end`, true],
    // one that is too much to look at counts as loose, and is told at once as well
    [`(?:${'(?:'.repeat(13)}\\w-${'){3}'.repeat(13)}\\s)+=`, true], [`(?:${'[a-z]?'.repeat(740)}\\d)+=`, true], [`(?:${Array.from({ length: 24 }, (_, i) => `${letters[2 * i]}{0,60}`).join('')}\\d)+=`, false], [`(?:${Array.from({ length: 700 }, (_, i) => letters[2 * (i % 26)]! + letters[2 * (i % 50)]!).join('|')})+!`, true],
  ] as const) { const t = Date.now(); expect([src.slice(0, 20), canMiss(src), Date.now() - t < 8000]).toEqual([src.slice(0, 20), is, true]) }
})
test('rounds that have to be there and can be empty are as many ways', () => {
  for (const [src, is] of [['(?:a?){30}b', true], ['^(?:a?){30}b', true], ['(?:a?b?){12,}c', true], ['(?:a?){3}b', false], ['(?:a){30}b', false], ['(?:a?b){30}c', false], ['(?:a?){0,3}b', false], ['(?:a?){5,}b', false]] as const) expect([src, canMiss(src)]).toEqual([src, is])
})
test("redact's own examples and the README's rules can't miss", () => {
  for (const { pattern } of EXAMPLES) expect([pattern, canMiss(pattern)]).toEqual([pattern, false])
  for (const src of ['(?<v>[\\w.%+-]+)@[\\w-]+(?:\\.[\\w-]+)*\\.[A-Za-z]{2,}', '(?<pre>\\bsk_(?:test|live)_)(?<v>[A-Za-z0-9]{16,})', '(?<=ACME_KEY=)\\S+', '\\be\\d{6}\\b']) expect([src, canMiss(src)]).toEqual([src, false])
})
test('a pattern that does not compile, or an odd one, is no trouble', () => {
  for (const src of ['(', ')', '[', '(?:', 'a{2', '\\', '(?<n>a)\\k<n>+', '[\\]a-]+', '\\u0041+', 'a|', '', '\\key', 'a\\k', '\\k<a>', '[\\k]', '\\k<n>(?<n>a)']) expect(typeof canMiss(src)).toBe('boolean')
})
