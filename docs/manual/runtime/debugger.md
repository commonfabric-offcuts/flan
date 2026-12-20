Runtime library: `debugger`
===========================

`debugger` is the [`object`](./object.md) through which a program renders
a value in the [`debug` form](../formats/debug.md) **showing object state**:
an object of a [class a program defines](../flan/classes.md) with its state
after it, a record of its instance variables, `#Point(2) { x: 3, y: 4 }`.
The `debug` [data format](./data-formats.md) of `core:dataFormats` never
shows it: an object's state is its own, and a value which reveals it is a
**capability**, one a vat is granted, not data anyone could make. So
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

Its [`.format`](#format), being a capability, is not data, as the formats of
`core:dataFormats` are: it is an object, of the class `DebuggerFormat`, which
`core:base` holds, and each `debugger` has its own. It crosses into another vat
by being made again there, as the format of its `debugger` made again: that
vat's own, showing that vat's objects.

## Methods

Besides [an object's](./object.md#methods), `debugger` has these. Each renders
the value as [`debug`'s `write`](./data-formats.md#write) does, with the keyword
arguments of that `write` which it takes, but showing the state of each object
of a class a program defines. It has no `read` or `parse`.

### `.format`

```
.format :: DebuggerFormat
```

The [data format](./data-formats.md) which writes as `inspectTo` does: its
`write(stream, value, ...keywords)` is <code>debugger.inspectTo(<i>value</i>,
<i>stream</i>, ...<i>keywords</i>)</code>. It is how a value showing object
state is written where a data format is wanted: a host writes its results with
it, in the vat which made them, as `fvi` does with
[`--write-format=debug`](../fvi/README.md#debug) (see [top-level
programs](./vats.md#top-level-programs)). Like `debug`, it has `write` and no
`read` or `parse`.

### `.inspect()`

```
.inspect(
  value :: Any,
  layout: ?layout :: Symbol,
  indent: ?indent :: Int,
  width: ?width :: Int | @none
) :: String
```

The value's text in the `debug` form, with no newline after it. A string has no
terminal, so the text is plain: it takes the [print keyword
arguments](./data-formats.md#the-print-keyword-arguments) `layout` and `indent`,
and the [style keyword argument](./data-formats.md#the-style-keyword-arguments)
`width`, which lays the text out to a width with nothing styled; without
`width`, the text is not laid out. It takes no `palette`, there being nothing to
style for; no `incrementalWrites`, the string being made whole; and no
`prefixed`, the `debug` form having no prefix.

### `.inspectTo()`

```
.inspectTo(
  value :: Any,
  stream :: OutputStream,
  layout: ?layout :: Symbol,
  indent: ?indent :: Int,
  prefixed: ?prefixed :: Boolean,
  incrementalWrites: ?incrementalWrites :: Boolean,
  palette: ?palette :: Record,
  width: ?width :: Int | @none
) :: void
```

Writes the value to the stream in the `debug` form, followed by a newline, with
all of `write`'s keyword arguments, styled and laid out as the keyword arguments
and the stream's host say, as `write` is.

### Examples

<!-- examples: skip: exact sequence numbers are not specified -->
```console
$ flan
> class Point {
|   unused const x
|   unused const y
|   constructor(x :: Int, y :: Int) {}
| }
> const p = new Point(3, 4)
> debugger.inspectTo([p, 1], stdout, layout: @compact)
[#Point(12) {x:3,y:4},1]
> dataFormats.debug.write(stdout, [p, 1], layout: @compact)
[#Point(12),1]
> debugger.inspect(p, layout: @compact)
"#Point(12) {x:3,y:4}"
> debugger.format.write(stdout, p, layout: @compact)
#Point(12) {x:3,y:4}
```
