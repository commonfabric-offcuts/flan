@this/util
==========

General utilities with no knowledge of `FabricValue`s: base64url and hex coding
of bytes, minimal two's-complement coding of `bigint`s, tag syntax (over
`@this/text-syntax`'s identifier syntax), string escaping (over its escapes, a
slice at a time), code point string comparison, the trimming of whitespace,
strict UTF-8 (`Utf8`, and `Utf8Decoder` for input in chunks), line and column
counting over text (`LineTally`), the limits this implementation sets on the
formats it reads (`FormatLimits`), and the correctly rounded power of two
`number`s (`FloatPow`). Where the host has `TextDecoder`, `Utf8Decoder` decodes
with it, in its `fatal` mode, and runs its own scan only to find where a problem
is; without it, the scan does everything. `Utf8.encode()` encodes text as UTF-8
generalized to WTF-8: where the host has `TextEncoder`, it encodes text with no
unpaired surrogate through it (private `HostUtf8Encoder`, which checks with
`String.prototype.isWellFormed()` where the host has that), and otherwise
through a loop over code units in plain ECMAScript (`PortableUtf8Encoder`), with
exactly the same results; that loop is also `Utf8.encodeInto()`, which encodes
short text into a byte array the caller has, as the `fid1` hash does its short
strings. `Utf8.lengthOf()` counts the bytes of text with Node's
`Buffer.byteLength()` under Node, and elsewhere with a loop. Likewise, where the
host has the `Uint8Array` base64 and hex methods (`Uint8Array.fromBase64()` and
the rest), `Base64Url`, `Hex`, and `TwosComplement` convert all but small values
through them (private `HostByteCodec`), and otherwise through table-driven loops
in plain ECMAScript (`PortableByteCodec`), with exactly the same results.

`FloatPow` is a port of CORE-MATH's correctly rounded `pow`, in three phases:
in pairs of `number`s (private `PowFastPath`), and, where those cannot decide
the rounding, in numbers with significands of 128 and 256 bits (private `Dint`
and `Qint`). ECMAScript has no fused multiply-add, so the port's are those of
private `FloatFma`, which gives exactly what the operation gives; private
`FloatBits` reads and writes the bits of a `number`.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629.html): UTF-8; section 3's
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
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url;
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
* V8's `String::kMaxLength`, in
  [`include/v8-primitive.h`](https://github.com/v8/v8/blob/14.6.202.34/include/v8-primitive.h)
  (V8 14.6.202.34, the engine of Node 26): `(1 << 29) - 24` code units on a
  64-bit host, the bound that `StringUtil.MAX_LENGTH` is.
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
  pseudo-random number generator the `Hex`, `Base64Url`, `TwosComplement`,
  `TagSyntax`, `FloatPow`, `FloatFma`, `Dint`, and `Qint` tests transcribe, as
  the tester's `bench/documents.js` does (see the tester's `README.md`).
* [CORE-MATH](https://core-math.gitlabpages.inria.fr/)'s correctly rounded
  `pow` for binary64, `cr_pow()`, by Tom Hubrecht and Paul Zimmermann:
  `src/binary64/pow/pow.c`, `pow.h`, `dint.h`, and `qint.h` of
  [CORE-MATH's source](https://gitlab.inria.fr/core-math/core-math) at commit
  `2ce8a3cef5a8403648c8651010e3e2d6927fc8e9` (2026-12-20), MIT license (see
  [CORE-MATH's license](#core-maths-license)), of which `FloatPow`,
  `PowFastPath`, `Dint`, and `Qint` are a port, keeping its structure, its
  tables, and its error bounds, and `FloatFma`'s two-sum is its `two_sum()`;
  and its `pow.wc`, the worst cases for `pow` there, a sample of which the
  `FloatPow` tests take.
* Tom Hubrecht, Claude-Pierre Jeannerod, and Paul Zimmermann, "Towards a
  correctly-rounded and fast power function in binary64 arithmetic", ARITH
  2023; and its [extended
  version](https://inria.hal.science/hal-04159652v2/file/pow.pdf) with the full
  proofs, by those three with Laurence Rideau and Laurent Théry (HAL preprint
  hal-04159652v2, 2024): the algorithm which CORE-MATH's `pow` implements, and
  the proof that it rounds correctly.
* Christoph Lauter and Vincent Lefèvre, "An efficient rounding boundary test
  for `pow(x, y)` in double precision", IEEE Transactions on Computers 58(2),
  2009 ([DOI](https://doi.org/10.1109/TC.2008.202)): the detection of the powers
  which are exact or halfway between two `number`s, which `FloatPow` ports from
  CORE-MATH's `exact_pow()`.
* Jonathan Richard Shewchuk, "Adaptive Precision Floating-Point Arithmetic and
  Fast Robust Geometric Predicates", Discrete & Computational Geometry 18(3),
  1997 ([PDF](https://people.eecs.berkeley.edu/~jrs/papers/robustr.pdf)): Theorem
  17, `Split`, which Shewchuk says Dekker first proved, and Theorem 18,
  `Two-Product`, a method which Dekker attributes to G. W. Veltkamp; the exact
  product of two `number`s in `FloatFma`.
* Sylvie Boldo and Guillaume Melquiond, "Emulation of a FMA and
  correctly-rounded sums: proved algorithms using rounding to odd", IEEE
  Transactions on Computers 57(4), 2008
  ([HAL](https://inria.hal.science/inria-00080427)), Algorithm 1 and Theorem
  4: the emulation of the fused multiply-add in `FloatFma`, whose rounding to
  odd `FloatFma` replaces with a test for the one case in which it matters.
* [ECMA-262](https://tc39.es/ecma262/#sec-numeric-types-number-exponentiate)
  section 6.1.6.1.3, `Number::exponentiate`: the special cases of
  `FloatPow.pow()`.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/): its recommended
  operation `pow`, correctly rounded, which `FloatPow` is but for ECMA-262's
  special cases.

### Possibly recalled

* POSSIBLY-RECALLED: `FloatBits`' count of a 32-bit integer's trailing zero
  bits, `31 - Math.clz32(u & -u)`, which resembles a common idiom of
  isolating the lowest set bit; written without a source consulted.
* POSSIBLY-RECALLED: `FloatBits.leadingZeros64()` and `trailingZeros64()`,
  which count a 64-bit integer's zero bits from those of the one of its two
  32-bit halves which is not zero, by `Math.clz32()`, and resemble a common
  idiom for counting the bits of a 64-bit value in JavaScript; written
  without a source consulted.
* POSSIBLY-RECALLED: `FloatFma.#exactFma()` and `#roundToNumber()`, which
  compute `a * b + c` exactly from the integer significands and exponents of
  the three `number`s, as `bigint`s, and round the sum to the nearest
  `number`, ties to even, by its bit length and the bits shifted out, with
  overflow to an infinity and gradual underflow; they resemble the `bigint`
  polyfills of a fused multiply-add (`Math.fma`), as do the references of the
  tests, the `FloatFma` tests' `referenceFma()`, which computes the same way,
  and the `FloatPow` tests' `nearest()`, which rounds a rational the same
  way; written without a source consulted.
* POSSIBLY-RECALLED: `PowFastPath`'s rounding to the nearest integer, ties to
  even, by `Math.round()` corrected at a tie which it rounds to an odd
  integer, which resembles common polyfills of `roundeven()`; written without
  a source consulted.

### CORE-MATH's license

The CORE-MATH files of which `FloatPow`, `PowFastPath`, `Dint`, and `Qint`
are a port carry these notices: `pow.c` and `pow.h`, "Copyright (c)
2022-2025 CERN and Inria"; `dint.h` and `qint.h`, "Copyright (c) 2022, 2023
CERN and Inria"; each, "Authors: Tom Hubrecht and Paul Zimmermann", and this
license:

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
