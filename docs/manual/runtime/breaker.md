Runtime library: breakers
=========================

A breaker is the [`object`](./object.md) that a
[`block`](../flan/blocks.md#named-blocks-and-break) makes for the evaluation
of its block: calling its method `break` ends that evaluation at once, and
the `block` produces what the call gives it. <code>break <i>name</i>
<i>expression</i></code> and <code>break <i>name</i></code> are such
calls, and <code>breaker <i>name</i></code> is the breaker itself, as a value.
The blocks a `while` and a function that uses `return` are made of have breakers
too, which `break`, `continue`, and `return` call.

## The value

A breaker is an [object](./object.md) of the [class](./class.md)
`Breaker`, which `.class` yields, and has what every object has. Each `block`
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

Besides [an object's](./object.md#methods), a breaker has this one.

### `.break()` of `Breaker`

```
.break(value? :: Any) :: void
```

Ends the evaluation of the `block` which made this breaker, which then produces
the value, or `void` if none is given. It never returns: whatever was being
evaluated inside that `block`, however deeply, is abandoned, including any inner
`block`. If the breaker is finished, it is a [runtime
error](../flan/errors.md#runtime-error-catalog), located at the call.

### Examples

```console
$ flan
> block k { const b = breaker k; b.break(@early); => @late }
@early
> const b = block k { => breaker k }
> b.class == base.Breaker
true
```

## The exit breaker

Every [vat](./vats.md) has its own **exit breaker**: the breaker of the program
as a whole, made when the vat is, which the vat's [intrinsics](./intrinsics.md)
hold as `exit`, so that a program reaches it as `intrinsics.exit`. A top-level
program, as `fvi` runs one, has it as `exit` too (see
[below](#exit-in-a-top-level-program)). It is a breaker like any other, of class
`Breaker`, live while the program runs; its `break` ends the whole program at
once, from wherever it is called, and the context ends with an exit status.

The context then does what it does when the program ends otherwise: what
was written stays written, and the files the program left open are
closed. In a vat another vat made, the vat ends, and a call into it raises
`VatEnded` (see [vats](./vats.md#errors)). It is not in a vat's
[grant](./imports.md#the-grant), and no context grants it: a vat's exit is
its own.

### `.break()` of `exit`

```
.break(status? :: Int) :: void
```

Ends the program, with the status, from 0 to 255, or 0 if none is given. A
status of another class, or outside that range, is a [runtime
error](../flan/errors.md#runtime-error-catalog), located at the argument, and
ends nothing.

### Examples

```console
$ flan --eval 'fn check(n :: Int) :: Int { if (n > 2) { intrinsics.exit.break(4) }; return n }
let i = 0
while (true) { check(i); i = i + 1 }'; echo "status $?"
status 4
```

### `exit` in a top-level program

A top-level program (as `fvi` runs one, or `flanCode.parse()` makes with
`form: @topLevel`) has `exit` as part of the top-level form's prelude: a
program which uses the name `exit` without declaring or importing it is
given it, bound to the vat's exit breaker, `intrinsics.exit`. A program
which binds the name itself has its own. A plain program (one `flan`
runs, or a module) has no such binding: it writes `intrinsics.exit`.

```console
$ printf '1 2 3 4' | fvi 'it == 3 ? exit.break(5) : it'; echo "status $?"
1
2
status 5

$ fvi --no-read 'const exit = 3; exit + 1'
4
```
