@this/fval-syntax
=================

Parsing of `FabricValue` text: `BaseParser`, recursive descent over tokens, and
`BaseValueParser` on it, which holds every value production and leaves to a
subclass whether a tag is admitted (`_impl_checkTag()`) and what, beyond
FVAL1, a compound literal admits (each such hook unimplemented by default): an
expression at a value position (`_impl_parseAtValuePosition()`), more of an
expression after a value there (`_impl_continueValue()`), a part at a key
position
(`_impl_parsePart()`), a `delete` entry (`_impl_deleteEntry()`), and a spread
entry (`_impl_parseSpread()`), with the computed values they make
(`_impl_construct()`), given the positions of their items if the grammar asks
for them (`_impl_wantsItemPositions()`; FVAL1 does not, and keeps no
positions). The concrete value grammars live with their users: FVAL1
in `@this/codec-fval1` (`Fval1Parser`), and Flan's literals in
`@this/flan-parse`. The tokenizers for the value syntax are private to this
package, except `ValueTokenizer`, the one for ordinary syntax, which a grammar
whose tokens differ in some context extends (`BaseParser`'s
`_impl_newTokenizer()`); they are built on `@this/lexer`. Every character and
token goes through `CharStream` and the tokenizers, and the productions ask for
a location only to make an error, which is how the `errors` read option
(`located` or `minimal`; see `@this/lexer`) changes what errors carry without
changing the grammar.

## References

* The manual's `docs/formats/fval1/README.md` and the pages of the types'
  classes, in `src/flan-system/skeletons/core/base/`: the value syntax this
  package parses, type by type; `docs/flan/README.md` and the type pages' "Flan
  syntax" sections for Flan's tag rule and computed values; and
  `docs/flan/errors.md` for every syntax error's text and location rule.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url, for
  byte and hash payloads (through `@this/util`); and section 3.5, the zero
  bits past the last whole byte, which `Base64UrlPayload` requires of a
  digits form (its `nonCanonical` problem).
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0),
  the pseudo-random number generator the tests (`digitRuns`,
  `Base64UrlPayload`, `HexPayload`) transcribe, as the tester's
  `bench/documents.js` does (see the tester's `README.md`).
* Swift's multiline string literals: _The Swift Programming Language_ (Swift
  6.4), "Strings and Characters", "Multiline String Literals"
  ([source](https://github.com/swiftlang/swift-book/blob/main/TSPL.docc/LanguageGuide/StringsAndCharacters.md)),
  and the proposal that introduced them,
  [SE-0168](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0168-multi-line-string-literals.md)
  (Swift 4.0). `StringTokenizer#readMultiLine()` is based on their design: a
  string that begins on the line after its opening quotes and ends on the line
  before its closing ones, the whitespace before the closing quotes taken off
  every line, and a `\` at the end of a line leaving that line's newline out.
  It differs from Swift's in keeping the last line's newline unless a `-`
  precedes the closing run, where Swift's string ends without it; and in
  opening with a run of three or more quotes, closed by a run of the same
  length, where Swift's opens with exactly three and uses `#`s around them to
  allow `"""` within.
