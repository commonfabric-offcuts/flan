Implementation Notes
====================

Implementation notes for this project.

## Value model

A reference implementation models every one of the twelve types as its own
class, inheriting from a common base; it does not "pun" types onto the host
language's native types even where they line up (JS `bigint` for integers, and
so on). Each accessor from the manual is a member of the value class, with the
base class providing the "not supported by this type" error, and the bracket
form is a method. Accessor results are themselves values, so `.length` yields
an integer value, `.type` and `.tag` yield string values, and so on.

The accessor protocol lives in its own namespace, separate from the
implementation's own API: in JS the accessors are `_model_<name>` getters and
`_model_get()`, read only by the expression evaluator, while plain-named
members (`length`, `tag`, `value`, and so on) are for the implementation and
return host-language values. The mapping from the language's accessor names
to the protocol happens in exactly one place, the evaluator, so the two sides
cannot collide however the implementation names its own members.

In the JS implementation (`src/fabrival-js/lib/data-model/`) the base is
`BaseFabricValue`. One wrinkle: `.type` yields a string value, but the base
class cannot import `FabricString` without a file-level import cycle (which
the dependency check forbids), so each concrete class registers itself with
the base in its static block, and the base looks up the string class by type
name the first time it needs one. The `type` values are cached and shared.

## Error messages

The text of every language-level error (syntax and access) is specified in the
manual, `docs/manual/language/errors.md`, down to the character, including
where a syntax error is located. The conformance suite checks the texts: reject
cases and `error` access lines state the expected message. So another
implementation copies the catalog rather than inventing its own wording, and
its error classes report stable names (`FabrivalError`, `FabrivalSyntaxError`,
`FabrivalRuntimeError` in JS, where each class holds its name as a literal so
that bundling cannot change it).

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
