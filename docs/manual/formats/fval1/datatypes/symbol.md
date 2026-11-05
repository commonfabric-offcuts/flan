Types: `symbol`
===============

A `symbol` is a name used as a value: an identifier-like token that stands for
itself rather than for text. It is the same idea as a Lisp symbol (one of the
major contributors to the modern concept), and it corresponds to a registered
(global) JavaScript `Symbol`, with the symbol's string as its key.

A symbol's identity is its string: two symbols with the same string are the
same symbol. Symbols and strings are nonetheless distinct types: `@abc` and
`"abc"` are different values.

## Syntax

```
symbol ::= "@" identifier | "@" string
```

* The unquoted syntax, `@` immediately followed by an
  [identifier](README.md#identifiers), is allowed when the symbol's string is
  an identifier. `@` by itself, or followed by something that isn't an
  identifier (`@1abc`, `@-`), is a syntax error. So is whitespace between the
  `@` and the name (`@ florp`); the whole symbol is a token.
* The quoted syntax, `@` followed by a double-quoted [`string`](string.md),
  can be used for arbitrary symbol values, including the empty symbol `@""`.

Examples:

```
@MySymbol
@florp
@"not an identifier"
@""
```

Like every primitive, a `symbol` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `[: /symbol: @MySymbol :]`. This
spelling is never used on output.

### Output forms

A symbol is "barely structured," and is written the same way in every output
form: unquoted if its string is an identifier, and quoted otherwise.

```
$ fvi <<<'@"florp"'
@florp

$ fvi --write-format=compact <<<'@"x y"'
@"x y"
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"symbol"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.string` -- Gets the symbol's string (its "key string").

```
$ fvi 'value.string' <<<'@florp'
"florp"
```

A symbol has no `.length`, `.size`, or bracket access; use `.string` and then
access the resulting string.
