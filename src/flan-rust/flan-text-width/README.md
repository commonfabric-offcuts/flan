flan-text-width
===============

Pure-Rust monospace display-width measurement for Flan strings and terminal
output, with no OS I/O (builds cleanly for `wasm32-wasip2`).

Measures UAX #29 extended grapheme clusters (but for a skin tone modifier with
nothing to modify, which is a cluster of its own) against maintained Unicode
property crates (`Default_Ignorable_Code_Point`, general categories
`Cc`/`Cf`/`Mn`/`Me`, `Prepended_Concatenation_Mark`, East Asian Width,
`Grapheme_Cluster_Break`, `Extended_Pictographic`, Hangul syllable type, RGI
emoji sequences, and `SUB`), skipping standard terminal escape sequences and
control strings (CSI, OSC, DCS, SOS, PM, APC, and short `ESC` forms). Exposes
`display_width`, `display_width_of_string` (segmenting lone surrogates as break
class `Other` via `U+FFFD` stand-ins while counting them as invisible), `cells`,
and `is_printable_ascii`.

## Dependencies

* `unicode-segmentation` (1.14.0, `MIT OR Apache-2.0`, Unicode 18.0.0): UAX #29
  extended grapheme cluster segmentation.
* `icu_properties` (2.4.0, `Unicode-3.0`, Unicode 18.0.0):
  `General_Category`, `Default_Ignorable_Code_Point`,
  `Prepended_Concatenation_Mark`, `East_Asian_Width`, `Grapheme_Cluster_Break`,
  `Emoji_Modifier`, `Emoji_Modifier_Base`, `Extended_Pictographic`, and
  `Hangul_Syllable_Type`.
* `emojis` (0.9.1, `(MIT OR Apache-2.0) AND Unicode-3.0`, Unicode 18.0.0):
  fully qualified `RGI_Emoji` sequences.

`tests/unicode_data.rs` checks what these crates give against Unicode's own
files, in [`src/vendor/unicode/`](../../vendor/unicode/README.md), which are of
the release's version of Unicode and which the JS is built from: each property
which the workspace uses, on every code point, the emoji, and Unicode's test of
grapheme clusters. So if the version of only one side changes, that test fails.

## References

* `src/flan-system/skeletons/core/base/String.flan`: specification of
  `String.displayWidth` ("The width of a grapheme cluster").
* `src/flan-js/text-width/`: JavaScript implementation (`TextWidth.js`,
  `TextCell.js`).
* [`string-width`](https://github.com/sindresorhus/string-width) (Sindre
  Sorhus, MIT), version 8.3.0: what the rules for a cluster's width are based
  on.
* Unicode [UAX #29](https://www.unicode.org/reports/tr29/) (Text Segmentation),
  [UAX #11](https://www.unicode.org/reports/tr11/) (East Asian Width), and
  [UTS #51](https://www.unicode.org/reports/tr51/) (Unicode Emoji).
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, June 1991; ISO/IEC 6429): general forms of control sequences,
  control strings, and string terminators.
* Paul Flo Williams, [A parser for DEC's ANSI-compatible video
  terminals](https://vt100.net/emu/dec_ansi_parser) (vt100.net, CC BY 4.0,
  modified 2017-08-25): DEC parser state machine behavior for control strings
  (`CAN`/`SUB`/`ESC` abort) and intermediate escape sequences.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  and source (`charproc.c`, `VTPrsTbl.c`, `ptydata.c`, `ptyx.h`, `xterm.man`),
  and cross-checked terminal parsers: Alacritty (`vte`), WezTerm (`vtparse`),
  and GNOME VTE (`parser.hh`, `vteseq.cc`), for `BEL`-terminated OSC, `SUB`
  display width, and control-character handling inside escape sequences. The
  `README.md` of `src/flan-js/text-width/` links each of those files.
