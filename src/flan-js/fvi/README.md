@this/fvi
=========

The `fvi` command-line tool, per `docs/manual/fvi/README.md`. `bin/fvi.js`
is the tool's Node-facing layer, and the package exports `Fvi`, the tool
itself, which runs against an I/O environment it is given, as the
conformance tests run it. What it shares with the other command-line tools
(the `--tty` option, the default palettes, the write formats, the terminal
background query, and so on) is in `@this/cli-common`.

The manual's `docs/manual/runtime/style-demo.fval` is a value that exercises
every span kind the stringifiers emit, for seeing a palette in situ:
`fvi --read-from=docs/manual/runtime/style-demo.fval`, and with `--tty='{
paletteOverrides: { border: { background: "#eee" }, rightMargin: { background:
"#ddd" } } }'` for the two kinds only the renderer adds.

## References

* The manual's `docs/manual/fvi/README.md` and `terminal-output.md`: the CLI's
  specification, and its terminal output.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary build.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: see `@this/sha256`.
