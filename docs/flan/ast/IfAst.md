Flan AST types: `IfAst`
=======================

```ts
type IfAst = #core.flan.ast.If@1 {
  test :: ExpressionAst, then :: ExpressionAst, else :: ?ExpressionAst
}
```

`core.flan.ast.If@1`: an [`if`](../blocks.md#if), which evaluates its test,
which must produce a `boolean`, and then the branch the test chooses, and
produces what that branch produces; with no `else`, a `false` test produces
`void`. Only the chosen branch is evaluated.

* `test`: the test.
* `then`: the branch for a `true` test.
* `else`: the branch for a `false` test. Not present if the `if` has none.

The syntax gives a `Block` as each branch, or an `If` as the `else` (for
`else if`), but either may be any expression.
