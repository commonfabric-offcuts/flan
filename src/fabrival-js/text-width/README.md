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
general form rather than parsed: control sequences (CSI), operating system
commands (OSC, to `BEL` or the string terminator), the other control strings
(DCS, SOS, PM, APC, to the string terminator), and any other two-character
`ESC` sequence. `cells()` reports each as a zero-width cell holding its text.
An `ESC` that fits no form is an ordinary control character, width zero.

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
