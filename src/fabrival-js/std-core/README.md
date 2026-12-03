@this/std-core
==============

The runtime library's built-in objects, streams, the file system, the
intrinsics object, and `globals`. `BuiltIns` is the table of the built-in
objects: `BuiltIns.make()` makes a vat's, as the bindings of its standard
global environment, given the vat's `IotaFactory`, the print sinks and byte
source of the streams it has, and the file opener of its file system, if
any.
`FabricIntrinsics` is the intrinsics object, whose methods the comparison,
arithmetic, and bitwise operators and the instance, array, and record
literals with expressions in them call (each `infix <operator>` method, and
`instance`, `array`, `emptyArray`, and `record`); it uses no state of a vat, so
there is one, `FabricIntrinsics.INSTANCE`, which every vat binds as
`intrinsics` and a Flan AST's `Intrinsics` node evaluates to.
`FabricOutputStream` is the output stream object, of class `OutputStream`, a
place to print to (such as the standard output): a value of type `object`
whose `printStr()`, `printValue()`, and `writeBytes()` hand what a program
writes to the print sink that whatever makes the stream supplies, and whose
`close()` closes it. `FabricInputStream` is the
input stream object, of class `InputStream`, a place to read from (such as
the standard input): its `readByte()`, `readBytes()`, and `readAll()` read
from the byte source that whatever makes the stream supplies, waiting for
the bytes, with one position across them, and its `readValue()` reads the
next value from the same bytes, in a format (the codecs', or text split into
strings), taking only the bytes of the text it consumed, with each parser's
`parseNext()` saying how much that was, and the line and column it has
counted over the bytes before as the parser's `origin` read option.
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
