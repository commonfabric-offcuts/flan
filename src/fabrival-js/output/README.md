@this/output
============

Writing values as text. `Stringifier` writes a `FabricValue` in the compact or
simple indented output form, either as plain text or as a sequence of `Span`s
(each a `SpanKind` plus text), which is what a renderer styles by.
`AnsiRenderer` renders spans with ANSI SGR color at a depth of `ansi16`,
`xterm256`, or `rgb`, through a `Palette` of `Style`s (bold, dim, a `Color`,
and a background `Color`), as the manual's `fvi.md` specifies. There is no
built-in palette here: `fvi` supplies its defaults (`@this/fvi`'s
`DefaultPalette`) and any override.

## References

* The manual's `docs/manual/fvi.md`, Color section: the span kinds, the SGR byte
  rules, the palette record form, and the layout rules this package implements.
* ECMA-48 (ISO/IEC 6429): the SGR control sequences, including the sixteen basic
  color codes.
* ISO/IEC 8613-6 (ITU-T T.416): the `38;2` and `48;2` direct-color and the
  `38;5` and `48;5` indexed-color parameter forms.
* xterm's 256-color extension (`256colres.pl`) and its `ctlseqs` document: the
  indexed color table.
* CSS Color (`#rgb` and `#rrggbb`): the RGB spelling palettes accept.

### Possibly recalled

* POSSIBLY-RECALLED: `export/Color.js`, `#nearest()`. A brute-force
  nearest-color search by squared Euclidean distance over the indexed table,
  lowest index winning ties, as many "closest xterm color" snippets do. It is
  not tmux's `colour_find_rgb()` (which uses a closed-form cube lookup) nor any
  specific published search; the manual's derivation rule is what it implements.
