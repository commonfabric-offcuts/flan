@this/util
==========

General utilities with no knowledge of `FabricValue`s: base64url
coding, identifier syntax, and code point string comparison.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629) and the Unicode Standard,
  section 3.9 (Table 3-7, Well-Formed UTF-8 Byte Sequences): the strict UTF-8
  decoder.
* [WTF-8](https://simonsapin.github.io/wtf-8/) (Simon Sapin): the encoder's
  treatment of unpaired surrogates.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url.
* [`lactoserv`](https://github.com/danfuzz/lactoserv)
  `src/net-util/export/Base64Url.js`: the base64url codec's design.
* [`labs`](https://github.com/commonfabric/labs)
  `docs/specs/space-model-formal-spec/3-json-encoding.md` (`BigInt@1`): the
  minimal two's complement encoding.

### Possibly recalled

* POSSIBLY-RECALLED: `export/Utf8Decoder.js`, `#sequenceLength()`. Resembles the
  UTF-8 decoder algorithm of the WHATWG Encoding Standard
  (<https://encoding.spec.whatwg.org/#utf-8-decoder>) as the `text-encoding` and
  `fast-text-encoding` polyfills implement it: the same lead-byte branches that
  narrow a lower and an upper boundary for the next byte. It differs in
  classifying a whole sequence's length and validity at once rather than
  decoding byte by byte with per-byte state, and it is not the Höhrmann DFA (no
  state table).
* POSSIBLY-RECALLED: `export/Utf8.js`, `encode()`. The four-branch UTF-8 encoder
  (`0x7f`, `0x7ff`, `0xffff`, else) with the `0xc0`/`0xe0`/`0xf0` lead bytes is
  the textbook shape found in countless implementations and tutorials (RFC 3629
  section 3 states it); the surrogate handling (WTF-8) and the code-point loop
  are this project's. No specific source is known.
