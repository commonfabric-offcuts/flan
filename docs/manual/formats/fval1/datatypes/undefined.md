Types: `undefined`
==================

`undefined` is a singleton type: there is exactly one value of this type, and
it is written `undefined`. It corresponds to JavaScript's `undefined`, and is
distinct from [`null`](null.md).

Note that `undefined` is a value in its own right. In particular, a record
property whose value is `undefined` is still a property (it counts toward
`.size`, and is written on output), and an array element whose value is
`undefined` is not a [hole](array.md).

## Syntax

```
undefined ::= "undefined"
```

A token, written in lower case only.

Like every primitive, a `undefined` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `[: /undefined: undefined :]`. This
spelling is never used on output.

### Output forms

`undefined`, in every output form.

```
$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"undefined"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).

No other accessors apply.
