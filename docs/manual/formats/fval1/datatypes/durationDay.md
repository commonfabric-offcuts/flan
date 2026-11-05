Types: `durationDay`
====================

A `durationDay` is a span of whole days, represented as a count of days,
negative for a span running backwards. The count is an [`integer`](integer.md)
of arbitrary size: there is no fixed range.

This is the companion to [`epochDay`](epochDay.md): the difference between
two days. It corresponds to `FabricDurationDay` in the Fabric data model.

## Syntax

A `durationDay` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with an integer
payload:

```
durationDay ::= "[:" "/durationDay" ":" integer ":]"
```

* The payload may use any of the accepted integer syntaxes, including `_`
  spacing and the `0x` and `0b` prefixes.
* A payload that is not an integer (a float, a string, and so on) is a syntax
  error.

Examples:

```
[: /durationDay: 90 :]
[: /durationDay: -1 :]
[: /durationDay: 0 :]
```

### Output forms

Always the primitive form with the payload in plain decimal. In compact form
there are no spaces: `[:/durationDay:90:]`. In simple indented form the
value is written on one line, since the payload is unstructured:

```
$ fvi <<<'[: /durationDay: 90 :]'
[: /durationDay: 90 :]

$ fvi --write-format=compact <<<'[: /durationDay: 90 :]'
[:/durationDay:90:]
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"durationDay"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.value` -- Gets the day count, as an integer.

```
$ fvi 'value.value' <<<'[: /durationDay: 90 :]'
90
```

See also [`epochDay`](./epochDay.md) and
[`durationNsec`](./durationNsec.md).
