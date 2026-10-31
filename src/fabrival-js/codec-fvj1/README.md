@this/codec-fvj1
==========

The FVJ1 encoding (`fvj1:` followed by JSON, the Fabric data model's JSON wire
format): `Fvj1Parser` reads it into values and `Fvj1Stringifier` writes values
in its canonical form. A hand-written JSON reader on `@this/lexer` is private to
this package. The manual's `language/fvj1.md` is the specification of the
mapping; the wire format itself is specified in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/3-json-encoding.md`: the FVJ1 wire format,
  which this package implements as the manual's `language/fvj1.md` maps it onto
  this language's types; the `labs` FVJ1 conformance fixture is imported into
  the suite.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259): JSON, which the private
  reader parses.
* ECMA-262 `Number::toString(x, 10)`: the float spellings the writer produces.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  `Bytes@1`, `Hash@1`, and `KeyPair@1` states.
