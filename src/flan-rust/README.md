Rust implementation of `flan` / `fvi`
=====================================

This includes:

* implementations of the `flan` library for parsing, stringifying, and
  accessing `FabricValue` values.
  * a direct implementation in Rust, for use by other Rust code.
  * a WASM Component Model library, including a matched pair of `.wasm` and
    `.wit` files.
* implementations of the CLI tool `fvi`, as described in the top-level
  `README.md` for this project.
  * a direct implementation in Rust.
  * a WASM-targeted implementation, using `wasip2`, runnable via `wasmtime`.

## Layout

A Cargo workspace (`Cargo.toml` here) of three crates:

* `flan/`: the library. Unit tests live beside the code in `#[cfg(test)]`
  modules.
* `fvi/`: the CLI, a thin binary over the library. Built both natively and for
  `wasm32-wasip2`.
* `flan-wasm/`: the component. `wit/flan.wit` is the interface (text
  in, text out); `src/lib.rs` binds it with `wit-bindgen`. For now a stub that
  does not use the library, so it does not depend on `flan`; it will
  delegate to the library, and depend on it, once implemented. Only builds
  for `wasm32-wasip2`, so it is not a default workspace member: plain
  `cargo build` and `cargo test` skip it.

Cargo's output goes to `out/rust-target`, from wherever in the project Cargo
is run (as the project's [`.cargo/config.toml`](../../.cargo/config.toml)
sets), and `scripts/dev-build` collects the deliverables into
`out/flan-rust/`: `fvi`, `fvi.wasm`, `flan.wasm`, and the extracted
`flan.wit`. The one file a build may write here is `Cargo.lock`, which is
checked in.

See `docs/development/building.md` for the commands.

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
