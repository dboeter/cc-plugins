// Finds a regex that can miss a match in silence. The engine tries some hundred million ways to match a text. Past that it reports
// no match, at once and with no error. A group with a repeat in it can split one text in many ways, `(?:\w+\s?)+` a `word` as
// w-ord, wo-rd, w-o-rd and so on, and runs out behind 26 letters in a row. With something the inner repeat can't match between
// its rounds, as the `\s` of `(?:\w+\s)+`, there is one way to split it, and only thousands of rounds in a row are too many. Such
// a rule is found by its pattern (`splits`), and by trying it: on a text made from the pattern itself, behind other text (`loses`).

// the ASCII characters a piece can match, and one place for all others
type Chars = boolean[]
const ALL = 129
const chars = (f: (c: string) => boolean, others: boolean): Chars => Array.from({ length: ALL }, (_, i) => i < 128 ? f(String.fromCharCode(i)) : others)
const not = (a: Chars): Chars => a.map(x => !x)
const both = (a: Chars, b: Chars): Chars => a.map((x, i) => x || b[i]!)
const NONE = chars(() => false, false)
const WORD = chars(c => /\w/.test(c), false)
const CLASSES: Record<string, Chars> = { w: WORD, d: chars(c => /\d/.test(c), false), s: chars(c => /\s/.test(c), true) }
const classOf = (c: string): Chars | undefined => CLASSES[c] ?? (CLASSES[c.toLowerCase()] && not(CLASSES[c.toLowerCase()]!))

// a piece of a pattern: characters or a group's alternatives, how often it repeats, a \b (1) or \B (2), or what a lookaround looks for
type Piece = { set?: Chars; ways?: Piece[][]; min: number; max: number; edge?: 1 | 2; look?: Piece[][]; isBehind?: boolean }

const parse = (src: string, isCaseless: boolean): Piece[][] => {
  let i = 0
  // the cases a character counts in, by the rule or by the `(?i:` it stands in
  const cases = (x: string) => isCaseless ? [x, x.toLowerCase(), x.toUpperCase()] : [x]
  const one = (c: string) => chars(x => cases(x).includes(c), c.charCodeAt(0) > 127)
  // what stands after a backslash: a class, or one character, also by its number in base 16 or 8
  const escaped = (): Chars | string => {
    const c = src[i++] ?? '\\', known = classOf(c), rest = src.slice(i, i + 4)
    if (known) return known
    const by = (m: RegExpExecArray | null, base: number) => { if (m) i += m[0].length - (base === 8 ? 1 : 0); return m ? String.fromCharCode(parseInt(m[0], base)) : undefined }
    return (c === 'x' ? by(/^[0-9a-f]{2}/i.exec(rest), 16) : c === 'u' ? by(/^[0-9a-f]{4}/i.exec(rest), 16) : by(/^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(c + rest), 8))
      ?? (c === 'c' && /^[A-Za-z]/.test(rest) ? String.fromCharCode(src.charCodeAt(i++) % 32) : ({ n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' } as Record<string, string>)[c] ?? c)
  }
  const setOf = (x: Chars | string) => typeof x === 'string' ? one(x) : x
  const bracket = (): Chars => {
    const isNot = src[i] === '^'
    if (isNot) i++
    // a `\b` is a backspace in here
    const next = () => src[i] !== '\\' ? src[i++]! : src[++i] === 'b' ? (i++, '\b') : escaped()
    let set = NONE
    while (i < src.length && src[i] !== ']') {
      const a = next()
      if (src[i] !== '-' || (src[i + 1] ?? ']') === ']') { set = both(set, setOf(a)); continue }
      i++
      // a `-` beside a class, as in `\w-a`, is one itself
      const b = next()
      set = typeof a === 'string' && typeof b === 'string' ? both(set, chars(x => cases(x).some(y => y >= a && y <= b), b.charCodeAt(0) > 127)) : [a, '-', b].map(setOf).reduce(both, set)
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
        if (src[i] === 'b' || src[i] === 'B') { way.push({ min: 1, max: 1, edge: src[i++] === 'b' ? 1 : 2 }); continue }
        // a backreference, of any text; `\k` is one where the pattern has a group of that name, and else the letter
        const back = /^(?:[1-9]|k<([^>]*)>)/.exec(src.slice(i))
        if (back && (back[1] === undefined || src.includes(`(?<${back[1]}>`))) { i += back[0].length; piece.set = NONE; piece.min = 0 }
        else piece.set = setOf(escaped())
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

// ---- By the pattern

// A part of a pattern, as the places in it that take a character: the ones it can start and end with, each with what has to be true between
// it and what stands next to it (a \b or \B), and that alone for each way through the part that takes no text.
type Way = [place: number, edge: number]
type Part = { first: Way[]; last: Way[]; empty: number[] }
const NOTHING: Part = { first: [], last: [], empty: [0] }
// a place reached in more than two ways tells no more than one reached in two
const few = <T,>(ways: T[]) => { const seen = new Map<string, number>(); return ways.filter(w => { const id = String(w), n = seen.get(id) ?? 0; seen.set(id, n + 1); return n < 2 }) }
const bits = (set: Chars) => BigInt(`0b${set.map(Number).join('')}`)
const WORDS = bits(WORD)

// Whether a text can be split in more and more ways the longer it is: where two ways through a group that repeats part at one place, take
// the same characters, and come together again, every round doubles how many there are. A group that repeats `least` times or more
// counts as one that goes on for ever. Each such group is looked at by itself, with those in it, as no two ways can come together again in
// what stands around it. One that takes more than so many places and steps to look at counts as one that can do so: better a warning too many.
const PLACES = 4000, STEPS = 1_000_000
const splits = (pattern: Piece[][], hasEdge: boolean, least: number): boolean => {
  const isLoop = (p: Piece) => p.max >= (p.ways ? least : 40) && !(p.set && p.max === p.min)
  const loops = (ways: Piece[][]): Piece[] => ways.flat().flatMap(p => p.ways && isLoop(p) ? [p] : loops(p.ways ?? p.look ?? []))
  return loops(pattern).some(p => splitsIn(p, isLoop, hasEdge))
}
const splitsIn = (loop: Piece, isLoop: (p: Piece) => boolean, hasEdge: boolean): boolean => {
  // the characters of each place, and the places that can come next, once for each way there
  const sets: bigint[] = [], next: number[][] = []
  // whether a round that has to be there can be an empty one, as in `(?:a?){30}`: any of them can be
  let isEmpty = false, left = STEPS
  const link = (last: readonly Way[], first: readonly Way[]) => {
    if ((left -= last.length * first.length) > 0) for (const [p, e] of last) for (const [q, f] of first) if (!(e | f) || (e | f) === (!(sets[p]! & WORDS) === !(sets[q]! & WORDS) ? 2 : 1)) next[p]!.push(q)
  }
  const then = (a: Part, b: Part): Part => {
    link(a.last, b.first)
    const past = (ways: Way[], empty: number[]) => empty.flatMap(e => ways.map(([p, f]): Way => [p, e | f]))
    return { first: few([...a.first, ...past(b.first, a.empty)]), last: few([...b.last, ...past(a.last, b.empty)]), empty: few(a.empty.flatMap(e => b.empty.map(f => e | f))) }
  }
  const line = (way: Piece[]) => way.map(times).reduce(then, NOTHING)
  const either = (parts: Part[]): Part => ({ first: few(parts.flatMap(p => p.first)), last: few(parts.flatMap(p => p.last)), empty: few(parts.flatMap(p => p.empty)) })
  const once = (p: Piece): Part => {
    if (sets.length > PLACES) return NOTHING
    if (p.ways) return either(p.ways.map(line))
    // letters and other characters each in a place of their own, where a \b can tell them apart
    const all = bits(p.set!), ways = (hasEdge ? [all & WORDS, all & ~WORDS] : [all]).filter(Boolean).map((set): Way => { sets.push(set); next.push([]); return [sets.length - 1, 0] })
    return { first: ways, last: ways, empty: [] }
  }
  const times = (p: Piece): Part => {
    if (p.edge) return { first: [], last: [], empty: [p.edge] }
    // what a lookaround looks for is a pattern of its own
    if (p.look) { p.look.forEach(line); return NOTHING }
    const isOpen = isLoop(p), most = Math.min(p.max, 60), min = Math.min(p.min, p.ways && isOpen ? 1 : 60)
    const all = Array.from({ length: isOpen ? Math.max(min, 1) : min }, () => once(p))
    if (isOpen) { const end = all.at(-1)!; link(end.last, end.first); isEmpty ||= p.min > 9 && end.empty.length > 0 && end.first.length > 0; if (!min) all[0] = { ...end, empty: [0] } }
    // a round more than it has to have is never an empty one
    let more = NOTHING
    if (!isOpen) for (let i = min; i < most; i++) more = { ...then({ ...once(p), empty: [] }, more), empty: [0] }
    return [...all, more].reduce(then, NOTHING)
  }
  times(loop)
  if (isEmpty || sets.length > PLACES || left < 0) return true
  // where a place leads to in the end, a bit for each, and the ways from it that lead back to it
  const ends = next.map(to => to.reduce((all, q) => all | 1n << BigInt(q), 0n))
  for (let isMore = true; isMore;) {
    isMore = false
    for (let p = next.length - 1; p >= 0; p--) { const all = next[p]!.reduce((x, q) => x | ends[q]!, ends[p]!); if (all !== ends[p]) { ends[p] = all; isMore = true } }
  }
  const round = next.map((to, p) => to.filter(q => ends[q]! >> BigInt(p) & 1n))
  // From each place on, two ways side by side. All that lead to the same places, as the ends of a list of words do, are of one kind and looked at
  // once.
  const kinds: number[][] = [], ids = new Map<string, number>(), kindOf = round.map(to => { const id = to.join(), had = ids.get(id) ?? kinds.push(to) - 1; ids.set(id, had); return had })
  const seen = new Set<number>(), pairs: [number, number][] = []
  const meet = (x: number, y: number) => {
    if (--left < 0) return true
    if (!(sets[x]! & sets[y]!)) return false
    if (x === y) return true
    const i = kindOf[x]!, j = kindOf[y]!, id = i * kinds.length + j
    if (!seen.has(id)) { seen.add(id); pairs.push([i, j]) }
    return false
  }
  for (const to of kinds) for (const [k, x] of to.entries()) for (const y of to.slice(k + 1)) if (meet(x, y)) return true
  for (const [i, j] of pairs) for (const x of kinds[i]!) for (const y of kinds[j]!) if (meet(x, y)) return true
  return false
}

// ---- Trying it

// A text a pattern matches: of each piece `times` rounds where it may repeat, and the `nth` of its alternatives and characters. It is
// cut off after some 5000 characters.
const LETTERS = [...'aB1x_-. /:=@,;"\'\t\n'].map(c => c.charCodeAt(0))
const sample = (ways: Piece[][], times: number, nth: number, room = { left: 5000 }): string => {
  const way = ways[nth % ways.length] ?? []
  return way.map(p => {
    if (p.look) return p.isBehind ? sample(p.look, times, nth, room) : ''
    if (p.edge || (room.left -= p.set ? 1 : 0) < 0) return ''
    const rounds = Math.min(p.max, Math.max(p.min, p.min === 0 && nth % 2 ? 0 : p.max > 1 ? times : 1), 200)
    const fits = p.set ? LETTERS.filter(c => p.set![c]) : [], c = p.set ? fits[nth % 3] ?? fits[0] ?? p.set.findIndex(Boolean) : 0
    return Array.from({ length: rounds }, () => p.set ? (c >= 0 && c < 128 ? String.fromCharCode(c) : c === 128 ? 'é' : '') : room.left > 0 ? sample(p.ways!, times, nth, room) : '').join('')
  }).join('')
}
// ordinary text to stand in front, and what a repeated group of the pattern itself matches, again and again
const BEFORE = ['the quick brown fox jumps over the lazy dog again and again and then some more words follow on this line', 'a'.repeat(60), 'a1'.repeat(600), '12 345 6789 '.repeat(8), 'a.b-c_d/e:f '.repeat(12), 'x '.repeat(60), 'foo_bar-baz qux '.repeat(12)]
const groups = (ways: Piece[][]): Piece[] => ways.flat().flatMap(p => [...p.ways && p.max > 1 ? [p] : [], ...groups(p.ways ?? p.look ?? [])])
// Whether the engine is as quick with a pattern that has two million ways to match a text as with any other, and so tells at once that it gives
// up. One that does not takes some 15 ms for this, and hours for others. The quickest of three, as anything can take long once.
let quick: boolean | undefined
const isQuick = () => quick ??= [0, 0, 0].some(() => { const at = Date.now(); /(?:\w+\s?)+=/.test(`${'a'.repeat(21)}! a=`); return Date.now() - at < 3 })
// Whether the engine reports no match in a text made from the pattern itself, behind other text, where the pattern does match if it is
// tried at that very place.
const loses = (src: string, ways: Piece[][], isCaseless: boolean): boolean => {
  const [re, here] = ['g', 'y'].map(f => new RegExp(src, isCaseless ? `${f}i` : f)) as [RegExp, RegExp], repeated = groups(ways)
  if (!repeated.length) return false
  // `at`: where the match of its own starts
  const isLost = (text: string, at: number) => {
    let from = 0
    for (let left = 50; left-- && from <= at;) {
      re.lastIndex = from
      const m = re.exec(text)
      if (!m) { here.lastIndex = at; return here.test(text) }
      from = m.index + (m[0].length || 1)
    }
    return false
  }
  const own = repeated.slice(0, 6).flatMap(p => [0, 1, 2].flatMap(nth => [2, 4].map(times => { const one = sample(p.ways!, times, nth); return one ? one.repeat(Math.ceil(160 / one.length)) : '' }))).filter(Boolean)
  for (const times of [1, 3]) for (let nth = 0; nth < 4; nth++) {
    const text = sample(ways, times, nth), start = text.search(re)
    if (start >= 0) for (const gap of ['! ', '\n']) for (const before of [...BEFORE, ...own]) if (isLost(before + gap + text, before.length + gap.length + start)) return true
  }
  return false
}

// Whether a rule with this pattern can miss a match and nobody would know. Kept for each, as the pane asks at every draw.
const told = new Map<string, boolean>()
export const canMiss = (src: string, isCaseless = false): boolean => {
  const id = `${isCaseless} ${src}`, was = told.get(id)
  if (was !== undefined) return was
  let is = false
  try { const ways = parse(src, isCaseless), hasEdge = /\\b/i.test(src); is = splits(ways, hasEdge, 4) || (isQuick() ? loses(src, ways, isCaseless) : splits(ways, hasEdge, 2)) } catch {}
  if (told.size > 500) told.clear()
  told.set(id, is)
  return is
}
