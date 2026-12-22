Runtime library: streams
========================

A stream is an
[`object`](../../../src/flan-system/skeletons/core/base/Object.flan) which a
program prints to or reads from. An **output stream** is one it prints to; there
are two, which an evaluating context, where it has them, puts in the
[grant](./imports.md#the-grant) of the vat which it makes: `stdout`, the
standard output, and `stderr`, the standard error. An **input stream** is one it
reads from; there is one, `stdin`, the standard input, which a context grants
likewise (see [input streams](#input-streams)). A program which has a [file
system](../../../src/flan-system/skeletons/core/base/FileSystem.flan) opens
files as streams of both kinds.

```console
$ flan
> stdout.printStr("Hello!\n")
Hello!
```

## The value

An output stream is an
[object](../../../src/flan-system/skeletons/core/base/Object.flan) of the
[class](../../../src/flan-system/skeletons/core/base/Class.flan) `OutputStream`,
which `.class` yields, and has what every object has. What it prints goes where
the evaluating context says its stream is. In `fvi`, `stdout` and `stderr` are
the standard output and standard error of the process, whatever [output
options](../../tools/fvi.md#printing) are given. A program embedding the library
gives a vat its streams when it makes the vat; a stream it gives none for is not
bound. A stream a [file
system](../../../src/flan-system/skeletons/core/base/FileSystem.flan) opens to
write writes to its file.

## Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
an output stream has the methods which the class's [reference
page](../../../src/flan-system/skeletons/core/base/OutputStream.flan) specifies:
`.printStr()` and `.writeBytes()`, `.close()`, and the getters `.isTerminal` and
`.columns`. Every method but the getters produces
[`void`](../../flan/evaluation.md#producing-void): a call of one is for what it
does.

The getters are facts about where the output goes, which the evaluating context
gives the stream; they are readable whether or not the stream is closed. In
`fvi` and `flan`, `stdout`'s and `stderr`'s are those of the process's standard
output and standard error. A stream a [file
system](../../../src/flan-system/skeletons/core/base/FileSystem.flan) opens is
never a terminal: its `isTerminal` is `false`, and its `columns` is `void`.

The stream knows no format: a program prints a value to it with a
[data format](./data-formats.md)'s `write`, which takes the stream as an
argument and prints the value in its format, and then a newline, laid out
and styled as the [print keyword arguments](./data-formats.md#the-print-keyword-arguments) and
the stream's host settings say.

```console
$ flan
> import { debug, fval1 } from core:dataFormats
> debug.write(stdout, { a: [1, "x"] })
{
  a: [
    1,
    "x"
  ]
}
> fval1.write(stdout, { a: [1, "x"] }, layout: @compact)
{a:[1,"x"]}
```

## The style of a printed string

The keyword argument of
[`.printStr()`](../../../src/flan-system/skeletons/core/base/OutputStream.flan#printstr),
which it may be given or not, is:

* `style :: ?Record`: the style. Without it, the output is plain.

In detail:

* **`style`** is a [style record](../../formats/styled-output.md#style-records),
  as an entry of a palette is: any of `bold` and `dim` (booleans), `color` (the
  foreground), and `background`, each color exactly [one
  color](../../formats/styled-output.md#colors).

The whole string is printed in the style: each line of it begins with the
style's [escape sequence](../../formats/styled-output.md#how-a-span-is-written)
and ends reset, with the newline between two lines written bare, so that the
style never runs past a line's end or into what is printed next. Nothing else
changes: nothing is added, the text is not wrapped or padded (there is no
width), and an empty string prints nothing. A style which gives no property a
value prints the string plain, with no escape sequence. Unlike a data format's
`write`, it takes nothing from the host: with no `style`, the string is plain,
whatever the stream is, and whatever settings the host has for it.

```console
$ flan --eval 'stdout.printStr("warning: ", style: { bold: true, color: "red" }); stdout.printStr("two\nlines\n", style: { color: "#888", dim: true })' | cat -v
^[[1;31mwarning: ^[[0m^[[2;38;2;136;136;136mtwo^[[0m
^[[2;38;2;136;136;136mlines^[[0m

$ flan --eval 'stdout.printStr("x", color: @ansi16, style: { bold: true })'
program:1:1-59: Method `.printStr()` takes no keyword argument `color`.
```

A keyword other than `style`, a value of the wrong class, or a record which
is not a well-formed style record is a
[runtime error](../../flan/errors.md#runtime-error-catalog), and nothing of the
string is printed.

## Writes which fail

A print or a write to an output stream can fail where the output goes: a disk
fills up, say, or the standard output is a file opened only to read. In `flan`
and `fvi`, and for a stream which a [file
system](../../../src/flan-system/skeletons/core/base/FileSystem.flan) opens, the
failure is the runtime error
[`StreamWriteFailed`](../../flan/errors.md#streamwritefailed),
<code>Cannot write to &#96;<i>stream</i>&#96;: <i>code</i>.</code>, where
_code_ is the host's error code alone, such as `ENOSPC` or `EBADF`, located at
the call which found it. `flan` and `fvi` write the standard output in batches,
writing out what they hold back of it before each read and before anything else
is written to either standard stream, and otherwise once it reaches a size which
is not specified (see [`flan`](../../tools/flan.md#running) and
[`fvi`](../../tools/fvi.md#reading-a-series-of-values-the-default)), so a
failure of `stdout` can come to light at a later call: a later print to
`stdout`, a print to `stderr`, or a read of `stdin` or of a file. What they
still hold back when the program ends is written out then, and a failure in
writing it, which no call of the program's found, has no location: the tool
reports it as its message alone, and exits with status `1`.

```console
$ flan --eval 'stdout.printStr("x\n")' 1< /dev/null
Cannot write to `stdout`: EBADF.
$ echo $?
1
```

A write which finds that the reader of the standard output or the standard
error has gone away (the host's `EPIPE`), as one of `flan`'s or `fvi`'s does
when its output is piped to `head` and `head` has read all it wants, is no
error: the run ends at once, quietly, with exit status `141`, as a Unix tool
which `SIGPIPE` ends does. Nothing is written about it, to either stream, and
no more of the program runs: no `catch` catches it, and no `finally` runs.
What was written to the other stream before then is not lost, nor is the
text of a write to it whose writing out of what was held back first is what
found the reader gone: with `stdout` gone, `stdout.printStr("x\n");
stderr.printStr("y\n")` still writes `y` to stderr. A stream which a file
system opens has no such exception: its reader's going away is a failure as
any other is.

```console
$ flan --eval 'while (true) { stdout.printStr("y\n") }' | head -n 1; echo "status ${PIPESTATUS[0]}"
y
status 141
```

## Input streams

An input stream is an
[object](../../../src/flan-system/skeletons/core/base/Object.flan) of the
[class](../../../src/flan-system/skeletons/core/base/Class.flan) `InputStream`,
and has what every object has. It reads bytes from where the evaluating context
says its input is, each read waiting until the bytes are there or the input has
ended. In `flan` and `fvi`, `stdin` is the standard input of the process, which
the tool shares with the program where it reads stdin itself: see
[`flan`](../../tools/flan.md#running) and
[`fvi`](../../tools/fvi.md#expressions). A program embedding the library gives a
vat its `stdin`, if any, as a source of bytes when it makes the vat. A stream a
[file system](../../../src/flan-system/skeletons/core/base/FileSystem.flan)
opens to read reads from its file.

At the end of the input, a read produces `void`, so that
[`??`](../../flan/operators.md#the-void-wrangler) gives what to use instead.

A stream may be closed by the evaluating context as well as by the program:
a tool which reads stdin itself, as `flan` reads a program given as `-` and
`fvi` reads its input values, closes it once that reading is done, for the
program too. Reading a closed stream is an error, not the end of the input (see
[`.close()`](../../../src/flan-system/skeletons/core/base/InputStream.flan#close)).

### Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
an input stream has the methods which the class's [reference
page](../../../src/flan-system/skeletons/core/base/InputStream.flan) specifies:
reads of bytes, `.close()`, and `.isTerminal`. It has no `.columns`.

The stream knows no format: a program reads a value from it with a
[data format](./data-formats.md)'s `readToEnd`, which takes the stream as an
argument, or a series of them with a reader which the format's `reader` makes.
The reads share one position in the input: each starts where the last one
stopped, whichever method or format made it, so that a program can mix reads of
bytes and of values (see [mixing reads](#mixing-reads)).

### Mixing reads

Reading a series through a [data format](./data-formats.md)'s `.reader()`
needs a [`RewindableInputStream`](#rewindable-input-streams) (or a forwarder to
one), and each successful `.read()` takes only the bytes of the text it
consumed: for a value format, the whitespace and comments before the value, and
the value, and nothing after it; for `string`, the string's text and its
separator or terminator. The bytes after those are left for the next read of
any kind, and need not be text. To see where a value ends, a value format may
look at the character after it (as at the `\n` after a number), which must then
be there to look at, or the input must end; it is not taken. A newline after a
value is left for the next read: a value read skips it as whitespace, and a
byte read gives it.

When a value read fails with a [syntax
error](../../flan/errors.md#syntax-errors) (an invalid UTF-8 byte sequence
included), how much of the input it took is unspecified, so what a later read of
the stream gives is unspecified as well until the stream is rewound.

A plain `InputStream` does not count lines and columns: `.readToEnd()` on a
plain stream locates its syntax errors from where that read began. A
`RewindableInputStream` counts lines and columns over all the bytes taken from
where it started, by reads of either kind, as the
[errors page](../../flan/errors.md#location) counts them over text: a line break
is the byte `\n` or `\r`, or the two together (even when two reads split them),
and every byte but a UTF-8 continuation byte (`0x80` through `0xbf`) is a
column, so a character is one. In `@newlineTerminated` string reads a bare `\r`
waits for the next byte (or end of input) to see whether a `\n` follows
(whereas a `@newlineSeparated` reader remembers its own `\r` separator and
skips a following `\n` on its next `.read()`).

```console
$ printf '[1, 2] "x"\nrest' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const s = new RewindableInputStream(stdin); const r = fval1.reader(s); => [r.read(), r.read(), s.readByte(), s.readAll()]'
[
  [
    1,
    2
  ],
  "x",
  10,
  #0x[72657374]
]

$ printf '42\n#0x[ff]' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const s = new RewindableInputStream(stdin); const r = fval1.reader(s); => [r.read(), s.readByte(), r.read()]'
[
  42,
  10,
  #0x[ff]
]
```

## Rewindable input streams

Plain `InputStream` does not rewind. To try reading in one format and fall back
to another, or to peek ahead with a bounded buffer, wrap an input stream with
`new RewindableInputStream(stream)` (from [`core:base`](./imports.md#core)).

`RewindableInputStream` is a final built-in subclass of `InputStream` (which is
sealed: only built-in subclasses may extend it). Within its own vat, a
rewindable wrapper works wherever an `InputStream` does: every
[data format](./data-formats.md)'s `.reader()` and `.readToEnd()`,
`instanceof InputStream`, and `:: InputStream` guards accept it. Wrapping an
existing `RewindableInputStream`
produces a fresh object sharing the same rewindable state, without adding
another buffer layer; wrapping a closed stream produces a closed wrapper.

A wrapper pulls bytes lazily from the wrapped stream (at most one underlying
read at a time, so interactive inputs and pipes do not block waiting for a full
block). It counts bytes, lines, and columns from its own start (`byte: 0`,
`line: 1`, `column: 1`), whatever was read from the wrapped stream before
wrapping, unless that is itself a `RewindableInputStream`, whose position and
count it shares. Its syntax error locations agree with that: a program that
wants locations in the whole input wraps the stream before reading anything.

Three things to keep in mind when wrapping a stream:

* **Keep reading through the wrapper.** The wrapper reads ahead from the
  wrapped stream (and keeps bytes read past a mark), so direct reads on the
  wrapped stream compete with the wrapper for bytes, rewinding the wrapper
  never moves the wrapped stream, and any bytes the wrapper read ahead are lost
  if the wrapper is dropped.
* **Closing either stream closes both.** Calling `.close()` on the wrapper
  frees any recorded bytes, invalidates all live marks, and closes the wrapped
  stream; closing the wrapped stream (or the host closing it) closes the
  wrapper and invalidates its marks as well. `.isTerminal` stays readable when
  closed.
* **A value read's lookahead counts toward `maxBytes`.** As
  [mixing reads](#mixing-reads) notes, a value format may have to look at the
  character after a value to know it has ended, and that byte counts against
  any active mark's `maxBytes` limit (for example, reading `12345` from
  `"12345 67890"` needs `maxBytes: 6`, not `5`, whereas `"12345"` at the end of
  input needs `5` and self-delimited `"[1]xyz"` needs `3`).

### Methods

Besides everything [`InputStream`](#input-streams) has, a rewindable input
stream has `.mark()`, which places a [`StreamMark`](#streammark), and
`.location`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/RewindableInputStream.flan)
specifies.

### Crossing between vats

Unlike a plain `InputStream`, a `RewindableInputStream` crosses between vats as
a [`Forwarder`](./vats.md#what-crosses), keeping its rewindable state private
to the vat that created it:

* In the receiving vat, its class is `Forwarder`, so `instanceof InputStream`,
  `instanceof RewindableInputStream`, and `:: InputStream` or
  `:: RewindableInputStream` guards fail on it.
* A [data format](./data-formats.md)'s `.reader()` and `.readToEnd()` use only
  the stream's public methods, so they work on a forwarder to a
  `RewindableInputStream` as well as on the stream itself.
* A `StreamMark` made through the forwarder lives on the original stream in its
  own vat; if the other vat forgets to release it (or ends without releasing
  it), that mark stays live on the stream. A program that minds that passes the
  plain `InputStream` instead, for the other vat to wrap on its own.

### StreamMark

A `StreamMark` (in [`core:base`](./imports.md#core), directly under `Object`,
not constructable with `new`) is a handle returned by
[`.mark()`](../../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mark).

Within the limit a mark is given, `maxBytes: n`, byte reads (`readByte()`,
`readBytes()`) are exact: all _n_ bytes may be read, and reading past _n_ when
input remains fails with
[`MarkLimitExceeded`](../../flan/errors.md#marklimitexceeded) (`{ limit }`).
`readSome()` obeys marks and their limits the same way. `maxBytes: 0` is
allowed: 0-byte and end-of-input reads succeed, and any byte read when input
remains fails with `MarkLimitExceeded { limit: 0 }`. Multiple marks may be live
at once, each with its own limit or none; the tightest active limit governs
reads, and releasing a tighter mark restores a looser mark's remaining budget.

When a read hits `MarkLimitExceeded`, every live mark stays intact and
rewindable: a program can catch the error, rewind, and try another format, or
release the mark to keep reading (the peeked byte past the limit is not lost).
As with `NotWellFormed`, how much input a failed value or string read took is
unspecified until you rewind or release.

#### Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
a mark has `.rewind()`, `.release()`, and `.isLive`, which the class's
[reference page](../../../src/flan-system/skeletons/core/base/StreamMark.flan)
specifies.

A program which tries one format and then another rewinds between them, and
releases the mark however the trying ends:

```console
$ printf 'header\n{"a": 1}\n{ b: 2 }\nrest' | flan --eval '
import { RewindableInputStream } from core:base
import { fval1, json, string } from core:dataFormats

fn readOne(stream :: RewindableInputStream) {
  const m = stream.mark(maxBytes: 1024)

  try {
    return ?json.reader(stream).read()
  } catch (e) {
    if ((e.problem.tag != @core.problem.NotWellFormed@1)
        && (e.problem.tag != @core.problem.MarkLimitExceeded@1)) {
      throw e
    }

    m.rewind()
    return ?fval1.reader(stream).read()
  } finally {
    m.release()
  }
}

const r      = new RewindableInputStream(stdin)
const lines  = string.reader(r)
const header = lines.read()
const first  = readOne(r)
const second = readOne(r)
const nl     = r.readByte()
const tail   = lines.read()
=> [header, first, second, nl, tail]'
[
  "header",
  {
    a: 1.0
  },
  {
    b: 2
  },
  10,
  "rest"
]

$ printf '1\n\xff' | flan --eval '
import { RewindableInputStream } from core:base
import { fval1, json } from core:dataFormats
import { messageOf } from core:errors

const prefix = stdin.readBytes(2)
const r      = new RewindableInputStream(stdin)
const start  = r.location
const m      = r.mark(maxBytes: 2)
const err1   = try { => fval1.reader(r).read() } catch (e) { => messageOf(e) }
m.rewind()
const err2   = try { => json.reader(r).read() } catch (e) { => messageOf(e) }
m.rewind()
const raw    = r.readAll()
const end    = r.location
m.release()
=> [prefix, start, err1, err2, raw, end]'
[
  #0x[310a],
  {
    byte: 0,
    column: 1,
    line: 1
  },
  "stdin:1:1: Invalid UTF-8 byte sequence at byte 0.",
  "stdin:1:1: Invalid UTF-8 byte sequence at byte 0.",
  #0x[ff],
  {
    byte: 1,
    column: 2,
    line: 1
  }
]
```
