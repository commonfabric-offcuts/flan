Types: `durationNsec`
=====================

A `durationNsec` is a span of time, represented as a count of nanoseconds,
negative for a span running backwards. The count is an [`integer`](integer.md)
of arbitrary size: there is no fixed range.

This is the companion to [`epochNsec`](epochNsec.md): the difference between
two instants. It corresponds to `FabricDurationNsec` in the Fabric data
model. (A JavaScript `Temporal.Duration` covers similar ground but counts in
calendar and clock fields rather than one count of nanoseconds.)

## Syntax

A `durationNsec` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
durationNsec ::= "[:" "/durationNsec" ":" integer ":]"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
[: /durationNsec: 1_500_000_000 :]
[: /durationNsec: -1 :]
[: /durationNsec: 0 :]
```

### Output forms

Always the primitive form with the payload in plain decimal. In compact form
there are no spaces: `[:/durationNsec:1500000000:]`. In simple indented form the
value is written on one line, since the payload is unstructured:

```
$ fvi <<<'[: /durationNsec: 1_500_000_000 :]'
[: /durationNsec: 1500000000 :]

$ fvi --write-format=compact <<<'[: /durationNsec: 1_500_000_000 :]'
[:/durationNsec:1500000000:]
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"durationNsec"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.value` -- Gets the nanosecond count, as an integer.

```
$ fvi 'value.value' <<<'[: /durationNsec: 1_500_000_000 :]'
1500000000
```

See also [`epochNsec`](./epochNsec.md) and
[`durationDay`](./durationDay.md).
