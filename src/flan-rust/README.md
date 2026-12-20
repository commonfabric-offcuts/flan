Rust implementation of `flan` / `fvi`
=====================================

The Rust workspace under `src/flan-rust/` is being built out in layers,
mirroring the architecture of `src/flan-js/`:

* Library crates (pure Rust, no OS I/O, targeting native hosts and
  `wasm32-wasip2`):
  * `flan-util/`: foundational utilities (WTF-8 strings, identifier and tag
    syntax predicates, source spans and line/column tracking, strict hex and
    unpadded base64url codecs, format limits, and error types).
  * `flan-text-width/`: terminal display width by grapheme cluster, skipping
    standard terminal escape sequences.
  * `flan-data-model/`: all 14 interchange `FabricValue` types, data-model
    equality and total order, intra-type comparisons, and ECMA-262 `float`
    formatting.
  * `flan/`: the umbrella library crate, re-exporting the public API.
* `fvi/`: placeholder CLI binary, built both natively and for `wasm32-wasip2`.
  The full `fvi` runs the system Flan program
  `src/flan-system/programs/fviMain.flan` once the Rust language runtime is in
  place.
* `flan-wasm/`: placeholder WASM Component Model build (`wit/flan.wit` bound
  with `wit-bindgen`). Only builds for `wasm32-wasip2`, so it is not a default
  workspace member: plain `cargo build` and `cargo test` skip it.

## What the Rust build covers so far

* `flan-util`: WTF-8 string storage and code-point operations, identifier and
  tag syntax validation, source span and line/column location tracking, strict
  hex and base64url byte codecs, and structured syntax/runtime error types.
* `flan-text-width`: grapheme-cluster terminal display width and escape
  sequence scanning.
* `flan-data-model`: all 14 interchange data types (`null`, `undefined`,
  `boolean`, arbitrary-precision `int`, IEEE 754 `float`, WTF-8 `string`,
  `symbol`, `blob`, `hash`, `quant`, `array` with holes, sorted `record`,
  `pickle`, `message`), data-model equality and ordering, intra-type
  comparisons, and canonical `float` formatting.
* The FVAL1 codec, Flan parser and evaluator, terminal styling, and the `flan`
  binary are not yet implemented.

## Layout and build output

Cargo's output goes to `out/rust-target` (see `.cargo/config.toml`), and
`scripts/dev-build --rust` collects the deliverables into `out/flan-rust/`:
`fvi`, `fvi.wasm`, `flan.wasm`, and the extracted `flan.wit`. The one file a
build may write here is `Cargo.lock`, which is checked in.

Unit tests live beside the code in `#[cfg(test)]` modules. See
`docs/development/building.md` for the build, lint, and test commands.

## References

* The WebAssembly Component Model and its
  [WIT](https://component-model.bytecodealliance.org/design/wit.html)
  interface language (the Bytecode Alliance's Component Model documentation):
  what `flan-wasm/` builds and `wit/flan.wit` is written in.
* [`wit-bindgen`](https://github.com/bytecodealliance/wit-bindgen)
  (Apache-2.0 with LLVM exception, Apache-2.0, or MIT): the bindings
  `flan-wasm/src/lib.rs` generates from the WIT, through its `generate!`
  and `export!` macros.
* Rust's [`wasm32-wasip2`](https://doc.rust-lang.org/rustc/platform-support/wasm32-wasip2.html)
  target (WASI preview 2), which the `fvi` CLI and the component are built for.
* [`wasm-tools`](https://github.com/bytecodealliance/wasm-tools), which
  extracts the `.wit` from the built component, and
  [Wasmtime](https://wasmtime.dev), which runs the `wasip2` build of `fvi`.
