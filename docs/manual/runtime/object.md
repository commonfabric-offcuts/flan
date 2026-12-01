Runtime library: `object`
=========================

An `object` is a thing which has an [`iota`](./iota.md): the `iota` is its
identity, and the object is whatever else it is besides. The objects there
are today are the built-in ones, which the
[standard global environment](./README.md#the-standard-global-environment)
binds: the function `iota`, the streams `stdout`, `stderr`, and `stdin`, and
the [intrinsics object](./intrinsics.md); and the [classes](./class.md).

## The value

An object is an
[identity-bearing object](./README.md#identity-bearing-objects): it is
[equal](../data-model/README.md#equality) only to itself, and in particular
not to its `iota`. `.type` yields `@object`, for every object.

Two objects are [ordered](../data-model/README.md#order) as their `iota`s
are, which is by sequence number.

An object's class is its [shape](../data-model/README.md#shape) for the
[intra-type comparisons](../data-model/README.md#the-intra-type-comparisons),
which compare two objects of one class as they are equal and ordered.
Comparing two objects of different classes that way is an error.

Every object is of a **class**, and an object's class is not its type: a
[function](./function.md) and a [stream](./streams.md) are both of type
`object`, and `.type` does not tell them apart; [`.class`](#methods) does.
A class is itself an object (see [classes](./class.md)). The classes of
objects there are, each reached by name in [`core`](./README.md#core):

* `core.Function` -- A [function](./function.md).
* `core.OutputStream` -- An [output stream](./streams.md).
* `core.InputStream` -- An [input stream](./streams.md#input-streams).
* `core.Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `core.Escaper` -- An [escaper](./escaper.md).
* `core.FileSystem` -- The [file system](./file-system.md).
* `core.Class` -- A [class](./class.md).

What an object does is a matter of its class, which is to say its methods.
Every object has the methods below and the
[universal methods](../data-model/README.md#universal-methods); each class's
page lists what else an object of that class has, and a method an object
does not have is a [runtime error](../flan/errors.md#runtime-error-catalog),
as it is for any value.

An object's name is its `iota`'s: `.iota.name`. A built-in object's `iota`
has one, the name the standard global environment binds the object under.
The name is how the object is written in the `debug` form and named in
messages.

## Methods

* `.class` -- The object's [class](./class.md), itself an object.
* `.iota` -- The object's [`iota`](./iota.md), which is its identity:
  `.iota.sequence` is the object's sequence number, and `.iota.name` its
  name.

```
$ fvi --no-read --write-format=compact 'stdout.type; iota.type; stdout.iota.sequence < 0; stdout.iota.name'
@object
@object
true
"stdout"
```

```
$ fvi --no-read --write-format=compact 'iota.class == core.Function; stdout.class == stderr.class; stdout.class.name'
true
true
@OutputStream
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
