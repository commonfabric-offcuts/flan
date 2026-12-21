flan-text-width
===============

Pure-Rust monospace display-width measurement for Flan strings and terminal
output, with no OS I/O (builds cleanly for `wasm32-wasip2`).

Measures extended grapheme clusters (UAX #29 via `unicode-segmentation`)
against Unicode 18.0.0 character property tables (`Default_Ignorable_Code_Point`,
general categories `Cc`/`Cf`/`Mn`/`Me`/`Mc`/`Cs`, East Asian Width, RGI emoji
sequences, and `SUB`), skipping ECMA-48 escape sequences and control strings
(CSI, OSC, DCS, SOS, PM, APC, and short `ESC` forms). Exposes `display_width`,
`display_width_wtf8` (handling unpaired surrogates as invisible), `cells`, and
`is_printable_ascii`.

## References

* `src/flan-system/skeletons/core/base/String.flan`: specification of
  `String.displayWidth` ("The width of a grapheme cluster").
* `src/flan-js/text-width/`: JavaScript reference implementation
  (`TextWidth.js`, `TextCell.js`).
