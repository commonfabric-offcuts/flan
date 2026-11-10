Types: `epochDay`
=================

## Overview and semantics

A `epochDay` is a calendar day, represented as the count of days since the POSIX
Epoch (1970-01-01), negative for days before it. The count is an
[`integer`](integer.md) of arbitrary size: there is no fixed range.

Day 20000 is 2024-10-04. This is the day-precision temporal type,
corresponding to `FabricEpochDay` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model and
anticipating a JavaScript `Temporal.PlainDate`. It is deliberately simple: a
day count, with no calendar or time zone attached.

See also [`durationDay`](./durationDay.md) and [`epochNsec`](./epochNsec.md).

## FVAL1 syntax

A `epochDay` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
epochDay ::= "##" "epochDay" "(" integer ")"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
##epochDay(20000)
##epochDay(-1)
##epochDay(0)
```

## Canonical output syntax

Always the primitive form with the payload in plain decimal, the same in
compact and simple indented form, with no spaces:
`##epochDay(20000)`.

```
$ fvi <<<'##epochDay(20000)'
##epochDay(20000)

$ fvi --write-format=compact <<<'##epochDay(20000)'
##epochDay(20000)
```

## Flan syntax

Flan adds one thing: the payload in the parentheses may be an expression, as
for every [primitive form](../flan/README.md#expressions), which makes the
form a construction. Its result must be an `integer`, and anything else is a
runtime error (``Bad payload for `epochDay`: expected a value of type
`integer`; got `string`.``).

```
$ fvi '##epochDay(value["day"])' <<<'{ day: 20000 }'
##epochDay(20000)
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@epochDay`, a `epochDay` has:

* `.value` -- Gets the day count, as an integer.

```
$ fvi 'value.value' <<<'##epochDay(20000)'
20000
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.8:
  `FabricEpochDay`.
