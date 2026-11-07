@this/parser
============

Parsing of `FabricValue` text: `BaseParser`, recursive descent over tokens,
and `BaseValueParser` on it, which holds every value production and leaves
to a subclass whether a tag is admitted (`_impl_checkTag()`) and whether a
`(` at a value position of a compound literal begins a part
(`_impl_parsePart()`, unimplemented by default), with the constructions such
parts make (`_impl_construct()`).
The concrete value grammars live with their users: FVAL1 in
`@this/codec-fval1` (`Fval1Parser`), and the `fvi` language syntax's literals
in `@this/expression`. The tokenizers for the value syntax are private to
this package; they are built on `@this/lexer`. Every character and token goes
through `CharStream` and the tokenizers, and the productions ask for a
location only to make an error, which is how the `errors` read option
(`located` or `minimal`; see `@this/lexer`) changes what errors carry without
changing the grammar.

## References

* The manual's `docs/manual/formats/fval1/` pages: the value syntax this
  package parses, type by type; `docs/manual/fvi-lang/README.md` for the
  `fvi` language's tag rule and constructions; and `docs/manual/errors.md`
  for every syntax error's text and location rule.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  byte and hash payloads (through `@this/util`).
