Zed Extension for Flan
======================

A [Zed](https://zed.dev/) language extension providing syntax highlighting,
bracket matching, auto-indentation, and code outline navigation for `.flan`
files, powered by [`../tree-sitter-flan/`](../tree-sitter-flan/).

## Installing locally as a Dev Extension

Do **not** install `editors/zed/` directly as a Zed dev extension. In keeping
with the project's
[build philosophy](../../docs/development/building.md#philosophy), the source
tree contains only hand-written files (no generated parser and no
`extension.toml`), and pointing Zed at `editors/zed/` would also let Zed write
its compiled `grammars/` cache into the source tree. Always stage and install
from `out/zed-flan/` instead.

### Prerequisites

* `tree-sitter` CLI (and Node.js, to generate the parser into `out/`).
* `git` (for the local grammar snapshot that Zed fetches from).
* Zed (which downloads `wasi-sdk` automatically on first build if needed).

### Steps

1. Build the grammar and stage the dev extension into `out/zed-flan/`:

   ```sh
   editors/zed/prepare-dev-extension.sh
   ```

   Pass a path to `tree-sitter` as the first argument (or set `TREE_SITTER`)
   when the CLI is not on `PATH`. The script generates the parser under
   `out/tree-sitter-flan/`, creates a local Git snapshot under
   `out/zed-flan-grammar-repo/`, copies `config.toml` and the `.scm` queries
   from `editors/tree-sitter-flan/queries/` into `out/zed-flan/languages/flan/`,
   and writes `out/zed-flan/extension.toml`.

2. In Zed, open the Command Palette (`Cmd+Shift+P` on macOS) and run
   `zed: install dev extension` (or open the Extensions view and click
   **Install Dev Extension**).

3. Select the staged `out/zed-flan/` directory. Zed compiles the grammar to
   WebAssembly and activates highlighting for `.flan` files.

After editing the grammar or query files, re-run
`editors/zed/prepare-dev-extension.sh`, then click **Rebuild** on the Flan
extension in Zed's Extensions view.

If compilation fails, open Zed's log (`zed: open log`) to inspect the builder
output.

## Layout

* `languages/flan/config.toml`: file suffix (`flan`), comment tokens (`// `,
  `/* */`), 2-space `tab_size`, and auto-closing bracket definitions.
* `prepare-dev-extension.sh`: builds the grammar and stages a self-contained
  local dev extension (including `extension.toml` and the queries from
  `../tree-sitter-flan/queries/`) under `out/zed-flan/`.
