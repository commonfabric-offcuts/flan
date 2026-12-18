@this/std-builtins
==================

What a vat is made with: its built-in objects, the `core:` import sources,
and the data formats. These sit above the codecs and `@this/flan-parse` (the data
formats read with their parsers), so that `@this/std-core`, whose object
classes they make the built-in objects from, does not depend on the
parsers.
`BuiltIns` is the table of the built-in objects, which a vat's grant holds,
of two kinds: `BuiltIns.makeHostObjects()` makes those which depend on no
vat (the streams, `exit`, and `terminal`), given the print sinks and byte
source of the streams there are; `BuiltIns.makeVatObjects()` makes those
which mint identities from a vat's sequence (`iota`, and `fileSystem` if
there is a file opener), given the vat's `IotaFactory`.
`CoreSources` gives the `core:` import sources, each a record: `core:base`,
the built-in classes, each the static `CLASS` of its object class (a
`FabricClass`, from `@this/data-model`); `core:dataFormats`; `core:errors`,
`core:guards`, and `core:tty` (`@this/std-core`'s `FabricErrors.RECORD`,
`FabricGuards.RECORD`, and `FabricTty.RECORD`); `core:implementation`;
`core:intrinsics`; and the naked `core:`, which holds those.
`FabricImplementation.RECORD` is `core:implementation`: the build's `name`
and `version` (from `#generated/build`, which `scripts/dev-build` writes into
the built package, never in the source tree), and the implementation's
`limits`, each the constant the implementation checks against (or, for
recursion and source nesting, the stated guarantee), and its `fvj1`, the FVJ1
guarantees, from `@this/codec-fvj1`'s `Fvj1Guarantees`.
`FabricDataFormats.RECORD` is `core:dataFormats`, the data formats by name,
each a `FabricDataFormat`, a `pickle` tagged `core.DataFormat` whose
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
  the built-in objects, the data formats, and `core:base`.
* The manual's `docs/manual/runtime/imports.md`: the import sources.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
