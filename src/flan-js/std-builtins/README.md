@this/std-builtins
==================

What a vat is made with: its built-in objects, `core`, and the data
formats. These sit above the codecs and `@this/flan-parse` (the data
formats read with their parsers), so that `@this/std-core`, whose object
classes they make the built-in objects from, does not depend on the
parsers.
`BuiltIns` is the table of the built-in objects: `BuiltIns.make()` makes a
vat's, as the bindings of its standard global environment, given the vat's
`IotaFactory`, the print sinks and byte source of the streams it has, and
the file opener of its file system, if any.
`FabricCore` is the standard global `core`, the system's namespace for
general use: an `instance` tagged `core.Core` whose getters
(`core.Function` and so on) give the built-in classes, each the static
`CLASS` of its object class (a `FabricClass`, from `@this/data-model`); the
intrinsics object has the same getters, for the forms parsing generates.
`BuiltIns.make()` binds `core` after the built-in objects; being data, it
has no `iota`.
`FabricDataFormats` is `core.dataFormats`, an `instance` tagged
`core.DataFormats` (not a type of its own) holding the data formats by name,
each a `FabricDataFormat`, an `instance` tagged `core.DataFormat` whose
`read()` takes an input stream (FVAL1, FVJ1, JSON, and JSON with comments
through the codecs' parsers; `string`, text split into strings; and
`flanCode`, the rest of the input as a Flan program, read as its AST through
`@this/flan-parse`) and whose `write()` takes an output stream (the same
value formats, and the `debug` form), each as the format goes;
`FabricDataFormats.forNameElseNull()` is how `fvi` finds the parser it reads
its input with, so that the two read in the same formats.

## References

* The manual's `docs/manual/runtime/README.md`,
  `docs/manual/runtime/data-formats.md`, and `docs/manual/runtime/class.md`:
  the built-in objects, the data formats, and `core`.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
