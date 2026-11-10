Types: `durationNsec`
=====================

## Overview and semantics

A `durationNsec` is a span of time, represented as a count of nanoseconds,
negative for a span running backwards. The count is an [`integer`](integer.md)
of arbitrary size: there is no fixed range.

This is the companion to [`epochNsec`](epochNsec.md): the difference between
two instants. It corresponds to `FabricDurationNsec` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model. (A
JavaScript `Temporal.Duration` covers similar ground but counts in calendar
and clock fields rather than one count of nanoseconds.)

See also [`epochNsec`](./epochNsec.md) and [`durationDay`](./durationDay.md).

## FVAL1 syntax

A `durationNsec` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
durationNsec ::= "##" "durationNsec" "(" integer ")"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
##durationNsec(1_500_000_000)
##durationNsec(-1)
##durationNsec(0)
```

## Canonical output syntax

Always the primitive form with the payload in plain decimal, the same in
compact and simple indented form, with no spaces:
`##durationNsec(1500000000)`.

```
$ fvi <<<'##durationNsec(1_500_000_000)'
##durationNsec(1500000000)

$ fvi --write-format=compact <<<'##durationNsec(1_500_000_000)'
##durationNsec(1500000000)
```

## Flan syntax

Flan adds one thing: the payload in the parentheses may be an expression, as
for every [primitive form](../flan/README.md#expressions), which makes the
form a construction. Its result must be an `integer`, and anything else is a
runtime error (``Bad payload for `durationNsec`: expected a value of type
`integer`; got `string`.``).

```
$ fvi '##durationNsec(value[0])' <<<'[1_500_000_000]'
##durationNsec(1500000000)
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@durationNsec`, a `durationNsec` has:

* `.value` -- Gets the nanosecond count, as an integer.

```
$ fvi 'value.value' <<<'##durationNsec(1_500_000_000)'
1500000000
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.13:
  `FabricDurationNsec`.
