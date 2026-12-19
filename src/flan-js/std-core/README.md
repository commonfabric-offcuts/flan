@this/std-core
==============

The runtime library's streams, the file system, the intrinsics object,
the breakers, the terminal object, `core:tty`, and the run's inputs: the
object classes of the built-in objects, which `@this/std-builtins` makes a
vat's from (with the other `core:` sources and the data formats, which need
the parsers and so are not here).
`FabricIntrinsics` is the intrinsics object, whose methods the comparison,
arithmetic, bitwise, and coercion (`as`) operators, messages, and the pickle,
array, and record literals with expressions in them call (each
<code>infix <i>operator</i></code> method, and `pickle`, `message`, `array`,
`emptyArray`, and `record`); it uses no state of
a vat, so there is one, `FabricIntrinsics.INSTANCE`, which every vat binds as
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
Both streams' `close()` makes later reads or writes errors.
`FabricRewindableInputStream` (of class `RewindableInputStream`, a built-in
subclass of `InputStream`) wraps an input stream with an outer
`RewindableState` so programs can place `FabricStreamMark` (`StreamMark`)
handles, rewind, and bound lookahead with `maxBytes` without adding state or
per-read checks to plain `InputStream`.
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
catches at the program's top (`exitStatusOf()`).
`FabricTty.RECORD` is `core:tty`'s built-in members: the default palettes,
and the function `modeOf`. Its other members, `overlayPalette` and
`resolvePalette`, are written in Flan (`src/flan-system/core/tty.flan`).

## References

* The manual's `docs/manual/runtime/README.md`,
  `docs/manual/runtime/intrinsics.md`, `docs/manual/runtime/comparison.md`,
  `docs/manual/runtime/streams.md`, and `docs/manual/runtime/args.md`: the
  built-in objects, the intrinsics object and its comparison methods, the
  `stream` object's methods, and the run's `args`, `argv`, and `env`;
  `docs/manual/runtime/class.md`: the classes and `core:base`; and
  `docs/manual/runtime/tty.md`: `core:tty`.
* `docs/development/implementation-notes.md`, "Built-in objects' sequence
  numbers": the numbers `BuiltIns` gives.
