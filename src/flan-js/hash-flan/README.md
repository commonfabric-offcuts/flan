@this/hash-flan
===============

The `flan` hash algorithm: `FlanHash`, which hashes any value Flan has, an
identity-bearing object (an `iota` or an `object`) and a value holding one
included, where `fid1` hashes only data. It is SHA-256 over the ASCII bytes
`flan:` followed by the value's `fid1` byte stream extended with an encoding
of identity, which `@this/hash-fid1`'s `Fid1Stream` produces; the result is a
`hash` tagged `flan`, and its digest differs from the `fid1` digest of every
value. Importing this package registers nothing; `Flan.init()` (in
`@this/flan`) registers `FlanHash` with `BaseFabricValue`, beside `Fid1` and
`HashSha256`, which is what makes `.hash(@flan)` work. A program using the
packages below the umbrella on their own registers it the same way, through
`BaseFabricValue.registerHashAlgorithm(Flan)`.

## References

* The manual's `docs/manual/data-model/hashing.md`: the `flan` algorithm,
  which this package implements.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
  the `fid1` byte stream that follows the prefix, and (its [section
  2](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#2-type-tag-bytes))
  the tag bytes it assigns, which the two identity tag bytes stay clear of.
* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final): SHA-256,
  the digest (through `@this/sha256`).
