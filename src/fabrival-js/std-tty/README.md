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
* ECMA-48 (ISO/IEC 6429): the SGR control sequences, including the sixteen basic
  color codes.
* ISO/IEC 8613-6 (ITU-T T.416): the `38;2` and `48;2` direct-color and the
  `38;5` and `48;5` indexed-color parameter forms.
* xterm's `ctlseqs` document: the indexed colors.
* CSS Color (`#rgb` and `#rrggbb`): the RGB forms palettes accept.
