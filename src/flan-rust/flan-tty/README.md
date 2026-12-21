flan-tty
========

Pure-Rust terminal styling, palette resolution, ANSI SGR rendering, OSC 11 /
DA1 terminal reply scanning, and `--tty` policy, with no OS I/O (builds cleanly
for `wasm32-wasip2`).

Provides:

* `Color`, `ColorDepth`, `ColorMode`, `Rgb`, and `DepthColor`: named ANSI-16,
  `xterm0`..`xterm255`, and CSS `#rgb`/`#rrggbb` colors; nearest-color
  derivation across depths; SGR parameter encoding; and BT.601 luma light/dark
  classification.
* `Style`, `Palette`, `PaletteKey`, `PaletteOverride`, and default light/dark
  palettes with flat and per-mode (`light`/`dark`) override layering.
* `AnsiRenderer` and `AnsiRendering`: `flan_fval1::OutputSink` implementation
  with line wrapping, hanging indents, continuation markers (`\`), right-edge
  padding, and `border` fills.
* `scan_terminal_reply` and `parse_osc_reply`: OSC 11 background-color and DA1
  sentinel parsing while preserving interleaved user input bytes.
* `TtyOptions` and `StreamStyles`: `--tty` record validation, environment-based
  color depth detection (`NO_COLOR`, `COLORTERM`, `TERM`), and per-stream style
  resolution.

## References

* `docs/manual/formats/styled-output.md`: styled output, palettes, and layout
  rules.
* `src/flan-js/std-tty/`: JavaScript color, palette, and ANSI renderer
  reference implementation.
* `src/flan-js/cli-common/`: JavaScript `--tty` option, palette override,
  stream style, and terminal reply reference implementation.
