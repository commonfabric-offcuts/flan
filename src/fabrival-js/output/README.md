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
`AnsiRenderer` renders spans with ANSI SGR color at a depth of `ansi16`,
`xterm256`, or `rgb`, through a `Palette` of `Style`s (bold, dim, a `Color`,
and a background `Color`), as the manual's `fvi/fvi-tty.md` specifies. There is no
built-in palette here: the defaults are `@this/fabrival`'s `DefaultPalette`,
which `fvi` and a stream's `printValue()` start from, with any override.

## References

* The manual's `docs/manual/fvi/fvi-tty.md`: the span kinds, the SGR byte rules,
  the palette record form, and the layout rules this package implements.
* ECMA-48 (ISO/IEC 6429): the SGR control sequences, including the sixteen basic
  color codes.
* ISO/IEC 8613-6 (ITU-T T.416): the `38;2` and `48;2` direct-color and the
  `38;5` and `48;5` indexed-color parameter forms.
* xterm's 256-color extension (`256colres.pl`) and its `ctlseqs` document: the
  indexed color table.
* CSS Color (`#rgb` and `#rrggbb`): the RGB forms palettes accept.
* substack's [`node-x256`](https://github.com/substack/node-x256) (MIT) and
  Martin Garcia's [`python-x256`](https://github.com/magarcia/python-x256)
  (MIT): representative implementations of the nearest-indexed-color search
  by Euclidean distance over the xterm table, the approach `Color` takes (they
  let a later equal match win; the manual's rule here is the lowest index).
