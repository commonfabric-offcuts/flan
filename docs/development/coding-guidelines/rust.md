Coding Guidelines: Rust
=======================

These apply to the workspace under `src/flan-rust`.

## Basic style and language conformance

* Edition 2024.
* `rustfmt` with its defaults is the layout; `cargo fmt --check` must pass.
* `cargo clippy --workspace --all-targets` with warnings as errors must pass.
* `scripts/dev-lint --rust` runs both; `--fix` applies `rustfmt`.

Anything the linter reports is a problem to be fixed before merging to `main`.

## Documentation

Every public item has a doc comment (`///`), and every crate and module has a
`//!` header stating what it is for. Use Markdown in doc comments, with `*` for
unordered list items.

## Testing

Unit tests live beside the code they test, in a `#[cfg(test)] mod tests` at the
bottom of the module. Integration tests, when there are any, go in a crate's
`tests/` directory. `scripts/dev-test --rust` runs them all.

## Current scope

The workspace currently provides `flan-util` (re-exported through `flan`) for
WTF-8 strings, identifier and tag validation, source locations, and hex and
base64url codecs. The `fvi` CLI and the WASM component are placeholders, yet
to be built out.
