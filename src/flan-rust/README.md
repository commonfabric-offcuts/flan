Rust implementation of `flan` / `fvi`
=====================================

A Cargo workspace (`Cargo.toml` here) of twelve crates:

* `flan-util/`: pure-Rust shared utilities with no OS I/O (WTF-8 strings,
  identifier and tag syntax predicates, source spans and line/column tracking,
  and strict hex and unpadded base64url codecs).
* `flan-text-width/`: pure-Rust monospace display-width measurement for
  extended grapheme clusters, WTF-8 strings, and ECMA-48 escape sequences.
* `flan-data-model/`: all 14 interchange `FabricValue` types, iterative
  data-model equality, total order, and container drop, intra-type comparisons,
  structured catalog problems, and ECMA-262 `float` formatting.
* `flan-fval1/`: FVAL1 reader (single-value and series, 512-level nesting
  limit), span-based output abstraction, iterative canonical FVAL1 writer, and
  `debug` writer for data values.
* `flan-tty/`: pure-Rust terminal colors, light/dark palettes, ANSI SGR
  wrapping renderer, OSC 11 / DA1 reply scanner, and `--tty` policy.
* `flan-ast/`: typed AST definitions for Flan programs, statements, and
  expressions with code-point source spans and iterative drop.
* `flan-parse/`: streaming Flan lexer, iterative parser, and iterative static
  lexical-scope checker.
* `flan-exec/`: runtime values (data values, `iota`, built-in classes and
  metaclasses, functions, breakers, `Error`, `DataFormat`, `intrinsics`,
  `stdout`/`stderr`), universal prelude, built-in `core:*` modules, built-in
  operators and methods, template interpolation, and iterative evaluator with
  persistent `Session`.
* `flan/`: the umbrella library crate, which re-exports `flan-util`,
  `flan-text-width`, `flan-data-model`, `flan-fval1`, `flan-tty`, `flan-ast`,
  `flan-parse`, and `flan-exec`.
* `flan-cmd/`: the native `flan` CLI binary (`--eval`, `--tty`, file/`-`
  execution, platform terminal queries, and interactive session — currently
  basic line-by-line input without line editing, history, `Opt-Enter`,
  bracketed paste, or interrupting running entries).
* `fvi/`: a placeholder CLI binary, built both natively and for
  `wasm32-wasip2`. It is intended to run the system Flan program
  `src/flan-system/programs/fviMain.flan`.
* `flan-wasm/`: a placeholder WASM Component Model build (`wit/flan.wit` bound
  with `wit-bindgen`). It only builds for `wasm32-wasip2`, so it is not a
  default workspace member: plain `cargo build` and `cargo test` skip it.

## Layout and build output

Cargo's output goes to `out/rust-target`, from wherever in the project Cargo
is run (as the project's [`.cargo/config.toml`](../../.cargo/config.toml)
sets), and `scripts/dev-build` collects the deliverables into
`out/flan-rust/`: `flan`, `fvi`, `fvi.wasm`, `flan.wasm`, and the extracted
`flan.wit`. The one file a build may write here is `Cargo.lock`, which is
checked in.

The passing conformance case list for `out/flan-rust/flan` is tracked in
`conformance-cases.txt` and run with `scripts/dev-conformance --flan-only
--only-file=src/flan-rust/conformance-cases.txt --flan=out/flan-rust/flan`.
Because `--only-file` selects whole case files, the list covers files where
every `flan` command passes; passing `flan` commands in mixed files that also
contain a still-failing command are not yet guarded by this list.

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
