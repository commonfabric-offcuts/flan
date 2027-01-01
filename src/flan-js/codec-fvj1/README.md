@this/codec-fvj1
==========

The FVJ1 encoding (`fvj1:` followed by JSON, the Fabric data model's JSON wire
format): `Fvj1Parser` reads it into values and `Fvj1Stringifier` writes values
in its canonical form. The JSON layer (the tokenizer, reader, and the node
structure the decoder works from, and the string escaping the stringifier uses)
is `@this/codec-json`'s; what is FVJ1's own is the private `Fvj1Decoder` over
that structure and the format's reserved forms. A pickle under one of the
standard pickle tags is read from, and written as, the state that its tag's
description (`@this/standard-pickles`'s `StandardPickleTag`) defines, which is
checked on reading and on writing; and a `quant` under one of the standard quant
units with an `int` value is read from, and written as, its unit's tagged state,
by the unit's description (`StandardQuantUnit` there). A `message` is read from,
and written as, the state of `Message@1`, the standard type the format reserves
for it (`Fvj1Util.MESSAGE_TAG`), its arguments decoded and encoded as any array
and record are. The tag syntax is `@this/util`'s `TagSyntax`, which FVAL1
shares. `Fvj1Guarantees` holds this implementation's FVJ1 guarantees, the
manual's "Implementation guarantees", which `core:implementation` serves as
`limits[@fvj1]`. `Fvj1Parser`'s entry points (`parseOne()`, `parseStream()`, and
`parseNext()`, the next value of a series and how much text it took) take the
read options, of which `errors` is `located` (the default) or `minimal` (see
`@this/lexer`); the decoder's errors are located as the JSON layer's are, since
the parser decodes each value while its text is still kept. The manual's
`formats/fvj1.md` is the specification of the mapping; the wire format itself is
specified in the Common Fabric [`labs`](https://github.com/commonfabric/labs)
project's
[`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md).

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md):
  the FVJ1 wire format, which this package implements as the manual's
  `formats/fvj1.md` maps it onto `FabricValue` types; the `labs` FVJ1
  conformance fixture is imported into the suite.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html): JSON, which
  `@this/codec-json` parses for this package.
* ECMA-262 [`Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring): the float
  digits the writer produces, through `@this/codec-json`'s `JsonText`.
* ECMA-262 [`QuoteJSONString`](https://tc39.es/ecma262/#sec-quotejsonstring):
  the string escaping the writer produces, through `JsonText`, as [section
  11.3](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#113-strings)
  of
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md)
  requires.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url, for
  `Bytes@1` and `Hash@1` states and the integer states; sections 3.2 and 4,
  the padding the decoder accepts; and section 3.5, the zero bits past the
  last whole byte, which it requires.
