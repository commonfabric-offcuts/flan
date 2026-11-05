Types: `epochNsec`
==================

A `epochNsec` is an instant in time, represented as the count of nanoseconds
since the POSIX Epoch (1970-01-01T00:00:00Z), negative for instants before it.
The count is an [`integer`](integer.md) of arbitrary size: there is no fixed
range.

This is the primary temporal type. It corresponds to `FabricEpochNsec` in the
Fabric data model, and to a JavaScript `Temporal.Instant`, which also counts
nanoseconds from the epoch. A JavaScript `Date` has only millisecond
precision; converting one multiplies by a million.

## Syntax

A `epochNsec` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
epochNsec ::= "[:" "/epochNsec" ":" integer ":]"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
[: /epochNsec: 1700000000000000000 :]
[: /epochNsec: -1 :]
[: /epochNsec: 0 :]
```

### Output forms

Always the primitive form with the payload in plain decimal. In compact form
there are no spaces: `[:/epochNsec:1700000000000000000:]`. In simple indented
form the value is written on one line, since the payload is unstructured:

```
$ fvi <<<'[: /epochNsec: 1700000000000000000 :]'
[: /epochNsec: 1700000000000000000 :]

$ fvi --write-format=compact <<<'[: /epochNsec: 1700000000000000000 :]'
[:/epochNsec:1700000000000000000:]
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"epochNsec"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.value` -- Gets the nanosecond count, as an integer.

```
$ fvi 'value.value' <<<'[: /epochNsec: 1700000000000000000 :]'
1700000000000000000
```

See also [`durationNsec`](./durationNsec.md) and
[`epochDay`](./epochDay.md).
