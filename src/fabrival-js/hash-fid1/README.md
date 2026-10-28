@this/hash-fid1
===============

The `fid1` hash algorithm: `Fid1`, which produces the tagged byte stream the
manual's hashing page specifies for a value and digests it with `Sha256`.
Importing this package registers nothing; `Fabrival.init()` (in
`@this/fabrival`) registers `Fid1` with `BaseFabricValue`, which is what makes
`.hash` and `.hashUsing("fid1")` work. A program using the packages below the
umbrella on their own registers it the same way, through
`BaseFabricValue.registerHashAlgorithm(Fid1)`.
