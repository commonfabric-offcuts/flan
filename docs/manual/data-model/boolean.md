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

These are the methods of the [class](../runtime/class.md) `Boolean`, which
every value of type `boolean` is of; `Boolean` is under `Value`. Besides the
[universal methods](README.md#universal-methods), under which its `.type` is
`@boolean`, a `boolean` has these.

### Logical not operator `!x`

```
."op !"() :: Boolean
```

What the [prefix operator](../flan/operators.md#prefix-operators) `!` calls
(<code>!<i>value</i></code>): the logical "not" of the value, `false` for
`true` and `true` for `false`.

### Examples

```
$ fvi --no-read --write-format=compact '!true; !false; !!true; true."op !"()'
false
true
true
false
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types.
