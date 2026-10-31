@this/parser
============

Parsing of `FabricValue` text: `ValueParser` over a tokenizer-based
`BaseParser`, which the expression parser also extends. The tokenizers for the
value syntax are private to this package; they are built on `@this/lexer`.

## References

* The manual's `docs/manual/language/` pages: the value syntax this package
  parses, type by type, and `errors.md` for every syntax error's text and
  location rule.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  byte and hash payloads (through `@this/util`).
