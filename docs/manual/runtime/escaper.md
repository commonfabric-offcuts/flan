Runtime library: escapers
=========================

An escaper is the [`object`](./object.md) that an
[`escape`](../flan/README.md#escape) makes for the evaluation of its block:
calling its method `escape` ends that evaluation at once, and the `escape`
produces what the call gives it. `escape <name>` and
`escape <name> => <expression>` are such calls, and `escaper <name>` is the
escaper itself, as a value.

## The value

An escaper is a value of type `object`, and has what every object has. Its
[class](./class.md), which `.class` yields, is `core.Escaper`. Each `escape`
evaluated makes a new one, which takes the next `iota` sequence number of
its [vat](./README.md#vats), as any object a program makes does.

An escaper is live while the `escape` which made it is being evaluated, and
finished once that `escape` has produced its result, whether by an escape or
not. An escaper may be passed along, stored, and returned like any value,
but only a live one can escape.

## Methods

Besides [an object's](./object.md#methods):

* `.escape()`, `.escape(<value>)` -- Ends the evaluation of the `escape`
  which made this escaper, which then produces the value, or no value if
  none is given. It never returns: whatever was being evaluated inside that
  `escape`, however deeply, is abandoned, including any inner `escape`. If
  the escaper is finished, it is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  call.

```
$ fvi --no-read --write-format=compact 'escape k { const e = escaper k; e.escape(@early); => @late }
const e = escape k { => escaper k }
e.class == core.Escaper'
@early
true
```
