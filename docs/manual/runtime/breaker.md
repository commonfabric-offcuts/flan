Runtime library: breakers
=========================

A breaker is the [`object`](./object.md) that a
[`block`](../flan/blocks.md#named-blocks-and-break) makes for the evaluation
of its block: calling its method `break` ends that evaluation at once, and
the `block` produces what the call gives it. <code>break <i>name</i> =>
<i>expression</i></code> and <code>break <i>name</i> => void</code> are such
calls, and <code>breaker <i>name</i></code> is the breaker itself, as a value.
The blocks a `while` and a function that uses `return` are made of have breakers
too, which `break`, `continue`, and `return` call.

## The value

A breaker is a value of type `object`, and has what every object has. Its
[class](./class.md), which `.class` yields, is `Breaker`. Each `block`
evaluated makes a new one, which takes the next `iota` sequence number of
its [vat](./README.md#vats), as any object a program makes does. An
implementation need not make a breaker which nothing can observe (one whose
`block`'s only uses of it are calls of its `break` there, as `return`,
`break`, and `continue` make): so which sequence numbers breakers take, and
how many, is not promised, and the numbers of other `iota`s made after a
`block` runs may differ from one implementation to another.

A breaker is live while the `block` which made it is being evaluated, and
finished once that `block` has produced its result, whether by a `break` or
not. A breaker may be passed along, stored, and returned like any value,
but only a live one can break.

## Methods

Besides [an object's](./object.md#methods):

* `.break(value? :: Any) :: void` -- Ends the evaluation of the
  `block` which made this breaker, which then produces the value, or `void` if
  none is given. It never returns: whatever was being evaluated inside that
  `block`, however deeply, is abandoned, including any inner `block`. If
  the breaker is finished, it is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  call.

```
$ fvi --no-read --write-format=compact 'import { Breaker } from core:base

block k { const b = breaker k; b.break(@early); => @late }
const b = block k { => breaker k }
b.class == Breaker'
@early
true
```

## The exit breaker

A context which runs a program may give it an **exit breaker**, which
[`cap:`](./imports.md#cap) holds as `exit`:
the breaker of the program as a whole, made when the vat is. `flan` and
`fvi` give one always. It is a breaker like any other, of class
`Breaker`, live while the program runs; its `break` ends the whole
program at once, from wherever it is called, and the context ends with an
exit status:

* `.break(status? :: Int) :: void` -- Ends the program, with the status, from 0
  to 255, or 0 if none is given. A status of another
  type, or outside that range, is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  argument, and ends nothing.

The context then does what it does when the program ends otherwise: what
was written stays written, and the files the program left open are
closed. Ending a run is the context's to do, so `exit` is given by it, as
`stdin` and `fileSystem` are; a context with no use for an early exit gives
none, and the name is not bound.

```
$ flan --eval 'fn check(n) { if (n > 2) { exit.break(4) }; return n }
let i = 0
while (true) { check(i); i = i + 1 }'; echo "status $?"
status 4
```
