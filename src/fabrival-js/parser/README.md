@this/parser
============

Parsing of `FabricValue` text: `BaseParser`, recursive descent over tokens,
and `BaseValueParser` on it, which holds every value production and leaves
one decision to a subclass, whether a tag is admitted (`_impl_checkTag()`).
The concrete value grammars live with their users: FVAL1 in
`@this/codec-fval1` (`Fval1Parser`), and the `fvi` language syntax's literals
in `@this/expression`. The tokenizers for the value syntax are private to
this package; they are built on `@this/lexer`. Every character and token goes
through `CharStream` and the tokenizers, which is where a fast-reading source
(one that tracks no positions) would plug in.

## References

* The manual's `docs/manual/formats/fval1/` pages: the value syntax this
  package parses, type by type; `docs/manual/fvi-lang/README.md` for the
  `fvi` language's tag rule; and `docs/manual/errors.md` for every syntax
  error's text and location rule.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  byte and hash payloads (through `@this/util`).
