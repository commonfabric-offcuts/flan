Rust implementation of `fabrival` / `fvi`
=========================================

This includes:

* an implementation of the `fabrival` library for parsing, stringifying, and
  accessing `FabricValue` values.
  * a direct implementation in Rust, for use by other Rust code.
  * a WASM Component Model library, including a matched pair of `.wasm` and
    `.wit` files.
* an implementation of the CLI tool `fvi`, as described in the top-level
  `README.md` for this project.
