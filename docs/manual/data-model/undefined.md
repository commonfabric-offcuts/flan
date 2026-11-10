Types: `undefined`
==================

## Overview and semantics

`undefined` is a singleton type: there is exactly one value of this type, and
it is written `undefined`. It corresponds to JavaScript's `undefined`, a
first-class value in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, and is
distinct from [`null`](null.md).

Note that `undefined` is a value in its own right. In particular, a record
property whose value is `undefined` is still a property (it counts toward
`.size`, and is written on output), and an array element whose value is
`undefined` is not a [hole](array.md).

## FVAL1 syntax

```
undefined ::= "undefined"
```

A token, written in lower case only.

Like every primitive, a `undefined` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##undefined(undefined)`.

## Canonical output syntax

`undefined`, in every output form. The primitive form is never written.

```
$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}
```

## Flan syntax

Flan adds one thing: the payload of a `##undefined` primitive form may be an
expression, as for every [primitive form](../flan/README.md#expressions),
which makes it a construction. Its result must be `undefined`, and anything
else is a runtime error.

## Accessors

`undefined` has only the [universal accessors](README.md#universal-accessors),
under which its `.type` is `@undefined`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types, `undefined` among them.
