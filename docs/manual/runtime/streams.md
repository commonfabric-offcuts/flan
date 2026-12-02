Runtime library: streams
========================

A stream is an [`object`](./object.md) which a program prints to or reads
from. An **output stream** is one it prints to; there are two, which the
[standard global environment](./README.md#the-standard-global-environment)
binds where the evaluating context has them: `stdout`, the standard output,
and `stderr`, the standard error. An **input stream** is one it reads from;
there is one, `stdin`, the standard input, which the standard global
environment likewise binds where the context has it (see
[input streams](#input-streams)). A program which has a
[file system](./file-system.md) opens files as streams of both kinds.

```
$ fvi --no-read 'stdout.printStr("Hello!\n")'
Hello!
```

## The value

An output stream is a value of type `object`, and has what every object
has. Its [class](./class.md), which `.class` yields, is
`core.OutputStream`. What it
prints goes where the evaluating context says its stream is. In `fvi`,
`stdout` and `stderr` are the standard output and standard error of the
process, whatever [output options](../fvi/README.md#printing) are given. A
program embedding the library gives a vat its streams when it makes the vat;
a stream it gives none for is not bound. A stream a
[file system](./file-system.md) opens to write writes to its file.

## Methods

Besides [an object's](./object.md#methods):

* `.printStr(<string>)`, `.printStr(<string>, <options>)` -- Prints a
  [`string`](../data-model/string.md)'s content as it is: no quotes, no
  escapes, and nothing added, so no newline but one the string has. The
  first argument must be a string, and one with an unpaired surrogate is an
  error, since text is written as UTF-8. The options are a record which
  asks for the text to be [in a style](#the-style-of-a-printed-string).
* `.printValue(<value>)`, `.printValue(<value>, <options>)` -- Prints a value
  in a format, and then a newline. With no options, the format is the
  [`debug` form](../formats/debug.md), indented, which writes every value.
  The options are a record, [below](#the-print-options), which may also ask
  for the value to be [styled](#the-style-options). A value which the format
  cannot write is the format's runtime error. The text of a value is made
  whole before any of it is written, so that none of such a value is
  printed, unless the option `incrementalWrites` says to write it as it is
  made.

* `.writeBytes(<blob>)` -- Writes a [`blob`](../data-model/blob.md)'s
  bytes as they are: nothing added, and in no style. (Where the evaluating
  context has no way to write bytes to the stream, they go to it as text,
  and must then be UTF-8.)
* `.close()` -- Closes the stream: after it, printing or writing to the
  stream is a [runtime error](../flan/errors.md#runtime-error-catalog),
  located at the call. Closing a closed stream does nothing. Any stream may
  be closed, `stdout` and `stderr` included, with what follows from that
  (an error message with nowhere to go, say) being the program's to live
  with. The evaluating context closes the streams a file system opened
  which are still open when the program ends.

Every method produces
[`void`](../flan/README.md#producing-void): a call of one is for what it does.

```
$ fvi --no-read 'stdout.printValue({ a: [1, "x"] })'
{
  a: [
    1,
    "x"
  ]
}

$ fvi --no-read 'stdout.printValue({ a: [1, "x"] }, { format: @fval1, layout: @compact })'
{a:[1,"x"]}

$ fvi --no-read 'stderr.printStr("to the standard error\n")' 2>&1
to the standard error
```

## The print options

The options of `printValue` are a [`record`](../data-model/record.md) with
any of these keys, and of the [style options](#the-style-options):

* `format`: A symbol: `@fval1`, `@fvj1`, `@json`, `@jsonc`, or `@debug`. With no
  such key: `@debug`.
* `layout`: A symbol: `@compact` or `@simpleIndented`. With no such key:
  `@simpleIndented`.
* `prefixed`: A boolean: whether to write the format's prefix. With no such key:
  `false`.
* `incrementalWrites`: A boolean: whether to write the text as it is made. With
  no such key: `false`.

In detail:

* **`format`** names the format: [FVAL1](../formats/fval1/README.md),
  [FVJ1](../formats/fvj1.md), [JSON](../formats/json.md), JSON with comments,
  or the [`debug` form](../formats/debug.md).
* **`layout`** is `@simpleIndented` for the simple indented layout, a member
  to a line, or `@compact` for the compact one, with no whitespace. FVJ1 has
  one layout, so `layout` with the format `@fvj1` is an error.
* **`prefixed`**, when `true`, writes `fval1:` before an FVAL1 value, and the
  JSONC prefix, `// -*- jsonc -*-`, on a line of its own before a `jsonc`
  value, each time one is printed.
  The formats `@fvj1`, `@json`, and `@debug` have no prefix to choose, and
  `prefixed: true` with one of them is an error (FVJ1 text always begins
  `fvj1:`).
* **`incrementalWrites`** says how the text is written, and has no part in
  what the text is. When `false`, the whole text is made and then written,
  so that a value which the format cannot write prints nothing. When `true`,
  the text is written as it is made: the start of a long text is written
  before its end is made, the text has no limit on its length, and the text
  made of a value before it is found that the format cannot write it is
  written before the error. Nothing else decides it: not the stream, and
  not the host's own options (`fvi`'s
  [`--incremental-writes`](../fvi/README.md#incremental-writing) is about
  the results `fvi` writes, which it prints with this option).

An empty record is the same as no options. The defaults are these, and not
those of `fvi`'s `--write-format` option, which concerns the results `fvi`
writes and not what a program prints.

A key which is neither one of these four nor a
[style option](#the-style-options), a value of the wrong type, or a symbol
which names no format or no layout is a
[runtime error](../flan/errors.md#runtime-error-catalog).

The options say what `--write-format` says, in a record. A word of the
option is the symbol of the same name, with a word that has a hyphen written
in camel case: `simple-indented` is `@simpleIndented`.

| `--write-format=`            | Options                                                |
|:-----------------------------|:-------------------------------------------------------|
| `fval1`                      | `{ format: @fval1 }`                                   |
| `fval1:compact`              | `{ format: @fval1, layout: @compact }`                 |
| `fval1:prefixed`             | `{ format: @fval1, prefixed: true }`                   |
| `fval1:compact,prefixed`     | `{ format: @fval1, layout: @compact, prefixed: true }` |
| `fvj1`                       | `{ format: @fvj1 }`                                    |
| `json`                       | `{ format: @json }`                                    |
| `json:compact`               | `{ format: @json, layout: @compact }`                  |
| `jsonc:compact,prefixed`     | `{ format: @jsonc, layout: @compact, prefixed: true }` |
| `debug`                      | `{ format: @debug }`, or `{}`                          |
| `debug:compact`              | `{ format: @debug, layout: @compact }`                 |

```
$ fvi --no-read 'stdout.printValue([1.5, "x"], { format: @jsonc, layout: @compact, prefixed: true })'
// -*- jsonc -*-
[1.5,"x"]

$ fvi --no-read 'stdout.printValue(1, { format: @fvj1, layout: @compact })'
program:1:1-57: Cannot use the print option `layout` with the format `fvj1`.

$ fvi --no-read 'stdout.printValue([1.5, 2], { format: @json, layout: @compact })' 2>&1
program:1:1-64: Cannot write a value of type `int` as JSON.

$ fvi --no-read 'stdout.printValue([1.5, 2], { format: @json, layout: @compact, incrementalWrites: true })' 2>&1
[1.5,program:1:1-89: Cannot write a value of type `int` as JSON.
```

## The style options

A printed value is laid out to a width, and styled, which is to say colored
with ANSI escape sequences as `fvi` styles its results for a terminal, as
the options say. Where the options do not say, the host decides: a value
the program prints to `stdout` or `stderr` without a `palette` or a `width`
takes them from the host's settings for that stream. `fvi` and
[`flan`](../flan-cmd/README.md) work these out for each stream as `fvi`
does for its results, from their [`--tty` option](../fvi/fvi-tty.md) and
what they detect about where the stream goes (so a stream which is not a
terminal is plain, and not laid out, unless `--tty` says otherwise); a host
with no such settings prints such a value plain, and not laid out, and so
does a stream a [file system](./file-system.md) opens, which is never a
terminal and has no settings. What the
options give is used as given: the program gives the palette to style by,
each of its colors exactly the color to write, and no color is worked out
from another.

The style options are two more keys of the options record:

* `palette`: A record: the palette. With no such key, the host's palette
  for the stream, if it has one; else the output is plain.
* `width`: An `int`, 50 through 10000; or the symbol `@none`. With no such
  key, the host's width for the stream, if it has one; else `@none`.

In detail:

* **`palette`** is what turns styling on, and is the palette the value is
  styled by: a
  [palette record](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes),
  whose keys are span kinds and `default` and whose members are style
  records, as the terminal-output page defines them. It is the whole
  palette, used as given: a kind it does not name takes its style from the
  `default` entry, and is not styled if there is none, and so an empty
  record styles nothing. A member which is `null` is no entry for its kind.
  With no `palette`, the value is styled by the host's palette for the
  stream, or printed plain.
* **`width`** is the [output width](../fvi/fvi-tty.md#the-output-width), in
  columns, to which the value is laid out by the
  [layout rules](../fvi/fvi-tty.md#layout), with or without a palette: each
  line is wrapped there, a piece which is continued ending with `\`. With
  `@none` there is no limit, and the text is not laid out at all. A right
  margin and a border are a palette's, so plain text has neither; a palette
  the program gives which names `border` needs a width of a number of
  columns, and is an error without one. The host's palette is used without
  its `border` where the width comes to `@none`.

A color in the palette, the `color` or the `background` of a style record, is
exactly one color, and its form is how it is written:

* A string naming a standard color (`"red"`, `"brightGreen"`, and the rest of
  [the sixteen](../fvi/fvi-tty.md#colors)) is written as that color's own
  code.
* A string `xterm<N>`, with `<N>` from `0` through `255`, is written as the
  256-color index `<N>`.
* A CSS-style RGB string, `#` and three or six hex digits, is written as
  direct (24-bit) color.

[How a span is written](../fvi/fvi-tty.md#how-a-span-is-written) gives the
escape sequence of each. Colors of different forms may be in one palette and
in one style, and each is written as given: nothing is changed to suit a
terminal, so it is for the program to give colors which the terminal it
writes to can show. There is no option for a color depth, and the record
which gives a color per depth, which `fvi`'s own palettes may hold, is not a
color here.

`width` is the key of that name in the record of `fvi`'s
[`--tty` option](../fvi/fvi-tty.md#the---tty-option), without what that
option detects: there is no `@auto`, and with no `width` the width is the
host's, which is how a terminal's comes in. `palette` has no counterpart there:
that option's `color` picks or detects a depth, its `colorMode` chooses
between `fvi`'s own default palettes, and its `paletteOverrides` are laid
over the one chosen, all of which is `fvi` deciding what to print with;
`printValue` takes a palette whole and has no depths, defaults, or modes.

These options are what `fvi` itself prints its results with: it resolves
its write format, its `--tty` option, and what it detects about the output
into a record of the options on this page, its palette's colors each
[resolved](../fvi/fvi-tty.md#colors) to one color of the depth in force, and
each result is printed as `printValue` would print it with that record.

Every format is styled, as every write format of `fvi` is. Each styled span
ends reset, so that what is printed does not change the style of what
follows it.

```
$ fvi --no-read 'stdout.printValue({ a: [1, "x", true] }, { layout: @compact, palette: { key: { bold: true }, int: { color: "blue" }, string: { color: "green" } } })' | cat -v
{^[[1ma^[[0m:[^[[34m1^[[0m,^[[32m"x"^[[0m,true]}

$ fvi --no-read 'stdout.printValue({ a: [1, "x"] }, { layout: @compact, palette: { key: { color: "red" }, int: { color: "xterm28" }, string: { color: "#a6e22e", background: "brightBlack" } } })' | cat -v
{^[[31ma^[[0m:[^[[38;5;28m1^[[0m,^[[38;2;166;226;46;100m"x"^[[0m]}

$ fvi --no-read 'stdout.printValue({ a: 1 }, { width: 50, palette: { key: { color: "red" }, border: { background: "white" } } })' | cat -v
^[[47m                                                  ^[[0m
^[[47m ^[[0m{                                               ^[[47m ^[[0m
^[[47m ^[[0m  ^[[31ma^[[0m: 1                                          ^[[47m ^[[0m
^[[47m ^[[0m}                                               ^[[47m ^[[0m
^[[47m                                                  ^[[0m

$ fvi --no-read 'stdout.printValue([1000000, 2000000, 3000000, 4000000, 5000000, 6000000, 7000000, 8000000], { layout: @compact, width: 50 })'
[1000000,2000000,3000000,4000000,5000000,6000000,\
7000000,8000000]

$ fvi --no-read 'stdout.printValue(1, { palette: { int: { color: { ansi16: "blue", rgb: "#5454b4" } } } })'
program:1:1-89: Print option `palette` must be a palette record: Invalid color: must be one color, as a string; got a value of type `record`.
```

A style option of the wrong type, a symbol which names no width, a width
outside the range, a record which is not a well-formed palette record (a
per-mode record of `fvi`'s among them, and a palette with a color which is
not one color), or a `border` with no width of a number of columns is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
value is printed.

## The style of a printed string

The options of `printStr` are a [`record`](../data-model/record.md) with one
key, or none:

* `style`: A record: the style. With no such key, the output is plain.

In detail:

* **`style`** is a style record, as an entry of a
  [palette](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes) is:
  any of `bold` and `dim` (booleans), `color` (the foreground), and
  `background`, each color exactly one color, written in its own form, as
  [in a palette given to `printValue`](#the-style-options).

An empty record is the same as no options.

The whole string is printed in the style: each line of it begins with the
style's escape sequence and ends reset, with the newline between two lines
written bare, so that the style never runs past a line's end or into what
is printed next. Nothing else changes: nothing is added, the text is not
wrapped or padded (there is no width), and an empty string prints nothing.
A style which gives no property a value prints the string plain, with no
escape sequence. Unlike `printValue`'s, nothing is taken from the host:
with no `style`, the string is plain, whatever the stream and the `--tty`
option.

```
$ fvi --no-read 'stdout.printStr("warning: ", { style: { bold: true, color: "red" } }); stdout.printStr("two\nlines\n", { style: { dim: true, color: "#888" } })' | cat -v
^[[1;31mwarning: ^[[0m^[[2;38;2;136;136;136mtwo^[[0m
^[[2;38;2;136;136;136mlines^[[0m

$ fvi --no-read 'stdout.printStr("x", { color: @ansi16, style: { bold: true } })'
program:1:1-63: Unknown print option: `color`.
```

A key other than `style`, a value of the wrong type, or a record which is not
a well-formed style record is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
string is printed.

## Input streams

An input stream is a value of type `object`, and has what every object has.
Its [class](./class.md) is `core.InputStream`. It reads bytes from
where the evaluating context says its input is, each read waiting until the
bytes are there or the input has ended. In `flan`, `stdin` is the standard
input of the process; `fvi` reads its standard input as its own input, and
does not bind `stdin`. A program embedding the library gives a vat its
`stdin`, if any, as a source of bytes when it makes the vat. A stream a
[file system](./file-system.md) opens to read reads from its file.

At the end of the input, a read produces `void`, so that
[`??`](../flan/README.md#the-void-wrangler) gives what to use instead.

### Methods

Besides [an object's](./object.md#methods):

* `.readByte()` -- The next byte, as an [`int`](../data-model/int.md) from 0
  through 255, or `void` at the end of the input.
* `.readBytes(<count>)` -- The next bytes, at most `<count>` of them, as a
  [`blob`](../data-model/blob.md): fewer only at the end of the input, and
  `void` if the input has already ended. `<count>` is an `int`, at least `0`;
  with `0`, the result is an empty `blob`, and nothing is read.
* `.readAll()` -- The rest of the input, as a `blob`, empty if the input has
  already ended.
* `.readValue()`, `.readValue(<options>)` -- The next value, read as text in
  a format, or `void` if the input has none left. With no options, the
  format is [FVAL1](../formats/fval1/README.md). The options are a record,
  [below](#the-read-options). Each call reads one value; with `toEnd`, that
  value is the whole rest of the input.
* `.close()` -- Closes the stream: after it, reading from it is a
  [runtime error](../flan/errors.md#runtime-error-catalog), located at the
  call, and what was read but not yet handed out is let go of. Closing a
  closed stream does nothing, and any input stream may be closed, `stdin`
  included. The evaluating context closes the streams a
  [file system](./file-system.md) opened which are still open when the
  program ends.

The reads share one position in the input: each starts where the last one
stopped, whichever method made it, so that a program can mix reads of bytes
and of values (see [mixing reads](#mixing-reads)).

```
$ printf 'hey' | flan --eval '[stdin.readByte(), stdin.readBytes(5), stdin.readAll(), stdin.readByte() ?? @end]'
[
  104,
  #0x[6579],
  #0x[],
  @end
]
```

```
$ printf '[1, 2] "x"\nrest' | flan --eval '[stdin.readValue(), stdin.readValue(), stdin.readByte(), stdin.readAll()]'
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

### The read options

The options of `readValue` are a [`record`](../data-model/record.md) with any
of these keys, which are those of `fvi`'s
[`--read-format`](../fvi/README.md#the-read-format-and-its-variants) in the form of the
[print options](#the-print-options):

* `format`: A symbol: `@fval1`, `@fvj1`, `@json`, `@jsonc`, or `@string`. With
  no such key: `@fval1`.
* `split`: A symbol: `@newlineSeparated`, `@newlineTerminated`,
  `@nullSeparated`, or `@nullTerminated`. With no such key:
  `@newlineSeparated`. Only with the format `@string`, and not with `toEnd`.
* `toEnd`: A boolean. With no such key: `false`.

In detail:

* **`format`** names the format: [FVAL1](../formats/fval1/README.md),
  [FVJ1](../formats/fvj1.md), [JSON](../formats/json.md), JSON with comments,
  or `string`, text read as [`string`](../data-model/string.md) values. A
  value format reads the next value of a series, as `fvi` reads a series: the
  whitespace (and the comments, where the format has them) before the value,
  and the value. The value needs no delimiting from what follows it beyond
  what the syntax requires, as in `fvi`'s series.
* **`split`** says how `string` input splits into strings, as `fvi`'s
  [`string` variants](../fvi/README.md#reading-strings) do, each read giving
  the next string. A newline is `\n`, `\r`, or `\r\n`; a null is the byte
  `0x00`.
  * `@newlineSeparated` and `@nullSeparated`: a string is what lies before
    the next separator (or the end of the input), and the separator is read
    and is not part of it. So that the strings are those `fvi` reads, a read
    at the end of the input gives an empty string when it is the input's
    first read, or comes just after a read of this kind which read a
    separator, with nothing read since: an empty input is one empty string,
    and `a\nb\n` is three, the last empty.
  * `@newlineTerminated` and `@nullTerminated`: a string is what lies before
    the next terminator, and the terminator, which is part of it, or else
    the rest of the input: so the strings, one after another, are the
    input, and an empty input is no strings at all.
* **`toEnd`**, when `true`, reads the whole rest of the input as one value,
  as `fvi`'s [`whole-file` variant](../fvi/README.md#reading-exactly-one-value)
  reads a whole input, and leaves the input at its end. In a value format,
  the rest of the input must be exactly one value, with whitespace (and
  comments, where the format has them) around it: none, or a second value
  after it, is a syntax error. With `@string`, the rest of the input is one
  string, which is empty if the input has already ended; there is no split.

The input is decoded as UTF-8 (see [Text
encoding](../formats/fval1/README.md#text-encoding)). Input which is not
well-formed in the format, an invalid byte sequence included, is a [syntax
error](../flan/errors.md#syntax-errors), whose location is in the input as a
whole, counted across every read before it, and begins with the stream's
name: `` stdin:2:5: Unmatched `]`. `` An option which is not as described is a
[runtime error](../flan/errors.md#runtime-errors), as is a read which the
source of the bytes fails, such as with an I/O error, reported by the host's
error code alone: `` Cannot read from `stdin`: EIO. ``

```
$ printf 'one\ntwo\n' | flan --eval '[stdin.readValue({ format: @string }), stdin.readValue({ format: @string, split: @newlineTerminated })]'
[
  "one",
  """
    two
    """
]

$ printf '1\n2 ]' | flan --eval '[stdin.readValue(), stdin.readValue(), stdin.readValue()]'
stdin:2:3: Unmatched `]`.

$ printf '// config\n{ port: 8080 }\n' | flan --eval 'stdin.readValue({ toEnd: true })'
{
  port: 8080
}

$ printf 'one\ntwo\n' | flan --eval '[stdin.readValue({ format: @string }), stdin.readValue({ format: @string, toEnd: true })]'
[
  "one",
  """
    two
    """
]

$ printf '1 2' | flan --eval 'stdin.readValue({ toEnd: true })'
stdin:1:3: Unexpected token `2` after the value.
```

### Mixing reads

A value read takes only the bytes of the text it consumed: for a value
format, the whitespace and comments before the value, and the value, and
nothing after it; for `string`, the string's text and its separator or
terminator. The bytes after those are left for the next read of any kind,
and need not be text. To see where a value ends, a value format may look at
the character after it (as at the `\n` after a number), which must then be
there to look at, or the input must end; it is not taken. A newline after a
value is left for the next read: a value read skips it as whitespace, and a
byte read gives it.

The location of a syntax error counts lines and columns over all the bytes
taken before it, by reads of either kind, as the [errors
page](../flan/errors.md#location) counts them over text: a line break is the
byte `\n` or `\r`, or the two together (even when two reads split them),
and every byte but a UTF-8 continuation byte (`0x80` through `0xbf`) is a
column, so a character is one. Each read looks only at the input from where
it starts: a `\n` just after a `\r` which a byte read took is, for a
`string` read, a newline of its own.

```
$ printf '42\n#0x[ff]' | flan --eval '[stdin.readValue(), stdin.readByte(), stdin.readValue()]'
[
  42,
  10,
  #0x[ff]
]
```

Reading the values of an input to its end takes iteration, which Flan does
not have yet: a program reads as many values as it names reads of. An
input which is exactly one value is read with `toEnd`, in one read.
