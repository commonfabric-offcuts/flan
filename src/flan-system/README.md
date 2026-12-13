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
  options which `core:options`' `parse()` takes, which `fvi` parses its
  arguments by.
* `ttyPolicy.flan` -- What `fvi` and `flan` decide about an output from the
  tty options and the facts about the output: whether it is treated as a
  terminal, its width, whether results are written as they are made, the
  color depth, and the color mode (and whether deciding it needs the
  terminal's background color, which the caller asks for).

The modules here are internal: each, <code><i>name</i>.flan</code>, is the
import source <code>sys:<i>name</i></code>, which only system Flan (the
programs here, which the implementation runs in vats of system Flan, and
the implementation itself) imports; no user program can (see "`sys:`" in
[`docs/manual/runtime/imports.md`](../../docs/manual/runtime/imports.md#sys)).
Those in `core/` are public: each,
<code>core/<i>name</i>.flan</code>, gives the import source
<code>core:<i>name</i></code> what it exports, which every vat's programs
may import, an API which user code can rely on, specified by the manual
(see "`core:`" in
[`docs/manual/runtime/imports.md`](../../docs/manual/runtime/imports.md#core)).
A source may also have built-in members, which the implementation provides
natively; its module's exports join them, and may not share a name with
one:

* `core/options.flan` -- `core:options`, the parsing of a command's
  arguments against a description of its options
  ([`docs/manual/runtime/options.md`](../../docs/manual/runtime/options.md)).
* `core/tty.flan` -- `core:tty`'s `resolvePalette` and `overlayPalette`,
  the resolving of a palette record's colors for a depth and the laying of
  one palette record over another
  ([`docs/manual/runtime/tty.md`](../../docs/manual/runtime/tty.md)),
  beside the source's built-in members, `defaultPalettes` and `modeOf`.

Beside the modules are the system **programs**, in `programs/`, each
<code>programs/<i>name</i>.flan</code>: the implementation's own programs,
which it runs in vats of their own (see [below](#programs)):

* `programs/fviMain.flan` -- `fvi`'s top level: given the run's options
  as data, it parses the user's program, makes and initializes its vat,
  reads the input, runs the program against each value, and reports what
  goes wrong, with the statuses `fvi` exits with.

## The module format

A module, internal or in `core/`, is a Flan module, as the manual's
"Modules" in `runtime/imports.md` describes one: a program whose top-level
`const`, function, and class statements written with `export` are what it
exports, and which has no result (no `=>` at its top level). The exports,
by name, are what a module in `core/` gives its source: what an `import`
binds, with the source's built-in members, if it has any.

```scala
import { tty } from core:

---
Whether a color is light.
---
export fn isLight(color) => tty.modeOf(color) == @light
```

A module names nothing from
outside itself but what it imports (a program's global environment binds
no names), and may import only from the built-in members of the `core:`
sources (`import { tty } from core:`, say; a module of a source with
built-in members reaches them by importing its own source), never from a
module in `core/` or from `sys:`, and is granted nothing, so its functions
are pure functions of their arguments, and a module needs no capabilities.
Loading a module which names anything else, or imports from another
source, is an error. A module does not use its intrinsics' `iota()` or
`exit`: it is prepared once for every vat, with the standard intrinsics,
which have neither. (What it makes as it runs, its functions and classes,
is the vat's own all the same.)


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
program (streams, say). A program may import from the `core:` sources, as
any program a vat runs may, and, as system Flan, from the `sys:` sources,
the internal modules; and it names nothing else from outside itself: it declares `main`, so a free name is an unbound variable.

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
module the first time a vat uses it (each vat evaluating its own, though
the module is parsed and prepared only once per process), and makes a
program's vat each time it runs the program; see "System Flan" in
[`docs/development/implementation-notes.md`](../../docs/development/implementation-notes.md#system-flan).

The conformance suite runs the internal modules' functions directly,
through each implementation's `flan`: a case's working directory holds a
copy of this directory, as `flan-system/` (see "The harness" in
[`conformance/README.md`](../../conformance/README.md#the-harness)). The
modules in `core/` are tested through their sources, which the cases
import, as any program does.
