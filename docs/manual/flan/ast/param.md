Flan AST types: `Param`
=======================

```json5
#core.flan.ast.Param@1 {
  name :: Symbol, kind :: Symbol, key? :: Symbol, doc? :: String,
  unused? :: true
}
```

`core.flan.ast.Param@1`: a parameter, of a [`Function`](./function.md)
(among its `params`), or the name a [`Try`](./try.md)'s handler binds the
caught error to (its `catchParam`), which is a `required` one. It is no
expression: it stands only in those two fields. What a call binds it to is
on the `Function`'s page.

* `name`: the name the parameter binds.
* `kind`: `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, or
  `@keywordRest`. A shorthand, `:k` or `:?k`, is a `@keyword` or
  `@optKeyword` whose `name` and `key` are the same.
* `key`: for `@keyword` and `@optKeyword` only, the keyword.
* `doc`: the text of the parameter's
  [doc comment](../doc-comments.md#doc-comments). Never on a `Try`'s
  `catchParam`.
* `unused`: `true` for a parameter marked
  [unused](../declarations.md#unused-bindings) (`unused ?x`, `catch (unused
  e)`), whose name nothing reads.

Its [span](./spans.md) covers its whole form, `?x`, `...xs`, `k: ?v`, `:k`,
or `...: kws`, but not the word `unused` or a doc comment before it.
