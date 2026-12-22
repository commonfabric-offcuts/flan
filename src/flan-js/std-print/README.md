@this/std-print
===============

Printing: the one path by which a value becomes printed text, for a data
format's `write()` and for a host which writes values of its own.
`PrintFormat` is how a value is printed, as a data format's `write()` gives
it, its format and its options (a layout, a prefix, a width, a style, and whether the text is written
as it is made); its style is a `PrintStyle`, which carries the whole palette
to style by; and `PrintTextStyle` is the style that `printStr()`'s options
give text. `ValueFormatter` writes a value in a format given as data, through
the codecs' stringifiers, and turns a style and a width into a
`@this/std-tty` renderer. `ValuePrinter` prints values in one format, whole or
as the text is made. `TextPrintSink` is a print sink for a stream which
writes the text to a function, for a host with somewhere to put text and
nothing more to decide.

## References

* The manual's `src/flan-system/skeletons/core/dataFormats.flan`: the keyword arguments of a
  data format's `write()`, which `PrintFormat` and `PrintStyle` represent;
  `src/flan-system/skeletons/core/base/OutputStream.flan`: the style of `printStr()`, which
  `PrintTextStyle` represents; and `docs/formats/styled-output.md`: what
  styled and laid out text is.
