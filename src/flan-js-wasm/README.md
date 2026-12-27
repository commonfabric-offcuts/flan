JavaScript+WASM implementation of `flan` / `fvi`
================================================

This directory has no code yet. It is for:

* an implementation of the `flan` library for parsing, stringifying, and
  accessing `FabricValue` values.
* an implementation of the CLI tool `fvi`, as described in the manual
  (`docs/tools/fvi.md`).

The implementation is to be JavaScript bindings to the WASM library of the
sibling directory `flan-rust`, which is only a placeholder so far
(`flan-wasm/`).

As a standalone tool and library, it is to run using Node, though other
standalone JS runtimes may also work. It is also to run in a browser
environment.
