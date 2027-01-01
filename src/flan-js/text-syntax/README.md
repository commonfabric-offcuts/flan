@this/text-syntax
=================

The basics of Flan's text and its syntax that the error classes need as much as
everything above them, so with no dependency but `@this/unicode`, for the
categories of characters:

* `FlanText`: the text of Flan strings and names, held as JS strings: the form
  of a text with a split surrogate pair, which no JS string has by itself, and
  how texts are joined, compared, and taken apart. Everything which makes text
  of a program's texts joins them with this, so that what two texts make side by
  side is decided in one place.
* `TextBuilder`: the same for many texts, one after another (the runs and
  escapes of a long string literal, say), in time and memory in proportion to
  the length of the result.
* `IdentifierUtil`: the identifier syntax (an ASCII letter or `_`, then
  ASCII letters, digits, and `_`, at most 100 characters), which tags are
  built from (`@this/util`'s `TagSyntax`), and `nameTextOf()`, which writes
  a method's or a getter's name as Flan does after a `.`: as is for an
  identifier, otherwise as the string literal that denotes it; and
  `loneNameTextOf()`, for a name which stands by itself in a message, which
  writes a reserved word as a string literal too.
* `ReservedWords`: the one list of Flan's reserved words, which the parser
  checks names against, and by which messages show a name.
* `MessageText`: how a message shows the text it quotes, so that no
  character which is not graphic appears in it as itself: `contentOf()`, for
  a string quoted as itself (its content as a string literal writes it,
  without the quotes, with every such character in a `\u{...}` escape), and
  `visibleOf()`, for text written in a syntax already (with each such
  character in one).
* `StringEscapes`: the escapes of the string syntax, as per-slice escapers
  (a single-line string's content, or one line of a multi-line string,
  compact or spaced) and the tests of whether a text needs escaping.
  `@this/util`'s `StringUtil` runs these a slice at a time, with its checks
  against the longest string.

The error classes (`@this/error`) show what their messages quote with
`MessageText`, as the manual's errors page states ("Quoting in messages"),
and the errors catalog (`ProblemCatalog`) writes a method's or a getter's
name with `nameTextOf()` or `loneNameTextOf()`: a problem's payload holds the bare name, and its
message the name as a message shows it.

## References

* Unicode [UAX #44](https://www.unicode.org/reports/tr44/), Unicode Character
  Database: `General_Category`, by which `MessageText` tells which characters are
  graphic (through `@this/unicode`).
