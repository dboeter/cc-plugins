// The placeholder's format: how one is written, found, escaped and read.

// A placeholder is a shell parameter, ${REDACT_n:?LABEL}: bash expands it by itself where redact
// sets REDACT_n (see `lend`), stops with LABEL as the error where it is unset, and real text
// rarely holds one, so a token of its shape is read as ours. Numbers run across all labels, as the
// number alone names the variable. No file of this plugin holds one with a number, escaped or not:
// a restore would rewrite it.
export const OPEN = '${REDACT_'
export const token = (n: number | string, label: string) => `${OPEN}${n}:?${label}}`
// a placeholder or an escaped one, both kept whole by every pass that splits on it. Lowercase
// letters after the number mark another spelling of that number's value (see `mint`).
export const PH_SPLIT = /(\$\{!?REDACT_\d+[a-z]*(?:@[0-9A-Za-z]{2,8})?:\?[A-Z][A-Z0-9_]*\})/
// A placeholder escaped: `!` after the brace. Restore gives its literal text and never looks it
// up, so text about placeholders (a doc, a report) can name one.
export const ESC = '${!REDACT_'
export const PH_OR_ESC = /\$\{(!?)(REDACT_\d+[a-z]*(?:@[0-9A-Za-z]{2,8})?:\?[A-Z][A-Z0-9_]*\})/g
export const PH_START = /^\$\{!?REDACT_\d+[a-z]*(?:@[0-9A-Za-z]{2,8})?:\?[A-Z][A-Z0-9_]*\}/
export const PLAIN_PH = /\$\{REDACT_(\d+)[a-z]*:\?([A-Z][A-Z0-9_]*)\}/g
// One that names its session, by the start of its id: `${REDACT_n@3b1cf2a0:?API_KEY}`. A plan's file has these, as another
// session may carry the plan out, and there the number alone is another value.
export const STAMPED = /\$\{REDACT_(\d+[a-z]*)@([0-9A-Za-z]{2,8}):\?([A-Z][A-Z0-9_]*)\}/g
export const stampOf = (id: string) => id.replace(/[^0-9A-Za-z]/g, '').slice(0, 8)
// whether text may hold a placeholder, escaped or not
export const holdsPh = (s: string) => s.includes(OPEN) || s.includes(ESC)
export const numberOf = (p: string) => parseInt(p.slice(OPEN.length), 10)
// the placeholder of a variant's number, its letters dropped
export const baseOf = (p: string) => p.replace(/^(\$\{REDACT_\d+)[a-z]+/, '$1')
export const labelOf = (p: string) => p.slice(p.indexOf('?') + 1, -1)
