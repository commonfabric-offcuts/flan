@this/std-core
==============

The runtime library's built-in objects, streams, the intrinsics object, and
`globals`. `BuiltIns` is the table of the built-in objects: `BuiltIns.make()`
makes a vat's, as the bindings of its standard global environment, given the
vat's `IotaFactory` and the print sinks of the streams it has.
`FabricIntrinsics` is the intrinsics object, whose methods the comparison
operators and instance literals with expressions in them call (each
`infix <operator>` method, and `newInstance`); it uses no state of a vat, so
there is one, `FabricIntrinsics.INSTANCE`, which every vat binds as
`intrinsics` and a Flan AST's `Intrinsics` node evaluates to. `FabricStream` is the
`stream` object, a place to print to (such as the standard output): a value
of type `object` whose `printStr()` and `printValue()` hand what a program
prints to the print sink that whatever makes the stream supplies.
`FabricGlobals` is the `globals` value: an `instance` tagged `core.Globals`
(not a type of its own) holding the evaluation's arguments, its raw
arguments, and its environment variables.

## References

* The manual's `docs/manual/runtime/README.md`,
  `docs/manual/runtime/intrinsics.md`, `docs/manual/runtime/comparison.md`,
  `docs/manual/runtime/streams.md`, and `docs/manual/runtime/globals.md`:
  the built-in objects, the intrinsics object and its comparison methods,
  the `stream` object's methods, and the `globals` value's form.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
