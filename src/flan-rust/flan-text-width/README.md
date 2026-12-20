flan-text-width
===============

Display width of text as a terminal lays it out, measured by grapheme cluster
(UAX #29) and East Asian / emoji width (UAX #11, UTS #51), skipping standard
terminal escape sequences (CSI, OSC, DCS, SOS, PM, APC, intermediate escapes,
and two-character escapes).

* `display_width(text)`: returns the display width in terminal columns.
* `cells(text)`: returns `Vec<TextCell>` (one per grapheme cluster with width
  `0`, `1`, or `2`, and one zero-width cell per recognized escape sequence).
* `is_printable_ascii(text)`: fast check for printable ASCII (`0x20..=0x7e`).

## References

* [`unicode-segmentation`](https://crates.io/crates/unicode-segmentation)
  (MIT OR Apache-2.0): UAX #29 extended grapheme cluster boundaries.
* [`unicode-width`](https://crates.io/crates/unicode-width)
  (MIT OR Apache-2.0): UAX #11 East Asian and emoji display widths.
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition) and Paul Williams, [A parser for DEC's ANSI-compatible video
  terminals](https://vt100.net/emu/dec_ansi_parser): the escape sequence and
  control string grammar.
* `src/flan-js/text-width/README.md`: the project's width and escape rules
  (`SUB` width 1, control characters width 0, East Asian ambiguous narrow).
