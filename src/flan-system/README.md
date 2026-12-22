System Flan
===========

This directory holds **system Flan**: Flan source which is part of the
implementation itself, the same for every implementation (JavaScript, Rust,
and any other), and so kept here, beside `flan-js` and `flan-rust`,
rather than in either. Each file is one **module**,
<code><i>name</i>.flan</code>.

The doc comments of these files are also the **reference** to the namespaces
which a Flan program imports from, which has a page for each source with a
module, a [skeleton](#skeletons), or both. It is read on the
[site](https://commonfabric-offcuts.github.io/flan/core/), in a local build
of the site with `scripts/dev-build-site` (see
[building](../../docs/development/building.md#building-the-manual-as-a-site)),
or here, since the files have the same text. The [Flan coding
guidelines](../../docs/development/coding-guidelines/flan.md) have the rules for
writing it.

* `fviErrors.flan` -- `fvi`'s error messages: the one line it writes for
  an error the program raised as it ran (located in the program, after the
  input's source), for an error in reading the input, and for where in the
  program a span is; and the hint for an unbound `it` with `--no-read`.
* `fviOptions.flan` -- `fvi`'s command line as data: the description of its
  options which `core:options`' `parse()` takes, which `fvi` parses its
  arguments by.
* `moduleErrors.flan` -- The errors a module throws for its caller:
  `raise()`, which throws a problem located at the call into the module
  which calls it, as a built-in function's error is located at its call;
  the modules in `core/` throw their problems with it.
* `ttyPolicy.flan` -- What `fvi` and `flan` decide about an output from the
  tty options and the facts about the output: whether it is treated as a
  terminal, its width, whether results are written as they are made, the
  color depth, and the color mode (and whether deciding it needs the
  terminal's background color, which the caller asks for).

The modules here are internal: each, <code><i>name</i>.flan</code>, is the
import source <code>sys:<i>name</i></code>, which only system Flan imports
(the modules here, those in `core/` included; the programs, which the
implementation runs in vats of system Flan; and the implementation
itself); no user program can (see "`sys:`" in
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

In `skeletons/` are files which are written as modules are, but are for the docs
alone, and never run (see [below](#skeletons)).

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

* args:
  * color: The color, an RGB value, as `modeOf()` takes it.
* returns: Whether it is.
---
export fn isLight(color :: String) :: Boolean => tty.modeOf(color) == @light
```

A module names nothing from outside itself but what it imports (a
program's global environment binds no names), and is granted nothing, so
its functions are pure functions of their arguments, and a module needs no
capabilities. It may import from every `core:` source and every `sys:`
one, in any vat: their built-in members, and what the other modules
export. A module of a source with built-in members reaches them by
importing its own source (`import { tty } from core:`, say), which gives it
those alone, not its own exports. A module whose import names what another
module exports is evaluated after that one, which a vat evaluates once, the
first time a program or a module needs it; the imports of modules may not
form a cycle (a module importing from one which imports from it, say).
Loading a module which names anything else, imports from another source,
or is in a cycle of imports, is an error. A module does not use its
intrinsics' `iota()` or `exit`: it is prepared once for every vat, with
the standard intrinsics, which have neither. (What it makes as it runs,
its functions and classes, is the vat's own all the same.)

## Skeletons

Most `core:` sources are built in, and so have no Flan which the reference could
take their docs from. A **skeleton**,
<code>skeletons/core/<i>name</i>.flan</code>, declares the built-in members of
the source <code>core:<i>name</i></code>, with their doc comments, for the
reference alone. It is not code which runs: no build holds it, nothing can
import it, and each function's body, and each constant's value, is a `throw`
which stands in for what the implementation has. The docs lint checks it against
the JavaScript implementation. Its form is in the [Flan coding
guidelines](../../docs/development/coding-guidelines/flan.md#skeletons).

* `skeletons/core/dataFormats.flan` -- `core:dataFormats`, the data formats, whose
  classes are in `core:base`
  ([`docs/manual/runtime/data-formats.md`](../../docs/manual/runtime/data-formats.md)).
* `skeletons/core/errors.flan` -- `core:errors`, the rendering of the parts of
  an error as text
  ([`docs/manual/runtime/errors.md`](../../docs/manual/runtime/errors.md)).
* `skeletons/core/base.flan` -- `core:base`, the built-in classes
  ([`src/flan-system/skeletons/core/base/Class.flan`](./skeletons/core/base/Class.flan)). Each
  class has a file of its own, <code>skeletons/core/base/<i>Name</i>.flan</code>.
* `skeletons/core/guards.flan` -- `core:guards`, the constructors of guards
  ([`docs/manual/runtime/guards.md`](../../docs/manual/runtime/guards.md)).
* `skeletons/core/implementation.flan` -- `core:implementation`, the
  implementation's build and its limits
  ([`docs/manual/runtime/implementation.md`](../../docs/manual/runtime/implementation.md)).
* `skeletons/core/intrinsics.flan` -- `core:intrinsics`, the standard set of
  intrinsics
  ([`docs/manual/runtime/intrinsics.md`](../../docs/manual/runtime/intrinsics.md)).
* `skeletons/core/tty.flan` -- `core:tty`'s built-in members, `defaultPalettes`
  and `modeOf`, beside the module `core/tty.flan`, which has the rest.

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
fn main(grant :: Record) :: Object {
  const options = grant[@options]

  class Face {
    public run() :: Int => options[@count] + 1
  }

  return new Face()
}
```

## How an implementation uses them

An implementation ships every module and program here, but no skeleton, with
each of its builds, and reads none of them from the file system as it runs. The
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
