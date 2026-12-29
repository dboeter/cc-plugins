// A rule of the rules file: a JavaScript regex, the label its placeholders take (`replacement`:
// API_KEY masks as API_KEY_n), whether it is on, and its options (`ignoreCase`, and `min`,
// `strong`, `prose` as Pattern below has them). `name` is what the pane and the vault call it.
export type Rule = { name?: string; pattern: string; replacement: string; enabled?: boolean; ignoreCase?: boolean; min?: number; strong?: boolean; prose?: boolean }

// The rules a new rules file holds: four examples, all off, so nothing is masked until the person
// turns one on or adds their own. Copied into the file once; a later version's change to them
// does not reach it. Their repeats are bounded ({1,64}, {1,512}): unbounded, a crafted output
// (thousands of `-eyJ`) takes time quadratic in its size, outruns the hook budget and gets the
// row withheld. The speed test in redact.test.ts pins this. A real-looking token here would trip
// the pre-push secret scan, so the names describe a match rather than show one.
export const EXAMPLES: Rule[] = [
  // JS copy of ~/dotagents/scripts/git-hooks/lib/secret-content.ere's vendor shapes (plus hf_, ya29.).
  // Starts apart from letters and digits, so not in `disk-encryption-…`, or right after what ends in
  // one but is no part of a word: a colour code, a JSON escape, a URL's `%3D` (`%253D` in another URL), mysql's `-p`.
  { name: 'Example: API keys and tokens (sk-, ghp_, AKIA, xoxb-, JWTs and more)',
    pattern: /(?:(?<![A-Za-z0-9])|(?<=\x1b\[[\d;]{0,20}m|\\(?:[bfnrt]|u[\dA-Fa-f]{4})|%(?:25){0,3}[\dA-Fa-f]{2}|(?<![\w-])-p))(?:sk-[\w-]{20,}|gh[pousr]_\w{36,}|github_pat_\w{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|AIza[\w-]{35}|[sr]k_(?:live|test)_[0-9A-Za-z]{24,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|dckr_pat_[\w-]{20,}|SG\.[\w-]{20,}\.[\w-]{20,}|hf_[A-Za-z0-9]{30,}|ya29\.[\w-]{20,}|eyJ[\w-]{1,512}\.[\w-]+\.[\w-]+)/.source,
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
  // A country that has IBANs, two check digits, then 11 to 30 letters and digits, in groups of four or
  // not. Nothing checks those digits, so a long number that starts with such letters matches too; an
  // order number (`NL12345678`) or a VAT number is too short.
  { name: 'Example: IBANs (bank account numbers)',
    pattern: /(?<![A-Za-z0-9])(?:A[DELTZ]|B[AEGHIRY]|C[HRYZ]|D[EJKO]|E[EGS]|F[IKOR]|G[BEILRT]|H[NRU]|I[ELQST]|JO|K[WZ]|L[BCITUVY]|M[CDEKNRTU]|N[ILO]|OM|P[KLST]|QA|R[OSU]|S[ACDEIKMOTV]|T[LNR]|UA|V[AG]|XK|YE)\d{2}(?=(?: ?[A-Z0-9]){11})(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Za-z0-9])/.source,
    replacement: 'IBAN', enabled: false },
  // With a country code (`+31 6 12345678`, `+1 (415) 555-2671`, `0031 20 1234567`), 8 to 15 digits in
  // all; or a national number written as one: a 0 and an area code apart (`020-1234567`), a mobile one
  // of 06 or 07 (`0612345678`), an area code in brackets, or 415-555-2671. A bare row of digits is
  // none, so an order number, a timestamp and an amount stay.
  { name: 'Example: phone numbers (+31 6 12345678, 020-1234567, (415) 555-2671)',
    pattern: /(?<![\w.+\/-])(?:(?:\+|00(?=[1-9]\d{0,2}[ -]))(?=(?:[ .()-]{0,3}\d){8,15}(?!\d))(?:[1-9]\d{7,14}|[1-9]\d{0,2}(?:[ -]?\(\d{1,4}\)[ -]?\d{1,8})?(?:[ -]\d{1,8}){1,6}|[1-9]\d{0,2}(?:[ -]?\(\d{1,4}\)[ -]?\d{4,12})|[1-9]\d{0,2}(?:\.\d{1,4}){2,5})|0[1-9]\d{0,2}[ -]\d{6,8}|0[67](?:[ -]?\d{2}){4}|\(0?[1-9]\d{1,3}\)[ -]?\d{3,4}[ -]?\d{3,4}|[2-9]\d{2}([-.])[2-9]\d{2}\1\d{4})(?![\w-]|[.:]\d)/.source,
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
