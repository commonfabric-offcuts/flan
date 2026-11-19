Runtime library: streams
========================

A stream is an [`object`](./object.md) which a program prints to. There are
two, which the
[standard global environment](./README.md#the-standard-global-environment)
binds: `stdout`, the standard output, and `stderr`, the standard error.

```
$ fvi --no-read 'stdout.printStr("Hello!\n")'
Hello!
```

## The value

A stream is a value of type `object`, and has what every object has. What it
prints goes where the evaluating context says its stream is. In `fvi`,
`stdout` and `stderr` are the standard output and standard error of the
process, whatever [output options](../fvi/README.md#printing) are given. A
program embedding the library gives a vat its streams when it makes the vat;
a stream it gives none for is still bound, and printing to it is a runtime
error.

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

Neither method produces a value (see
[no value](../flan/README.md#no-value)): a call of one is for what it prints.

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

| Key        | Value                                                  | With no such key |
|:-----------|:-------------------------------------------------------|:-----------------|
| `format`   | A symbol: `@fval1`, `@fvj1`, `@json`, `@jsonc`, or `@debug` | `@debug`    |
| `layout`   | A symbol: `@compact` or `@simpleIndented`              | `@simpleIndented` |
| `prefixed` | A boolean: whether to write the format's prefix        | `false`          |
| `incrementalWrites` | A boolean: whether to write the text as it is made | `false`     |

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
fvi: In method call `.printValue(1, { format: @fvj1, layout: @compact })`: Cannot use the print option `layout` with the format `fvj1`.

$ fvi --no-read 'stdout.printValue([1.5, 2], { format: @json, layout: @compact })' 2>&1
fvi: In method call `.printValue([1.5, 2], { format: @json, layout: @compact })`: Cannot write a value of type `int` as JSON.

$ fvi --no-read 'stdout.printValue([1.5, 2], { format: @json, layout: @compact, incrementalWrites: true })' 2>&1
[1.5,fvi: In method call `.printValue([1.5, 2], { format: @json, layout: @compact, incrementalWrites: true })`: Cannot write a value of type `int` as JSON.
```

## The style options

A printed value is plain text, written as its format gives it, unless the
options ask for more: for it to be laid out to a width, and for it to be
styled, which is to say colored with ANSI escape sequences as `fvi` styles
its results for a terminal. The program gives the palette to style by, each
of its colors exactly the color to write, and that is all there is to it:
nothing is taken from the stream, from whether it is a terminal, or from
`fvi`'s `--tty` option, which concerns the results `fvi` writes; there is no
default palette; and no color is worked out from another.

The style options are two more keys of the options record:

| Key       | Value                                                     | With no such key |
|:----------|:----------------------------------------------------------|:-----------------|
| `palette` | A record: the palette                                     | (None: plain)    |
| `width`   | An `int`, 50 through 10000; or the symbol `@none`         | `@none`          |

* **`palette`** is what turns styling on, and is the palette the value is
  styled by: a
  [palette record](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes),
  whose keys are span kinds and `default` and whose members are style
  records, as the terminal-output page defines them. It is the whole
  palette, used as given: a kind it does not name takes its style from the
  `default` entry, and is not styled if there is none, and so an empty
  record styles nothing. A member which is `null` is no entry for its kind.
  With no `palette`, the value is printed plain.
* **`width`** is the [output width](../fvi/fvi-tty.md#the-output-width), in
  columns, to which the value is laid out by the
  [layout rules](../fvi/fvi-tty.md#layout), with or without a palette: each
  line is wrapped there, a piece which is continued ending with `\`. With
  `@none` there is no limit, and the text is not laid out at all. A right
  margin and a border are a palette's, so plain text has neither; a palette
  which names `border` needs a width of a number of columns, and is an error
  without one.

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
option detects: there is no `@auto`, and the width is unlimited with no
`width`, where `fvi` takes a terminal's. `palette` has no counterpart there:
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
fvi: In method call `.printValue(1, { palette: { int: { color: { ansi16: "blue", rgb: "#5454b4" } } } })`: Print option `palette` must be a palette record: Invalid color: must be one color, as a string; got a value of type `record`.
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

| Key     | Value                                                | With no such key |
|:--------|:-----------------------------------------------------|:-----------------|
| `style` | A record: the style                                  | (None: plain)    |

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
escape sequence. As for `printValue`, nothing is taken from the stream or
from `fvi`'s `--tty` option.

```
$ fvi --no-read 'stdout.printStr("warning: ", { style: { bold: true, color: "red" } }); stdout.printStr("two\nlines\n", { style: { dim: true, color: "#888" } })' | cat -v
^[[1;31mwarning: ^[[0m^[[2;38;2;136;136;136mtwo^[[0m
^[[2;38;2;136;136;136mlines^[[0m

$ fvi --no-read 'stdout.printStr("x", { color: @ansi16, style: { bold: true } })'
fvi: In method call `.printStr("x", { color: @ansi16, style: { bold: true } })`: Unknown print option: `color`.
```

A key other than `style`, a value of the wrong type, or a record which is not
a well-formed style record is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
string is printed.

