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
  `core:` namespaces, and `cap:`, the vat's capabilities.
* [`globals`](./globals.md): the environment variables, the raw arguments of
  the invocation, and the arguments handed to the evaluation.
* [`iota`](./iota.md): the type of the least thing that has identity, and the
  function `iota`, which makes one.
* [`object`](./object.md): the type of a thing which has an `iota`.
* [Classes](./class.md): the objects `.class` yields, which say what an
  object does; and `core`, where a program finds them.
* [Functions](./function.md): the objects that can be called.
* [Streams](./streams.md): the objects `stdout` and `stderr`, which a program
  prints to, and `stdin`, which it reads from.
* [Data formats](./data-formats.md): `core.dataFormats`, the formats a
  program reads values from a stream in, and prints them to one in.
* [Terminal palettes](./tty.md): `core.tty`, the default palettes and what
  a program needs to choose a palette for a terminal as `fvi` does.
* [Breakers](./breaker.md): the objects a `block` makes, whose `break`
  ends it early.
* [The file system](./file-system.md): the object through which a program
  opens files, as streams.
* [The terminal](./terminal.md): the object through which a program reaches
  the controlling terminal: whether there is one, and its background color.
* [`intrinsics`](./intrinsics.md): the object whose methods the
  comparison, arithmetic, and bitwise operators and the instance, array,
  and record literals with expressions in them call.
* [Comparisons](./comparison.md): the intrinsics object's comparison
  methods, which the comparison operators call: `:==:` and `:!=:`, which say
  whether two values are equal; `:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:`,
  which say how two values are ordered; and `==`, `!=`, `<`, `<=`, `>`,
  `>=`, and `<=>`, which compare two values of one type.

## Runtime values

A runtime value is an [`instance`](../data-model/instance.md) whose tag is in
the `core.` namespace, which is reserved by convention for the system rather
than applications (see [the `core.`
namespace](../data-model/instance.md#the-core-namespace)), and whose payload is
a record of what it describes. It is an instance so that it
needs no type of its own: `.type` is `@instance`, and `.tag` and `.payload`
work as for any instance. Each page here also names shortcut getters for the
payload's fields.

Being an instance, a runtime value is hashed and compared like any other: it has
a hash, and an instance written in a program with the same tag and payload is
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
as the values `fvi` reads and the [`globals`](./globals.md) the host builds.
So the order in which a program makes its objects is the same in every run
and in every implementation, and so are their
[sequence numbers](#identity-bearing-objects).

One run of `fvi` is one vat, however many values it reads. A program
embedding the library makes a vat (`Vat`) and evaluates in environments made
from the vat's standard global environment.

An object means something only in its own vat. Nothing tells the objects of
two vats apart, or says which vat an object is of: two vats give the same
sequence numbers to unrelated objects. Keeping vats apart, and identifying
one durably, is the business of whatever runs them.

## The standard global environment

Every vat has a **standard global environment**: the bindings of the built-in
[objects](./object.md), each under its name. An evaluating context binds its
own names over that environment, as `fvi` binds `it` and `globals`. A
program binds names of its own with
[`const` declarations](../flan/README.md#const-declarations), and one may give
a name which is bound here: the statements after it then see the program's
binding, and the object itself is as it was.

The built-in objects, each with its name:

| Name         | What it is |
|:-------------|:-----------|
| `iota`       | A function: [`iota`](./iota.md#the-function-iota) |
| `stdout`     | An output stream: [the standard output](./streams.md), where the context has one |
| `stderr`     | An output stream: [the standard error](./streams.md), where the context has one |
| `intrinsics` | An object: [the intrinsics object](./intrinsics.md) |
| `stdin`      | An input stream: [the standard input](./streams.md#input-streams), where the context has one |
| `fileSystem` | An object: [the file system](./file-system.md), where the context gives one |
| `exit`       | A breaker: [the exit breaker](./breaker.md#the-exit-breaker), where the context gives one |
| `terminal`   | An object: [the terminal](./terminal.md), always (answering as "no terminal" where the context gives none) |
| `core`       | A runtime value: [the system's namespace](#core) |

The comparison, arithmetic, and bitwise operators and the instance,
array, and record literals with expressions in them call the intrinsics
object's methods without looking `intrinsics` up (see
[Flan AST types](../flan/ast.md#the-intrinsics-object)), so a program's
binding of the name does not change what they do.

A program can also [import](../flan/README.md#imports) these, from the
[import sources](./imports.md): the capabilities from `cap:`, and `core`'s
namespaces from `core:`. The global environment is slated to shrink to
nothing, the imports replacing it; until then, both are there.

## `core`

`core` is the system's namespace for general use: what a program reaches
for by name, as opposed to the intrinsics object, which is for the calls
that parsing generates. It holds the built-in [classes](./class.md), each
by name: `core.Function`, `core.Class`, and so on; and the
[data formats](./data-formats.md), as `core.dataFormats`; and
[terminal palettes](./tty.md), as `core.tty`. It may later hold more.

It is a [runtime value](#runtime-values), an instance tagged `core.Core`
whose payload is a record of those by name, with a getter for each; being
data, it has no `iota`. It is the same in every vat. The same namespaces,
as records, are the [`core:` import sources](./imports.md#core): what
`core.dataFormats` holds, `core:dataFormats` binds, and so on.

```
$ fvi --no-read --write-format=compact 'iota.class == core.Function; core.type'
true
@instance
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
has the number `0`, and each one after it the number one more than the one
before, given at the moment it is made; a call of the function `iota` is the
one operation that makes one. The built-in objects are made with the vat,
before any program runs, and their `iota`s have negative numbers, so that
none has the number of an `iota` a program makes. Within a vat, no two
`iota`s have the same number.

```
$ fvi --no-read --write-format=compact 'iota().sequence; iota().sequence; iota.iota.sequence < 0'
0
1
true
```

An identity-bearing object is a value like any other in most respects: it
can be an array element, a record value, an instance's payload, or an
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
