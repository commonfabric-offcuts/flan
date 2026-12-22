Runtime library: `iota`
=======================

An `iota` is the least thing that has identity: an [identity-bearing
object](./README.md#identity-bearing-objects) with a sequence number, which is
its identity, and possibly a name. A program makes one, with
[`intrinsics.iota()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota),
where it needs something that is equal to itself and to nothing else.

## The value

An `iota` is [equal](../data-model/README.md#equality) only to itself: two
`iota`s are never equal, whatever their numbers and names.

Two `iota`s are [ordered](../data-model/README.md#order) by sequence number.
Among the values of other types, an `iota` is in the place of its class's
name, `Iota`, between `Int` and `Message`, and so before every object.

The `iota` of a [built-in object](./README.md#the-global-environment) has a
name, which is the object's: the name a vat's grant holds the object under
(`stdout`, `stdin`, and so on). An `iota` that a program makes has none. A name
says what an `iota` is the `iota` of, and is no part of its identity: it has no
bearing on equality or on
[hashing](../../formats/hashing.md#the-flan-algorithm).

```console
$ flan
> const mine = intrinsics.iota()
> mine == mine
true
> mine == intrinsics.iota()
false
> mine.sequence == mine.sequence
true
```

## Methods

An `iota` is of the [class](./class.md) `Iota`, which is directly under `Any`,
beside `Value` and `Object` (an `iota` is not an object). It has the [universal
methods](../data-model/README.md#universal-methods), and the getters `.sequence`
and `.name`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/Iota.flan) specifies. It has
no `.iota`, which an object has: an `iota` is an identity, rather than having
one.

## Making one

[`intrinsics.iota()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota)
makes an `iota`, with the next sequence number of the [vat](./README.md#vats) it
is evaluated in, as making an object there takes one. Each vat has an
[intrinsics object](./intrinsics.md) of its own, which makes the vat's `iota`s,
and which every program has as `intrinsics` without importing it.

```console
$ flan
> const a = intrinsics.iota()
> const b = intrinsics.iota()
> a.class.name
@Iota
> a.sequence < b.sequence
true
> iota()
entry5:1:1-4: Unbound variable: `iota`; make an `iota` with `intrinsics.iota()`.
```

## Sequence numbers

A program can observe the sequence numbers: by `.sequence`, in the [`debug`
form](../../formats/debug.md#identity-bearing-objects), in the
[order](./comparison.md) of `iota`s and objects, and in a [`flan`
hash](../../formats/hashing.md#the-flan-algorithm). So each number which a
program can observe is specified here, and is the same in every implementation.
No two `iota`s which one vat can observe have the same number.

The numbers from `0` up are the **vat's sequence**. An `iota` made in the vat,
on its own or as that of an object, takes the next one as it is made. So of two,
the one made first has the smaller number:

* First the vat's [intrinsics object](./intrinsics.md), `intrinsics`, which is
  `0`, and its [exit
  breaker](../../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker),
  `intrinsics.exit`, which is `1`, in every vat.
* Then what the vat is [granted](./vats.md#the-grant), as [below](#a-grants).
* Then what the program makes, and what is made in the vat [as the program
  runs](#as-a-program-runs).

The system's own things, such as the built-in classes, are numbered [below
`0`](#the-systems-own).

```console
$ flan
> const first = intrinsics.iota()
> const f = fn () => 1
> const last = intrinsics.iota()
> [first.sequence, f.iota.sequence, last.sequence]
[
  10,
  11,
  12
]
> [intrinsics.iota.sequence, stdout.iota.sequence]
[
  0,
  7
]
```

### A grant's

The objects and `iota`s in a vat's grant are numbered in the order of the
grant's keys, as a record has them, and **depth first**: an array's elements in
order, a record's values in the order of its keys, a pickle's payload, a
message's positional arguments and then its keyword ones, and an object before
one of its own, as `debugger` is before its `format`. One which is there twice
is numbered once, and one which the program does not use is numbered all the
same.

So the built-in objects which an evaluating context grants have these numbers,
where it grants all of them, as `flan` does:

| Object            | Number |
|:------------------|-------:|
| `intrinsics`      |    `0` |
| `intrinsics.exit` |    `1` |
| `debugger`        |    `2` |
| `debugger.format` |    `3` |
| `fileSystem`      |    `4` |
| `stderr`          |    `5` |
| `stdin`           |    `6` |
| `stdout`          |    `7` |
| `terminal`        |    `8` |
| `vats`            |    `9` |

One which is not granted takes no number. So the first `iota` that a program
makes is `10` in `flan`, whether the program is from a file, on the command
line, or typed in an interactive session; `9` in [`fvi`](../../tools/fvi.md),
which does not grant `vats`; and `2` in a vat which [`vats.make()`](./vats.md)
makes with no grant.

### As a program runs

Each of these takes the vat's next number:

* An `iota` which `intrinsics.iota()` makes.
* A function, as its expression is evaluated, or, for a function statement, as
  the run of adjacent function and class statements which it is in is reached,
  in the order of the text.
* A class, and then its metaclass, likewise. As the class is
  [initialized](../../flan/initialization.md#class-initialization), so does each
  of its static helper functions: those of its topmost superclass's part first,
  and its own last, each class's in the order of the text.
* An object of a class which a program defines, and then each of its helper
  functions, those of its topmost class's part first, each class's in the order
  of the text, before any of its construction runs.
* A [breaker](../../../src/flan-system/skeletons/core/base/Breaker.flan), as its
  block's evaluation begins, if the program refers to it anywhere in the block
  other than to call its `break`: as `breaker k` does, and `break k` does not.
* An [`Error`](../../../src/flan-system/skeletons/core/base/Error.flan), as `new
  Error(...)` or a `throw` of a pickle makes it. One which is made of an error
  which the system raises takes its number as the error leaves the function it
  arose in, after any `finally` there, or else as a `try` catches it, whether or
  not the `catch` names it. If it has a cause which is made with it, the cause
  is next.
* An object which a built-in makes and gives the program, such as a stream which
  `fileSystem` opens, a guard, or a `Vat`, as it is made.
* What an object or `iota` of another vat is in this one, as it [crosses into
  it](./vats.md#what-crosses): the arguments of the vat's `init` or of a call,
  the positional ones in order and then the keyword ones in the order of their
  keywords, or a result, each depth first, as a grant is. An `Error` is before
  the objects in its problem, its cause, and those in its stack, in that order.

Nothing else takes a number. An object which no program can reach has none to
observe: the functions which are a class's methods and constructors, a breaker
which a program only breaks to, what a `core:` function makes for its own use,
or what `fvi` writes its results with.

```console
$ flan
> class Point { const x; constructor(x) {}; public "get x"() => x }
> const p = new Point(1)
> [Point, Point.class, p, fn () => 1].map(fn (-, v) => v.iota.sequence)
[
  10,
  11,
  12,
  13
]
```

### The system's own

What the system has the same in every vat is numbered below `0`, in the order of
its **unique names** (by code point, as a record's keys are), so that the last
is `-1`. That is everything which a `core:` [source](./imports.md) exports and
which has an `iota` (a class, a function, a data format, and `core:intrinsics`'
standard set), and each built-in class's metaclass.

* The unique name of what a source exports is the source, a `.`, and the name
  which it is exported under: `core:base.Int`, `core:dataFormats.fval1`,
  `core:errors.messageOf`, `core:intrinsics.intrinsics`, `core:options.parse`.
* A metaclass's is its class's, and then `.class`: `core:base.Int.class`.
* A vat made of a [top-level program](./vats.md#top-level-programs), as `fvi`'s
  is, has four things more, named as though a source `vat:` exported them. They
  sort last, and so are `-4` through `-1`: `vat:emit`, the emit function; and
  `vat:face`, `vat:face.class`, and `vat:face.class.class`, the vat's face, its
  class, and its metaclass. Each such vat has its own.

It makes no difference whether a source is built in or written in Flan, or
whether, or when, a program imports it: no import changes the number of anything
which a program makes. What a source written in Flan makes and does not export,
no program can reach.

```console
$ flan
> [Any, Any.class, Array].map(fn (-, c) => c.iota.sequence)
[
  -105,
  -104,
  -103
]
> import { parse } from core:options
> parse.iota.sequence
-8
> intrinsics.iota().sequence
11

$ fvi --no-read '#ident("emit result").iota.sequence'
-4
```

## Output forms

The [`debug` form](../../formats/debug.md#identity-bearing-objects) writes an
`iota` as <code>#Iota(<i>name</i>)</code>, or as
<code>#Iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

```console
$ flan
> intrinsics.iota()
#Iota(10)
> intrinsics.iota()
#Iota(11)
> stdout.iota
#Iota(stdout)
```
