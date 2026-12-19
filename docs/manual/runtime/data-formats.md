Runtime library: data formats
=============================

A **data format** is a way of writing values as text (or of taking text as
values), which a program reads values from an
[input stream](./streams.md#input-streams) in, or prints them to an
[output stream](./streams.md) in, or parses a value from a `string` or
`blob` in. The streams themselves know no format: a stream reads and
writes bytes and text, and a data format reads a value from a stream, or
writes one to it, taking the stream as an argument. The formats are in
`core:dataFormats`, each by its name:

| Name       | Format                                                    | `read`, `parse` | `write` |
|:-----------|:----------------------------------------------------------|:---------------:|:-------:|
| `debug`    | The [`debug` form](../formats/debug.md)                   |                 | yes     |
| `flanCode` | [Flan](../flan/README.md) code, read as its AST           | yes             |         |
| `fval1`    | [FVAL1](../formats/fval1/README.md)                       | yes             | yes     |
| `fvj1`     | [FVJ1](../formats/fvj1.md)                                | yes             | yes     |
| `json`     | [JSON](../formats/json.md)                                | yes             | yes     |
| `jsonc`    | JSON with comments                                        | yes             | yes     |
| `string`   | Text, as [`string`](../data-model/string.md) values       | yes             |         |

These are the formats of `fvi`'s
[`--read-format`](../fvi/README.md#the-read-format-and-its-variants) and
[`--write-format`](../fvi/README.md#output),
under the same names (`flanCode` is `flan-code` there): `fvi` reads its
input and writes its results with the same formats. A format a direction does not go has no method for it, so
calling it is the usual error of a missing method.

```console
$ flan --eval 'import { fval1 } from core:dataFormats; fval1.write(stdout, { a: [1, "x"] }, layout: @compact)'
{a:[1,"x"]}

$ printf '[1, 2] {"a": 3}' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1, json } from core:dataFormats; const s = new RewindableInputStream(stdin); const f = fval1.reader(s); const j = json.reader(s); => [f.read(), j.read()]'
[
  [
    1,
    2
  ],
  {
    a: 3.0
  }
]
```

## The value

`core:dataFormats` is a [`record`](../data-model/record.md) of the formats
by name. A format is a [runtime value](./README.md#runtime-values) tagged
`core.DataFormat`, whose payload is the record <code>{ name: <i>its name</i>
}</code>. Being data, neither has an `iota`, and each is the same in every vat.

One data format is not data: [`debugger.format`](./debugger.md#methods),
which writes the `debug` form showing objects' state, a capability a vat is
granted with `debugger`. It is an object, with the method `write` of a
format here, and stands wherever a data format is wanted.

## Methods

Besides [a pickle's](../data-model/pickle.md#methods):

* `.readToEnd(stream :: InputStream) :: Any` -- Reads the whole rest of an
  [`InputStream`](./streams.md#input-streams) (or a forwarder to one) as
  exactly one value of the format, leaving the stream at its end on success.
  All six readable formats (`fval1`, `fvj1`, `json`, `jsonc`, `string`, and
  `flanCode`) have it, with no keyword arguments. See
  [reading to the end](#reading-to-the-end).
* `.reader(stream :: RewindableInputStream, split: ?split :: Symbol) ::
  FormatReader` -- Makes a [`FormatReader`](#formatreader) whose `.read()`
  reads the next value of a series from a
  [`RewindableInputStream`](./streams.md#rewindable-input-streams) (or a
  forwarder to one), producing `void` at the end and on every call after. The
  five series formats (`fval1`, `fvj1`, `json`, `jsonc`, and `string`) have it;
  `flanCode` does not. Only `string.reader()` takes the optional keyword
  argument `split`, which chooses how text splits into strings
  (`@newlineSeparated` by default). Giving a plain `InputStream` to `.reader()`
  raises [`StreamNotRewindable`](../flan/errors.md#streamnotrewindable).
* `.parse(text :: String, path: ?path :: String) :: Any` -- Parses a whole text
  as exactly one value of the format, as `.readToEnd()` reads the rest of a
  stream: see [parsing text](#parsing-text).
* `.write(stream :: OutputStream, value :: Any, layout: ?layout :: Symbol,
  indent: ?indent :: Int, prefixed: ?prefixed :: Boolean, incrementalWrites:
  ?incrementalWrites :: Boolean, palette: ?palette :: Record, width: ?width ::
  Int | @none) :: void` -- Prints a value to an output stream, in the format, and
  then a newline, producing `void`. It takes the keyword arguments
  [below](#the-print-keyword-arguments), all optional, which may also ask
  for the value to be [styled](#the-style-keyword-arguments). A value which the format cannot write is
  the format's runtime error. The text of a value is made whole before any
  of it is written, so that none of such a value is printed, unless the
  keyword argument `incrementalWrites` says to write it as it is made. The `debug`
  form, indented, writes every value.

A read starts where the stream's last read stopped, whichever method made
it, and takes only the bytes of what it consumed, so that a program can mix
reads of bytes and of values, or interleave two readers of different formats on
one stream (see [mixing reads](./streams.md#mixing-reads)).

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
```

### `FormatReader`

`FormatReader` (in [`core:base`](./imports.md#core), directly under `Object`,
final, not constructable with `new`) is the class of the reader object returned
by `format.reader(stream)`. Its `iota` is of the vat that called `reader()`,
and across vats it crosses as a [`Forwarder`](./vats.md#what-crosses), as any
object does.

It has one method besides the universal object methods:

* `.read() :: Any | void` -- Reads the next value or string of the series from
  the underlying stream, or `void` when the end of the series is reached.

In detail:

* A value format's reader (`fval1`, `fvj1`, `json`, `jsonc`) reads the next
  value of a series, as `fvi` reads a series: the whitespace (and the comments,
  where the format has them) before the value, and the value. The value needs
  no delimiting from what follows it beyond what the syntax requires.
* `string.reader(stream, split: ?split)` splits text into strings as `fvi`'s
  [`string` variants](../fvi/README.md#reading-strings) do, where `split` is
  `@newlineSeparated` (the default), `@newlineTerminated`, `@nullSeparated`, or
  `@nullTerminated`. A newline is `\n`, `\r`, or `\r\n`; a null is the byte
  `0x00`:
  * `@newlineSeparated` and `@nullSeparated`: each `.read()` gives what lies
    before the next separator (or the end of the input), consumes the separator
    and nothing past it, and omits the separator from the string. The reader
    remembers for itself that a string is owed (initially and after every
    separator it reads), so an empty input yields one `""`, `a\nb\n` yields
    `"a"`, `"b"`, `""`, and then `void`. For `@newlineSeparated`,
    it also remembers when its last separator was `\r`, so it returns the
    preceding string immediately without waiting for the next byte and skips a
    leading `\n` on its next `.read()` if one follows.
  * `@newlineTerminated` and `@nullTerminated`: each `.read()` gives what lies
    before the next terminator together with that terminator, or else the rest
    of the input, and `void` once nothing remains: an empty input yields no
    strings. For `@newlineTerminated`, a bare `\r` waits for the next byte (or
    end of input) to see whether a `\n` follows.
* **Interleaving and rewinding:** each successful `.read()` consumes only the
  bytes of what it returned, so other reads of the stream (byte reads, another
  reader, or rewinding a [`StreamMark`](./streams.md#streammark)) can come
  between calls. A value reader or terminated `string` reader always reads from
  wherever the stream is now: at the end of the stream it returns `void` on
  every call, and if the stream is rewound it reads again from the new
  position. A separated `string` reader likewise reads from the stream's
  current position using its own remembered state (skipping one leading `\n` if
  its own last separator was `\r`), and once it has cleanly reached
  end-of-input and returned its final string, it keeps returning `void` on
  every call even if the stream is rewound. After a failed `.read()`, what the
  stream and reader give is unspecified until the stream is rewound.

### Reading to the end

<code>format.readToEnd(<i>stream</i>)</code> reads the whole rest of an
`InputStream` (or forwarder) as one value, as `fvi`'s
[`whole-file` variant](../fvi/README.md#reading-exactly-one-value) reads a
whole input, and leaves the stream at its end on success.

* In a value format (`fval1`, `fvj1`, `json`, `jsonc`), the rest of the input
  must be exactly one value, with whitespace (and comments, where the format
  has them) around it: none, or a second value after it, is a syntax error. The
  input is parsed incrementally as it arrives rather than buffered to its end
  first, so a syntax error may be reported before the end of the input (and
  before a later I/O error from the stream's source).
* With `string`, the rest of the input is read to its end as one `string`,
  which is empty if the input has already ended.
* With `flanCode`, the rest of the input is read as a Flan program: see
  [reading Flan code](#reading-flan-code).

The input is decoded as UTF-8 (see [Text
encoding](../formats/fval1/README.md#text-encoding)). Input which is not
well-formed in the format, an invalid byte sequence included, is a [syntax
error](../flan/errors.md#syntax-errors), whose location begins with the
stream's name (`stdin:2:5: Unmatched \`]\`.`) and is counted from the stream's
`.location` on a `RewindableInputStream`, or from where the read began on a
plain `InputStream`. After a read fails with a syntax error, how much of the
input it took is unspecified, so what a later read of that stream gives is
unspecified as well. Giving a plain `InputStream` to `.reader()` raises
[`StreamNotRewindable`](../flan/errors.md#streamnotrewindable); any other wrong
first argument or invalid keyword argument is a
[runtime error](../flan/errors.md#runtime-errors), as is a read which the
source of the bytes fails, such as with an I/O error, reported by the host's
error code alone: `` Cannot read from `stdin`: EIO. ``

```console
$ printf 'one\ntwo\n' | flan --eval 'import { RewindableInputStream } from core:base; import { string } from core:dataFormats; const s = new RewindableInputStream(stdin); const sep = string.reader(s); const term = string.reader(s, split: @newlineTerminated); => [sep.read(), term.read()]'
[
  "one",
  """
    two
    """
]

$ printf '1\n2 ]' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const r = fval1.reader(new RewindableInputStream(stdin)); => [r.read(), r.read(), r.read()]'
stdin:2:3: Unmatched `]`.

$ printf '// config\n{ port: 8080 }\n' | flan --eval 'import { fval1 } from core:dataFormats; fval1.readToEnd(stdin)'
{
  port: 8080
}

$ printf 'one\ntwo\n' | flan --eval 'import { RewindableInputStream } from core:base; import { string } from core:dataFormats; const s = new RewindableInputStream(stdin); const r = string.reader(s); => [r.read(), string.readToEnd(s)]'
[
  "one",
  """
    two
    """
]

$ printf '1 2' | flan --eval 'import { fval1 } from core:dataFormats; fval1.readToEnd(stdin)'
stdin:1:3: Unexpected token `2` after the value.

$ flan --eval 'import { fval1 } from core:dataFormats; fval1.reader(stdout)'
program:1:54-59: Argument 1 of `.reader()` must be a `RewindableInputStream`; got a value of class `OutputStream`.

$ printf '1' | flan --eval 'import { fval1 } from core:dataFormats; fval1.reader(stdin)'
program:1:41-59: Method `.reader()` needs a `RewindableInputStream`: wrap the stream with `new RewindableInputStream(stream)`, or use `.readToEnd()`.
```

A program reads the values of an input to its end by making a reader once and
looping until `.read()` produces `void`; an input which is exactly one value is
read with `.readToEnd()`.

```console
$ printf '1 [2] @three' | flan --eval 'import { RewindableInputStream } from core:base
import { fval1 } from core:dataFormats

const r = fval1.reader(new RewindableInputStream(stdin))
let all = []
while (true) {
  const ?v = r.read()
  if (!v?) { break }
  all = [...all, v]
}
=> all'
[
  1,
  [
    2
  ],
  @three
]
```

### Reading Flan code

<code>flanCode.readToEnd(<i>stream</i>)</code> reads the whole rest of the
input as the text of a Flan program, a block without its braces as a
[`flan` program file](../flan-cmd/README.md) is, and produces its
[AST](../flan/ast/README.md), the [`ProgramAst`](../flan/ast/ProgramAst.md) the
text parses to (its imports, and its body, a `Block`), as a value, with the
spans of its nodes counted from where the read starts and its own span's
`path` the stream's name, which the nodes inside it inherit. Like other
formats' `readToEnd`, it parses incrementally as input arrives, leaving the
input at its end on success; a syntax error may be reported before the end of
the input, and how much of the input a failed read took is unspecified.
`flanCode` has no `.reader()` method: a program is never one of a series. Text
which is not a well-formed program is a
[syntax error](../flan/errors.md#syntax-errors), located in the input as a
whole, as a value format's is.

```console
$ printf '=> [1, 2]' | flan --eval 'import { flanCode } from core:dataFormats; flanCode.readToEnd(stdin).tag'
@core.flan.ast.Program@1

$ printf 'const x = 1
x + ]' | flan --eval 'import { flanCode } from core:dataFormats; flanCode.readToEnd(stdin)'
stdin:2:5: Unmatched `]`.
```

### Parsing text

<code>parse(<i>text</i>, path: <i>path</i>)</code> parses a whole text as
exactly one value of the format, as `.readToEnd()` reads the rest of a stream:
_text_ is a `string`, or a `blob`, which is decoded as UTF-8 under the usual
rules (an invalid sequence being a
[syntax error](../flan/errors.md#syntax-errors)). Text holding no value, or
more than one, is an error, as for `readToEnd`; for `string`, the result is the
text itself (so <code>string.parse(<i>blob</i>)</code> decodes a blob); and for
`flanCode`, it is the program's AST, as from
[reading Flan code](#reading-flan-code).

The keyword argument `path? :: String` designates the text's
source, as a stream's name does: a syntax error in the text is
located in it, under that designation (`text` without it), as one in a
stream's input is located under the stream's name; and the spans of a
`flanCode` AST carry it as their `path`.

`flanCode`'s `parse` takes three more, which say what the text is a
program of, as a maker of [vats](./vats.md) needs:

* `form? :: @program | @topLevel | @expression`: `@program` (without it),
  a program as a `flan` program file is, its body a `Block`; `@topLevel`, a
  top-level program as `fvi` runs one, which a vat runs
  [writing its own results](./vats.md#top-level-programs); or
  `@expression`, a program whose body is one expression (text of
  statements is an error).
* `itemName? :: Symbol`: for `@topLevel` only (with another form, it is an
  error), the name the value a top-level program runs against is bound
  under (as `fvi` binds `it`). Without it, the program runs against no
  value.
* `prelude? :: String`: import statements, and nothing else, which the
  program is parsed after, as if it began with them; the imports of them it
  uses are the program's own.

```console
$ flan --eval 'const v = vats.make(dataFormats.flanCode.parse("1 + 1", form: @expression)); => v.init()'
2
```

```console
$ flan --eval 'import { fval1, string } from core:dataFormats; [fval1.parse("[1, 2]"), string.parse(#0x[6869])]'
[
  [
    1,
    2
  ],
  "hi"
]

$ flan --eval 'import { json } from core:dataFormats; json.parse("[1,", path: "settings")'
settings:1:4: Expected a value.
```

A syntax error which `parse`, `readToEnd`, or a reader's `read` raises is one a
program can catch, as
the problem `core.problem.NotWellFormed@1`, with the format's name, the
error's message, and where in the text it is (see [syntax
errors](../flan/errors.md#syntax-errors)):

```console
$ flan --eval 'import { json } from core:dataFormats; try { => json.parse("[1,", path: "settings") } catch (e) { => e.problem }'
#core.problem.NotWellFormed@1 {
  column: 4,
  formatName: @json,
  line: 1,
  message: "Expected a value.",
  path: "settings"
}
```

### The print keyword arguments

The keyword arguments of `write`, each optional, are these, and the
[style keyword arguments](#the-style-keyword-arguments). The format is not
among them: it is the format whose `write` is called.

* `layout? :: Symbol`: `@compact` or `@indented`. Without it:
  `@indented`.
* `indent? :: Int`: from 1 through 16, the number of spaces per level of
  the indented layout. Without it: `2`.
* `prefixed? :: Boolean`: whether to write the format's prefix. Without it:
  `false`.
* `incrementalWrites? :: Boolean`: whether to write the text as it is made.
  Without it: `false`.

In detail:

* **`layout`** is `@indented` for the indented layout, a member
  to a line, or `@compact` for the compact one, with no whitespace. FVJ1 has
  one layout, so `layout` with `fvj1` is an error.
* **`indent`** is the number of spaces each level of the indented layout is
  indented by, a multi-line string's lines included. The compact layout and
  FVJ1 have no indentation, so `indent` with `layout: @compact`, or with
  `fvj1`, is an error, as is one out of range.
* **`prefixed`**, when `true`, writes `fval1:` before an FVAL1 value, and the
  JSONC prefix, `// -*- jsonc -*-`, on a line of its own before a `jsonc`
  value, each time one is printed.
  The formats `fvj1`, `json`, and `debug` have no prefix to choose, and
  `prefixed` with one of them is an error, whatever its value, as `layout`
  is with `fvj1` (FVJ1 text always begins `fvj1:`).
* **`incrementalWrites`** says how the text is written, and has no part in
  what the text is. When `false`, the whole text, with its trailing newline,
  is made and then written to the stream in a single write, never split
  into several: a value which the format cannot write prints nothing, and
  one which it can is written as one unit. Whether the operating system
  then delivers that write in one piece (POSIX promises it only for a pipe
  write of up to `PIPE_BUF` bytes) is between the system and the reader of
  the output. When `true`,
  the text is written as it is made: the start of a long text is written
  before its end is made, the text has no limit on its length, and the text
  made of a value before it is found that the format cannot write it is
  written before the error. Nothing else decides it: not the stream, and
  not the host's own options (`fvi`'s
  [`--incremental-writes`](../fvi/README.md#incremental-writing) is about
  the results `fvi` writes, which it prints with this keyword argument).

The defaults are these, and not those of `fvi`'s `--write-format` option,
which concerns the results `fvi` writes and not what a program prints.

A keyword which is neither one of these four nor a
[style keyword argument](#the-style-keyword-arguments) (`format` included)
is the runtime error of a keyword the method does not take; a value of the
wrong class, or a symbol which names no layout, is a
[runtime error](../flan/errors.md#runtime-error-catalog) too.

The format and the keyword arguments say what `--write-format` says. A word
of the option is the symbol of the same name: `compact` is `@compact`.

| `--write-format=`            | Format   | Keyword arguments                    |
|:-----------------------------|:---------|:-------------------------------------|
| `fval1`                      | `fval1`  | none                                 |
| `fval1:compact`              | `fval1`  | `layout: @compact`                   |
| `fval1:prefixed`             | `fval1`  | `prefixed: true`                     |
| `fval1:compact,prefixed`     | `fval1`  | `layout: @compact, prefixed: true`   |
| `fval1:indent=4`             | `fval1`  | `indent: 4`                          |
| `fvj1`                       | `fvj1`   | none                                 |
| `json`                       | `json`   | none                                 |
| `json:compact`               | `json`   | `layout: @compact`                   |
| `jsonc:compact,prefixed`     | `jsonc`  | `layout: @compact, prefixed: true`   |
| `debug`                      | `debug`  | none                                 |
| `debug:compact`              | `debug`  | `layout: @compact`                   |

```console
$ flan --eval 'import { jsonc } from core:dataFormats; jsonc.write(stdout, [1.5, "x"], layout: @compact, prefixed: true)'
// -*- jsonc -*-
[1.5,"x"]

$ flan --eval 'import { fvj1 } from core:dataFormats; fvj1.write(stdout, 1, layout: @compact)'
program:1:40-78: Cannot use the keyword argument `layout` with the format `fvj1`.

$ flan --eval 'import { fval1 } from core:dataFormats; fval1.write(stdout, { a: [1, 2] }, indent: 4)'
{
    a: [
        1,
        2
    ]
}

$ flan --eval 'import { fval1 } from core:dataFormats; fval1.write(stdout, 1, layout: @compact, indent: 4)'
program:1:41-91: Cannot use the keyword argument `indent` with `layout: @compact`.

$ flan --eval 'import { json } from core:dataFormats; json.write(stdout, [1.5, 2], layout: @compact)' 2>&1
program:1:40-85: Cannot write a value of class `Int` as JSON.

$ flan --eval 'import { json } from core:dataFormats; json.write(stdout, [1.5, 2], layout: @compact, incrementalWrites: true)' 2>&1
[1.5,program:1:40-110: Cannot write a value of class `Int` as JSON.
```

### The style keyword arguments

A printed value is laid out to a width, and styled, which is to say colored
with ANSI escape sequences as `fvi` styles its results for a terminal, as
the keyword arguments say. Where they do not say, the host decides: a value
the program prints to `stdout` or `stderr` without a `palette` or a `width`
takes them from the host's settings for that stream. `fvi` and
[`flan`](../flan-cmd/README.md) work these out for each stream as `fvi`
does for its results, from their [`--tty` option](../fvi/fvi-tty.md) and
what they detect about where the stream goes (so a stream which is not a
terminal is plain, and not laid out, unless `--tty` says otherwise); a host
with no such settings prints such a value plain, and not laid out, and so
does a stream a [file system](./file-system.md) opens, which is never a
terminal and has no settings. What the
keyword arguments give is used as given: the program gives the palette to style by,
each of its colors exactly the color to write, and no color is worked out
from another.

The style keyword arguments are two more of `write`'s:

* `palette? :: Record`: the palette. Without it, the host's palette for the
  stream, if it has one; else the output is plain.
* `width? :: Int | @none`: from 50 through 10000, or `@none`. Without
  it, the host's width for the stream, if it has one; else `@none`.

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
* A string <code>xterm<i>N</i></code>, with _N_ from `0` through `255`, is
  written as the 256-color index _N_.
* A CSS-style RGB string, `#` and three or six hex digits, is written as
  direct (24-bit) color.

[How a span is written](../fvi/fvi-tty.md#how-a-span-is-written) gives the
escape sequence of each. Colors of different forms may be in one palette and
in one style, and each is written as given: nothing is changed to suit a
terminal, so it is for the program to give colors which the terminal it
writes to can show. There is no keyword argument for a color depth, and the
record
which gives a color per depth, which `fvi`'s own palettes may hold, is not a
color here.

`width` is the key of that name in the record of `fvi`'s
[`--tty` option](../fvi/fvi-tty.md#the---tty-option), without what that
option detects: there is no `@auto`, and with no `width` the width is the
host's, which is how a terminal's comes in. `palette` has no counterpart there:
that option's `color` picks or detects a depth, its `colorMode` chooses
between `fvi`'s own default palettes, and its `paletteOverrides` are laid
over the one chosen, all of which is `fvi` deciding what to print with;
`write` takes a palette whole and has no depths, defaults, or modes.

These keyword arguments are what `fvi` itself prints its results with: it
resolves its write format, its `--tty` option, and what it detects about the
output into the keyword arguments on this page, its palette's colors each
[resolved](../fvi/fvi-tty.md#colors) to one color of the depth in force, and
each result is printed as its format's `write` would print it with them.

Every format is styled, as every write format of `fvi` is. Each styled span
ends reset, so that what is printed does not change the style of what
follows it.

```console
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: [1, "x", true] }, layout: @compact, palette: { int: { color: "blue" }, key: { bold: true }, string: { color: "green" } })' | cat -v
{^[[1ma^[[0m:[^[[34m1^[[0m,^[[32m"x"^[[0m,true]}

$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: [1, "x"] }, layout: @compact, palette: { int: { color: "xterm28" }, key: { color: "red" }, string: { background: "brightBlack", color: "#a6e22e" } })' | cat -v
{^[[31ma^[[0m:[^[[38;5;28m1^[[0m,^[[38;2;166;226;46;100m"x"^[[0m]}

$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: 1 }, width: 50, palette: { border: { background: "white" }, key: { color: "red" } })' | cat -v
^[[47m                                                  ^[[0m
^[[47m ^[[0m{                                               ^[[47m ^[[0m
^[[47m ^[[0m  ^[[31ma^[[0m: 1                                          ^[[47m ^[[0m
^[[47m ^[[0m}                                               ^[[47m ^[[0m
^[[47m                                                  ^[[0m

$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, [1000000, 2000000, 3000000, 4000000, 5000000, 6000000, 7000000, 8000000], layout: @compact, width: 50)'
[1000000,2000000,3000000,4000000,5000000,6000000,\
7000000,8000000]

$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, 1, palette: { int: { color: { ansi16: "blue", rgb: "#5454b4" } } })'
program:1:41-127: Print option `palette` must be a palette record: Invalid color: must be one color, as a string; got a value of class `Record`.
```

A style keyword argument of the wrong class, a symbol which names no width,
a width
outside the range, a record which is not a well-formed palette record (a
per-mode record of `fvi`'s among them, and a palette with a color which is
not one color), or a `border` with no width of a number of columns is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
value is printed.
