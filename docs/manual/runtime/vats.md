Runtime library: making vats
============================

`vats` is the capability to make [vats](./README.md#vats): to run another
program in a vat of its own, with its own identities and only the
capabilities it is granted, and to call it. It is the [`object`](./object.md)
[`cap:`](./imports.md#cap) holds as `vats` where the evaluating context
grants it: [`flan`](../flan-cmd/README.md) does, and `fvi` does not. A
program which is not granted it cannot make vats.

A vat made this way is one program, fixed when the vat is made. Making it
evaluates the program's top level once, which gives the vat's **main
function** and runs none of the program's own code. A call of the vat,
`vat(...)`, calls its main function, with data in and data out; the state a
program keeps between calls lives in its main function's closure, inside
the vat.

```
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("let n = 0\nfn main(k) { n += k; return n }"))
=> [v(1), v(2), v(10)]'
[
  1,
  3,
  13
]
```

## The main function

* A program which declares a function `main` at its top level has that
  called: a call of the vat calls `main` with the call's arguments (keyword
  arguments included) and gives its result. The program's other top-level
  code runs once, on the first call, before `main` is called: it is the
  program's initialization. A program which declares `main` has no `=>`
  result of its own.
* Any other program has its body run by each call of the vat, which takes
  no arguments and gives the body's result.

A program is made into the form a vat runs by
[desugaring](../flan/desugaring.md): its body becomes one which evaluates to
the main function.

## Methods

Besides [an object's](./object.md#methods), `vats` has one:

* `.make(program :: Pickle, cap: ?cap :: Record) :: Vat` -- Makes a vat of
  a program: its AST, a `Program` (as
  [`dataFormats.flanCode`](./data-formats.md#reading-flan-code)'s `parse`
  or `read` gives one, or one from data, which is checked as text is).
  `cap` is what the vat's `cap:` is granted, as below; without it, nothing
  but the vat's own `iota`. A program which is not one, an unbound variable
  in it, and an import of a name its `cap:` is not granted are runtime
  errors of the call.

A made vat is an object of the class `Vat`. Its main method is its call;
the others are for its **controller**, the program holding it:

* `."op ()"(...args :: [...Any]) :: Any | void` -- What a call
  `vat(...)` calls: calls the vat's main function with the arguments, and
  gives its result.
* `.ended :: Boolean` -- Whether the vat has ended.
* `.endReason :: Pickle | void` -- The problem which ended the vat (see
  [errors](#errors)), or `void` while it has not ended. It is data, so it
  may be passed on, to another vat included.
* `.end() :: void` -- Ends the vat, if it has not ended, with the problem
  `EndedByController`: no more of its program runs, and it releases what
  it holds, as an ending of any kind does (see [ending](#ending)). Every
  later call of the vat raises `VatEnded`. On a vat which has ended, it
  does nothing, and the end reason stays what it was.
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
const before = [v.ended, v(5)]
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
making program holds, each under the name given:

* Data, under any name: values with no object or `iota` in them, at any
  depth.
* The context's own streams (`stdin`, `stdout`, `stderr`) and `terminal`,
  under any name.
* `exit`, `fileSystem`, and `vats`, each under its own name, of which the
  vat makes its own: an `exit` which ends the new vat (not the making one);
  a `fileSystem` which opens files with the same host facility, the streams
  it opens being the new vat's objects; and a `vats` which makes vats.
* Not `iota`: a vat always makes its own.

Anything else, such as a function, a stream the program opened, or a
record holding an object, is a runtime error:
<code>Cannot grant &#96;<i>name</i>&#96; to a vat: ...</code>.

## What crosses

Only data crosses between vats, in both directions: the arguments of a
call, and its result. A value which is an object or an `iota`, or holds one
at any depth, is a runtime error of the call, ``Cannot pass an object of class
`OutputStream` between vats: only data crosses.``, which ends the call and
not the vat. An object or `iota` of one vat means nothing in another.

## Errors

* An error which the vat's program raises and does not catch ends the call:
  it is made again as an `Error` of the calling vat, of the same problem
  and stack (and cause), which the calling program can catch. The vat lives
  on.
* The vat itself **ends** when its program calls `exit`, raises an error
  which [ends the run](../flan/errors.md#errors-which-end-the-run) (one past
  the implementation's limits, say), or meets a failure of the engine (such
  as running out of stack). The call raises a catchable `VatEnded` error in
  the calling vat, and so does every later call: <code>The vat has ended:
  <i>reason</i></code>, whose `cause` is an `Error` of the problem which
  ended it (`Exited { status }` for `exit`, `EngineFailure { message }` for
  a failure of the engine).
* Its controller can end it, with `.end()` (the problem
  `EndedByController`).

### The controller's power over its tree

A controller has full power over every vat beneath it: through
`.children`, it can call each one and end it, not only watch it. That is no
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

## Calls are synchronous

A call of a vat runs its program to the call's end before the call returns,
in the same thread of control as its caller. Later, calls between vats are
to be eventual sends, giving promises, as in E; a synchronous call is the
first step there.

## See also

* [`dataFormats.flanCode`](./data-formats.md#reading-flan-code): parsing a
  program, its `form:`, and a `prelude:` of imports.
* [Vats](./README.md#vats) and [`cap:`](./imports.md#cap).
