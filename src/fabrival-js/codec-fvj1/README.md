@this/codec-fvj1
==========

The FVJ1 encoding (`fvj1:` followed by JSON, the Fabric data model's JSON wire
format): `Fvj1Parser` reads it into values and `Fvj1Stringifier` writes values
in its canonical form. The JSON layer (the tokenizer, reader, and the node
structure the decoder works from, and the string escaping the stringifier
uses) is `@this/codec-json`'s; what is FVJ1's own is the private `Fvj1Decoder`
over that structure and the format's reserved forms. An instance under one of
the standard instance tags is read from, and written as, the state that its
tag's description (`@this/standard-instances`'s `StandardInstanceTag`)
defines, which is checked on reading and on writing; and a `quant` under one
of the standard quant units with an `int` value is read from, and written as,
its unit's tagged state, by the unit's description (`StandardQuantUnit`
there). The tag syntax is
`@this/util`'s `TagSyntax`, which FVAL1 shares.
`Fvj1Parser`'s entry points take the read options, of which `errors` is
`located` (the default) or `minimal` (see `@this/lexer`); the decoder's errors
are located as the JSON layer's are, since the parser decodes each value while
its text is still kept. The manual's `formats/fvj1.md` is the specification of
the mapping; the wire format itself is specified in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/3-json-encoding.md`: the FVJ1 wire format,
  which this package implements as the manual's `formats/fvj1.md` maps it onto
  `FabricValue` types; the `labs` FVJ1 conformance fixture is imported into
  the suite.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259): JSON, which
  `@this/codec-json` parses for this package.
* ECMA-262 `Number::toString(x, 10)`: the float digits the writer produces,
  through `@this/codec-json`'s `JsonText`.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, for
  `Bytes@1` and `Hash@1` states and the integer states.
