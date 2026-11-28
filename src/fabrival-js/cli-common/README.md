@this/cli-common
================

What the command-line tools, `@this/fvi` and `@this/flan`, share. This
package is for the tools under Node and is not intended for browser-based
use, though it loads anywhere (see "Runtime neutrality" in
`docs/development/coding-guidelines/javascript.md`).


* The `--tty` option (`TtyOptions`): its parsing, and its resolution, with
  what the tool finds out about its output, into the options a stream's
  `printValue()` takes.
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
  locations of a program's spans (`SpanLocations`); and an exit with a status
  (`Exit`).
* Output batching (`OutputBuffer`) and synchronous I/O with pauses
  (`SyncIoUtil`).
* The Node side of a tool (`NodeIo`), which a tool's `bin/` entry makes and
  hands its `run()`: the real stdout and stderr written and read
  synchronously, files opened, the terminal facts of both outputs, the
  background query with stdin's share of the typing kept, and the version.
* The terminal background query (`TerminalQuery`, which works only under
  Node, getting its modules from the host; `TerminalReply`, which parses the
  replies; and `ColorMode`, which judges a background light or dark).

## References

* The manual's `docs/manual/fvi/fvi-tty.md`: the terminal output this
  implements.
* [no-color.org](https://no-color.org/): the `NO_COLOR` convention `auto`
  honors.
* xterm's `ctlseqs` document: OSC 11, the background-color query that color
  mode detection sends.
* xterm's 256-color extension (`256colres.pl`): the indexed color table
  `DepthColor` derives by.
* substack's [`node-x256`](https://github.com/substack/node-x256) (MIT) and
  Martin Garcia's [`python-x256`](https://github.com/magarcia/python-x256)
  (MIT): representative implementations of the nearest-indexed-color search
  by Euclidean distance over the xterm table, the approach `DepthColor` takes
  (they let a later equal match win; the manual's rule here is the lowest
  index).
* ITU-R BT.601: the luma coefficients that judge a background light or dark.
