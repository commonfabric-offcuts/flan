Editor Support
==============

Editor integrations for Flan, FVAL1, and the conformance suite's case files.
Every directory here follows the project's
[build philosophy](../../docs/development/building.md#philosophy): the source
tree holds only hand-written files, and everything generated, staged, tested,
or installed into an editor lives under `out/`.

* [`tree-sitter-flan/`](./tree-sitter-flan/): Tree-sitter grammar, C external
  scanner, corpus and highlight tests, and queries (`highlights.scm`,
  `brackets.scm`, `indents.scm`, `outline.scm`, `overrides.scm`) for Flan
  (`.flan`), usable by Zed and other Tree-sitter editors such as Neovim and
  Helix.
* [`tree-sitter-fval1/`](./tree-sitter-fval1/): Tree-sitter grammar, C external
  scanner, corpus and highlight tests, and queries (`highlights.scm`,
  `brackets.scm`, `indents.scm`, `overrides.scm`) for FVAL1 (`.fval`, and
  `.fval1` for a Flan AST) value streams.
* [`tree-sitter-flan-case/`](./tree-sitter-flan-case/): Tree-sitter grammar, C
  external scanner, corpus tests, and queries (`highlights.scm`,
  `injections.scm`, `brackets.scm`, `overrides.scm`) for the case files of the
  conformance suite (`.case.txt`; see
  [`conformance/README.md`](../../conformance/README.md#case-files)), with Flan
  and FVAL1 injected into the programs, option values, and file sections that
  hold them.
* [`zed/`](./zed/): Zed language configurations and staging script for
  installing Flan, FVAL1, and case file highlighting locally via "Install Dev
  Extension".
* `package.json` and `package-lock.json`: the tooling's one dependency, the
  Tree-sitter CLI (`tree-sitter`), declared and pinned as the project's other
  `npm` dependencies are (see [Dependency
  versions](../../docs/development/building.md#dependency-versions)).

The scripts here need that CLI. `scripts/dev-install-deps --editors` installs
it under `out/editors/` (as does `scripts/dev-install-deps` with no options),
and the scripts run that copy; if it is missing, they say so and name that
command.

## Checks

Each grammar has a check script, which builds the grammar under `out/`, runs
its tests (corpus tests, and for Flan and FVAL1 highlight tests), validates
its queries, and parses the repository's inputs in its syntax:
[`tree-sitter-flan/check-repo-flan.sh`](./tree-sitter-flan/check-repo-flan.sh),
[`tree-sitter-fval1/check-repo-fval1.sh`](./tree-sitter-fval1/check-repo-fval1.sh),
and
[`tree-sitter-flan-case/check-repo-flan-case.sh`](./tree-sitter-flan-case/check-repo-flan-case.sh).
`scripts/dev-check-editors` runs all three, and `scripts/dev-check` and CI run
it, so a change to the syntax of Flan, of FVAL1, or of the case files fails
its checks until the grammars here follow it (see [Checking the editor
grammars](../../docs/development/building.md#checking-the-editor-grammars)).
A change to a grammar or its queries is checked the same way:

```sh
scripts/dev-check-editors
```

The Flan and FVAL1 checks parse the files of the conformance suite's cases,
those inline in a case file and those beside one alike, which they write out
under <code>out/tree-sitter-<i>grammar</i>/conformance/</code>. They skip the
ones which are syntax errors on purpose, as the suite's own commands show (see
[`SyntaxInputs.js`](../tester/conformance/SyntaxInputs.js)): they print how
many, and list each, with the reason, in `skipped.list` there. If the commands
do not show whether a file is a syntax error, as for a program which another
program opens, it is not skipped.
