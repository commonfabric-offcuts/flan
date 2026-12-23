@this/fvi
=========

The `fvi` command-line tool, per `docs/tools/fvi.md`. The tool itself is written
in Flan, as the system program `src/flan-system/programs/fviMain.flan`. This
package is its host: what that program needs of an implementation, which system
Flan's `README.md` specifies ("What a host does for `fviMain`"). `bin/fvi.js` is
the Node-facing layer, and the package exports `Fvi`, which runs the tool
against an I/O environment it is given, as the conformance tests run it. What it
shares with `flan` (the writes to stdout and stderr, the grants of a program,
and so on) is in `@this/cli-common`.

The manual's `docs/formats/style-demo.fval` is a value that exercises
every span kind the stringifiers emit, for seeing a palette in situ:
`fvi --read-from=docs/formats/style-demo.fval`, and with `--tty='{
paletteOverrides: { border: { background: "#eee" }, rightMargin: { background:
"#ddd" } } }'` for the two kinds only the renderer adds.

## References

* The manual's `docs/tools/fvi.md` and `terminal-output.md`: the CLI's
  specification, and its terminal output.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary build.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `base/content-hash`: see `@this/sha256`.
