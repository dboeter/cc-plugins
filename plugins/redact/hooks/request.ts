// A request to a model, masked whole as it leaves. Most of it was masked as it came in, by a hook that keeps its values out of
// the transcript too. No such hook gets the rest: what Claude Code says as the system, the words of an MCP tool's fields and of
// `--json-schema`, the facts for auto mode's check, a plan as its file reads by then, the requests Claude Code makes for itself,
// as for the page WebFetch has a model read, and the messages of a settings hook's agent. Any other can be older than what
// redact knows by now.
//
// These stay as they are: a thought, which the API checks against its signature, a picture, the line Claude Code bills by, ids
// and names, and every word that the API or a schema takes as such. A part of a request that redact doesn't know is masked too,
// by the values it knows.

type Mask = (text: string) => string

// the same thing back where nothing in it changed, so that a request with nothing to mask leaves as it was written
const swap = (o: any, more: Record<string, unknown>) => !o || Object.entries(more).every(([k, v]) => o[k] === v) ? o : { ...o, ...more }
const each = (all: any, f: (x: any) => any) => { if (!Array.isArray(all)) return all; const to = all.map(f); return to.some((x, i) => x !== all[i]) ? to : all }
// `f` over every string in a value, and its keys if `inKeys`; the same value back where nothing changed.
export const deep = (v: unknown, f: (s: string) => string, inKeys = false): unknown => {
  if (typeof v === 'string') return f(v)
  if (Array.isArray(v)) { const a = v.map(x => deep(x, f, inKeys)); return a.some((x, i) => x !== v[i]) ? a : v }
  if (v && typeof v === 'object') {
    const es = Object.entries(v)
    const out = es.map(([k, x]) => [inKeys ? f(k) : k, deep(x, f, inKeys)] as const)
    return out.some(([k, x], i) => k !== es[i]![0] || x !== es[i]![1]) ? Object.fromEntries(out) : v
  }
  return v
}

// a text under one of these keys is a word, or the name of a field: in a schema, among the check's facts, and in a message
const SCHEMA = new Set(['type', 'format', 'pattern', 'required', 'propertyOrdering', 'contentEncoding', 'contentMediaType', '$ref', '$id', '$schema', '$anchor', '$dynamicRef', '$dynamicAnchor'])
// What a schema has by the names of fields, or of parts of its own: a schema for each, or a list of more names. And what is no
// part of it but a value, whose words are its own.
const NAMED = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependentRequired', 'dependencies']), DATA = new Set(['default', 'const', 'enum', 'examples'])
const FACTS = new Set(['type', 'permission_mode', 'platform', 'source']), BLOCK = new Set(['type', 'id', 'tool_use_id', 'name', 'tool_name', 'media_type', 'file_id', 'signature', 'encrypted_content', 'ttl', 'scope'])
const SEALED = new Set(['thinking', 'redacted_thinking', 'image', 'base64'])
// the same thing with `f` over what stands under each key
const under = (o: any, f: (k: string, x: any) => any) => swap(o, Object.fromEntries(Object.entries(o).map(([k, x]) => [k, f(k, x)])))
// `f` over every string in a schema but those words and names
const schema = (v: any, f: Mask): any => typeof v === 'string' ? f(v) : Array.isArray(v) ? each(v, x => schema(x, f)) : !v || typeof v !== 'object' ? v
  : under(v, (k, x) => SCHEMA.has(k) && (typeof x === 'string' || Array.isArray(x)) ? x : DATA.has(k) ? deep(x, f) : NAMED.has(k) && x && typeof x === 'object' ? under(x, (_, y) => Array.isArray(y) ? y : schema(y, f)) : schema(x, f))
// `f` over every string in a value but those of these words. What a call carries is none of the API's words: an MCP tool takes
// fields of any name, and a value can stand in the name too.
const inside = (v: any, f: Mask, words: Set<string>): any => typeof v === 'string' ? f(v) : Array.isArray(v) ? each(v, x => inside(x, f, words))
  : !v || typeof v !== 'object' || (words === BLOCK && SEALED.has(v.type)) ? v
  : under(v, (k, x) => words === BLOCK && k === 'input' ? deep(x, f, true) : words.has(k) && (typeof x === 'string' || Array.isArray(x)) ? x : inside(x, f, words))

const BILLING = /^x-anthropic-billing-header:[^\n]*/
// at the top of a request, what the API takes as it is, and then the parts that `outgoing` goes through
const TOP = new Set(['model', 'fallbacks', 'metadata', 'thinking', 'tool_choice', 'context_management', 'container', 'mcp_servers', 'stop_sequences', 'service_tier', 'speed', 'inference_geo', 'betas', 'anthropic_beta', 'anthropic_version',
  'system', 'tools', 'messages', 'safeguards', 'output_config'])

// `f` masks a text, `known` only the values redact knows by now: what Claude wrote itself, a made-up key say, gives it none.
export const outgoing = (b: any, f: Mask, known: Mask): any => {
  const system = (s: string) => { const line = BILLING.exec(s)?.[0] ?? ''; return line + f(s.slice(line.length)) }
  return swap(b, {
    ...Object.fromEntries(Object.entries(b).filter(([k]) => !TOP.has(k)).map(([k, x]) => [k, inside(x, known, BLOCK)])),
    system: inside(b.system, system, BLOCK),
    tools: each(b.tools, t => swap(t, { description: schema(t?.description, f), input_schema: schema(t?.input_schema, f) })),
    messages: each(b.messages, m => {
      const by = m?.role === 'assistant' ? known : f
      // Claude Code puts the plan in the call that ends plan mode
      return swap(m, { content: Array.isArray(m?.content) ? each(m.content, c => inside(c, c?.name === 'ExitPlanMode' ? f : by, BLOCK)) : inside(m?.content, by, BLOCK) })
    }),
    safeguards: each(b.safeguards, x => swap(x, { ...inside(x, known, BLOCK), classifier_context: inside(x?.classifier_context, f, FACTS) })),
    output_config: swap(b.output_config, { format: swap(b.output_config?.format, { schema: schema(b.output_config?.format?.schema, f) }) }),
  })
}

// Whether a request is signed over its body, as those to Amazon Bedrock and Claude Platform on AWS are without an API key: one
// that is changed is refused.
export const isSigned = (headers: Record<string, string> = {}) => Object.keys(headers).some(k => /^x-amz-(?:date|content-sha256)$/i.test(k))

// The body of a request to a model, undefined for any other request.
export const bodyOf = (url: string, written: unknown): any => {
  let b: any
  try { b = typeof written === 'string' ? JSON.parse(written) : undefined } catch {}
  return Array.isArray(b?.messages) || (b && typeof b === 'object' && /\/v1\/messages\//.test(url)) ? b : undefined
}
// What becomes of such a request: undefined where it leaves as it was written, its new body, or why it is not sent; neither where
// it holds a value and is signed. `look` gives the two masks for what redact knows by then, `size` how many values that is: once
// more where a look found one, as a text before it can hold it too.
export const leaving = (url: string, headers: Record<string, string> | undefined, body: any, look: () => [Mask, Mask], size: () => number): { body?: string; deny?: string } | undefined => {
  let safe = body
  for (let n = -1; n !== size();) { n = size(); safe = outgoing(body, ...look()) }
  if (safe === body) return undefined
  if (!isSigned(headers)) return { body: JSON.stringify(safe) }
  // of a large file, before a Read answers: refused, it makes Claude Code estimate the number itself
  return /\/count_tokens(?:\?|$)/.test(url) ? { deny: 'redact does not send a masked value to have its tokens counted' } : {}
}
