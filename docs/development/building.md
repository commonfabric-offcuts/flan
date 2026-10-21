Building
========

Instructions for building this project.

## Prerequisites

Written for macOS with Homebrew. The `brew` lines are the only platform-specific
part; everything else is the same on Linux.

### JavaScript

* Node and `npm`. The project is developed with Node 26.
  ```
  brew install node
  ```
* Nothing global beyond that. Playwright, `jco`, `eslint`, and `prettier` are
  `devDependencies` of the JS trees, installed by the build into `out/`.
* Playwright needs a Chromium build, which it downloads to its own cache
  (`~/Library/Caches/ms-playwright` on macOS), outside this tree. The build
  does this, but it can be done ahead of time from any directory with a
  Playwright install, via `npx playwright install chromium`.

### Rust

The Rust toolchain must be managed by `rustup`, because the WASM target is
added through it. Homebrew's `rust` formula does _not_ include `rustup` and
conflicts with the `rustup` formula, so remove it first if present:

```
brew uninstall rust       # only if `brew list rust` shows it
brew install rustup
```

The `rustup` formula is keg-only, so neither its `bin` (which carries `rustup`
and proxies for `cargo`, `rustc`, etc.) nor `~/.cargo/bin` (which `rustup` may
also populate) is on the default `PATH`. Rather than editing your shell profile,
source the project's setup script in each shell you work in (it is safe to
source repeatedly):

```
. scripts/dev-setup.sh
```

Then install the stable toolchain (which includes `cargo`, `rustfmt`, and
`clippy`) and the WASM target:

```
rustup default stable
rustup target add wasm32-wasip2
```

### WASM tooling

```
brew install wasm-tools wasmtime cargo-component
```

* `wasm-tools`: validates components and extracts the `.wit` from a built
  `.wasm`, for the matched-pair check.
* `wasmtime`: runs the `wasip2` build of the `fvi` CLI and hosts the
  component in tests.
* `cargo-component`: builds a component that exports a custom WIT world.
  (If the build ends up using `wit-bindgen` with the plain `wasm32-wasip2`
  target instead, this one becomes unnecessary; harmless to have.)

### Verify

With `scripts/dev-setup.sh` sourced, each of these should print a version, and
`cargo` should be a `rustup` proxy, not a Homebrew `rust` binary:

```
node --version
npm --version
which cargo              # expect a rustup proxy, per the note above
cargo --version
rustup target list --installed   # expect a line: wasm32-wasip2
wasm-tools --version
wasmtime --version
cargo component --version
```

## Philosophy

The only files touched when doing a build are in the `out` subdirectory, which
is _not_ source-controlled. After building, `out` hermetically contains
everything needed to run; that is, it does not refer back to the
source-controlled directories of the project.

## Placeholder

More to come!
