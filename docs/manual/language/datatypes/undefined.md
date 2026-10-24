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

### Output forms

`undefined`, in every output form.

```
$ fvi --format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}
```

## Accessors

* `.type` -- `"undefined"`.

No other accessors apply.
