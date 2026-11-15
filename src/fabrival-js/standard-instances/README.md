@this/standard-instances
========================

The standard instance tags: `StandardInstanceTag`, the one description of
each of the six type tags of the `labs` data model (`EpochNsec@1`,
`EpochDay@1`, `DurationNsec@1`, `DurationDay@1`, `KeyPair@1`,
`Unavailable@1`) whose values are plain `instance`s here but which FVJ1, and
for four of them `fid1`, treat in a way of their own, as the manual's
`data-model/standard-instance-tags.md` specifies. A description states the
payload its tag requires (an `int`, or a record of the
`StandardInstanceField`s it lists, with any rules on their values), checks a
payload against it, and states where the tag is recognized: FVJ1 recognizes
all six (`StandardInstanceTag.forFvj1()`), and `fid1` the four that have a tag
byte of their own in the hash stream (`StandardInstanceTag.forFid1()`). The
FVJ1 codec (`@this/codec-fvj1`) and the `fid1` hasher (`@this/hash-fid1`) are
its users, and the only ones: the data model does not depend on this package,
and to it these tags are tags like any other.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`, sections 1.4.7,
  1.4.8, and 1.4.11 through 1.4.14: the six types these tags name, the
  payload of each, and the vocabularies of `Unavailable@1`;
  `3-json-encoding.md`, section 3: the state of each, and the states a reader
  takes; and `2-hash-byte-format.md`, sections 2, 4.9, 4.10, 4.20, and 4.21:
  the tag bytes and the stream of the four counts, and sections 4.17 and
  4.18: `KeyPair@1` and `Unavailable@1` hashed as instances.
