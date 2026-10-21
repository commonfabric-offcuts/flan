Building
========

Instructions for building this project.

## Prerequisites

Two platforms are covered: macOS with Homebrew, and Linux. The Linux notes
assume you know your distribution's package manager and do not enumerate
alternatives.

### Node

Node (the project is developed with Node 26) and `npm`.

* macOS: `brew install node`.
* Linux: your distribution's package, or `nvm`/`fnm`, or NodeSource; whatever
  gets you a current Node and `npm` on `PATH`.

Nothing global beyond that. Playwright, `jco`, `eslint`, and `prettier` are
`devDependencies` of the JS trees, installed by the build into `out/`.

Playwright needs a Chromium build, which it downloads to its own cache outside
this tree (`~/Library/Caches/ms-playwright` on macOS, `~/.cache/ms-playwright`
on Linux). The build does this, but it can be done ahead of time from any
directory with a Playwright install, via `npx playwright install chromium`. On
Linux, that Chromium also needs system libraries; `npx playwright install
--deps chromium` installs them on Debian and Ubuntu, and Playwright's docs list
them for other distributions.

### Rust

The Rust toolchain must be managed by `rustup`, because the WASM target is
added through it.

* macOS: Homebrew's `rust` formula does _not_ include `rustup` and conflicts
  with the `rustup` formula, so remove it first if present:
  ```
  brew uninstall rust       # only if `brew list rust` shows it
  brew install rustup
  ```
  The `rustup` formula is keg-only, so neither its `bin` (which carries
  `rustup` and proxies for `cargo`, `rustc`, etc.) nor `~/.cargo/bin` (which
  `rustup` may also populate) is on the default `PATH`.
* Linux: the standard installer from <https://rustup.rs>, or a distribution
  package of `rustup` (not of `rust`, which generally lacks it). The installer
  puts everything under `~/.rustup` and `~/.cargo`, with the binaries in
  `~/.cargo/bin`; decline its offer to edit your shell profile if you prefer,
  since the setup script below handles `PATH`.

Rather than editing your shell profile, source the project's setup script in
each shell you work in (it is safe to source repeatedly):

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

* `wasm-tools`: validates components and extracts the `.wit` from a built
  `.wasm`, for the matched-pair check.
* `wasmtime`: runs the `wasip2` build of the `fvi` CLI and hosts the
  component in tests.
* `cargo-component`: builds a component that exports a custom WIT world.
  (If the build ends up using `wit-bindgen` with the plain `wasm32-wasip2`
  target instead, this one becomes unnecessary; harmless to have.)

Install them:

* macOS: `brew install wasm-tools wasmtime cargo-component`.
* Linux: `cargo install wasm-tools cargo-component` puts both in
  `~/.cargo/bin`. For `wasmtime`, either `cargo install wasmtime-cli` (same
  place, but a long build) or the installer from <https://wasmtime.dev>, which
  puts it in `~/.wasmtime/bin`; the setup script knows about that directory
  too.

### Verify

`scripts/dev-check-prerequisites` checks all of the above and reports each item
as present or missing, with the install command beside each miss. With
`--install` it performs the automatable missing steps (asking before anything
destructive); add `--dry-run` to see what it would do. On Linux it does not
install Node or `rustup` itself, only what those two can then install.

By hand, with `scripts/dev-setup.sh` sourced, each of these should print a
version, and `cargo` should be a `rustup` proxy, not a distribution or Homebrew
`rust` binary:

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

## Linting

```
scripts/dev-lint
```

Lints the JavaScript trees under `src/` with the configuration in
`src/eslint.config.mjs`. On first use it installs ESLint and its plugins into
`out/lint/`; nothing lands in `src/`. `--fix` applies ESLint's automatic fixes,
`--rebuild` reinstalls the linter, and paths (relative to `src/`) narrow the
run. See `docs/development/coding-guidelines/javascript.md` for what the rules
mean.

## Building

```
scripts/dev-build [--clean]
```

Copies `src/fabrival-js` to `out/fabrival-js` and `src/tester` to `out/tester`,
installs each one's `npm` dependencies there (only when its `package.json` has
changed since the last install), and makes sure Playwright's Chromium is
present. `--clean` removes `out/` first; `scripts/dev-clean` does only that.

The copies are exact, so `out/fabrival-js` is the library and CLI as they will
ship, with nothing pointing back at `src/`.

## Testing

```
scripts/dev-test [--build] [--node] [--browser] [--tree=<name>]
```

Runs the unit tests of a built tree (default `fabrival-js`) two ways, from
`out/`:

* Under Node, with Jest, via `out/tester/jest.config.mjs`.
* In headless Chromium, via Playwright: `out/tester/browser/build-bundle.js`
  bundles the tree's `tests/**/*.test.js` with a small Jest-compatible harness
  (see `src/tester/README.md`), and `run.js` drives the page and reports.

`--node` or `--browser` selects one run; `--build` builds first. The same test
files run in both places, so write them to Jest's API and stay within what the
browser harness supports.

## Placeholder

More to come!
