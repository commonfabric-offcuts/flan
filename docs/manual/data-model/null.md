Types: `null`
=============

## Overview and semantics

`null` is a singleton type: there is exactly one value of this type, and it is
written `null`. It is the same `null` as in JSON and JavaScript, and is distinct
from [`undefined`](undefined.md). It corresponds to the `null` of the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model.

## FVAL1 syntax

```
null ::= "null"
```

A token, written in lower case only.

Like every primitive, a `null` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##null(null)`.

## Canonical output syntax

`null`, in every output form. The primitive form is never written.

## Flan syntax

Flan adds one thing: the payload of a `##null` primitive form may be an
expression, as for every [primitive form](../flan/README.md#expressions),
which makes it a construction. Its result must be `null`, and anything else
is a runtime error.

## Accessors

`null` has only the [universal accessors](README.md#universal-accessors),
under which its `.type` is `@null`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types.
