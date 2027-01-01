@this/hash-fid1
===============

The `fid1` hash algorithm: `Fid1`, which feeds a value's tagged byte stream,
as the manual's hashing page specifies it, to SHA-256 (`Sha256`) as it walks
the value. Importing this package registers nothing; `Flan.init()` (in
`@this/flan`) registers `Fid1` with `BaseFabricValue`, which is what makes
`.hash(@fid1)` work. A program using the packages below the umbrella on their
own registers it the same way, through
`BaseFabricValue.registerHashAlgorithm(Fid1)`.

`Fid1Stream` is the same walk, for another algorithm to be built on: it feeds a
prefix before the value's stream, and can feed an identity-bearing object (an
`iota` as the tag byte `80` and its sequence number as an integer payload, an
`object` as `81` and then its `iota`) and a string with a split surrogate pair
(as the three bytes of each half), where `Fid1` throws a runtime error for
either. `@this/hash-flan`'s `FlanHash` is made of it.

The walk writes the stream into a private `ByteSink`, a buffer of 4096 bytes
which goes to the hasher each time it fills, so no array of the whole stream is
built: the sink writes tags, lengths, floats, and strings of up to 64 bytes into
the buffer in place, and copies an array of bytes (an integer's, or a `blob`
value's own buffer, which `FabricBlob._unsafe_borrowBuffer()` lends uncopied)
into the buffer if it fits in the space left, and otherwise sends it to the
hasher as it is. The sink digests a stream which fits in the buffer in one call,
which for a small value costs less than making a hasher. The walk feeds a string
longer than 64 bytes as the SHA-256 of its bytes, encoded a chunk at a time when
it is long. A `quant` under one of the four standard quant units with an `int`
value is fed in the stream form of its unit's value, from its description in
`@this/standard-pickles`; any other `quant` is fed as the format's
unit-and-number value. A `message` is fed under the tag byte `13`, which the
format reserves for a message ([section
4.23](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#423-messages-reserved)):
its name as a string, then its arguments as an array and a record, which the
walk feeds in turn. `Fid1.streamOf()` builds the whole stream, for checking it
against the format's examples and fixtures.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
  the `fid1` byte stream this package produces, section by section, with the tag
  values of its [section
  2](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#2-type-tag-bytes);
  the `labs` hash conformance fixture is imported into the suite and checked
  byte for byte.
* `labs` `base/data-model/src/value-hash/ValueHasher.ts`: feeding the stream
  to one SHA-256 context as the value is walked; and `float64BytesOf.ts`
  there: a float's bytes formed in one reused buffer.
* `labs` `base/content-hash/src/BaseSmallChunkUpdatingHasher.ts`: the shape
  of `ByteSink`'s buffering (its size, the pool of buffers, and the rule that
  a piece is copied into the buffer if it fits in the space left and
  otherwise goes to the hasher itself, after what is buffered).
* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final): SHA-256,
  the digest over the stream (through `@this/sha256`).
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url, the
  hash value's text form.
* [WTF-8](https://wtf-8.codeberg.page/) (Simon Sapin): the encoding of
  strings with unpaired surrogates in the stream.
* The [DWARF standard, version 5](https://dwarfstd.org/doc/DWARF5.pdf),
  section 7.6, Variable Length Data: unsigned LEB128, the stream's length
  prefixes; and its Appendix C, figure C.1, "Algorithm to encode an unsigned
  integer", the procedure `ByteSink.appendLeb128()` follows.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
  float payload, big-endian, with the canonical quiet NaN the format
  specifies.
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0), the
  pseudo-random number generator the `Fid1` test transcribes, as the tester's
  `bench/documents.js` does (see the tester's `README.md`).
