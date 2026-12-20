Types: `int`
============

## Overview and semantics

An `int` is an integer of arbitrary size: there is no fixed bit width and no
overflow. It corresponds to JavaScript's `BigInt`, which the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model
carries as `bigint`.

`int` and [`float`](float.md) are distinct types: `1` is an `int` and `1.0`
is a `float`.

Two `int`s are [equal](README.md#equality) when they are the same integer. An
`int` is never equal to a `float`.

Two `int`s are [ordered](README.md#order) by number. Every `float` is before
every `int`, those being values of two types.

## FVAL1 syntax

```
int      ::= sign? (decimal | hex | binary)
decimal  ::= "0" | nonzeroDigit digit*
hex      ::= "0" ("x" | "X") hexDigit+
binary   ::= "0" ("b" | "B") ("0" | "1")+
sign     ::= "+" | "-"
```

An `int` literal is a token: no whitespace is allowed inside it.

* `-` prefix for negative numbers. Optional `+` prefix for positive numbers.
  Only one sign is allowed (`+-1` is a syntax error). A sign anywhere else
  is not part of the literal: it ends the literal, and begins the next token
  (`1-1` is `1` and then `-1`).
* `0x` prefix to denote hex. `+` or `-` goes _before_ `0x`. Lower and upper
  case are both accepted, for the `x` as well as the digits.
* `0b` prefix to denote binary. `+` or `-` goes _before_ `0b`. Lower and upper
  case are both accepted for the `b`.
* A prefix must be followed by at least one digit (`0x` and `0b` alone are
  syntax errors).
* Unnecessary leading zeros on decimal numbers are a syntax error, as in `007`,
  `00`, and `-01`. Leading zeros after a `0x` or `0b` prefix are fine (e.g.
  `0x00ff`).
* `_` is accepted in the middle of a number (for spacing), but not at the start
  or the end. It is allowed directly after a `0x` or `0b` prefix (`0x_ff`), but
  the prefix must still be followed by at least one digit (`0x_` is a syntax
  error). After a sign, `_` is at the start (`-_1` is a syntax error). A text
  that begins with `_` is no number at all, but an
  [identifier](README.md#identifiers): `_1` and `_1_000` are words, which are
  a syntax error where a value is required.

Examples:

```json5
0
76543
-42
+42
1_000_000
0xFF
0x00_ff
-0b1010_1010
123456789012345678901234567890
```

## Canonical output syntax

An `int` is written the same way in every output form: always plain decimal,
with no `_`s and no `+` prefix.

```console
$ fvi <<<'+1_000'
1000

$ fvi <<<'0xff'
255

$ fvi <<<'-0b1010'
-10
```

## Flan syntax

An `int` literal in a program is FVAL1's, a single token, its sign
included: a `+` or `-` directly before the digits is part of the literal,
and any other is a [prefix operator](../flan/operators.md#prefix-operators).
So in a program `+-1` is not a syntax error, but `+` applied to the literal
`-1`.

Since a number takes a `.` only where a digit directly follows it, a getter
call can follow an `int` literal directly: `1.class` is a getter call on `1`,
and `-42.class` one on `-42`.

```console
$ flan
> 1.class.name
@Int
> -42.class.name
@Int
```

## Methods

These are the methods of the [class](../runtime/class.md) `Int`, which every
value of type `int` is of; `Int` is under `Value`. Besides the [universal
methods](README.md#universal-methods), an `int` has the ones which the class's
[reference page](../../../src/flan-system/skeletons/core/base/Int.flan)
specifies.

Those are what the [arithmetic
operators](../flan/operators.md#arithmetic-operators), the [bitwise
operators](../flan/operators.md#bitwise-operators), the [prefix
operators](../flan/operators.md#prefix-operators) but for `!`, and the [coercion
operator](../flan/operators.md#the-coercion-operator-as) call. These rules are
shared by several of them:

* **One class.** The argument of each binary operator's method must be an `int`:
  one of another class is a runtime error (``Cannot multiply a value of class
  `Int` and one of class `Float`.``).
* **Size.** A result too large for an `int` is a runtime error (see
  [limits](../limits.md)).
* **Bits.** The bitwise methods read an `int` as an unbounded two's complement,
  as a JS `bigint` is: a non-negative value has infinitely many leading zero
  bits, and a negative one infinitely many leading one bits.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types)
  and
  [1.4.16](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1416-bigint--not-wrapped):
  the primitive types, and `bigint`.
