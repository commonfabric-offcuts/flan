@this/flan-cmd
==============

The `flan` command-line tool, per `docs/manual/flan-cmd/README.md`: runs a
Flan program once, with its arguments as `args` (in `cap:`), or with
`--debug-ast` writes its AST. `bin/flan.js` is the tool's Node-facing layer,
and the package exports `FlanCmd`, the tool itself, which runs against an I/O
environment it is given, as the conformance tests run it. What it shares with
`fvi` (the `--tty` option, usage errors, reading text, span locations, output
batching, the terminal background query) is in `@this/cli-common`.

## References

* The manual's `docs/manual/flan-cmd/README.md`: the command's
  specification.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary build.
