Types: `int`
============

## Overview and semantics

An `int` is an integer of arbitrary size: there is no fixed bit width and no
overflow. It corresponds to JavaScript's `BigInt`, which the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model
carries as `bigint`.

`int` and [`float`](float.md) are distinct types: `1` is an `int` and `1.`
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

```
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

```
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

Because an `int` literal is a token, one followed by a getter call needs care:
`1.type` is not a getter call on `1` but a single (invalid) number token, since
`1.` is a float. To apply a getter call to an `int` literal, parenthesize it,
`(1).type`
or `(-42).type`, or put whitespace before the `.`, `1 .type`.

```
$ flan --eval '=> [(1).type, (-42).type]'
[
  @int,
  @int
]
```

## Methods

These are the methods of the [class](../runtime/class.md) `Int`, which every
value of type `int` is of; `Int` is under `Value`. Besides the [universal
methods](README.md#universal-methods), under which its `.type` is `@int`, an
`int` has these.

The operators' methods are what the [arithmetic
operators](../flan/operators.md#arithmetic-operators), the [bitwise
operators](../flan/operators.md#bitwise-operators), and the [prefix
operators](../flan/operators.md#prefix-operators) call. The argument of each
binary one must be an `int`: one of another type is a runtime error
(``Cannot multiply values of different types: `int`, `float`.``), as is a
result too large for an `int` (see [limits](../limits.md)). The bitwise ones
read an `int` as an unbounded two's complement, as a JS `bigint` is: a
non-negative value has infinitely many leading zero bits, and a negative one
infinitely many leading one bits.

### Plus operators `+x` and `x + y`

```
."op +"(other? :: Int) :: Int
```

With no argument, what the prefix operator `+` calls
(<code>+<i>value</i></code>): the value itself. With one, what the arithmetic
operator `+` calls (<code><i>value</i> + <i>other</i></code>): the sum of the
two.

### Minus operators `-x` and `x - y`

```
."op -"(other? :: Int) :: Int
```

With no argument, what the prefix operator `-` calls
(<code>-<i>value</i></code>): the negation of the value (`-0` is `0`). With
one, what the arithmetic operator `-` calls (<code><i>value</i> -
<i>other</i></code>): the difference of the two.

### Multiplication operator `x * y`

```
."op *"(other :: Int) :: Int
```

What the arithmetic operator `*` calls (<code><i>value</i> &#42;
<i>other</i></code>): the product of the two.

### Division operator `x / y`

```
."op /"(other :: Int) :: Int
```

What the arithmetic operator `/` calls (<code><i>value</i> /
<i>other</i></code>): the quotient of the two, truncated toward zero, so that
`7 / 2` is `3`, `-7 / 2` is `-3`, and `7 / -2` is `-3`. An argument of `0` is
a runtime error.

### Remainder operator `x % y`

```
."op %"(other :: Int) :: Int
```

What the arithmetic operator `%` calls (<code><i>value</i> %
<i>other</i></code>): the remainder of dividing the value by the argument,
with the value's sign (the quotient being truncated toward zero, as for `/`),
so that `7 % 2` is `1`, `-7 % 2` is `-1`, and `7 % -2` is `1`. An argument of
`0` is a runtime error.

### Exponentiation operator `x ** y`

```
."op **"(other :: Int) :: Int
```

What the arithmetic operator `**` calls (<code><i>value</i> &#42;&#42;
<i>other</i></code>): the value raised to the power of the argument, so that
`2 ** 10` is `1024`, and `0 ** 0` is `1`. A negative argument is a runtime
error (``Exponent must not be negative; got `-1`.``), since an `int` cannot
hold the result.

### Left shift operator `x << y`

```
."op <<"(other :: Int) :: Int
```

What the bitwise operator `<<` calls (<code><i>value</i> &lt;&lt;
<i>other</i></code>): the value shifted left by the argument's number of
bits, so that `1 << 4` is `16`. A negative argument shifts right: `1 << -1`
is `0`.

### Right shift operator `x >> y`

```
."op >>"(other :: Int) :: Int
```

What the bitwise operator `>>` calls (<code><i>value</i> >>
<i>other</i></code>): the value shifted right by the argument's number of
bits, so that `-5 >> 1` is `-3`. A negative argument shifts left.

### Bitwise and operator `x & y`

```
."op &"(other :: Int) :: Int
```

What the bitwise operator `&` calls (<code><i>value</i> &amp;
<i>other</i></code>): the bitwise "and" of the two, so that `12 & 10` is `8`.

### Bitwise exclusive or operator `x ^ y`

```
."op ^"(other :: Int) :: Int
```

What the bitwise operator `^` calls (<code><i>value</i> ^
<i>other</i></code>): the bitwise "exclusive or" of the two, so that `-1 ^ 5`
is `-6`.

### Bitwise or operator `x | y`

```
."op |"(other :: Int) :: Int
```

What the bitwise operator `|` calls (<code><i>value</i> |
<i>other</i></code>): the bitwise "or" of the two, so that `-8 | 3` is `-5`.

### Bitwise not operator `~x`

```
."op ~"() :: Int
```

What the prefix operator `~` calls (<code>&#126;<i>value</i></code>): the
bitwise "not", or ones' complement, of the value. The complement inverts
every bit, and so `~n` is `-n - 1`: `~5` is `-6`, `~-6` is `5`, `~0` is `-1`,
and `~-1` is `0`.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: Float | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as Float</code>): given the class `Float`, the
value as a `float`, exactly, so `5 as Float` is `5.`. A value which a `float`
cannot hold exactly is a runtime error (``Cannot convert an `int` to `float`:
it is too large to be exact.``): every `int` from `-(2 ** 53)` through
`2 ** 53` converts, and beyond them only some do. Given anything else, it
produces `void`, which is no answer (see the coercion operator).

### Examples

```
$ flan --eval 'const n = 5; => [[-n, +n, - -n, -(0), -(-0x10)], (5)."op -"()]'
[
  [
    -5,
    5,
    5,
    0,
    16
  ],
  -5
]

$ flan --eval '=> [[~5, ~-6, ~0, ~-1, ~0xff], ~~18446744073709551616, (5)."op ~"()]'
[
  [
    -6,
    5,
    -1,
    0,
    -256
  ],
  18446744073709551616,
  -6
]

$ flan --eval '[5 as Float, -9007199254740992 as Float, (5)."op as"(String) ?? @none]'
[
  5.,
  -9007199254740992.,
  @none
]
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.3 and
  1.4.16: the primitive types, and `bigint`.
