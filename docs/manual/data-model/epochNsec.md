Types: `epochNsec`
==================

## Overview and semantics

A `epochNsec` is an instant in time, represented as the count of nanoseconds
since the POSIX Epoch (1970-01-01T00:00:00Z), negative for instants before it.
The count is an [`integer`](integer.md) of arbitrary size: there is no fixed
range.

This is the primary temporal type. It corresponds to `FabricEpochNsec` in the
Common Fabric [`labs`](https://github.com/commonfabric/labs) project's data
model, and to a JavaScript `Temporal.Instant`, which also counts nanoseconds
from the epoch. A JavaScript `Date` has only millisecond precision;
converting one multiplies by a million.

See also [`durationNsec`](./durationNsec.md) and [`epochDay`](./epochDay.md).

## FVAL1 syntax

A `epochNsec` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
epochNsec ::= "##" "epochNsec" "(" integer ")"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
##epochNsec(1700000000000000000)
##epochNsec(-1)
##epochNsec(0)
```

## Canonical output syntax

Always the primitive form with the payload in plain decimal, the same in
compact and simple indented form, with no spaces:
`##epochNsec(1700000000000000000)`.

```
$ fvi <<<'##epochNsec(1700000000000000000)'
##epochNsec(1700000000000000000)

$ fvi --write-format=compact <<<'##epochNsec(1700000000000000000)'
##epochNsec(1700000000000000000)
```

## Flan syntax

Flan adds one thing: the payload in the parentheses may be an expression, as
for every [primitive form](../flan/README.md#expressions), which makes the
form a construction. Its result must be an `integer`, and anything else is a
runtime error (``Bad payload for `epochNsec`: expected a value of type
`integer`; got `string`.``).

```
$ fvi '##epochNsec(value["t"])' <<<'{ t: 1700000000000000000 }'
##epochNsec(1700000000000000000)
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@epochNsec`, a `epochNsec` has:

* `.value` -- Gets the nanosecond count, as an integer.

```
$ fvi 'value.value' <<<'##epochNsec(1700000000000000000)'
1700000000000000000
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.7:
  `FabricEpochNsec`.
