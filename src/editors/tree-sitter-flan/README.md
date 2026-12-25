Tree-sitter Grammar for Flan
============================

Tree-sitter grammar, external scanner, corpus and highlight tests, and editor
queries for Flan, following the
[Flan grammar](../../../docs/flan/grammar.md) and the
[FVAL1 syntax](../../../docs/formats/fval1/README.md).

## Layout

* `grammar.js`: grammar definition.
* `src/scanner.c`: external scanner for automatic statement termination on line
  breaks, `---` doc comments (and in one, a function's section of arguments
  and result: the words `args` and `returns`, and the name of each entry of
  `* args:`), multi-line strings (`"""`), and single-line and
  multi-line templates (including declared hole markers such as ```` ```$$ ````
  and nested interpolation).
* `queries/`: `highlights.scm`, `brackets.scm`, `indents.scm`, `outline.scm`,
  and `overrides.scm` (the single copy of the queries, shared with
  [`../zed/`](../zed/) when staging). In `highlights.scm`, Flan's guards
  (`:: Name`, `:: ?Name`, `:: void`) use the `@type` and `@type.builtin`
  captures for compatibility with editors' standard theme vocabulary. `overrides.scm` marks
  comments, strings, and templates as Zed's `comment` and `string` scopes, in
  which `config.toml`'s auto-closing `"` and `` ` `` are off.
* `test/corpus/`: Tree-sitter corpus tests covering Flan constructs.
* `test/highlight/`: Tree-sitter highlight tests of `queries/highlights.scm`,
  in particular that a name written as a string (`x."op +"(1)`,
  `{ "a b": 1 }`) or as `#ident("...")`, or a tag written as a string
  (`#"Odd Tag"(1)`, `#quant("a b": 1)`), is colored as the name or tag written
  plainly would be in its place, not as a string.
* `test/doc-sections/`: a test of `queries/highlights.scm` on a doc comment's
  section of arguments and result, which `tree-sitter test`'s assertions
  cannot reach (each is a comment on a line after the one it checks, which in
  a doc comment would be its text): `check-repo-flan.sh` compares the
  query's keyword and parameter captures over `doc-sections.flan` with
  `doc-sections.expected`.
* `build-grammar.sh`: copies the grammar sources into `out/tree-sitter-flan/`
  and runs `tree-sitter generate --abi=14` there.
* `check-repo-flan.sh`: builds into `out/tree-sitter-flan/`, runs the corpus and
  highlight tests (`test/doc-sections/`'s too), validates all five query
  files, and parses every `.flan` file in `src/flan-system/`, `src/examples/`,
  and `docs/`, and those of the conformance suite's cases (see
  [Checks](../README.md#checks)).

## Grammar scope

The grammar is aimed at accurate syntax highlighting, bracket matching,
indentation, and code outlining rather than static validation. Where Flan's
parser enforces semantic or context-dependent restrictions (such as disallowing
mixed operator clusters without parentheses, strict argument ordering, or
doc-comment placement rules), the Tree-sitter grammar is intentionally looser so
valid Flan parses with zero `ERROR` nodes and incomplete code highlights cleanly
while editing.

So, for one, the scanner marks a section of arguments and result (`* args:`
and `* returns:`) in any doc comment, since it cannot know what the doc
comment documents, where Flan's parser reads one only in a function's.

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
  `scanner.c` for `tree-sitter test` and `tree-sitter parse`. `check-repo-flan.sh`
  checks for it, and if it is missing, says how to install one (on macOS,
  Xcode's command-line tools); see
  [Editor tooling](../../../docs/development/building.md#editor-tooling).

`build-grammar.sh` generates the parser with `--abi=14` for broad compatibility
across Tree-sitter runtimes (including Zed, Neovim, and Helix).

## Building and testing

Following the project's
[build philosophy](../../../docs/development/building.md#philosophy), nothing is
generated or run inside `src/editors/tree-sitter-flan/`; both scripts build and
run under `out/tree-sitter-flan/`:

```sh
src/editors/tree-sitter-flan/build-grammar.sh
src/editors/tree-sitter-flan/check-repo-flan.sh
```

Like the project's other dev scripts, they run with networking denied (see
[No networking](../../../docs/development/building.md#no-networking)).

`scripts/dev-check-editors` runs `check-repo-flan.sh` and the other
grammars' checks, and `scripts/dev-check` and CI run it (see
[Checks](../README.md#checks)).
