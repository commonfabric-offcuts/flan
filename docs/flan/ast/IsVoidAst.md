Flan AST types: `IsVoidAst`
===========================

```ts
type IsVoidAst = #core.flan.ast.IsVoid@1 { expr :: ExpressionAst }
```

`core.flan.ast.IsVoid@1`: a test of whether an expression produces `void`,
which evaluates `expr`, fully, and produces `true` if it produced
`void`, or `false` if it produced a value, which it discards.

* `expr`: the expression tested.

There is no syntax for an `IsVoid` alone: the
[`?` operator](../operators.md#the--operator) is a `Call` of `op !` on one, as
in [from text to nodes](./from-text.md).
