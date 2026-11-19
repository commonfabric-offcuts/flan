@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi/README.md`. The one place in the
JS implementation that touches Node-specific things. `bin/fvi.js` is the
tool. The package exports `DefaultPalette`, the color palettes it uses;
`PaletteOverride`, what the `paletteOverrides` of a `--tty` option give (one
palette, or one per color mode); and `DepthColor`, a color as those palettes
give one (possibly per depth), with the derivation of one depth's color from
another's and the resolving of a palette record's colors for a depth, so that
the conformance tests can apply them as the CLI does. Depths and derivation
are this package's alone: what prints takes each color as exactly one.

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
* xterm's 256-color extension (`256colres.pl`): the indexed color table
  `DepthColor` derives by.
* substack's [`node-x256`](https://github.com/substack/node-x256) (MIT) and
  Martin Garcia's [`python-x256`](https://github.com/magarcia/python-x256)
  (MIT): representative implementations of the nearest-indexed-color search
  by Euclidean distance over the xterm table, the approach `DepthColor` takes
  (they let a later equal match win; the manual's rule here is the lowest
  index).
* ITU-R BT.601: the luma coefficients that judge a background light or dark.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary build.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: see `@this/sha256`.
