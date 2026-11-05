@this/sha256
============

SHA-256, for the `fid1` and `sha256` hash algorithms. `Sha256` picks the best
available implementation when it loads: the host's `node:crypto` under Node,
and otherwise the pure-JS `@noble/hashes`, the project's one external runtime
dependency.

## References

* FIPS 180-4: SHA-256.
* [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) (Paul Miller, MIT
  license): the pure-JS implementation used where `node:crypto` is absent.
* Node's [`crypto`](https://nodejs.org/api/crypto.html) module: the
  implementation used under Node.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: the technique of selecting an implementation at load
  time, and the shape of the incremental hasher base class.
