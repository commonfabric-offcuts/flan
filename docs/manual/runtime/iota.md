Runtime library: `iota`
=======================

An `iota` is the least thing that has identity: an
[identity-bearing object](./README.md#identity-bearing-objects) with a
sequence number, which is its identity, and possibly a name. A program makes
one where it needs something that is equal to itself and to nothing else.

## The value

An `iota` is [equal](../data-model/README.md#equality) only to itself: two
`iota`s are never equal, whatever their numbers and names. `.type` yields `@iota`.

Two `iota`s are [ordered](../data-model/README.md#order) by sequence number.

The `iota` of a [built-in object](./README.md#the-global-environment)
has a name, which is the object's: the name `cap:` binds the object under
(the function `iota`, `stdout`, and so on). An `iota` that a program makes has none. A name says
what an `iota` is the `iota` of, and is no part of its identity: it has no
bearing on equality or on [hashing](../data-model/hashing.md#the-flan-algorithm).

## Methods

An `iota` is of the [class](./class.md) `Iota`, which is under `Object`,
and has the [universal methods](../data-model/README.md#universal-methods)
and these:

* `.iota` -- The `iota` itself: an `iota` is its own identity.
* `.sequence` -- The sequence number, an [`int`](../data-model/int.md): `0`
  or more for an `iota` a program made, counting up in the order they were
  made in the [vat](./README.md#vats), and negative for the `iota` of a
  built-in object.
* `.name` -- The name, a [`string`](../data-model/string.md). For an `iota`
  which has none, it [produces `void`](../flan/evaluation.md#producing-void).

```
$ fvi --no-read --write-format=compact 'stdout.iota.name; iota.iota.name; iota().name'
"stdout"
"iota"

$ fvi --no-read '[iota().name]'
program:1:2-12: Cannot use an expression which produces `void` as a method argument.

$ fvi --no-read --write-format=compact '[iota().name ?? "(unnamed)"]'
["(unnamed)"]
```

A [`void` wrangler](../flan/operators.md#the-void-wrangler) gives the name an
alternative, as in the last of those. With a
[`const` declaration](../flan/declarations.md#const-declarations), an `iota` can
be
kept and used more than once:

```
$ fvi --no-read --write-format=compact 'const mine = iota()
[mine.sequence, mine.name ?? "(unnamed)", mine.sequence]'
[0,"(unnamed)",0]
```

An `iota`'s `.iota` is itself: it is its own identity.

```
$ fvi --no-read --write-format=compact 'const mine = iota(); [mine.iota == mine, iota.iota.iota == iota.iota]'
[true,true]
```

## The function `iota`

`iota()` makes an `iota`, with the vat's next sequence number. It is a
[built-in function](./README.md#the-global-environment) of no
arguments, which a program imports from [`cap:`](./imports.md#cap).

```
$ fvi --no-read --write-format=compact 'iota().type; [iota().sequence, iota().sequence]'
@iota
[1,2]

$ fvi --no-read 'iota(1)'
program:1:1-7: Function `iota` takes 0 arguments; got 1.
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes an
`iota` as <code>#iota(<i>name</i>)</code>, or as
<code>#iota(<i>sequence</i>)</code> if it has no name. The interchange formats
do not write one (see [identity-bearing
objects](./README.md#identity-bearing-objects)).

```
$ fvi --no-read --write-format=debug:compact '[iota(), iota(), stdout.iota]'
[#iota(0),#iota(1),#iota(stdout)]
```
