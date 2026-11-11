@this/text-width
================

Display width of text, as a terminal lays it out, for the ANSI renderer's
padding, border, and wrapping. `TextWidth.of(text)` is the width in columns;
`TextWidth.cells(text)` is the text as `TextCell`s, one per grapheme cluster
with its width (`0`, `1`, or `2`), the unit a renderer cuts and pads by so
that no cluster is ever split.

The clusters come from `Intl.Segmenter`, and each cluster's width from
[`string-width`](https://github.com/sindresorhus/string-width) (Sindre
Sorhus, MIT, version 8), applied to one cluster at a time. That module was
chosen over assembling the rules from `get-east-asian-width` and the emoji
data by hand because it already makes the judgment calls a terminal does, per
cluster: RGI emoji sequences and keycaps are double width, Hangul jamo
sequences collapse to one syllable block, spacing marks and halfwidth
dakuten add width, non-printing clusters take none. Tabs and other control
characters count as zero columns; rendered output holds none. East Asian
ambiguous characters count as narrow, which is what most terminals do.
This package is the project's API over that module: nothing else imports
it, so a change of module changes one file.

Standard terminal escape sequences count as zero width, recognized by their
general form rather than parsed: control sequences (CSI), control strings
(OSC, DCS, SOS, PM, and APC), and any other two-character `ESC` sequence. A
terminal never displays a control string's payload, terminated or not, so a
control string is zero width through its end as a terminal finds it: its
string terminator `ESC \` (or, for an OSC, `BEL`); otherwise just before the
next `ESC`, or before a `CAN` or `SUB`, which aborts it; otherwise the end of
the text. `cells()` reports each sequence as a zero-width cell holding its
text. An `ESC` that fits no form is an ordinary control character, width zero.

## References

* [`string-width`](https://github.com/sindresorhus/string-width) (Sindre
  Sorhus, MIT): the width of a cluster.
* Unicode [UAX #29](https://www.unicode.org/reports/tr29/), Unicode Text
  Segmentation: grapheme clusters, through `Intl.Segmenter`.
* Unicode [UAX #11](https://www.unicode.org/reports/tr11/), East Asian Width:
  the wide and fullwidth characters.
* Unicode [UTS #51](https://www.unicode.org/reports/tr51/), Unicode Emoji:
  emoji presentation and sequences.
* ECMA-48 (ISO/IEC 6429): the general forms of control sequences and control
  strings, and the string terminator, that the escape recognizer follows.
* Paul Williams, [A parser for DEC's ANSI-compatible video
  terminals](https://vt100.net/emu/dec_ansi_parser): where a control string
  ends (the string terminator, the next `ESC`, `CAN`, or `SUB`), and that its
  payload is never displayed.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  document (as updated for XTerm Patch #411): `BEL` ending an OSC.
* xterm's source, `charproc.c` (revision 1.2134) and `VTPrsTbl.c` (revision
  1.131), from the `ThomasDickey/xterm-snapshots` repository: that `BEL`
  ends only an OSC (in the other control strings the string goes on), that
  `ESC`, `CAN`, and `SUB` each end a string, that the other C0 controls are
  payload, and that in UTF-8 mode the C1 controls `U+0080` through `U+009F`
  are ignored, so that none of them introduces or terminates a string.
* Three more terminals' parsers, read for where they agree and differ:
  Alacritty's [`vte`](https://raw.githubusercontent.com/alacritty/vte/master/src/lib.rs)
  (`src/lib.rs`), WezTerm's `vtparse`
  ([`lib.rs`](https://raw.githubusercontent.com/wezterm/wezterm/main/vtparse/src/lib.rs),
  [`transitions.rs`](https://raw.githubusercontent.com/wezterm/wezterm/main/vtparse/src/transitions.rs)),
  and GNOME VTE's
  [`parser.hh`](https://gitlab.gnome.org/GNOME/vte/-/raw/master/src/parser.hh).
  All agree with the rule above on what ends a control string and that its
  payload is not displayed. They differ from xterm, and from each other, on
  the C1 controls (GNOME VTE and, in places, WezTerm recognize them as
  introducers and as the string terminator; Alacritty does not), and on
  whether `SUB` displays a substitute character (xterm and GNOME VTE show
  one; Alacritty and WezTerm do not); this package follows xterm on the
  first and counts `SUB` as an ordinary control character.
