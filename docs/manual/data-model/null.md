Types: `null`
=============

## Overview and semantics

`null` is a singleton type: there is exactly one value of this type, and it is
written `null`. It is the same `null` as in JSON and JavaScript, and is distinct
from [`undefined`](undefined.md). It corresponds to the `null` of the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model.

`null` is [equal](README.md#equality) to itself and to no other value.

## FVAL1 syntax

```
null ::= "null"
```

A token, written in lower case only.

## Canonical output syntax

`null`, in every output form.

## Flan syntax

Flan adds nothing to the FVAL1 syntax of `null`.

## Methods

`null` is of the [class](../runtime/class.md) `Null`, which is under `Value`,
and whose [reference
page](../../../src/flan-system/skeletons/core/base/Null.flan) lists what it
inherits. `null` has only the [universal methods](README.md#universal-methods).

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types):
  the primitive types.
