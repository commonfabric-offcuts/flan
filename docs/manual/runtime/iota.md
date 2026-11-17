Runtime library: `iota`
=======================

An `iota` is the least thing that has identity: an
[identity-bearing object](./README.md#identity-bearing-objects) with a
sequence number and nothing else. A program makes one where it needs
something that is equal to itself and to nothing else.

## The value

An `iota` is equal only to itself: two `iota`s are never equal, whatever
their numbers. `.type` yields `@iota`.

## Accessors

* `.sequence` -- The sequence number, an [`int`](../data-model/int.md): `0`
  or more for an `iota` a program made, counting up in the order they were
  made in the [vat](./README.md#vats), and negative for the `iota` of a
  built-in function.

An `iota` has no `.iota`: it is its own identity.

## The function `iota`

`iota()` makes an `iota`, with the vat's next sequence number. It is a
[built-in function](./README.md#the-standard-global-environment) of no
arguments, bound as `iota` in the standard global environment.

```
$ fvi --no-read --write-format=compact 'iota().type; [iota().sequence, iota().sequence]'
@iota
[1,2]

$ fvi --no-read 'iota(1)'
fvi: In call `(1)`: Function `iota` takes 0 arguments; got 1.
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes an
`iota` as `#iota(<sequence>)`. The interchange formats do not write one (see
[identity-bearing objects](./README.md#identity-bearing-objects)).

```
$ fvi --no-read --write-format=debug:compact '[iota(), iota()]'
[#iota(0),#iota(1)]
```
