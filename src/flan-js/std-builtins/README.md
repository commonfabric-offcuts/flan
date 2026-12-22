@this/std-builtins
==================

What a vat is made with: its built-in objects, the `core:` import sources,
and the data formats. These sit above the codecs and `@this/flan-parse` (the data
formats read with their parsers), so that `@this/std-core`, whose object
classes they make the built-in objects from, does not depend on the
parsers.
`BuiltIns` is the table of the built-in grant objects (`stdout`, `stderr`,
`stdin`, `fileSystem`, `terminal`, `vats`, and `debugger`):
`BuiltIns.facilitiesOf()` validates the host facilities a resolution carries,
and `BuiltIns.makeObjects()` constructs a vat's own built-in objects from
those facilities using the vat's `IotaFactory` in deterministic order.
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
objects which every vat shares, each of a subclass of `FabricDataFormat` for its
methods (`FabricValueFormat`, `FabricFlanCodeFormat`, `FabricStringFormat`, or
`FabricDebugFormat`): readable formats have `readToEnd()` (reading the rest of
any `InputStream` or forwarder as one value) and series formats have `reader()` (making a `FabricFormatReader`
of class `FormatReader` over a `RewindableInputStream` or forwarder, reading
values in FVAL1, FVJ1, JSON, and JSON with comments through the codecs' parsers,
or `string` split into strings; `flanCode` has only `readToEnd()` and `parse()`,
reading a Flan program AST through `@this/flan-parse`); writable formats have
`write()` taking an output stream (the four value formats and `debug`). Format
readers use the streams' public methods (with a same-vat shortcut over
`RewindableState`'s blocks). `FabricDataFormats.forNameElseNull()` is how
`fvi` finds a format by name.

## References

* The manual's `docs/manual/runtime/README.md`,
  `src/flan-system/skeletons/core/dataFormats.flan`, and
  `src/flan-system/skeletons/core/base.flan`: the built-in objects, the
  data formats, and `core:base`.
* The manual's `docs/manual/runtime/imports.md`: the import sources.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
