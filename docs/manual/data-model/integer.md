Types: `integer`
================

## Overview and semantics

An `integer` is a whole number of arbitrary size: there is no fixed bit width
and no overflow. It corresponds to JavaScript's `BigInt`, which the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model
carries as `bigint`.

Integers and [floats](float.md) are distinct types: `1` is an integer and `1.`
is a float.

## FVAL1 syntax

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

Like every primitive, an `integer` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##integer(1234)`.

## Canonical output syntax

An integer is written the same way in every output form: always plain decimal,
with no `_`s and no `+` prefix, and never in the primitive form.

```
$ fvi <<<'+1_000'
1000

$ fvi <<<'0xff'
255

$ fvi <<<'-0b1010'
-10
```

## Flan syntax

An integer literal in a program is FVAL1's, a single token, and Flan adds
only what it adds for every primitive: the payload of a `##integer` primitive
form may be an expression, as for every
[primitive form](../flan/README.md#expressions), whose result must be an
`integer`.

Because an integer is a token, an integer literal followed by a getter needs
care: `1.type` is not a step on `1` but a single (invalid) number token,
since `1.` is a float. To apply a step to an integer literal, parenthesize it,
`(1).type` or `(-42).type`, or put whitespace before the `.`, `1 .type`.

```
$ fvi --no-read '(1).type; (-42).type; ##integer([1, 2].length)'
@integer
@integer
2
```

## Accessors

An `integer` has only the [universal accessors](README.md#universal-accessors),
under which its `.type` is `@integer`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.3 and
  1.4.16: the primitive types, and `bigint`.
