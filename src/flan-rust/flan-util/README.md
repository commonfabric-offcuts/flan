flan-util
=========

Shared foundational utilities for the Rust Flan implementation, with no OS I/O
so that the crate compiles cleanly for both native hosts and `wasm32-wasip2`:

* `flan_string`: `FlanString` and `FlanStringAtom`, which hold the text of Flan
  strings (the first) and names (the second) as Unicode code points (surrogates
  included); `FlanStringBuf` and `FlanStringAtomBuf`, which build the one out of
  other texts, and either out of parts of any kind; and _generalized UTF-8_,
  which they are read from and written as. A `FlanString` is a tree of pieces,
  each an array of bytes if it is all ASCII and otherwise of `u32`s.
* `identifier`: predicates and limits for identifiers, minimal whole numbers,
  tags, type tags, unquoted tags, and unquoted record keys.
* `location`: source spans (`Span`), 1-based line and column positions
  (`LineCol`, `LineTally`), what finds them in a text (`LineLocator`), and the
  text of where a span is (`format_span_location`).
* `byte_codec`: strict hex and unpadded base64url encoding and decoding.
* `message_text`: error-message quoting rules (`visible_of`, `content_of`,
  `name_text_of_atom`, and `is_non_graphic`) for strings, syntax tokens, and
  Flan member names.
* `sharing`: when a slice of one piece of a string or a `blob` shares the
  storage of what it is a slice of (`shares_storage`).
* `string_escapes`: backslash escape cooking (`cook_str_escapes`,
  `cook_string_escapes`) for string literals and template pieces.
* `tree`: `Tree`, an immutable sequence as a balanced tree of pieces. Two put
  together, or a slice of one, share nearly all of what they are made of.
* `float_pow`: correctly rounded binary64 power (`float_pow(x, y)`), ported
  from CORE-MATH's `cr_pow()` in three phases (double-double fast path,
  128-bit `Dint`, and 256-bit `Qint`) using Rust's native fused multiply-add
  (`f64::mul_add`), with ECMA-262 `Number::exponentiate` special cases.

## Dependencies

* `icu_properties` (2.4.0, `Unicode-3.0`, Unicode 18.0.0): used by
  `message_text` to classify non-graphic Unicode code points (`Cc`, `Cf`, `Cn`,
  `Co`, `Cs`, `Zl`, `Zp`, `Zs`). `tests/unicode_data.rs` of `flan-text-width`
  checks those categories, on every code point, against Unicode's own files,
  which the JS is built from.

## References

* `src/flan-js/text-syntax/export/MessageText.js` (`MessageText`),
  `src/flan-js/text-syntax/export/IdentifierUtil.js` (`IdentifierUtil`), and
  `src/flan-js/text-syntax/export/StringEscapes.js` (`StringEscapes`): the
  error-message quoting, member-name formatting, and backslash-escape cooking
  rules ported in `message_text` and `string_escapes`.
* Simon Sapin, [The WTF-8 encoding](https://wtf-8.codeberg.page/): generalized
  UTF-8, which `flan_string` encodes and decodes.
* Compare the Rust standard library's internal WTF-8 modules,
  [`alloc::wtf8`](https://github.com/rust-lang/rust/blob/1.101.0/library/alloc/src/wtf8/mod.rs)
  and
  [`core::wtf8`](https://github.com/rust-lang/rust/blob/1.101.0/library/core/src/wtf8.rs)
  (MIT OR Apache-2.0), with which `flan_string` shares the names of some methods,
  such as `code_points()` and `to_string_lossy()`. Their strings hold bytes, and
  make one character of a pair of surrogates which come together. A `FlanString`
  holds code points, and leaves the two as they are.
* [PEP 393](https://peps.python.org/pep-0393/), "Flexible String
  Representation": the idea, in Python's strings, of a width for each string by
  the widest character in it, which each piece of a `FlanString` takes up with
  two widths.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html), section 5: the base64url
  alphabet and canonical encoding rules followed by `byte_codec`.
* Nick Galbreath's [`stringencoders`](https://github.com/client9/stringencoders)
  library (MIT license),
  [`src/modp_b64.c`](https://raw.githubusercontent.com/client9/stringencoders/master/src/modp_b64.c)
  and
  [`src/modp_b16.c`](https://raw.githubusercontent.com/client9/stringencoders/master/src/modp_b16.c):
  the technique in `byte_codec`'s decoders of looking up a group of digits,
  combining table values with OR, and testing bit 7 once per group. The
  technique only; the code is not a port.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [2.5.1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax),
  [2.5.2](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#252-conventional-reservations),
  and
  [2.5.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude):
  the tag and type tag syntaxes and limits.
* [CORE-MATH](https://core-math.gitlabpages.inria.fr/)'s correctly rounded
  `pow` for binary64, `cr_pow()`, by Tom Hubrecht and Paul Zimmermann:
  `src/binary64/pow/pow.c`, `pow.h`, `dint.h`, and `qint.h` of
  [CORE-MATH's source](https://gitlab.inria.fr/core-math/core-math) at commit
  `2ce8a3cef5a8403648c8651010e3e2d6927fc8e9` (2026-12-20), MIT license (see
  [CORE-MATH's license](#core-maths-license)), of which `float_pow` is a port,
  keeping its structure, its tables, and its error bounds; and its `pow.wc`, a
  sample of which `float_pow`'s unit tests check.
* Tom Hubrecht, Claude-Pierre Jeannerod, and Paul Zimmermann, "Towards a
  correctly-rounded and fast power function in binary64 arithmetic", ARITH
  2023; and its [extended
  version](https://inria.hal.science/hal-04159652v2/file/pow.pdf) with the full
  proofs, by those three with Laurence Rideau and Laurent Théry (HAL preprint
  hal-04159652v2, 2024): the algorithm which CORE-MATH's `pow` implements, and
  the proof that it rounds correctly.
* Christoph Lauter and Vincent Lefèvre, "An efficient rounding boundary test
  for `pow(x, y)` in double precision", IEEE Transactions on Computers 58(2),
  2009 ([DOI](https://doi.org/10.1109/TC.2008.202)): the detection of exact and
  halfway powers ported from CORE-MATH's `exact_pow()`.
* [ECMA-262](https://tc39.es/ecma262/#sec-numeric-types-number-exponentiate)
  section 6.1.6.1.3, `Number::exponentiate`: the special cases of `float_pow`.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/): its recommended
  operation `pow`, correctly rounded, which `float_pow` implements aside from
  ECMA-262's special cases.

### CORE-MATH's license

The CORE-MATH files of which `float_pow` is a port carry these notices:
`pow.c` and `pow.h`, "Copyright (c) 2022-2025 CERN and Inria"; `dint.h` and
`qint.h`, "Copyright (c) 2022, 2023 CERN and Inria"; each, "Authors: Tom
Hubrecht and Paul Zimmermann", and this license:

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
