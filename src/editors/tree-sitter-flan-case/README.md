Tree-sitter Grammar for Case Files
==================================

Tree-sitter grammar, external scanner, corpus tests, and editor queries for the
case files of the conformance suite (`.case.txt`), in the format that
[`conformance/README.md`](../../../conformance/README.md#case-files) specifies.

## Layout

* `grammar.js`: grammar definition: comment lines, file sections, and commands,
  each with its expected output and, optionally, its `requires` line, `stderr:`
  section, and `exit` line. A command line is read as shell: commands, options,
  words and their quoted parts, redirects, pipes and lists, subshells and brace
  groups (each with any redirects after it), substitutions, and `for` loops. For
  `fvi` and `flan`, it finds the program: the first argument after the options
  (`fvi` without `--load-from=`, and `flan` with `--eval`).
* `src/scanner.c`: external scanner for the lines of a block (every line up to
  its terminator), for the contents of quoted strings, and for the empty token
  that joins the parts of one shell word (`--tty='{ width: 50 }'`).
* `queries/`: `highlights.scm`, `injections.scm`, `brackets.scm`, and
  `overrides.scm` (the single copy of the queries, shared with
  [`../zed/`](../zed/) when staging). `injections.scm` injects:
  * Into a file section's content, the language of its name's suffix: FVAL1
    (`.fval`, `.fval1`), Flan (`.flan`), JSON (`.json`, and `.fvj1`, since FVJ1
    is JSON), or JSONC (`.jsonc`); and FVAL1 into a `values` section.
  * Flan into the program of `fvi` or `flan`, and FVAL1 into the value of a
    `--tty=` or `--read-value=` option, where the program or value is one
    unquoted or quoted part. A double-quoted one with a backslash in it, or a
    `$'...'` one, is left alone, since the shell reads its escapes.

  The expected output and stderr are not injected into, since what a command
  writes is in whichever format it writes. `overrides.scm` marks comments and
  strings as Zed's `comment` and `string` scopes, in which `config.toml`'s
  auto-closing quotes are off.
* `test/corpus/`: Tree-sitter corpus tests covering the sections and the
  command lines. There are no highlight tests, since a highlight test's
  assertion is a comment line just below the line it checks, and in a case file
  the line below a command line or a section header is content.
* `build-grammar.sh`: copies the grammar sources into
  `out/tree-sitter-flan-case/` and runs `tree-sitter generate --abi=14` there.
* `check-repo-flan-case.sh`: builds into `out/tree-sitter-flan-case/`, runs the
  corpus tests, validates the query files, and parses every case file in
  `conformance/` (as the suite's own parser tells them from the other files
  there).

## Grammar scope

As for the [Flan grammar](../tree-sitter-flan/README.md#grammar-scope), the
grammar is aimed at highlighting rather than validation. The shell it reads is
the subset the case files use, read loosely: for example, a `"..."` string's
content is one token, with no variables or substitutions found inside it.

## Prerequisites

As for the [FVAL1 grammar](../tree-sitter-fval1/README.md#prerequisites): the
project's Tree-sitter CLI, Node.js, and a C compiler, as `cc`.

## Building and testing

Following the project's
[build philosophy](../../../docs/development/building.md#philosophy), nothing is
generated or run inside `src/editors/tree-sitter-flan-case/`; both scripts build
and run under `out/tree-sitter-flan-case/`:

```sh
src/editors/tree-sitter-flan-case/build-grammar.sh
src/editors/tree-sitter-flan-case/check-repo-flan-case.sh
```

Like the project's other dev scripts, they run with networking denied (see
[No networking](../../../docs/development/building.md#no-networking)).

`scripts/dev-check-editors` runs `check-repo-flan-case.sh` and the other
grammars' checks, and `scripts/dev-check` and CI run it (see
[Checks](../README.md#checks)).
