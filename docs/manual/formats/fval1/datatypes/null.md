Types: `null`
=============

`null` is a singleton type: there is exactly one value of this type, and it is
written `null`. It is the same `null` as in JSON and JavaScript, and is distinct
from [`undefined`](undefined.md).

## Syntax

```
null ::= "null"
```

A token, written in lower case only.

Like every primitive, a `null` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `[: /null: null :]`. This
spelling is never used on output.

### Output forms

`null`, in every output form.

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"null"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).

No other accessors apply.
