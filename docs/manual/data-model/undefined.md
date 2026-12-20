Types: `undefined`
==================

## Overview and semantics

`undefined` is a singleton type: there is exactly one value of this type, and
it is written `undefined`. It corresponds to JavaScript's `undefined`, a
first-class value in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, and is
distinct from [`null`](null.md). It is [equal](README.md#equality) to itself
and to no other value.

Note that `undefined` is a value in its own right. In particular, a record
property whose value is `undefined` is still a property (it counts toward
`.size`, and is written on output), and an array element whose value is
`undefined` is not a [hole](array.md).

## FVAL1 syntax

```
undefined ::= "undefined"
```

A token, written in lower case only.

## Canonical output syntax

`undefined`, in every output form.

```console
$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}
```

## Flan syntax

Flan adds nothing to the FVAL1 syntax of `undefined`.

## Methods

`undefined` is of the [class](../runtime/class.md) `Undefined`, which is under
`Value`, and whose [reference
page](../../../src/flan-system/skeletons/core/base/Undefined.flan) lists what it
inherits. `undefined` has only the [universal
methods](README.md#universal-methods).

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types):
  the primitive types, `undefined` among them.
