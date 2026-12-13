System Flan
===========

This directory holds **system Flan**: Flan source which is part of the
implementation itself, the same for every implementation (JavaScript, Rust,
and any other), and so kept here, beside `flan-js` and `flan-rust`,
rather than in either. Each file is one **module**,
<code><i>name</i>.flan</code>.

* `fviErrors.flan` -- `fvi`'s error messages: the one line it writes for
  an error the program raised as it ran (located in the program, after the
  input's source), for an error in reading the input, and for where in the
  program a span is; and the hint for an unbound `it` with `--no-read`.
* `fviOptions.flan` -- `fvi`'s command line as data: the description of its
  options which `sys:options`' `parse()` takes, which `fvi` parses its
  arguments by.
* `ttyPolicy.flan` -- What `fvi` and `flan` decide about an output from the
  tty options and the facts about the output: whether it is treated as a
  terminal, its width, whether results are written as they are made, the
  color depth, and the color mode (and whether deciding it needs the
  terminal's background color, which the caller asks for).

The modules here are internal: the implementation loads them, and no
program can import them. Those in `sys/` are public: each,
<code>sys/<i>name</i>.flan</code>, is the import source
<code>sys:<i>name</i></code>, which every vat's programs may import, an API
which user code can rely on, specified by the manual (see "`sys:`" in
[`docs/manual/runtime/imports.md`](../../docs/manual/runtime/imports.md#sys)):

* `sys/options.flan` -- `sys:options`, the parsing of a command's arguments
  against a description of its options
  ([`docs/manual/runtime/options.md`](../../docs/manual/runtime/options.md)).

Beside the modules are the system **programs**, in `programs/`, each
<code>programs/<i>name</i>.flan</code>: the implementation's own programs,
which it runs in vats of their own (see [below](#programs)). There are none
yet.

## The module format (interim)

A module, internal or in `sys/`, is a Flan program as `flan` runs one (a
block without its braces), whose result, its `=>` statement, is a record of
functions: the module's exports, by name. For a `sys:` module, that record
is the source's: what an `import` binds. A module names nothing from
outside itself but what it imports (a program's global environment binds
no names), and may import only from the `core:` sources (`import { tty }
from core:`, say), never from `sys:`, and is granted nothing, so its functions are pure
functions of their arguments, and a module needs no capabilities. Loading a
module which names anything else, or imports from another source, is an
error.

This format is a stepping stone: a module's form may change (an `export`
syntax, say), and its functions are written so that only how they are
loaded changes.

## Programs

A system program is an ordinary program, as `vats.make` takes one, which
declares <code>fn main(<i>grant</i>)</code> (see "Initialization and the
face" in
[`docs/manual/runtime/vats.md`](../../docs/manual/runtime/vats.md#initialization-and-the-face)).
The implementation makes a vat of it as `vats.make` makes one, initializes
it with a grant, which gives the program's face, and calls the face's
`run()`. The grant is a record of what the program may use, and the
program uses only what the grant passes: it holds the program's data, as
`options`, and whatever capabilities the implementation grants that
program (streams, say). A program may import from the `core:` and `sys:`
sources, as any program a vat runs may, and names nothing else from
outside itself: it declares `main`, so a free name is an unbound variable.

```scala
fn main(grant) {
  const options = grant[@options]

  class Face {
    public run() => options[@count] + 1
  }

  => new Face()
}
```

## How an implementation uses them

An implementation ships every module and program here with each of its
builds, and reads none of them from the file system as it runs. The
JavaScript implementation embeds their text when it is built, loads a
module the first time it is used (a `sys:` module, the first time each vat
imports it), and makes a program's vat each time it runs the program; see "System Flan" in
[`docs/development/implementation-notes.md`](../../docs/development/implementation-notes.md#system-flan).

The conformance suite runs the internal modules' functions directly,
through each implementation's `flan`: a case's working directory holds a
copy of this directory, as `flan-system/` (see "The harness" in
[`conformance/README.md`](../../conformance/README.md#the-harness)). The
`sys:` modules' cases import them, as any program does.
