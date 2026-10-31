@this/hash-fid1
===============

The `fid1` hash algorithm: `Fid1`, which produces the tagged byte stream the
manual's hashing page specifies for a value and digests it with `Sha256`.
Importing this package registers nothing; `Fabrival.init()` (in
`@this/fabrival`) registers `Fid1` with `BaseFabricValue`, which is what makes
`.hash` and `.hashUsing("fid1")` work. A program using the packages below the
umbrella on their own registers it the same way, through
`BaseFabricValue.registerHashAlgorithm(Fid1)`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/2-hash-byte-format.md`: the `fid1` byte
  stream this package produces, section by section, with the tag values of
  section 6.3 of `1-fabric-values.md`; the `labs` hash conformance fixture is
  imported into the suite and checked byte for byte.
* FIPS 180-4: SHA-256, the digest over the stream (through `@this/sha256`).
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, the
  hash value's text form.
* [WTF-8](https://simonsapin.github.io/wtf-8/) (Simon Sapin): the encoding of
  strings with unpaired surrogates in the stream.
* The DWARF standard, section 7.6: unsigned LEB128, the stream's length
  prefixes.
* IEEE 754 binary64: the float payload, big-endian, with the canonical quiet NaN
  the format specifies.
