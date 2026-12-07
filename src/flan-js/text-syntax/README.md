@this/text-syntax
=================

The basics of Flan's text syntax that the error classes need as much as
everything above them, so with no dependencies of its own:

* `IdentifierUtil`: the identifier syntax (an ASCII letter or `_`, then
  ASCII letters, digits, and `_`, at most 100 characters), which tags are
  built from (`@this/util`'s `TagSyntax`), and `nameTextOf()`, which writes
  a method's or a getter's name as Flan does after a `.`: as is for an
  identifier, otherwise as the string literal that denotes it.
* `StringEscapes`: the escapes of the string syntax, as per-slice escapers
  (a single-line string's content, or one line of a multi-line string,
  compact or spaced) and the tests of whether a text needs escaping.
  `@this/util`'s `StringUtil` runs these a slice at a time, with its checks
  against the longest string.

The errors catalog (`@this/error`'s `ProblemCatalog`) writes the names in
its messages with `nameTextOf()`, so a problem's payload holds the bare
name and its message the name as Flan writes it.
