Runtime library: `iota`
=======================

An `iota` is the least thing that has identity: an
[identity-bearing object](./README.md#identity-bearing-objects) with a
sequence number, which is its identity, and possibly a name. A program makes
one, with [`intrinsics.iota()`](#making-one), where it needs something that
is equal to itself and to nothing else.

## The value

An `iota` is [equal](../data-model/README.md#equality) only to itself: two
`iota`s are never equal, whatever their numbers and names. `.type` yields `@iota`.

Two `iota`s are [ordered](../data-model/README.md#order) by sequence number.

The `iota` of a [built-in object](./README.md#the-global-environment)
has a name, which is the object's: the name a vat's grant holds the object
under
(`stdout`, `stdin`, and so on). An `iota` that a program makes has none. A
name says what an `iota` is the `iota` of, and is no part of its identity: it has no
bearing on equality or on [hashing](../data-model/hashing.md#the-flan-algorithm).

## Methods

An `iota` is of the [class](./class.md) `Iota`, which is under `Object`,
and has the [universal methods](../data-model/README.md#universal-methods)
and these:

* `.iota :: Iota` -- The `iota` itself: an `iota` is its own identity.
* `.sequence :: Int` -- The sequence number: `0`
  or more for an `iota` a program made, counting up in the order they were
  made in the [vat](./README.md#vats), and negative for the `iota` of a
  built-in object.
* `.name :: String | void` -- The name. For an `iota`
  which has none, it [produces `void`](../flan/evaluation.md#producing-void).

```console
$ fvi --no-read --write-format=compact 'stdout.iota.name; stderr.iota.name; intrinsics.iota().name'
"stdout"
"stderr"

$ flan --eval '[intrinsics.iota().name]'
program:1:2-23: Cannot use an expression which produces `void` as a method argument.

$ flan --eval '[intrinsics.iota().name ?? "(unnamed)"]'
[
  "(unnamed)"
]
```

A [`void` wrangler](../flan/operators.md#the-void-wrangler) gives the name an
alternative, as in the last of those. With a
[`const` declaration](../flan/declarations.md#const-declarations), an `iota` can
be
kept and used more than once:

```console
$ fvi --no-read --write-format=compact 'const mine = intrinsics.iota()
[mine.sequence, mine.name ?? "(unnamed)", mine.sequence]'
[9,"(unnamed)",9]
```

An `iota`'s `.iota` is itself: it is its own identity.

```console
$ fvi --no-read --write-format=compact 'const mine = intrinsics.iota(); [mine.iota == mine, stdout.iota.iota == stdout.iota]'
[true,true]
```

## Making one

<code>intrinsics.iota()</code> makes an `iota`, with the next sequence
number of the [vat](./README.md#vats) it is evaluated in, as making an object
there takes one. It is a method of the [intrinsics
object](./intrinsics.md#methods), which every program has as
`intrinsics` without importing it, and which each vat has its own of: the
vat's intrinsics make the vat's `iota`s. It takes no arguments.

```console
$ flan --eval '[intrinsics.iota().type, [intrinsics.iota().sequence, intrinsics.iota().sequence]]'
[
  @iota,
  [
    1,
    2
  ]
]

$ flan --eval 'intrinsics.iota(1)'
program:1:1-18: Method `.iota()` takes 0 arguments; got 1.

$ flan --eval 'iota()'
program:1:1-4: Unbound variable: `iota`; make an `iota` with `intrinsics.iota()`.
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes an
`iota` as <code>#iota(<i>name</i>)</code>, or as
<code>#iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

```console
$ fvi --no-read --write-format=debug:compact '[intrinsics.iota(), intrinsics.iota(), stdout.iota]'
[#iota(9),#iota(10),#iota(stdout)]
```
