@this/unicode
=============

What the implementation needs of Unicode, from data of its own, so that it is
the same whatever runs it: the data is that of the
[version of Unicode](../../flan-system/skeletons/core/implementation.flan#the-unicode-version)
which the release provides, and not that of the host's regular expressions
(`\p{...}`) or of its `Intl.Segmenter`. It has no dependencies of its own, not
even the error classes, which depend on it through `@this/text-syntax`. So it
does not check its arguments.

* `UnicodeProperties`: the properties of a character. `UnicodeProperties.of()`
  gets those of a code point.
* `GraphemeCluster`: where a grapheme cluster ends. `GraphemeCluster.endAt()`
  finds the end of the one at an index of a text.
* `RgiEmoji`: whether a string is one of the emoji recommended for general
  interchange, by `RgiEmoji.has()`.

The data is in `generated/data.js` (imported as `#generated/data`), which
`scripts/dev-build` makes from [Unicode's files](../../vendor/unicode/README.md)
with `src/tester/build/generate-unicode.js`, into the built package, never in
the source tree. A property is added by adding it there and to
`UnicodeProperties`.

What is done with the properties is not decided here: which characters a message
shows as escapes is in `@this/text-syntax`, and how many columns a cluster takes
in `@this/text-width`.

## References

* Unicode [UAX #44](https://www.unicode.org/reports/tr44/), Unicode Character
  Database: the properties, and the format of their files.
* Unicode [UAX #29](https://www.unicode.org/reports/tr29/), Unicode Text
  Segmentation: the rules for grapheme clusters, in the section "Grapheme
  Cluster Boundary Rules", which `GraphemeCluster` follows. Its test is
  Unicode's own, `GraphemeBreakTest.txt`.
* Unicode [UTS #51](https://www.unicode.org/reports/tr51/), Unicode Emoji: the
  emoji properties, and `RGI_Emoji`.
