@this/std-core
==============

The runtime library's built-in objects, streams, the file system, the
intrinsics object, and `globals`. `BuiltIns` is the table of the built-in
objects: `BuiltIns.make()` makes a vat's, as the bindings of its standard
global environment, given the vat's `IotaFactory`, the print sinks and byte
source of the streams it has, and the file opener of its file system, if
any.
`FabricIntrinsics` is the intrinsics object, whose methods the comparison,
arithmetic, bitwise, and coercion (`as`) operators and the instance, array, and record
literals with expressions in them call (each `infix <operator>` method, and
`instance`, `array`, `emptyArray`, and `record`); it uses no state of a vat, so
there is one, `FabricIntrinsics.INSTANCE`, which every vat binds as
`intrinsics` and a Flan AST's `Intrinsics` node evaluates to.
`FabricOutputStream` is the output stream object, of class `OutputStream`, a
place to print to (such as the standard output): a value of type `object`
whose `printStr()` and `writeBytes()` hand what a program writes to the
print sink that whatever makes the stream supplies, and whose `close()`
closes it. It knows no format: its plain method `writeValue()`, which no
program reaches, is the internal writing interface through which a data
format's `write()` hands a value and its `PrintFormat` to the print sink. `FabricInputStream` is the
input stream object, of class `InputStream`, a place to read from (such as
the standard input): its `readByte()`, `readBytes()`, and `readAll()` read
from the byte source that whatever makes the stream supplies, waiting for
the bytes, with one position across them. It knows no format: its plain
methods `readNext()`, `readWhole()`, `readSplit()`, and `readRestText()`,
which no program reaches, are the internal reading interface through which
a data format reads the next value from the same bytes, taking only the
bytes of the text it consumed, with each parser's `parseNext()` saying how
much that was, and the line and column the stream has counted over the
bytes before as the parser's `origin` read option.
`FabricDataFormats` is `core.dataFormats`, an `instance` tagged
`core.DataFormats` (not a type of its own) holding the data formats by name,
each a `FabricDataFormat`, an `instance` tagged `core.DataFormat` whose
`read()` takes an input stream (FVAL1, FVJ1, JSON, and JSON with comments
through the codecs' parsers; `string`, text split into strings; and
`flanCode`, the rest of the input as a Flan program, read as its AST through
`@this/flan-parse`) and
whose `write()` takes an output stream (the same value formats, and the
`debug` form), each as the format goes;
`FabricDataFormats.forNameElseNull()` is how `fvi` finds the parser it reads
its input with, so that the two read in the same formats.
Both streams' `close()` makes later reads or writes errors.
`FabricFileSystem` is the file system, of class `FileSystem`, a capability
the host hands a program as `fileSystem`: its `openRead()` and `openWrite()`
open files, through the file opener the host supplies (a tool's
`openSource()` and `openOutput()`), as input and output streams, each with
the next `iota` of the vat, named by its path; `closeAll()` closes those
still open, as the host does when the program ends.
`FabricBreaker` is the breaker a `block` makes, of class `Breaker`: its
`break()` throws what only the `block` which made it catches (its
`breakOf()` recognizes it), until that `block` finishes it.
`FabricBreaker.makeExit()` makes a vat's exit breaker, `exit`, whose
`break()` takes an exit status (0 to 255) and whose escape the host
catches at the program's top (`exitStatusOf()`); `BuiltIns.make()` binds
one only when asked (`exit: true`).
`FabricGlobals` is the `globals` value: an `instance` tagged `core.Globals`
(not a type of its own) holding the evaluation's arguments, its raw
arguments, and its environment variables. `FabricCore` is the standard
global `core`, the system's namespace for general use: an `instance` tagged
`core.Core` whose getters (`core.Function` and so on) give the built-in
classes, each the static `CLASS` of its object class (a `FabricClass`, from
`@this/data-model`); the intrinsics object has the same getters, for the
forms parsing generates. `BuiltIns.make()` binds `core` after the built-in
objects; being data, it has no `iota`.

## References

* The manual's `docs/manual/runtime/README.md`,
  `docs/manual/runtime/intrinsics.md`, `docs/manual/runtime/comparison.md`,
  `docs/manual/runtime/streams.md`, and `docs/manual/runtime/globals.md`:
  the built-in objects, the intrinsics object and its comparison methods,
  the `stream` object's methods, and the `globals` value's form; and
  `docs/manual/runtime/class.md`: the classes and `core`.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
