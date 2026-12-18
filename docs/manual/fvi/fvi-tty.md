Manual: `fvi` terminal output
=============================

`fvi` finds out where its results go, and writes them to suit: laid out to a
terminal's width, wrapped by `fvi` itself, and colored with ANSI escape
sequences where the terminal takes color. This page specifies all of that:
the one option about it, `--tty`; what `fvi` detects about the output; color;
and layout. The [`fvi` manual](./README.md) covers everything else about the
tool. Results may be laid out and colored in any write format; diagnostics on
stderr never are. Here, "the output" is where the results go: stdout, or the
file `--write-to` or `--append-to` names (see [writing to a
file](./README.md#writing-to-a-file)); what this page decides by whether the
output is a terminal looks at that, not at stdout when it is not the output
(see [whether the output is a
terminal](#whether-the-output-is-a-terminal)).

`fvi` decides how the results are printed, and does none of the printing itself.
It resolves the write format, the `--tty` option, the
[`--incremental-writes`](./README.md#incremental-writing) option, and what it
detects into a format and the keyword arguments that its
[`write`](../runtime/data-formats.md#the-print-keyword-arguments) takes: a layout, a
prefix or none, a width or none, whether the text is written as it is made, and
for color one whole palette, each of its colors [resolved](#colors) to exactly
the color to write. Each result is then printed with those, by what prints
for a data format's `write`. So a program which calls that format's `write`
with the same keyword arguments writes exactly what `fvi` writes for a
result, and everything here about color and layout holds for what a program
prints, by the
[style keyword arguments](../runtime/data-formats.md#the-style-keyword-arguments)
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
[`colorMode`](#the-color-mode-and-the-default-palettes),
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
* A [border](#the-border) with no width to draw it at: `paletteOverrides`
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
  [the color mode](#the-color-mode-and-the-default-palettes); and only when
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
  writing](./README.md#incremental-writing)).
* The newline which, when a result written as it is made cannot be written,
  ends the line of its partial text before the error message: it is written
  when the output is treated as a terminal, and not otherwise.

Below, "the output is a terminal" means that it is treated as one.

This determination, [the output width](#the-output-width), the color depth,
the color mode (including whether the terminal is asked for its
background), and what `--incremental-writes=auto` comes to are written in
Flan, as a system Flan module that every implementation shares:
[`src/flan-system/ttyPolicy.flan`](../../../src/flan-system/ttyPolicy.flan).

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
[laid out](#layout) to it. At an unlimited width they are not laid out: no
line is [wrapped](#wrapping), [the right margin](#the-right-margin) is not
written, and there can be no [border](#the-border).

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

### What is colored

The output is a sequence of spans, each of one kind:

* `punctuation`: A separator: a comma, a colon (that of a hash or quant value
  among them), or the `*` of a <code>hole &#42; <i>N</i></code> hole run; in
  FVJ1, a comma or a colon.
* `delimiter`: A bracket or brace (the brackets of a blob, hash, or quant value
  among them), or the parentheses around the payload of a pickle; in FVJ1, a
  bracket or brace.
* `key`: A record key, quoted or not; in FVJ1, an object key.
* `string`: A string, quotes included. Each line of a multi-line string is a
  span of its own, after its indentation.
* `int`: An `int`, including the count of a <code>hole &#42; <i>N</i></code>
  hole run and the value of a quant.
* `float`: A float, including the value of a quant; in FVJ1, a JSON number or a
  special-number state.
* `boolean`: `true` and `false`; in FVJ1, the same.
* `null`: `null` and `undefined`; in FVJ1, `null`.
* `keyword`: A keyword of FVAL: `void`; the `#` and base that begin a blob or
  hash value, `#0x` and `#base64`; and the `#quant` that begins a quant value.
  More will come.
* `type`: A pickle's `#` and tag, a hash algorithm tag, and a quant's unit;
  in FVJ1, a tag or escape key such as `"/Bytes@1"` or `"/hole"`, and a hash's
  `tag` state.
* `blob`: The hex of a blob, a hash's base64url; in FVJ1, a base64url state
  string.
* `symbol`: A symbol, `@` included; in FVJ1, a symbol's state.
* `whitespace`: Internal whitespace: the spaces inside forms and between tokens,
  and newlines, each newline a span of its own.
* `indent`: The leading whitespace of a line in indented output.
* `rightMargin`: The spaces from the last character of a line through the output
  width. No value has these: they are added when the palette gives this kind a
  background, and only then.
* `border`: The spaces of a one-space border around the whole rendering. No
  value has these: they are drawn when the palette names this kind, and only
  then.
* `prefix`: FVJ1's `fvj1:`, and FVAL's `fval1:` when a format writes it.
* `continuation`: The `\\` which ends a piece of a wrapped line that goes on on
  the next. No value has these: they are written when output is wrapped, and
  only then.

The [`debug` form](../formats/debug.md) is laid out as FVAL is, so its spans are
FVAL's: a tag FVAL1 cannot carry, quoted or not, is a `type` span like any other
tag.

### How a span is written

A span whose kind the palette styles is written as
one SGR sequence, then its text, then the reset sequence `ESC [ 0 m`. The SGR
sequence is `ESC [`, the parameters joined by `;`, and `m`; the parameters are
the attributes in a fixed order (`1` for bold, then `2` for dim), then the
foreground color, then the background color. A color is written in its own
form: a foreground which is an RGB value as
<code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code> in decimal; one which is a
256-color index as <code>38;5;<i>N</i></code>; and one which is a standard color
as that color's code, `30` through `37` for the eight normal colors and `90`
through `97` for the bright ones. A background is the same with `48` for `38`,
and for a standard color with `40` through `47` and `100` through `107`. In
`fvi`'s results every color is of the form of the depth in force (RGB values at
`rgb`, indices at `xterm256`, standard colors at `ansi16`), since `fvi`
[resolves](#colors) its palette for that depth. A span the palette leaves
unstyled is written as its text alone, and so is a newline, whatever style the
palette gives `whitespace`: a newline is always a `whitespace` span of its own,
so every line of output ends reset. Spans are never merged.

### The color mode and the default palettes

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

These records, in FVAL, are the two palettes; `paletteOverrides` takes the
same form. A program reaches them as `core:tty`'s `defaultPalettes`, beside
the steps below as functions ([terminal palettes](../runtime/tty.md)).
The `light` palette:

```json5
{
  default:      {},
  key:          { bold: true, color: "red" },
  string:       { color: "xterm28" },
  int:          { color: "blue" },
  float:        { color: "blue" },
  boolean:      { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  null:         { bold: true, color: { ansi16: "blue", rgb: "#5454b4" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  type:         { bold: true, color: "xterm28" },
  blob:         { color: { ansi16: "magenta", rgb: "#a000a0" } },
  symbol:       { color: "xterm28" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#8c7458" } },
  continuation: { dim: true, color: "yellow" }
}
```

The `dark` palette:

```json5
{
  default:      {},
  key:          { bold: true, color: { ansi16: "red", rgb: "#ee4444" } },
  string:       { color: "green" },
  int:          { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  float:        { color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  boolean:      { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  null:         { bold: true, color: { ansi16: "brightBlue", rgb: "#8484e0" } },
  keyword:      { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  type:         { bold: true, color: "green" },
  blob:         { color: { ansi16: "brightMagenta", rgb: "#e070e0" } },
  symbol:       { color: "green" },
  prefix:       { bold: true,
                color: { ansi16: "brightBlack", rgb: "#a89060" } },
  continuation: { dim: true, color: "yellow" }
}
```

A style record has any of four properties: `bold` and `dim` (booleans),
`color` (the foreground), and `background`. A kind's effective style is
resolved property by property: each property comes from the kind's own
entry when that entry gives it, else from the `default` entry, else is
unset; a span whose every property is unset is written bare. So the key
`default` supplies whatever the named kinds do not say for themselves, and
`{ default: { background: "white" }, string: { color: "green" } }` writes
strings green on white. An empty style record, `{}`, gives nothing of its
own, so a kind with one takes everything from `default`; in both palettes
above `default` is itself empty, which means the terminal's own colors for
`punctuation`, `delimiter`, `whitespace`, `indent`, and `rightMargin`, and so
does a record with no `default` at all. `border` is the one kind `default`
never stands in for: a border is drawn only when the palette names `border`
itself, though its properties then resolve through `default` like any
other kind's.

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

### Colors

A `color` or `background` in a palette of `fvi`'s, which is to say in a
default palette or in the overrides, is one of:

* A string naming a standard color: `black`, `red`, `green`, `yellow`, `blue`,
  `magenta`, `cyan`, or `white`, or the bright one of those, named with
  `bright` in front and the color capitalized, such as `brightGreen`.
* A string <code>xterm<i>N</i></code>, where _N_ is `0` through `255` with no
  leading zeros, such as `xterm28`: the 256-color index _N_.
* A CSS-style RGB string: `#` and exactly six or exactly three hex digits, in
  either case, such as `"#a6e22e"` or `"#fff"`; three digits stand for six
  with each doubled, so `"#fff"` is `"#ffffff"`.
* A record giving the color per depth, with any of the keys `ansi16` (a name),
  `xterm256` (an <code>xterm<i>N</i></code> string), and `rgb` (an RGB string).

Each of the first three is one color, in the form of one depth; the fourth
gives the color at each depth it names. Before the results are printed, `fvi`
resolves every color of the palette to the one color it is at the depth in
force, so that what prints is given exactly the colors to write (a palette
given to a data format's [`write`](../runtime/data-formats.md#the-style-keyword-arguments) is of that
kind already: each of its colors is one of the first three forms, written as
given, and the fourth is not accepted there). At a depth the color gives
outright, that is the color. A depth it does not give is derived from the
most precise one it does (`rgb`, else `xterm256`, else `ansi16`): upward, a name
or an <code>xterm<i>N</i></code> is its xterm value, the sixteen names being
indices `0` through `15` and the rest the 6x6x6 cube (levels 0, 95, 135, 175,
215, 255) and the grayscale ramp (8 through 238 in steps of 10); downward, an
RGB value goes to the nearest of the 240 cube and ramp colors for `xterm256`,
and anything goes to the nearest of the sixteen xterm values for `ansi16`,
nearest meaning the least Euclidean distance in RGB, with the lowest index
winning a tie. Derivation downward is lossy, and at `ansi16` coarse: two light
grays such as `#eee` and `#ccc` both become `white` there, though they are
distinct at `xterm256` and `rgb`. The sixteen standard colors, with their xterm
values, are:

```
black    0 000000   brightBlack    8 7f7f7f
red      1 cd0000   brightRed      9 ff0000
green    2 00cd00   brightGreen   10 00ff00
yellow   3 cdcd00   brightYellow  11 ffff00
blue     4 0000ee   brightBlue    12 5c5cff
magenta  5 cd00cd   brightMagenta 13 ff00ff
cyan     6 00cdcd   brightCyan    14 00ffff
white    7 e5e5e5   brightWhite   15 ffffff
```

## Layout

The layout rules below apply at an output width which is a number of
columns, to results which are colored and to results which are not. The
right margin and the border come from the palette, so results which are not
colored have neither: they are wrapped, and that is all.

### The right margin

When the results are colored, the palette gives `rightMargin` a background,
and the output width is a number of columns, each line of output is padded
with spaces from its last
character through the output width, written as a span of that kind, so that
the rendering has that background across the whole line. Otherwise no padding
is written at all. A line's columns are its
display width as this implementation measures it: one
column for most characters, two for East Asian wide and fullwidth characters
and for emoji presentation, and none for combining marks and other
non-spacing characters, a grapheme cluster (a base character with its marks,
a flag, an emoji sequence) counting as one unit that is never split. The
measure follows Unicode's East Asian Width and emoji data; terminals vary,
so a cell can still be drawn differently from what the padding assumes.

### The border

When the results are colored and the palette names `border` (an entry of its
own, after any override; a `default` entry alone does not count), the
rendering is
surrounded by a one-space border at the output width, written as `border`
spans in that kind's effective style, or as bare spaces when that style is
empty: a line of spaces across the width, then each line of the rendering
as one border space, the line, padding from its last character through the
second-to-last column, and one border space, then another line of spaces
across the width. The padding inside a border is written as `rightMargin`
spans, styled by that kind's effective style or bare when it is empty; it is
always written, since the right border must land in the last column.
Without `border` in the palette, nothing of this happens.

### Wrapping

Whenever the output width is a number of columns, the results are wrapped at
it, with or without color, rather than left to the terminal to wrap, so that
a continued line is marked as one, and the right margin and the border keep
their place: each line of the rendering is cut into pieces of at most the
content width (the output width, or the width less two inside a border),
and each piece is a line of its own, padded and bordered like any other.
Cuts fall at column boundaries, inside a token if need be; a span cut in two
is written as two spans in the same style, so no escape sequence is ever
split and every line still ends reset, and a whitespace span cut at the
boundary is simply shortened. Every piece that is continued on the next ends
with a `\\`, written as a `continuation` span (so the palette styles it
when there is color); it
takes one column, so such a piece holds at most one column less of text than
the content width, while the last piece may fill the width. Each
continuation piece begins with the cut line's own indentation, as many
columns of spaces as the line's leading `indent` span (none for a compact
line), written as an `indent` span; but if fewer than 20 columns of the
content width would remain after that indentation, the piece starts at the
first column instead. The right margin and the border then apply to each
piece as to any line. Columns are display width, as for the right margin,
and a cut never splits a grapheme cluster: a two-column cluster which would
straddle the cut moves whole to the next piece, so a piece may end one
column short, which padding then fills.

```console
$ fvi --write-format=compact --tty='{ width: 50 }' \
    <<<'"0123456789 0123456789 0123456789 0123456789 0123456789 01234567"'
"0123456789 0123456789 0123456789 0123456789 0123\
456789 01234567"
```

## The demo renderings

The manual's own `style-demo.fval`, beside this page, holds a value
with every kind in it, for trying a palette: <code>fvi --read-from=<i>that
file</i></code>. These are its renderings in the two default palettes, made from
that file by `scripts/dev-render-docs` in `fval1:prefixed` form, with a
`default` background added:

| <img src="style-demo-light.png" width="100%" alt="The default light palette"> | <img src="style-demo-dark.png" width="100%" alt="The default dark palette"> |
|:--:|:--:|
| The default light palette. | The default dark palette. |

A smaller companion, `style-demo-debug.flan`, is a Flan program whose value
holds forms that FVAL1 cannot write: hashes and pickles whose tags are
outside the FVAL1 tag syntaxes. These are its renderings in
[`debug`](../formats/debug.md) form, which is colored as FVAL1 is:
<code>fvi --no-read --load-from=<i>that file</i> --write-format=debug</code>.

| <img src="style-demo-debug-light.png" width="100%" alt="The debug form in the default light palette"> | <img src="style-demo-debug-dark.png" width="100%" alt="The debug form in the default dark palette"> |
|:--:|:--:|
| `debug` form, the default light palette. | `debug` form, the default dark palette. |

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
