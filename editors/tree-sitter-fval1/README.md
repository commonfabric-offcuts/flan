Tree-sitter Grammar for FVAL1
=============================

Tree-sitter grammar, external scanner, corpus tests, and editor queries for
[FVAL1](../../docs/manual/formats/fval1/README.md) (`.fval` files).

## Layout

* `grammar.js`: grammar definition for FVAL1 value streams (`topValue*` with
  optional `fval1:` prefixes, signed number tokens, adjacent structured values,
  and all FVAL1 literal types).
* `src/scanner.c`: external scanner for multi-line strings (`"""`).
* `queries/`: `highlights.scm`, `brackets.scm`, and `indents.scm` (the single
  copy of the queries, shared with [`../zed/`](../zed/) when staging).
* `test/corpus/`: Tree-sitter corpus tests covering FVAL1 syntax.
* `build-grammar.sh`: copies the grammar sources into `out/tree-sitter-fval1/`
  and runs `tree-sitter generate --abi=14` there.
* `check-repo-fval1.sh`: builds into `out/tree-sitter-fval1/`, runs the corpus
  tests, validates the query files, and parses the valid FVAL1 fixtures in
  `conformance/fval1/`.

## Prerequisites

Building and testing the grammar requires Node.js, a C compiler, and the
`tree-sitter` CLI (`tree-sitter-cli`). `build-grammar.sh` generates the parser
with `--abi=14`.

## Building and testing

Following the project's
[build philosophy](../../docs/development/building.md#philosophy), nothing is
generated or run inside `editors/tree-sitter-fval1/`; both scripts build and
run under `out/tree-sitter-fval1/`:

```sh
editors/tree-sitter-fval1/build-grammar.sh
editors/tree-sitter-fval1/check-repo-fval1.sh
```

Pass a path to `tree-sitter` as the first argument (or set `TREE_SITTER`) when
the CLI is not on `PATH`.
