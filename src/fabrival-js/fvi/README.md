@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi/README.md`. The one place in the
JS implementation that touches Node-specific things. `bin/fvi.js` is the
tool. The package exports `DefaultPalette`, the color palettes it uses, and
`PaletteOverride`, what the `paletteOverrides` of a `--tty` option give (one
palette, or one per color mode), so that the conformance tests can apply them
as the CLI does.

The manual's `docs/manual/fvi/style-demo.fval` is a value that exercises every
span kind the stringifiers emit, for seeing a palette in situ:
`fvi --read-from=docs/manual/fvi/style-demo.fval`, and with
`--tty='{ paletteOverrides: { border: { background: "#eee" }, rightMargin:
{ background: "#ddd" } } }'` for the two kinds only the renderer adds.

## References

* The manual's `docs/manual/fvi/README.md` and `fvi/fvi-tty.md`: the CLI's specification,
  and its terminal output.
* [no-color.org](https://no-color.org/): the `NO_COLOR` convention `auto`
  honors.
* xterm's `ctlseqs` document: OSC 11, the background-color query that color mode
  detection sends.
* ITU-R BT.601: the luma coefficients that judge a background light or dark.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary build.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: see `@this/sha256`.
