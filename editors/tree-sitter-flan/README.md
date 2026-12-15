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
* `src/parser.c`, `src/grammar.json`, `src/node-types.json`, `src/tree_sitter/`:
  generated parser files, checked in so editors such as Zed compile the grammar
  without running `tree-sitter generate`.
* `queries/`: `highlights.scm`, `brackets.scm`, `indents.scm`, and
  `outline.scm`.
* `test/corpus/`: Tree-sitter corpus tests covering Flan constructs.
* `check-repo-flan.sh`: runs the corpus tests, verifies query sync with
  [`../zed/`](../zed/), validates all four query files, and parses every `.flan`
  file in `src/flan-system/`, `conformance/flan/`, and `docs/`.

## Grammar scope

The grammar is aimed at accurate syntax highlighting, bracket matching,
indentation, and code outlining rather than static validation. Where Flan's
parser enforces semantic or context-dependent restrictions (such as disallowing
mixed operator clusters without parentheses, strict parameter ordering, or
doc-comment placement rules), the Tree-sitter grammar is intentionally looser so
valid Flan parses with zero `ERROR` nodes and incomplete code highlights cleanly
while editing.

## Prerequisites

Editing and regenerating the grammar requires:

* Node.js (to evaluate `grammar.js`).
* A C compiler (`cc` / `clang` / `gcc`, to compile `parser.c` and `scanner.c`
  for `tree-sitter test` and `tree-sitter parse`).
* The `tree-sitter` CLI (`tree-sitter-cli` via `npm`, Cargo, or Homebrew).

The generated parser is built with `--abi=14` for broad compatibility across
Tree-sitter runtimes (including Zed, Neovim, and Helix).

## Regenerating and testing

From this directory (`editors/tree-sitter-flan/`):

```sh
tree-sitter generate --abi=14
tree-sitter test
```

To run the full check (query sync, corpus tests, query validation, and parsing
every `.flan` file in the repository):

```sh
editors/tree-sitter-flan/check-repo-flan.sh
```

Pass a path to `tree-sitter` as the first argument (or set `TREE_SITTER`) when
the CLI is not on `PATH`. Keep `queries/*.scm` and
`../zed/languages/flan/*.scm` identical; `check-repo-flan.sh` checks that they
match.
