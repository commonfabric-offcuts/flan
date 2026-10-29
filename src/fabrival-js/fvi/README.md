@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi.md`. The one place in the
JS implementation that touches Node-specific things. `bin/fvi.js` is the
tool; `DefaultPalette`, the package's one export, is the color palette it
uses unless `--tty-color-palette` overrides it.

The manual's `docs/manual/style-demo.txt` is a value that exercises every
span kind the stringifiers emit, for seeing a palette in situ:
`fvi --read-from=docs/manual/style-demo.txt`, and with
`--tty-color-palette='{ border: { background: "#eee" }, rightMargin:
{ background: "#ddd" } }'` for the two kinds only the renderer adds.
