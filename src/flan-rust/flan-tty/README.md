flan-tty
========

Pure-Rust terminal styling, palette resolution, ANSI SGR rendering, OSC 11 /
DA1 terminal reply scanning, and `--tty` policy, with no OS I/O (builds cleanly
for `wasm32-wasip2`).

The shared Flan policy (`src/flan-system/ttyPolicy.flan`) and `core:tty`'s
palette validation and resolution (`src/flan-system/core/tty.flan`) are
transcribed into Rust here, for the `--tty` option of `flan`. The program of
`fvi`, and any program which imports `core:tty`, use the modules themselves,
which `flan-exec` loads.

Provides:

* `Color`, `Ansi16Index`, `ColorDepth`, `ColorMode`, `Rgb`, and `DepthColor`:
  named ANSI-16, `xterm0`..`xterm255`, and CSS `#rgb`/`#rrggbb` colors;
  nearest-color derivation across depths; SGR parameter encoding; and BT.601
  luma light/dark classification.
* `Style`, `Palette`, `PaletteKey`, `PaletteOverride`, and default light/dark
  palettes with flat and per-mode (`light`/`dark`) override layering.
* `AnsiRenderer` and `AnsiRendering`: `flan_fval1::OutputSink` implementation
  with line wrapping, hanging indents, continuation markers (`\`), right-edge
  padding, and `border` fills.
* `TERMINAL_QUERY` and `scan_terminal_reply`: OSC 11 background-color and DA1
  sentinel parsing while preserving interleaved user input bytes.
* `TtyOptions` and `StreamStyles`: `--tty` record validation, environment-based
  color depth detection (`NO_COLOR`, `COLORTERM`, `TERM`), and per-stream style
  resolution (including `StreamStyles::warm` to resolve both streams up front).

## References

This crate was implemented directly from the Flan manual specifications, the
JavaScript implementation, and the system Flan below; the external standards and
projects listed after them are the upstream specifications and prior art cited
by those implementations.

* `docs/formats/styled-output.md`, `src/flan-system/core/tty.flan`, and
  `docs/tools/terminal-output.md`: styled output, palettes, layout, and `--tty`
  policy specifications.
* `src/flan-js/std-tty/`, `src/flan-js/cli-common/`,
  `src/flan-system/ttyPolicy.flan`, and `src/flan-system/core/tty.flan`: the
  JavaScript implementation, and the system Flan which both use.
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991; ISO/IEC 6429), section 8.3.117, and ISO/IEC 8613-6
  ([ITU-T T.416](https://www.itu.int/rec/T-REC-T.416)), section 13.1.8: SGR
  control sequences and indexed/direct color parameters.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html),
  `XTerm-col.ad` (default ANSI-16 RGB table, indices 0 through 15), and
  `256colres.pl` (256-color cube and grayscale table, indices 16 through 255),
  plus OSC 11 and DA1 queries.
* [CSS Color Module Level 4](https://www.w3.org/TR/css-color-4/#hex-notation),
  section 5.2 (`#rgb` and `#rrggbb`).
* substack's `node-x256` (James Halliday; the `x256` package on `npm`, MIT) and
  Martin Garcia's [`python-x256`](https://github.com/magarcia/python-x256)
  (MIT): upstream prior art cited by `DepthColor.js` for Euclidean RGB
  nearest-color search over the xterm table (with ties broken to the lowest
  index per the manual).
* [ITU-R BT.601](https://www.itu.int/rec/R-REC-BT.601) (BT.601-7, 03/2011):
  luma coefficients for light/dark classification.
* [no-color.org](https://no-color.org/) (`NO_COLOR`) and
  [`termstandard/colors`](https://github.com/termstandard/colors) (Unlicense,
  `COLORTERM`).
* terminal-colorsaurus's
  [feature detection](https://github.com/tautropfli/terminal-colorsaurus/blob/main/doc/feature-detection.md)
  (Apache-2.0 or MIT): upstream design reference cited by `TerminalReply.js` for
  pairing OSC 11 with a DA1 sentinel.
