Runtime library: `debugger`
===========================

`debugger` is the [`object`](./object.md) through which a program renders
a value in the [`debug` form](../../formats/debug.md) **showing object state**:
an object of a [class a program defines](../../flan/classes.md) with its state
after it, a record of its instance variables, `#Point(2) { x: 3, y: 4 }`.
The `debug` [data format](./data-formats.md) of `core:dataFormats` never
shows it: an object's state is its own, and a value which reveals it is a
**capability**, one a vat is granted, not one which any program can import. So
`debugger` is in a vat's [grant](./imports.md#the-grant) only where its
host grants it, and is meant only for code the vat trusts.

`fvi` and `flan` grant it to the program they run, as `debugger`: that
program is the user's own. A program embedding the library grants it to a
vat by asking for it when it makes the vat's grant.

Its method `inspect` is named after Node.js's
[`util.inspect()`](https://nodejs.org/api/util.html#utilinspectobject-options),
which gives a string showing a value for debugging, as `inspect` does.

## The value

`debugger` is an [object](./object.md) of the [class](./class.md)
`Debugger`, which `.class` yields and `core:base` holds, and has what every
object has. Its `iota` is named `debugger`. It is not a function: it
has no method `op ()`, so calling it is an error.

It crosses into another [vat](./vats.md#what-crosses) by being made again
there, as the other built-in capability objects are: the `debugger`
another vat receives shows that vat's own objects' state.

## Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
`debugger` has the methods which the class's [reference
page](../../../src/flan-system/skeletons/core/base/Debugger.flan) specifies:
`.inspect()`, which gives a value's text as a string; `.inspectTo()`, which
writes it to a stream; and `.format`, its [data format](#debuggerformat).

Each renders the value as [`debug`'s
`write`](../../../src/flan-system/skeletons/core/base/DebugFormat.flan#write)
does, with the keyword arguments of that `write` which it takes, but showing the
state of each object of a class a program defines. `debugger` has no `read` or
`parse`.

## `DebuggerFormat`

`debugger.format` is a [data format](./data-formats.md) which writes as
`debugger`'s `inspectTo` does. It is how a value showing object state is written
where a data format is wanted: a host writes its results with it, in the vat
which made them, as `fvi` does with
[`--write-format=debug`](../../tools/fvi.md#debug) (see [top-level
programs](./vats.md#top-level-programs)).

It is an [object](./object.md), as every data format is, of the class
`DebuggerFormat`, which is under [`DataFormat`](./data-formats.md#the-value).
Its name, which its `iota` has too, is `debuggerFormat`. Being a capability, it
is not one object which every vat shares, as the formats of `core:dataFormats`
are: each `debugger` has its own. It crosses into another vat by being made
again there, as the format of its `debugger` made again: that vat's own, showing
that vat's objects.

Besides [a data format's
`.name`](../../../src/flan-system/skeletons/core/base/DataFormat.flan#name), it
has one method, `.write()`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/DebuggerFormat.flan)
specifies. Like `debug`, it has no `read` or `parse`.
