@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi.md`. The one place in the
JS implementation that touches Node-specific things. `bin/fvi.js` is the
tool. The package exports `DefaultPalette`, the color palettes it uses, and
`PaletteOverride`, what a `--tty-color-palette` option gives (one palette, or
one per color mode), so that the conformance tests can apply them as the
CLI does.

The manual's `docs/manual/style-demo.txt` is a value that exercises every
span kind the stringifiers emit, for seeing a palette in situ:
`fvi --read-from=docs/manual/style-demo.txt`, and with
`--tty-color-palette='{ border: { background: "#eee" }, rightMargin:
{ background: "#ddd" } }'` for the two kinds only the renderer adds.
