Runtime library: `object`
=========================

An `object` is a thing which has an [`iota`](./iota.md): the `iota` is its
identity, and the object is whatever else it is besides. Some objects are built
in, which a program is granted or imports: in its vat's
[grant](./imports.md#the-grant), the streams `stdout`, `stderr`, and `stdin`,
the [file system](../../../src/flan-system/skeletons/core/base/FileSystem.flan)
where the context gives one, and the [terminal
object](../../../src/flan-system/skeletons/core/base/Terminal.flan); from the
[`core:` sources](./imports.md#core), the [intrinsics object](./intrinsics.md),
the [classes](./class.md), the [data formats](./data-formats.md), and the
functions of [`core:tty`](./tty.md), [`core:errors`](./errors.md), and
[`core:guards`](./guards.md). Others a program makes as it runs: a
[function](./function.md) for each evaluation of an `fn`, a
[breaker](../../../src/flan-system/skeletons/core/base/Breaker.flan) for each
`block` (and for each `while`, and each call of a function that uses `return`),
and a [stream](./streams.md) for each file the file system opens.

## The value

An object is an
[identity-bearing object](./README.md#identity-bearing-objects): it is
[equal](../data-model/README.md#equality) only to itself, and in particular
not to its `iota`.

Objects are [ordered](../data-model/README.md#order) after every other
value, and among themselves by class: in the order of their classes' names,
then, for classes of one name, of their classes' sequence numbers, and
then, for two of one class, of their own (their `iota`s').

The [intra-type comparisons](../data-model/README.md#the-intra-type-comparisons)
compare two objects the same way, whatever their classes: an object is of
type `object` whatever its class.

Every object is of a **class**, as every value is: a [function](./function.md)
and a [stream](./streams.md) are both objects, and
[`.class`](../../../src/flan-system/skeletons/core/base/Any.flan#class) tells
them apart. A class is itself an object (see [classes](./class.md)). The classes
of objects, and only they, are under `Object`, so <code><i>x</i> instanceof
Object</code> holds of every object and of nothing else (not of an `iota`:
`Iota` is beside `Object`). They are these, each by name in
[`core:base`](./imports.md#core):

* `Function` -- A [function](./function.md).
* `Guard` -- A built-in [guard](./guards.md).
* `OutputStream` -- An [output stream](./streams.md).
* `InputStream` -- An [input stream](./streams.md#input-streams).
* `RewindableInputStream` -- A [rewindable input
  stream](./streams.md#rewindable-input-streams) (under `InputStream`).
* `StreamMark` -- A [stream mark](./streams.md#streammark) on a
  `RewindableInputStream`.
* `Intrinsics` -- The [intrinsics object](./intrinsics.md).
* `Breaker` -- A
  [breaker](../../../src/flan-system/skeletons/core/base/Breaker.flan).
* `FileSystem` -- The [file
  system](../../../src/flan-system/skeletons/core/base/FileSystem.flan).
* `Terminal` -- The [terminal
  object](../../../src/flan-system/skeletons/core/base/Terminal.flan).
* `Error` -- An
  [error](../../../src/flan-system/skeletons/core/base/Error.flan).
* `Vats` -- [`vats`](./vats.md), the capability to make vats.
* `Vat` -- A [vat](./vats.md).
* `Forwarder` -- What stands in one vat for an object of another (see
  [what crosses](./vats.md#what-crosses)).
* `Debugger` --
  [`debugger`](../../../src/flan-system/skeletons/core/base/Debugger.flan), the
  capability which shows objects' state.
* `DataFormat` -- [Data formats](./data-formats.md), each of which is of a class
  under it: `DebugFormat`, `DebuggerFormat`
  ([`debugger.format`](../../../src/flan-system/skeletons/core/base/DebuggerFormat.flan)),
  `FlanCodeFormat`, `StringFormat`, or `ValueFormat`.
* `FormatReader` -- A [format reader](./data-formats.md#formatreader) returned
  by `format.reader(...)`.
* `Class` -- A [class](./class.md).

What an object does is a matter of its class, which is to say its methods.
Besides the [methods every object has](#methods), an object has those which its
class's page in the
[reference](../../../src/flan-system/skeletons/core/base.flan) has entries for.
A method an object does not have is a [runtime
error](../../flan/errors.md#runtime-error-catalog), as it is for any value.

An object's name is its `iota`'s: `.iota.name`. A built-in object's `iota`
has one, the name the import source binds the object under.
The name is how the object is written in the `debug` form and named in
messages.

```console
$ flan
> stdout instanceof Object
true
> stderr instanceof Object
true
> stdout.iota :<: intrinsics.iota()
true
> stdout.iota.name
"stdout"
> stdout.class.name
@OutputStream
> stdout.class == stderr.class
true
> errors.messageOf.class == Function
true
```

## Methods

Every object has the methods of the class `Object`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/Object.flan) specifies. Those
are the [universal methods](../data-model/README.md#universal-methods), which
`Object` inherits from `Any`, and
[`.iota`](../../../src/flan-system/skeletons/core/base/Object.flan#iota), the
object's identity.

## Output forms

The [`debug` form](../../formats/debug.md#identity-bearing-objects) writes an
object as <code>#<i>class</i>(<i>name</i>)</code>, with its class's name
and its `iota`'s name. The interchange formats do not write one (see
[identity-bearing objects](./README.md#identity-bearing-objects)).

```console
$ flan
> stderr
#OutputStream(stderr)
> stdout
#OutputStream(stdout)
> stdout.iota
#Iota(stdout)
```
