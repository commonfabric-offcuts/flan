@this/cli-common
================

What the command-line tools, `@this/fvi` and `@this/flan-cmd`, share, apart from
their Node side, which is `@this/cli-node`. Runtime-neutral, like the rest of
the library (see "Runtime neutrality" in
`docs/development/coding-guidelines/javascript.md`): a tool's `run()` takes
its I/O as arguments, so the tools run in the browser tests too.


* The `--tty` option (`TtyOptions`): its parsing, and its resolution, with
  what the tool finds out about its output, into a format and the options
  its data format's `write()` takes.
* The settings a program's `stdout` and `stderr` are printed with where it
  gives none itself (`StreamStyles`): the same resolution, for each stream
  by its own facts, filled in to what the program prints.
* What the `paletteOverrides` of a `--tty` option give (`PaletteOverride`,
  one palette or one per color mode). The default palettes and the colors
  they give, possibly per depth (`DefaultPalette`, `DepthColor`), are
  `@this/std-tty`'s, where `core:tty` offers them to programs too.
* The write formats (`WriteFormat`, over `FormatSpec`).
* Usage errors, located errors, and the files options name (`CliTool`, one
  per tool, by its name); reading text from an input (`TextInput`); the
  locations of a program's spans and a runtime error's located message
  (`SpanLocations`); the check that every variable a program mentions is
  bound (`ProgramChecks`); and an exit with a status (`Exit`).
* Output batching (`OutputBuffer`), and what a tool grants a program beyond
  its streams (`HostGrants`): its `stdin`, and the file opener of its
  `fileSystem`, each writing out the output the tool holds before each read.
* The writes to stdout and stderr, each after the output the tool holds, and
  what a write which fails means (`StandardStreams`): the end of the run, for
  a reader gone, or else a runtime error.
* Whether what was written to a terminal leaves off partway through a line,
  which is ended before an error message (`PartialLine`).
* The terminal background query's replies (`TerminalReply`, which says what
  to send and parses what comes back) and `ColorMode`, which parses the
  reply and judges a background light or dark (by `@this/std-tty`'s
  `ColorLuma`). The query itself, which needs Node, is `@this/cli-node`'s
  `TerminalQuery`.

## References

* The manual's `docs/tools/terminal-output.md`: the terminal output this
  implements.
* [no-color.org](https://no-color.org/): the `NO_COLOR` convention `auto`
  honors.
* The [`termstandard/colors`](https://github.com/termstandard/colors) notes
  (Unlicense), "Checking for COLORTERM": the `COLORTERM` values `truecolor`
  and `24bit` that `auto` takes for direct color.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  document: OSC 11, the background-color query that color mode detection
  sends, with its `rgb:` reply; and the Primary Device Attributes query
  (DA1) that `TerminalReply` sends after it.
* terminal-colorsaurus's
  [feature detection](https://github.com/tautropfli/terminal-colorsaurus/blob/main/doc/feature-detection.md)
  (Apache-2.0 or MIT), "How does colorsaurus detect if a terminal supports
  querying its colors?": the inspiration for `TerminalReply`'s design, the
  OSC 11 query followed by DA1 as a sentinel, so that no timeout is needed to
  tell a terminal that does not answer OSC 11.
