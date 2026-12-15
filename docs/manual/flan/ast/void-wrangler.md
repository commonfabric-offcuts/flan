Flan AST types: `VoidWranglerAst`
=================================

```ts
type VoidWranglerAst = #core.flan.ast.VoidWrangler@1 {
  operands :: [...ExpressionAst]
}
```

`core.flan.ast.VoidWrangler@1`: a
[`void` wrangler](../operators.md#the-void-wrangler), two or more expressions
with `??` between each and the next.

* `operands`: the operands, in order, at least two.
