JavaScript+WASM implementation of `fabrival` / `fvi`
====================================================

This includes:

* an implementation of the `fabrival` library for parsing, stringifying, and
  accessing `FabricValue` values.
* an implementation of the CLI tool `fvi`, as described in the top-level
  `README.md` for this project.

The implementation in this directory is built as JavaScript bindings to the WASM
library implemented in the sibling directory `fabrival-rust`.

As a standalone tool and library, it is built to be run using Node, though other
standalone JS runtimes may also work. It is also built to be run in a browser
environment.
