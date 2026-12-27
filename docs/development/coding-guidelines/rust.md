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

## Crate design

* Library crates (`flan-util`, `flan-text-width`, `flan-data-model`,
  `flan-fval1`, `flan-tty`, `flan-ast`, `flan-parse`, `flan-exec`, and `flan`)
  are pure Rust with no direct OS calls outside caller-supplied `std::io::Write`
  streams, so they compile cleanly for both native hosts and `wasm32-wasip2`. The
  one exception is `spawn_evaluator()` of `flan-exec`, by which a host asks for a
  thread to evaluate on (see "The Rust evaluator's stack" in the
  [implementation notes](../implementation-notes.md#the-rust-evaluators-stack)).
  Record storage uses `BTreeMap` so properties stay in canonical code-point key
  order.
* Evaluation is plain recursion, on a stack which is given the size it needs. It
  checks how much of the stack is left, and stops with a Flan error before the
  stack runs out. See "The Rust evaluator" in the [implementation
  notes](../implementation-notes.md#the-rust-evaluator), which also has the rule
  for what to hold where the garbage collector could run.
* Other traversals of values, interchange-format readers, the Flan parser, static
  checker, compiler, writers, and recursive AST/value drops use explicit stacks
  rather than call-stack recursion, so deeply nested values and inputs cannot
  overflow the thread stack (including on a 1 MiB debug/WASM stack). They don't
  check how much stack is left. When the evaluator calls one, it can count on
  only the last quarter of the evaluator's stack.

## Current scope

The workspace currently provides `flan-util`, `flan-text-width`,
`flan-data-model`, `flan-fval1`, `flan-tty`, `flan-ast`, `flan-parse`, and
`flan-exec`, re-exported through `flan`, the shared `flan-host` CLI host crate,
and the `flan-cmd` (`flan`) and `fvi` binaries. The `flan-wasm` component remains
a placeholder. More guidelines will follow as the implementation grows.
