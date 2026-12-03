@this/cli-common
================

What the command-line tools, `@this/fvi` and `@this/flan`, share, apart from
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
* The default palettes (`DefaultPalette`); what the `paletteOverrides` of a
  `--tty` option give (`PaletteOverride`, one palette or one per color mode);
  and `DepthColor`, a color as those palettes give one (possibly per depth),
  with the derivation of one depth's color from another's and the resolving
  of a palette record's colors for a depth. Depths and derivation are the
  tools' alone: what prints takes each color as exactly one.
* The write formats (`WriteFormat`, over `FormatSpec`).
* Usage errors, located errors, and the files options name (`CliTool`, one
  per tool, by its name); reading text from an input (`TextInput`); the
  locations of a program's spans and a runtime error's located message
  (`SpanLocations`); the check that every variable a program mentions is
  bound (`ProgramChecks`); and an exit with a status (`Exit`).
* Output batching (`OutputBuffer`).
* The terminal background query's replies (`TerminalReply`, which says what
  to send and parses what comes back) and `ColorMode`, which judges a
  background light or dark. The query itself, which needs Node, is
  `@this/cli-node`'s `TerminalQuery`.

## References

* The manual's `docs/manual/fvi/fvi-tty.md`: the terminal output this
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
* xterm's 256-color extension (`256colres.pl`): the indexed color table
  `DepthColor` derives by, for indices 16 through 255. Indices 0 through 15
  are xterm's default `color0` through `color15` resources (`XTerm-col.ad`,
  in the xterm distribution), X11 color names whose values are those of
  X11's `rgb.txt`.
* substack's `node-x256` (James Halliday; the `x256` package on `npm`, MIT)
  and Martin Garcia's
  [`python-x256`](https://github.com/magarcia/python-x256) (MIT):
  representative implementations of the nearest-indexed-color search by
  Euclidean distance over the xterm table, the approach `DepthColor` takes
  (they let a later equal match win; the manual's rule here is the lowest
  index).
* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7, 03/2011):
  the luma coefficients that judge a background light or dark.
