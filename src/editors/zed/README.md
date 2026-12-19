Zed Extension for Flan, FVAL1, and Case Files
=============================================

A [Zed](https://zed.dev/) language extension providing syntax highlighting,
bracket matching, auto-indentation, and (for Flan) code outline navigation for
`.flan`, `.fval`, and `.fval1` files, and syntax highlighting, with Flan and
FVAL1 injected where they appear, for the conformance suite's [case
files](../../../conformance/README.md#case-files), powered by
[`../tree-sitter-flan/`](../tree-sitter-flan/),
[`../tree-sitter-fval1/`](../tree-sitter-fval1/), and
[`../tree-sitter-flan-case/`](../tree-sitter-flan-case/).

## Installing locally as a Dev Extension

Do **not** install `src/editors/zed/` directly as a Zed dev extension. In
keeping with the project's
[build philosophy](../../../docs/development/building.md#philosophy), the source
tree contains only hand-written files (no generated parsers and no
`extension.toml`), and pointing Zed at `src/editors/zed/` would also let Zed
write its compiled `grammars/` cache into the source tree. Always stage and
install from `out/zed-flan/` instead.

### Prerequisites

* The Tree-sitter CLI (`tree-sitter`), at the version the project pins, with
  which the script generates the parsers into `out/`.
  `scripts/dev-install-deps --editors` installs it under `out/editors/` (as
  does `scripts/dev-install-deps` with no options, which installs every
  development dependency); see
  [First-time setup](../../../docs/development/building.md#first-time-setup).
  The script runs that copy, never a `tree-sitter` on `PATH`, and if it is
  missing, it says so and names that command.
* Node.js, which that command needs, and with which the CLI evaluates each
  `grammar.js`.
* `git` (for the local grammar snapshots that Zed fetches from).
* Zed (which downloads `wasi-sdk` automatically on first build if needed).

### Steps

1. Build the grammars and stage the dev extension into `out/zed-flan/`:

   ```sh
   src/editors/zed/prepare-dev-extension.sh
   ```

   The script generates the parsers under `out/tree-sitter-flan/`,
   `out/tree-sitter-fval1/`, and `out/tree-sitter-flan-case/`, creates local
   Git snapshots under `out/zed-flan-grammar-repo/`,
   `out/zed-fval1-grammar-repo/`, and `out/zed-flan-case-grammar-repo/`, copies
   each language's `config.toml` and `.scm` queries into
   `out/zed-flan/languages/`, and writes `out/zed-flan/extension.toml`.

2. In Zed, open the Command Palette (`Cmd+Shift+P` on macOS) and run
   `zed: install dev extension` (or open the Extensions view and click
   **Install Dev Extension**).

3. Select the staged `out/zed-flan/` directory. Zed compiles the grammars to
   WebAssembly and activates highlighting for `.flan`, `.fval`, and `.fval1`
   files, and for the case files of a project that selects them (below).

After editing any grammar or its query files, re-run
`src/editors/zed/prepare-dev-extension.sh`, then click **Rebuild** on the Flan
extension in Zed's Extensions view.

If compilation fails, open Zed's log (`zed: open log`) to inspect the builder
output.

### Selecting the case files

Case files are `.txt` files, so the case file language claims no file suffix.
A Zed language's own configuration can match only a suffix or a whole file
name, so Zed selects the case files by their path instead, through the
`file_types` setting, which takes globs. This project's
[`.zed/settings.json`](../../../.zed/settings.json) maps the language's name to
the case files:

```json
{
  "file_types": {
    "Flan Case File": ["**/conformance/**/*.txt"]
  }
}
```

So in Zed, with this repository (or a worktree of it) open as a project, the
case files are highlighted once the extension is installed, and every `.txt`
file outside `conformance/` stays plain text. The same mapping may instead go in
your user settings.

A `.txt` file in a case directory is highlighted as a case file too, though it
is not one. What tells the two apart is that a case directory's name has a `-`
in it and an area's has none, and Zed's patterns cannot say that: a `*` in one
matches across `/`, and none can exclude a path that another matches.

The settings file also keeps Zed from changing a case file's whitespace when it
saves the file (by default, Zed removes whitespace at the end of a line, and
ends the file with a newline), since a section may be about its whitespace.

### JSON and FVJ1

The same settings file also maps `.fvj1` files to Zed's JSON, which highlights
all but the `fvj1:` prefix as it should, and turns off formatting on save for
JSON and JSONC. A conformance case may be about how its JSON input is laid out,
and formatting the file would change that while the case still passed.

## Layout

* `languages/flan/config.toml`: Flan configuration (`.flan`, `// ` and `/* */`
  comments, 2-space `tab_size`, auto-closing brackets).
* `languages/fval1/config.toml`: FVAL1 configuration (`.fval`, `.fval1`,
  `// ` and `/* */` comments, 2-space `tab_size`, auto-closing brackets).
* `languages/flan-case/config.toml`: case file configuration (no file suffix,
  `# ` comments, 2-space `tab_size`, auto-closing parentheses and quotes).
* `prepare-dev-extension.sh`: builds the grammars and stages a self-contained
  local dev extension (including `extension.toml` and the queries from
  `../tree-sitter-flan/queries/`, `../tree-sitter-fval1/queries/`, and
  `../tree-sitter-flan-case/queries/`) under `out/zed-flan/`.
