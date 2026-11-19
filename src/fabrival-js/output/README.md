@this/output
============

The format-neutral machinery for writing values as text, styled or not. A
writer (`@this/codec-fval1`, `@this/codec-fvj1`, `@this/codec-json`) lays a
value out once, writing each piece of text with its kind to an
`IntfOutputSink`, and the sink decides what that makes: `TextSink` appends the
text to one string and ignores the kinds, so plain output builds no spans,
and `SpanSink` makes each piece a `Span` (a `SpanKind` plus text), which is
what a renderer styles by. Two sinks pass the text on to a function, in
batches, as it is made, rather than collect it: `TextPassSink`, plain, and
`AnsiPassSink`, rendered a line at a time by the same rendering
`AnsiRenderer.render()` makes whole.
`AnsiRenderer` renders spans with ANSI SGR color through a `Palette` of
`Style`s (bold, dim, a `Color`, and a background `Color`), as the manual's
`fvi/fvi-tty.md` specifies. A `Color` is exactly one color, in one of three
forms (a standard color's name, a 256-color index, an RGB value), and is
written in that form: nothing here has a color depth or derives one color
from another. There is no built-in palette either. `fvi` supplies its
defaults (`@this/fvi`'s `DefaultPalette`) and any override, and resolves
their colors, which may be given per depth, to the one color each is at the
depth it colors at (`@this/fvi`'s `DepthColor`).

## References

* The manual's `docs/manual/fvi/fvi-tty.md`: the span kinds, the SGR byte rules,
  the palette record form, and the layout rules this package implements.
* ECMA-48 (ISO/IEC 6429): the SGR control sequences, including the sixteen basic
  color codes.
* ISO/IEC 8613-6 (ITU-T T.416): the `38;2` and `48;2` direct-color and the
  `38;5` and `48;5` indexed-color parameter forms.
* xterm's `ctlseqs` document: the indexed colors.
* CSS Color (`#rgb` and `#rrggbb`): the RGB forms palettes accept.
