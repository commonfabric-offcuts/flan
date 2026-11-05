Types: `integer`
================

An `integer` is a whole number of arbitrary size: there is no fixed bit width
and no overflow. It corresponds to JavaScript's `BigInt`.

Integers and [floats](float.md) are distinct types: `1` is an integer and `1.`
is a float.

## Syntax

```
integer  ::= sign? (decimal | hex | binary)
decimal  ::= "0" | nonzeroDigit digit*
hex      ::= "0" ("x" | "X") hexDigit+
binary   ::= "0" ("b" | "B") ("0" | "1")+
sign     ::= "+" | "-"
```

An integer is a token: no whitespace is allowed inside it.

* `-` prefix for negative numbers. Optional `+` prefix for positive numbers.
  Only one sign is allowed (`+-1` is a syntax error).
* `0x` prefix to denote hex. `+` or `-` goes _before_ `0x`. Lower and upper
  case are both accepted, for the `x` as well as the digits.
* `0b` prefix to denote binary. `+` or `-` goes _before_ `0b`. Lower and upper
  case are both accepted for the `b`.
* A prefix must be followed by at least one digit (`0x` and `0b` alone are
  syntax errors).
* Unnecessary leading zeros on decimal numbers are a syntax error: `007`, `00`,
  and `-01` are rejected. Leading zeros after a `0x` or `0b` prefix are fine
  (e.g. `0x00ff`).
* `_` is accepted in the middle of a number (for spacing), but not at the start
  or the end. It is allowed directly after a `0x` or `0b` prefix (`0x_ff`), but
  the prefix must still be followed by at least one digit (`0x_` is a syntax
  error).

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

Like every primitive, a `integer` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `[: /integer: 1234 :]`. This
spelling is never used on output.

### Output forms

An integer is written the same way in every output form: always plain decimal,
with no `_`s and no `+` prefix.

```
$ fvi <<<'+1_000'
1000

$ fvi <<<'0xff'
255

$ fvi <<<'-0b1010'
-10
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"integer"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).

No other accessors apply.
