Runtime library: `iota`
=======================

An `iota` is the least thing that has identity: an
[identity-bearing object](./README.md#identity-bearing-objects) with a
sequence number, which is its identity, and possibly a name. A program makes
one, with [`intrinsics.iota()`](#making-one), where it needs something that
is equal to itself and to nothing else.

## The value

An `iota` is [equal](../data-model/README.md#equality) only to itself: two
`iota`s are never equal, whatever their numbers and names.

Two `iota`s are [ordered](../data-model/README.md#order) by sequence number.
Among the values of other types, an `iota` is in the place of its class's
name, `Iota`, between `Int` and `Message`, and so before every object.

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
these (but no `.iota`, which an object has: an `iota` is an identity,
rather than having one):

* `.sequence :: Int` -- The [sequence number](#sequence-numbers), an `int`
  unique within the [vat](./README.md#vats).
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
[mine == mine, mine.name ?? "(unnamed)", mine.sequence == mine.sequence]'
[true,"(unnamed)",true]
```

## Making one

<code>intrinsics.iota()</code> makes an `iota`, with the next sequence
number of the [vat](./README.md#vats) it is evaluated in, as making an object
there takes one. It is a method of the [intrinsics
object](./intrinsics.md#methods), which every program has as
`intrinsics` without importing it, and which each vat has its own of: the
vat's intrinsics make the vat's `iota`s. It takes no arguments.

```console
$ flan --eval 'const a = intrinsics.iota()
const b = intrinsics.iota()
=> [a.class.name, a.sequence < b.sequence, b.sequence - a.sequence]'
[
  @Iota,
  true,
  1
]

$ flan --eval 'intrinsics.iota(1)'
program:1:1-18: Method `.iota()` takes 0 arguments; got 1.

$ flan --eval 'iota()'
program:1:1-4: Unbound variable: `iota`; make an `iota` with `intrinsics.iota()`.
```

## Sequence numbers

A vat gives each `iota` it makes a distinct sequence number, so no two `iota`s
observable together in one vat have the same number. For `iota`s a program
makes -- with `intrinsics.iota()` and by making objects -- the one made first
has the smaller sequence number. Built-in objects and the objects a vat is
granted are made before anything a program makes, so their `iota`s have
smaller sequence numbers than any the program makes.

Exact sequence numbers, and the order among built-in or system-made objects,
are not specified: what the runtime makes in a vat, and in what order, is the
implementation's, so a program's own `iota`s need not start at any fixed
number, or follow one another without a gap.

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
`iota` as <code>#Iota(<i>name</i>)</code>, or as
<code>#Iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

<!-- examples: skip: exact sequence numbers are not specified -->
```console
$ fvi --no-read --write-format=debug:compact '[intrinsics.iota(), intrinsics.iota(), stdout.iota]'
[#Iota(10),#Iota(11),#Iota(stdout)]
```
