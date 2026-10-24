Implementation Notes
====================

Implementation notes for this project.

## Parsers

Parsers are PEG style: ordered choice, with backtracking only where a choice
needs it. They are hand-written recursive-descent parsers, not generated. The
JS implementation (`src/fabrival-js/lib/BaseParser.js` and its subclasses)
set the pattern: a shared lexical layer (whitespace and comments, string and
number literals, identifiers) under separate grammars for values and for
accessor expressions, with syntax errors carrying line and column. No parser
generator is involved, so there is no codegen step in the build and no
runtime dependency.

Lexical points worth knowing when writing another implementation:

* A number token is scanned greedily over `[0-9A-Za-z_.+-]` and then
  classified, so `0x1e5` is a hex integer, `1e5` is a float, and `1x` or
  `1.5-3` is one bad token rather than two values.
* A keyword followed directly by word characters (`truefalse`, `true_`) is one
  bad token; `true[1]` and `[1][2]` are two values.
* Inside `(: ... :)`, `0x` immediately after the opening delimiter and any
  whitespace selects the bytes form; anything else is an instance tag.

## Placeholder

More to come!
