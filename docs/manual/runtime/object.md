Runtime library: `object`
=========================

An `object` is a thing which has an [`iota`](./iota.md): the `iota` is its
identity, and the object is whatever else it is besides. The objects there
are today are the built-in ones, which the
[standard global environment](./README.md#the-standard-global-environment)
binds: the function `iota`, the streams `stdout` and `stderr`, and the
[comparison functions](./comparison.md).

## The value

An object is an
[identity-bearing object](./README.md#identity-bearing-objects): it is
[equal](../data-model/README.md#equality) only to itself, and in particular
not to its `iota`. `.type` yields `@object`, for every object.

Two objects are [ordered](../data-model/README.md#order) as their `iota`s
are, which is by sequence number.

Objects are of different kinds, and an object's kind is not its type: a
[function](./function.md) and a [stream](./streams.md) are both of type
`object`, and `.type` does not tell them apart. What tells them apart is what
they do, which is to say their methods. Every object has the methods below
and the [universal methods](../data-model/README.md#universal-methods); each
kind's page lists what else an object of that kind has, and a method an
object does not have is a
[runtime error](../flan/errors.md#runtime-error-catalog), as it is for any
value.

An object's name is its `iota`'s: `.iota.name`. A built-in object's `iota`
has one, the name the standard global environment binds the object under.
The name is how the object is written in the `debug` form and named in
messages.

## Methods

* `.iota` -- The object's [`iota`](./iota.md), which is its identity:
  `.iota.sequence` is the object's sequence number, and `.iota.name` its
  name.

```
$ fvi --no-read --write-format=compact 'stdout.type; iota.type; stdout.iota.sequence; stdout.iota.name'
@object
@object
-2
"stdout"
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes an
object as `#object(<name>)`, with its `iota`'s name. The interchange formats
do not write one (see
[identity-bearing objects](./README.md#identity-bearing-objects)).

```
$ fvi --no-read --write-format=debug:compact '[iota, stdout, stdout.iota]'
[#object(iota),#object(stdout),#iota(stdout)]
```
