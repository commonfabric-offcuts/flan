Terminal output of `fvi` and `flan`
===================================

[`fvi`](./fvi.md) and [`flan`](./flan.md) each find out where their output goes,
and print values there in a form which suits that: colored, where a terminal
takes color, and laid out to the terminal's width. This page specifies how,
which is the same for both. It covers the one option for it, `--tty`, and what
is detected where the option does not give a setting.

A tool determines two things for each output, a palette and a width. It does
none of the printing itself. Each value is printed there as a data format's
[`write`](../../src/flan-system/skeletons/core/dataFormats.flan#the-style-keyword-arguments)
prints it with that `palette` and that `width`, which a program can also give.
The page on [styled output](../formats/styled-output.md) specifies what the two
do to the value's text, and the one on [terminal
palettes](../../src/flan-system/core/tty.flan) how a palette is chosen.

## What it applies to

These are the outputs which a tool works out settings for:

* **The program's `stdout` and `stderr`,** in both tools, for a value which the
  program prints there without specifying how. A program specifies it with the
  keyword arguments of `write`, or of the
  [`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan)'s
  `inspectTo`: a `palette` or a `width` which it gives is used as it is given,
  and the one which it leaves out is the stream's. In `flan`, the value which
  `--eval` prints, or an entry of an [interactive
  session](./flan.md#interactive-session), is printed the same way.
* **The results of `fvi`,** which go to stdout, or to the file which
  [`--write-to` or `--append-to`](./fvi.md#writing-to-a-file) names, in
  any write format.
* **The AST which `flan` writes** to stdout with
  [`--debug-ast`](./flan.md#writing-the-ast).

Nothing else is colored or laid out by a tool. A string printed with `printStr`
is styled only as the program
[says](../../src/flan-system/skeletons/core/base/OutputStream.flan#the-style-of-a-printed-string).
A value printed to a file which the program opens is plain, unless the program
says otherwise. And the tools' own messages, the errors on stderr among them,
are always plain.

Detection is separate for each output, since stdout may be a terminal where
stderr is not. An option which is given a value has that value for all of them.

```console
$ flan --tty='{ color: @ansi16 }' \
    --eval 'stdout.printStr("[1]\n"); dataFormats.debug.write(stdout, [1], layout: @compact)' | cat -v
[1]
[^[[34m1^[[0m]
```

## The `--tty` option

<code>--tty=<i>record</i></code> gives the tty options, as a record in FVAL (one
value, with or without the `fval1:` prefix). Every key is optional, and with no
`--tty` at all every option has its default:

* `color`: `@auto`, `@none`, or a depth: `@ansi16`, `@xterm256`, or `@rgb`.
  Default: `@auto`. See [color and depth](#color-and-depth).
* `colorMode`: `@auto`, `@light`, or `@dark`. Default: `@auto`. See [the color
  mode](#the-color-mode).
* `paletteOverrides`: A palette, or one for each color mode. Default: none. See
  [palette overrides](#palette-overrides).
* `width`: `@auto`, `@none`, or an `int`, a number of columns from 50 through
  10000. Default: `@auto`. See [the output width](#the-output-width).

`@auto` is what detects. An option given any other value asks nothing of the
output.

<code>--tty=@<i>path</i></code> reads the record from the file at _path_, as
text in UTF-8. `-` is not accepted: stdin is for the program's input.

With `--tty=none`, every output is treated as not a terminal, whatever it is.
Nothing is detected, and nothing is asked of a terminal. There is no color and
no layout, and everything else which depends on [whether the output is a
terminal](#whether-the-output-is-a-terminal) is as it is for one which is not.
`--tty='{ color: @none, width: @none }'` gives no color and no layout too, with
one difference: with a record, an output which is a terminal is still treated as
one.

```console
$ fvi --tty=none --write-format=compact <<<'{ a: [1, "x", true] }'
{a:[1,"x",true]}
```

A usage error, in each case as <code><i>tool</i>: --tty: <i>reason</i></code>,
with <code><i>path</i>: </code> before the reason when the record is from a
file, is any of:

* Text which is not one value in FVAL, or a value which is not a record.
* A key which is not one of the four.
* A value of the wrong class for its key, or a name the key does not take: `@on`
  and `@off` are not values of `color`, for instance.
* A `width` outside the range.
* `paletteOverrides` which are not [well-formed overrides](#palette-overrides).
* A [border](#a-border-and-no-width) with no width to draw it at.
* A file which cannot be opened or read.

Text which does not parse is located in it: <code><i>line</i>:<i>column</i>:
</code> comes before the reason, or <code><i>path</i>:<i>line</i>:<i>column</i>:
</code> in place of <code><i>path</i>: </code> when the record is from a file.

`--tty` with no value or an empty one (``flan: `--tty` needs a record.``),
`--tty=@` with no path (``flan: `--tty` needs a path after `@`.``), `--tty`
given twice, and `--tty=@-` are usage errors too.

```console
$ flan --tty='{ color: @on }' --eval '1'
flan: --tty: Unknown tty color: `on`.
Try `flan --help`.
```

## What is detected

Where an option is `@auto`, a tool detects what it stands for, from these and
nothing else:

* **[Whether the output is a terminal](#whether-the-output-is-a-terminal).**
  Everything else follows from this: an output which is not a terminal has no
  width and takes no color, unless the options say otherwise.
* **The terminal's column count,** for [the output width](#the-output-width).
* **The environment variables `TERM`, `NO_COLOR`, and `COLORTERM`,** for
  [whether to color, and the depth](#color-and-depth). They are about color
  alone, and have no part in the width. Nothing in the environment defines the
  colors themselves.
* **The terminal's background color,** asked of the terminal itself, for [the
  color mode](#the-color-mode).

These rules, and what `fvi`'s `--incremental-writes=auto` comes to, are written
in Flan, as a system Flan module which every implementation shares:
[`src/flan-system/ttyPolicy.flan`](../../src/flan-system/ttyPolicy.flan). So
are the checks of the option's record and the making of the palette, in
[`src/flan-system/ttyOptions.flan`](../../src/flan-system/ttyOptions.flan).

### Whether the output is a terminal

An output is treated as a terminal when it is one, unless the option is
`--tty=none`, with which it is not, whatever it is. Nothing else has a part in
it: not the keys of a `--tty` record, and not the environment. An option given a
value other than `@auto` is not detected, and the output is a terminal or not
all the same. Below, "the output is a terminal" means that it is treated as one.
What `@auto` stands for in each option depends on that. So does what
[`--incremental-writes=auto`](./fvi.md#incremental-writing) stands for in `fvi`,
and so does [an error message's line](#an-error-messages-line).

A program is not affected by this when it looks at a stream: a stream's
`.isTerminal` and `.columns` are the same whatever `--tty` is.

### The output width

The output width is a number of columns, from 50 through 10000, or it is
unlimited. The `width` option gives it, as an `int` in that range, or as
`@none`, for unlimited. With `width: @auto`, the default, it depends on the
output:

* When the output is a terminal that reports its column count, the width is that
  count clamped to the range: a narrower terminal is taken to be 50 columns
  wide, and a wider one 10000.
* When the output is a terminal that reports no column count, the width is 80.
* When the output is not a terminal, the width is unlimited.

The width does not depend on color: a value which is not colored is [laid
out](../formats/styled-output.md#layout) at a terminal's width all the same.

### Color and depth

The `color` option says whether an output is colored, and at what
[depth](../../src/flan-system/core/tty.flan#colors-per-depth):

* `@auto`: Colored when the output is a terminal, `TERM` is not `dumb`, and
  `NO_COLOR` is unset or empty, at the detected depth. The default.
* `@none`: Never colored.
* A depth: Always colored, at that depth, even when the output is not a
  terminal.

The detected depth is `@rgb` when `COLORTERM` is `truecolor` or `24bit`,
`@xterm256` when `TERM` contains `256color`, and `@ansi16` otherwise.

An output which is colored has a palette, every color of it
[resolved](../../src/flan-system/core/tty.flan#colors-per-depth) for the depth:
the default palette of the color mode, with any overrides laid over it. One
which is not colored has none.

```console
$ fvi --tty='{ color: @ansi16 }' --write-format=compact \
  <<<'{ a: [1, "x", true] }' | cat -v
{^[[1;31ma^[[0m:[^[[34m1^[[0m,^[[32m"x"^[[0m,^[[1;34mtrue^[[0m]}
```

### The color mode

There is a [default
palette](../../src/flan-system/core/tty.flan#the-default-palettes) for each of
two color modes: `@light`, for a light terminal background, and `@dark`, for a
dark one. The `colorMode` option picks the mode. With `@auto`, the default, it
is detected: when the output is a terminal and is colored, the tool [asks the
terminal](../../src/flan-system/skeletons/core/base/Terminal.flan#asking-the-terminal)
for its background color, which is
[judged](../../src/flan-system/core/tty.flan#light-or-dark) light or dark. When
the terminal does not answer with a color, or the output is not a terminal, the
mode is `@light`.

The tool asks as the terminal object's `queryBackground()` does, and so waits up
to a second for a terminal which does not answer. The tools ask for themselves
as follows:

* **Which terminal.** The controlling terminal, `/dev/tty`, stands for the
  output's, which it is for a program run from a shell writing to stdout or to
  `/dev/tty`. For an output that is some other terminal, the answer is the
  controlling terminal's all the same.
* **When.** `fvi` asks for its results as it opens the output, before it reads
  any input. `flan` asks as an interactive session starts, or before it writes
  an AST. For a program's streams, either tool asks when the program first
  prints a value to a terminal without giving its `palette`.
* **How often.** Once in a run, whatever number of outputs need the answer.
* **What the user has typed.** Input waiting at the terminal is kept for
  whatever reads the terminal, or lost, as when [the terminal object
  asks](../../src/flan-system/skeletons/core/base/Terminal.flan#asking-the-terminal),
  whichever output the answer is for. In `flan`'s [interactive
  session](./flan.md#interactive-session), it appears at the prompt.

To avoid the exchange altogether, give a `colorMode` of `@light` or `@dark`.

## An error message's line

The message of an error which ends a program, or its reading or writing, starts
on a line of its own at a terminal. If the last text which the run has written
to a terminal, on any of its outputs, doesn't end with a newline, the tool
writes one there first. That text may be a string which the program printed, or
the start of a value which could not be written. With `--tty=none`, no output is
a terminal, and nothing is added. An [interactive
session](./flan.md#printing-errors-and-leaving) has a rule of its own.

At a terminal:

<!-- examples: skip: run at a terminal -->
```console
$ flan --eval 'stdout.printStr("partial"); [1][@x]'
partial
(program):1:29-35: Index must be an `Int`; got a value of class `Symbol`.
```

## Palette overrides

The `paletteOverrides` option is laid over the default palette of the color
mode, as `overlayPalette()` [lays one palette over
another](../../src/flan-system/core/tty.flan#laying-one-palette-over-another).
Its colors may be [given per
depth](../../src/flan-system/core/tty.flan#colors-per-depth), as those of the
default palettes are. It is either of these:

* **A palette,** which overrides that of whichever mode is in effect.
* **A per-mode record,** <code>{ light: <i>palette</i>, dark: <i>palette</i>
  }</code>, which overrides each mode's palette with the one under its key, and
  leaves a mode with no key unchanged.

A non-empty record whose keys are all among `light` and `dark` is a per-mode
record, and any other is a palette. A record mixing a mode key with other keys
is an error, and so are overrides which name an unknown kind or style key, give
a kind anything but a style record or `null`, or give a malformed color. Each is
a usage error of the `--tty` option, an unknown name or key being reported
[before a wrong value](../flan/functions.md#unknown-keywords-and-keys), as it is
in the option's own record. The overrides are checked whether or not an
output ends up colored, and are not used when it does not.

```console
$ fvi --write-format=compact <<<'{ a: "x" }' --tty="{ color: @ansi16, \
    paletteOverrides: { string: { color: \"red\" }, \
      key: { bold: null, color: null } } }" | cat -v
{a:^[[31m"x"^[[0m}
```

### A border and no width

The default palettes have no [border](../formats/styled-output.md#the-border),
so only overrides can give one, and it needs a width to be drawn at. It is a
usage error in either of these cases:

* The overrides name `border` (other than as `border: null`), in either mode of
  a per-mode record, beside `width: @none`. This is so whether or not anything
  is colored.
* The overrides name it, and the results of `fvi`, or the AST which `flan`
  writes, are colored and have an unlimited width, as where they do not go to a
  terminal and no width is given.

It is not an error for what a program prints to its streams. A value printed
there at an unlimited width is printed without the border.

## References

* [no-color.org](https://no-color.org/): the `NO_COLOR` convention.
* [Terminal Colors](https://github.com/termstandard/colors), "Checking for
  COLORTERM": the `COLORTERM` values `truecolor` and `24bit`.
