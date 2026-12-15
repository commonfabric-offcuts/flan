@this/flan
==========

The public API of the `flan` library: re-exports every other package, and adds
`Flan`, whose `init()` a program calls once before hashing anything. `init()`
registers the hash algorithms with the data model, `Fid1`, `FlanHash`, and
`HashSha256` by default, or the list a program gives it when it brings an
algorithm of its own. It returns a promise, which the program awaits before
hashing: it is already fulfilled under Node, and elsewhere fulfills once
`Sha256` has loaded its pure-JS implementation (see `@this/sha256`). This is the
package a library distribution ships.

## References

* The manual's `docs/manual/library.md`: the library's public API.
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0),
  the pseudo-random number generator `test/incrementalWrites.test.js`
  transcribes, as the tester's `bench/documents.js` does (see the tester's
  `README.md`).
