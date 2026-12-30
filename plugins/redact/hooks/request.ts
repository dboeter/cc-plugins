// What a request to a model holds that Claude Code put there by itself, past the hooks that see each text of the person's on
// its way in: all it says as the system, reminders among them, the words of an MCP tool's fields and of `--json-schema`, the
// facts that auto mode's check gets, a plan as its file reads by then, and the whole of a request that is its own, as for the
// page WebFetch has a model read or a name for the session. redact.tsx masks these as the request leaves.
//
// The rows of the conversation stay as they were kept. So do a thought, which the API checks against its signature, a picture,
// the line Claude Code bills by, its own tools, and every word that the API or a schema takes as such.

type Mask = (text: string) => string

// the same thing back where nothing in it changed, so that a request with nothing to mask leaves as it was written
const swap = (o: any, more: Record<string, unknown>) => !o || Object.entries(more).every(([k, v]) => o[k] === v) ? o : { ...o, ...more }
const each = (all: any, f: (x: any) => any) => { if (!Array.isArray(all)) return all; const to = all.map(f); return to.some((x, i) => x !== all[i]) ? to : all }

// words of the API and of JSON Schema: a value under one of these keys is one, or names a field that keeps its name
const WORDS = new Set(['type', 'format', 'pattern', 'required', 'dependentRequired', 'propertyOrdering', 'contentEncoding', 'contentMediaType', '$ref', '$id', '$schema', '$anchor', '$dynamicRef', '$dynamicAnchor', 'permission_mode', 'platform', 'source'])
// `f` over every string in a value but those words. A field that is called `type` holds an object, and is gone through.
const inside = (v: any, f: Mask): any => typeof v === 'string' ? f(v) : Array.isArray(v) ? each(v, x => inside(x, f))
  : v && typeof v === 'object' ? swap(v, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, WORDS.has(k) && (typeof x === 'string' || Array.isArray(x)) ? x : inside(x, f)]))) : v

const REMINDER = /^\s*<system-reminder>/, BILLING = /^x-anthropic-/, THEIRS = /^(?:mcp__|StructuredOutput$)/

export const outgoing = (b: any, f: Mask): any => {
  // a request of the conversation has Claude's tools with it
  const isOwn = !(Array.isArray(b.tools) && b.tools.some((t: any) => t?.input_schema))
  const words = (c: any, isAll: boolean): any => {
    if (typeof c === 'string') return isAll || REMINDER.test(c) ? f(c) : c
    if (Array.isArray(c)) return each(c, x => words(x, isAll))
    if (c?.type === 'text' && typeof c.text === 'string') return swap(c, { text: words(c.text, isAll) })
    if (c?.type === 'tool_use' && (isAll || c.name === 'ExitPlanMode')) return swap(c, { input: inside(c.input, f) })
    if (c?.type === 'tool_result') return swap(c, { content: words(c.content, isAll) })
    if (c?.type === 'document' && isAll && c.source?.type === 'text') return swap(c, { source: swap(c.source, { data: words(c.source.data, true) }) })
    return c
  }
  return swap(b, {
    system: each(typeof b.system === 'string' ? f(b.system) : b.system, x => BILLING.test(x?.text) ? x : words(x, true)),
    tools: each(b.tools, t => THEIRS.test(t?.name) ? swap(t, { description: inside(t.description, f), input_schema: inside(t.input_schema, f) }) : t),
    messages: each(b.messages, m => swap(m, { content: words(m?.content, isOwn || m?.role === 'system') })),
    safeguards: each(b.safeguards, x => swap(x, { classifier_context: inside(x?.classifier_context, f) })),
  })
}

// Whether a request is signed over its body, as those to Amazon Bedrock are without an API key: one that is changed is refused.
export const isSigned = (headers: Record<string, string> = {}) => Object.keys(headers).some(k => /^x-amz-(?:date|content-sha256)$/i.test(k))
