@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi.md`. The one place in the
JS implementation that touches Node-specific things. `bin/fvi.js` is the
tool; `DefaultPalette`, the package's one export, is the color palette it
uses unless `--tty-color-palette` overrides it.
