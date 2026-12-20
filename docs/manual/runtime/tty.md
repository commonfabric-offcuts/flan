Runtime library: terminal palettes
==================================

`core:tty` holds what a program needs to choose a palette for a terminal: two
default palettes, one for each color mode, light and dark, and the steps which
make of one the palette that suits a terminal. `flan` and `fvi` choose theirs by
the same steps (see [terminal output](../terminal-output.md)). What a palette
is, and what it does to a value's text, is in [styled
output](../formats/styled-output.md), and a program prints by one with a data
format's [`write`](./data-formats.md#the-style-keyword-arguments).

* `defaultPalettes`: the [default palettes](#the-default-palettes),
  `{ light, dark }`.
* <code>modeOf(<i>color</i>)</code>: the [color mode](#light-or-dark), `@light`
  or `@dark`, which suits a terminal of a background color.
* <code>overlayPalette(<i>palette</i>, <i>overrides</i>)</code>: one palette
  [laid over another](#laying-one-palette-over-another).
* <code>resolvePalette(<i>palette</i>, <i>depth</i>)</code>: a palette with each
  color resolved to the one color it is [at a depth](#colors-per-depth).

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

Two things about the terminal itself are for the program to find. Its background
color, which `modeOf` judges, is what the [terminal object](./terminal.md)'s
`queryBackground()` gives:

```console
$ flan --eval 'import { modeOf } from core:tty; modeOf(terminal.queryBackground() ?? "#ffffff")'
@light
```

Its color depth is for the program to decide, as the tools do from [the
environment](../terminal-output.md#color-and-depth). A program has the
environment's variables as [`env`](./args.md).

## The value

`core:tty` is a [`record`](../data-model/record.md): `defaultPalettes`, and the
three functions, each of which has an entry on the source's [reference
page](../../../src/flan-system/core/tty.flan). `defaultPalettes` and `modeOf`
are built in, and the same in every vat, `modeOf` a [built-in
object](./README.md#identity-bearing-objects) shared by every vat.
`resolvePalette` and `overlayPalette` are [written in
Flan](./imports.md#sources-written-in-flan), and are each vat's own, made the
first time a program of the vat imports `core:tty`.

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

## Colors per depth

A terminal shows colors at one of three **depths**, from the least precise to
the most:

* `@ansi16`: the sixteen standard colors.
* `@xterm256`: the 256-color palette xterm defined.
* `@rgb`: 24-bit color.

Each of the forms of a [color](../formats/styled-output.md#colors) is that of
one depth: a standard color's name, an <code>xterm<i>N</i></code> index, and an
RGB string. A palette here is as [styled
output](../formats/styled-output.md#palettes) has it, but that a color may also
be a record which gives it per depth, with any of the keys `ansi16` (a name),
`xterm256` (an <code>xterm<i>N</i></code> string), and `rgb` (an RGB string). A
data format's `write` does not take such a color.

`resolvePalette` makes a palette which `write` takes: the same one, with each
`color` and each `background` replaced by the one color it is at the depth, in
the form of that depth. Everything else is kept as it is, a `null` in place of a
color or a style record included.

At a depth the color gives outright, that is the color. A depth it does not give
is derived from the most precise one it does: `rgb`, else `xterm256`, else
`ansi16`.

* **Upward,** a name or an <code>xterm<i>N</i></code> is its xterm value. The
  sixteen names are indices `0` through `15`, with the values below. The rest
  are the 6x6x6 cube (levels 0, 95, 135, 175, 215, and 255) and the grayscale
  ramp (8 through 238, in steps of 10).
* **Downward,** an RGB value goes to the nearest of the 240 cube and ramp colors
  for `@xterm256`, and anything goes to the nearest of the sixteen for
  `@ansi16`. The nearest is the one at the least Euclidean distance in RGB, the
  lowest index winning a tie. This is lossy, and at `@ansi16` coarse: two light
  grays such as `#eee` and `#ccc` both become `white` there, though they are
  distinct at `@xterm256` and `@rgb`.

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

```console
$ flan
> import { resolvePalette } from core:tty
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
```

## The default palettes

`defaultPalettes` is a record of two palettes, one for each color mode, with
some of their colors given per depth. In both, `default` is empty, so the kinds
which a palette does not name are in the terminal's own colors.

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

### The demo renderings

[`style-demo.fval`](./style-demo.fval) holds a value with every kind in it, for
trying a palette. These are its renderings in the two default palettes, as FVAL1
with its prefix, with a `default` background added:

| <img src="style-demo-light.png" width="100%" alt="The default light palette"> | <img src="style-demo-dark.png" width="100%" alt="The default dark palette"> |
|:--:|:--:|
| The default light palette. | The default dark palette. |

A smaller companion, [`style-demo-debug.flan`](./style-demo-debug.flan), is a
Flan program whose value holds forms that FVAL1 cannot write: hashes and pickles
whose tags are outside the FVAL1 tag syntaxes. These are its renderings in
[`debug`](../formats/debug.md) form:

| <img src="style-demo-debug-light.png" width="100%" alt="The debug form in the default light palette"> | <img src="style-demo-debug-dark.png" width="100%" alt="The debug form in the default dark palette"> |
|:--:|:--:|
| `debug` form, the default light palette. | `debug` form, the default dark palette. |

To see the two in a terminal, in the directory which has them:

```
flan --eval 'dataFormats.fval1.write(stdout, dataFormats.fval1.readToEnd(stdin), prefixed: true)' < style-demo.fval
flan --eval "$(cat style-demo-debug.flan)"
```

## Laying one palette over another

`overlayPalette` lays a palette of overrides over another palette, key by key
and property by property. Either may have colors per depth. Each key of the
overrides is a kind or `default`:

* **A style record** changes the palette's entry for the key, or makes one if it
  has none. Each property the record gives replaces the entry's, each it gives
  as `null` is removed, and each it leaves out is kept.
* **`null`** removes the palette's entry for the key altogether. The kind then
  takes everything from `default`, and `border: null` gives a palette with no
  border.
* **A key which the overrides leave out** keeps the palette's entry.

So `{ string: { background: "white" } }` laid over a default palette keeps
strings green and adds the background, and `{ key: { color: null } }` leaves
keys bold in the terminal's own color.

A color is taken whole, one color or one per depth, so laying over and then
resolving for a depth gives what resolving each and then laying over would. The
per-mode records which the tools'
[`paletteOverrides`](../terminal-output.md#palette-overrides) may be are not
taken here: the caller picks the palette for its mode.

```console
$ flan
> import { overlayPalette } from core:tty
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
```

## Light or dark

`modeOf` gives the color mode which suits a terminal, by the color of its
background: the key in `defaultPalettes` of the palette to use there. It goes by
the color's luma, `0.299 R + 0.587 G + 0.114 B`, on components from 0 through
255, computed exactly. The mode is `@light` for a luma of at least 128, and
`@dark` for any other.

The color is in any form which a palette here takes. A standard color's name or
an <code>xterm<i>N</i></code> is judged by its xterm RGB value, and a color per
depth by its RGB value, given or derived.

```console
$ flan
> import { modeOf } from core:tty
> modeOf("#808080")
@light
> modeOf("#7f7f7f")
@dark
> modeOf("brightWhite")
@light
```

## Errors

Each function's arguments are checked, and a wrong one is a [runtime
error](../flan/errors.md#runtime-error-catalog): a palette which is not a
record, or a depth which is not a symbol, or a color which is neither a string
nor a record, is the error of an argument of the wrong class; a depth which is
not one of the three is the error of an argument which is not a value the
function takes; and a palette or a color which is not well-formed is ``Argument
<index> of `<name>()` must be <what>: <problem>``, _what_ being
`a palette record` or `a color`, and _problem_ what is wrong with it.

```console
$ flan
> import { resolvePalette } from core:tty
> resolvePalette({ int: { color: "bogus" } }, @rgb)
entry2:1:1-49: Argument 1 of `resolvePalette()` must be a palette record: Invalid color: `"bogus"` is not a standard color name, an `xterm<N>` index, or an RGB value (`#` and three or six hex digits).
> resolvePalette({}, @none)
entry3:1:1-25: Argument 2 of `resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got `@none`.
```

## References

* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  the 256 indexed colors of the depth `@xterm256`.
* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7), section
  2.5.1: the luma coefficients `modeOf` judges by.
