Tree-sitter Grammar for Flan
============================

Tree-sitter grammar, external scanner, corpus tests, and editor queries for
Flan, following the [Flan grammar](../../docs/manual/flan/grammar.md) and the
[FVAL1 syntax](../../docs/manual/formats/fval1/README.md).

## Layout

* `grammar.js`: grammar definition.
* `src/scanner.c`: external scanner for automatic statement termination on line
  breaks, `---` doc comments, multi-line strings (`"""`), and single-line and
  multi-line templates (including declared hole markers such as ```` ```$$ ````
  and nested interpolation).
* `queries/`: `highlights.scm`, `brackets.scm`, `indents.scm`, and
  `outline.scm` (the single copy of the queries, shared with
  [`../zed/`](../zed/) when staging).
* `test/corpus/`: Tree-sitter corpus tests covering Flan constructs.
* `build-grammar.sh`: copies the grammar sources into `out/tree-sitter-flan/`
  and runs `tree-sitter generate --abi=14` there.
* `check-repo-flan.sh`: builds into `out/tree-sitter-flan/`, runs the corpus
  tests, validates all four query files, and parses every `.flan` file in
  `src/flan-system/`, `conformance/flan/`, and `docs/`.

## Grammar scope

The grammar is aimed at accurate syntax highlighting, bracket matching,
indentation, and code outlining rather than static validation. Where Flan's
parser enforces semantic or context-dependent restrictions (such as disallowing
mixed operator clusters without parentheses, strict parameter ordering, or
doc-comment placement rules), the Tree-sitter grammar is intentionally looser so
valid Flan parses with zero `ERROR` nodes and incomplete code highlights cleanly
while editing.

## Prerequisites

Building and testing the grammar requires:

* Node.js (to evaluate `grammar.js`).
* A C compiler (`cc` / `clang` / `gcc`, to compile `parser.c` and `scanner.c`
  for `tree-sitter test` and `tree-sitter parse`).
* The `tree-sitter` CLI (`tree-sitter-cli` via `npm`, Cargo, or Homebrew).

`build-grammar.sh` generates the parser with `--abi=14` for broad compatibility
across Tree-sitter runtimes (including Zed, Neovim, and Helix).

## Building and testing

Following the project's
[build philosophy](../../docs/development/building.md#philosophy), nothing is
generated or run inside `editors/tree-sitter-flan/`; both scripts build and run
under `out/tree-sitter-flan/`:

```sh
editors/tree-sitter-flan/build-grammar.sh
editors/tree-sitter-flan/check-repo-flan.sh
```

Pass a path to `tree-sitter` as the first argument (or set `TREE_SITTER`) when
the CLI is not on `PATH`.
