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
$ flan --eval 'stdout.printStr("Hello!\n")'
Hello!
```

## The value

An output stream is a value of type `object`, and has what every object
has. Its [class](./class.md), which `.class` yields, is
`OutputStream`. What it
prints goes where the evaluating context says its stream is. In `fvi`,
`stdout` and `stderr` are the standard output and standard error of the
process, whatever [output options](../fvi/README.md#printing) are given. A
program embedding the library gives a vat its streams when it makes the vat;
a stream it gives none for is not bound. A stream a
[file system](./file-system.md) opens to write writes to its file.

## Methods

Besides [an object's](./object.md#methods):

* `.printStr(string :: String, style: ?style :: Record) :: void` -- Prints a
  [`string`](../data-model/string.md)'s content as it is: no quotes, no escapes,
  and nothing added, so no newline but one the string has. A string with an
  unpaired surrogate is an error, since text is written as UTF-8. The optional
  [keyword argument](../flan/functions.md#keyword-arguments) `style` asks for
  the text to be [in a style](#the-style-of-a-printed-string).
* `.writeBytes(blob :: Blob) :: void` -- Writes a
  [`blob`](../data-model/blob.md)'s bytes as they are: nothing added, and in no
  style. (Where the evaluating context has no way to write bytes to the stream,
  they go to it as text, and must then be UTF-8.)
* `.close() :: void` -- Closes the stream: after it, printing or writing to the
  stream is a [runtime error](../flan/errors.md#runtime-error-catalog),
  located at the call. Closing a closed stream does nothing. Any stream may
  be closed, `stdout` and `stderr` included, with what follows from that
  (an error message with nowhere to go, say) being the program's to live
  with. The evaluating context closes the streams a file system opened
  which are still open when the program ends.

Every method produces
[`void`](../flan/evaluation.md#producing-void): a call of one is for what it
does.

### Getters

* `.isTerminal :: Boolean` -- Whether what the stream prints goes to a
  terminal, as the evaluating context says: `false` where the context says
  nothing.
* `.columns :: Int | void` -- The width of that terminal, in columns, as the
  evaluating context says, or `void` if the output is not a terminal or the
  context does not know its width.

They are facts about where the output goes, which the evaluating context
gives the stream; they are readable whether or not the stream is closed. In
`fvi` and `flan`, `stdout`'s and `stderr`'s are those of the process's
standard output and standard error. A stream a
[file system](./file-system.md) opens is never a terminal: its
`isTerminal` is `false`, and its `columns` is `void`.

```console
$ flan --eval '[stdout.isTerminal, stdout.columns ?? @none]' | cat
[
  false,
  @none
]
```

The stream knows no format: a program prints a value to it with a
[data format](./data-formats.md)'s `write`, which takes the stream as an
argument and prints the value in its format, and then a newline, laid out
and styled as the [print keyword arguments](./data-formats.md#the-print-keyword-arguments) and
the stream's host settings say.

```console
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: [1, "x"] })'
{
  a: [
    1,
    "x"
  ]
}

$ flan --eval 'import { fval1 } from core:dataFormats; fval1.write(stdout, { a: [1, "x"] }, layout: @compact)'
{a:[1,"x"]}

$ flan --eval 'stderr.printStr("to the standard error\n")' 2>&1
to the standard error
```

## The style of a printed string

The keyword argument of `printStr`, which it may be given or not, is:

* `style? :: Record`: the style. Without it, the output is plain.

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

A keyword other than `style`, a value of the wrong type, or a record which
is not a well-formed style record is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
string is printed.

## Input streams

An input stream is a value of type `object`, and has what every object has.
Its [class](./class.md) is `InputStream`. It reads bytes from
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
stream is an error, not the end of the input (see `.close()` below).

### Methods

Besides [an object's](./object.md#methods):

* `.readByte() :: Int | void` -- The next byte, an
  [`int`](../data-model/int.md) from 0 through 255, or `void` at the end of
  the input.
* `.readBytes(count :: Int) :: Blob | void` -- The next bytes, at most
  _count_ of them, as a [`blob`](../data-model/blob.md): fewer only at the end
  of the input, and `void` if the input has already ended. _count_ is at
  least `0`; with `0`, the result is an empty `blob`, and nothing is read.
* `.readAll() :: Blob` -- The rest of the input, empty if the input has
  already ended.
* `.close() :: void` -- Closes the stream: after it, reading from it is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  call, and what was read but not yet handed out is let go of. Closing a
  closed stream does nothing, and any input stream may be closed, `stdin`
  included. The evaluating context closes the streams a
  [file system](./file-system.md) opened which are still open when the
  program ends.

An input stream also has the getter `.isTerminal`: whether its bytes come
from a terminal, as the evaluating context says (a `boolean`, `false` where
the context says nothing, and readable whether or not the stream is
closed). In `flan`, `stdin`'s is that of the process's standard input. A
stream a file system opens is never a terminal. An input stream has no
`.columns`.

The stream knows no format: a program reads a value from it with a
[data format](./data-formats.md)'s `read`, which takes the stream as an
argument. The reads share one position in the input: each starts where the
last one stopped, whichever method or format made it, so that a program can
mix reads of bytes and of values (see [mixing reads](#mixing-reads)).

```console
$ printf 'hey' | flan --eval '[stdin.readByte(), stdin.readBytes(5), stdin.readAll(), stdin.readByte() ?? @end]'
[
  104,
  #0x[6579],
  #0x[],
  @end
]
```

```console
$ printf '[1, 2] "x"\nrest' | flan --eval 'import { fval1 } from core:dataFormats; [fval1.read(stdin), fval1.read(stdin), stdin.readByte(), stdin.readAll()]'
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

A value read (a [data format](./data-formats.md)'s `read`) that succeeds takes
only the bytes of the text it consumed: for a value format, the whitespace and
comments before the value, and the value, and nothing after it; for `string`,
the string's text and its separator or
terminator. The bytes after those are left for the next read of any kind,
and need not be text. To see where a value ends, a value format may look at
the character after it (as at the `\n` after a number), which must then be
there to look at, or the input must end; it is not taken. A newline after a
value is left for the next read: a value read skips it as whitespace, and a
byte read gives it.

When a value read fails with a [syntax error](../flan/errors.md#syntax-errors)
(an invalid UTF-8 byte sequence included), how much of the input it took is
unspecified, so what a later read of the stream gives is unspecified as well.

The location of a syntax error counts lines and columns over all the bytes
taken before it, by reads of either kind, as the [errors
page](../flan/errors.md#location) counts them over text: a line break is the
byte `\n` or `\r`, or the two together (even when two reads split them),
and every byte but a UTF-8 continuation byte (`0x80` through `0xbf`) is a
column, so a character is one. Each read looks only at the input from where
it starts: a `\n` just after a `\r` which a byte read took is, for a
`string` read, a newline of its own.

```console
$ printf '42\n#0x[ff]' | flan --eval 'import { fval1 } from core:dataFormats; [fval1.read(stdin), stdin.readByte(), fval1.read(stdin)]'
[
  42,
  10,
  #0x[ff]
]
```

