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
<code>infix <i>operator</i></code> method, and `pickleFrom`, `message`, `array`,
`emptyArray`, and `record`); the standard set is `FabricIntrinsics.INSTANCE`,
which belongs to no vat. Each vat makes its own copy of the set it is given
(`forVat()`), with an `iota()` and an `exit` of the vat's own. The vat's
programs have that copy as `intrinsics`, and a Flan AST's `Intrinsics` node
evaluates to it there. `FabricOutputStream` is the output stream object, of
class `OutputStream`, a place to print to (such as the standard output): a value
of type `object` whose `printStr()` and `writeBytes()` hand what a program
writes to the print sink that whatever makes the stream supplies, and whose
`close()` closes it. It has no code for any format: its plain method
`writeValue()`, which no program reaches, is the internal writing interface
through which a data format's `write()` hands a value and its `PrintFormat` to
the print sink. `FabricInputStream` is the input stream object, of class
`InputStream`, a place to read bytes from (such as the standard input): its
`readByte()`, `readBytes()`, `readSome()`, and `readAll()` read from the byte
source that whatever makes the stream supplies, with one shared buffer and
closed state across them. Plain `InputStream` has no code for any format, does
not rewind, and does not count lines or columns. After either stream's
`close()`, a read or a write is an error. `FabricRewindableInputStream` (of
class `RewindableInputStream`, a built-in subclass of `InputStream`) wraps an
input stream with an outer `RewindableState` so programs can place
`FabricStreamMark` (`StreamMark`) handles, rewind, bound lookahead with
`maxBytes`, and read `.location` without adding state or per-read checks to
plain `InputStream`. `FabricFileSystem` is the file system, of class
`FileSystem`, a capability the host hands a program as `fileSystem`: its
`openRead()` and `openWrite()` open files, through the file opener the host
supplies (a tool's `openSource()` and `openOutput()`), as input and output
streams, each with the next `iota` of the vat, named by its path; its `stat()`
tells what is at a path, by the opener's `kindOf()`; its `subDirectory()` and
`readOnly()` make another over a narrower opener; and `closeAll()` closes the
streams still open, as the host does when the program ends. `FabricBreaker`
is the breaker a `block` makes, of class `Breaker`: its `break()` throws what
only the `block` which made it catches (its `breakOf()` recognizes it), until
that `block` finishes it. `FabricBreaker.makeExit()` makes a vat's exit breaker,
`exit`, whose `break()` takes an exit status (0 to 255) and ends the vat: the
host catches what it throws at the program's top (`exitStatusOf()`).
`FabricTty.RECORD` is `core:tty`'s built-in members: the default palettes,
and the function `modeOf`. Its other members, `overlayPalette` and
`resolvePalette`, are written in Flan (`src/flan-system/core/tty.flan`).

## References

* The manual's `docs/flan/grant.md`,
  `src/flan-system/skeletons/core/base/Intrinsics.flan`,
  `docs/flan/comparing.md`,
  and `src/flan-system/skeletons/core/base/OutputStream.flan`: the built-in
  objects, the intrinsics object and
  its comparison methods, the `stream` object's methods, and the run's `args`,
  `argv`, and `env`; `src/flan-system/skeletons/core/base.flan`: the classes and
  `core:base`; and `src/flan-system/core/tty.flan`: `core:tty`.
* `docs/development/implementation-notes.md`, "Sequence numbers": the numbers
  `BuiltIns` gives.
