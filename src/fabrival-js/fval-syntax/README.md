@this/fval-syntax
=================

Parsing of `FabricValue` text: `BaseParser`, recursive descent over tokens, and
`BaseValueParser` on it, which holds every value production and leaves to a
subclass whether a tag is admitted (`_impl_checkTag()`) and what, beyond
FVAL1, a compound literal admits (each such hook unimplemented by default): an
expression at a value position (`_impl_parseAtValuePosition()`), more of an
expression after a value there (`_impl_continueValue()`), a part at a key
position
(`_impl_parsePart()`), a `void` entry (`_impl_voidEntry()`), and a spread
entry (`_impl_parseSpread()`), with the constructions they make
(`_impl_construct()`), given the positions of their items if the grammar asks
for them (`_impl_wantsItemPositions()`; FVAL1 does not, and keeps no
positions). The concrete value grammars live with their users: FVAL1
in `@this/codec-fval1` (`Fval1Parser`), and Flan's literals in
`@this/flan-parse`. The tokenizers for the value syntax are private to this
package, except `ValueTokenizer`, the one for ordinary syntax, which a grammar
whose tokens differ in some context extends (`BaseParser`'s
`_impl_newTokenizer()`); they are built on `@this/lexer`. Every character and
token goes through `CharStream` and the tokenizers, and the productions get for
a location only to make an error, which is how the `errors` read option
(`located` or `minimal`; see `@this/lexer`) changes what errors carry without
changing the grammar.

## References

* The manual's `docs/manual/formats/fval1/README.md` and the type pages in
  `docs/manual/data-model/`: the value syntax this package parses, type by
  type; `docs/manual/flan/README.md` and the type pages' "Flan syntax"
  sections for Flan's tag rule and constructions; and
  `docs/manual/flan/errors.md` for every syntax error's text and location
  rule.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  byte and hash payloads (through `@this/util`); and section 3.5, the zero
  bits past the last whole byte, which `Base64UrlPayload` requires of a
  digits form (its `nonCanonical` problem).
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0),
  the pseudo-random number generator the tests (`digitRuns`,
  `Base64UrlPayload`, `HexPayload`) transcribe, as the tester's
  `bench/documents.js` does (see the tester's `README.md`).

### Possibly recalled

* POSSIBLY-RECALLED: the multi-line string that `StringTokenizer` reads
  (`#readMultiLine()`): opened by a run of three or more quotes ending its
  line, closed by the first line beginning, after its indentation, with a run
  of the same length, that indentation taken off every content line and a
  line without it an error, and a `\` at the end of a line suppressing its
  newline. It resembles C#'s [raw string
  literals](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/tokens/raw-string)
  (a delimiter of three or more quotes, the closing line's indentation taken
  off every line) and Swift's [multiline string
  literals](https://github.com/swiftlang/swift-book/blob/main/TSPL.docc/LanguageGuide/StringsAndCharacters.md)
  (escapes within, the closing delimiter's indentation taken off, a trailing
  `\` joining lines), and differs from both in keeping the final newline
  unless a `-` precedes the closing run. No source is named in its history,
  so whether the design was drawn from either is not known.
