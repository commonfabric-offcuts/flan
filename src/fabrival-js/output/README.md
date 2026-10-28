@this/output
============

Writing values as text. `Stringifier` writes a `FabricValue` in the compact or
simple indented output form, either as plain text or as a sequence of `Span`s
(each a `SpanKind` plus text), which is what a renderer styles by.
`AnsiRenderer` renders spans with ANSI SGR color at a depth of `16`, `256`, or
`rgb`, through a `Palette` of `Style`s (`Color` plus bold or dim), as the
manual's `fvi.md` specifies; `Palette.DEFAULT` is the scheme stated there.
