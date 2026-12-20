flan-data-model
===============

The Flan interchange data model in Rust: all 14 `FabricValue` types, data-model
equality (`:==:`), total order (`:<=>:`), intra-type comparisons (`==`, `<=>`),
and canonical ECMA-262 `float` formatting.

* `Value`: enum covering `null`, `undefined`, `boolean`, `int`, `float`,
  `string`, `symbol`, `blob`, `hash`, `quant`, `array`, `record`, `pickle`, and
  `message`.
* `FabricArray`: opaque array type holding elements and holes (`Option<Value>`).
* `FabricRecord`: `BTreeMap<Wtf8String, Value>` keeping keys in code-point
  order without `HashMap` (WASM-safe).
* `FabricMessage`: message name, positional arguments, and keyword arguments.
* `float_fmt`: canonical ECMA-262 `Number::toString` output plus `.0` when
  required to distinguish a `float` from an `int`.

## References

* `docs/manual/data-model/`: the authoritative specification of the 14 types,
  equality, order, and intra-type comparisons.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md).
* [ECMA-262 `Number::toString`](https://tc39.es/ecma262/#sec-numeric-types-number-tostring):
  canonical finite `float` formatting thresholds and minimal round-trip digits.
* [`num-bigint`](https://crates.io/crates/num-bigint) (MIT OR Apache-2.0):
  arbitrary-precision `int` storage and arithmetic.
