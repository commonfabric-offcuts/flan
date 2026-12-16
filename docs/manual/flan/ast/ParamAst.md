Flan AST types: `ParamAst`
==========================

```ts
type ParamAst = #core.flan.ast.Param@1 {
  name? :: Symbol,
  kind :: @required | @opt | @rest | @keyword | @optKeyword | @keywordRest,
  key? :: Symbol, doc? :: String, unused? :: true, type? :: VarRefAst
}
```

`core.flan.ast.Param@1`: a parameter, of a [`Function`](./FunctionAst.md)
(among its `params`), or the name a [`Try`](./TryAst.md)'s handler binds the
caught error to (its `catchParam`), which is a `required` one. What a call
binds it to, by its `kind`, is on the `Function`'s page.

* `name`: the name the parameter binds. Absent for a
  [placeholder](../functions.md#placeholder-parameters), `-`, which binds
  nothing: a `Function`'s parameter of any kind, with no `doc` and no
  `unused` (it may still have a `type`). A `Try`'s `catchParam` always has
  one.
* `kind`: the parameter's kind. A shorthand, `:k` or `:?k`, is a `@keyword` or
  `@optKeyword` whose `name` and `key` are the same.
* `key`: for `@keyword` and `@optKeyword` only, the keyword.
* `doc`: the text of the parameter's
  [doc comment](../doc-comments.md#doc-comments). Never on a `Try`'s
  `catchParam`.
* `unused`: `true` for a parameter marked
  [unused](../declarations.md#unused-bindings) (`unused ?x`, `catch (unused
  e)`), whose name nothing reads.
* `type`: a [`VarRef`](./VarRefAst.md) naming the parameter's
  [type predicate](../functions.md#parameter-types), resolved in the scope
  around the `Function`. Absent when the parameter has no type annotation, and
  never on a `Try`'s `catchParam`.

Its [span](./spans.md) covers its whole form, `?x`, `...xs`, `k: ?v`, `:k`,
`...: kws`, or a placeholder's (`-`, `?-`, `...-`, `k: -`, `k: ?-`,
`...: -`), including its `:: Type` when it has one, but not the word `unused`
or a doc comment before it.
