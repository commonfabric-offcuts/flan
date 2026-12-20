@this/std-tty
=============

Tty rendering: the layout of `@this/output`'s spans to a width and their
styling with ANSI SGR color, as the manual's `formats/styled-output.md`
specifies, whether or not the text goes to a terminal. `AnsiRenderer` renders a
value's spans whole, and `AnsiPassSink` is an output sink that renders a line at
a time as a writer makes the text and passes the result on, by the same
rendering. Spans are styled through a `Palette` of `Style`s (bold, dim, a
`Color`, and a background `Color`). A `Color` is exactly one color, in one of
three forms (a standard color's name, a 256-color index, an RGB value), and is
written in that form: the renderer has no color depth and derives no color from
another.

Choosing a palette for a terminal is here too, apart from the rendering, as
depth-aware palette records, which `core:tty` offers programs and `fvi` uses:
the default palettes (`DefaultPalette`), FVAL1 records whose colors may be
given per depth; `DepthColor`, such a color, with the derivation of one
depth's color from another's; and `ColorLuma`, the judgment of a background
color as light or dark. Resolving a palette record's colors for a depth, and
laying one record over another, are `core:tty`'s `resolvePalette()` and
`overlayPalette()`, written in Flan (`src/flan-system/core/tty.flan`),
which `@this/cli-common` calls for `fvi`'s and `flan`'s own palettes.

## References

* The manual's `docs/manual/formats/styled-output.md`: the span kinds, the SGR
  byte rules, the palette record form, and the layout rules this package
  implements; and `docs/manual/runtime/tty.md`: the default palettes, and colors
  per depth.
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991; ISO/IEC 6429), section 8.3.117: the SGR control sequence,
  its attribute and reset codes, and the codes of the eight normal colors
  (`30` through `37`, and `40` through `47` for a background).
* ISO/IEC 8613-6 ([ITU-T T.416](https://www.itu.int/rec/T-REC-T.416)), section
  13.1.8: the SGR parameters `38` and `48` with a direct color (`2`) or an
  indexed one (`5`).
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  the codes of the eight bright colors (`90` through `97` and `100` through
  `107`, aixterm's), the 256 indexed colors, and the <code>38;5;<i>N</i></code>
  and <code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code> forms `Color.sgrParams()`
  gives, with `;` separators and no color space identifier.
* [CSS Color Module Level 4](https://www.w3.org/TR/css-color-4/#hex-notation),
  section 5.2 (`#rgb` and `#rrggbb`): the RGB forms palettes accept.
* xterm's 256-color extension (`256colres.pl`): the indexed color table
  `DepthColor` derives by, for indices 16 through 255. Indices 0 through 15
  are xterm's default `color0` through `color15` resources (`XTerm-col.ad`,
  in the xterm distribution), X11 color names whose values are those of
  X11's `rgb.txt`.
* substack's `node-x256` (James Halliday; the `x256` package on `npm`, MIT)
  and Martin Garcia's
  [`python-x256`](https://github.com/magarcia/python-x256) (MIT):
  representative implementations of the nearest-indexed-color search by
  Euclidean distance over the xterm table, the approach `DepthColor` takes
  (they let a later equal match win; the manual's rule here is the lowest
  index).
* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7, 03/2011):
  the luma coefficients `ColorLuma` judges by.
