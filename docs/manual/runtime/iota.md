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

A vat gives each `iota` it makes a distinct sequence number, so no two `iota`s
observable together in one vat have the same number. For `iota`s a program
makes -- with `intrinsics.iota()` and by making objects -- the one made first
has the smaller sequence number. Built-in objects and the objects a vat is
granted are made before anything a program makes, so their `iota`s have
smaller sequence numbers than any the program makes.

Exact sequence numbers, and the order among built-in or system-made objects,
are not specified: what the runtime makes in a vat, and in what order, is the
implementation's, so a program's own `iota`s need not start at any fixed
number, or follow one another without a gap. Code can observe the numbers all
the same, so this is one of the gaps which
[determinism](./README.md#determinism) lists.

```console
$ flan
> const first = intrinsics.iota()
> const f = fn () => 1
> const last = intrinsics.iota()
> first :<: f.iota
true
> f.iota :<: last
true
> stdout.iota :<: first
true
```

## Output forms

The [`debug` form](../../formats/debug.md#identity-bearing-objects) writes an
`iota` as <code>#Iota(<i>name</i>)</code>, or as
<code>#Iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

<!-- examples: skip: exact sequence numbers are not specified -->
```console
$ flan
> intrinsics.iota()
#Iota(10)
> intrinsics.iota()
#Iota(11)
> stdout.iota
#Iota(stdout)
```
