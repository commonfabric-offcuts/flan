Runtime library: making vats
============================

`vats` is the capability to make [vats](./README.md#vats): to run another
program in a vat of its own, with its own identities and only the
capabilities it is granted, and to call it. It is the [`object`](./object.md)
a program has as `vats` where the evaluating context grants it:
[`flan`](../flan-cmd/README.md) does, and `fvi` does not. A program which is
not granted it cannot make vats.

A vat made this way is one program, fixed when the vat is made. Making it
runs none of the program's code. Initializing it, `vat.init(grant)`, once,
hands it its **grant**, what it is given (conventionally a record of
capabilities and data), and runs the program's initialization, which gives
the vat's **face**: what the outside then calls. The grant crosses into the
vat, and the face out of it, as values cross between vats
([below](#what-crosses)): an object (a function included) as a forwarder,
whose calls run in the vat; data as it is. The state a program keeps
between calls lives in its face's closure, inside the vat.

```console
$ flan
> const program = dataFormats.flanCode.parse(
|   "let n = 0\nfn main() => fn (k) { n += k; return n }"
| )
> const v = vats.make(program)
> const add = v.init()
> add(1)
1
> add(2)
3
> add(10)
13
```

## Initialization and the face

What `init` does depends on the program's kind:

* A program which declares a function `main` at its top level has its
  other top-level code run by `vat.init(...)`, and then `main` called with
  what `init` was given (the grant, or nothing), its result the face. Its
  free names are unbound variables, an error when the vat is made. A
  program which declares `main` has no `=>` result of its own.
* Any other program takes its grant through the names it uses **free**:
  each one is bound to the grant's entry of that name, as if the program's
  body were a function declaring those names as keyword arguments, called
  with the grant's entries as its keyword arguments. The grant must then
  be a record (or nothing, which is an empty one); its other entries are no
  harm, and a free name it lacks is the error of a missing keyword
  argument, which fails the initialization. Such a program's result is
  the face.
* A top-level program (one parsed with `form: @topLevel`, as `fvi` runs
  one) takes its grant so too, and its face is an object which runs it,
  writing its results itself: see [below](#top-level-programs).

```console
$ flan
> const v = vats.make(dataFormats.flanCode.parse("=> config[@n] * 2"))
> v.init({ config: { n: 21 } })
42
```

A program is made into the form a vat runs by
[desugaring](../flan/desugaring.md): its body becomes a function, the
**init function**, which `vat.init(...)` calls, and which gives the face.

### Top-level programs

A top-level program is a sequence of statements, each of whose values is a
result, run against a value (bound under the name `itemName:` gives, when
the program is parsed) or against none. In a vat, it writes its own results.
Its grant has, besides the names the program uses free:

* `resultFile` -- The [output stream](./streams.md) the results are written
  to.
* `format` -- The [data format](./data-formats.md) they are written in,
  such as [`debugger.format`](./debugger.md#format), which shows objects'
  state.
* `print` (optional) -- A record of the keyword arguments of the writing,
  such as `layout`; none if it is left out.

A grant which lacks `resultFile` or `format` fails the initialization. The face
is an object with one method, [`.run()`](#run).

The emit function, `#ident("emit result")`, writes a result from anywhere,
such as a nested function or a loop, at once: the results and what the
program writes itself come out in the order they are made. An error which
a statement raises and does not catch ends the run, the results written
before it staying written; the error reaches `run`'s caller, catchable as
any error of a vat's, and the vat lives on for the next run. An error in
writing a result is the writing's, located by none of the program's text.

The face and its class are the program's, made by its
[desugaring](../flan/desugaring.md#programs-and-imports), and take the
vat's sequence numbers, before any the program's own text takes. [`fvi`](../fvi/README.md#expressions) runs its program this way, in
a vat of its own, granted the capabilities its page lists, its result
file, and the format `--write-format` names.

#### `.run()`

```
.run(item :: ?Any) :: void
```

Runs the program against `item`, which is given exactly when the program runs
against a value, writing each result as it is made, with
<code><i>format</i>.write(<i>resultFile</i>, <i>value</i>, ...:
<i>print</i>)</code>. A statement which produces `void` writes nothing. Each run
is the whole program again.

#### Examples

```console
$ flan
> const program = dataFormats.flanCode.parse(
|   "it + 1; void; it * 10",
|   form: @topLevel,
|   itemName: @it
| )
> const v = vats.make(program)
> const face = v.init({ format: dataFormats.fval1, resultFile: stdout })
> face.run(5)
6
50
> face.run(7)
8
70
```

## Methods

Besides [an object's](./object.md#methods), `vats` has one.

### `.make()`

```
.make(
  program :: ProgramAst,
  grantNames: names :: ?[...(Symbol | String)]
) :: Vat
```

Makes a vat of a program: its AST, a [`ProgramAst`](../flan/ast/ProgramAst.md)
(as [`dataFormats.flanCode`](./data-formats.md#reading-flan-code)'s `parse` or
`readToEnd` gives one, or one from data, which is checked as text is). It is
granted nothing yet: that is its `init`'s. With `grantNames`, the names the
grant it will be initialized with is to have, a name the program uses free which
is not among them is an unbound variable now, rather than a missing keyword
argument at `init`: the first such name, in the order the program first uses
them. (A program which declares `main` has no free names to check.) A program
which a vat cannot be made of is an error of the call (see [errors](#errors)).

### Examples

```console
$ flan
> const text = "fn main() => 1\nunused fn f() => zork"
> const program = dataFormats.flanCode.parse(text)
> const e = try { => vats.make(program) } catch (e) { => e }
> errors.messageOf(e)
"Unbound variable: `zork`."
> errors.locationOf(e.problem.payload[@span], text)
"text:2:18-21"

$ flan
> const text = "it + rate\nit * tax"
> const program = dataFormats.flanCode.parse(
|   text,
|   form: @topLevel,
|   itemName: @it
| )
> const e = try {
|   => vats.make(program, grantNames: [@rate])
| } catch (e) {
|   => e
| }
> errors.messageOf(e)
"Unbound variable: `tax`."
> errors.locationOf(e.problem.payload[@span], text)
"text:2:6-8"
```

## The `Vat` class

A made vat is an object of the class `Vat`. Its main method is `init`; the
others are for its **controller**, the program holding it.

### `.init()`

```
.init(grant :: ?Any) :: ?Any
```

Initializes the vat, as [above](#initialization-and-the-face), with the grant if
one is given, and gives its face. It is called once; a second call is the error
`VatAlreadyInitialized`. An error which the initialization raises reaches the
caller, and ends the vat (it is in no state to run), with the problem
`VatInitFailed`.

### `.ended`

```
.ended :: Boolean
```

Whether the vat has ended.

### `.endReason`

```
.endReason :: ?Pickle
```

The problem which ended the vat (see [errors](#errors)), or `void` while it has
not ended. It is data, so it may be passed on, to another vat included.

### `.end()`

```
.end() :: void
```

Ends the vat, if it has not ended, with the problem `EndedByController`: no more
of its program runs, and it releases what it holds, as an ending of any kind
does (see [ending](#ending)). Every later call into it (an `init`, or a call
through a forwarder) raises `VatEnded`. On a vat which has ended, it does
nothing, and the end reason stays what it was.

### `.children`

```
.children :: [...Vat]
```

The vats this vat made, in the order made, ended ones included, each a `Vat` of
the controller's own (the same object for a child each time), as controllable as
this one. Through them the controller reaches the whole tree of vats beneath it,
whatever state each is in, much as a POSIX process manages its children. A vat
granted no `vats` has none. A child stays listed until the controller reaps it.

### `.reap()`

```
.reap(child :: Vat) :: void
```

Drops an ended child from `.children`, and with it everything beneath it, as a
POSIX process reaps a child. It is the only way one is dropped. The child must
be one of `.children`, else `NotAChildVat` (so reaping one twice is that error),
and must have ended, else `VatNotEnded`: a controller ends a child first,
keeping ending and reaping two acts. The `Vat` given still answers as an ended
vat.

### Examples

```console
$ flan
> const program = dataFormats.flanCode.parse("fn main() => fn (x) => x")
> const v = vats.make(program)
> const f = v.init()
> v.ended
false
> f(5)
5
> v.end()
> v.ended
true
> v.endReason
#core.problem.EndedByController@1 {}
> f(5)
entry9:1:1-4: The vat has ended: The vat was ended by its controller.
```

## What a vat is granted

A vat is granted what its `init` is given, from what the making program
holds, which crosses into the new vat as values cross between vats
([below](#what-crosses)): data as it is, a built-in capability (a stream,
the terminal, `fileSystem`, `vats`, `debugger` and its `format`) made
again in the new vat, and any other object as a forwarder. A `fileSystem` made again opens files with
the same host facility, the streams it opens being the new vat's objects;
and a `vats` made again makes vats, the new vat's children. No grant is
reachable any other way: there is no import source for one. A vat's exit
breaker is not granted: every vat has its own, in its intrinsics,
`intrinsics.exit`, which ends that vat.

## What crosses

Values cross between vats in both directions: a vat's grant and its face,
and the arguments of a call of a forwarder and its result. An object or `iota` of one vat is never one of another's; what
stands for it there is the receiving vat's own:

* **Data** crosses as it is. A value which holds an object or `iota` (as
  an array's element, a record's value, a pickle's payload, or a message's
  argument, at any depth) crosses as a copy, in which each of those crosses
  as follows.
* **An [`Error`](./error.md)** is made again in the receiving vat: an
  `Error` of that vat, of the same problem and stack, which cross as data
  does, with its cause made again too. So an error from another vat is an
  `Error` like any other, which `instanceof Error` and `catch` take as one,
  and which may be the `cause` of a new one.
* **A built-in capability object** is made again in the receiving vat:
  an object of the same class, bound to the same thing outside the vats.
  A stream (the standard streams `stdin`, `stdout`, and `stderr` included, as
  well as one a file system opened) is another stream of the same underlying
  input or output; a `fileSystem` or `vats` is the vat's own where it has one
  (else another, over the same host facility); a terminal object is another
  reaching the same terminal; and a `debugger`'s `format` is the `format` of
  its `debugger` made again. An output stream made again writes through the
  same output in order with the original, with the same `.isTerminal` and
  `.columns` getters. An input stream made again (a plain `InputStream`; a
  [`RewindableInputStream`](./streams.md#rewindable-input-streams) crosses as
  a forwarder instead) shares its source, its buffered bytes, and its position
  with the original, so reads interleaved across vats take from the one stream
  in order. Either kind of stream made
  again is closed with its original: closing either one (or the evaluating
  context closing it, or ending the vat which opened the file) closes both, and
  a later read or write through the other is the error of a closed stream.
* **A built-in every vat shares** (a built-in class, a function of `core:tty`,
  `core:errors`, or `core:guards`) crosses as itself: it is the same in every
  vat already. The intrinsics object is not one: each vat has its own, whose
  `iota()` makes that vat's `iota`s, so it crosses as any other object does.
* **Any other object**, such as a function, an object of a class a program
  defines, a [`RewindableInputStream`](./streams.md#rewindable-input-streams),
  a [`StreamMark`](./streams.md#streammark), a
  [`FormatReader`](./data-formats.md#formatreader), or a breaker (an exit
  breaker among them), crosses as a **forwarder**: an object of the receiving
  vat, of the class [`Forwarder`](../../reference/core/base/Forwarder.md), whose
  `iota` is a fresh one of that vat's own, named as the object's is. It answers the
  methods every object has itself (`iota`, `class`, `==`, and the rest) but `op
  as`, which an object may define as its
  own; and every other method call, a call of it included, is a **cross-vat
  call** (so is an operator's call of one of its methods: `f + 1`, `f as C`,
  `x as f`, and `x instanceof f`): the object's method, called in the object's
  own vat, synchronously, its arguments crossing into that vat and its result
  back, as here. An `iota` the method makes is of the object's vat. So a
  forwarder for a function is a [callable](./function.md#callables) like the
  function, which a built-in method that calls what it is given
  (`[1, 2].map(f)`) calls across the vats in the same way.
* **Any other `iota`** crosses as a stand-in: an `iota` of the receiving
  vat's own, named as the original is.

One object (or `iota`) crossing into a vat twice is the same there both
times (the one forwarder, stand-in, or object made again), so `==` holds;
one crossing back into its own vat is itself again; and one passed on to a
third vat stands there for the original, not for what stood for it in the
second. Within a vat, no two `iota`s have the same number.

```console
$ flan
> fn twice(x :: Int) :: Int => x * 2
> const program = dataFormats.flanCode.parse(
|   "=> `${f(20)}, ${f.class.name}`"
| )
> vats.make(program).init({ f: twice })
"40, @Forwarder"
```

An error a cross-vat call raises is made again in the calling vat, as a
vat's own call's errors are ([below](#errors)), and one which ends the
object's vat ends it: the call, and every later one into that vat, raises
`VatEnded`. A cross-vat call may call back into the vat it came from,
nesting as calls do. An exit breaker passed to another vat is a forwarder
there: a vat which passes its own `exit` lets the receiver end it, and a
`break` through the forwarder ends the vat whose `exit` it is.

## Errors

* A program given to [`.make()`](#make) which is not one, an unbound variable
  (in a program which declares `main`, or one `grantNames` rules out), and an
  import of what is not there are runtime errors of the call, which the caller
  can catch, the unbound variable found first. The last two are located in the
  given program, not the caller's, by the fact `span` of their problems (see
  [`UnboundVariable`](../flan/errors.md#unboundvariable) and
  [`ImportNoName`](../flan/errors.md#importnoname) and its kin), a record as a
  stack frame's `span` is, which `core:errors`' `locationOf()` gives by lines
  and columns with the program's text (as in the examples under [`vats`'
  methods](#methods)).
* An error which the vat's program raises and does not catch ends the call:
  it crosses into the calling vat as an `Error` does
  ([above](#what-crosses)), made again there, and the calling program can
  catch it. The vat lives on, unless the call was `init`: a vat whose
  initialization did not complete ends, with the problem `VatInitFailed`.
* The vat itself **ends** when its program calls `exit`, raises an error
  which [ends the run](../flan/errors.md#errors-which-end-the-run) (one past
  the implementation's limits, say), or meets a failure of the engine (such
  as running out of stack). The call raises a catchable `VatEnded` error in
  the calling vat, and so does every later call: <code>The vat has ended:
  <i>reason</i></code>, whose `cause` is an `Error` of the problem which
  ended it (`Exited { status }` for `exit`,
  [`EngineFailure`](../flan/errors.md#enginefailure) for a failure of the
  engine). For an error which ended it, the cause has that error's stack, as
  an error made again in the calling vat does, so that the controller can say
  where in the vat's program the error arose; for any other ending, its stack
  is empty.
* Its controller can end it, with `.end()` (the problem
  `EndedByController`).

### The controller's power over its tree

A controller has full power over every vat beneath it: through
`.children`, it can end each one, not only watch it. That is no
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
only what reporting it takes (why it ended, and its children), and a
forwarder in another vat for one of its objects lets go of the object, as a
call through it raises `VatEnded` anyway. An ended vat stays listed among
its maker's children until its controller reaps it (`.reap()`). Nothing
reaps one by itself, so a long-lived controller making many short-lived
vats keeps a growing list unless it reaps them.

What is uncatchable in a vat is catchable in the vat which made it: the
erroring vat ends, and whatever has it observes that.

## Runs are synchronous

`vat.init(...)` and a call through a forwarder run the vat's program to
the call's end before they return, in the same thread of control as their
caller. Later, calls between vats are
to be eventual sends, giving promises, as in E; a synchronous run is the
first step there.

## See also

* [`dataFormats.flanCode`](./data-formats.md#reading-flan-code): parsing a
  program, its `form:`, and a `prelude:` of imports.
* [Vats](./README.md#vats), and what a program is granted.
