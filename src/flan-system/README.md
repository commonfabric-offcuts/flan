System Flan
===========

This directory holds **system Flan**: Flan source which is part of the
implementation itself, the same for every implementation (JavaScript, Rust,
and any other), and so kept here, beside `flan-js` and `flan-rust`,
rather than in either. Each file is one **module**, `<name>.flan`.

* `ttyPolicy.flan` -- What `fvi` and `flan` decide about an output from the
  tty options and the facts about the output: whether it is treated as a
  terminal, its width, whether results are written as they are made, the
  color depth, and the color mode (and whether deciding it needs the
  terminal's background color, which the caller asks for).

## The module format (interim)

A module is a Flan program as `flan` runs one (a block without its braces),
whose result, its `=>` statement, is a record of functions: the module's
exports, by name. A module names nothing from outside itself but the
intrinsics and what it imports: it uses none of the global environment (no
`stdout`, `core`, `env`, `terminal`, or the like), and may import only from
the `core:` sources (`import { tty } from core:`, say), never from `cap:`, so
its functions are pure functions of their arguments, and a module needs no
capabilities. Loading a module which names anything else, or imports from
another source, is an error.

This format is a stepping stone. Programs can `import`, but no source serves
these modules yet; when one does, a module's exports will be what an `import`
binds, and its form may change (an `export` syntax, say); its functions are
written so that only how they are loaded changes.

## How an implementation uses them

An implementation ships every module here with each of its builds, and
reads none of them from the file system as it runs. The JavaScript
implementation embeds their text when it is built and loads a module the
first time it is used; see "System Flan" in
[`docs/development/implementation-notes.md`](../../docs/development/implementation-notes.md#system-flan).

The conformance suite runs the modules' functions directly, through each
implementation's `flan`: a case's working directory holds a copy of this
directory, as `flan-system/` (see "The harness" in
[`conformance/README.md`](../../conformance/README.md#the-harness)).
