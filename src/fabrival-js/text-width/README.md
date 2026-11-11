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
characters count as zero columns; rendered output holds none. The exception is
`SUB`, which counts one column, because xterm displays it as an error
character (as does GNOME VTE, though Alacritty and WezTerm display nothing).
East Asian ambiguous characters count as narrow, which is what most terminals
do.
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
  terminals](https://vt100.net/emu/dec_ansi_parser) (vt100.net, modified
  2017-08-25): the DEC parser state machine, whose control string states end
  a string at the string terminator, at any other `ESC`, and at `CAN` or
  `SUB`, take the other C0 controls as payload, and never display the payload.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  document (updated for xterm patch #411): `BEL` ending an OSC.
* xterm's source (Thomas Dickey, `ThomasDickey/xterm-snapshots`, `master` as
  fetched 2026-11-10), for what xterm does in a control string:
  * <https://raw.githubusercontent.com/ThomasDickey/xterm-snapshots/master/charproc.c>
    (`charproc.c` 1.2134): `BEL` ends only an OSC; `ESC`, `CAN`, and `SUB`
    end any control string; `SUB` is displayed as a glyph; C1 controls
    decoded from UTF-8 are ignored.
  * <https://raw.githubusercontent.com/ThomasDickey/xterm-snapshots/master/VTPrsTbl.c>
    (`VTPrsTbl.c` 1.131): the control string state's table, which takes the
    other C0 controls as payload.
  * <https://raw.githubusercontent.com/ThomasDickey/xterm-snapshots/master/ptydata.c>
    (`ptydata.c` 1.173),
    <https://raw.githubusercontent.com/ThomasDickey/xterm-snapshots/master/ptyx.h>
    (`ptyx.h` 1.1174), and
    <https://raw.githubusercontent.com/ThomasDickey/xterm-snapshots/master/xterm.man>
    (`xterm.man` 1.948): UTF-8 decoding and the C1 controls, and the default
    terminal identity, which decides how `SUB` is displayed.
* Other terminals' parsers, `master` or `main` as fetched 2026-11-10, read
  for where they agree with xterm and where they differ:
  * Alacritty's `vte` crate (version 0.15.0):
    <https://raw.githubusercontent.com/alacritty/vte/master/src/lib.rs> and
    <https://raw.githubusercontent.com/alacritty/vte/master/src/ansi.rs>, with
    <https://raw.githubusercontent.com/alacritty/alacritty/master/alacritty_terminal/src/term/mod.rs>
    for how `SUB` is displayed.
  * WezTerm's `vtparse` crate:
    <https://raw.githubusercontent.com/wezterm/wezterm/main/vtparse/src/lib.rs>
    and
    <https://raw.githubusercontent.com/wezterm/wezterm/main/vtparse/src/transitions.rs>,
    with
    <https://raw.githubusercontent.com/wezterm/wezterm/main/term/src/terminalstate/performer.rs>
    for how `SUB` is displayed.
  * GNOME VTE:
    <https://gitlab.gnome.org/GNOME/vte/-/raw/master/src/parser.hh>, with
    <https://gitlab.gnome.org/GNOME/vte/-/raw/master/src/vteseq.cc> for how
    `SUB` is displayed.
