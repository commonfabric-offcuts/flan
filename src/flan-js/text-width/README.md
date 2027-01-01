@this/text-width
================

Display width of text, as a terminal lays it out, for the ANSI renderer's
padding, border, and wrapping. `TextWidth.of(text)` is the width in columns;
`TextWidth.cells(text)` is the text as `TextCell`s, one per grapheme cluster
with its width (`0`, `1`, or `2`), the unit a renderer cuts and pads by so
that no cluster is ever split.

The clusters are those of `@this/unicode`'s `GraphemeCluster`, except that a
skin tone with nothing to modify is a cluster of its own (private
`ClusterWalker`). The private `ClusterWidth` gives the width of each. The
[reference](../../flan-system/skeletons/core/base/String.flan#the-width-of-a-grapheme-cluster)
has the rules of both: the judgment calls a terminal makes, over the properties
which Unicode gives characters. RGI emoji sequences and keycaps are double
width, Hangul jamo sequences collapse to one syllable block, spacing marks and
halfwidth dakuten add width, and non-printing clusters take none. Tabs and other control
characters count as zero columns; rendered output holds none. The exception is
`SUB`, which counts one column, because xterm displays it as an error
character (as does GNOME VTE, though Alacritty and WezTerm display nothing).
East Asian ambiguous characters count as narrow, which is what most terminals
do.

Standard terminal escape sequences count as zero width, recognized by their
general form rather than parsed: control sequences (CSI); control strings
(OSC, DCS, SOS, PM, and APC); escape sequences with intermediate bytes
(`ESC`, one or more bytes `0x20` through `0x2f`, and a final byte `0x30`
through `0x7e`), such as the character set designations `ESC ( B` and
`ESC ( 0`; and any other two-character sequence of `ESC` and a final byte
`0x30` through `0x7e`, such as `ESC 7`, `ESC M`, or `ESC c`. A terminal never
displays a control string's payload, terminated or not, so a control string
is zero width through its end as a terminal finds it: its string terminator
`ESC \` (or, for an OSC, `BEL`); otherwise just before the next `ESC`, or
before a `CAN` or `SUB`, which aborts it; otherwise the end of the text. An
escape sequence with intermediate bytes likewise ends at its final byte,
otherwise just before an `ESC`, `CAN`, or `SUB`, otherwise at the end of the
text. A control character, `DEL`, or C1 control within it is part of it, as
xterm executes or ignores those without leaving the sequence, and a
character `U+00A0` or above is read as xterm reads it there: `U+00A0`
through `U+00AF` as intermediates, `U+00FF` ignored, and any other as a
final byte. `cells()` reports each sequence as a zero-width cell holding its
text. An `ESC` that fits no form is an ordinary control character, width
zero.

## References

* [`string-width`](https://github.com/sindresorhus/string-width) (Sindre
  Sorhus, MIT), version 8.3.0: what the rules for the width of a cluster are
  based on.
* Unicode [UAX #29](https://www.unicode.org/reports/tr29/), Unicode Text
  Segmentation: grapheme clusters, through `@this/unicode`.
* Unicode [UAX #11](https://www.unicode.org/reports/tr11/), East Asian Width:
  the wide and fullwidth characters.
* Unicode [UTS #51](https://www.unicode.org/reports/tr51/), Unicode Emoji:
  emoji presentation and sequences, and where a skin tone is a swatch by itself
  ("Diversity").
* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, June 1991; ISO/IEC 6429): the general forms of control
  sequences and control strings, and the string terminator, that the escape
  recognizer follows.
* Paul Flo Williams, [A parser for DEC's ANSI-compatible video
  terminals](https://vt100.net/emu/dec_ansi_parser) (vt100.net, CC BY 4.0,
  modified 2017-08-25): the DEC parser state machine, whose control string
  states end a string at the string terminator, at any other `ESC`, and at `CAN`
  or `SUB`, take the other C0 controls as payload, and never display the
  payload; and whose escape and escape intermediate states take `ESC` with a
  final byte, or with intermediate bytes and a final byte, as one sequence,
  executing the other C0 controls and ignoring `DEL` within it, and reading
  8-bit codes `0xa0` through `0xff` as `0x20` through `0x7f`.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  document (updated for xterm patch #413): `BEL` ending an OSC, and the
  escape sequences xterm implements, two-byte character set designators such
  as `% 3` and `& 4` among them.
* xterm's source, as of patch #412 (Thomas Dickey, in
  [`ThomasDickey/xterm-snapshots`](https://github.com/ThomasDickey/xterm-snapshots)),
  for what xterm does in a control string and in an escape sequence:
  * [`charproc.c`](https://github.com/ThomasDickey/xterm-snapshots/blob/5c75ead9a75d4b2e666ca06fa94503b5766ed93f/charproc.c):
    `BEL` ends only an OSC; `ESC`, `CAN`, and `SUB`
    end any control string or escape sequence; `SUB` is displayed as a glyph;
    C1 controls decoded from UTF-8 are ignored; a character above `U+00FF`
    ends an escape sequence, and one of `U+00A0` through `U+00FF` is looked
    up in the escape sequence's table.
  * [`VTPrsTbl.c`](https://github.com/ThomasDickey/xterm-snapshots/blob/5c75ead9a75d4b2e666ca06fa94503b5766ed93f/VTPrsTbl.c):
    the control string state's table, which takes the
    other C0 controls as payload; and the escape state's table and those of
    the escape sequences with intermediate bytes (`esc_table`, `eigtable`,
    `scstable`, and the rest), which take intermediate and final bytes,
    execute the other C0 controls, and ignore `DEL`.
  * [`ptydata.c`](https://github.com/ThomasDickey/xterm-snapshots/blob/5c75ead9a75d4b2e666ca06fa94503b5766ed93f/ptydata.c),
    [`ptyx.h`](https://github.com/ThomasDickey/xterm-snapshots/blob/5c75ead9a75d4b2e666ca06fa94503b5766ed93f/ptyx.h),
    and
    [`xterm.man`](https://github.com/ThomasDickey/xterm-snapshots/blob/5c75ead9a75d4b2e666ca06fa94503b5766ed93f/xterm.man):
    UTF-8 decoding and the C1 controls, and the default
    terminal identity, which decides how `SUB` is displayed.
* Other terminals' parsers, read on 2026-11-10 for where they agree with xterm
  and where they differ, and linked at the last commit of `master` or `main`
  which is dated by then:
  * Alacritty's `vte` crate (version 0.15.0):
    [`lib.rs`](https://github.com/alacritty/vte/blob/89c9c22f5b8fcc3feba0a9d9f50a020801e74acc/src/lib.rs)
    and
    [`ansi.rs`](https://github.com/alacritty/vte/blob/89c9c22f5b8fcc3feba0a9d9f50a020801e74acc/src/ansi.rs),
    with Alacritty's
    [`term/mod.rs`](https://github.com/alacritty/alacritty/blob/aa5d942f46c40184a3f214830ff5f7989f4733a1/alacritty_terminal/src/term/mod.rs)
    for how `SUB` is displayed.
  * WezTerm's `vtparse` crate:
    [`lib.rs`](https://github.com/wezterm/wezterm/blob/458a100c1bf4134d36cb5c42dd90e4c8266d9e1a/vtparse/src/lib.rs)
    and
    [`transitions.rs`](https://github.com/wezterm/wezterm/blob/458a100c1bf4134d36cb5c42dd90e4c8266d9e1a/vtparse/src/transitions.rs),
    with WezTerm's
    [`performer.rs`](https://github.com/wezterm/wezterm/blob/458a100c1bf4134d36cb5c42dd90e4c8266d9e1a/term/src/terminalstate/performer.rs)
    for how `SUB` is displayed.
  * GNOME VTE:
    [`parser.hh`](https://gitlab.gnome.org/GNOME/vte/-/blob/1db464a712308a3282a96dcf887a82ec5c830424/src/parser.hh),
    with
    [`vteseq.cc`](https://gitlab.gnome.org/GNOME/vte/-/blob/1db464a712308a3282a96dcf887a82ec5c830424/src/vteseq.cc)
    for how `SUB` is displayed.
* Tommy Ettinger's `mulberry32` (dedicated to the public domain under CC0), the
  pseudo-random number generator the `TextWidth` test transcribes, as the
  tester's `bench/documents.js` does (see the tester's `README.md`).
