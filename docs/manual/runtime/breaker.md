Runtime library: breakers
=========================

A breaker is the [`object`](./object.md) that a
[`block`](../flan/README.md#named-blocks-and-break) makes for the evaluation
of its block: calling its method `break` ends that evaluation at once, and
the `block` produces what the call gives it. `break <name> => <expression>`
and `break <name> => void` are such calls, and `breaker <name>` is the
breaker itself, as a value. The blocks a `while` and a function that uses
`return` are made of have breakers too, which `break`, `continue`, and
`return` call.

## The value

A breaker is a value of type `object`, and has what every object has. Its
[class](./class.md), which `.class` yields, is `core.Breaker`. Each `block`
evaluated makes a new one, which takes the next `iota` sequence number of
its [vat](./README.md#vats), as any object a program makes does.

A breaker is live while the `block` which made it is being evaluated, and
finished once that `block` has produced its result, whether by a `break` or
not. A breaker may be passed along, stored, and returned like any value,
but only a live one can break.

## Methods

Besides [an object's](./object.md#methods):

* `.break()`, `.break(<value>)` -- Ends the evaluation of the `block` which
  made this breaker, which then produces the value, or no value if none is
  given. It never returns: whatever was being evaluated inside that
  `block`, however deeply, is abandoned, including any inner `block`. If
  the breaker is finished, it is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  call.

```
$ fvi --no-read --write-format=compact 'block k { const b = breaker k; b.break(@early); => @late }
const b = block k { => breaker k }
b.class == core.Breaker'
@early
true
```
