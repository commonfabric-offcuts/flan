Runtime library: making vats
============================

`vats` is the capability to make [vats](./README.md#vats): to run another
program in a vat of its own, with its own identities and only the
capabilities it is granted, and to call it. It is the [`object`](./object.md)
[`cap:`](./imports.md#cap) holds as `vats` where the evaluating context
grants it: [`flan`](../flan-cmd/README.md) does, and `fvi` does not. A
program which is not granted it cannot make vats.

A vat made this way is one program, fixed when the vat is made. Making it
runs none of the program's code. Initializing it, `vat.init(...)`, once,
runs the program's initialization, which gives the vat's **run function**.
Running the vat, `vat.run(...)`, calls its run function, its arguments and
result crossing between the vats ([below](#what-crosses)); the state a
program keeps between runs lives in its run function's closure, inside the
vat. A vat is initialized before it is run:
`run` before `init` is an error, as is a second `init`.

```
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("let n = 0\nfn main(k) { n += k; return n }"))
v.init()
=> [v.run(1), v.run(2), v.run(10)]'
[
  1,
  3,
  13
]
```

## Initialization and the run function

What `init` and `run` do depends on the program's kind:

* A program which declares a function `main` at its top level has its
  other top-level code run by `vat.init()`, and `main` called by each
  `vat.run(...)`, with its arguments (keyword arguments included), giving
  its result. If the program also declares a function `init`, then
  `vat.init(...)` calls it with its arguments (keyword arguments
  included), after the rest of the top-level code; without one,
  `vat.init()` takes no arguments. A program which declares `main` has no
  `=>` result of its own.
* A top-level program (one parsed with `form: @topLevel`, as `fvi` runs
  one) runs as a **state machine**: see [below](#top-level-programs).
* Any other program has nothing for `vat.init()` to do, and has its body
  run by each `vat.run()`, which takes no arguments and gives the body's
  result.

A program is made into the form a vat runs by
[desugaring](../flan/desugaring.md): its body becomes a function, the
**init function**, which `vat.init(...)` calls, and which gives the run
function.

### Top-level programs

A top-level program is a sequence of statements, each of whose values is a
result, run against a value (bound under the name `item:` gives, when the
program is parsed) or against none. In a vat, it runs as a state machine,
one result at a time:

* `vat.run(value)` starts a new run of the program, with `value` bound,
  and gives the run's first result. A run in progress is dropped.
* `vat.run()` gives the run's next result.
* Either gives `void` once the run is exhausted: a statement which produces
  `void` gives no result, so `void` never stands for one.

The statements run one at a time, in order, as far as the next result
takes. The emit function, `#ident("emit result")`, gives a result from
anywhere, such as a nested function or a loop; a run gives its results in
the order given. A program parsed without `item:` runs against no value:
it has one run, which the first `vat.run()` starts and the later ones
continue, and `vat.run(value)` is an error.

An error which a statement raises and does not catch ends the run: the run
first gives the results it has, then raises the error (catchable, as any
error of a vat's), and after that is exhausted. The vat lives on, and the
next `vat.run(value)` starts a new run. `vat.init()` takes no arguments.

The functions which make the program a state machine are not the
program's, and take none of the program's sequence numbers (see
[desugaring](../flan/desugaring.md#programs-and-imports)): the `iota`s and
objects a run makes are numbered as they are when the program runs as
written. [`fvi`](../fvi/README.md#expressions) runs its program this way, in
a vat of its own.

```
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("it + 1; void; it * 10", form: @topLevel, item: @it))
v.init()
=> [v.run(5), v.run(), v.run() ?? @done, v.run(7)]'
[
  6,
  50,
  @done,
  8
]
```

## Methods

Besides [an object's](./object.md#methods), `vats` has one:

* `.make(program :: Pickle, cap: ?cap :: Record) :: Vat` -- Makes a vat of
  a program: its AST, a `Program` (as
  [`dataFormats.flanCode`](./data-formats.md#reading-flan-code)'s `parse`
  or `read` gives one, or one from data, which is checked as text is).
  `cap` is what the vat's `cap:` is granted, as below; without it, nothing
  but the vat's own `iota`. A program which is not one, an unbound variable
  in it, and an import of what is not there (such as a name its `cap:` is
  not granted) are runtime errors of the call, which the caller can catch.
  The last two are located in the given program, not the caller's, by the
  fact `span` of their problems (see
  [`UnboundVariable`](../flan/errors.md#unboundvariable) and
  [`ImportNoName`](../flan/errors.md#importnoname) and its kin), a record
  as a stack frame's `span` is, which `core:errors`' `locationOf()` gives
  by lines and columns with the program's text (as below).

```
$ flan --eval 'const text = "fn main() => 1\nfn f() => zork"
=> try { vats.make(dataFormats.flanCode.parse(text)) } catch (e) { => [errors.messageOf(e), errors.locationOf(e.problem.payload[@span], text)] }'
[
  "Unbound variable: `zork`.",
  "text:2:11-14"
]
```

A made vat is an object of the class `Vat`. Its main methods are `init`
and `run`; the others are for its **controller**, the program holding it:

* `.init(...args :: [...Any]) :: void` -- Initializes the vat: calls its
  init function with the arguments (keyword arguments included), as
  [above](#initialization-and-the-run-function). It is called once, before
  any `run`; a second call is the error `VatAlreadyInitialized`. An error
  which the initialization raises reaches the caller, and ends the vat (it
  is in no state to run), with the problem `VatInitFailed`.
* `.run(...args :: [...Any]) :: Any | void` -- Calls the vat's run
  function with the arguments (keyword arguments included), and gives its
  result. Before `init`, it is the error `VatNotInitialized`.
* `.ended :: Boolean` -- Whether the vat has ended.
* `.endReason :: Pickle | void` -- The problem which ended the vat (see
  [errors](#errors)), or `void` while it has not ended. It is data, so it
  may be passed on, to another vat included.
* `.end() :: void` -- Ends the vat, if it has not ended, with the problem
  `EndedByController`: no more of its program runs, and it releases what
  it holds, as an ending of any kind does (see [ending](#ending)). Every
  later call of `init` or `run` raises `VatEnded`. On a vat which has
  ended, it does nothing, and the end reason stays what it was.
* `.children :: [...Vat]` -- The vats this vat made, in the order made,
  ended ones included, each a `Vat` of the controller's own (the same
  object for a child each time), as callable and controllable as this one.
  Through them the controller reaches the whole tree of vats beneath it,
  whatever state each is in, much as a POSIX process manages its children.
  A vat granted no `vats` has none. A child stays listed until the
  controller reaps it.
* `.reap(child :: Vat) :: void` -- Drops an ended child from `.children`,
  and with it everything beneath it, as a POSIX process reaps a child. It is
  the only way one is dropped. The child must be one of `.children`, else
  `NotAChildVat` (so reaping one twice is that error), and must have ended,
  else `VatNotEnded`: a controller ends a child first, keeping ending and
  reaping two acts. The `Vat` given still answers as an ended vat.

```
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("fn main(x) => x"))
v.init()
const before = [v.ended, v.run(5)]
v.end()
=> [before, v.ended, v.endReason]'
[
  [
    false,
    5
  ],
  true,
  #core.problem.EndedByController@1 {}
]
```

## What a vat is granted

The record `cap` gives what the new vat's `cap:` holds, from what the
making program holds, each under the name given. `fileSystem` and `vats`,
under those names, are of the vat's own making: a `fileSystem` which opens
files with the same host facility, the streams it opens being the new
vat's objects; and a `vats` which makes vats, its children. Everything
else crosses into the new vat as values cross between vats
([below](#what-crosses)): data as it is, and an object as a forwarder. A
vat's exit breaker is not granted: every vat has its own, in its
intrinsics, `intrinsics.exit`, which ends that vat.

## What crosses

Values cross between vats in both directions: the arguments of a call (of
`init` or `run`, or of a forwarder) and its result, and what a vat is
granted. An object or `iota` of one vat is never one of another's; what
stands for it there is the receiving vat's own:

* **Data** crosses as it is.
* **A built-in capability object** is made again in the receiving vat:
  an object of the same class, bound to the same thing outside the vats.
  A stream a file system opened is another stream of the same file, a
  `fileSystem` or `vats` the vat's own where it has one (else another,
  over the same host facility), and a terminal object another reaching the
  same terminal. The one of each kind with a fixed sequence number (such
  as `terminal`'s) keeps that number where the receiving vat has no other
  with it, and any other takes a fresh number of the vat's own. An input
  stream made again reads from the same source as the original, each with
  a buffer of its own, so which bytes each one's reads get is not
  specified. That sharing is for now, and meant to go: once cross-vat calls
  are messages, a stream made again is to read through the vat holding the
  original.
* **The standard streams**, `stdin`, `stdout`, and `stderr`, cross as
  themselves: the one sharing of an object between vats, also for now, and
  meant to go in the same way. So `stdin`'s reads in either vat take from
  the one stream (and its closing closes it for both), and the stream is
  the same object, `==` in both, with the same sequence number (`-5`, `-2`,
  and `-3`).
* **A built-in every vat shares** (a built-in class, a function of
  `core:tty` or `core:errors`) crosses as itself: it is the same in every
  vat already. The intrinsics object is not one: each vat has its own,
  whose `iota()` makes that vat's `iota`s, so it crosses as any other
  object does.
* **Any other object**, such as a function, an object of a class a program
  defines, or a breaker (an exit breaker among them), crosses as a
  **forwarder**: an object of the receiving
  vat, of the class `Forwarder`, whose `iota` is a fresh one of that vat's
  own, named as the object's is. It answers the methods every object has
  itself (`iota`, `class`, `==`, and the rest), and every other method
  call, a call of it included, is a **cross-vat call**: the object's method,
  called in the object's own vat, synchronously, its arguments crossing
  into that vat and its result back, as here. An `iota` the method makes is
  of the object's vat.
* **Any other `iota`** crosses as a stand-in: an `iota` of the receiving
  vat's own, named as the original is.

One object (or `iota`) crossing into a vat twice is the one forwarder (or
stand-in) there both times, so `==` holds; one crossing back into its own
vat is itself again; and one passed on to a third vat stands there for the
original, not for the forwarder. Within a vat, no two `iota`s have the
same number.

```
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("fn main(f) => [f(20), f.class.name]"))
v.init()
fn twice(x) => x * 2
=> v.run(twice)'
[
  40,
  @Forwarder
]
```

An error a cross-vat call raises is made again in the calling vat, as a
vat's own call's errors are ([below](#errors)), and one which ends the
object's vat ends it: the call, and every later one into that vat, raises
`VatEnded`. A cross-vat call may call back into the vat it came from,
nesting as calls do. An exit breaker passed to another vat is a forwarder
there: a vat which passes its own `exit` lets the receiver end it, and a
`break` through the forwarder ends the vat whose `exit` it is.

## Errors

* An error which the vat's program raises and does not catch ends the call:
  it is made again as an `Error` of the calling vat, of the same problem
  and stack (and cause), which the calling program can catch. The vat lives
  on, unless the call was `init`: a vat whose initialization did not
  complete ends, with the problem `VatInitFailed`.
* The vat itself **ends** when its program calls `exit`, raises an error
  which [ends the run](../flan/errors.md#errors-which-end-the-run) (one past
  the implementation's limits, say), or meets a failure of the engine (such
  as running out of stack). The call raises a catchable `VatEnded` error in
  the calling vat, and so does every later call: <code>The vat has ended:
  <i>reason</i></code>, whose `cause` is an `Error` of the problem which
  ended it (`Exited { status }` for `exit`, `EngineFailure { kind }` for
  a failure of the engine). For an error which ended it, the cause has that
  error's stack, as an error made again in the calling vat does, so that
  the controller can say where in the vat's program the error arose; for
  any other ending, its stack is empty.
* Its controller can end it, with `.end()` (the problem
  `EndedByController`).

### The controller's power over its tree

A controller has full power over every vat beneath it: through
`.children`, it can run each one and end it, not only watch it. That is no
more than it could arrange anyway: it could grant the vat it makes a `vats`
of its own making, one which hands it every vat made through it, and hold
exactly this power. `.children` makes that power plain rather than hard to
get.

### Ending

However a vat ends, it releases what it holds: the files it opened are
closed, and the vats it made (the vats it controls) end too, with the
problem `EndedByController`, and so on at any depth; they stay listed as its
`.children`, ended. A vat which never ends holds its files until the
process ends; its controller can end it to release them. An ended vat keeps
only what reporting it takes (why it ended, and its children), and stays
listed among its maker's children until its controller reaps it
(`.reap()`). Nothing reaps one by itself, so a long-lived controller making
many short-lived vats keeps a growing list unless it reaps them.

What is uncatchable in a vat is catchable in the vat which made it: the
erroring vat ends, and whatever has it observes that.

## Runs are synchronous

`vat.init(...)` and `vat.run(...)` run the vat's program to the call's
end before they return, in the same thread of control as their caller. Later, calls between vats are
to be eventual sends, giving promises, as in E; a synchronous run is the
first step there.

## See also

* [`dataFormats.flanCode`](./data-formats.md#reading-flan-code): parsing a
  program, its `form:`, and a `prelude:` of imports.
* [Vats](./README.md#vats) and [`cap:`](./imports.md#cap).
