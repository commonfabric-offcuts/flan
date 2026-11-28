@this/hash-sha256
=================

The `sha256` hash algorithm: `HashSha256`, the raw SHA-256 digest (through
`Sha256`) of a `blob` value's content, tagged `sha256`. It hashes `blob`
values only, and throws a runtime error for any other: a meaning for other
values would just be `fid1` under another name. Importing this package registers
nothing; `Fabrival.init()` (in `@this/fabrival`) registers `HashSha256` with
`BaseFabricValue`, beside `Fid1`, which is what makes `.hash(@sha256)`
work. A program using the packages below the umbrella on their own registers it
the same way, through `BaseFabricValue.registerHashAlgorithm(HashSha256)`.

## References

* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final): SHA-256,
  the digest (through `@this/sha256`).
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: the SHA-256 digest primitive, which `@this/sha256`
  follows; its test fixtures' digest of the empty payload is among this
  package's test cases.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url, the
  hash value's text form.
