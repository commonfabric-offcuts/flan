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

* `.printStr(<string>)` -- Prints a [`string`](../data-model/string.md)'s
  content as it is: no quotes, no escapes, and nothing added, so no newline
  but one the string has. The argument must be a string, and one with an
  unpaired surrogate is an error, since text is written as UTF-8.
* `.printValue(<value>)`, `.printValue(<value>, <options>)` -- Prints a value
  in a format, and then a newline. With no options, the format is the
  [`debug` form](../formats/debug.md), indented, which writes every value.
  The options are a record, [below](#the-print-options), which may also ask
  for the value to be [styled](#the-style-options). A value which the format
  cannot write is the format's runtime error, and none of the value is
  printed.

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

An empty record is the same as no options. The defaults are these, and not
those of `fvi`'s `--write-format` option, which concerns the results `fvi`
writes and not what a program prints.

A key which is neither one of these three nor a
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
```

## The style options

A printed value is plain text unless the options ask for it to be styled:
colored with ANSI escape sequences, and laid out to a width, as `fvi` styles
its results for a terminal. The program asks, and that is all there is to
it: nothing is taken from the stream, from whether it is a terminal, or from
`fvi`'s `--tty-` options, which concern the results `fvi` writes. `printStr`
is never styled.

The style options are four more keys of the options record:

| Key            | Value                                             | With no such key |
|:---------------|:--------------------------------------------------|:-----------------|
| `color`        | A symbol: `@ansi16`, `@xterm256`, or `@rgb`; or `null` | Plain text  |
| `colorMode`    | A symbol: `@light` or `@dark`                     | `@light`         |
| `colorPalette` | A record: palette overrides                       | No overrides     |
| `width`        | An `int`, 50 through 10000; or the symbol `@none` | `@none`          |

* **`color`** is what turns styling on, and names the
  [depth](../fvi/fvi-tty.md#color-and-depth) the colors are written at. With
  `color: null`, as with no `color` key, the value is printed plain; a
  program which works out its options can say `null` for "none this time".
* **`colorMode`** chooses which
  [default palette](../fvi/fvi-tty.md#the-color-mode-and-the-default-palettes)
  the value is styled by, the one for a light background or the one for a
  dark one.
* **`colorPalette`** overrides that palette, by the rules of
  [palette overrides](../fvi/fvi-tty.md#palette-overrides): the record is a
  palette record or a per-mode record, exactly as `--tty-color-palette`
  takes one, given here as a value.
* **`width`** is the [output width](../fvi/fvi-tty.md#the-output-width) of
  the [layout rules](../fvi/fvi-tty.md#layout), in columns, or `@none` for
  no limit, at which no line is wrapped and no right margin is written. A
  palette which names `border` needs a width of a number of columns, and is
  an error without one.

The other three are options of the color. With no `color` key, any of them
is an error; with `color: null`, each is checked for its type and otherwise
not used.

The keys are `fvi`'s `--tty-` options, with the same meanings, named without
the `tty` and in camel case. What an option detects is not carried over,
since nothing is detected:

| `fvi` option                   | Options                                  |
|:-------------------------------|:-----------------------------------------|
| `--tty-color=off`              | `{ color: null }`, or no `color`         |
| `--tty-color=on:ansi16`        | `{ color: @ansi16 }`                     |
| `--tty-color=on:rgb`           | `{ color: @rgb }`                        |
| `--tty-color=auto`, `on`       | None: the depth is always named          |
| `--tty-color-mode=dark`        | `{ color: ..., colorMode: @dark }`       |
| `--tty-color-mode=auto`        | None: `@light` and `@dark` are the modes |
| `--tty-color-palette=<record>` | `{ color: ..., colorPalette: <record> }` |
| `--tty-width=80`               | `{ color: ..., width: 80 }`              |
| `--tty-width=none`             | `{ color: ..., width: @none }`           |

The defaults differ from the options' in two places: the mode is `@light`
with no `colorMode`, where `--tty-color-mode` asks the terminal; and the
width is unlimited with no `width`, where `fvi` takes a terminal's width.

Every format is styled, as every write format of `fvi` is. The styled text
of a value is made whole before any of it is written, and each styled span
ends reset, so that what is printed does not change the style of what
follows it.

```
$ fvi --no-read 'stdout.printValue({ a: [1, "x"] }, { layout: @compact, color: @ansi16 })' | cat -v
{^[[1;31ma^[[0m:[^[[34m1^[[0m,^[[32m"x"^[[0m]}

$ fvi --no-read 'stdout.printValue("x", { layout: @compact, color: @rgb, colorMode: @dark, colorPalette: { string: { bold: true } } })' | cat -v
^[[1;38;2;0;205;0m"x"^[[0m

$ fvi --no-read 'stdout.printValue({ a: 1 }, { color: @ansi16, width: 50, colorPalette: { border: { background: "white" } } })' | cat -v
^[[47m                                                  ^[[0m
^[[47m ^[[0m{                                               ^[[47m ^[[0m
^[[47m ^[[0m  ^[[1;31ma^[[0m: ^[[34m1^[[0m                                          ^[[47m ^[[0m
^[[47m ^[[0m}                                               ^[[47m ^[[0m
^[[47m                                                  ^[[0m

$ fvi --no-read 'stdout.printValue(1, { width: 80 })'
fvi: In method call `.printValue(1, { width: 80 })`: Cannot use the print option `width` without `color`.
```

A style option of the wrong type, a symbol which names no depth, no mode, or
no width, a width outside the range, a record which is not a well-formed
palette record, or a `border` with no width of a number of columns is a
[runtime error](../flan/errors.md#runtime-error-catalog), and nothing of the
value is printed.
