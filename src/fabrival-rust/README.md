Rust implementation of `fabrival` / `fvi`
=========================================

This includes:

* implementations of the `fabrival` library for parsing, stringifying, and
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

* `fabrival/`: the library. Unit tests live beside the code in `#[cfg(test)]`
  modules.
* `fvi/`: the CLI, a thin binary over the library. Built both natively and for
  `wasm32-wasip2`.
* `fabrival-wasm/`: the component. `wit/fabrival.wit` is the interface (text
  in, text out); `src/lib.rs` binds it with `wit-bindgen` and delegates to the
  library. Only builds for `wasm32-wasip2`, so it is not a default workspace
  member: plain `cargo build` and `cargo test` skip it.

Cargo's output goes to `out/rust-target` (see `.cargo/config.toml`), and
`scripts/dev-build` collects the deliverables into `out/fabrival-rust/`:
`fvi`, `fvi.wasm`, `fabrival.wasm`, and the extracted `fabrival.wit`. The one
file a build may write here is `Cargo.lock`, which is checked in.

See `docs/development/building.md` for the commands.
