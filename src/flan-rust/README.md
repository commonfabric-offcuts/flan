Rust implementation of `flan` / `fvi`
=====================================

A Cargo workspace (`Cargo.toml` here) of thirteen crates:

* `flan-util/`: pure-Rust shared utilities with no OS I/O (Flan strings,
  identifier and tag syntax predicates, source spans and line/column tracking,
  and strict hex and unpadded base64url codecs).
* `flan-text-width/`: pure-Rust monospace display-width measurement for
  extended grapheme clusters, Flan strings, and ECMA-48 escape sequences.
* `flan-data-model/`: all 15 interchange `FabricValue` types, iterative
  data-model equality, total order, and container drop, intra-type comparisons,
  structured catalog problems, and ECMA-262 `float` formatting.
* `flan-fval1/`: FVAL1 reader (single-value and series, 512-level nesting
  limit), span-based output abstraction, iterative canonical FVAL1 writer, and
  `debug` writer for data values.
* `flan-tty/`: pure-Rust terminal colors, light/dark palettes, ANSI SGR
  wrapping renderer, OSC 11 / DA1 reply scanner, and `--tty` policy.
* `flan-ast/`: typed surface AST and canonical 27-node `core.flan.ast.*@1` AST
  definitions with code-point source spans, single-source AST schema, iterative
  `CoreAst -> Value` serializer, and iterative drop.
* `flan-parse/`: streaming Flan lexer, iterative parser (with optional
  doc-comment capture), iterative static lexical-scope checker, and iterative
  `Program -> CoreProgram` lowering.
* `flan-exec/`: runtime values (data values, `iota`, built-in classes and
  metaclasses, `intrinsics`, `stdout`/`stderr`, `stdin`, `fileSystem`,
  `debugger`, `terminal`, `vats`/`Vat`/`Loader`/`Forwarder`, user-defined
  classes, `core:guards`, and `core:dataFormats` including `flanCode`), universal
  prelude, built-in operators and core methods, and recursive evaluator with
  persistent `Session` (call-depth limits: 512 frames per vat and 4,096 frames
  total across all vats).
* `flan/`: the umbrella library crate, which re-exports `flan-util`,
  `flan-text-width`, `flan-data-model`, `flan-fval1`, `flan-tty`, `flan-ast`,
  `flan-parse`, and `flan-exec`.
* `flan-host/`: shared CLI host plumbing for `flan` and `fvi` (standard
  streams with batch holding, partial-line tracking, closed streams, and
  broken-pipe handling; OS errno mapping; controlling-terminal OSC 11 queries
  and raw-mode/signal lifecycle; stream styles; and host grant construction).
* `flan-cmd/`: the native `flan` CLI binary (`--eval`, `--debug-ast`,
  `--debug-ast=docs`, `--check`, `--tty`, file/`-` execution, and interactive
  session with line editing, history, `Opt-Enter`, bracketed paste, `Ctrl-C`
  interruption, and `Ctrl-Z` suspension).
* `fvi/`: the `fvi` CLI binary, built both natively and for `wasm32-wasip2`. It
  runs the system Flan program `src/flan-system/programs/fviMain.flan`.
* `flan-wasm/`: a placeholder WASM Component Model build (`wit/flan.wit` bound
  with `wit-bindgen`). It only builds for `wasm32-wasip2`, so it is not a
  default workspace member: plain `cargo build` and `cargo test` skip it.

## Layout and build output

Cargo's output goes to `out/rust-target`, from wherever in the project Cargo
is run (as the project's [`.cargo/config.toml`](../../.cargo/config.toml)
sets), and `scripts/dev-build` collects the deliverables into
`out/flan-rust/`: `flan`, `fvi`, `fvi.wasm`, `flan.wasm`, and the extracted
`flan.wit`. They are debug builds, or with its `--release`, release builds,
which are the ones to use and to time (see "Building" in
[building](../../docs/development/building.md#building)). That script writes
nothing here, and it's an error if the checked-in `Cargo.lock` is out of date.

The native CLIs pass the whole conformance suite, and show what the manual's
examples do. CI checks both for each pull request, by `scripts/dev-conformance
--rust` and `scripts/dev-lint --rust-examples`. CI builds `fvi.wasm`, and does not
run it: `scripts/dev-conformance --wasm` runs the suite's `fvi` commands by it.

Unit tests live beside the code in `#[cfg(test)]` modules. See
`docs/development/building.md` for the build, lint, and test commands.

## References

Each crate which has a `README.md` lists its own references there. These are of
the other crates, or of several:

* [`num-bigint`](https://crates.io/crates/num-bigint) (MIT OR Apache-2.0): the
  `int`s, of any size, in each crate which handles them.
* [`libc`](https://crates.io/crates/libc) (MIT OR Apache-2.0): the POSIX calls
  by which, on a Unix host, `flan-host` and `flan-cmd` handle the terminal,
  signals, and files, and the error codes which `flan-exec` names.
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
