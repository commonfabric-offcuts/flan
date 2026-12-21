@this/util
==========

General utilities with no knowledge of `FabricValue`s: base64url and hex
coding of bytes, minimal two's-complement coding of `bigint`s, tag syntax
(over `@this/text-syntax`'s identifier syntax), string escaping (over its
escapes, a slice at a time), code point string comparison, strict UTF-8
(`Utf8`, and `Utf8Decoder` for input in chunks), line and column counting over
text (`LineTally`), and the limits this
implementation sets on the formats it reads (`FormatLimits`). Where the host
has `TextDecoder`, `Utf8Decoder` decodes with it, in its `fatal` mode, and
runs its own scan only to find where a problem is; without it, the scan does
everything. `Utf8.encode()` encodes text as UTF-8 generalized to WTF-8: where
the host has `TextEncoder`, it encodes text with no unpaired surrogate through
it (private `HostUtf8Encoder`, which checks with
`String.prototype.isWellFormed()` where the host has that), and otherwise
through a loop over code units in plain ECMAScript (`PortableUtf8Encoder`),
with exactly the same results; that loop is also `Utf8.encodeInto()`, which
encodes short text into a byte array the caller has, as the `fid1` hash does
its short strings. Likewise, where the host has the `Uint8Array` base64 and
hex methods (`Uint8Array.fromBase64()` and the rest), `Base64Url`, `Hex`, and
`TwosComplement` convert all but small values through them (private
`HostByteCodec`), and otherwise through table-driven loops in plain ECMAScript
(`PortableByteCodec`), with exactly the same results.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629): UTF-8; section 3's
  encoding procedure is the shape of `PortableUtf8Encoder`'s loop.
* The Unicode Standard (version 18.0,
  [chapter 3](https://www.unicode.org/versions/Unicode18.0.0/core-spec/chapter-3/)),
  section 3.9 (Table 3-7, Well-Formed UTF-8 Byte Sequences): the byte ranges
  the strict decoder accepts.
* The [WHATWG Encoding Standard](https://encoding.spec.whatwg.org/#utf-8-decoder),
  UTF-8 decoder: `Utf8Decoder` classifies a sequence by its lead byte the way
  that algorithm narrows the lower and upper boundary of the next byte; and
  the standard's `TextDecoder`, which `Utf8Decoder` uses (in its `fatal`
  mode) where the host has it, and its `TextEncoder`, which
  `HostUtf8Encoder` uses where the host has it.
* [WTF-8](https://wtf-8.codeberg.page/) (Simon Sapin): the encoder's
  treatment of unpaired surrogates.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url;
  and section 8: base16, the hex digits of `Hex`, read in either case.
* [`lactoserv`](https://github.com/danfuzz/lactoserv)
  `src/net-util/export/Base64Url.js`: the shape of the `Base64Url` class.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/bytes/src/base64url.ts`: `PortableByteCodec`'s alphabet table and its
  loop of three bytes to four base64url digits, and `HostByteCodec`'s checks on
  the host's base64 decoder (finding what it skips, and nonzero bits past the
  last whole byte); `base/bytes/src/bigint-uint8-direct.ts`,
  `bigint-uint8-hex-string.ts`, and `bigint-shared-impl.ts`: `TwosComplement`'s
  methods by size (`number`s and a 64-bit `DataView` field, 64-bit pieces, hex
  digits), its conversion of up to 8 bytes (copied), and its complementing four
  bytes at a time.
* `labs` `base/text/src/wtf8.ts`, `encodeWtf8()`: `HostUtf8Encoder`'s check
  for an unpaired surrogate before it encodes text through `TextEncoder`.
* ECMAScript 2024's `String.prototype.isWellFormed()`, which
  `HostUtf8Encoder` uses where the host has it.
* Nick Galbreath's [`stringencoders`](https://github.com/client9/stringencoders)
  library (MIT license),
  [`src/modp_b64.c`](https://raw.githubusercontent.com/client9/stringencoders/master/src/modp_b64.c)
  and
  [`src/modp_b16.c`](https://raw.githubusercontent.com/client9/stringencoders/master/src/modp_b16.c):
  the technique of `PortableByteCodec`'s decoders, which look up a whole
  group of digits per step, combine the values with OR, and test the
  combination once for an invalid digit. The technique only; the code is
  not a port.
* The `Uint8Array` base64 and hex methods (TC39's `arraybuffer-base64`
  proposal, part of ECMAScript 2026), which `HostByteCodec` uses where the
  host has them.
* The data model's specification, from `labs`:
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md),
  [section
  3](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings)
  (`BigInt@1`), the minimal two's complement encoding; and [section
  2.5](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#25-type-tags)
  of
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  the type-tag syntax on which `TagSyntax` is based (it admits any case in each
  component, and needs no version on a tag with no prefix), with the size limits
  of its [section
  2.5.1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax).
* V8's `String::kMaxLength`, in `include/v8-primitive.h` (V8 14.6, the engine
  of Node 26): `(1 << 29) - 24` code units on a 64-bit host, the bound that
  `StringUtil.MAX_LENGTH` is.
* The bounds of the other major engines, which `StringUtil.MAX_LENGTH`'s
  documentation compares V8's with: SpiderMonkey's `JSString::MAX_LENGTH`,
  which is `JS::MaxStringLength`, `(1 << 30) - 2`, in
  [`js/public/String.h`](https://github.com/mozilla-firefox/firefox/blob/bc4bb91783d9eb18fb92fc10d5f9897609169f46/js/public/String.h)
  (Firefox 161.0.1); and JavaScriptCore's `JSString::MaxLength`,
  `std::numeric_limits<int32_t>::max()` (2^31 - 1), equal to WTF's
  `String::MaxLength`, in
  [`Source/JavaScriptCore/runtime/JSString.h`](https://github.com/WebKit/WebKit/blob/b0a65b7bfa68c498331f4cfd19f32855b2fc83a9/Source/JavaScriptCore/runtime/JSString.h)
  (WebKit `main` at commit `b0a65b7`, 2026-11-28).
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0), the
  pseudo-random number generator the `Hex`, `Base64Url`, `TwosComplement`, and
  `TagSyntax` tests transcribe, as the tester's `bench/documents.js` does (see
  the tester's `README.md`).
