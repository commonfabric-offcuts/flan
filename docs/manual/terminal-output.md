Manual: `fvi` terminal output
=============================

`fvi` finds out where its results go, and writes them to suit: laid out to a
terminal's width, wrapped by `fvi` itself, and colored with ANSI escape
sequences where the terminal takes color. This page specifies all of that:
the one option about it, `--tty`; what `fvi` detects about the output; color;
and layout. The [`fvi` manual](./fvi/README.md) covers everything else about the
tool. Results may be laid out and colored in any write format; diagnostics on
stderr never are. Here, "the output" is where the results go: stdout, or the
file `--write-to` or `--append-to` names (see [writing to a
file](./fvi/README.md#writing-to-a-file)); what this page decides by whether the
output is a terminal looks at that, not at stdout when it is not the output
(see [whether the output is a
terminal](#whether-the-output-is-a-terminal)).

`fvi` decides how the results are printed, and does none of the printing itself.
It resolves the write format, the `--tty` option, the
[`--incremental-writes`](./fvi/README.md#incremental-writing) option, and what it
detects into a format and the keyword arguments that its
[`write`](./runtime/data-formats.md#the-print-keyword-arguments) takes: a layout, a
prefix or none, a width or none, whether the text is written as it is made, and
for color one whole palette, each of its colors [resolved](./runtime/tty.md#colors-per-depth) to exactly
the color to write. Each result is then printed with those, by what prints
for a data format's `write`. So a program which calls that format's `write`
with the same keyword arguments writes exactly what `fvi` writes for a
result, and everything here about color and layout holds for what a program
prints, by the
[style keyword arguments](./runtime/data-formats.md#the-style-keyword-arguments)
it gives.

The same settings reach what a program prints to `stdout` and `stderr`
where it does not say how: a value it prints with no `palette` or no
`width` of its own takes them from `fvi`'s settings for that stream,
worked out as for the results, from the `--tty` option and what is detected
about where the stream goes. Detection, under `@auto`, goes by each stream
separately (stdout may be a terminal and stderr not); an option which sets
a value sets it for both. The terminal is asked for its background color at
most once in a run, and only when colored output to a terminal needs it.
`printStr` is never styled but as the program says. The detection, the
depths, the default palettes, the color modes, and the derivation of one
color from another on this page are `fvi`'s, and `flan`'s, which takes the
same `--tty` option.

## The `--tty` option

<code>--tty=<i>record</i></code> gives the tty options, as a record in FVAL (one
value, with or without the `fval1:` prefix). Every key is optional, and with no
`--tty` at all every option has its default:

* `color`: `@auto`, `@none`, or a depth: `@ansi16`, `@xterm256`, or `@rgb`.
  Default: `@auto`.
* `colorMode`: `@auto`, `@light`, or `@dark`. Default: `@auto`.
* `paletteOverrides`: A palette record or a per-mode record. Default: none.
* `width`: `@auto`, `@none`, or an `int`, a number of columns from 50 through
  10000. Default: `@auto`.

The sections below define each: [`color`](#color-and-depth),
[`colorMode`](#the-color-mode),
[`paletteOverrides`](#palette-overrides), and
[`width`](#the-output-width). `@auto` is what detects; an option given any
other value asks nothing of the output.

<code>--tty=@<i>path</i></code> reads the record from a file, which is read as
an input source is, except that `-` is not accepted (stdin is for values).

`--tty=none` says to treat the output as not a terminal, whatever it is:
nothing is detected and nothing is asked of a terminal, there is no color and
no layout, and everything else which goes by [whether the output is a
terminal](#whether-the-output-is-a-terminal) goes as it does for one which is
not. The results are then the plain text of the write format, wherever they
go. `--tty='{ color: @none, width: @none }'` gives no color and no layout
too, and differs in that alone: with a record, an output which is a terminal
is still treated as one.

```console
$ fvi --tty=none --write-format=compact <<<'{ a: [1, "x", true] }'
{a:[1,"x",true]}
```

A usage error, in each case as <code>fvi: --tty: <i>reason</i></code>, with
<code><i>path</i>: </code> before the reason when the record is from a file, is
any of:

* Text which is not one value in FVAL, or a value which is not a record.
* A key which is not one of the four.
* A value of the wrong class for its key, or a name the key does not take:
  `@on` and `@off` are not values of `color`, for instance.
* A `width` outside the range.
* `paletteOverrides` which are not
  [well-formed overrides](#palette-overrides).
* A [border](./formats/styled-output.md#the-border) with no width to draw it at: `paletteOverrides`
  which name `border` (other than as `border: null`), in either mode of a
  per-mode record, beside `width: @none`, whether or not the results are
  colored; or colored results with a palette which names `border` when the
  width comes out unlimited.
* A file which cannot be opened or read.

Text which does not parse is located in it: <code><i>line</i>:<i>column</i>:
</code> comes before the reason, or <code><i>path</i>:<i>line</i>:<i>column</i>:
</code> in place of <code><i>path</i>: </code> when the record is from a file.

`--tty` with no value or an empty one (``fvi: `--tty` needs a record.``),
`--tty` given twice, and `--tty=@-` are usage errors too.

```console
$ fvi --tty='{ color: @on }' <<<'1'
fvi: --tty: Unknown tty color: `on`.
Try `fvi --help`.
```

## What is detected

When an option is `@auto`, `fvi` detects what it stands for, from these and
nothing else:

* **[Whether the output is a terminal](#whether-the-output-is-a-terminal).**
  Everything else follows from this: an output which is not a terminal has
  no width and takes no color, unless the options say otherwise.
* **The terminal's column count**, for [the output width](#the-output-width).
* **The environment variables `TERM`, `NO_COLOR`, and `COLORTERM`**, for
  [whether to color, and the depth](#color-and-depth). They are about color
  alone, and have no part in the width.
* **The terminal's background color**, asked of the terminal itself, for
  [the color mode](#the-color-mode); and only when
  the results are colored and `colorMode` is `@auto`.

The width does not depend on color: results which are not colored are laid
out at a terminal's width all the same.

### Whether the output is a terminal

`fvi` determines once, before it reads any input, whether the output is
treated as a terminal: it is when it is one, unless the option is
`--tty=none`, with which it is not, whatever it is. Nothing else has a part
in it: not the keys of a `--tty` record (an option given a value other than
`@auto` is not detected, and the output is a terminal or not all the same),
not the environment, and not stdout when it is not the output.

Everything which depends on the output being a terminal goes by that one
determination:

* What `@auto` stands for, in each option of the `--tty` record, as the
  sections below state it.
* What `--incremental-writes=auto` comes to: `on` when the output is treated
  as a terminal, and `off` otherwise (see [incremental
  writing](./fvi/README.md#incremental-writing)).
* The newline which, when a result written as it is made cannot be written,
  ends the line of its partial text before the error message: it is written
  when the output is treated as a terminal, and not otherwise.

Below, "the output is a terminal" means that it is treated as one.

This determination, [the output width](#the-output-width), the color depth,
the color mode (including whether the terminal is asked for its
background), and what `--incremental-writes=auto` comes to are written in
Flan, as a system Flan module that every implementation shares:
[`src/flan-system/ttyPolicy.flan`](../../src/flan-system/ttyPolicy.flan).

### The output width

The output width is a number of columns, from 50 through 10000, or it is
unlimited. The `width` option gives it, as an `int` in that range, or as
`@none`, for unlimited. With `width: @auto`, the default, it depends on the
output:

* When the output is a terminal that reports its column count, the width is
  that count clamped to the range: a narrower terminal is taken to be 50
  columns wide, and a wider one 10000.
* When the output is a terminal that reports no column count, the width
  is 80.
* When the output is not a terminal, the width is unlimited.

At a width which is a number of columns, the results are
[laid out](./formats/styled-output.md#layout) to it. At an unlimited width they are not laid out: no
line is [wrapped](./formats/styled-output.md#wrapping), [the right margin](./formats/styled-output.md#the-right-margin) is not
written, and there can be no [border](./formats/styled-output.md#the-border).

## Color

### Color and depth

The `color` option says whether the results are colored, and at what depth:

* `@auto`: Colored when the output is a terminal, `TERM` is not `dumb`, and
  `NO_COLOR` is unset or empty, at the detected depth. The default.
* `@none`: Never colored.
* A depth: Always colored, at that depth, even when the output is not a
  terminal.

A depth is `@ansi16` (the sixteen standard colors), `@xterm256` (the 256-color
palette xterm defined), or `@rgb` (24-bit color). The detected depth is `rgb`
when `COLORTERM` is `truecolor` or `24bit`, `xterm256` when `TERM` contains
`256color`, and `ansi16` otherwise. `fvi` consults no other environment
variable, and nothing in the environment defines the colors themselves.
Diagnostics on stderr are never colored.

```console
$ fvi --tty='{ color: @ansi16 }' --write-format=compact \
  <<<'{ a: [1, "x", true] }' | cat -v
{^[[1;31ma^[[0m:[^[[34m1^[[0m,^[[32m"x"^[[0m,^[[1;34mtrue^[[0m]}
```

### The color mode

There are two default palettes, one for each color mode: `light`, for a light
terminal background, and `dark`, for a dark one. The `colorMode` option picks
one, as `@light` or `@dark`; `@auto`, the default, detects it: when the output
is a terminal and the results are colored, `fvi` asks
the controlling terminal (`/dev/tty`) for its background color with the xterm
query `ESC ] 11 ; ? BEL`, immediately followed by the Primary Device Attributes
query `ESC [ c`. The reply to the first is <code>ESC &#93; 11 ;
rgb:<i>R</i>/<i>G</i>/<i>B</i></code> terminated by `BEL` or by `ESC \`, each
component one to four hex digits of which the first two (a single digit doubled)
are its 8-bit value; the mode is `light` when the color's luma, `0.299 R + 0.587
G + 0.114 B`, is at least 128, and `dark` otherwise. The second query is a
sentinel: virtually every terminal answers it (<code>ESC &#91; ? <i>params</i>
c</code>), and answers queries in order, so its reply means the terminal has
sent all its replies, and `fvi` stops waiting. For a terminal that answers
neither, `fvi` waits up to one second. With no reply to the first query, or when
the output is not a terminal, the mode is `light`. The controlling terminal
stands for the output's, which it is for a program run from a shell writing to
stdout or to `/dev/tty`; for an output that is some other terminal, the answer
is the controlling terminal's all the same. The exchange prints nothing: `fvi`
puts the terminal in raw mode for it and restores it after, and reports no
failure.

The replies arrive on the terminal's input, mixed with anything typed or pasted
that has not been read yet. When stdin is the same terminal as the output, that
input is not lost: `fvi` reads it as the start of stdin, in order. Input that
arrives during the exchange itself, while the terminal is in raw mode, is not
echoed and gets no line editing (a backspace or end-of-file key arrives as an
ordinary character); the exchange takes one round trip to the terminal, so this
is seldom noticeable. When stdin is not the terminal, the input that the
exchange reads (typed ahead for whatever runs next) is lost. A reply that
arrives after `fvi` has stopped waiting is left on the terminal's input. An
output given as `/dev/tty` itself is not recognized as stdin's terminal, so with
`--write-to=/dev/tty` that input is lost even when stdin is the terminal. To
avoid the exchange altogether, give a `colorMode` of `@light` or `@dark`.

### Palette overrides

The `paletteOverrides` option is a record laid over the default palette of
the color mode; the result is the one palette the results are colored by. The
record is either a palette record, which overrides the palette of whichever
mode is in effect, or a per-mode record, <code>{ light: <i>palette</i>, dark:
<i>palette</i> }</code>, which overrides each mode's palette with the one under
its key and leaves a mode with no key unchanged; a non-empty record whose keys
are all among `light` and `dark` is a per-mode record, any other record is a
palette, and a record mixing a mode key with other keys is an error. A
palette record overrides kind by kind and property by property: each key is
a kind or `default`, each member a style record, and for each entry given,
each property it gives replaces the palette entry's, each it leaves out is
kept, and each it gives as `null` is removed (so that resolution falls
through to `default`, or leaves it unset). A member which is `null` in place
of a style record removes the palette's entry for that key altogether: the
kind then takes everything from `default`, and `border: null` is a palette
with no border. A kind not mentioned keeps the palette's entry. So `{ string: { background: "white" } }` keeps strings green
and adds the background, and `{ key: { color: null } }` leaves keys bold in
the terminal's own color.

Overrides which name an unknown kind or style key, give a kind anything but a
style record or `null`, or give a malformed color are a
[usage error](#the---tty-option). The overrides are checked whether or not
the results end up colored, and are not used when they are not.

```console
$ fvi --write-format=compact <<<'{ a: "x" }' --tty="{ color: @ansi16, \
    paletteOverrides: { string: { color: \"red\" }, \
      key: { bold: null, color: null } } }" | cat -v
{a:^[[31m"x"^[[0m}
```

## References

* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991; ISO/IEC 6429), section 8.3.117 (SGR): the SGR sequences
  colored output is made of, the attributes `1` and `2`, the reset `0`, and the
  eight normal colors, `30` through `37` and `40` through `47`.
* ISO/IEC 8613-6 ([ITU-T T.416](https://www.itu.int/rec/T-REC-T.416)), section
  13.1.8: the SGR parameters `38` and `48`, a direct color (`2`) or an indexed
  one (`5`), to which ECMA-48 reserves those two.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  the bright colors, `90` through `97` and `100` through `107` (aixterm's
  controls); the 256 indexed colors (depth `xterm256`); the forms
  <code>38;5;<i>N</i></code> and <code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code>,
  with `;` between the parameters and no color space identifier, which it
  supports as a variation on ISO/IEC 8613-6; and, for `colorMode: @auto`, OSC
  11, whose `?` queries the background color, and the Primary Device Attributes
  query.
* Xlib's [color strings](https://www.x.org/releases/current/doc/libX11/libX11/libX11.html#Color_Strings),
  "RGB Device String Specification": the
  <code>rgb:<i>R</i>/<i>G</i>/<i>B</i></code> form of the reply to OSC 11, each
  component one to four hex digits, a value scaled to 4, 8, 12, or 16 bits.
* [no-color.org](https://no-color.org/): the `NO_COLOR` convention.
* [Terminal Colors](https://github.com/termstandard/colors), "Checking for
  COLORTERM": the `COLORTERM` values `truecolor` and `24bit`.
* [CSS Color Module Level 4](https://www.w3.org/TR/css-color-4/#hex-notation),
  section 5.2: the `#rgb` and `#rrggbb` forms palettes accept, three digits
  each doubled.
* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7), section
  2.5.1: the luma coefficients that judge a background light or dark.
* Unicode [UAX #11](https://www.unicode.org/reports/tr11/) (East Asian Width),
  [UTS #51](https://www.unicode.org/reports/tr51/) (Unicode Emoji), and
  [UAX #29](https://www.unicode.org/reports/tr29/) (grapheme clusters), through
  [`string-width`](https://github.com/sindresorhus/string-width) (MIT) and
  `Intl.Segmenter`: the display width that padding, the border, and wrapping
  count by.
