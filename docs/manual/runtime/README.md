Runtime library
===============

The [data model](../data-model) defines values, [Flan](../flan), built on the
[FVAL1](../formats/fval1) value syntax, defines the programs that compute with
them, and the **language runtime** is what evaluates those. A context that
invokes the runtime, such as the `fvi` or `flan` tool or a program embedding the
`flan` library, provides more than Flan: the bindings a program starts from,
and values which exist only at run time and describe the context itself. This
section covers that **runtime library**: what a context provides beyond Flan,
and how such values behave.

Contents:

* [Import sources](./imports.md): what a program imports names from: the
  `core:` namespaces and the `sys:` modules; and the vat's grant, its
  capabilities, which no import reaches.
* [`args`, `argv`, and `env`](./args.md): the arguments handed to the
  evaluation, the raw arguments of the invocation, and the environment
  variables.
* [`iota`](./iota.md): the type of the least thing that has identity, and
  `intrinsics.iota()`, which makes one.
* [`object`](./object.md): the type of a thing which has an `iota`.
* [Classes](./class.md): the objects `.class` yields, which say what a
  value does; and `core:base`, where a program finds them.
* [Functions](./function.md): the objects that can be called.
* [Streams](./streams.md): the objects `stdout` and `stderr`, which a program
  prints to, and `stdin`, which it reads from.
* [`debugState`](./debug-state.md): the object which writes a value in the
  `debug` form showing objects' state, a capability a host may grant.
* [Data formats](./data-formats.md): `core:dataFormats`, the formats a
  program reads values from a stream in, and prints them to one in.
* [Terminal palettes](./tty.md): `core:tty`, the default palettes and what
  a program needs to choose a palette for a terminal as `fvi` does.
* [Breakers](./breaker.md): the objects a `block` makes, whose `break`
  ends it early.
* [Errors](./error.md): the objects a `throw` throws and a `catch` catches,
  of the class `Error`.
* [Rendering errors](./errors.md): `core:errors`, the functions which render
  an error's problem and location as text.
* [The implementation](./implementation.md): `core:implementation`, the
  build (its name and version) and the limits of the implementation running
  a program.
* [Command-line options](./options.md): `sys:options`, which parses a
  command's arguments against a description of its options.
* [The file system](./file-system.md): the object through which a program
  opens files, as streams.
* [The terminal](./terminal.md): the object through which a program reaches
  the controlling terminal: whether there is one, and its background color.
* [Making vats](./vats.md): `vats`, the object through which a program runs
  another program in a vat of its own, and calls it.
* [`intrinsics`](./intrinsics.md): the object whose methods the
  comparison, arithmetic, and bitwise operators, messages, and the pickle,
  array, and record literals with expressions in them call.
* [Comparisons](./comparison.md): the intrinsics object's comparison
  methods, which the comparison operators call: `:==:` and `:!=:`, which say
  whether two values are equal; `:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:`,
  which say how two values are ordered; and `==`, `!=`, `<`, `<=`, `>`,
  `>=`, and `<=>`, which compare two values of one type.

## Runtime values

A runtime value is a [`pickle`](../data-model/pickle.md) whose tag is in
the `core.` namespace, which is reserved by convention for the system rather
than applications (see [the `core.`
namespace](../data-model/pickle.md#the-core-namespace)), and whose payload is
a record of what it describes. It is a pickle so that it
needs no type of its own: `.type` is `@pickle`, and `.tag` and `.payload`
work as for any pickle. Each page here also names shortcut getters for the
payload's fields.

Being a pickle, a runtime value is hashed and compared like any other: it has
a hash, and a pickle written in a program with the same tag and payload is
equal to it and indistinguishable from it afterward. It is not meant for
interchange, and its tag has a prefix and no version, the recommended form of a
tag outside interchange. Such a tag is outside the interchange syntax, since the
[type tag syntax](../data-model/README.md#tags) of the interchange formats
requires a version: so FVAL1 and [FVJ1](../formats/fvj1.md) both report an error
on writing it, by the tag alone, and the [`debug` form](../formats/debug.md) is
how it is written out (for debugging). FVAL1 does not read it either; a program
can write it, since Flan reads such tags. The `core.` convention is only that:
Flan accepts a `core.` tag like any other, a `core.` tag with a version is a
type tag that FVAL1 and FVJ1 carry, and the bare name `core` has no special
meaning.

## Vats

A **vat** is where a program runs: one thread of control, and the
[identity-bearing objects](#identity-bearing-objects) made in it. Evaluation
in a vat is deterministic: nothing in a vat varies from one run of the same
program to another but what comes in from outside it as explicit input, such
as the values `fvi` reads and the [`args`, `argv`, and `env`](./args.md) the
host provides.
So the order in which a program makes its objects is the same in every run
and in every implementation, and so are their
[sequence numbers](#identity-bearing-objects).

One run of `fvi` is one vat, however many values it reads. A program
embedding the library makes a vat (`Vat`) and evaluates in environments made
from the vat's global environment. A program granted
[`vats`](./vats.md) makes vats of its own, each running another program.

An object means something only in its own vat. Nothing tells the objects of
two vats apart, or says which vat an object is of: two vats give the same
sequence numbers to unrelated objects. Keeping vats apart, and identifying
one durably, is the business of whatever runs them.

## The global environment

A program's **global environment** binds no names: a program
[imports](../flan/imports.md#imports) what it uses from the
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
[`const` declarations](../flan/declarations.md#const-declarations).

Every vat has its **built-in objects**, which its grant holds, each under
its name (beside `args`, `argv`, and `env`; see
[the grant](./imports.md#the-grant)):

| Name         | What it is |
|:-------------|:-----------|
| `stdout`     | An output stream: [the standard output](./streams.md), where the context has one |
| `stderr`     | An output stream: [the standard error](./streams.md), where the context has one |
| `stdin`      | An input stream: [the standard input](./streams.md#input-streams), where the context has one |
| `fileSystem` | An object: [the file system](./file-system.md), where the context gives one |
| `terminal`   | An object: [the terminal](./terminal.md), always (answering as "no terminal" where the context gives none) |
| `vats`       | An object: [the capability to make vats](./vats.md), where the context grants it |
| `debugState` | An object: [the `debug` that shows object state](./debug-state.md), where the context grants it |

The [intrinsics object](./intrinsics.md), which each vat has its own of, is
what every program has as `intrinsics`. (`core:intrinsics` holds the
standard set, the same in every vat.)
The comparison, arithmetic, and bitwise operators, messages, and the
pickle, array, and record literals with expressions in them call its
methods without any name being looked up (see
[Flan AST types](../flan/ast/intrinsics-object.md)), so a program's
binding of the name `intrinsics` does not change what they do. The vat's
own intrinsics hold the vat's [exit breaker](./breaker.md#the-exit-breaker),
`intrinsics.exit`, too, which is not in its grant.

The system's namespaces, for general use (what a program reaches for by
name, as opposed to the intrinsics object, which is for the calls that
parsing generates), are the [`core:` import sources](./imports.md#core):
`core:base` holds the built-in [classes](./class.md), each by name;
`core:dataFormats` the [data formats](./data-formats.md); `core:errors` the
functions which [render errors](./errors.md); `core:implementation` what [the
implementation](./implementation.md) says of itself; and `core:tty` the
[terminal palettes](./tty.md). Each is a record, the same in every vat.

```console
$ flan --eval 'stdout.class == base.OutputStream'
true
```

## Identity-bearing objects

A value of the [data model](../data-model) is data: it is what it holds, two
of them with the same content are [equal](../data-model/README.md#equality),
and there is nothing else to tell them apart. An **identity-bearing object**
is a value that is not data: it is equal only to itself. There are two types
of them:

* An [`iota`](./iota.md) is an identity and nothing more. It has a **sequence
  number**, an [`int`](../data-model/int.md), which `.sequence` yields, and
  it may have a name, which `.name` yields.
* An [`object`](./object.md) has an `iota` of its own, which `.iota` yields,
  and the object's sequence number is that `iota`'s. A
  [function](./function.md) is an object, and so are a
  [stream](./streams.md), the [intrinsics object](./intrinsics.md), and a
  [class](./class.md); which of them an object is, is its class, which
  `.class` yields.

Sequence numbers are given out by the vat. The first `iota` a program makes
has the number `0` (for a [top-level program](./vats.md#top-level-programs),
its face and the face's class make the first ones), and each one after it
the number one more than the one before, given at the moment it is made;
[`intrinsics.iota()`](./iota.md#making-one) is the one method that makes
one. The built-in objects are made with the vat,
before any program runs, and their `iota`s have negative numbers, so that
none has the number of an `iota` a program makes. So do the values which
the implementation makes for a program, and which the program did not
write, such as the functions which run a top-level program in a vat (see
[vats](./vats.md#top-level-programs)): each has a negative number of its
own, apart from the built-in objects'. Within a vat, no two `iota`s have
the same number.

```console
$ flan --eval '[intrinsics.iota().sequence, intrinsics.iota().sequence, stdout.iota.sequence < 0]'
[
  0,
  1,
  true
]
```

An identity-bearing object is a value like any other in most respects: it
can be an array element, a record value, a pickle's payload, or an
argument, `.type` yields its type's symbol, and it takes `.hash()`. It
differs where data is required:

* It cannot be written as [FVAL1](../formats/fval1/README.md),
  [FVJ1](../formats/fvj1.md), or [JSON](../formats/json.md), alone or inside
  another value: each is a
  [runtime error](../flan/errors.md#fval1-encoding-errors). The
  [`debug` form](../formats/debug.md) writes it.
* It has no syntax: a program gets one from the environment or from a call.
* The [`fid1`](../data-model/hashing.md#the-fid1-algorithm) hash algorithm
  hashes data, so hashing an identity-bearing object with it, or a value
  with one inside, is a runtime error. The
  [`flan`](../data-model/hashing.md#the-flan-algorithm) algorithm hashes
  one, by its sequence number.

## References

* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion, a single thread of
  control together with the objects it hosts, each object hosted by exactly
  one vat.
