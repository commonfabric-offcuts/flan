Vats
====

A **vat** is where a program runs: one thread of control, and the
[identity-bearing objects](./values.md#identity-bearing-objects) made
in it. Evaluation in a vat is deterministic, and the same in every
implementation of a release: nothing in a vat varies but its input (see
[determinism](#determinism)). So the objects which a program makes, and their
[sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers),
are the same in every run and in every implementation.

One run of `fvi` is one vat, however many values it reads. A program
embedding the library makes a vat (`Vat`) and evaluates in environments made
from the vat's global environment. A program granted
[`vats`](./vats.md) makes vats of its own, each running another program.

An object means something only in its own vat. Nothing tells the objects of
two vats apart, or says which vat an object is of: two vats give the same
sequence numbers to unrelated objects. Keeping vats apart, and identifying
one durably, is the business of whatever runs them.

## Making a vat

`vats` is the capability to make [vats](./vats.md): to run another
program in a vat of its own, with its own identities and only the capabilities
it is granted, and to call it. It is the
[`object`](../../src/flan-system/skeletons/core/base/Object.flan) a program
has as `vats` where the evaluating context grants it:
[`flan`](../tools/flan.md) does, and `fvi` does not. A program which is not
granted it cannot make vats.

A vat made this way is one program, fixed when the vat is made, and so is its
[**grant**](#the-grant), what it is given: a record of capabilities and data, to
whose entries the program's free names are bound. Making the vat, with
<code>vats.make(<i>program</i>, grant: <i>grant</i>)</code>, runs none of the
program's code. Initializing it, `vat.init(...)`, once, runs the program's
initialization, which gives the vat's **face**: what the outside then calls. The
grant crosses into the vat, and the face out of it, as values cross between vats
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

## The grant

A program takes its vat's grant through the names it uses **free**, those it
neither declares nor imports, in `main` and its other functions as in its
top-level code. Each is bound to the grant's entry of that name, as a constant
declared around the whole program is, so what the program declares hides an
entry of the same name.

* A free name which the grant has no entry for is an [unbound
  variable](./errors.md#unboundvariable), an error of `vats.make()`,
  whatever kind of program it is.
* The grant is a record, and anything else is an error of `vats.make()`. One
  which is left out is the same as an empty one.
* An entry's key may be any string, since [any string may be a
  name](./expressions.md#expressions). One which no free name of the
  program has is no harm, and the program cannot reach its value.

All of the grant's entries, the ones the program does not use included, cross
into the vat ([below](#what-crosses)) as the vat is made, which runs no code of
the maker's either. No grant is reachable any other way: there is no import
source for one. A vat's exit breaker is not granted: every vat has its own, in
its intrinsics, `intrinsics.exit`, which ends that vat.

```console
$ flan
> const program = dataFormats.flanCode.parse("=> config[@n] * 2")
> vats.make(program, grant: { config: { n: 21 }, other: 1 }).init()
42
> vats.make(program, grant: { n: 21 })
entry3:1:1-36: Unbound variable: `config`.
> const withMain = dataFormats.flanCode.parse("fn main(x) => x * factor")
> vats.make(withMain, grant: { factor: 10 }).init(5)
50
```

## Initialization and the face

What `init` does, and which arguments it takes, depends on the program's kind:

* A program which declares a function `main` at its top level has its
  other top-level code run by `vat.init(...)`, and then `main` called with
  the arguments `init` was given, positional and keyword, its result the face.
  A program which declares `main` has no `=>` result of its own.
* A top-level program (one parsed with `form: @topLevel`, as `fvi` runs
  one) has as its face an object which runs it, writing its results itself, as
  the keyword arguments of `init` say: see [below](#top-level-programs).
* Any other program is run by `init`, which takes no arguments, and its result
  is the face.

The arguments cross into the vat as values cross between vats
([below](#what-crosses)). For a program without `main`, arguments which `init`
does not take, or one which it lacks, are an error of the call of `init`,
located there, with the message which any method's call has. As any error of an
initialization does, it ends the vat; it does so before any of the program runs.

```console
$ flan
> const v = vats.make(dataFormats.flanCode.parse("=> 21 * 2"))
> v.init()
42
> const w = vats.make(dataFormats.flanCode.parse("=> 21 * 2"))
> w.init(1)
entry4:1:1-9: Method `.init()` takes 0 arguments; got 1.
> w.endReason
#core.problem.VatInitFailed@1 {}
```

A program is made into the form a vat runs by
[desugaring](./desugaring.md): its body becomes a function, the
**init function**, which `vat.init(...)` calls, and which gives the face.

### Top-level programs

A top-level program is a sequence of statements, each of whose values is a
result, run against a value (bound under the name `itemName:` gives, when
the program is parsed) or against none. In a vat, it writes its own results.
Its `init` takes these keyword arguments, and nothing else:

* `resultFile` -- The [output
  stream](../../src/flan-system/skeletons/core/base/OutputStream.flan) the
  results are written to.
* `format` -- The [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan) they are
  written in, such as
  [`debugger.format`](../../src/flan-system/skeletons/core/base/DebuggerFormat.flan),
  which shows objects' state.
* `print` (optional) -- A record of the keyword arguments of the writing,
  such as `layout`; none if it is left out.

These are for the writing alone, and the program cannot reach them: a name of
theirs which it uses free is the grant's entry, as any other is. The face is an
object with one method, [`.run()`](#run).

The emit function, `#ident("emit result")`, writes a result from anywhere,
such as a nested function or a loop, at once: the results and what the
program writes itself come out in the order they are made. An error which
a statement raises and does not catch ends the run, the results written
before it staying written; the error reaches `run`'s caller, catchable as
any error of a vat's, and the vat lives on for the next run. An error in
writing a result is the writing's, located by none of the program's text.

The emit function, the face, and the face's class are made by the program's
[desugaring](./desugaring.md#programs-and-imports), and are the vat's
own, though they take none of the numbers of its sequence (see [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#the-systems-own)).
Nor do the arguments of `init`, which the program cannot reach.
[`fvi`](../tools/fvi.md#expressions) runs its program this way, in a vat of
its own, granted the capabilities its page lists, and initialized with its
result file and the format `--write-format` names.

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
> const face = v.init(format: dataFormats.fval1, resultFile: stdout)
> face.run(5)
6
50
> face.run(7)
8
70
```

## Methods

Besides [an object's](../../src/flan-system/skeletons/core/base/Object.flan),
`vats` has one method, `.make()`, which makes a vat of a program's AST, a
[`ProgramAst`](./ast/ProgramAst.md), with a [grant](#the-grant). The
class `Vats`' [reference
page](../../src/flan-system/skeletons/core/base/Vats.flan) specifies it.

## The `Vat` class

A made vat is an object of the class `Vat`, whose methods the class's [reference
page](../../src/flan-system/skeletons/core/base/Vat.flan) specifies. Its main
method is `init`; the others are for its **controller**, the program holding it:
`.end()`, `.ended`, and `.endReason`, which are about its [ending](#ending), and
`.children` and `.reap()`, which are about [the vats it
made](#the-controllers-power-over-its-tree).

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

## What crosses

Values cross between vats in both directions: a vat's grant, the arguments of
its `init`, and its face, and the arguments of a call of a forwarder and its
result. An object or `iota` of one vat is never one of another's; what stands
for it there is the receiving vat's own:

* **Data** crosses as it is. A value which holds an object or `iota` (as
  an array's element, a record's value, a pickle's payload, or a message's
  argument, at any depth) crosses as a copy, in which each of those crosses
  as follows.
* **An [`Error`](../../src/flan-system/skeletons/core/base/Error.flan)** is
  made again in the receiving vat: an `Error` of that vat, of the same problem
  and stack, which cross as data does, with its cause made again too. So an
  error from another vat is an `Error` like any other, which `instanceof Error`
  and `catch` take as one, and which may be the `cause` of a new one.
* **A built-in capability object** is made again in the receiving vat: an object
  of the same class, bound to the same thing outside the vats. A stream (the
  standard streams `stdin`, `stdout`, and `stderr` included, as well as one a
  file system opened) is another stream of the same underlying input or output;
  a `fileSystem` or `vats` is the vat's own where it has one (else another, over
  the same host facility, so that the streams the one opens are the receiving
  vat's objects, and the vats the other makes are that vat's children); a
  terminal object is another reaching the same terminal; and a `debugger`'s
  `format` is the `format` of its `debugger` made again. An output stream made
  again writes through the same output in order with the original, with the same
  `.isTerminal` and `.columns` getters. An input stream made again (a plain
  `InputStream`; a
  [`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan)
  crosses as a forwarder instead) shares its source, its buffered bytes, and its
  position with the original, so reads interleaved across vats take from the one
  stream in order. Either kind of stream made again is closed with its original:
  closing either one (or the evaluating context closing it, or ending the vat
  which opened the file) closes both, and a later read or write through the
  other is the error of a closed stream.
* **A built-in every vat shares** (a built-in class, a [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan) of
  `core:dataFormats`, a built-in function of `core:tty`, `core:errors`, or
  `core:guards`) crosses as itself: it is the same in every vat already. (A
  function of a `core:` source which is [written in
  Flan](./imports.md#sources-written-in-flan) is each vat's own.) The intrinsics
  object is not one: each vat has its own, whose `iota()` makes that vat's
  `iota`s, so it crosses as any other object does.
* **Any other object**, such as a function, an object of a class a program
  defines, a
  [`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan),
  a
  [`StreamMark`](../../src/flan-system/skeletons/core/base/StreamMark.flan),
  a
  [`FormatReader`](../../src/flan-system/skeletons/core/base/FormatReader.flan),
  or a breaker (an exit breaker among them), crosses as a **forwarder**: an
  object of the receiving vat, of the class
  [`Forwarder`](../../src/flan-system/skeletons/core/base/Forwarder.flan),
  whose `iota` is a fresh one of that vat's own, named as the object's is. It
  answers the methods every object has itself (`iota`, `class`, `==`, and the
  rest) but `op as`, which an object may define as its own; and every other
  method call, a call of it included, is a **cross-vat call** (so is an
  operator's call of one of its methods: `f + 1`, `f as C`, `x as f`, and `x
  instanceof f`): the object's method, called in the object's own vat,
  synchronously, its arguments crossing into that vat and its result back, as
  here. An `iota` the method makes is of the object's vat. So a forwarder for a
  function is a
  [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables)
  like the function, which a built-in method that calls what it is given (`[1,
  2].map(f)`) calls across the vats in the same way.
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
> vats.make(program, grant: { f: twice }).init()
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

* These are runtime errors of a call of
  [`.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make),
  which the caller can catch, and which are found in this order:
  * A program given which is not one, or which declares `main` and has a result
    of its own.
  * An unbound variable, the first name which the program uses free and which
    its grant has no entry for (see
    [`UnboundVariable`](./errors.md#unboundvariable)).
  * An import of what is not there (see
    [`ImportNoName`](./errors.md#importnoname) and its kin).

  The last two are located in the given program, not the caller's, by the fact
  `span` of their problems, a record as a stack frame's `span` is, which
  `core:errors`' `locationOf()` gives by lines and columns with the program's
  text (see [errors of `.make()`](#errors-of-make)).
* An error which the vat's program raises and does not catch ends the call:
  it crosses into the calling vat as an `Error` does
  ([above](#what-crosses)), made again there, and the calling program can
  catch it. The vat lives on, unless the call was `init`: a vat whose
  initialization did not complete ends, with the problem `VatInitFailed`.
* The vat itself **ends** when its program calls `exit`, raises an error
  which [ends the run](./errors.md#errors-which-end-the-run) (one past
  the implementation's limits, say), or meets a failure of the engine (such
  as running out of stack). The call raises a catchable `VatEnded` error in
  the calling vat, and so does every later call: <code>The vat has ended:
  <i>reason</i></code>, whose `cause` is an `Error` of the problem which
  ended it (`Exited { status }` for `exit`,
  [`EngineFailure`](./errors.md#enginefailure) for a failure of the
  engine). For an error which ended it, the cause has that error's stack, as
  an error made again in the calling vat does, so that the controller can say
  where in the vat's program the error arose; for any other ending, its stack
  is empty.
* Its controller can end it, with `.end()` (the problem
  `EndedByController`).

### Errors of `.make()`

Here a program which declares `main` has an unbound variable, and then a
top-level program uses a name which its grant lacks. Each is located in the text
of the program given.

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
|   => vats.make(program, grant: { rate: 2 })
| } catch (e) {
|   => e
| }
> errors.messageOf(e)
"Unbound variable: `tax`."
> errors.locationOf(e.problem.payload[@span], text)
"text:2:6-8"
```

### The controller's power over its tree

Through
[`.children`](../../src/flan-system/skeletons/core/base/Vat.flan#children), a
controller reaches the whole tree of vats beneath it, much as a POSIX process
manages its children, and it has full power over every one: it can end each one,
not only watch it. That is no more than it could arrange anyway: it could grant
the vat it makes a `vats` of its own making, one which hands it every vat made
through it, and hold exactly this power. `.children` makes that power plain
rather than hard to get.

### Ending

However a vat ends, it releases what it holds: the files it opened are
closed, and the vats it made (the vats it controls) end too, with the
problem `EndedByController`, and so on at any depth; they stay listed as its
`.children`, ended. A vat which never ends holds its files until the
process ends; its controller can end it to release them. An ended vat keeps
only what reporting it takes (why it ended, and its children), and a
forwarder in another vat for one of its objects lets go of the object, as a
call through it raises `VatEnded` anyway. An ended vat stays listed among
its maker's children until its controller reaps it
([`.reap()`](../../src/flan-system/skeletons/core/base/Vat.flan#reap)), as a
POSIX process reaps a child. Nothing reaps one by itself, so a long-lived
controller making many short-lived vats keeps a growing list unless it reaps
them.

What is uncatchable in a vat is catchable in the vat which made it: the
erroring vat ends, and whatever has it observes that.

## Runs are synchronous

`vat.init(...)` and a call through a forwarder run the vat's program to
the call's end before they return, in the same thread of control as their
caller. Later, calls between vats are
to be eventual sends, giving promises, as in E; a synchronous run is the
first step there.

## Determinism

The code running in a vat never observes a divergence from the behavior which
this manual and the [reference](../../src/flan-system/) specify. What they
specify is the behavior of one **release** of the runtime, as code in the vat
observes it: the release which
[`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)
names, as its `build`'s `version`. Given the same input, every implementation of
a release which complies behaves as they specify, and nothing which the code can
see differs from one such implementation to another, or from one run to another.
So two implementations of a release can evaluate a vat in step, and a vat can be
[replayed](../future-directions/replaying-a-vat.md) on any implementation
which complies, of the release which the vat ran on. This is about a single vat:
what can happen in it, and what it can observe. It makes no claim that a network
of vats is replayable together.

New releases come over time, and a release may change the behavior which is
specified, as by providing a newer [version of
Unicode](../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version),
so that one program, given the same input, can behave differently under two
releases, as each specifies. So evaluation in step and replay both rest on
giving what is in effect the same vat the same release: in parallel, every
implementation which evaluates the vat in step is of the one release, and in
series, a replay is of the release of the run which it replays.

What comes into a vat from outside it is its **input**, which may differ from
one run, and from one implementation, to another. That is no divergence, and a
replay gives a vat its input again, from a log. The input is:

* `args`, `argv`, and `env`, as the host makes them (see [`args`, `argv`, and
  `env`](./grant.md#args-argv-and-env)).
* What the vat's capabilities give it: which of them its grant holds, and what
  each call of one returns or raises. That covers the bytes read from `stdin`
  or from a file, as the values `fvi` reads are; whether a file opens, and the
  host's error code (`why`) where it does not; whether an output stream is a
  terminal, and its `.columns`; and whether there is a terminal, and how it
  answers a query, if it does in the time allowed.
* The program's text, and the names which its host gives the program and its
  streams, as spans' `path`s hold them (`program`, a file's path, `stdin`).
* What
  [`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)
  holds: the build's name and version, and the figures of the implementation's
  own limits.
* In an [interactive session](../tools/flan.md#interactive-session), each
  entry, as it is typed.

An implementation which complies departs from the specification in one way
alone: by failing. An **engine failure** is a failure of what runs the
program, not of the program: the engine running out of stack, or failing
otherwise, which is the problem
[`EngineFailure`](./errors.md#enginefailure), or running out of memory,
which ends the process. An error past one of the implementation's [own
limits](../limits.md#limits-of-this-implementation) (its bound on strings,
say) is a failure of the same kind. Each is outside the specification by
definition: where one implementation fails, another need not. What keeps the
vat in which one happens from observing that divergence is the rule that no
code in a vat can catch such a failure: it ends the run at once (or, in a vat
which a program made, that vat), and no `catch` or `finally` in the vat runs
on its way out (see [errors which end the
run](./errors.md#errors-which-end-the-run)). Without that rule, a
program could catch the failure and go on, and its behavior could turn on
where one implementation's limits fall.

A child which a vat makes may be run entirely inside its maker, or run by the
system for it. What a vat observes of another vat's failure is one of three
things:

* A child run entirely inside its maker fails because of how its maker runs
  it. With the maker's engine working to the specification, the child's
  failure follows from that deterministically, and the maker may observe it as
  it observes any other result of code which it chooses to run.
* Where running such a child makes the maker itself fail, as by its own stack
  overflowing, the failure is the maker's, which it cannot catch, and the child
  goes with it.
* A child which the system runs for its maker, or a vat on the other side of a
  link between vats, fails apart from the vat which observes it, and what that
  vat learns of the failure is input. It may infer from it something of the
  engine which ran the other vat, such as its limits, which does not affect its
  own replay.

These are gaps in the specification, which it has yet to close:

* After a read fails, how much of the input it took is not specified, and so
  neither is what a later read of the stream gives (see [mixing
  reads](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mixing-reads)).
* `flan` and `fvi` write the standard output in batches, and how large a batch
  grows before it is written out is not specified, and so neither is which call
  finds a failure in writing it, which code can catch (see [writes which
  fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)).
* Past one of an implementation's [FVJ1
  guarantees](../formats/fvj1.md#implementation-guarantees), nothing is
  promised of what becomes of a value.
* Of a few kinds of value, it is not specified whether two are the [same
  value](./comparing.md#the-same-value): what one literal gives each
  time it is evaluated, the keyword arguments of messages which have none, the
  records which `intrinsics.record()` makes of no arguments, and a value which
  crosses into another vat, and what it is there. A [comparison past the
  limit](./comparing.md#comparisons-past-the-limit) on depth of such
  values is an error, which ends the run, or not, as they are the same value or
  not, and so whether the code after it runs is not specified either.

An interactive session departs from all of this on purpose: after a failure
which ends the run, it goes on in the same vat, which may keep traces of the
entry which failed (see [checkpoints](../tools/flan.md#checkpoints)).

## See also

* [`.parse()`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan#parse)
  of `dataFormats.flanCode`: parsing a program, its `form:`, and a `prelude:` of
  imports.
* [Vats](./vats.md), and what a program is granted.

## References

* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion, a single thread of
  control together with the objects it hosts, each object hosted by exactly
  one vat.
