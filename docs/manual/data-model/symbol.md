Types: `symbol`
===============

## Overview and semantics

A `symbol` is a name used as a value: an identifier-like token that stands for
itself rather than for text. It is the same idea as a Lisp symbol (one of the
major contributors to the modern concept), and it corresponds to a registered
(global) JavaScript `Symbol`, with the symbol's string as its key, which is
the `symbol` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

A symbol's identity is its string: two symbols with the same string are the same
symbol, and [equal](README.md#equality). Symbols and strings are nonetheless
distinct types: `@abc` and `"abc"` are different values.

Two symbols are [ordered](README.md#order) as their strings are.

A symbol's string is at most 1024 code points, counted as a string's length
is: a surrogate pair is one code point, and so is a lone surrogate. The limit
is meant to keep symbols to their purpose as names and keys; arbitrary text
belongs in strings. It holds everywhere: no longer symbol exists, a literal
or text that writes one is a syntax error, and making one at run time (a
record key given by a string, say) is a catchable error, ``\`symbol\` too
long: more than 1024 code points.``, problem `core.problem.SymbolTooLong@1`.

Tags are symbols: the `.tag` of a [`pickle`](pickle.md) (its type tag) and of a
[`hash`](hash.md) (its algorithm tag) is a symbol whose string is the tag's
text, and
[`.hash()`](../../../src/flan-system/skeletons/core/base/Any.flan#hash) names
its algorithm with a symbol. A tag is written in its own syntax after a pickle's
`#` and before a hash's `:`, never as a symbol literal there.

A [`record`](record.md)'s keys are symbols too. A key is written as its
name, in a record's own key syntax (`{ a: 1, "x y": 2 }`), never as a
symbol literal, so a quoted key looks like a string but is the symbol of
that name. Like any symbol, a key is at most 1024 code points.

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
  unquoted is written unquoted too: `@Tag@1`, `@com.example.Draft`, `@fid1`,
  `@a.b.c@2`.
* The whole unquoted symbol is one token, with nothing between its parts. A
  `.` continues the name only when an identifier character follows it, and
  the name ends after its version. `@` by itself, or followed by something
  that doesn't begin a name (`@-`, `@.a`), is a syntax error, as is
  whitespace between the `@` and the name (`@ florp`). So is a name that does
  not fit the syntax (`@1abc`, `@a.1`, `@1_`), or a version that is not a
  whole number of at least 1 with no leading zero (`@sym@0`, `@sym@01`,
  `@sym@`). A `.` that ends the name or doubles another (`@a.`, `@a..b`) is
  not part of the symbol, so it is whatever comes after the symbol `@a`: a
  syntax error in FVAL1.
* The quoted syntax, `@` followed by a double-quoted
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan), can be
  used for arbitrary symbol values, including the empty symbol `@""`.

Examples:

```json5
@MySymbol
@florp
@snake_case
@_
@Tag@1
@com.example.Draft
@"not an identifier"
@""
```

## Canonical output syntax

A symbol is "barely structured," and is written the same way in every output
form: unquoted if its string is a `symbolName`, and quoted otherwise.

```console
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

A symbol literal in a program is FVAL1's, a single token.

Because an unquoted symbol is a token whose name takes in each `.` that an
identifier follows, `@sym.string` is the one symbol whose string is
`sym.string`, not the getter call `.string` applied to `@sym`. To apply a
getter call to a symbol literal, parenthesize it:

```console
$ flan
> (@sym).string
"sym"
> @sym.string
@sym.string
```

A symbol is what a [part](../flan/expressions.md#expressions) at the tag
position
of a [pickle](pickle.md#flan-syntax) or a [hash](hash.md#flan-syntax)
takes, and its string is the tag: `#(@Tag@1)(1)` is `#Tag@1(1)`.

## Methods

These are the methods of the [class](../runtime/class.md) `Symbol`, which every
value of type `symbol` is of; `Symbol` is under `Value`. Besides the [universal
methods](README.md#universal-methods), a symbol has the getter `.string`, which
the class's [reference
page](../../../src/flan-system/skeletons/core/base/Symbol.flan) specifies. A
symbol has no `.length`, `.size`, or bracket form; use `.string` and then access
the resulting string.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#13-primitive-types):
  the primitive types, among them the registry-interned `symbol`.
