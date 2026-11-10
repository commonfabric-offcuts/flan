Types: `symbol`
===============

## Overview and semantics

A `symbol` is a name used as a value: an identifier-like token that stands for
itself rather than for text. It is the same idea as a Lisp symbol (one of the
major contributors to the modern concept), and it corresponds to a registered
(global) JavaScript `Symbol`, with the symbol's string as its key, which is
the `symbol` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

A symbol's identity is its string: two symbols with the same string are the
same symbol. Symbols and strings are nonetheless distinct types: `@abc` and
`"abc"` are different values.

Tags and type names are symbols: the `.tag` of an [`instance`](instance.md)
(its type tag) and of a [`hash`](hash.md) (its algorithm tag) is a symbol
whose string is the tag's text, the `.type` of every value is a symbol whose
string is the type's name (`@integer`), and
[`.hashUsing()`](./hashing.md#accessors) names its algorithm with a
symbol. A tag is written in its own syntax after an instance's `#` and inside
`[: :]`, never as a symbol literal there.

## FVAL1 syntax

```
symbol     ::= "@" symbolName | "@" string
symbolName ::= identifier ("." identifier)* ("@" version)?
```

* The unquoted syntax, `@` immediately followed by a `symbolName`, is allowed
  when the symbol's string is a `symbolName`: one or more
  [identifiers](README.md#identifiers) joined by `.`, optionally followed by
  `@` and a [version](README.md#minimal-whole-numbers), a whole number of at
  least 1 with no leading zero. This is the unquoted form of a
  [tag](README.md#tags) in Flan, so a symbol whose string is a tag written
  unquoted is written unquoted too: `@Tag@1`, `@core.Globals`, `@fid1`,
  `@a.b.c@2`.
* The whole unquoted symbol is one token, with nothing between its parts. A
  `.` continues the name only when an identifier character follows it, and
  the name ends after its version. `@` by itself, or followed by something
  that doesn't begin a name (`@-`, `@.a`), is a syntax error, as is
  whitespace between the `@` and the name (`@ florp`). So is a name that does
  not fit the syntax (`@1abc`, `@a.1`, `@a_b`), or a version that is not a
  whole number of at least 1 with no leading zero (`@sym@0`, `@sym@01`,
  `@sym@`). A `.` that ends the name or doubles another (`@a.`, `@a..b`) is
  not part of the symbol, so it is whatever comes after the symbol `@a`: a
  syntax error in FVAL1.
* The quoted syntax, `@` followed by a double-quoted [`string`](string.md),
  can be used for arbitrary symbol values, including the empty symbol `@""`.

Examples:

```
@MySymbol
@florp
@Tag@1
@core.Globals
@"not an identifier"
@""
```

Like every primitive, a `symbol` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##symbol(@MySymbol)`.

## Canonical output syntax

A symbol is "barely structured," and is written the same way in every output
form: unquoted if its string is a `symbolName`, and quoted otherwise. The
primitive form is never written.

```
$ fvi <<<'@"florp"'
@florp

$ fvi <<<'@"Tag@1"'
@Tag@1

$ fvi --write-format=compact <<<'@"x y"'
@"x y"

$ fvi --write-format=compact <<<'@"a..b"'
@"a..b"
```

## Flan syntax

A symbol literal in a program is FVAL1's, a single token, and Flan adds only
what it adds for every primitive: the payload of a `##symbol` primitive form
may be an expression, as for every
[primitive form](../flan/README.md#expressions), whose result must be a
`symbol`.

Because an unquoted symbol is a token whose name takes in each `.` that an
identifier follows, `@sym.string` is the one symbol whose string is
`sym.string`, not the step `.string` applied to `@sym`. To apply a step to a
symbol literal, parenthesize it:

```
$ fvi --no-read '(@sym).string; @sym.string'
"sym"
@sym.string
```

A symbol is what a [part](../flan/README.md#expressions) at the tag position
of an [instance](instance.md#flan-syntax) or a [hash](hash.md#flan-syntax)
takes, its string being the tag: `#(@Tag@1)(1)` is `#Tag@1(1)`.

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
a symbol's `.type` is `@symbol`, a symbol has:

* `.string` -- Gets the symbol's string (its "key string").

```
$ fvi 'value.string' <<<'@florp'
"florp"
```

A symbol has no `.length`, `.size`, or bracket access; use `.string` and then
access the resulting string.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types, among them the registry-interned `symbol`.
