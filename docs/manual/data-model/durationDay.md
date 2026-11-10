Types: `durationDay`
====================

## Overview and semantics

A `durationDay` is a span of whole days, represented as a count of days,
negative for a span running backwards. The count is an [`integer`](integer.md)
of arbitrary size: there is no fixed range.

This is the companion to [`epochDay`](epochDay.md): the difference between
two days. It corresponds to `FabricDurationDay` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

See also [`epochDay`](./epochDay.md) and [`durationNsec`](./durationNsec.md).

## FVAL1 syntax

A `durationDay` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
durationDay ::= "##" "durationDay" "(" integer ")"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
##durationDay(90)
##durationDay(-1)
##durationDay(0)
```

## Canonical output syntax

Always the primitive form with the payload in plain decimal, the same in
compact and simple indented form, with no spaces:
`##durationDay(90)`.

```
$ fvi <<<'##durationDay(90)'
##durationDay(90)

$ fvi --write-format=compact <<<'##durationDay(90)'
##durationDay(90)
```

## Flan syntax

Flan adds one thing: the payload in the parentheses may be an expression, as
for every [primitive form](../flan/README.md#expressions), which makes the
form a construction. Its result must be an `integer`, and anything else is a
runtime error (``Bad payload for `durationDay`: expected a value of type
`integer`; got `string`.``).

```
$ fvi '##durationDay(value["days"])' <<<'{ days: 90 }'
##durationDay(90)
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@durationDay`, a `durationDay` has:

* `.value` -- Gets the day count, as an integer.

```
$ fvi 'value.value' <<<'##durationDay(90)'
90
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.14:
  `FabricDurationDay`.
