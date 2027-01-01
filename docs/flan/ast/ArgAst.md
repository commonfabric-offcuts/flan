Flan AST types: `ArgAst`
========================

```ts
type ArgAst = #core.flan.ast.Arg@1 {
  id :: ?IdAst,
  kind :: @required | @opt | @rest | @keyword | @optKeyword | @keywordRest,
  key :: ?Symbol, doc :: ?String, unused :: ?true, guard :: ?VarRefAst
}
```

`core.flan.ast.Arg@1`: an argument declaration, of a
[`Function`](./FunctionAst.md) (among its `args`), or the name a
[`Try`](./TryAst.md)'s handler binds the caught error to (its `catchArg`),
which is a `required` one. What a call binds it to, by its `kind`, is on
the `Function`'s page.

* `id`: the name the argument binds; or, for the first argument of a [top-level
  program](../programs.md#top-level-programs)'s function, the
  [`VarId`](./VarIdAst.md) of the `role` `@emit`. Absent for a
  [placeholder](../functions.md#placeholder-arguments), `-`, which binds
  nothing: a `Function`'s argument of any kind, with no `doc` and no
  `unused` (it may still have a `guard`). A `Try`'s `catchArg` always has
  one.
* `kind`: the argument's kind. An `@opt` or an `@optKeyword` is one written with
  a `?`, before its name or before its `guard` (see [guards which allow
  `void`](../guards.md#guards-which-allow-void)). A shorthand, `:k` or `:?k`, is
  a `@keyword` or `@optKeyword` whose `id` and `key` are the same.
* `key`: for `@keyword` and `@optKeyword` only, the keyword.
* `doc`: the text of the argument's entry in its function's
  [`* args:`](../doc-comments.md#arguments-and-result). Never on a `Try`'s
  `catchArg`.
* `unused`: `true` for an argument marked
  [unused](../declarations.md#unused-bindings) (`unused ?x`, `catch (unused
  e)`), whose name nothing reads.
* `guard`: a [`VarRef`](./VarRefAst.md) naming the argument's
  [guard](../functions.md#argument-guards), resolved in the scope around the
  `Function`. Its span covers the name, and not a `?` before it. Absent when the
  argument has no guard, and never on a `Try`'s `catchArg`.

Its [span](./spans.md) covers its whole form, `?x`, `...xs`, `k: ?v`, `:k`,
`...: kws`, or a placeholder's (`-`, `?-`, `...-`, `k: -`, `k: ?-`,
`...: -`), including its `:: Guard` or `:: ?Guard` when it has one, but not the
word `unused` before it.
