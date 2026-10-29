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
