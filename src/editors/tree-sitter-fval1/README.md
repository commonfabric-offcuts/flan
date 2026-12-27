Tree-sitter Grammar for FVAL1
=============================

Tree-sitter grammar, external scanner, corpus and highlight tests, and editor
queries for [FVAL1](../../../docs/formats/fval1/README.md) (`.fval`
files, and `.fval1` files, which hold a Flan AST).

## Layout

* `grammar.js`: grammar definition for FVAL1 value streams (`top_value`s, any
  number of them, with optional `fval1:` prefixes, signed number tokens,
  adjacent structured values, and all FVAL1 literal types).
* `src/scanner.c`: external scanner for multi-line strings (`"""`).
* `queries/`: `highlights.scm`, `brackets.scm`, `indents.scm`, and
  `overrides.scm` (the single copy of the queries, shared with
  [`../zed/`](../zed/) when staging). `overrides.scm` marks comments and
  strings as Zed's `comment` and `string` scopes, in which `config.toml`'s
  auto-closing `"` is off.
* `test/corpus/`: Tree-sitter corpus tests covering FVAL1 syntax.
* `test/highlight/`: Tree-sitter highlight tests of `queries/highlights.scm`,
  in particular that a name written as a string (`#."op +"(1)`,
  `{ "a b": 1 }`) or a tag written as one (`#"Odd Tag"(1)`,
  `#quant("a b": 1)`) is colored as the name or tag written plainly would be in
  its place, not as a string.
* `build-grammar.sh`: copies the grammar sources into `out/tree-sitter-fval1/`
  and runs `tree-sitter generate --abi=14` there.
* `check-repo-fval1.sh`: builds into `out/tree-sitter-fval1/`, runs the corpus
  and highlight tests, validates the query files, and parses the `.fval` and
  `.fval1` files of the conformance suite's cases (see
  [Checks](../README.md#checks)).

## Prerequisites

Building and testing the grammar needs:

* The Tree-sitter CLI (`tree-sitter`), at the version the project pins.
  `scripts/dev-install-deps --editors` installs it under `out/editors/` (as
  does `scripts/dev-install-deps` with no options, which installs every
  development dependency); see
  [First-time setup](../../../docs/development/building.md#first-time-setup).
  The scripts here run that copy, never a `tree-sitter` on `PATH`, and if it
  is missing, they say so and name that command.
* Node.js, which that command needs, and with which the CLI evaluates
  `grammar.js`.
* A C compiler, as `cc`, with which the CLI compiles `parser.c` and
  `scanner.c` for `tree-sitter test` and `tree-sitter parse`. `check-repo-fval1.sh`
  checks for it, and if it is missing, says how to install one (on macOS,
  Xcode's command-line tools); see
  [Editor tooling](../../../docs/development/building.md#editor-tooling).

`build-grammar.sh` generates the parser with `--abi=14`.

## Building and testing

Following the project's
[build philosophy](../../../docs/development/building.md#philosophy), nothing is
generated or run inside `src/editors/tree-sitter-fval1/`; both scripts build and
run under `out/tree-sitter-fval1/`:

```sh
src/editors/tree-sitter-fval1/build-grammar.sh
src/editors/tree-sitter-fval1/check-repo-fval1.sh
```

Like the project's other dev scripts, they run with networking denied (see
[No networking](../../../docs/development/building.md#no-networking)).

`scripts/dev-check-editors` runs `check-repo-fval1.sh` and the other
grammars' checks, and `scripts/dev-check` and CI run it (see
[Checks](../README.md#checks)).
