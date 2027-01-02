// A rule of the rules file: a JavaScript regex, the label its placeholders take (`replacement`:
// API_KEY masks as API_KEY_n), whether it is on, and its options (`ignoreCase`, and `min`,
// `strong`, `prose` as Pattern below has them). `name` is what the pane and the vault call it.
export type Rule = { name?: string; pattern: string; replacement: string; enabled?: boolean; ignoreCase?: boolean; min?: number; strong?: boolean; prose?: boolean }

// What a value can stand right behind without being a part of a word: a colour code, a JSON escape, a URL's `%3D` (`%253D` in
// another URL).
const GLUE = /\x1b\[[\d;]{0,20}m|\\(?:[bfnrt]|u[\dA-Fa-f]{4})|%(?:25){0,3}[\dA-Fa-f]{2}/.source
// How long an IBAN is, by its country (the IBAN registry). So the word or the amount behind one is no part of it.
const IBANS: Record<number, string> = {
  15: 'NO', 16: 'BE', 18: 'DK|F[IKO]|GL|NL|SD', 19: 'MK|SI', 20: 'AT|BA|EE|KZ|L[TU]|MN|XK', 21: 'CH|HR|L[IV]', 22: 'B[GH]|CR|DE|G[BE]|IE|ME|RS|VA', 23: 'AE|GI|I[LQ]|OM|SO|TL', 24: 'AD|CZ|ES|MD|PK|RO|S[AEK]|TN|VG',
  25: 'LY|PT|ST', 26: 'IS|TR', 27: 'BI|DJ|FR|GR|IT|M[CR]|SM', 28: 'A[LZ]|BY|CY|DO|GT|H[NU]|LB|NI|PL|SV', 29: 'BR|EG|PS|QA|UA', 30: 'JO|KW|MU|YE', 31: 'MT|SC', 32: 'LC', 33: 'RU',
}
// The country codes there are, so that `+1798500000` in a diff is none: a 1 stands before an area code from 200 up.
const COUNTRY = /1(?=[ .()-]*[2-9])|7|2(?:[07]|[1-69]\d)|3(?:[0-469]|[578]\d)|4(?:[013-9]|2\d)|5(?:[1-8]|[09]\d)|6(?:[0-6]|[7-9]\d)|8(?:[1246]|[058]\d)|9(?:[0-58]|[679]\d)/.source
// a day, a month and a year, in either order
const DATE = /\d{1,2}[ .\/-]\d{1,2}[ .\/-](?:19|20)\d\d(?!\d)|(?:19|20)\d\d-\d\d-\d\d/.source

// A phone number with its country code: 8 to 15 digits. A `+` that starts a line, or stands behind the number Read gives one,
// can be a diff's: there a bare row of digits needs the length that a number with its country code has.
const ABROAD = `(?:\\+|%2[Bb]|00(?=[1-9]\\d{0,2}[ -]))(?!${DATE})(?=(?:${COUNTRY}))(?=(?:[ .()-]{0,3}\\d){8,15}(?!\\d))`
  + /(?:(?<!(?:^|\n)(?:[ \t]{0,8}\d{1,7}\t)?\+)|(?=\d{1,3}[ (.-])|(?=1\d{10}(?!\d)|4[57]\d{8}(?!\d)|[2-9]\d{10,12}(?!\d)))/.source
  + /(?:[1-9]\d{7,14}|[1-9]\d{0,2}(?:[ -]?\(\d{1,4}\)[ -]?\d{1,8})?(?:[ -]\d{1,8}){1,6}|[1-9]\d{0,2}(?:[ -]?\(\d{1,4}\)[ -]?\d{4,12})|[1-9]\d{0,2}(?:\.\d{1,4}){2,5})/.source
// one of 9 to 11 digits that starts with a 0, its area code apart or in brackets
const AREA = /(?=\(?0(?:[ ()\/-]{0,3}\d){8,10}(?!\d))(?:0[1-9]\d{0,3}(?: ?[\/-] ?| )\d{2,8}(?:[ -]\d{2,4}){0,4}|\(0[1-9]\d{0,3}\)[ -]?\d{2,8}(?:[ -]\d{2,4}){0,4})/.source
// a mobile one of 06 or 07 without a break too, and two of ten digits that no table has
const NATIONAL = /0[67](?:[ -]?\d{2}){4}|\([1-9]\d{1,3}\)[ -]?\d{3,4}[ -]?\d{3,4}|[2-9]\d{2}([-.])[2-9]\d{2}\1\d{4}/.source

// The rules a new rules file holds: four examples, all off, so nothing is masked until the person
// turns one on or adds their own. Copied into the file once; a later version's change to them
// does not reach it. Their repeats are bounded ({1,64}, {1,512}): unbounded, a crafted output
// (thousands of `-eyJ`) takes time quadratic in its size, outruns the hook budget and gets the
// row withheld. The speed test in redact.test.ts pins this. A real-looking token here would trip
// the pre-push secret scan, so the names describe a match rather than show one.
export const EXAMPLES: Rule[] = [
  // JS copy of ~/dotagents/scripts/git-hooks/lib/secret-content.ere's vendor shapes (plus hf_, ya29.).
  // Starts apart from letters and digits, so not in `disk-encryption-…`, or behind GLUE or mysql's `-p`.
  { name: 'Example: API keys and tokens (sk-, ghp_, AKIA, xoxb-, JWTs and more)',
    pattern: `(?:(?<![A-Za-z0-9])|(?<=${GLUE}|(?<![\\w-])-p))` + /(?:sk-[\w-]{20,}|gh[pousr]_\w{36,}|github_pat_\w{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{35}|[sr]k_(?:live|test)_[0-9A-Za-z]{24,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|dckr_pat_[\w-]{20,}|SG\.[\w-]{20,}\.[\w-]{20,}|hf_[A-Za-z0-9]{30,}|ya29\.[\w-]{20,}|eyJ[\w-]{1,512}\.[\w-]+\.[\w-]+)/.source,
    replacement: 'API_KEY', enabled: false },
  // Starts where a run of address characters does, so a local part past 64 is left whole rather
  // than cut. Not `git@`, a git host's ssh user; a TLD of letters leaves `react@18.2.0` alone,
  // `(?![1-9]x\.)` an image's `@2x.png`. Not the `pass@host` of `scheme://user:pass@host`, nor a
  // systemd unit (`getty@tty1.service`) or a call (`obj@foo.bar()`): the TLD is no unit suffix and
  // no `(` follows it. The domain ends where no `.label` follows, so a rejected TLD is not
  // traded for a shorter domain.
  { name: 'Example: email addresses',
    pattern: /(?<![\w.+-])(?!git@)[\w.+-]{1,64}(?<!:\/\/[^\s\/@:]{1,64}:[^\s\/@]{0,128})@(?![1-9]x\.)(?:[\w-]{1,63}\.){1,8}(?!(?:service|socket|target|mount|timer|slice|path|device|scope|swap|automount)(?![\w-]))[A-Za-z]{2,24}(?![\w-]|\.[\w-]|\()/.source,
    replacement: 'EMAIL', enabled: false },
  // A country that has IBANs, two check digits, and as many letters and digits as its IBANs have, in groups of four or not.
  // Nothing checks those digits, so a number of just that length that starts with such letters matches too; an order number
  // (`NL12345678`) or a VAT number is shorter.
  { name: 'Example: IBANs (bank account numbers)',
    pattern: `(?:(?<![A-Za-z0-9])|(?<=${GLUE}))(?:${Object.entries(IBANS).map(([n, of]) => `(?:${of})\\d{2}(?: ?[A-Z0-9]){${Number(n) - 4}}`).join('|')})(?![A-Za-z0-9])`,
    replacement: 'IBAN', enabled: false },
  // With a country code (`+31 6 12345678`, `+1 (415) 555-2671`, `0031 20 1234567`), 8 to 15 digits in all; or a national number
  // written as one, of 9 to 11 digits: a 0 and an area code apart (`020-1234567`, `020 123 4567`), a mobile one of 06 or 07
  // (`0612345678`), an area code in brackets, or 415-555-2671. A bare row of digits is none, so an order number, a timestamp and
  // an amount stay, and so do a date and three numbers of a table (`415 555 2671`). A `+` that starts a line can be a diff's: there
  // a row of digits needs the length that a number with its country code has.
  { name: 'Example: phone numbers (+31 6 12345678, 020-1234567, (415) 555-2671)',
    pattern: `(?:(?<![\\w.+\\/-])|(?<=${GLUE}))(?!${DATE})(?:${ABROAD}|${AREA}|${NATIONAL})(?![\\w-]|[.:]\\d)`,
    replacement: 'PHONE', enabled: false },
]

// a value with no letter or digit (`**`, `...`) is markup or code, never a secret
export const ALNUM = /[A-Za-z0-9]/
// A value that looks like a secret on its own: 8 or more characters, of at least two kinds out
// of letters, digits and symbols (whitespace is no symbol, so a misread phrase is not one). A
// `strong` rule, which guesses from context alone, masks only such a value.
export const strong = (s: string) => s.length >= 8 && [/[A-Za-z]/, /[0-9]/, /[^A-Za-z0-9\s]/].filter(k => k.test(s)).length >= 2
// Whether a value is long and mixed enough to be nothing else: 12 or more characters, with a letter
// and a digit. Such a value matches inside a word too (`tok_` and the value, a colour code and the
// value). Any other (`hunter2`, a PIN) matches as a whole word only.
export const standsOut = (s: string) => s.length >= 12 && /[A-Za-z]/.test(s) && /[0-9]/.test(s)
