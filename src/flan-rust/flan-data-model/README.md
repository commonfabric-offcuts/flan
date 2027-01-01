flan-data-model
===============

The Flan interchange data model in Rust: all 15 `FabricValue` types, data-model
equality (`:==:`), total order (`:<=>:`), intra-type comparisons (`==`, `<=>`),
and canonical ECMA-262 `float` formatting.

* `Value`: enum covering `null`, `undefined`, `boolean`, `int`, `float`, `char`,
  `string`, `symbol`, `blob`, `hash`, `quant`, `array`, `record`, `pickle`, and
  `message`.
* `FabricArray`: immutable array, as a tree of runs of elements and runs of
  holes, which arrays made out of one another share.
* `FabricBlob`: immutable bytes, as a tree of pieces.
* `FabricRecord`: `BTreeMap<FlanStringAtom, Value>` keeping keys in canonical
  code-point order.
* `FabricPickle`: pickle tag and payload value.
* `FabricMessage`: message name, positional arguments, and keyword arguments.
* `Problem` / `RuntimeError`: structured catalog problems
  (`#core.problem.<Name>@1`) and runtime errors holding a problem
  `FabricPickle` and an `ends_run` flag.
* `float_fmt`: canonical ECMA-262 `Number::toString` output via `ryu-js`, plus
  `.0` when required to distinguish a `float` from an `int`.

## References

* `docs/flan/values.md` and `docs/flan/comparing.md`, and the pages of the
  types' classes, in `src/flan-system/skeletons/core/base/`: the authoritative
  specification of the 15 types, equality, order, and intra-type comparisons.
* `docs/flan/errors.md`: the specification of the problems, whose catalog on the
  site is made from `src/flan-js/error/export/ProblemCatalog.js` and
  `ProblemDocs.js`. A unit test of `problem` reads the source of the former, and
  fails if the names or the payload schemas there differ from those here.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md).
* For the hashes, `docs/formats/hashing.md`, and `labs`'s
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
  the `fid1` byte stream. What that is made of comes from:
  * [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final), Secure Hash
    Standard (August 2015): SHA-256, which `sha256` implements.
  * The [DWARF standard, version 5](https://dwarfstd.org/doc/DWARF5.pdf),
    section 7.6, Variable Length Data: unsigned LEB128.
  * [WTF-8](https://wtf-8.codeberg.page/) (Simon Sapin): the bytes of strings.
  * [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
    bytes of a `float`.
* The test vectors for SHA-256: NIST's example with intermediate values
  ([`SHA256.pdf`](https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/SHA256.pdf)),
  for `"abc"` and the 448-bit message; and DI Management's [test vectors for
  SHA-1, SHA-2 and SHA-3](https://di-mgt.com.au/sha_testvectors.html), which
  list those two along with the empty message, the 896-bit message, and a
  million `a`s.
* [ECMA-262 `Number::toString`](https://tc39.es/ecma262/#sec-numeric-types-number-tostring):
  canonical finite `float` formatting thresholds and minimal round-trip digits.
* [`num-bigint`](https://crates.io/crates/num-bigint) (MIT OR Apache-2.0):
  arbitrary-precision `int` storage and arithmetic.
* [`ryu-js`](https://crates.io/crates/ryu-js) (Apache-2.0 OR BSL-1.0):
  ECMA-262 `Number::toString` formatting for finite `f64` values.
