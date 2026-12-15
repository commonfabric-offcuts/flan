Zed Extension for Flan
======================

A [Zed](https://zed.dev/) language extension providing syntax highlighting,
bracket matching, auto-indentation, and code outline navigation for `.flan`
files, powered by [`../tree-sitter-flan/`](../tree-sitter-flan/).

## Installing locally as a Dev Extension

Zed fetches and compiles Tree-sitter grammars via Git from the `repository` and
`rev` fields in `extension.toml`. To install from a local checkout (including
unmerged branches or local grammar edits) without dirtying the source tree:

1. Stage the dev extension into `out/zed-flan/`:

   ```sh
   editors/zed/prepare-dev-extension.sh
   ```

   This creates a local Git snapshot of `editors/tree-sitter-flan/` under
   `out/zed-flan-grammar-repo/` and writes `out/zed-flan/extension.toml`
   pointing to it with a `file://` URL.

2. In Zed, open the Command Palette (`Cmd+Shift+P` on macOS) and run
   `zed: install dev extension` (or open the Extensions view and click
   **Install Dev Extension**).

3. Select the staged `out/zed-flan/` directory. Zed compiles the grammar to
   WebAssembly (downloading `wasi-sdk` automatically on first use if needed)
   and activates highlighting for `.flan` files.

After editing the grammar or query files, re-run
`editors/zed/prepare-dev-extension.sh` (after `tree-sitter generate --abi=14`
when `grammar.js` changed), then click **Rebuild** on the Flan extension in
Zed's Extensions view.

If compilation fails, open Zed's log (`zed: open log`) to inspect the builder
output.

## Layout

* `extension.toml`: Zed extension manifest (`schema_version = 1`).
* `languages/flan/config.toml`: file suffix (`flan`), comment tokens (`// `,
  `/* */`), 2-space `tab_size`, and auto-closing bracket definitions.
* `languages/flan/highlights.scm`: syntax highlighting queries.
* `languages/flan/brackets.scm`: bracket matching and rainbow-bracket exclusions
  for strings and templates.
* `languages/flan/indents.scm`: auto-indentation queries.
* `languages/flan/outline.scm`: symbol outline queries (classes, methods,
  constructors, functions, fields, top-level constants, and doc comments).
* `prepare-dev-extension.sh`: stages a self-contained local dev extension under
  `out/zed-flan/`.
