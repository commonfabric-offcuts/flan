Runtime library: streams
========================

A stream is an [`object`](./object.md) which a program prints to or reads
from. An **output stream** is one it prints to; there are two, which a
vat's [grant](./imports.md#the-grant) holds where the evaluating context
has them: `stdout`, the standard output, and `stderr`, the standard error.
An **input stream** is one it reads from; there is one, `stdin`, the
standard input, which the grant likewise holds where the context has it (see
[input streams](#input-streams)). A program which has a
[file system](./file-system.md) opens files as streams of both kinds.

```console
$ flan
> stdout.printStr("Hello!\n")
Hello!
```

## The value

An output stream is an [object](./object.md) of the [class](./class.md)
`OutputStream`, which `.class` yields, and has what every object has. What
it prints goes where the evaluating context says its stream is. In `fvi`,
`stdout` and `stderr` are the standard output and standard error of the
process, whatever [output options](../fvi/README.md#printing) are given. A
program embedding the library gives a vat its streams when it makes the vat;
a stream it gives none for is not bound. A stream a
[file system](./file-system.md) opens to write writes to its file.

## Methods

Besides [an object's](./object.md#methods), an output stream has these. Every
method but the getters produces [`void`](../flan/evaluation.md#producing-void):
a call of one is for what it does.

The getters are facts about where the output goes, which the evaluating context
gives the stream; they are readable whether or not the stream is closed. In
`fvi` and `flan`, `stdout`'s and `stderr`'s are those of the process's standard
output and standard error. A stream a [file system](./file-system.md) opens is
never a terminal: its `isTerminal` is `false`, and its `columns` is `void`.

The stream knows no format: a program prints a value to it with a
[data format](./data-formats.md)'s `write`, which takes the stream as an
argument and prints the value in its format, and then a newline, laid out
and styled as the [print keyword arguments](./data-formats.md#the-print-keyword-arguments) and
the stream's host settings say.

### `.printStr()`

```
.printStr(string :: String, style: style :: ?Record) :: void
```

Prints a [`string`](../data-model/string.md)'s content as it is: no quotes, no
escapes, and nothing added, so no newline but one the string has. A string with
an unpaired surrogate is an error, since text is written as UTF-8. The optional
[keyword argument](../flan/functions.md#keyword-arguments) `style` asks for the
text to be [in a style](#the-style-of-a-printed-string).

### `.writeBytes()`

```
.writeBytes(blob :: Blob) :: void
```

Writes a [`blob`](../data-model/blob.md)'s bytes as they are: nothing added, and
in no style. (Where the evaluating context has no way to write bytes to the
stream, they go to it as text, and must then be UTF-8.)

### `.close()` of `OutputStream`

```
.close() :: void
```

Closes the stream: after it, printing or writing to the stream is a [runtime
error](../flan/errors.md#runtime-error-catalog), located at the call. Closing a
closed stream does nothing. Any stream may be closed, `stdout` and `stderr`
included, with what follows from that (an error message with nowhere to go, say)
being the program's to live with. The evaluating context closes the streams a
file system opened which are still open when the program ends.

### `.isTerminal` of `OutputStream`

```
.isTerminal :: Boolean
```

Whether what the stream prints goes to a terminal, as the evaluating context
says: `false` where the context says nothing.

### `.columns`

```
.columns :: ?Int
```

The width of that terminal, in columns, as the evaluating context says, or
`void` if the output is not a terminal or the context does not know its width.

### Examples

```console
$ flan --eval '[stdout.isTerminal, stdout.columns ?? @none]' | cat
[
  false,
  @none
]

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
> stderr.printStr("to the standard error\n")
to the standard error
```

## The style of a printed string

The keyword argument of `printStr`, which it may be given or not, is:

* `style :: ?Record`: the style. Without it, the output is plain.

In detail:

* **`style`** is a style record, as an entry of a
  [palette](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes) is:
  any of `bold` and `dim` (booleans), `color` (the foreground), and
  `background`, each color exactly one color, written in its own form, as
  [in a palette given to a data format's `write`](./data-formats.md#the-style-keyword-arguments).

The whole string is printed in the style: each line of it begins with the
style's escape sequence and ends reset, with the newline between two lines
written bare, so that the style never runs past a line's end or into what
is printed next. Nothing else changes: nothing is added, the text is not
wrapped or padded (there is no width), and an empty string prints nothing.
A style which gives no property a value prints the string plain, with no
escape sequence. Unlike a data format's `write`, it takes nothing from the
host:
with no `style`, the string is plain, whatever the stream and the `--tty`
option.

```console
$ flan --eval 'stdout.printStr("warning: ", style: { bold: true, color: "red" }); stdout.printStr("two\nlines\n", style: { color: "#888", dim: true })' | cat -v
^[[1;31mwarning: ^[[0m^[[2;38;2;136;136;136mtwo^[[0m
^[[2;38;2;136;136;136mlines^[[0m

$ flan --eval 'stdout.printStr("x", color: @ansi16, style: { bold: true })'
program:1:1-59: Method `.printStr()` takes no keyword argument `color`.
```

A keyword other than `style`, a value of the wrong class, or a record which
is not a well-formed style record is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
string is printed.

## Input streams

An input stream is an [object](./object.md) of the [class](./class.md)
`InputStream`, and has what every object has. It reads bytes from
where the evaluating context says its input is, each read waiting until the
bytes are there or the input has ended. In `flan` and `fvi`, `stdin` is the
standard input of the process, which the tool shares with the program where
it reads stdin itself: see [`flan`](../flan-cmd/README.md#running) and
[`fvi`](../fvi/README.md#expressions). A program embedding the library gives
a vat its `stdin`, if any, as a source of bytes when it makes the vat. A
stream a [file system](./file-system.md) opens to read reads from its file.

At the end of the input, a read produces `void`, so that
[`??`](../flan/operators.md#the-void-wrangler) gives what to use instead.

A stream may be closed by the evaluating context as well as by the program:
a tool which reads stdin itself, as `flan` reads a program given as `-` and
`fvi` reads its input values, closes it once that reading is done, for the
program too. Reading a closed
stream is an error, not the end of the input (see
[`.close()`](#close-of-inputstream)).

### Methods

Besides [an object's](./object.md#methods), an input stream has these. It has no
`.columns`. The class has a [reference
page](../../reference/core/base/InputStream.md) too.

The stream knows no format: a program reads a value from it with a
[data format](./data-formats.md)'s `read`, which takes the stream as an
argument. The reads share one position in the input: each starts where the
last one stopped, whichever method or format made it, so that a program can
mix reads of bytes and of values (see [mixing reads](#mixing-reads)).

#### `.readByte()`

```
.readByte() :: ?Int
```

The next byte, an [`int`](../data-model/int.md) from 0 through 255, or `void` at
the end of the input.

#### `.readBytes()`

```
.readBytes(count :: Int) :: ?Blob
```

The next bytes, at most _count_ of them, as a [`blob`](../data-model/blob.md):
fewer only at the end of the input, and `void` if the input has already ended.
_count_ is at least `0`; with `0`, the result is an empty `blob`, and nothing is
read.

#### `.readSome()`

```
.readSome(maxBytes :: Int) :: ?Blob
```

Whatever bytes have arrived, at least one byte and at most _maxBytes_ of them,
as a [`blob`](../data-model/blob.md), waiting only if nothing has arrived, and
`void` at the end of the input. _maxBytes_ is at least `0`; with `0`, the result
is an empty `blob`, and nothing is read.

#### `.readAll()`

```
.readAll() :: Blob
```

The rest of the input, empty if the input has already ended.

#### `.close()` of `InputStream`

```
.close() :: void
```

Closes the stream: after it, reading from it is a [runtime
error](../flan/errors.md#runtime-error-catalog), located at the call, and what
was read but not yet handed out is let go of. Closing a closed stream does
nothing, and any input stream may be closed, `stdin` included. The evaluating
context closes the streams a [file system](./file-system.md) opened which are
still open when the program ends.

#### `.isTerminal` of `InputStream`

```
.isTerminal :: Boolean
```

Whether the stream's bytes come from a terminal, as the evaluating context says:
`false` where the context says nothing. It is readable whether or not the stream
is closed. In `flan`, `stdin`'s is that of the process's standard input. A
stream a file system opens is never a terminal.

#### Examples

```console
$ printf 'hey' | flan --eval '[stdin.readByte(), stdin.readBytes(5), stdin.readAll(), stdin.readByte() ?? @end]'
[
  104,
  #0x[6579],
  #0x[],
  @end
]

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
```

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

When a value read fails with a [syntax error](../flan/errors.md#syntax-errors)
(an invalid UTF-8 byte sequence included), how much of the input it took is
unspecified, so what a later read of the stream gives is unspecified as well
until the stream is rewound.

A plain `InputStream` does not count lines and columns: `.readToEnd()` on a
plain stream locates its syntax errors from where that read began. A
`RewindableInputStream` counts lines and columns over all the bytes taken from
where it started, by reads of either kind, as the
[errors page](../flan/errors.md#location) counts them over text: a line break
is the byte `\n` or `\r`, or the two together (even when two reads split them),
and every byte but a UTF-8 continuation byte (`0x80` through `0xbf`) is a
column, so a character is one. In `@newlineTerminated` string reads a bare `\r`
waits for the next byte (or end of input) to see whether a `\n` follows
(whereas a `@newlineSeparated` reader remembers its own `\r` separator and
skips a following `\n` on its next `.read()`).

```console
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
stream has these. The class has a [reference
page](../../reference/core/base/RewindableInputStream.md) too.

#### `.mark()`

```
.mark(maxBytes: n :: ?Int) :: StreamMark
```

Places a [`StreamMark`](#streammark) at the current reading position and begins
retaining bytes read through the wrapper until all live marks at or before them
are released. The optional keyword argument `maxBytes` (an `int` at least `0`;
omitted means unbounded) limits how many bytes past this mark reads may look at
(see [below](#streammark)).

#### `.location`

```
.location :: Record
```

`{ byte, column, line }`: the 0-based byte offset and 1-based line and column of
the next byte to be read, counted from where the wrapper started, in the form
[error locations](../flan/errors.md#location) use (`\n`, `\r`, and `\r\n` each
count as one line break, including a `\r\n` split across two reads; each byte
other than a UTF-8 continuation byte counts as one column). Readable whether or
not the stream is closed.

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
not constructable with `new`) is a handle returned by [`.mark()`](#mark).

Within the limit a mark is given, `maxBytes: n`, byte reads (`readByte()`,
`readBytes()`) are exact: all _n_ bytes may be read, and reading past _n_ when
input remains fails with
[`MarkLimitExceeded`](../flan/errors.md#marklimitexceeded) (`{ limit }`).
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

#### `.rewind()`

```
.rewind() :: void
```

Resets the wrapper's reading position and line and column counts back to where
the mark was placed. The mark stays live (so one mark can try several formats in
a `try` / `finally` block) and any live marks strictly past its position are
invalidated. Rewinding a released or invalidated mark throws
[`MarkReleased`](../flan/errors.md#markreleased); on a closed stream, it throws
[`StreamClosed`](../flan/errors.md#streamclosed).

#### `.release()`

```
.release() :: void
```

Releases the mark, letting the wrapper free any recorded bytes no longer needed
by earlier live marks. Idempotent, and a no-op on a closed stream.

#### `.isLive`

```
.isLive :: Boolean
```

Whether the mark has not been released or invalidated and the stream is still
open.

#### Examples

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
