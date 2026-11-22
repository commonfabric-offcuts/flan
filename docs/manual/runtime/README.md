Runtime library
===============

The [data model](../data-model) defines values, [Flan](../flan), built on the
[FVAL1](../formats/fval1) value syntax, defines the expressions that navigate
and compute them, and the **language runtime** is what evaluates those. A
context that invokes the runtime, such as the `fvi` tool or a program embedding
the `fabrival` library, provides more than Flan: the bindings an expression
starts from, and values which exist only at run time and describe the context
itself. This section covers that **runtime library**: what a context provides
beyond Flan, and how such values behave.

Contents:

* [`globals`](./globals.md): the environment variables, the raw arguments of
  the invocation, and the arguments handed to the evaluation.
* [`iota`](./iota.md): the type of the least thing that has identity, and the
  function `iota`, which makes one.
* [`object`](./object.md): the type of a thing which has an `iota`.
* [Functions](./function.md): the objects that can be called.
* [Streams](./streams.md): the objects `stdout` and `stderr`, which a program
  prints to.
* [Comparison functions](./comparison.md): the functions `op :==:` and
  `op :!=:`, which say whether two values are equal; `op :<=>:`, `op :<:`,
  `op :<=:`, `op :>:`, and `op :>=:`, which say how two values are ordered;
  and `op ==`, `op !=`, `op <`, `op <=`, `op >`, `op >=`, and `op <=>`,
  which compare two values of one shape.

## Runtime values

A runtime value is an [`instance`](../data-model/instance.md) whose tag is in
the `core.` namespace, which the standard execution environment reserves by
convention (see [the `core.`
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

The built-in objects, each with the name and the sequence number of its
`iota`:

| Name      | Sequence number | What it is                                  |
|:----------|----------------:|:--------------------------------------------|
| `iota`    | `-1` | A function: [`iota`](./iota.md#the-function-iota)      |
| `stdout`  | `-2` | A stream: [the standard output](./streams.md)           |
| `stderr`  | `-3` | A stream: [the standard error](./streams.md)            |
| `op :==:` | `-4` | A function: [equal](./comparison.md)                    |
| `op :!=:` | `-5` | A function: [not equal](./comparison.md)                |
| `op ==`   | `-6` | A function: [equal, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op !=`   | `-7` | A function: [not equal, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op :<:`  | `-8` | A function: [before](./comparison.md#the-ordering-functions) |
| `op :<=:` | `-9` | A function: [before or equal](./comparison.md#the-ordering-functions) |
| `op :>:`  | `-10` | A function: [after](./comparison.md#the-ordering-functions) |
| `op :>=:` | `-11` | A function: [after or equal](./comparison.md#the-ordering-functions) |
| `op :<=>:` | `-12` | A function: [the trinary compare](./comparison.md#the-ordering-functions) |
| `op <`    | `-13` | A function: [before, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op <=`   | `-14` | A function: [before or equal, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op >`    | `-15` | A function: [after, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op >=`   | `-16` | A function: [after or equal, of two of one shape](./comparison.md#the-intra-type-functions) |
| `op <=>`  | `-17` | A function: [the quaternary compare](./comparison.md#the-intra-type-functions) |

A name which is not an identifier, such as `op :==:`, is referred to with
[`#ident("<name>")`](../flan/README.md#expressions).

The table is added to only at its end, each new object taking the next
number down, so that an object's number never changes.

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
  and the object's sequence number is that `iota`'s: `iota.iota.sequence` is
  `-1`. A [function](./function.md) is an object, and so is a
  [stream](./streams.md); which of them an object is, is its class, which
  `.class` yields.

Sequence numbers are given out by the vat. Each object a program makes takes
the next number, counting up from `0`, at the moment it is made; a call of
the function `iota` is the one operation that makes one. The built-in
objects are made with the vat, before any program runs, and their `iota`s
have the negative numbers the table above gives. Within a vat, no two `iota`s
have the same number.

```
$ fvi --no-read --write-format=compact 'iota().sequence; iota().sequence; iota.iota.sequence'
0
1
-1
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
