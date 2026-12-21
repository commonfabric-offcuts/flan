Types: `float`
==============

## Overview and semantics

A `float` is an IEEE 754 64-bit binary floating-point number (a "double"),
including the non-finite values positive and negative infinity and NaN. It
corresponds to the JavaScript `number` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, which
likewise includes `-0`, the infinities, and NaN.

`float` and [`int`](../../../src/flan-system/skeletons/core/base/Int.flan) are
distinct types: `1` is an `int` and `1.0` is a `float`. Every float is written
in a way that cannot be mistaken for an `int`, and vice versa.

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
* `_` may be written in a finite float for spacing, any number of them in a
  row, between any two of its characters after its sign, except next to the
  dot and directly before the exponent's sign. So it may stand between two
  digits, on either side of the `e`, and after the exponent's sign:
  `1_000.5`, `1.2_5`, `1__0.5`, `1_e5`, `1e_5`, and `1e-_5` are all accepted.
  It may not begin or end the float (`-_1.5` and `1.5_` are syntax errors,
  and `_1.5` begins with a word), nor stand next to the dot (`1_.5` is a
  syntax error, and `1._5` is the number `1` and then a `.`, as above).
  The exponent's sign is part of the float only directly after the `e`, so
  `1e_-5` is not a float with a `_` before its sign: it is `1e_`, an invalid
  number (``Invalid number: `1e_`.``), and then `-5`. The rules above apply to
  the float with its `_`s taken out, so `0_1.5` has an unnecessary leading
  zero. This is looser than Python, which only allows `_` between digits.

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
$ flan
> 1.5.class.name
@Float
> -0.0.class.name
@Float
```

## Methods

These are the methods of the [class](../runtime/class.md) `Float`, which every
value of type `float` is of; `Float` is under `Value`. Besides the [universal
methods](README.md#universal-methods), a `float` has the ones which the class's
[reference page](../../../src/flan-system/skeletons/core/base/Float.flan)
specifies.

Those are what the [arithmetic
operators](../flan/operators.md#arithmetic-operators), the [prefix
operators](../flan/operators.md#prefix-operators) `+` and `-`, and the [coercion
operator](../flan/operators.md#the-coercion-operator-as) call, and four which
round. These rules are shared by several of them:

* **One class.** The argument of each binary operator's method must be a
  `float`: one of another class is a runtime error.
* **Arithmetic.** It is IEEE 754's, as JS's is: nothing is an error, so dividing
  by zero gives an infinity or `nan` (`1.0 / 0.0` is `infinity`, `0.0 / 0.0` is
  `nan`), a result too large gives an infinity, and `-0.0` is kept (`-0.0 * 1.0`
  is `-0.0`).
* **Rounding.** `.ceil()`, `.floor()`, `.round()`, and `.trunc()` each give a
  whole number, which is still a `float`. `nan` and the infinities are
  themselves, and a zero result keeps the value's sign, so `(-0.4).round()` is
  `-0.0`.

```console
$ flan
> 1e308 * 10.0
infinity
> -0.0 * 1.0
-0.0
> nan.floor()
nan
> (-0.4).round()
-0.0
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types):
  the primitive types, `number` among them; and [section
  6.7](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#67-value-equality),
  value equality, under which `nan` is equal to itself and `-0.0` is not equal
  to `0.0`.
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
