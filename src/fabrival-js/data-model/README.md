@this/data-model
================

The in-memory representation of `FabricValue`s: `BaseFabricValue`, its
nineteen concrete datatype classes, `FabricGlobals` (the runtime library's
`globals`, an `instance` subclass tagged `core.Globals` rather than a type),
and the `Hole` array-hole sentinel.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`: the data model this
  package represents, its type set, and its equality rules.
* IEEE 754 binary64: the `float` type's values.
* The manual's `docs/manual/formats/fval1/datatypes/`: the authority on each
  type's accessors.
* `@this/text-width`: the measure behind a string's `.displayWidth`.
