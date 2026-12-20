Types: `boolean`
================

## Overview and semantics

A `boolean` is one of the two truth values, `true` and `false`. It
corresponds to the JavaScript `boolean` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

Two `boolean`s are [equal](README.md#equality) when they are the same truth
value.

In the [order](README.md#order) of values, `false` is before `true`.

## FVAL1 syntax

```
boolean ::= "true" | "false"
```

Each is a token, written in lower case only.

## Canonical output syntax

`true` or `false`, in every output form.

## Flan syntax

Flan adds nothing to the FVAL1 syntax of a `boolean`.

## Methods

These are the methods of the [class](../runtime/class.md) `Boolean`, which every
value of type `boolean` is of; `Boolean` is under `Value`. Besides the
[universal methods](README.md#universal-methods), a `boolean` has the one which
the class's [reference
page](../../../src/flan-system/skeletons/core/base/Boolean.flan) specifies, the
logical "not" (`!x`).

The [boolean operators](../flan/operators.md#boolean-operators) `&&` and `||`
are not methods.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types):
  the primitive types.
