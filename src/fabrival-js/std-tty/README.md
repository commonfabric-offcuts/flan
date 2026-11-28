@this/std-tty
=============

Tty rendering: the layout of `@this/output`'s spans to a width and their
styling with ANSI SGR color, as the manual's `fvi/fvi-tty.md` specifies,
whether or not the text goes to a terminal. `AnsiRenderer` renders a value's
spans whole, and `AnsiPassSink` is an output sink that renders a line at a
time as a writer makes the text and passes the result on, by the same
rendering. Spans are styled through a `Palette` of `Style`s (bold, dim, a
`Color`, and a background `Color`). A `Color` is exactly one color, in one of
three forms (a standard color's name, a 256-color index, an RGB value), and
is written in that form: nothing here has a color depth or derives one color
from another. There is no built-in palette either. `fvi` supplies its
defaults (`@this/cli-common`'s `DefaultPalette`) and any override, and resolves
their colors, which may be given per depth, to the one color each is at the
depth it colors at (`@this/cli-common`'s `DepthColor`).

## References

* The manual's `docs/manual/fvi/fvi-tty.md`: the span kinds, the SGR byte rules,
  the palette record form, and the layout rules this package implements.
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991; ISO/IEC 6429), section 8.3.117: the SGR control sequence,
  its attribute and reset codes, and the codes of the eight normal colors
  (`30` through `37`, and `40` through `47` for a background).
* ISO/IEC 8613-6 ([ITU-T T.416](https://www.itu.int/rec/T-REC-T.416)), section
  13.1.8: the SGR parameters `38` and `48` with a direct color (`2`) or an
  indexed one (`5`).
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  the codes of the eight bright colors (`90` through `97` and `100` through
  `107`, aixterm's), the 256 indexed colors, and the `38;5;<N>` and
  `38;2;<R>;<G>;<B>` forms `Color.sgrParams()` gives, with `;` separators and
  no color space identifier.
* [CSS Color Module Level 4](https://www.w3.org/TR/css-color-4/#hex-notation),
  section 5.2 (`#rgb` and `#rrggbb`): the RGB forms palettes accept.
