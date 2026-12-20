Runtime library: terminal palettes
==================================

`core:tty` holds what a program needs to choose a palette for a terminal as
`fvi` does: `fvi`'s two default palettes, and the steps by which `fvi` turns
them, with any overrides, into the palette it styles its results by, for the
color depth and the terminal background in force. What a program then does
with a palette is a data format's
[`write`](./data-formats.md#the-style-keyword-arguments), which takes one
whole, with each color exactly one color.

* `defaultPalettes`: the default palette records, `{ light, dark }`.
* <code>resolvePalette(<i>palette</i>, <i>depth</i>)</code>: a palette record
  with each color resolved to the one color it is at a depth.
* <code>overlayPalette(<i>palette</i>, <i>overrides</i>)</code>: one palette
  record laid over another.
* <code>modeOf(<i>color</i>)</code>: the color mode, `@light` or `@dark`, which
  suits a terminal of a background color.

```console
$ flan
> import { defaultPalettes, overlayPalette, resolvePalette } from core:tty
> const p = overlayPalette(defaultPalettes[@dark], { int: { bold: true } })
> resolvePalette(p, @ansi16)[@int]
{
  bold: true,
  color: "brightBlue"
}
```

`resolvePalette` and `overlayPalette` are [written in
Flan](./imports.md#sources-written-in-flan); `defaultPalettes` and `modeOf` are
built in. All four are on the source's [reference
page](../../../src/flan-system/core/tty.flan). The way `fvi` decides the depth
(from the environment) is not here; asking the terminal for its background,
which `modeOf` judges, is the [terminal object](./terminal.md)'s
`queryBackground()`:

```console
$ flan --eval 'import { modeOf } from core:tty; modeOf(terminal.queryBackground() ?? "#ffffff")'
@light
```

## The value

`core:tty` is a [`record`](../data-model/record.md): `defaultPalettes`, and
the three functions. `defaultPalettes` and `modeOf` are the same in every
vat, `modeOf` a [built-in object](./README.md#identity-bearing-objects)
shared by every vat; `resolvePalette` and `overlayPalette`, written in
Flan, are each vat's own, made the first time a program of the vat imports
`core:tty`. `fvi` and `flan` resolve their own palettes with the same
`resolvePalette`.

```console
$ flan
> import { tty: t } from core:
> t.class.name
@Record
> t.keys()
[
  @defaultPalettes,
  @modeOf,
  @overlayPalette,
  @resolvePalette
]
> tty.defaultPalettes.keys()
[
  @dark,
  @light
]
```

## Palette records

The palettes here are
[palette records](#the-default-palettes)
of `fvi`'s kind: each key is a span kind or `default`, each member a style
record (with any of `bold`, `dim`, `color`, and `background`) or `null`, and
each color is one of the [forms `fvi` takes](#colors-per-depth),
including a record giving the color per depth. A data format's `write` takes
a palette record whose colors are each one color; `resolvePalette` makes one
of those from one of these.

## What it holds

* `defaultPalettes :: { light :: Record, dark :: Record }` -- A record of
  two palette records, `fvi`'s
  [default palettes](#the-default-palettes)
  for that color mode, colors per depth included.
* `resolvePalette(palette :: Record, depth :: @ansi16 | @xterm256 | @rgb) ::
  Record` -- The palette record _palette_ with each color, the `color` and the
  `background` of each style record, replaced by the one color it is at _depth_,
  as `fvi` [resolves](#colors-per-depth) its palette's colors before
  printing. _depth_ is one of the depths of the `--tty` option's `color`.
  Everything else in the record is kept as it is, a `null` in place of a color
  or a style record included. A color given at the depth is that color; one not
  given there is derived from the most precise one given, by the xterm tables
  upward and the nearest color downward.
* `overlayPalette(palette :: Record, overrides :: Record) :: Record` -- The
  palette
  record _overrides_ laid over the palette record _palette_, as `fvi` lays its
  [`paletteOverrides`](../terminal-output.md#palette-overrides) over its default
  palette: name by name and property by property. For each name the
  overrides give a style record, each property it gives replaces the
  palette's, each it gives as `null` is removed, and each it leaves out is
  kept, over the palette's entry for the name or over the empty style; a
  name the overrides give as `null` has no entry in the result; and a name
  they leave out keeps the palette's entry. A color is taken whole, one
  color or one per depth, so laying over and then resolving for a depth
  gives what resolving each and then laying over would. Either record may
  have colors per depth. `fvi`'s per-mode form of overrides, `{ light, dark
  }`, is not taken here: the caller picks the half for its mode.
* `modeOf(color :: String | Record) :: @light | @dark` -- `@light` if _color_
  suits a light terminal background, and `@dark` if a dark one, as `fvi` judges
  the background color a terminal reports: `@light` when the luma, `0.299 R +
  0.587 G + 0.114 B` on components 0 to 255 (computed exactly), is at least 128.
  _color_ is a color in any form a palette takes; a standard color's name or an
  <code>xterm<i>N</i></code> is judged by its xterm RGB value, and a record of
  colors per depth by its RGB value, given or derived.

```console
$ flan
> import { modeOf, overlayPalette, resolvePalette } from core:tty
> const palette = {
|   int: { color: "#a6e22e" },
|   key: { color: { ansi16: "blue", rgb: "#5454b4" } }
| }
> resolvePalette(palette, @xterm256)
{
  int: {
    color: "xterm148"
  },
  key: {
    color: "xterm61"
  }
}
> overlayPalette(
|   { int: { bold: true, color: "red" }, key: { dim: true } },
|   { float: { color: "blue" }, int: { color: null }, key: null }
| )
{
  float: {
    color: "blue"
  },
  int: {
    bold: true
  }
}
> modeOf("#808080")
@light
> modeOf("#7f7f7f")
@dark
> modeOf("brightWhite")
@light
```

## The default palettes

These records, in FVAL, are the two palettes; `paletteOverrides` takes the
same form. A program reaches them as `core:tty`'s `defaultPalettes`, beside
the steps below as functions ([the value](#the-value)).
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

## Colors per depth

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
given to a data format's [`write`](./data-formats.md#the-style-keyword-arguments) is of that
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

## Errors

Each function's arguments are checked, and a wrong one is a
[runtime error](../flan/errors.md#runtime-error-catalog): a palette which is
not a record, or a depth which is not a symbol, or a color which is neither
a string nor a record, is the error of an argument of the wrong class; a
depth which is not one of the three is the error of an argument which is not
a value the function takes; and a palette record or a color which is not
well-formed is ``Argument <index> of `<name>()` must be <what>: <problem>``,
_what_ being `a palette record` or `a color`, and _problem_ what is
wrong with it.

```console
$ flan
> import { resolvePalette } from core:tty
> resolvePalette({ int: { color: "bogus" } }, @rgb)
entry2:1:1-49: Argument 1 of `resolvePalette()` must be a palette record: Invalid color: `"bogus"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).
> resolvePalette({}, @none)
entry3:1:1-25: Argument 2 of `resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@none`.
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

* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7), section
  2.5.1: the luma coefficients `modeOf` judges by.
