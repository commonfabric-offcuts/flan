Runtime library
===============

The [data model](../../flan/values.md) defines values, [Flan](../../flan), built on the
[FVAL1](../../formats/fval1) value syntax, defines the programs that compute
with them, and the **language runtime** is what evaluates those. A context that
invokes the runtime, such as the `fvi` or `flan` tool or a program embedding the
`flan` library, provides more than Flan: the bindings a program starts from, and
values which exist only at run time and describe the context itself. This
section covers that **runtime library**: what a context provides beyond Flan,
and how such values behave.

Contents:

* [Import sources](./imports.md): what a program imports names from: the
  `core:` namespaces; and the vat's grant, its capabilities, which no
  import reaches.
* [`args`, `argv`, and `env`](./args.md): the arguments handed to the
  evaluation, the raw arguments of the invocation, and the environment
  variables.
* [`iota`](../../../src/flan-system/skeletons/core/base/Iota.flan): the least
  thing that has identity, and `intrinsics.iota()`, which makes one.
* [`object`](../../../src/flan-system/skeletons/core/base/Object.flan): a thing
  which has an `iota`.
* [Classes](../../../src/flan-system/skeletons/core/base/Class.flan): the
  objects `.class` yields, which say what a value does; and `core:base`, where a
  program finds them.
* [Functions](../../../src/flan-system/skeletons/core/base/Function.flan): the
  objects that can be called.
* [Streams](../../../src/flan-system/skeletons/core/base/OutputStream.flan): the
  objects `stdout` and `stderr`, which a program prints to, and
  [`stdin`](../../../src/flan-system/skeletons/core/base/InputStream.flan),
  which it reads from.
* [`debugger`](../../../src/flan-system/skeletons/core/base/Debugger.flan): the
  object which renders a value in the `debug` form showing objects' state, a
  capability a host may grant.
* [Data formats](../../../src/flan-system/skeletons/core/dataFormats.flan):
  `core:dataFormats`, the formats a program reads values from a stream in, and
  prints them to one in.
* [Terminal palettes](../../../src/flan-system/core/tty.flan): `core:tty`, the
  default palettes, and what a program needs to choose a palette for a terminal.
* [Breakers](../../../src/flan-system/skeletons/core/base/Breaker.flan): the
  objects a `block` makes, whose `break` ends it early.
* [Errors](../../../src/flan-system/skeletons/core/base/Error.flan): the objects
  a `throw` throws and a `catch` catches, of the class `Error`.
* [Rendering errors](../../../src/flan-system/skeletons/core/errors.flan):
  `core:errors`, the functions which render an error's problem and location as
  text.
* [Guards](../../../src/flan-system/skeletons/core/guards.flan): `core:guards`,
  the built-in guard constructors, and the `Guard` class.
* [The
  implementation](../../../src/flan-system/skeletons/core/implementation.flan):
  `core:implementation`, the build (its name and version) and the limits of the
  implementation running a program; and the version of Unicode which the release
  provides.
* [Command-line options](../../../src/flan-system/core/options.flan):
  `core:options`, which parses a command's arguments against a description of
  its options.
* [The file
  system](../../../src/flan-system/skeletons/core/base/FileSystem.flan): the
  object through which a program opens files, as streams.
* [The terminal](../../../src/flan-system/skeletons/core/base/Terminal.flan):
  the object through which a program reaches the controlling terminal: whether
  there is one, and its background color.
* [Making vats](./vats.md): `vats`, the object through which a program runs
  another program in a vat of its own, and calls it.
* [`intrinsics`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan):
  the object whose methods the comparison, arithmetic, and bitwise operators,
  messages, and the pickle, array, and record literals with expressions in them
  call.
* [Comparisons](./comparison.md): the intrinsics object's comparison
  methods, which the comparison operators call: `:==:` and `:!=:`, which say
  whether two values are equal; `:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:`,
  which say how two values are ordered; and `==`, `!=`, `<`, `<=`, `>`,
  `>=`, and `<=>`, which compare two values of one type.

## Vats

A **vat** is where a program runs: one thread of control, and the
[identity-bearing objects](#identity-bearing-objects) made in it. Evaluation in
a vat is deterministic, and the same in every implementation of a release:
nothing in a vat varies but its input (see [determinism](#determinism)). So the
objects which a program makes, and their [sequence
numbers](../../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers),
are the same in every run and in every implementation.

One run of `fvi` is one vat, however many values it reads. A program
embedding the library makes a vat (`Vat`) and evaluates in environments made
from the vat's global environment. A program granted
[`vats`](./vats.md) makes vats of its own, each running another program.

An object means something only in its own vat. Nothing tells the objects of
two vats apart, or says which vat an object is of: two vats give the same
sequence numbers to unrelated objects. Keeping vats apart, and identifying
one durably, is the business of whatever runs them.

### Determinism

The code running in a vat never observes a divergence from the behavior which
this manual and the [reference](../../../src/flan-system/) specify. What they
specify is the behavior of one **release** of the runtime, as code in the vat
observes it: the release which
[`core:implementation`](../../../src/flan-system/skeletons/core/implementation.flan)
names, as its `build`'s `version`. Given the same input, every implementation of
a release which complies behaves as they specify, and nothing which the code can
see differs from one such implementation to another, or from one run to another.
So two implementations of a release can evaluate a vat in step, and a vat can be
[replayed](../../future-directions/replaying-a-vat.md) on any implementation
which complies, of the release which the vat ran on. This is about a single vat:
what can happen in it, and what it can observe. It makes no claim that a network
of vats is replayable together.

New releases come over time, and a release may change the behavior which is
specified, as by providing a newer [version of
Unicode](../../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version),
so that one program, given the same input, can behave differently under two
releases, as each specifies. So evaluation in step and replay both rest on
giving what is in effect the same vat the same release: in parallel, every
implementation which evaluates the vat in step is of the one release, and in
series, a replay is of the release of the run which it replays.

What comes into a vat from outside it is its **input**, which may differ from
one run, and from one implementation, to another. That is no divergence, and a
replay gives a vat its input again, from a log. The input is:

* `args`, `argv`, and `env`, as the host makes them (see [`args`, `argv`, and
  `env`](./args.md)).
* What the vat's capabilities give it: which of them its grant holds, and what
  each call of one returns or raises. That covers the bytes read from `stdin`
  or from a file, as the values `fvi` reads are; whether a file opens, and the
  host's error code (`why`) where it does not; whether an output stream is a
  terminal, and its `.columns`; and whether there is a terminal, and how it
  answers a query, if it does in the time allowed.
* The program's text, and the names which its host gives the program and its
  streams, as spans' `path`s hold them (`program`, a file's path, `stdin`).
* What
  [`core:implementation`](../../../src/flan-system/skeletons/core/implementation.flan)
  holds: the build's name and version, and the figures of the implementation's
  own limits.
* In an [interactive session](../../tools/flan.md#interactive-session), each
  entry, as it is typed.

An implementation which complies departs from the specification in one way
alone: by failing. An **engine failure** is a failure of what runs the
program, not of the program: the engine running out of stack, or failing
otherwise, which is the problem
[`EngineFailure`](../../flan/errors.md#enginefailure), or running out of memory,
which ends the process. An error past one of the implementation's [own
limits](../../limits.md#limits-of-this-implementation) (its bound on strings,
say) is a failure of the same kind. Each is outside the specification by
definition: where one implementation fails, another need not. What keeps the
vat in which one happens from observing that divergence is the rule that no
code in a vat can catch such a failure: it ends the run at once (or, in a vat
which a program made, that vat), and no `catch` or `finally` in the vat runs
on its way out (see [errors which end the
run](../../flan/errors.md#errors-which-end-the-run)). Without that rule, a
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
  reads](../../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mixing-reads)).
* `flan` and `fvi` write the standard output in batches, and how large a batch
  grows before it is written out is not specified, and so neither is which call
  finds a failure in writing it, which code can catch (see [writes which
  fail](../../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)).
* Past one of an implementation's [FVJ1
  guarantees](../../formats/fvj1.md#implementation-guarantees), nothing is
  promised of what becomes of a value.
* Of a few kinds of value, it is not specified whether two are the [same
  value](../../limits.md#the-same-value): what one literal gives each time it is
  evaluated, the keyword arguments of messages which have none, the records
  which `intrinsics.record()` makes of no arguments, and a value which crosses
  into another vat, and what it is there. A [comparison past the
  limit](../../limits.md#comparisons-past-the-limit) on depth of such values is
  an error, which ends the run, or not, as they are the same value or not, and
  so whether the code after it runs is not specified either.

An interactive session departs from all of this on purpose: after a failure
which ends the run, it goes on in the same vat, which may keep traces of the
entry which failed (see [checkpoints](../../tools/flan.md#checkpoints)).

## The global environment

A program's **global environment** binds no names: a program
[imports](../../flan/imports.md#imports) what it uses from the
[import sources](./imports.md), the system's namespaces from `core:`; it
takes its vat's capabilities through the names it uses free, as its vat's
[grant](./imports.md#the-grant) hands them over; and an evaluating context
binds its own names beside, as `fvi` binds `it`. Every program has the
[universal prelude](./imports.md#the-universal-prelude): imports of the
classes `Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, and of `intrinsics`, which it has without writing them. A
program given on a command line has the
[command-line prelude](./imports.md#the-command-line-prelude) too: imports
of the `core:` namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty`. A program
binds names of its own with
[`const` declarations](../../flan/declarations.md#const-declarations).

A vat which an evaluating context makes has its **built-in objects**, which its
grant holds, each under its name (beside `args`, `argv`, and `env`; see [the
grant](./imports.md#the-grant)). One which a program makes, with `vats.make()`,
has only what its maker [grants](./vats.md#the-grant) it. The built-in objects
are:

| Name         | What it is |
|:-------------|:-----------|
| `stdout`     | An output stream: [the standard output](../../../src/flan-system/skeletons/core/base/OutputStream.flan), where the context has one |
| `stderr`     | An output stream: [the standard error](../../../src/flan-system/skeletons/core/base/OutputStream.flan), where the context has one |
| `stdin`      | An input stream: [the standard input](../../../src/flan-system/skeletons/core/base/InputStream.flan), where the context has one |
| `fileSystem` | An object: [the file system](../../../src/flan-system/skeletons/core/base/FileSystem.flan), where the context gives one |
| `terminal`   | An object: [the terminal](../../../src/flan-system/skeletons/core/base/Terminal.flan), always (answering as "no terminal" where the context gives none) |
| `vats`       | An object: [the capability to make vats](./vats.md), where the context grants it |
| `debugger`   | An object: [the capability which shows objects' state](../../../src/flan-system/skeletons/core/base/Debugger.flan), where the context grants it |

The [intrinsics
object](../../../src/flan-system/skeletons/core/base/Intrinsics.flan), which
each vat has its own of, is what every program has as `intrinsics`.
(`core:intrinsics` holds the standard set, the same in every vat.) The
comparison, arithmetic, and bitwise operators, messages, and the pickle, array,
and record literals with expressions in them call its methods without any name
being looked up (see [Flan AST types](../../flan/ast/intrinsics-object.md)), so
a program's binding of the name `intrinsics` does not change what they do. The
vat's own intrinsics hold the vat's [exit
breaker](../../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker),
`intrinsics.exit`, too, which is not in its grant.

The system's namespaces, for general use (what a program reaches for by name, as
opposed to the intrinsics object, which is for the calls that parsing
generates), are the [`core:` import sources](./imports.md#core): `core:base`
holds the built-in
[classes](../../../src/flan-system/skeletons/core/base/Class.flan), each by
name; `core:dataFormats` the [data
formats](../../../src/flan-system/skeletons/core/dataFormats.flan);
`core:errors` the functions which [render
errors](../../../src/flan-system/skeletons/core/errors.flan); `core:guards` the
built-in [guard
constructors](../../../src/flan-system/skeletons/core/guards.flan);
`core:implementation` what [the
implementation](../../../src/flan-system/skeletons/core/implementation.flan)
says of itself; and `core:tty` the [terminal
palettes](../../../src/flan-system/core/tty.flan). Each is a record, the same in
every vat.

```console
$ flan
> stdout.class == base.OutputStream
true
```

## Identity-bearing objects

A value of the [data model](../../flan/values.md) is data: it is what it holds, two
of them with the same content are [equal](../../flan/values.md#equality),
and there is nothing else to tell them apart. An **identity-bearing object**
is a value that is not data: it is equal only to itself. There are two kinds
of them:

* An [`iota`](../../../src/flan-system/skeletons/core/base/Iota.flan) is an
  identity and nothing more. It has a **sequence number**, an
  [`int`](../../../src/flan-system/skeletons/core/base/Int.flan), which
  `.sequence` yields, and it may have a name, which `.name` yields.
* An [`object`](../../../src/flan-system/skeletons/core/base/Object.flan) has an
  `iota` of its own, which `.iota` yields, and the object's sequence number is
  that `iota`'s. A
  [function](../../../src/flan-system/skeletons/core/base/Function.flan) is an
  object, and so are a
  [stream](../../../src/flan-system/skeletons/core/base/OutputStream.flan), a
  [data format](../../../src/flan-system/skeletons/core/dataFormats.flan), the
  [intrinsics
  object](../../../src/flan-system/skeletons/core/base/Intrinsics.flan), and a
  [class](../../../src/flan-system/skeletons/core/base/Class.flan); which of
  them an object is, is its class, which `.class` yields.

Sequence numbers are given out by the vat, in the order in which its `iota`s are
made, those of its built-in objects before any which a program makes (see
[sequence
numbers](../../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers));
[`intrinsics.iota()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota)
is the one method that makes an `iota` alone.

```console
$ flan
> intrinsics.iota().sequence < intrinsics.iota().sequence
true
> stdout.iota :<: intrinsics.iota()
true
```

An identity-bearing object is a value like any other in most respects: it
can be an array element, a record value, a pickle's payload, or an
argument, `.class` yields its class, and it takes `.hash()`. It
differs where data is required:

* It cannot be written as [FVAL1](../../formats/fval1/README.md),
  [FVJ1](../../formats/fvj1.md), or [JSON](../../formats/json.md), alone or
  inside another value: each is a [runtime
  error](../../flan/errors.md#fval1-encoding-errors). The [`debug`
  form](../../formats/debug.md) writes it.
* It has no syntax: a program gets one from the environment or from a call.
* The [`fid1`](../../formats/hashing.md#the-fid1-algorithm) hash algorithm
  hashes data, so hashing an identity-bearing object with it, or a value
  with one inside, is a runtime error. The
  [`flan`](../../formats/hashing.md#the-flan-algorithm) algorithm hashes
  one, by its sequence number.

## References

* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion, a single thread of
  control together with the objects it hosts, each object hosted by exactly
  one vat.
