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

* `fviErrors.flan` -- `fvi`'s error messages: the one line it writes for an
  error the program raised at run time (located in the program, after the
  input's source), for an error in reading the input, and for where in the
  program a span is; and the hint for an unbound `it` with `--no-read`.
* `fviFormats.flan` -- The values of `fvi`'s `--read-format`,
  `--write-format`, and `--arg-format`, read into what `fvi` does with them.
* `fviOptions.flan` -- `fvi`'s command line: the description of its options, the
  reading of its arguments by that description, except for what needs a file,
  and the usage summary.
* `moduleErrors.flan` -- The quoting of a string in the text of a problem, and
  of a message, the message of a problem where a file is already named, and the
  finding of the unknown keys of a record of options, for the modules in `core/`
  and `sys:`.
* `syntaxRecovery.flan` -- What `flan --check` does after a syntax error, to
  find others in the same text: what part of the text to leave out, for the
  parser to go on, and which errors only follow from another.
* `ttyOptions.flan` -- The `--tty` option of `fvi` and `flan`: the check of its
  record, with the messages about what is wrong with it, and the choice of a
  palette from it and the facts about an output.
* `ttyPolicy.flan` -- What `fvi` and `flan` decide about an output from the
  tty options and the facts about the output: whether it is treated as a
  terminal, its width, whether results are written as they are made, the
  color depth, and the color mode (and whether deciding it needs the
  terminal's background color, which the caller asks for).
* `vatFiles.flan` -- Giving a vat its code from files, for `vats.make()` of a
  path: how the names of a project's modules map to the paths of files, and what
  is wrong with those, in the words of `flan`.

The modules here are internal: each, <code><i>name</i>.flan</code>, is the
import source <code>sys:<i>name</i></code>, which only system Flan imports
(the modules here, those in `core/` included; the programs, which the
implementation runs in vats of system Flan; and the implementation
itself); no user program can (see "`sys:`" in
[`docs/flan/imports.md`](../../docs/flan/imports.md#sys)).
Those in `core/` are public: each,
<code>core/<i>name</i>.flan</code>, gives the import source
<code>core:<i>name</i></code> what it exports, which every vat's programs
may import, an API which user code can rely on (see "`core:`" in
[`docs/flan/imports.md`](../../docs/flan/imports.md#core)).
A source may also have built-in members, which the implementation provides
natively; its module's exports join them, and may not share a name with
one:

* `core/options.flan` -- `core:options`, the parsing of a command's arguments
  against a description of its options.
* `core/tty.flan` -- `core:tty`'s `resolvePalette` and `overlayPalette`, the
  resolving of a palette record's colors for a depth and the laying of one
  palette record over another, beside the source's built-in members,
  `defaultPalettes` and `modeOf`.

Beside the modules are the system **programs**, in `programs/`, each
<code>programs/<i>name</i>.flan</code>: the implementation's own programs,
which it runs in vats of their own (see [below](#programs)):

* `programs/fviMain.flan` -- `fvi`: it reads the command line, parses the
  user's program, makes its vat, opens the result file and decides how the
  results are written, initializes the vat, reads the input, runs the program
  against each value, and reports what goes wrong, with the statuses `fvi`
  exits with. What it needs of the implementation is
  [below](#what-a-host-does-for-fvimain).

In `skeletons/` are files which are written as modules are, but are only for the
docs, and never run (see [below](#skeletons)).

## The module format

A module, internal or in `core/`, is a Flan module, as the manual's
["Modules"](../../docs/flan/imports.md#modules) describes one: a program whose
top-level `const`, function, and class statements written with `export` are what
it exports, and which has no result (no `=>` at its top level). The exports, by
name, are what a module in `core/` gives its source: what an `import` binds,
with the source's built-in members, if it has any.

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
capabilities (but for `vatFiles`, whose function uses the ones which it is
given). It may import from every `core:` source and every `sys:`
one, in any vat: their built-in members, and what the other modules
export. A module of a source with built-in members reaches them by importing its
own source (`import { tty } from core:`, say), which gives it only those, not
its own exports. If a module imports what another module exports, the other
module is evaluated first. A vat evaluates each module once, the first time a
program or a module needs it. The imports of modules may not form a cycle (a
module importing from one which imports from it, say). Loading a module which
names anything else, imports from another source, or is in a cycle of imports,
is an error. A module does not use its intrinsics' `iota()` or `exit`: it is
prepared once for every vat, with the standard intrinsics, which have neither.
(Even so, what a module makes when a vat evaluates it, such as its functions and
classes, is that vat's own.)

## Skeletons

Most `core:` sources are built in, and so have no Flan which the reference could
take their docs from. A **skeleton**,
<code>skeletons/core/<i>name</i>.flan</code>, declares the built-in members of
the source <code>core:<i>name</i></code>, with their doc comments, only for the
reference. It is not code which runs: no build holds it, nothing can import it,
and each function's body, and each constant's value, is a `throw` which stands
in for what the implementation has. The docs lint checks it against the
JavaScript implementation. Its form is in the [Flan coding
guidelines](../../docs/development/coding-guidelines/flan.md#skeletons).

* `skeletons/core/dataFormats.flan` -- `core:dataFormats`, the data formats,
  whose classes are in `core:base`.
* `skeletons/core/errors.flan` -- `core:errors`, the rendering of the parts of
  an error as text.
* `skeletons/core/base.flan` -- `core:base`, the built-in classes. Each class
  has a file of its own, <code>skeletons/core/base/<i>Name</i>.flan</code>.
* `skeletons/core/guards.flan` -- `core:guards`, the constructors of guards.
* `skeletons/core/implementation.flan` -- `core:implementation`, the
  implementation's build and its limits.
* `skeletons/core/intrinsics.flan` -- `core:intrinsics`, the standard set of
  intrinsics.
* `skeletons/core/tty.flan` -- `core:tty`'s built-in members, `defaultPalettes`
  and `modeOf`, beside the module `core/tty.flan`, which has the rest.

## Programs

A system program is an ordinary program, as `vats.make` takes one, which
declares <code>fn main(<i>grant</i>)</code> (see "Initialization and the
face" in
[`docs/flan/vats.md`](../../docs/flan/vats.md#initialization-and-the-face)).
The implementation makes a vat of it as `vats.make` makes one, initializes
it with a grant, which gives the program's face, and calls the face's
`run()`. The grant is a record of what the program may use, and the
program uses only what the grant passes: it holds the program's data, if it
has any, as `options`, and whatever capabilities the implementation grants that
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

## What a host does for `fviMain`

`programs/fviMain.flan` is all of `fvi` except what only an implementation can
do. This section states what that is: what a **host**, the native part of an
implementation's `fvi`, gives the program, does while it runs, and does after
it. Two hosts which do all of it behave alike for a user. The manual states what
`fvi` as a whole does (its pages on [`fvi`](../../docs/tools/fvi.md) and
[terminal output](../../docs/tools/terminal-output.md)).

A host neither reads the command line nor writes any message of its own, except
the two which are stated here.

### The run

1. The host makes the grant (below).
2. It makes a vat of system Flan of the program, as [above](#programs), calls
   the vat's `init` with one argument, the grant, and calls `run()`, with no
   arguments, on the face which that gives.
3. When that call is over, however it ended, it ends the run (see [the end of
   the run](#the-end-of-the-run)).

On the stack, the host's own frames and those of `fviMain` are below the user's
program. Even so, the user's program must have the whole recursion depth which
the [limits](../../docs/limits.md#recursion-depth) guarantee.

### The grant

A record of exactly the entries in these two lists. All of them are always
there. There may be no others: an object which `fviMain` passes on takes one of
the identities of the user's vat, whose numbers a program can see
(`intrinsics.iota()`, written in the `debug` format).

`fviMain` passes these on to the user's program. Each is as the manual specifies
it, and as `flan` grants it.

* `argv`: the raw arguments, the program as the host names it first, and then
  every argument. This is the only way the command line reaches `fviMain`.
* `env`: the environment variables. How they and `argv` are made from bytes is
  in [the grant](../../docs/flan/grant.md#from-the-command-line).
* `stdin`, `stdout`, `stderr`: the standard streams, whose `isTerminal` and
  `columns` are the facts about each, whatever the command line says.
* `fileSystem`, `terminal`, `debugger`.

`fviMain` makes `args` itself, and passes that on too. It does not pass on
these:

* `vats`, as the manual specifies it. The vats it makes are of ordinary Flan,
  not of system Flan.
* `openResultFile`, `setStreamDefaults`, `noteContext`, `endPartialLine`: the
  host's functions, each of which takes only positional arguments.

#### `openResultFile(path, append, notTerminal)`

Opens where the results go, and gives an `OutputStream` which writes there.

* `path :: String`. `-` is the standard output. Anything else is a file's path,
  and so `./-` is a file named `-`.
* `append :: Boolean`. A file is created if it is not there. Otherwise, if this
  is `false`, it is emptied as it is opened, and if it is `true`, every write
  goes to wherever its end is at that time. It has no effect for `-`.
* `notTerminal :: Boolean`. Whether to treat every output of the run as not a
  terminal, whatever it is (`--tty=none`).

A file which cannot be opened is the error `IoFailed`, just as from
`fileSystem.openWrite()`. `fviMain` calls this once at most, before the user's
program runs, and exits if it fails. It does not call it at all for `--help`,
`--version`, or a mistake found before then.

The stream:

* Its `isTerminal` is whether what it writes to really is a terminal, even if
  that is a file (`/dev/tty`), unlike that of a stream which `fileSystem` opens.
  Its `columns` is that terminal's width, if it reports one. With `notTerminal`,
  they are `false` and `void`.
* In messages, it is named `stdout` for `-`, and otherwise the path, as given:
  ``Cannot write to `out.txt`: ENOSPC.``
* For `-`, it is another stream than `stdout`, and what is written to the two
  comes out in the order it was written. Closing it leaves `stdout` open. But
  once `stdout` is closed, it is closed too (see [a standard stream which the
  program closes](#a-standard-stream-which-the-program-closes)).
* It has no style of its own: a value written with no `palette:` is plain, and
  one with no `width:` is not laid out. (`fviMain` always gives a `width:`.)

#### `setStreamDefaults(stdout, stderr)`

Sets how a value is printed to each standard stream where the program does not
specify it. `fviMain` calls it once at most, before the user's program runs.
Until then, a value would be plain, and not laid out.

Each argument is a record:

* `width`: an `Int`, a number of columns, or `@none`, for no limit.
* `palettes`: absent, if the stream is not colored. Otherwise a record of one or
  two palettes, each under its color mode, `light` or `dark`. A palette is a
  record as a format's `write()` takes for `palette:`, each color in it being
  one color.

They apply to a value written to that stream, in whatever vat, by a data
format's `write()` or by `debugger`'s `inspectTo()` and `format`, and to nothing
else: not to `printStr()`, and not to the result file, which is another stream,
even for `-`.

* A value written with no `width:` has the stream's `width`.
* One written with no `palette:` has the stream's palette, if it has one. Each
  of the two is filled in by itself.
* If `palettes` has two, which one is the stream's depends on the terminal's
  background. The host asks the terminal, as `terminal.queryBackground()` does,
  when a value first needs one of the two. The palette is that of the mode which
  `core:tty`'s `modeOf()` gives for the answer, or `light` if there is none. It
  asks once in a run at most, and the answer holds for both streams. What the
  program asks of `terminal` itself does not affect this. With one palette, the
  host asks nothing.
* If the width which the value ends up with is unlimited, whoever gave it, the
  stream's palette is used without its `border`. (A border in a palette which
  the program itself gives is an error there, as always.)

#### `noteContext(subject, status)`

Sets how the host reports an error which ends the run and which `fviMain` cannot
report (see [below](#an-error-which-fvimain-cannot-report)). `subject` is a
`String`, possibly empty, already as a message shows it, and `status` is an
`Int`. Each call replaces the values which the one before it set. Before the
first call, they are `""` and `2`.

#### `endPartialLine()`

Makes sure that the error message which `fviMain` is about to write starts on a
line of its own at a terminal.

The host remembers the last text, or bytes, which the run wrote to a terminal
through `stdout`, `stderr`, or the result file, whoever wrote it. Writing
nothing (`""`) does not count. Nor does writing to an output which is not a
terminal, or to a file which `fileSystem` opened. If what it remembers does not
end with a newline (`U+000A`), this writes one to the same place, and otherwise
nothing. If `openResultFile` was given `true` for `notTerminal`, or has not been
called, or if the program has closed `stderr`, so that there is to be no
message, this does nothing. If the writing fails, the host goes on remembering
what it did, so that another call tries again.

### The output

What is written to the standard output, the standard error, and the result file
goes out by these rules, whichever stream object, in whichever vat, it is
written to.

#### What is held back

The host may hold back the text for one output, to write it in batches. That is
the standard output, until `openResultFile` opens a file, and then that file, in
place of it. All else is written at once: the standard error, always; the
standard output, while the results go to a file; and a file which `fileSystem`
opened.

What is held is written out:

* Before each time the host asks the system for more of `stdin`, or of a file
  opened to read, whether `fviMain` reads it or the user's program. So a prompt
  comes out before the wait for its answer, and each result before the wait for
  more input.
* Before a write to the standard output or the standard error, where that is not
  the output held.
* Before bytes are written to the held output (`writeBytes()`). The bytes are
  then written at once.
* When there is a lot of it. How much is not specified. 64 KiB is about right.
* At the end of the run.

It is not written out before a write to a file which `fileSystem` opened, nor
before the terminal is asked for its background.

Each piece of text is added as a whole to what is held, so that a batch never
ends partway through one. A result which is not written incrementally is one
piece.

#### A write which fails

* It is the error `IoFailed`, whose `operation` is `@write`, with the name of
  the output (an `objectName`, `@stdout` or `@stderr`) or its `path`, and the
  host's error code.
* It arises at the call which found it. That may be a later one than wrote the
  text: a read, or a write to another output, whose writing out of what was held
  fails. That read or write is then not done. A program can catch the error, and
  go on.
* Held text whose writing failed is dropped, and not tried again. So if
  `fviMain` can't write an error message for that reason, it writes the message
  again, and then one for the failure, and exits with the status `1`.

#### A reader which has gone

A write to the standard output or the standard error which finds its reader gone
(`EPIPE`) ends the process at once, with status `141` and no message. No more
Flan runs, no `catch` or `finally` included, and [the end of the
run](#the-end-of-the-run) is not done.

There is one exception. If the text was held, and was being written out because
something was to be written to the other of the two standard streams, that is
written first, as far as it can be.

For a result file, or a file which `fileSystem` opened, a reader's going away is
a failure like any other.

#### A standard stream which the program closes

`stdout.close()` and `stderr.close()`, in whatever vat, close the stream for the
host too. Closing one writes nothing and drops nothing: what was held is written
out when it would have been.

* **`stdout`.** A result file which is the standard output is closed from then
  on. A write to it is the error `StreamClosed`, as a write to `stdout` is, and
  is named `stdout` in the message: ``Cannot write to `stdout`: it is closed.``
  A result file which is another file is not affected, even if its path is
  `/dev/stdout`.
* **`stderr`.** The host writes nothing to the standard error from then on: not
  the message of an error which `fviMain` cannot report, and not that of a
  failure to write out what is held at the end. The status is what it would have
  been. (`fviMain`, whose `stderr` is the same stream, does the same with its
  messages.)

### The end of the run

When `run()` is over, the host does these in order.

1. **It settles the status:**
   * If the program ended by its `exit`, that status.
   * If `run()` returned, `0`.
   * Otherwise the host reports the error, as below, and the status is the one
     last given to `noteContext`.
2. **It ends the vat.** So the vat of the user's program ends too, and every
   file which `fileSystem` opened is closed.
3. **It writes out what is held.** If that finds the reader gone, the status is
   `141`, as above. If it fails otherwise, the host writes to the standard error
   ``Cannot write to `<name>`: <code>.``, and the status is `1`, even if the
   program gave another.
4. **It closes the result file,** if it is a file.
5. **It reports each file which couldn't be closed,** as it ended the vat or
   after, or before then if no call raised the failure. Each is a line on the
   standard error, ``Cannot close `<path>`: <code>.``, in the order in which the
   files were closed. The status is then `1`.
6. **It closes the standard output, and then the standard error.** If the first
   can't be closed, the host writes ``Cannot close `stdout`: <code>.``, and if
   either can't, the status is `1`. It is no failure if the stream was never open
   (`EBADF`), and nothing was written to it.
7. **It exits** with the status.

A message which the host cannot write, here or below, is left unwritten, and the
status is `1`, or `141` if the reader has gone.

#### An error which `fviMain` cannot report

Some errors cannot be caught in the vat they arise in: a failure of the engine,
such as running out of stack, and going past a limit, such as text which is too
long. One in the user's program ends only that program's vat, and `fviMain`
reports it. But `fviMain` itself parses the user's program and the arguments,
and reads the input, and so one may end its own vat. The host also reports an
error which `run()` raises, such as a failure to write a message.

The host does what `endPartialLine()` does, and then writes one line to the
standard error. If an error ended the vat, the line reports that error, and not
that the vat ended.

* For a syntax error (text nested too deep, say), it is the error's message,
  which begins with its location: ``(stdin):1:513: Nesting too deep: more than
  512 levels.``
* For any other error, it is the message of the error's problem, after the
  subject and `: ` if the subject is not empty: ``in.txt: Text too long: more
  than <n> UTF-16 code units.``, or `The engine failed: the stack overflowed.`
  There is no location, since it would be one in system Flan.

If writing out what is held before that line fails, other than by finding the
reader gone, the host still writes the line. Then it reports the failure, as at
the end of the run, and the status is `1`.

### What `fviMain` does with these

* It asks the terminal for its background itself, for the results, with
  `terminal.queryBackground()`. If it does, it gives `setStreamDefaults` one
  palette for each colored stream, and so the terminal is not asked again.
* It calls `noteContext` before each thing which may end its vat, with the
  status `2` until the user's program is about to run, and `1` from then on.
* It exits with `exit` for every error which it reports, with its status, and
  for the user's program's own `exit`.

## How an implementation uses them

An implementation ships every module and program here, but no skeleton, with
each of its builds, and reads none of them from the file system at run time. The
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
