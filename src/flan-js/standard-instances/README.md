@this/standard-instances
========================

The standard tags of the `labs` data model that FVJ1 and `fid1` treat in ways
of their own, each described in one place:

* `StandardInstanceTag`: each of the two standard instance tags,
  `KeyPair@1` and `Unavailable@1`, whose values are plain `instance`s here,
  as the manual's `data-model/standard-instance-tags.md` specifies. A
  description states the record payload its tag requires (the
  `StandardInstanceField`s it lists, with any rules on their values), and
  checks a payload against it, for FVJ1, which recognizes both
  (`StandardInstanceTag.forFvj1()`).
* `StandardQuantUnit`: each of the four standard quant units, `epochNsec`,
  `epochDay`, `durationNsec`, and `durationDay`, the units of the `labs`
  temporal values, which are `quant`s here, as the manual's
  `data-model/quant.md` specifies. A description states the unit, its FVJ1
  tag (`EpochNsec@1` and so on), and the tag byte of its hash stream, and
  is found by either (`StandardQuantUnit.forUnit()`,
  `StandardQuantUnit.forFvj1Tag()`).

The FVJ1 codec (`@this/codec-fvj1`) and the `fid1` hasher (`@this/hash-fid1`)
are its users, and the only ones: the data model does not depend on this
package, and to it these tags and units are tags and units like any other.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`, sections 1.4.7,
  1.4.8, and 1.4.11 through 1.4.14: the six types these tags and units stand
  for, the payload of each instance, and the vocabularies of
  `Unavailable@1`; `3-json-encoding.md`, section 3: the state of each, and
  the states a reader takes; and `2-hash-byte-format.md`, sections 2, 4.9,
  4.10, 4.20, and 4.21: the tag bytes and the stream of the four temporal
  values, and sections 4.17 and 4.18: `KeyPair@1` and `Unavailable@1` hashed
  as instances.
