@this/flan
==========

The public API of the `flan` library, and the package a library distribution
ships. It adds `Flan`, whose `init()` a program calls once before hashing
anything, and re-exports, by name, the classes of the other packages which a
host uses. Everything else the other packages export is the implementation's
own: its packages import it from one another directly, never through this one
(see "Public API and internals" in the JavaScript coding guidelines).

`init()` registers the hash algorithms with the data model, `Fid1`, `FlanHash`,
and `HashSha256` by default, or the list a program gives it when it brings an
algorithm of its own. It returns a promise, which the program awaits before
hashing: it is already fulfilled under Node, and elsewhere fulfills once
`Sha256` has loaded its pure-JS implementation (see `@this/sha256`).

## The public API

* Setup: `Flan`.
* Errors: `FlanError`, and its subclasses `FlanSyntaxError`,
  `FlanRuntimeError`, `FlanAstError`, `FlanArgError`, and `FlanInternalError`;
  `SpanText`, the text of where a span is, as error messages give it, with
  `LineLocator`, which finds the lines and columns for it in a text.
* Values: `BaseFabricValue`, and the datatypes' classes, `FabricArray`,
  `FabricBlob`, `FabricBoolean`, `FabricChar`, `FabricFloat`, `FabricHash`, `FabricInt`,
  `FabricMessage`, `FabricNull`, `FabricPickle`, `FabricQuant`, `FabricRecord`,
  `FabricString`, `FabricSymbol`, and `FabricUndefined`; and `FlanText`, the
  form in which the text of a string or a name is held as a JS string.
* Objects: `FabricObject`, `FabricIota`, `FabricFunction`, `FabricClass`,
  `FabricError` (the class `Error`'s instances), and `FabricForwarder` (what
  stands in one vat for an object of another); `IotaFactory`, a vat's maker of
  `iota`s.
* Data formats: `Fval1Parser`, `Fval1Stringifier`, `Fvj1Parser`,
  `Fvj1Stringifier`, `JsonParser`, `JsoncParser`, `JsonStringifier`, and
  `DebugStringifier`, with `CutLimits`, the limits past which it cuts a large
  value short; `FabricDataFormats` and `FabricDataFormat`, the formats
  by name, as `core:dataFormats` has them; `FormatLimits` and
  `Fvj1Guarantees`, the limits the manual's `limits.md` and `fvj1.md` state;
  and `Utf8`, the UTF-8 codec by the library's rules.
* Written output: `Span` and `SpanKind`, what a writer's `spans()` gives;
  `IntfOutputSink`, what a writer's `write()` writes to, with `TextSink` and
  `SpanSink`.
* Hashes: `Fid1`, `FlanHash`, and `HashSha256`, the algorithms `init()`
  registers; `Fid1Stream`, for an algorithm built on `fid1`'s stream; and
  `Sha256`.
* Running Flan: `FlanParser`, which makes the AST from Flan text; `Vat`, with
  `PreparedExpression` and `PreparedTopLevelProgram`, what it prepares;
  `ImportSources`, `StandardImports`, and `VatMaker`, what a host makes a vat
  with; `ProgramModules`, which runs a program with modules of its own; and the
  AST, `FlanAst` and the node classes (`Program`, `Arg`, `Block`, `Call`,
  `Class`, `ClassVar`, `Function`, `GuardCheck`, `If`, `Import`, `Intrinsics`,
  `IsVoid`, `Literal`, `Loop`, `Message`, `ModuleExport`, `OptionalGuard`,
  `StaticRef`, `Super`, `SuperConstruct`, `Throw`, `Try`, `VarDef`, `VarRef`,
  `VarSet`, `VoidGuard`, and `VoidWrangler`), with `VarId`.
* Printing, by the rules of the manual's `docs/formats/styled-output.md`:
  `PrintFormat`, `PrintStyle`, and `PrintTextStyle`, how a value or text is
  printed; `ValueFormatter` and `ValuePrinter`, which print values; and
  `TextPrintSink`, a vat's print sink which writes text to a function.

A public class may still have members which are not for hosts, each marked as
such (`ImportSources.SYSTEM`, `VatMaker.SYSTEM`, and the `_testing_` members).

## References

* The manual's `docs/tools/README.md`: the library's public API.
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0),
  the pseudo-random number generator `test/incrementalWrites.test.js`
  transcribes, as the tester's `bench/documents.js` does (see the tester's
  `README.md`).
