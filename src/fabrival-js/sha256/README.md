@this/sha256
============

SHA-256, for the `fid1` hash algorithm. `Sha256` picks the best available
implementation when it loads: the host's `node:crypto` under Node, and
otherwise the pure-JS `@noble/hashes`, the project's one external runtime
dependency.
