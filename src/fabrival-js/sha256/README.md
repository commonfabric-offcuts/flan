@this/sha256
============

SHA-256, for the `fid1` and `sha256` hash algorithms. `Sha256` picks the best
available implementation, and loads only that one: the host's `node:crypto`
under Node, and otherwise the pure-JS `@noble/hashes`, the project's one
external runtime dependency.

Under Node the choice is made as `Sha256` loads, and it is ready at once:
`NodeHasher` gets `node:crypto` through `process.getBuiltinModule()`, which is
synchronous and is not an `import`. Elsewhere `Sha256.init()` imports the
Noble implementation, and hashing throws until the promise it returns has
settled. `Fabrival.init()` calls `Sha256.init()` and returns its promise, so a
program that awaits `Fabrival.init()` need do nothing more. No module here has
a top-level `await` (see "Runtime neutrality" in the
[JavaScript guidelines](../../../docs/development/coding-guidelines/javascript.md#runtime-neutrality)),
and `Sha256.digest()` stays synchronous.

`Sha256.digest()` digests bytes in one call through the implementation's
one-shot digest, which skips making a hasher: `crypto.hash()` under Node
(where the host has it, and otherwise a `node:crypto` hash context), and
Noble's `sha256()`. For a short input, `crypto.hash()` takes about four fifths
of the time a context does. `Sha256.create()` makes an incremental hasher.

## References

* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final), Secure
  Hash Standard (August 2015): SHA-256.
* The test vectors: NIST's SHA-256 example with intermediate values
  ([`SHA256.pdf`](https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/SHA256.pdf),
  from its [example
  values](https://csrc.nist.gov/projects/cryptographic-standards-and-guidelines/example-values)),
  for `"abc"` and the 448-bit message; and DI Management's [test vectors for
  SHA-1, SHA-2 and SHA-3](https://www.di-mgt.com.au/sha_testvectors.html),
  which list those two along with the empty message, the 896-bit message,
  and a million `a`s.
* [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) (Paul Miller, MIT
  license): the pure-JS implementation used where `node:crypto` is absent.
* Node's [`crypto`](https://nodejs.org/api/crypto.html) module: the
  implementation used under Node.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: the technique of selecting an implementation at load
  time (`src/index.ts`, through `chooseImplementation()` in
  `src/implementation.ts`), and the shape of the incremental hasher base
  class (`src/BaseIncrementalHasher.ts`).
