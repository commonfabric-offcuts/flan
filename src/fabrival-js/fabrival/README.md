@this/fabrival
==============

The public API of the `fabrival` library: re-exports every other package, and
adds `Fabrival`, whose `init()` a program calls once before hashing anything.
`init()` registers the hash algorithms with the data model, `Fid1` by default,
or the list a program gives it when it brings an algorithm of its own. This is
the package a library distribution ships.

## References

* The manual's `docs/manual/fabrival.md`: the library's public API.
