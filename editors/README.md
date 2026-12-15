Editor Support
==============

Editor integrations for Flan. Both directories follow the project's
[build philosophy](../docs/development/building.md#philosophy): the source tree
holds only hand-written files, and everything generated, staged, tested, or
installed into an editor lives under `out/`.

* [`tree-sitter-flan/`](./tree-sitter-flan/): Tree-sitter grammar, C external
  scanner, corpus tests, and queries (`highlights.scm`, `brackets.scm`,
  `indents.scm`, `outline.scm`) for Flan, usable by Zed and other Tree-sitter
  editors such as Neovim and Helix.
* [`zed/`](./zed/): Zed language configuration and staging script for installing
  the Flan highlighter locally via "Install Dev Extension".
