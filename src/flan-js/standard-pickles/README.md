@this/standard-pickles
========================

The standard tags of the data model of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project that FVJ1 and `fid1`
treat in ways of their own, each described in one place:

* `StandardPickleTag`: each of the two standard pickle tags,
  `KeyPair@1` and `Unavailable@1`, whose values are plain `pickle`s here,
  as the manual's `docs/flan/standard-pickle-tags.md` specifies. A description
  states the record payload its tag requires (the `StandardPickleField`s it
  lists, with any rules on their values), and checks a payload against it, for
  FVJ1, which recognizes both (`StandardPickleTag.forFvj1()`).
* `StandardQuantUnit`: each of the four standard quant units, `epochNsec`,
  `epochDay`, `durationNsec`, and `durationDay`, the units of the `labs`
  temporal values, which are `quant`s here, as the reference's page of `Quant`
  specifies (`src/flan-system/skeletons/core/base/Quant.flan`). A description
  states the unit, its FVJ1 tag (`EpochNsec@1` and so on), and the tag byte of
  its hash stream, and is found by either (`StandardQuantUnit.forUnit()`,
  `StandardQuantUnit.forFvj1Tag()`).

The FVJ1 codec (`@this/codec-fvj1`) and the `fid1` hasher (`@this/hash-fid1`)
are its only users. The data model does not depend on this package, and treats
these tags and units as it does any others.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [1.4.7](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#147-fabricepochnsec),
  [1.4.8](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#148-fabricepochday),
  and
  [1.4.11](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1411-fabrickeypair)
  through
  [1.4.14](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1414-fabricdurationday):
  the six types these tags and units stand for, the payload of each pickle, and
  the vocabularies of `Unavailable@1`;
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md),
  [section
  3](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings):
  the state of each, and the states a reader takes; and
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  sections
  [2](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#2-type-tag-bytes),
  [4.9](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#49-fabricepochnsec),
  [4.10](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#410-fabricepochday),
  [4.20](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#420-fabricdurationnsec),
  and
  [4.21](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#421-fabricdurationday):
  the tag bytes and the stream of the four temporal values, and sections
  [4.17](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#417-fabrickeypair)
  and
  [4.18](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#418-fabricunavailable):
  `KeyPair@1` and `Unavailable@1` hashed as pickles.
