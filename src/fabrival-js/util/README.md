@this/util
==========

General utilities with no knowledge of `FabricValue`s: base64url
coding, identifier and tag syntax, code point string comparison, and strict
UTF-8 (`Utf8`, and `Utf8Decoder` for input in chunks). Where the host has
`TextDecoder`, `Utf8Decoder` decodes with it, in its `fatal` mode, and runs its
own scan only to locate a problem; without it, the scan does everything.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629): UTF-8; section 3's
  encoding procedure is the shape of `Utf8.encode()`.
* The Unicode Standard, section 3.9 (Table 3-7, Well-Formed UTF-8 Byte
  Sequences): the byte ranges the strict decoder accepts.
* The [WHATWG Encoding Standard](https://encoding.spec.whatwg.org/#utf-8-decoder),
  UTF-8 decoder: `Utf8Decoder` classifies a sequence by its lead byte the way
  that algorithm narrows the lower and upper boundary of the next byte; and
  the standard's `TextDecoder`, which `Utf8Decoder` uses (in its `fatal`
  mode) where the host has it.
* [WTF-8](https://simonsapin.github.io/wtf-8/) (Simon Sapin): the encoder's
  treatment of unpaired surrogates.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url.
* [`lactoserv`](https://github.com/danfuzz/lactoserv)
  `src/net-util/export/Base64Url.js`: the base64url codec's design.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/3-json-encoding.md` (`BigInt@1`): the
  minimal two's complement encoding; and section 2.5 of `1-fabric-values.md`,
  the type-tag syntax on which `TagSyntax` is based (it admits any case in
  each component, and needs no version on a tag with no prefix).
