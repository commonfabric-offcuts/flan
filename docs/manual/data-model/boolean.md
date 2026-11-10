Types: `boolean`
================

## Overview and semantics

A `boolean` is one of the two truth values, `true` and `false`. It
corresponds to the JavaScript `boolean` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

## FVAL1 syntax

```
boolean ::= "true" | "false"
```

Each is a token, written in lower case only.

Like every primitive, a `boolean` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##boolean(true)`.

## Canonical output syntax

`true` or `false`, in every output form. The primitive form is never written.

## Flan syntax

Flan adds one thing: the payload of a `##boolean` primitive form may be an
expression, as for every [primitive form](../flan/README.md#expressions),
which makes it a construction. Its result must be a `boolean`, and anything
else is a runtime error (``Bad payload for `boolean`: expected a value of type
`boolean`; got `integer`.``).

## Accessors

A `boolean` has only the [universal accessors](README.md#universal-accessors),
under which its `.type` is `@boolean`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types.
