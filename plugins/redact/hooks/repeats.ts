// Finds a regex that can miss a match in silence. The engine keeps something of each round of a group that repeats, to try
// others, and has room for so many. Past that it reports no match, at once and with no error. A group with a repeat in it can
// split one text in many ways, `(?:\w+\s?)+` a `word` as w-ord, wo-rd, w-o-rd and so on, and runs out within a sentence. With
// something the inner repeat can't match between its rounds, as the `\s` of `(?:\w+\s)+`, there is one way to split it, and
// only thousands of rounds in a row are too many. Such a rule is found by its pattern (`search`), and by trying it: on a text
// made from the pattern itself, behind other text (`loses`).

// the ASCII characters a piece can match, and one place for all others
type Chars = boolean[]
const ALL = 129
const chars = (f: (c: string) => boolean, others: boolean): Chars => Array.from({ length: ALL }, (_, i) => i < 128 ? f(String.fromCharCode(i)) : others)
const not = (a: Chars): Chars => a.map(x => !x)
const both = (a: Chars, b: Chars): Chars => a.map((x, i) => x || b[i]!)
const meets = (a: Chars, b: Chars) => a.some((x, i) => x && b[i])
const NONE = chars(() => false, false)
const WORD = chars(c => /\w/.test(c), false)
const CLASSES: Record<string, Chars> = { w: WORD, d: chars(c => /\d/.test(c), false), s: chars(c => /\s/.test(c), true) }
const classOf = (c: string): Chars | undefined => CLASSES[c] ?? (CLASSES[c.toLowerCase()] && not(CLASSES[c.toLowerCase()]!))

// a piece of a pattern: characters or a group's alternatives, how often it repeats, a \b, or what a lookaround looks for
type Piece = { set?: Chars; ways?: Piece[][]; min: number; max: number; edge?: true; look?: Piece[][]; isBehind?: boolean }

const parse = (src: string, isCaseless: boolean): Piece[][] => {
  let i = 0
  // the cases a character counts in, by the rule or by the `(?i:` it stands in
  const cases = (x: string) => isCaseless ? [x, x.toLowerCase(), x.toUpperCase()] : [x]
  const one = (c: string) => chars(x => cases(x).includes(c), c.charCodeAt(0) > 127)
  // what stands after a backslash: a class, or one character
  const escaped = (): Chars => {
    const c = src[i++] ?? '\\'
    const known = classOf(c)
    if (known) return known
    const hex = c === 'x' ? /^[0-9a-f]{2}/i.exec(src.slice(i)) : c === 'u' ? /^[0-9a-f]{4}/i.exec(src.slice(i)) : null
    if (hex) { i += hex[0].length; return one(String.fromCharCode(parseInt(hex[0], 16))) }
    return one(({ n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', 0: '\0' } as Record<string, string>)[c] ?? c)
  }
  const bracket = (): Chars => {
    const isNot = src[i] === '^'
    if (isNot) i++
    let set = NONE, from: string | undefined
    while (i < src.length && src[i] !== ']') {
      const c = src[i++]!
      if (c === '\\') { set = both(set, escaped()); from = undefined; continue }
      if (c === '-' && from !== undefined && src[i] !== ']' && src[i] !== undefined) {
        const a = from, b = src[i] === '\\' ? src[i += 1]! : src[i]!
        i++
        set = both(set, chars(x => cases(x).some(y => y >= a && y <= b), b.charCodeAt(0) > 127))
        from = undefined
        continue
      }
      set = both(set, one(c))
      from = c
    }
    i++
    return isNot ? not(set) : set
  }
  const alternatives = (): Piece[][] => {
    const ways: Piece[][] = [[]]
    while (i < src.length && src[i] !== ')') {
      const c = src[i++]!, way = ways.at(-1)!
      if (c === '|') { ways.push([]); continue }
      if (c === '^' || c === '$') continue
      let piece: Piece = { min: 1, max: 1 }
      if (c === '(') {
        // a lookaround takes no text; `(?i:` is a group with flags of its own
        const head = /^\?(?:[a-z-]*:|<[A-Za-z_$][\w$]*>|<?[=!])/.exec(src.slice(i))?.[0] ?? ''
        i += head.length
        const was = isCaseless, [, on, off] = /^\?([a-z]*)-?([a-z]*):$/.exec(head) ?? []
        isCaseless = !off?.includes('i') && (was || !!on?.includes('i'))
        const inner = alternatives()
        isCaseless = was
        i++
        if (/[=!]$/.test(head)) { way.push({ min: 0, max: 1, look: inner, isBehind: head === '?<=' }); continue }
        piece.ways = inner
      } else if (c === '\\') {
        if (src[i] === 'b' || src[i] === 'B') { i++; way.push({ min: 1, max: 1, edge: true }); continue }
        // a backreference, of any text; `\k` is one where the pattern has a group of that name, and else the letter
        const back = /^(?:[1-9]|k<([^>]*)>)/.exec(src.slice(i))
        if (back && (back[1] === undefined || src.includes(`(?<${back[1]}>`))) { i += back[0].length; piece.set = NONE; piece.min = 0 }
        else piece.set = escaped()
      } else if (c === '[') piece.set = bracket()
      else piece.set = c === '.' ? not(both(one('\n'), one('\r'))) : one(c)
      const times = /^(?:[*+?]|\{(\d+)(,(\d*))?\})\??/.exec(src.slice(i))
      if (times) {
        i += times[0].length
        const [min, max] = times[0][0] === '*' ? [0, Infinity] : times[0][0] === '+' ? [1, Infinity] : times[0][0] === '?' ? [0, 1]
          : [Number(times[1]), times[2] === undefined ? Number(times[1]) : times[3] ? Number(times[3]) : Infinity]
        piece = { ...piece, min: piece.min && min, max }
      }
      way.push(piece)
    }
    return ways
  }
  return alternatives()
}

// every character a piece can hold
const holds = (p: Piece): Chars => p.edge || p.look ? NONE : p.set ?? p.ways!.flat().reduce((a, x) => both(a, holds(x)), NONE)
// whether a piece can be no more than characters of `set`
const within = (p: Piece, set: Chars): boolean => p.min === 0 || (p.edge ? !(meets(set, WORD) && !meets(set, not(WORD))) : p.set ? meets(p.set, set) : p.ways!.some(w => w.every(x => within(x, set))))
// Whether rounds of these alternatives can split one text in more ways than one: a repeat in one with nothing around it
// that it can't match itself, or two that both match the same single character.
const isLoose = (group: Piece[][]): boolean => { const ways = group.flatMap(inlined); return ways.some(way => way.some((p, i) => p.max > 1 && p.max > p.min && way.every((q, j) => j === i || within(q, holds(p)))))
  || ways.some((a, i) => ways.some((b, j) => j > i && [a, b].every(w => w.filter(p => p.min > 0).length === 1) && meets(holds(a.find(p => p.min > 0)!), holds(b.find(p => p.min > 0)!)) && [a, b].every(w => w.every(p => !p.edge && !p.ways)))) }
const search = (ways: Piece[][]): boolean => ways.flat().some(p => (!!p.ways && ((p.max >= 4 && isLoose(p.ways)) || search(p.ways))) || (!!p.look && search(p.look)))
// an alternative without the groups in it that stand once, each of their alternatives in its place: `(\w+)\s?` is `\w+\s?`
const inlined = (way: Piece[]): Piece[][] => way.reduce<Piece[][]>((all, p) => {
  const inner = p.ways && p.min === 1 && p.max === 1 ? p.ways.flatMap(inlined) : [[p]]
  return all.length * inner.length > 64 ? all.map(a => [...a, p]) : all.flatMap(a => inner.map(x => [...a, ...x]))
}, [[]])

// ---- Trying it

// A text a pattern matches: of each piece `times` rounds where it may repeat, and the `nth` of its alternatives and characters.
const LETTERS = [...'aB1x_-. /:=@,;"\'\t\n'].map(c => c.charCodeAt(0))
const sample = (ways: Piece[][], times: number, nth: number): string => {
  const way = ways[nth % ways.length] ?? []
  return way.map(p => {
    if (p.look) return p.isBehind ? sample(p.look, times, nth) : ''
    if (p.edge) return ''
    const rounds = Math.min(p.max, Math.max(p.min, p.min === 0 && nth % 2 ? 0 : p.max > 1 ? times : 1), 200)
    const fits = p.set ? LETTERS.filter(c => p.set![c]) : [], c = p.set ? fits[nth % 3] ?? fits[0] ?? p.set.findIndex(Boolean) : 0
    return Array.from({ length: rounds }, () => p.set ? (c >= 0 && c < 128 ? String.fromCharCode(c) : c === 128 ? 'é' : '') : sample(p.ways!, times, nth)).join('')
  }).join('')
}
// ordinary text to stand in front, and what a repeated group of the pattern itself matches, again and again
const BEFORE = ['the quick brown fox jumps over the lazy dog again and again and then some more words follow on this line', 'a'.repeat(60), 'a1'.repeat(600), '12 345 6789 '.repeat(8), 'a.b-c_d/e:f '.repeat(12), 'x '.repeat(60), 'foo_bar-baz qux '.repeat(12)]
const groups = (ways: Piece[][]): Piece[] => ways.flat().flatMap(p => [...p.ways && p.max > 1 ? [p] : [], ...groups(p.ways ?? p.look ?? [])])
// Whether the pattern does not find a match of its own any more once other text stands before it. One that needs what stands
// before it, as `^KEY=`, does not find it behind a short text either, and tells nothing. An engine without such a limit finds it
// in the end, but `(?:\w+\s?){1,3}=` takes minutes behind a thousand letters. So that text grows step by step, and a pattern that
// takes this long on one of them is one that an engine with a limit gives up on. No more than half a second for all of it.
const SLOW_MS = 20, MOST_MS = 500
const loses = (src: string, ways: Piece[][], isCaseless: boolean): boolean => {
  const re = new RegExp(src, isCaseless ? 'gdi' : 'gd'), repeated = groups(ways)
  if (!repeated.length) return false
  const ends = (text: string, end: number) => { re.lastIndex = 0; for (let m, left = 50; left-- && (m = re.exec(text));) { if (m.index + m[0].length >= end) return true; if (!m[0]) re.lastIndex++ } return false }
  const own = repeated.slice(0, 6).flatMap(p => [0, 1, 2].flatMap(nth => [2, 4].map(times => { const one = sample(p.ways!, times, nth); return one ? one.repeat(Math.ceil(160 / one.length)) : '' }))).filter(Boolean)
  // twice, as anything can take long once
  const isLost = (text: string) => [0, 1].every(() => { const at = Date.now(); return !ends(text, text.length) || Date.now() - at > SLOW_MS })
  const began = Date.now()
  let isFirst = true
  for (const times of [1, 3]) for (let nth = 0; nth < 4; nth++) {
    const text = sample(ways, times, nth)
    if (!text || !ends(text, text.length)) continue
    for (const gap of ['! ', '\n']) if (ends(`x${gap}${text}`, 1 + gap.length + text.length)) for (const before of [...BEFORE, ...own]) {
      for (let size = isFirst ? 8 : before.length; ; size = Math.ceil(size * 1.25)) {
        if (isLost(before.slice(-size) + gap + text)) return true
        if (Date.now() - began > MOST_MS) return false
        if (size >= before.length) break
      }
    }
    isFirst = false
  }
  return false
}

// Whether a rule with this pattern can miss a match and nobody would know. Kept for each, as the pane asks at every draw.
const told = new Map<string, boolean>()
export const canMiss = (src: string, isCaseless = false): boolean => {
  const id = `${isCaseless} ${src}`, was = told.get(id)
  if (was !== undefined) return was
  let is = false
  try { const ways = parse(src, isCaseless); is = search(ways) || loses(src, ways, isCaseless) } catch {}
  if (told.size > 500) told.clear()
  told.set(id, is)
  return is
}
