# redact roadmap

Open work found in the council review of the desktop surface. Two of the entries under Desktop can show a real value off the terminal: the suggestion and the question.

## Masking

- **A rule matching across a held value**: a rule can match text that straddles a value the vault already holds and split it, so neither part is masked whole.
- **A short held value inside a word**: a held value of 12 or more characters with a letter and a digit is masked wherever it stands. A shorter one, or one of letters or digits alone, matches whole words only, so inside a longer word it goes to Claude as it is. The desktop pane and `/redact test` warn when this happens.
- **A held value base64-encoded**: masking known values matches a value as it is, URL-encoded, as JSON or a shell escapes it, in another case or spread over prefixed lines, not base64-encoded.
- **Overlapping vault saves**: two saves in flight at once (a prompt and a pick, say) can race in `keep()`.
- **What "off" means**: with no rule and no env files on, the status reads `redact off`, yet values already in the vault are still masked. Decide on the wording or the behaviour.
- **Letters and digits beyond ASCII**: word boundaries and the pickable check count ASCII letters and digits only.
- **Other toasts**: toasts other than `/redact` replies use fixed wording and are not hidden against the vault. Send them through the same hiding so a later change to their text can't show a value.

## Desktop

- **A held value split across two drawn texts**: each text is hidden on its own, so a value whose halves land in two separate elements is drawn.
- **A fork of a very long session**: a fork reserves the placeholder numbers in the rows `$.session.messages()` returns, the newest 4096, so a number used only in older rows is not reserved.
- **A client attaching after a suggestion is shown**: the suggested next prompt is restored only while the terminal is the one surface, but a client that attaches while a restored suggestion sits in the box may be sent it.
- **A client attaching while a question stands**: a question Claude asks is restored only while the terminal is the one surface, but a client that attaches before you answer is sent it with its values.
- **Placeholder numbers in a `/redact test` preview**: if a prompt saves a new value while a test runs, the preview can show the same number for two values. Cosmetic; no value is shown.

## Tests

The test kit can't set these up yet:

- a pick saved from the right-click menu while another save is in flight
- whether the pane's input field resets when the pane is drawn again
- the test toast's hiding with the trial vault merged with the live one

## By design

- **The terminal shows real values**: drawing them there is the point of the terminal pane. Revisit only if a terminal can be shared off the machine.
