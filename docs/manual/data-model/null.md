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

## Canonical output syntax

`null`, in every output form.

## Flan syntax

Flan adds nothing to the FVAL1 syntax of `null`.

## Accessors

`null` has only the [universal accessors](README.md#universal-accessors),
under which its `.type` is `@null`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types.
