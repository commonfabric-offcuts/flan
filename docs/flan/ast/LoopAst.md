Flan AST types: `LoopAst`
=========================

```ts
type LoopAst = #core.flan.ast.Loop@1 { expr :: ExpressionAst }
```

`core.flan.ast.Loop@1`: a loop, which evaluates `expr` again and again,
forever, and does nothing with what each evaluation produces. Only an
escape ends it (or a runtime error, which it does not catch), so it is
always inside a block with a breaker; on its own it never produces
anything.

* `expr`: the loop's body.

There is no syntax for a `Loop` alone: a [`while`](../blocks.md#while) is
made of one, as in [from text to nodes](./from-text.md).
