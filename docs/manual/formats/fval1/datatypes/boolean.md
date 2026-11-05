Types: `boolean`
================

A `boolean` is one of the two truth values, `true` and `false`.

## Syntax

```
boolean ::= "true" | "false"
```

Each is a token, written in lower case only.

Like every primitive, a `boolean` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `[: /boolean: true :]`. This
spelling is never used on output.

### Output forms

`true` or `false`, in every output form.

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"boolean"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).

No other accessors apply.
