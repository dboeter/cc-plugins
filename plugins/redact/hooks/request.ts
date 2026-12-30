// A request to a model, masked whole as it leaves. Most of it was masked as it came in, by a hook that keeps its values out of
// the transcript too. No such hook gets the rest: what Claude Code says as the system, the words of an MCP tool's fields and of
// `--json-schema`, the facts for auto mode's check, a plan as its file reads by then, the requests Claude Code makes for itself,
// as for the page WebFetch has a model read, and the messages of a settings hook's agent. Any other can be older than what
// redact knows by now.
//
// These stay as they are: a thought, which the API checks against its signature, a picture, the line Claude Code bills by, ids
// and names, and every word that the API or a schema takes as such.

type Mask = (text: string) => string

// the same thing back where nothing in it changed, so that a request with nothing to mask leaves as it was written
const swap = (o: any, more: Record<string, unknown>) => !o || Object.entries(more).every(([k, v]) => o[k] === v) ? o : { ...o, ...more }
const each = (all: any, f: (x: any) => any) => { if (!Array.isArray(all)) return all; const to = all.map(f); return to.some((x, i) => x !== all[i]) ? to : all }

// a text under one of these keys is a word, or the name of a field: in a schema, among the check's facts, and in a message
const SCHEMA = new Set(['type', 'format', 'pattern', 'required', 'dependentRequired', 'propertyOrdering', 'contentEncoding', 'contentMediaType', '$ref', '$id', '$schema', '$anchor', '$dynamicRef', '$dynamicAnchor'])
const FACTS = new Set(['type', 'permission_mode', 'platform', 'source']), BLOCK = new Set(['type', 'id', 'tool_use_id', 'name', 'tool_name', 'media_type', 'file_id', 'signature', 'encrypted_content', 'ttl', 'scope']), NONE = new Set<string>()
const SEALED = new Set(['thinking', 'redacted_thinking', 'image', 'base64'])
// `f` over every string in a value but those. A schema's field that is called `type` holds an object, and is gone through.
const inside = (v: any, f: Mask, words: Set<string>): any => typeof v === 'string' ? f(v) : Array.isArray(v) ? each(v, x => inside(x, f, words))
  : !v || typeof v !== 'object' || (words === BLOCK && SEALED.has(v.type)) ? v
  : swap(v, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, words.has(k) && (typeof x === 'string' || Array.isArray(x)) ? x : inside(x, f, words)])))

const BILLING = /^x-anthropic-/

// `f` masks a text, `known` only the values redact knows by now: what Claude wrote itself, a made-up key say, gives it none.
export const outgoing = (b: any, f: Mask, known: Mask): any => {
  // Claude Code puts the plan in the call that ends plan mode
  const call = (c: any) => swap(c, { input: inside(c.input, c.name === 'ExitPlanMode' ? f : known, NONE) })
  return swap(b, {
    system: Array.isArray(b.system) ? each(b.system, x => BILLING.test(x?.text) ? x : inside(x, f, BLOCK)) : inside(b.system, f, BLOCK),
    tools: each(b.tools, t => swap(t, { description: inside(t?.description, f, SCHEMA), input_schema: inside(t?.input_schema, f, SCHEMA) })),
    messages: each(b.messages, m => {
      const by = m?.role === 'assistant' ? known : f
      return swap(m, { content: Array.isArray(m?.content) ? each(m.content, c => c?.type === 'tool_use' ? call(c) : inside(c, by, BLOCK)) : inside(m?.content, by, BLOCK) })
    }),
    safeguards: each(b.safeguards, x => swap(x, { classifier_context: inside(x?.classifier_context, f, FACTS) })),
    output_config: swap(b.output_config, { format: swap(b.output_config?.format, { schema: inside(b.output_config?.format?.schema, f, SCHEMA) }) }),
  })
}

// Whether a request is signed over its body, as those to Amazon Bedrock and Claude Platform on AWS are without an API key: one
// that is changed is refused.
export const isSigned = (headers: Record<string, string> = {}) => Object.keys(headers).some(k => /^x-amz-(?:date|content-sha256)$/i.test(k))
