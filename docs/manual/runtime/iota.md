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

An `iota` is of the [class](./class.md) `Iota`, which is directly under
`Any`, beside `Value` and `Object` (an `iota` is not an object), and has
the [universal methods](../data-model/README.md#universal-methods) and
these:

* `.iota :: Iota` -- The `iota` itself: an `iota` is its own identity.
* `.sequence :: Int` -- The [sequence number](#sequence-numbers): `0` or
  more for an `iota` the [vat](./README.md#vats) made, and negative for the
  `iota` of a built-in object.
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
[10,"(unnamed)",10]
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
$ flan --eval '[intrinsics.iota().class.name, [intrinsics.iota().sequence, intrinsics.iota().sequence]]'
[
  @Iota,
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

## Sequence numbers

A vat numbers its `iota`s in the order it makes them: of two `iota`s of
one vat, the one made first has the smaller sequence number, and no two
have the same number. That holds for every `iota` a vat makes, from `0`
up: those a program makes, with `intrinsics.iota()` and by making objects;
those its [desugaring](../flan/desugaring.md) makes, such as its init
function; those of a `core:` source's members [written in
Flan](./imports.md#sources-written-in-flan), made when the vat first
imports them; and those of the values the runtime makes in the vat on its
own account, such as the [forwarder](./vats.md#what-crosses) an object of
another vat arrives as. The [built-in
objects](./README.md#the-global-environment) are made with the vat, before
anything else in it, and their `iota`s have negative numbers, smaller than
any other's.

Which number an `iota` has, beyond that order, is not specified: what the
runtime makes in a vat, and when, is the implementation's, so the numbers
of a program's own `iota`s need not start at `0`, or follow one another
without a gap. The examples on these pages show the numbers this
implementation gives.

```console
$ flan --eval 'const first = intrinsics.iota()
const f = fn () => 1
const last = intrinsics.iota()
=> [first :<: f.iota, f.iota :<: last, stdout.iota :<: first]'
[
  true,
  true,
  true
]
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes an
`iota` as <code>#iota(<i>name</i>)</code>, or as
<code>#iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

```console
$ fvi --no-read --write-format=debug:compact '[intrinsics.iota(), intrinsics.iota(), stdout.iota]'
[#iota(10),#iota(11),#iota(stdout)]
```
