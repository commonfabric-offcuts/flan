Types: `float`
==============

## Overview and semantics

A `float` is an IEEE 754 64-bit binary floating-point number (a "double"),
including the non-finite values positive and negative infinity and NaN. It
corresponds to the JavaScript `number` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, which
likewise includes `-0`, the infinities, and NaN.

`float` and [`int`](int.md) are distinct types: `1` is an `int` and `1.0` is a
`float`. Every float is written in a way that cannot be mistaken for an `int`,
and vice versa.

Two `float`s are [equal](README.md#equality) when they are the same number, with
`nan` equal to `nan`, and `-0.0` not equal to `0.0`. A `float` is never equal to
an `int`.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
two `float`s as IEEE 754 does, which differs for exactly those cases: `nan`
is equal to no `float`, itself included, and is unordered with every `float`,
neither before nor after it; and `-0.0` is equal to `0.0`. A
[`quant`](quant.md) with a `float` value is compared by the same rule; a
`float` inside an array, a record, or a pickle is not, being compared as
equality and the order compare it (so `[nan] == [nan]` is `true`). A `float`
cannot be compared that way with an `int`: the two are of different types.

Two `float`s are [ordered](README.md#order) by number, with `-0.0` before
`0.0`, and with `nan` after every other `float`, `+infinity` included. Every
`float` is before every `int`, those being values of two types.

## FVAL1 syntax

```
float    ::= sign? finite | sign? "infinity" | "nan"
finite   ::= digits "." digits exponent?
           | digits exponent
exponent ::= ("e" | "E") sign? digits
sign     ::= "+" | "-"
digits   ::= digit+
```

A float is a token: no whitespace is allowed inside it.

* Decimal representation only. There are no `0x` or `0b` prefixes for floats.
* A finite float must include either a dot or an exponent. (Otherwise it is
  either an `int` or a syntax error.)
* The dot must have a digit on each side of it: `0.5` and `5.0` are floats,
  while `.5`, `5.`, and `1.e5` are not. A `.` which no digit directly
  follows is never part of a number, so `5.` is `5` and then a `.`, and
  each of `1.class` and `1..2` is the number `1` and then what the dots
  begin: in Flan, a [getter
  call](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
  or the `..` of a slice form (`it[0..3]`), and in FVAL1, a syntax error.
* `eNNN`, `e+NNN`, or `e-NNN` for exponents. `e` and `E` are both accepted. The
  exponent digits are required (`1e` and `1e+` are syntax errors).
* `-` prefix for negative numbers. Optional `+` prefix for positive numbers.
  A sign anywhere but there and in the exponent is not part of the literal:
  it ends the literal, and begins the next token (`1.5-3` is `1.5` and then
  `-3`).
* The special non-finite values are `infinity`, `+infinity`, `-infinity`, and
  `nan`. (There is no signed `nan`.)
* Negative zero (e.g. `-0.0`) is considered distinct from regular zero.
* A finite float must be in a double's range: a literal whose value would
  round to an infinity (`1e400`, `-1e309`, `1.7976931348623159e308`), or a
  nonzero one whose value would round to zero (`1e-400`), is a syntax error,
  [`Number out of range`](../flan/errors.md#json-syntax-errors). Subnormal
  values are in range (`5e-324`, `1e-320`), and a literal with no nonzero
  digit before its exponent is zero whatever the exponent (`0.000e-400`).
* Unnecessary leading zeros are a syntax error, as in `01.0` and `00.5`, while
  `0.5` and `0.0` are fine.
* `_` is accepted in the middle of a number (for spacing), but not at the start
  or the end, and not next to the dot. Otherwise it may appear between any two
  characters of the number, not just between digits: `1_000.5`, `1.2_5`, and
  `1_e5` are all accepted, while `1_.5` and `1._5` are not. This is looser
  than Python, which only allows `_` between digits.

Examples:

```json5
3.14159
-0.5
0.5
5.0
1e10
1.5E-3
+2.0e+6
1_000_000.0
infinity
-infinity
nan
```

## Canonical output syntax

A float is written the same way in every output form.

* No leading `+`.
* No `_` spacing.
* The non-finite values are `infinity`, `-infinity`, and `nan`.
* Finite values follow the ECMAScript specification for converting a number to
  a string, [ECMA-262 `Number::toString(x, 10)`
  ](https://tc39.es/ecma262/#sec-numeric-types-number-tostring), with one
  exception, noted below. In summary:
  * The digits are the shortest sequence which uniquely identifies the value
    (minimal round-trip digits). Where more than one such sequence exists, the
    one closest to the value is used, with ties going to an even final digit.
    (ECMA-262 only recommends this tie-breaking; here it is required, so that
    all implementations agree.)
  * With `n` the position of the decimal point relative to those digits, values
    with `-6 < n <= 21` (that is, `10**-6 <= |value| < 10**21`, along with
    zero) are represented without an `e` exponent, and values outside that
    range are represented with one, as `d.ddde+NNN` or `d.ddde-NNN`. A single
    digit has no dot (`5e-324`). There is _always_ a `+` or `-` on the exponent
    and no zero-padding of it.
* The exception: a float is always distinguishable from an `int`, so when the
  ECMAScript conversion would produce only digits (an integral value below
  `10**21`), `.0` is appended: `1.0`, `100.0`, `-0.0`, and
  `1000000000000000.0`, but `1e+21`.

```console
$ fvi <<<'+1_000.000'
1000.0

$ fvi <<<'0.50'
0.5

$ fvi <<<'1e21'
1e+21

$ fvi <<<'0.000001'
0.000001

$ fvi <<<'0.0000001'
1e-7

$ fvi <<<'-0.0'
-0.0
```

## Flan syntax

A float literal in a program is FVAL1's, a single token, its sign
included: a `+` or `-` directly before the number is part of the literal,
and any other is a [prefix operator](../flan/operators.md#prefix-operators).
So `-infinity` is a literal in a program as in FVAL1, and `-nan` is an
invalid number in both, while `- nan` is `-` applied to `nan`.

Since a number takes a `.` only where a digit directly follows it, a getter
call can follow a float literal directly: `1.5.class` is a getter call on
`1.5`, and `-0.0.class` one on `-0.0`.

```console
$ flan --eval '[1.5.class.name, -0.0.class.name]'
[
  @Float,
  @Float
]
```

## Methods

These are the methods of the [class](../runtime/class.md) `Float`, which every
value of type `float` is of; `Float` is under `Value`. Besides the [universal
methods](README.md#universal-methods), under which its `.type` is `@float`, a
`float` has these.

The operators' methods are what the [arithmetic
operators](../flan/operators.md#arithmetic-operators) and the [prefix
operators](../flan/operators.md#prefix-operators) call, and the other operand
of each binary one must be a `float`. The arithmetic is IEEE 754's, as JS's
is: nothing is an error, so dividing by zero gives an infinity or `nan`
(`1.0 / 0.0` is `infinity`, `0.0 / 0.0` is `nan`), a result too large gives an
infinity, and `-0.0` is kept (`-0.0 * 1.0` is `-0.0`).

### Plus operators `+x` and `x + y`

```
."op +"(other? :: Float) :: Float
```

With no argument, what the prefix operator `+` calls
(<code>+<i>value</i></code>): the value itself. With one, what the arithmetic
operator `+` calls (<code><i>value</i> + <i>other</i></code>): the sum.

### Minus operators `-x` and `x - y`

```
."op -"(other? :: Float) :: Float
```

With no argument, what the prefix operator `-` calls
(<code>-<i>value</i></code>): the negation of the value, as IEEE 754 defines
it, which changes the sign and nothing else. So `0.0` and `-0.0` are each the
other's negation, as are `infinity` and `-infinity`, and the negation of
`nan` is `nan`. With one argument (<code><i>value</i> - <i>other</i></code>):
the difference.

### Multiplication operator `x * y`

```
."op *"(other :: Float) :: Float
```

What the arithmetic operator `*` calls (<code><i>value</i> &#42;
<i>other</i></code>): the product.

### Division operator `x / y`

```
."op /"(other :: Float) :: Float
```

What the arithmetic operator `/` calls (<code><i>value</i> /
<i>other</i></code>): the quotient.

### Remainder operator `x % y`

```
."op %"(other :: Float) :: Float
```

What the arithmetic operator `%` calls (<code><i>value</i> %
<i>other</i></code>): the remainder, as JS's `%` gives it: with the value's
sign, `nan` for a divisor of zero or an infinite value, and the value itself
for an infinite divisor, so `5.5 % 2.0` is `1.5` and `-5.5 % 2.0` is `-1.5`.

### Exponentiation operator `x ** y`

```
."op **"(other :: Float) :: Float
```

What the arithmetic operator `**` calls (<code><i>value</i> &#42;&#42;
<i>other</i></code>): the power, as JS's `**` gives it, which is IEEE 754's
`pow` but for `1.0 ** nan` and `1.0` or `-1.0` to an infinite power, all `nan`
in JS (IEEE 754 gives `1.0`).

### `.floor()`

```
.floor() :: Float
```

The whole number at or below the value, as JS's `Math.floor()` gives it.
`nan` and the infinities are themselves, and a zero result keeps the value's
sign.

### `.ceil()`

```
.ceil() :: Float
```

The whole number at or above the value, as JS's `Math.ceil()` gives it, with
`nan`, the infinities, and zeros as for `.floor()`.

### `.round()`

```
.round() :: Float
```

The whole number nearest to the value, as JS's `Math.round()` gives it: a
value halfway between two whole numbers goes to the greater (so `2.5` gives
`3.0` and `-2.5` gives `-2.0`). `nan`, the infinities, and zeros are as for
`.floor()`, so `(-0.4).round()` is `-0.0`.

### `.trunc()`

```
.trunc() :: Float
```

The whole number toward zero from the value, as JS's `Math.trunc()` gives
it, with `nan`, the infinities, and zeros as for `.floor()`.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: Int | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as Int</code>): given the class `Int`, the
value as an `int`, exactly, so `4.0 as Int` is `4` and `-0.0 as Int` is `0`. A
value which is not finite (`nan` and the infinities), or not integral, is a
runtime error (``Cannot convert a value of class `Float` to class `Int`: it
is not integral.``), so a lossy conversion is spelled out: `(2.7).round() as
Int` is `3`. Given anything else, it produces `void`, which is no answer (see
the coercion operator).

### Examples

```console
$ flan --eval 'const z = 0.0; => [[-z, - -z, -(1.5), +(-1.5), - infinity, -(-infinity), - nan], (1.5)."op -"()]'
[
  [
    -0.0,
    0.0,
    -1.5,
    -1.5,
    -infinity,
    infinity,
    nan
  ],
  -1.5
]
$ flan --eval '[1.5 + 2.25, 7.0 / 2.0, 1.0 / 0.0, 0.0 / 0.0, 2.0 ** -1.0]'
[
  3.75,
  3.5,
  infinity,
  nan,
  0.5
]
$ flan --eval '[(2.5).round(), (-2.5).round(), (2.7).floor(), (-2.7).trunc()]'
[
  3.0,
  -2.0,
  2.0,
  -2.0
]
$ flan --eval '[4.0 as Int, -0.0 as Int, (2.7).round() as Int, 1e20 as Int]'
[
  4,
  0,
  3,
  100000000000000000000
]
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types, `number` among them; and section 6.7, value equality, under
  which `nan` is equal to itself and `-0.0` is not equal to `0.0`.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
  values, their comparison (that of the intra-type comparisons), and
  negation.
* Java's `Double.compareTo()`
  ([documentation](https://docs.oracle.com/en/java/javase/27/docs/api/java.base/java/lang/Double.html#compareTo(java.lang.Double)),
  Java SE 27): the order of `float`s, with `-0.0` before `0.0` and `nan` after
  every other `float`, which is that method's order of `double`s.
* [ECMA-262](https://tc39.es/ecma262/#sec-numeric-types-number-tostring)
  `Number::toString(x, 10)`: the digits of the canonical output, with
  the tie-breaking this page requires.
