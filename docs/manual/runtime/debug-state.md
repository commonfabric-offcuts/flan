Runtime library: `debugState`
=============================

`debugState` is the [`object`](./object.md) through which a program writes
a value in the [`debug` form](../formats/debug.md) **showing object state**:
an object of a [class a program defines](../flan/classes.md) with its state
after it, a record of its instance variables, `#object(Point) { x: 3, y: 4 }`.
The `debug` [data format](./data-formats.md) of `core:dataFormats` never
shows it: an object's state is its own, and a value which reveals it is a
**capability**, one a vat is granted, not data anyone could make. So
`debugState` is in a vat's [grant](./imports.md#the-grant) only where its
host grants it, and is meant only for code the vat trusts.

`fvi` and `flan` grant it to the program they run, as `debugState`: that
program is the user's own. A program embedding the library grants it to a
vat by asking for it when it makes the vat's grant.

## The value

`debugState` is a value of type `object`, and has what every object has. Its
[class](./class.md), which `.class` yields, is `DebugState`, which
`core:base` holds. Its `iota` is named `debugState`.

It crosses into another [vat](./vats.md#what-crosses) by being made again
there, as the other built-in capability objects are: the `debugState`
another vat receives shows that vat's own objects' state.

## Methods

Besides [an object's](./object.md#methods), `debugState` has one:

* `.write(stream :: OutputStream, value :: Any, ...keywords) :: void` --
  Writes the value to the stream in the `debug` form, followed by a newline,
  as [`debug`'s `write`](./data-formats.md) does, with the same keyword
  arguments (`layout`, `indent`, `prefixed`, `incrementalWrites`, `palette`,
  and `width`), but showing the state of each object of a class a program
  defines. It has no `read` or `parse`.

```console
$ flan --eval 'class Point { unused const x = 3; unused const y = 4 }
const p = new Point()
debugState.write(stdout, [p, 1], layout: @compact)
dataFormats.debug.write(stdout, [p, 1], layout: @compact)'
[#object(Point) {x:3,y:4},1]
[#object(Point),1]
```
